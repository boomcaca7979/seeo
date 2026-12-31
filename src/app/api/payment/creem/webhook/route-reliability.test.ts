// ===== Creem Webhook 支付可靠性集成测试（R38.1）=====
// 覆盖真实 webhook 路由 + 真实 orders/service.ts，仅 mock 外部边界
// （Supabase admin 内存实现 / 事件账本内存实现 / 快照 / analytics / 通知）。
//
// 场景：
//   1. 正常付款 → 订单 paid + 会员开通 + 账本 processed
//   2. 会员 RPC 临时失败 → 500 + 账本 failed（可重投）+ 订单 paid 但 period_end 为空
//   3. RPC 恢复后重投 → 200 + 正确补开会员 + 账本 processed + 不重复开通
//   4. 重复付款事件（新事件 id / processed 重复）→ 幂等不重复延长
//   5. 退款重算失败 → 500 + refund_recompute pending（不丢重试机会）
//   6. 退款重算重试恢复 → 200 + 重算完成标记 done + 不再重复降级
//   7. 重复退款事件 → 幂等（不重复累计、不重复重算）
//   8. 部分退款 → 不误判为全额（订单仍 paid，不撤销会员）
//   9. 多次部分退款累计达到全额 → 正确标记 refunded 并重算会员
//  10. 全额退款 → 正确重算会员
//  11. Owner 永久 Pro（active + period_end=NULL）→ 支付事件不影响其权益，且不 500 死循环
//  12. 退款事件缺少 refund_amount → ignored 不撤销会员

import { describe, it, expect, vi, beforeEach } from "vitest";
import { createHmac } from "node:crypto";

interface MockRow {
  [k: string]: unknown;
}

const h = vi.hoisted(() => {
  const state = {
    orders: new Map<string, MockRow>(),
    profiles: new Map<string, { plan: string; subscription_status: string; current_period_end: string | null }>(),
    rpcCalls: [] as Array<{ fn: string; args: Record<string, unknown> }>,
    rpcFault: { setPeriod: false, extend: false, recompute: false },
    writes: 0,
    ledger: new Map<string, { status: string; detail: string | null }>(),
  };
  return {
    state,
    claimMock: vi.fn(async (args: { eventId: string }) => {
      const existing = state.ledger.get(args.eventId);
      if (!existing) {
        state.ledger.set(args.eventId, { status: "received", detail: null });
        return "claimed";
      }
      if (existing.status === "processed" || existing.status === "ignored") return "duplicate";
      return "retry";
    }),
    finishMock: vi.fn(async (eventId: string, status: string, detail?: string | null) => {
      state.ledger.set(eventId, { status, detail: detail ?? null });
    }),
    upsertCustomerMock: vi.fn(async () => {}),
    upsertSubscriptionMock: vi.fn(async () => ({ created: true, previousStatus: null, statusChanged: true })),
    recordPaymentMock: vi.fn(async () => {}),
    recordRefundMock: vi.fn(async () => {}),
    recordCheckoutCompletedMock: vi.fn(async () => {}),
    recordPaymentCompletedMock: vi.fn(async () => {}),
    recordSubscriptionActiveMock: vi.fn(async () => {}),
    recordSubscriptionCanceledMock: vi.fn(async () => {}),
    queueNotificationMock: vi.fn(async () => 7),
    deliverNotificationMock: vi.fn(async () => ({ status: "sent" })),
    getAccountEmailMock: vi.fn(async () => null),
  };
});

const state = h.state;

function makeAdmin() {
  const matches = (row: MockRow, filters: Array<[string, unknown]>) =>
    filters.every(([col, val]) => (val === null ? row[col] == null : row[col] === val));

  const makeSelect = (columns?: string) => {
    const filters: Array<[string, unknown]> = [];
    let limitCount: number | null = null;
    const api: Record<string, unknown> = {
      eq(col: string, val: unknown) {
        filters.push([col, val]);
        return api;
      },
      lt(col: string, val: unknown) {
        filters.push([col, val]);
        return api;
      },
      order() {
        return api;
      },
      limit(n: number) {
        limitCount = n;
        return api;
      },
      async single() {
        const rows = [...state.orders.values()].filter((r) => matches(r, filters));
        if (rows.length !== 1) {
          return { data: null, error: { code: "PGRST116", message: "0 rows returned" } };
        }
        if (columns === "payment_status") return { data: { payment_status: rows[0].payment_status }, error: null };
        return { data: rows[0], error: null };
      },
      then(resolve: (v: unknown) => void, reject: (e: unknown) => void) {
        const rows = [...state.orders.values()].filter((r) => matches(r, filters));
        const out = limitCount != null ? rows.slice(0, limitCount) : rows;
        Promise.resolve({ data: out, error: null }).then(resolve, reject);
      },
    };
    return api;
  };

  const makeUpdate = (patch: MockRow) => {
    const filters: Array<[string, unknown]> = [];
    const apply = () => {
      state.writes += 1;
      const rows = [...state.orders.values()].filter((r) => matches(r, filters));
      for (const row of rows) Object.assign(row, patch);
      return rows;
    };
    const api: Record<string, unknown> = {
      eq(col: string, val: unknown) {
        filters.push([col, val]);
        return api;
      },
      is(col: string, val: unknown) {
        filters.push([col, val]);
        return api;
      },
      select() {
        return {
          async single() {
            const rows = apply();
            if (rows.length !== 1) {
              return { data: null, error: { code: "PGRST116", message: "update matched no rows" } };
            }
            return { data: rows[0], error: null };
          },
        };
      },
      then(resolve: (v: unknown) => void, reject: (e: unknown) => void) {
        apply();
        Promise.resolve({ data: null, error: null }).then(resolve, reject);
      },
    };
    return api;
  };

  return {
    from(table: string) {
      if (table !== "orders") throw new Error(`unexpected table ${table}`);
      return {
        select(columns?: string) {
          return makeSelect(columns);
        },
        update(patch: MockRow) {
          return makeUpdate(patch);
        },
      };
    },
    async rpc(fn: string, args: Record<string, unknown>) {
      state.rpcCalls.push({ fn, args });
      if (fn === "set_membership_period") {
        if (state.rpcFault.setPeriod) {
          return { data: null, error: { message: "could not connect to host: connection refused" } };
        }
        const userId = String(args.p_user_id);
        const profile = state.profiles.get(userId);
        if (!profile) return { data: null, error: { message: "USER_NOT_FOUND: profile does not exist" } };
        if (profile.subscription_status === "active" && profile.current_period_end === null) {
          return { data: null, error: { message: "MEMBERSHIP_PERMANENT_IMMUTABLE: permanent entitlement is not changed by payment events" } };
        }
        const order = [...state.orders.values()].find((o) => o.out_trade_no === args.p_out_trade_no);
        if (!order) return { data: null, error: { message: "ORDER_NOT_FOUND: order does not exist" } };
        if (order.payment_status !== "paid") {
          return { data: null, error: { message: `ORDER_NOT_PAID: order payment_status is ${String(order.payment_status)}` } };
        }
        if (order.refund_status === "succeeded") {
          return { data: null, error: { message: "ORDER_REFUNDED: order has a succeeded refund" } };
        }
        const periodEnd = String(args.p_period_end);
        const prev = profile.current_period_end ? Date.parse(profile.current_period_end) : NaN;
        const next = Date.parse(periodEnd);
        const effectiveEnd =
          Number.isNaN(prev) || next > prev ? periodEnd : profile.current_period_end;
        profile.plan = String(args.p_plan);
        profile.subscription_status = "active";
        profile.current_period_end = effectiveEnd;
        const orderPrev = typeof order.period_end === "string" ? Date.parse(order.period_end) : NaN;
        if (Number.isNaN(orderPrev) || next > orderPrev) order.period_end = periodEnd;
        return { data: effectiveEnd, error: null };
      }
      if (fn === "extend_membership") {
        if (state.rpcFault.extend) return { data: null, error: { message: "connection timeout" } };
        const userId = String(args.p_user_id);
        const profile = state.profiles.get(userId);
        if (!profile) return { data: null, error: { message: "USER_NOT_FOUND" } };
        if (profile.subscription_status === "active" && profile.current_period_end === null) {
          return { data: null, error: { message: "MEMBERSHIP_PERMANENT_IMMUTABLE: permanent entitlement" } };
        }
        const base = profile.current_period_end ? Date.parse(profile.current_period_end) : Date.now();
        const end = new Date(Math.max(base, Date.now()) + Number(args.p_period_days) * 86400000).toISOString();
        profile.plan = String(args.p_plan);
        profile.subscription_status = "active";
        profile.current_period_end = end;
        return { data: end, error: null };
      }
      if (fn === "recompute_membership_after_refund") {
        if (state.rpcFault.recompute) {
          return { data: null, error: { message: "could not connect to host: primary database unavailable" } };
        }
        const userId = String(args.p_user_id);
        const profile = state.profiles.get(userId);
        if (!profile) return { data: null, error: { message: "USER_NOT_FOUND" } };
        if (profile.subscription_status === "active" && profile.current_period_end === null) {
          return { data: { plan: profile.plan }, error: null };
        }
        const now = Date.now();
        const valid = [...state.orders.values()].filter(
          (o) =>
            o.user_id === userId &&
            o.payment_status === "paid" &&
            (o.refund_status == null || o.refund_status === "failed") &&
            o.plan !== "custom" &&
            typeof o.period_end === "string" &&
            Date.parse(o.period_end) > now
        );
        const pro = valid.filter((o) => o.plan === "pro");
        const lite = valid.filter((o) => o.plan === "lite");
        const set = pro.length ? pro : lite;
        if (set.length === 0) {
          profile.plan = "free";
          profile.subscription_status = "expired";
          profile.current_period_end = null;
          return { data: "free", error: null };
        }
        const maxEnd = set.reduce((m, o) => {
          const t = Date.parse(String(o.period_end));
          return t > m ? t : m;
        }, 0);
        profile.plan = pro.length ? "pro" : "lite";
        profile.subscription_status = "active";
        profile.current_period_end = new Date(maxEnd).toISOString();
        return { data: profile.plan, error: null };
      }
      return { data: null, error: null };
    },
  };
}

vi.mock("@/lib/supabase/admin", () => ({ getAdminClient: () => makeAdmin() }));

vi.mock("@/lib/creem/config", () => ({
  getCreemWebhookSecret: () => "whsec_reliability",
}));

vi.mock("@/lib/creem/snapshot", () => ({
  claimWebhookEvent: h.claimMock,
  finishWebhookEvent: h.finishMock,
  upsertCreemCustomer: h.upsertCustomerMock,
  upsertCreemSubscription: h.upsertSubscriptionMock,
  recordCreemPayment: h.recordPaymentMock,
  recordCreemRefund: h.recordRefundMock,
}));

vi.mock("@/lib/analytics/server", () => ({
  recordCheckoutCompleted: h.recordCheckoutCompletedMock,
  recordPaymentCompleted: h.recordPaymentCompletedMock,
  recordSubscriptionActive: h.recordSubscriptionActiveMock,
  recordSubscriptionCanceled: h.recordSubscriptionCanceledMock,
}));

vi.mock("@/lib/payments/notify", () => ({
  queuePaymentNotification: h.queueNotificationMock,
  deliverPaymentNotification: h.deliverNotificationMock,
  getAccountEmail: h.getAccountEmailMock,
  shouldNotifyRenewal: () => false,
}));

import { POST } from "./route";

const SECRET = "whsec_reliability";
const OUT_TRADE_NO = "S20261201120000RELIAB";
const USER_ID = "user-reliability";

function sign(body: string): string {
  return createHmac("sha256", SECRET).update(body, "utf8").digest("hex");
}

function post(event: unknown): Promise<Response> {
  const body = JSON.stringify(event);
  return POST(
    new Request("https://www.seeo.asia/api/payment/creem/webhook", {
      method: "POST",
      headers: { "creem-signature": sign(body) },
      body,
    })
  );
}

function seedOrder(overrides: MockRow = {}): MockRow {
  const order: MockRow = {
    id: "order-1",
    user_id: USER_ID,
    out_trade_no: OUT_TRADE_NO,
    trade_no: null,
    api_trade_no: null,
    plan: "lite",
    amount: 1.49,
    currency: "USD",
    payment_channel: "creem",
    payment_status: "pending",
    paid_at: null,
    refund_status: null,
    refund_amount: null,
    refunded_at: null,
    period_type: "30d",
    period_end: null,
    clientip: null,
    param: null,
    created_at: "2026-12-01T00:00:00Z",
    updated_at: "2026-12-01T00:00:00Z",
    ...overrides,
  };
  state.orders.set(String(order.out_trade_no), order);
  return order;
}

function seedProfile(overrides: Partial<{ plan: string; subscription_status: string; current_period_end: string | null }> = {}) {
  state.profiles.set(USER_ID, {
    plan: overrides.plan ?? "free",
    subscription_status: overrides.subscription_status ?? "inactive",
    current_period_end: overrides.current_period_end ?? null,
  });
  return state.profiles.get(USER_ID)!;
}

function checkoutEvent(overrides: { id?: string; periodEnd?: string; outTradeNo?: string } = {}) {
  return {
    id: overrides.id ?? "evt_checkout_1",
    eventType: "checkout.completed",
    created_at: 1764547200,
    object: {
      id: "ch_reliability_1",
      request_id: null,
      status: "finalized",
      order: { id: "ord_reliability_1", amount: 149, currency: "usd", status: "paid" },
      product: { id: "prod_1lm34wwaIsim962h2ibpmx", billing_type: "recurring" },
      customer: { id: "cust_reliability_1", email: "buyer@example.com" },
      subscription: {
        id: "sub_reliability_1",
        status: "active",
        current_period_end_date: overrides.periodEnd ?? "2027-01-01T00:00:00Z",
      },
      metadata: { out_trade_no: overrides.outTradeNo ?? OUT_TRADE_NO },
    },
  };
}

function refundEvent(overrides: {
  id?: string;
  refundId?: string;
  refundAmount?: number | null;
  refundCurrency?: string;
  transactionAmountPaid?: number;
  transactionCurrency?: string;
} = {}) {
  const obj: Record<string, unknown> = {
    id: overrides.refundId ?? "ref_reliability_1",
    status: "succeeded",
    refund_currency: overrides.refundCurrency ?? "usd",
    order_id: "ord_reliability_1",
    order: { id: "ord_reliability_1", amount: 149, currency: "usd" },
  };
  if (overrides.refundAmount !== null) obj.refund_amount = overrides.refundAmount ?? 149;
  if (overrides.transactionAmountPaid != null) {
    obj.transaction = {
      id: "tran_reliability_1",
      amount_paid: overrides.transactionAmountPaid,
      currency: overrides.transactionCurrency ?? "USD",
      order: "ord_reliability_1",
    };
  }
  return {
    id: overrides.id ?? "evt_refund_1",
    eventType: "refund.created",
    created_at: 1764547300,
    object: obj,
  };
}

interface MembershipParam {
  status?: string;
  attempts?: number;
  code?: string;
  periodEnd?: string;
}
interface RefundsParam {
  items: Record<string, { currency?: string; amountCents?: number }>;
  lastClassification?: string;
  lastCumulativeCents?: number;
  needsReview?: boolean;
}
interface RefundRecomputeParam {
  status?: string;
  attempts?: number;
  lastError?: string;
}
interface ParsedOrderParam {
  creem: { membership: MembershipParam };
  refunds: RefundsParam;
  refund_recompute: RefundRecomputeParam;
  lifecycle: {
    needsReview?: boolean;
    reviewReason?: string;
    paymentReview: Record<string, unknown> & { status?: string; resolvedReason?: string };
  };
}

function parseParam(order: MockRow): ParsedOrderParam {
  if (typeof order.param !== "string" || !order.param) return {} as ParsedOrderParam;
  return JSON.parse(order.param) as ParsedOrderParam;
}

beforeEach(() => {
  vi.clearAllMocks();
  state.orders.clear();
  state.profiles.clear();
  state.rpcCalls = [];
  state.rpcFault = { setPeriod: false, extend: false, recompute: false };
  state.writes = 0;
  state.ledger.clear();
  h.queueNotificationMock.mockResolvedValue(7);
});

describe("R38.1 支付成功但会员未开通的修复", () => {
  it("正常付款 → 200、订单 paid、会员开通、账本 processed", async () => {
    seedOrder();
    seedProfile();

    const res = await post(checkoutEvent());
    expect(res.status).toBe(200);

    const order = state.orders.get(OUT_TRADE_NO)!;
    expect(order.payment_status).toBe("paid");
    expect(Date.parse(String(order.period_end))).toBe(Date.parse("2027-01-01T00:00:00Z"));
    const profile = state.profiles.get(USER_ID)!;
    expect(profile.plan).toBe("lite");
    expect(profile.subscription_status).toBe("active");
    expect(parseParam(order).creem.membership.status).toBe("granted");
    expect(state.ledger.get("evt_checkout_1")?.status).toBe("processed");
    expect(h.queueNotificationMock).toHaveBeenCalledTimes(1);
  });

  it("会员 RPC 临时失败 → 500、账本 failed（不是 processed）、订单 paid 但权益未开通，并写 failed 标记", async () => {
    seedOrder();
    seedProfile();
    state.rpcFault.setPeriod = true;

    const res = await post(checkoutEvent());
    expect(res.status).toBe(500);

    const order = state.orders.get(OUT_TRADE_NO)!;
    expect(order.payment_status).toBe("paid");
    expect(order.period_end).toBeNull();
    const marker = parseParam(order).creem.membership;
    expect(marker.status).toBe("failed");
    expect(marker.attempts).toBe(1);
    expect(marker.periodEnd).toBe("2027-01-01T00:00:00Z");
    expect(state.profiles.get(USER_ID)!.plan).toBe("free");
    // 关键：事件账本必须是 failed（允许重放），绝不能 processed
    expect(state.ledger.get("evt_checkout_1")?.status).toBe("failed");
    expect(h.queueNotificationMock).not.toHaveBeenCalled();
  });

  it("RPC 恢复后重投（账本 retry）→ 200、正确补开会员且只开通一次", async () => {
    seedOrder();
    seedProfile();
    state.rpcFault.setPeriod = true;
    expect((await post(checkoutEvent())).status).toBe(500);
    expect(state.ledger.get("evt_checkout_1")?.status).toBe("failed");

    // 数据库恢复后 Creem 重投同一事件（同一 event id）
    state.rpcFault.setPeriod = false;
    const res = await post(checkoutEvent());
    expect(res.status).toBe(200);

    const order = state.orders.get(OUT_TRADE_NO)!;
    expect(order.payment_status).toBe("paid");
    expect(Date.parse(String(order.period_end))).toBe(Date.parse("2027-01-01T00:00:00Z"));
    const profile = state.profiles.get(USER_ID)!;
    expect(profile.plan).toBe("lite");
    expect(profile.current_period_end).toBe("2027-01-01T00:00:00Z");
    expect(parseParam(order).creem.membership.status).toBe("granted");
    expect(state.ledger.get("evt_checkout_1")?.status).toBe("processed");
    expect(h.queueNotificationMock).toHaveBeenCalledTimes(1);

    // 再次重复（账本 duplicate）→ 200、不再调用 RPC
    const rpcCount = state.rpcCalls.length;
    const third = await post(checkoutEvent());
    expect(third.status).toBe(200);
    expect((await third.json()).duplicate).toBe(true);
    expect(state.rpcCalls.length).toBe(rpcCount);
  });

  it("重复付款事件（新 event id）→ 不重复延长会员周期", async () => {
    seedOrder();
    seedProfile();
    expect((await post(checkoutEvent({ id: "evt_checkout_a" }))).status).toBe(200);
    const profileAfterFirst = { ...state.profiles.get(USER_ID)! };
    const rpcAfterFirst = state.rpcCalls.length;

    const res = await post(checkoutEvent({ id: "evt_checkout_b" }));
    expect(res.status).toBe(200);
    expect(state.profiles.get(USER_ID)).toEqual(profileAfterFirst);
    expect(state.rpcCalls.length).toBe(rpcAfterFirst);
  });

  it("已被过期清理为 failed 的订单收到真实付款事件 → 仍正确补开会员（不丢已付款用户权益）", async () => {
    seedOrder({
      payment_status: "failed",
      param: JSON.stringify({
        creem: { checkoutId: "ch_reliability_1" },
        lifecycle: { expired: true, expiredAt: "2026-12-02T00:00:00Z", reason: "checkout_expired" },
      }),
    });
    seedProfile();

    const res = await post(checkoutEvent());
    expect(res.status).toBe(200);
    const order = state.orders.get(OUT_TRADE_NO)!;
    expect(order.payment_status).toBe("paid");
    expect(Date.parse(String(order.period_end))).toBe(Date.parse("2027-01-01T00:00:00Z"));
    expect(state.profiles.get(USER_ID)!.plan).toBe("lite");
  });

  it("Owner 永久 Pro（active + current_period_end=NULL）不受支付事件影响，且返回 200 ignored 而不是 500 死循环", async () => {
    seedOrder();
    seedProfile({ plan: "pro", subscription_status: "active", current_period_end: null });

    const res = await post(checkoutEvent());
    expect(res.status).toBe(200);

    // 永久权益完全未被改写
    const profile = state.profiles.get(USER_ID)!;
    expect(profile).toEqual({ plan: "pro", subscription_status: "active", current_period_end: null });
    // 订单已收款、会员被永久拒绝（不谎报成功）
    const order = state.orders.get(OUT_TRADE_NO)!;
    expect(order.payment_status).toBe("paid");
    expect(parseParam(order).creem.membership.status).toBe("rejected");
    expect(parseParam(order).creem.membership.code).toBe("MEMBERSHIP_PERMANENT_IMMUTABLE");
    // 已付款但被永久拒绝 → 写入管理员待处理状态（金额/订单号/原因/状态）
    const lifecycle = parseParam(order).lifecycle;
    expect(lifecycle.needsReview).toBe(true);
    expect(lifecycle.reviewReason).toBe("payment_rejected");
    expect(lifecycle.paymentReview).toMatchObject({
      status: "manual_action_required",
      reasonCode: "MEMBERSHIP_PERMANENT_IMMUTABLE",
      orderNo: OUT_TRADE_NO,
      paidAmount: 1.49,
      currency: "USD",
    });
    expect(typeof lifecycle.paymentReview.detectedAt).toBe("string");
    // 账本记 ignored 并留原因；收款快照仍记录
    expect(state.ledger.get("evt_checkout_1")?.status).toBe("ignored");
    expect(state.ledger.get("evt_checkout_1")?.detail).toContain("MEMBERSHIP_PERMANENT_IMMUTABLE");
    expect(h.recordPaymentMock).toHaveBeenCalledTimes(1);
    expect(h.queueNotificationMock).not.toHaveBeenCalled();
  });

  it("永久拒绝的已付款订单完成人工退款 → 订单 refunded、paymentReview 置 resolved、needsReview 清除", async () => {
    seedOrder();
    seedProfile({ plan: "pro", subscription_status: "active", current_period_end: null });
    expect((await post(checkoutEvent())).status).toBe(200);

    const res = await post(refundEvent({ id: "evt_owner_refund", refundId: "ref_owner_1", refundAmount: 149 }));
    expect(res.status).toBe(200);
    const order = state.orders.get(OUT_TRADE_NO)!;
    expect(order.payment_status).toBe("refunded");
    expect(order.refund_status).toBe("succeeded");
    const lifecycle = parseParam(order).lifecycle;
    expect(lifecycle.paymentReview.status).toBe("resolved");
    expect(lifecycle.paymentReview.resolvedReason).toBe("refund_completed");
    expect(lifecycle.needsReview).toBe(false);
    // 永久权益仍未被改写
    expect(state.profiles.get(USER_ID)).toEqual({
      plan: "pro",
      subscription_status: "active",
      current_period_end: null,
    });
  });
});

describe("R38.1 退款重算失败与重试", () => {
  beforeEach(() => {
    seedOrder({ payment_status: "paid", trade_no: "ord_reliability_1", period_end: "2027-01-01T00:00:00Z" });
    seedProfile({ plan: "lite", subscription_status: "active", current_period_end: "2027-01-01T00:00:00Z" });
  });

  it("全额退款但会员重算失败 → 500、不标记 processed、refund_recompute=pending 可供重试", async () => {
    state.rpcFault.recompute = true;

    const res = await post(refundEvent());
    expect(res.status).toBe(500);

    const order = state.orders.get(OUT_TRADE_NO)!;
    expect(order.payment_status).toBe("refunded");
    expect(order.refund_status).toBe("succeeded");
    const param = parseParam(order);
    expect(param.refund_recompute.status).toBe("pending");
    expect(param.refund_recompute.attempts).toBe(1);
    expect(param.refund_recompute.lastError).toContain("unavailable");
    // 会员尚未降级（重算失败），但权益确实仍需重算 → 账本 failed 允许重投
    expect(state.profiles.get(USER_ID)!.plan).toBe("lite");
    expect(state.ledger.get("evt_refund_1")?.status).toBe("failed");
  });

  it("退款重算恢复后重试 → 200、重算执行一次、标记 done、重复事件幂等", async () => {
    state.rpcFault.recompute = true;
    expect((await post(refundEvent())).status).toBe(500);

    state.rpcFault.recompute = false;
    const res = await post(refundEvent());
    expect(res.status).toBe(200);
    const order = state.orders.get(OUT_TRADE_NO)!;
    expect(order.payment_status).toBe("refunded");
    expect(parseParam(order).refund_recompute.status).toBe("done");
    expect(state.profiles.get(USER_ID)!.plan).toBe("free");
    expect(state.ledger.get("evt_refund_1")?.status).toBe("processed");

    // 同一事件重复投递（账本 duplicate）
    const dup = await post(refundEvent());
    expect(dup.status).toBe(200);
    // 新事件 id 但同一退款 id（手工重发）→ 幂等 duplicate 分支，不重复累计/重算
    const recomputeCallsBefore = state.rpcCalls.filter((c) => c.fn === "recompute_membership_after_refund").length;
    const resend = await post(refundEvent({ id: "evt_refund_manual", refundId: "ref_reliability_1" }));
    expect(resend.status).toBe(200);
    expect(state.rpcCalls.filter((c) => c.fn === "recompute_membership_after_refund").length).toBe(recomputeCallsBefore);
    const param = parseParam(state.orders.get(OUT_TRADE_NO)!);
    expect(param.refunds.lastCumulativeCents).toBe(149);
    expect(Object.keys(param.refunds.items)).toHaveLength(1);
  });

  it("退款事件缺少 refund_amount → 200 ignored，不误判为全额、不撤销会员", async () => {
    const res = await post(refundEvent({ refundAmount: null }));
    expect(res.status).toBe(200);
    const order = state.orders.get(OUT_TRADE_NO)!;
    expect(order.payment_status).toBe("paid");
    expect(state.profiles.get(USER_ID)!.plan).toBe("lite");
    expect(state.ledger.get("evt_refund_1")?.status).toBe("ignored");
  });
});

describe("R38.1 部分退款", () => {
  beforeEach(() => {
    seedOrder({ payment_status: "paid", trade_no: "ord_reliability_1", period_end: "2027-01-01T00:00:00Z" });
    seedProfile({ plan: "lite", subscription_status: "active", current_period_end: "2027-01-01T00:00:00Z" });
  });

  it("小额部分退款 → 不误判为全额：订单保持 paid、不重算会员、保留原始金额/币种/交易关联", async () => {
    const res = await post(refundEvent({ refundAmount: 50, transactionAmountPaid: 149 }));
    expect(res.status).toBe(200);

    const order = state.orders.get(OUT_TRADE_NO)!;
    expect(order.payment_status).toBe("paid");
    expect(order.refund_status).toBeNull();
    const param = parseParam(order);
    expect(param.refunds.lastClassification).toBe("partial");
    expect(param.refunds.lastCumulativeCents).toBe(50);
    expect(param.refunds.items.ref_reliability_1).toMatchObject({
      amountCents: 50,
      currency: "USD",
      transactionId: "tran_reliability_1",
      transactionAmountPaidCents: 149,
      denominatorCents: 149,
    });
    expect(state.profiles.get(USER_ID)!.plan).toBe("lite");
    expect(state.rpcCalls.filter((c) => c.fn === "recompute_membership_after_refund")).toHaveLength(0);
  });

  it("多次部分退款累计达到全额 → 才按全额退款规则标记 refunded 并重算会员", async () => {
    const first = await post(
      refundEvent({ id: "evt_refund_p1", refundId: "ref_p1", refundAmount: 50, transactionAmountPaid: 149 })
    );
    expect(first.status).toBe(200);
    expect(state.orders.get(OUT_TRADE_NO)!.payment_status).toBe("paid");

    const second = await post(
      refundEvent({ id: "evt_refund_p2", refundId: "ref_p2", refundAmount: 99, transactionAmountPaid: 149 })
    );
    expect(second.status).toBe(200);

    const order = state.orders.get(OUT_TRADE_NO)!;
    expect(order.payment_status).toBe("refunded");
    expect(order.refund_status).toBe("succeeded");
    const param = parseParam(order);
    expect(param.refunds.lastClassification).toBe("full");
    expect(param.refunds.lastCumulativeCents).toBe(149);
    expect(Object.keys(param.refunds.items)).toHaveLength(2);
    expect(param.refund_recompute.status).toBe("done");
    // 订单 period_end 仍为原值（>= now）但订单已 refunded，重算后无有效订单 → free
    expect(state.profiles.get(USER_ID)!.plan).toBe("free");
    expect(state.rpcCalls.filter((c) => c.fn === "recompute_membership_after_refund")).toHaveLength(1);
  });

  it("重复部分退款事件（同退款 id）→ 不重复累计", async () => {
    expect((await post(refundEvent({ id: "evt_p1", refundId: "ref_p1", refundAmount: 50, transactionAmountPaid: 149 }))).status).toBe(200);
    expect((await post(refundEvent({ id: "evt_p1_resend", refundId: "ref_p1", refundAmount: 50, transactionAmountPaid: 149 }))).status).toBe(200);
    const param = parseParam(state.orders.get(OUT_TRADE_NO)!);
    expect(param.refunds.lastCumulativeCents).toBe(50);
    expect(Object.keys(param.refunds.items)).toHaveLength(1);
  });

  it("跨币种退款且缺少 transaction.amount_paid 口径 → 不擅自撤销会员，标记 needsReview 待人工核对", async () => {
    const res = await post(
      refundEvent({ refundId: "ref_fx", refundAmount: 12, refundCurrency: "eur" })
    );
    expect(res.status).toBe(200);
    const order = state.orders.get(OUT_TRADE_NO)!;
    expect(order.payment_status).toBe("paid");
    const param = parseParam(order);
    expect(param.refunds.lastClassification).toBe("partial");
    expect(param.refunds.needsReview).toBe(true);
    expect(param.refunds.items.ref_fx.currency).toBe("EUR");
    expect(state.profiles.get(USER_ID)!.plan).toBe("lite");
  });

  it("跨币种全额退款（refund_currency=EUR 且 transaction.amount_paid 同币种相等）→ 正确识别全额", async () => {
    const res = await post(
      refundEvent({
        refundId: "ref_fx_full",
        refundAmount: 1210,
        refundCurrency: "eur",
        transactionAmountPaid: 1210,
        transactionCurrency: "EUR",
      })
    );
    expect(res.status).toBe(200);
    const order = state.orders.get(OUT_TRADE_NO)!;
    expect(order.payment_status).toBe("refunded");
    expect(parseParam(order).refund_recompute.status).toBe("done");
    expect(state.profiles.get(USER_ID)!.plan).toBe("free");
  });
});

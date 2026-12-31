// ===== 支付补偿恢复任务测试（R38.2：租约 / 幂等 / 自动对账 / 人工处理状态）=====
// 覆盖：
//   - 已支付但会员未开通（marker failed）→ 租约 + completeOrder 幂等补开，完成后释放锁
//   - 重试次数耗尽 → 写 lifecycle.recoveryExhausted + needsReview，不无限重试
//   - 并发恢复同一订单 → 只有一次 completeOrder（CAS 租约，另一个 locked）
//   - 永久拒绝（rejected）→ 不重试；补写 paymentReview 人工处理状态（金额/订单号/原因/状态）
//   - 已退款订单不重新开通（NOT_APPLICABLE）
//   - 退款重算未完成 → retryRefundRecompute；耗尽 → 人工待处理状态
//   - 超期 pending：expired → 标 failed + lifecycle.expired（保留订单与 param）
//   - 超期 pending：渠道已付款 + 六项核验通过 → completeOrder 自动对账（recovered）
//   - 超期 pending：渠道已付款但核验不一致 → needs_review（不授予权益，不清理订单）
//   - 超期 pending：无法核验 / 未付款 → 保留 pending
//   - 支付结果页主动对账：15s 节流 + 成功后重读订单
//   - 失败原因与时间落库（membership / refund_recompute / lifecycle）

import { describe, it, expect, vi, beforeEach } from "vitest";

const h = vi.hoisted(() => ({
  orders: new Map<string, Record<string, unknown>>(),
  faults: { select: false, update: false },
  writes: [] as Array<{ patch: Record<string, unknown>; filters: Array<[string, unknown]> }>,
  completeOrderMock: vi.fn(),
  retryRefundRecomputeMock: vi.fn(),
  getCreemCheckoutMock: vi.fn(),
  getCreemSubscriptionMock: vi.fn(),
  configMock: vi.fn(),
}));

vi.mock("@/lib/orders/service", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/orders/service")>();
  return {
    ...actual,
    completeOrder: h.completeOrderMock,
    retryRefundRecompute: h.retryRefundRecomputeMock,
  };
});

vi.mock("@/lib/creem/client", () => ({
  getCreemCheckout: (...args: unknown[]) => h.getCreemCheckoutMock(...args),
  getCreemSubscription: (...args: unknown[]) => h.getCreemSubscriptionMock(...args),
}));

vi.mock("@/lib/creem/config", () => ({
  getCreemConfig: () => h.configMock(),
  getCreemProductIds: (mode: string) =>
    mode === "live"
      ? { lite: "prod_lite_live", pro: "prod_pro_live", custom: "prod_custom_live" }
      : { lite: "prod_lite_test", pro: "prod_pro_test", custom: "prod_custom_test" },
}));

vi.mock("@/lib/supabase/admin", () => ({
  getAdminClient: () => makeAdmin(),
}));

function matchRow(
  row: Record<string, unknown>,
  filters: Array<[string, unknown]>
): boolean {
  return filters.every(([col, val]) => {
    if (col.startsWith("__lt:")) {
      const key = col.slice(5);
      return typeof row[key] === "string" && String(row[key]) < String(val);
    }
    if (val === null) return row[col] == null;
    return row[col] === val;
  });
}

function makeAdmin() {
  return {
    from(table: string) {
      if (table !== "orders") throw new Error(`unexpected table: ${table}`);
      return {
        select(columns?: string) {
          const filters: Array<[string, unknown]> = [];
          let limitCount: number | null = null;
          const api: Record<string, unknown> = {
            eq(col: string, val: unknown) {
              filters.push([col, val]);
              return api;
            },
            lt(col: string, val: unknown) {
              filters.push([`__lt:${col}`, val]);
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
              if (h.faults.select) {
                return { data: null, error: { code: "XX000", message: "db unavailable" } };
              }
              const rows = [...h.orders.values()].filter((r) => matchRow(r, filters));
              if (rows.length !== 1) {
                return { data: null, error: { code: "PGRST116", message: "0 rows" } };
              }
              if (columns === "payment_status") {
                return { data: { payment_status: rows[0].payment_status }, error: null };
              }
              return { data: { ...rows[0] }, error: null };
            },
            then(resolve: (v: unknown) => void, reject: (e: unknown) => void) {
              if (h.faults.select) {
                Promise.resolve({ data: null, error: { code: "XX000", message: "db unavailable" } }).then(
                  resolve,
                  reject
                );
                return;
              }
              const rows = [...h.orders.values()].filter((r) => matchRow(r, filters));
              const out = limitCount != null ? rows.slice(0, limitCount) : rows;
              Promise.resolve({ data: out.map((r) => ({ ...r })), error: null }).then(
                resolve,
                reject
              );
            },
          };
          return api;
        },
        update(patch: Record<string, unknown>) {
          const filters: Array<[string, unknown]> = [];
          const run = () => {
            if (h.faults.update) return [];
            const rows = [...h.orders.values()].filter((r) => matchRow(r, filters));
            for (const row of rows) Object.assign(row, patch);
            h.writes.push({ patch, filters: filters.map((f) => [f[0], f[1]]) });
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
                  if (h.faults.update) {
                    return { data: null, error: { code: "XX000", message: "update failed" } };
                  }
                  const rows = run();
                  if (rows.length !== 1) {
                    return { data: null, error: { code: "PGRST116", message: "0 rows updated" } };
                  }
                  return { data: { ...rows[0] }, error: null };
                },
              };
            },
            then(resolve: (v: unknown) => void, reject: (e: unknown) => void) {
              run();
              Promise.resolve({ data: null, error: null }).then(resolve, reject);
            },
          };
          return api;
        },
      };
    },
  };
}

import {
  recoverPayments,
  recoverMembershipOrder,
  recoverRefundOrder,
  recoverPendingOrder,
  maybeReconcileOwnPendingOrder,
  RECOVERY_LOCK_TTL_MS,
} from "./recovery";
import { MEMBERSHIP_RECOVERY_MAX_ATTEMPTS } from "./service";

const NOW = new Date("2026-12-01T12:00:00Z");
const OUT = "S20261101120000RECOV1";

function baseOrder(overrides: Record<string, unknown> = {}) {
  return {
    id: "o1",
    user_id: "u1",
    out_trade_no: OUT,
    plan: "lite",
    amount: 1.49,
    currency: "USD",
    payment_channel: "creem",
    payment_status: "paid",
    refund_status: null,
    refund_amount: null,
    refunded_at: null,
    period_end: "2027-01-01T00:00:00Z",
    param: null as string | null,
    paid_at: "2026-11-01T00:05:00Z",
    created_at: "2026-11-01T00:00:00Z",
    ...overrides,
  };
}

function put(order: Record<string, unknown>) {
  h.orders.set(String(order.out_trade_no), order);
  return order;
}

function getOrder(outTradeNo = OUT) {
  return h.orders.get(outTradeNo)!;
}

function parseParam(outTradeNo = OUT): Record<string, unknown> {
  const raw = getOrder(outTradeNo).param;
  return raw ? (JSON.parse(String(raw)) as Record<string, unknown>) : {};
}

function validCheckout(over: Record<string, unknown> = {}) {
  return {
    id: "ch_1",
    mode: "live",
    status: "completed",
    requestId: OUT,
    metadata: { out_trade_no: OUT, plan: "lite", user_id: "u1", order_id: "o1" },
    productId: "prod_lite_live",
    customerId: "cus_1",
    subscriptionId: "sub_1",
    order: {
      id: "ord_1",
      status: "paid",
      amount: 149,
      amountPaid: 149,
      currency: "USD",
      productId: "prod_lite_live",
      customerId: "cus_1",
      transactionId: "tx_1",
    },
    ...over,
  };
}

function validSubscription(over: Record<string, unknown> = {}) {
  return {
    id: "sub_1",
    status: "active",
    productId: "prod_lite_live",
    customerId: "cus_1",
    currentPeriodStart: "2026-11-01T00:00:00Z",
    currentPeriodEnd: "2026-12-31T00:00:00Z",
    lastTransactionId: "tx_1",
    metadata: { user_id: "u1" },
    ...over,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  h.orders.clear();
  h.writes = [];
  h.faults.select = false;
  h.faults.update = false;
  h.configMock.mockReturnValue({ apiKey: "k", apiBase: "https://api.creem.io/v1", mode: "live" });
  h.completeOrderMock.mockResolvedValue({ ok: true, membership: "granted", retryable: false });
  h.retryRefundRecomputeMock.mockResolvedValue({ ok: true, membershipRecompute: "done" });
  h.getCreemCheckoutMock.mockResolvedValue(validCheckout());
  h.getCreemSubscriptionMock.mockResolvedValue(validSubscription());
});

describe("recoverPayments：会员补开", () => {
  it("已 paid 且 marker=failed → 调用 completeOrder 补开（携带已存周期），完成后释放租约", async () => {
    put(
      baseOrder({
        period_end: null,
        param: JSON.stringify({
          creem: {
            checkoutId: "ch_1",
            membership: {
              status: "failed",
              attempts: 2,
              lastAttemptAt: "2026-12-01T00:00:00Z",
              periodEnd: "2027-02-01T00:00:00Z",
              lastError: "rpc timeout",
            },
          },
        }),
      })
    );
    const summary = await recoverPayments(NOW);
    expect(summary.membership.retried).toBe(1);
    expect(summary.membership.recovered).toBe(1);
    expect(h.completeOrderMock).toHaveBeenCalledWith(
      expect.objectContaining({
        outTradeNo: OUT,
        paidAmount: 1.49,
        periodEndIso: "2027-02-01T00:00:00Z",
      })
    );
    const param = parseParam();
    expect((param.recovery as Record<string, unknown> | undefined)?.lock).toBeUndefined();
    // 原台账字段保留
    expect((param.creem as Record<string, unknown>).checkoutId).toBe("ch_1");
  });

  it("成功开通（marker=granted）的订单不重复处理、不重复延长", async () => {
    put(
      baseOrder({
        param: JSON.stringify({
          creem: { membership: { status: "granted", attempts: 1, lastAttemptAt: "2026-11-01T00:00:00Z" } },
        }),
      })
    );
    const summary = await recoverPayments(NOW);
    expect(summary.membership.retried).toBe(0);
    expect(h.completeOrderMock).not.toHaveBeenCalled();
  });

  it("重试次数耗尽 → 跳过（skippedExhausted）+ 写管理员待处理状态（含动作/次数/时间）", async () => {
    put(
      baseOrder({
        period_end: null,
        param: JSON.stringify({
          creem: {
            membership: {
              status: "failed",
              attempts: MEMBERSHIP_RECOVERY_MAX_ATTEMPTS,
              lastAttemptAt: "2026-12-01T00:00:00Z",
              periodEnd: "2027-02-01T00:00:00Z",
            },
          },
        }),
      })
    );
    const summary = await recoverPayments(NOW);
    expect(summary.membership.skippedExhausted).toBe(1);
    expect(h.completeOrderMock).not.toHaveBeenCalled();
    const lifecycle = parseParam().lifecycle as Record<string, unknown>;
    expect(lifecycle.needsReview).toBe(true);
    expect(lifecycle.reviewReason).toBe("membership_recovery_exhausted");
    expect(lifecycle.recoveryExhausted).toMatchObject({
      action: "membership",
      attempts: MEMBERSHIP_RECOVERY_MAX_ATTEMPTS,
      at: NOW.toISOString(),
    });
  });

  it("并发恢复同一订单：CAS 租约只允许一个任务执行 completeOrder，另一个 locked", async () => {
    put(
      baseOrder({
        period_end: null,
        param: JSON.stringify({
          creem: {
            membership: { status: "failed", attempts: 1, lastAttemptAt: "2026-11-01T00:00:00Z" },
          },
        }),
      })
    );
    const [a, b] = await Promise.all([
      recoverMembershipOrder(OUT, { now: NOW, ignoreGrace: true }),
      recoverMembershipOrder(OUT, { now: NOW, ignoreGrace: true }),
    ]);
    expect(h.completeOrderMock).toHaveBeenCalledTimes(1);
    const statuses = [a.status, b.status].sort();
    expect(statuses).toEqual(["locked", "recovered"]);
    expect(parseParam().recovery).toBeUndefined();
  });

  it("未过期的租约持有中 → locked，不调用 completeOrder；过期租约可接手", async () => {
    const futureExpiry = new Date(NOW.getTime() + RECOVERY_LOCK_TTL_MS).toISOString();
    put(
      baseOrder({
        period_end: null,
        param: JSON.stringify({
          recovery: {
            lock: { token: "other", action: "membership", acquiredAt: NOW.toISOString(), expiresAt: futureExpiry },
          },
          creem: {
            membership: { status: "failed", attempts: 1, lastAttemptAt: "2026-11-01T00:00:00Z" },
          },
        }),
      })
    );
    const locked = await recoverMembershipOrder(OUT, { now: NOW, ignoreGrace: true });
    expect(locked.status).toBe("locked");
    expect(h.completeOrderMock).not.toHaveBeenCalled();

    // 租约过期后新任务可接手
    const later = new Date(NOW.getTime() + RECOVERY_LOCK_TTL_MS + 1000);
    const taken = await recoverMembershipOrder(OUT, { now: later, ignoreGrace: true });
    expect(taken.status).toBe("recovered");
    expect(h.completeOrderMock).toHaveBeenCalledTimes(1);
  });

  it("重复 Cron 扫描（第二次执行）不为已成功订单再次补开", async () => {
    put(
      baseOrder({
        period_end: null,
        param: JSON.stringify({
          creem: {
            membership: { status: "failed", attempts: 2, lastAttemptAt: "2026-11-01T00:00:00Z" },
          },
        }),
      })
    );
    h.completeOrderMock.mockImplementation(async () => {
      // 模拟 completeOrder 成功写入 granted 标记
      const order = getOrder();
      const param = parseParam();
      param.creem = {
        ...(param.creem as Record<string, unknown>),
        membership: { status: "granted", attempts: 3, lastAttemptAt: NOW.toISOString() },
      };
      order.param = JSON.stringify(param);
      order.period_end = "2027-01-01T00:00:00Z";
      return { ok: true, membership: "granted", retryable: false };
    });
    const first = await recoverPayments(NOW);
    const second = await recoverPayments(NOW);
    expect(first.membership.recovered).toBe(1);
    expect(second.membership.retried).toBe(0);
    expect(h.completeOrderMock).toHaveBeenCalledTimes(1);
  });

  it("永久拒绝（rejected）→ 不重试；补写人工处理状态（订单号/实付金额/原因/状态）", async () => {
    put(
      baseOrder({
        param: JSON.stringify({
          creem: {
            membership: {
              status: "rejected",
              attempts: 1,
              lastAttemptAt: "2026-11-01T00:01:00Z",
              code: "MEMBERSHIP_PERMANENT_IMMUTABLE",
              reason: "permanent entitlement is not changed by payment events",
            },
          },
        }),
      })
    );
    const summary = await recoverPayments(NOW);
    expect(summary.membership.retried).toBe(0);
    expect(h.completeOrderMock).not.toHaveBeenCalled();
    const lifecycle = parseParam().lifecycle as Record<string, unknown>;
    expect(lifecycle.needsReview).toBe(true);
    expect(lifecycle.reviewReason).toBe("payment_rejected");
    expect(lifecycle.paymentReview).toMatchObject({
      status: "manual_action_required",
      reasonCode: "MEMBERSHIP_PERMANENT_IMMUTABLE",
      orderNo: OUT,
      paidAmount: 1.49,
      currency: "USD",
      paidAt: "2026-11-01T00:05:00Z",
    });
    expect(typeof (lifecycle.paymentReview as Record<string, unknown>).detectedAt).toBe("string");
  });

  it("已退款订单不会被 recovery 重新开通（NOT_APPLICABLE）", async () => {
    put(baseOrder({ payment_status: "refunded", refund_status: "succeeded" }));
    const out = await recoverMembershipOrder(OUT, { now: NOW, ignoreGrace: true });
    expect(out.status).toBe("skipped");
    expect(out.code).toBe("NOT_APPLICABLE");
    expect(h.completeOrderMock).not.toHaveBeenCalled();
  });

  it("补开返回 rejected → needs_review，并写 lifecycle 待人工处理", async () => {
    put(
      baseOrder({
        period_end: null,
        param: JSON.stringify({
          creem: {
            membership: { status: "failed", attempts: 1, lastAttemptAt: "2026-11-01T00:00:00Z" },
          },
        }),
      })
    );
    h.completeOrderMock.mockResolvedValue({
      ok: false,
      membership: "rejected",
      retryable: false,
      code: "PLAN_DOWNGRADE_NOT_ALLOWED",
      error: "pro > lite",
    });
    const out = await recoverMembershipOrder(OUT, { now: NOW, ignoreGrace: true });
    expect(out.status).toBe("needs_review");
    expect(out.code).toBe("PLAN_DOWNGRADE_NOT_ALLOWED");
    const lifecycle = parseParam().lifecycle as Record<string, unknown>;
    expect(lifecycle.needsReview).toBe(true);
    expect(lifecycle.reviewReason).toBe("payment_rejected");
    // 租约已释放
    expect(parseParam().recovery).toBeUndefined();
  });

  it("补开抛异常 → failed + RECOVERY_EXCEPTION，租约仍被释放", async () => {
    put(
      baseOrder({
        period_end: null,
        param: JSON.stringify({
          creem: {
            membership: { status: "failed", attempts: 1, lastAttemptAt: "2026-11-01T00:00:00Z" },
          },
        }),
      })
    );
    h.completeOrderMock.mockRejectedValue(new Error("boom"));
    const out = await recoverMembershipOrder(OUT, { now: NOW, ignoreGrace: true });
    expect(out.status).toBe("failed");
    expect(out.code).toBe("RECOVERY_EXCEPTION");
    expect(parseParam().recovery).toBeUndefined();
  });

  it("刚支付（marker=pending 且在 10min 冷却内）→ FRESH_PAYMENT 不抢跑", async () => {
    put(
      baseOrder({
        paid_at: new Date(NOW.getTime() - 60_000).toISOString(),
        period_end: null,
        param: JSON.stringify({
          creem: {
            membership: { status: "pending", attempts: 1, lastAttemptAt: NOW.toISOString() },
          },
        }),
      })
    );
    const out = await recoverMembershipOrder(OUT, { now: NOW });
    expect(out.status).toBe("skipped");
    expect(out.code).toBe("FRESH_PAYMENT");
    expect(h.completeOrderMock).not.toHaveBeenCalled();
  });
});

describe("recoverPayments：退款重算补偿", () => {
  it("refunded 且 refund_recompute=pending → 调用 retryRefundRecompute，完成后释放租约", async () => {
    const outNo = "S20261101120000REFUND";
    put(
      baseOrder({
        out_trade_no: outNo,
        payment_status: "refunded",
        refund_status: "succeeded",
        param: JSON.stringify({
          refund_recompute: { status: "pending", attempts: 1, at: "2026-11-02T00:00:00Z", lastError: "db down" },
        }),
      })
    );
    const summary = await recoverPayments(NOW);
    expect(summary.refunds.retried).toBe(1);
    expect(summary.refunds.recovered).toBe(1);
    expect(h.retryRefundRecomputeMock).toHaveBeenCalledWith(outNo);
    expect((parseParam(outNo).recovery as Record<string, unknown> | undefined)?.lock).toBeUndefined();
  });

  it("退款重算完成（done）→ 跳过", async () => {
    const outNo = "S20261101120000REFUND2";
    put(
      baseOrder({
        out_trade_no: outNo,
        payment_status: "refunded",
        param: JSON.stringify({ refund_recompute: { status: "done", attempts: 1, at: "2026-11-02T00:00:00Z" } }),
      })
    );
    const summary = await recoverPayments(NOW);
    expect(summary.refunds.retried).toBe(0);
    expect(h.retryRefundRecomputeMock).not.toHaveBeenCalled();
  });

  it("退款重算次数耗尽 → skippedExhausted + 管理员待处理标记", async () => {
    const outNo = "S20261101120000REFUND3";
    put(
      baseOrder({
        out_trade_no: outNo,
        payment_status: "refunded",
        param: JSON.stringify({
          refund_recompute: { status: "pending", attempts: 24, at: "2026-11-02T00:00:00Z", lastError: "rpc" },
        }),
      })
    );
    const summary = await recoverPayments(NOW);
    expect(summary.refunds.skippedExhausted).toBe(1);
    expect(h.retryRefundRecomputeMock).not.toHaveBeenCalled();
    const lifecycle = parseParam(outNo).lifecycle as Record<string, unknown>;
    expect(lifecycle.reviewReason).toBe("refund_recompute_recovery_exhausted");
    expect(lifecycle.recoveryExhausted).toMatchObject({ action: "refund_recompute", attempts: 24 });
  });

  it("另一任务正在执行退款重算（IN_PROGRESS）→ locked 统计", async () => {
    const outNo = "S20261101120000REFUND4";
    put(
      baseOrder({
        out_trade_no: outNo,
        payment_status: "refunded",
        param: JSON.stringify({
          refund_recompute: { status: "pending", attempts: 1, at: "2026-11-02T00:00:00Z" },
        }),
      })
    );
    h.retryRefundRecomputeMock.mockResolvedValue({
      ok: false,
      membershipRecompute: "pending",
      code: "MEMBERSHIP_RECOMPUTE_IN_PROGRESS",
      retryable: true,
      error: "in progress",
    });
    const summary = await recoverPayments(NOW);
    expect(summary.refunds.locked).toBe(1);
    expect(summary.refunds.failed).toBe(0);
  });

  it("非 refunded 订单 → recoverRefundOrder NOT_APPLICABLE", async () => {
    put(baseOrder());
    const out = await recoverRefundOrder(OUT, { now: NOW });
    expect(out.code).toBe("NOT_APPLICABLE");
  });
});

describe("recoverPayments：超期 pending 订单核验（不删除、不碰已付款）", () => {
  const PEND = "S20261101120000PEND";
  const oldPending = (extra: Record<string, unknown> = {}, param: Record<string, unknown> = { creem: { checkoutId: "ch_old" } }) =>
    put(
      baseOrder({
        out_trade_no: PEND,
        payment_status: "pending",
        period_end: null,
        paid_at: null,
        created_at: "2026-11-01T00:00:00Z",
        param: JSON.stringify(param),
        ...extra,
      })
    );

  it("Creem 确认 checkout expired 且超过 24h → 标记 failed + lifecycle.expired=true（保留订单与 param 其他字段）", async () => {
    oldPending({}, { creem: { checkoutId: "ch_old" }, purchase_type: "new" });
    h.getCreemCheckoutMock.mockResolvedValue(validCheckout({ status: "expired", order: null }));

    const summary = await recoverPayments(NOW);
    expect(summary.pendingExpiry.expired).toBe(1);
    const order = getOrder(PEND);
    expect(order.payment_status).toBe("failed");
    const param = parseParam(PEND);
    expect((param.lifecycle as Record<string, unknown>).expired).toBe(true);
    expect((param.lifecycle as Record<string, unknown>).checkoutStatus).toBe("expired");
    expect((param.creem as Record<string, unknown>).checkoutId).toBe("ch_old");
    expect(param.purchase_type).toBe("new");
    expect(h.completeOrderMock).not.toHaveBeenCalled();
  });

  it("Creem 显示 completed 且六项核验全部通过 → 自动对账 completeOrder 补开权益（recovered）", async () => {
    oldPending(
      { period_end: null },
      { creem: { checkout_id: "ch_1" } } // 兼容 create 路由写入的 snake_case 键名
    );

    const summary = await recoverPayments(NOW);
    expect(summary.pendingExpiry.reconciled).toBe(1);
    expect(summary.pendingExpiry.needsReview).toBe(0);
    expect(h.completeOrderMock).toHaveBeenCalledWith(
      expect.objectContaining({
        outTradeNo: PEND,
        tradeNo: "ord_1",
        apiTradeNo: "sub_1",
        paidAmount: 1.49,
        periodEndIso: "2026-12-31T00:00:00Z",
      })
    );
    const lifecycle = parseParam(PEND).lifecycle as Record<string, unknown>;
    expect(lifecycle.reconciledVia).toBe("cron");
    expect(lifecycle.needsReview).toBe(false);
    expect(lifecycle.lastCheckoutStatus).toBe("completed");
  });

  it("Creem 显示完成但金额不一致 → needs_review（不授予权益、保留 pending、记录核验原因）", async () => {
    oldPending();
    h.getCreemCheckoutMock.mockResolvedValue(
      validCheckout({
        order: { ...validCheckout().order, amount: 999 },
      })
    );

    const summary = await recoverPayments(NOW);
    expect(summary.pendingExpiry.reconciled).toBe(0);
    expect(summary.pendingExpiry.needsReview).toBe(1);
    expect(h.completeOrderMock).not.toHaveBeenCalled();
    const order = getOrder(PEND);
    expect(order.payment_status).toBe("pending");
    const lifecycle = parseParam(PEND).lifecycle as Record<string, unknown>;
    expect(lifecycle.needsReview).toBe(true);
    expect(lifecycle.reviewReason).toBe("reconcile_verification_failed");
    expect(lifecycle.reconcileReasons).toContain("amount_mismatch");
  });

  it("Creem 显示完成但绑定/商品/订阅不一致 → needs_review（多原因）", async () => {
    oldPending();
    h.getCreemCheckoutMock.mockResolvedValue(
      validCheckout({
        requestId: "other-order",
        metadata: { out_trade_no: "other-order", user_id: "u2" },
        productId: "prod_pro_live",
        order: { ...validCheckout().order, productId: "prod_pro_live" },
        subscriptionId: "sub_x",
      })
    );
    h.getCreemSubscriptionMock.mockResolvedValue(validSubscription({ id: "sub_x", productId: "prod_pro_live" }));

    const summary = await recoverPayments(NOW);
    expect(summary.pendingExpiry.needsReview).toBe(1);
    expect(h.completeOrderMock).not.toHaveBeenCalled();
    const reasons = (parseParam(PEND).lifecycle as Record<string, unknown>)
      .reconcileReasons as string[];
    expect(reasons).toEqual(
      expect.arrayContaining(["order_binding_mismatch", "user_binding_mismatch", "product_mismatch"])
    );
  });

  it("无法核验（无 checkout_id）→ 不清理、不调用 Creem、不标 failed", async () => {
    oldPending({}, { creem: {} });
    const summary = await recoverPayments(NOW);
    expect(summary.pendingExpiry.expired).toBe(0);
    expect(summary.pendingExpiry.skippedUnverified).toBe(1);
    expect(h.getCreemCheckoutMock).not.toHaveBeenCalled();
    expect(getOrder(PEND).payment_status).toBe("pending");
    expect((parseParam(PEND).lifecycle as Record<string, unknown>).unverifiedReason).toBe(
      "missing_checkout_id"
    );
  });

  it("Creem 查询失败 → unverified，保留 pending 并记录原因，不清理", async () => {
    oldPending();
    h.getCreemCheckoutMock.mockResolvedValue(null);
    const summary = await recoverPayments(NOW);
    expect(summary.pendingExpiry.skippedUnverified).toBe(1);
    expect(getOrder(PEND).payment_status).toBe("pending");
    const lifecycle = parseParam(PEND).lifecycle as Record<string, unknown>;
    expect(lifecycle.unverifiedReason).toBe("checkout_lookup_failed");
    expect(typeof lifecycle.lastCheckedAt).toBe("string");
  });

  it("Creem 仍为 pending（未付款）→ 只记录核验时间/状态，不清理", async () => {
    oldPending();
    h.getCreemCheckoutMock.mockResolvedValue(
      validCheckout({ status: "pending", order: { ...validCheckout().order, status: "pending" } })
    );
    const summary = await recoverPayments(NOW);
    expect(summary.pendingExpiry.skippedUnverified).toBe(1);
    expect(summary.pendingExpiry.expired).toBe(0);
    const lifecycle = parseParam(PEND).lifecycle as Record<string, unknown>;
    expect(lifecycle.lastCheckoutStatus).toBe("pending");
    expect(getOrder(PEND).payment_status).toBe("pending");
  });

  it("expired 但订单创建未满 24h → EXPIRED_NOT_DUE，不标记 failed", async () => {
    put(
      baseOrder({
        out_trade_no: PEND,
        payment_status: "pending",
        period_end: null,
        paid_at: null,
        created_at: new Date(NOW.getTime() - 60 * 60 * 1000).toISOString(),
        param: JSON.stringify({ creem: { checkoutId: "ch_old" } }),
      })
    );
    h.getCreemCheckoutMock.mockResolvedValue(validCheckout({ status: "expired", order: null }));
    const out = await recoverPendingOrder(PEND, { now: NOW, source: "admin" });
    expect(out.status).toBe("skipped");
    expect(out.code).toBe("EXPIRED_NOT_DUE");
    expect(getOrder(PEND).payment_status).toBe("pending");
  });

  it("未超过 24h 的 pending 不进入 Cron 扫描", async () => {
    put(
      baseOrder({
        out_trade_no: "S20261130120000FRESH",
        payment_status: "pending",
        period_end: null,
        paid_at: null,
        created_at: "2026-12-01T08:00:00Z",
        param: JSON.stringify({ creem: { checkoutId: "ch_fresh" } }),
      })
    );
    const summary = await recoverPayments(NOW);
    expect(summary.pendingExpiry.scanned).toBe(0);
    expect(h.getCreemCheckoutMock).not.toHaveBeenCalled();
  });
});

describe("maybeReconcileOwnPendingOrder：支付结果页主动对账", () => {
  const PEND = "S20261101120000OWN";

  function pendingOrder(over: Record<string, unknown> = {}) {
    return baseOrder({
      out_trade_no: PEND,
      payment_status: "pending",
      period_end: null,
      paid_at: null,
      created_at: new Date(NOW.getTime() - 60_000).toISOString(),
      param: JSON.stringify({ creem: { checkout_id: "ch_1" } }),
      ...over,
    }) as Record<string, unknown> & { param: string | null };
  }

  it("订单创建 <15s → 不查询渠道（给 webhook 自然到达窗口）", async () => {
    const order = pendingOrder({ created_at: new Date(NOW.getTime() - 5_000).toISOString() });
    const res = await maybeReconcileOwnPendingOrder(order as never, NOW);
    expect(res.attempted).toBe(false);
    expect(h.getCreemCheckoutMock).not.toHaveBeenCalled();
  });

  it("距上次主动对账 <15s → 节流不查询", async () => {
    const order = pendingOrder({
      param: JSON.stringify({
        creem: { checkout_id: "ch_1" },
        lifecycle: { lastReconcileAttemptAt: new Date(NOW.getTime() - 5_000).toISOString() },
      }),
    });
    const res = await maybeReconcileOwnPendingOrder(order as never, NOW);
    expect(res.attempted).toBe(false);
    expect(h.getCreemCheckoutMock).not.toHaveBeenCalled();
  });

  it("核验通过 → 调用 completeOrder 并返回重读后的订单", async () => {
    const order = pendingOrder();
    put({ ...order });
    h.completeOrderMock.mockImplementation(async () => {
      const row = getOrder(PEND);
      row.payment_status = "paid";
      row.payment_channel = "creem";
      return { ok: true, membership: "granted", retryable: false };
    });
    const res = await maybeReconcileOwnPendingOrder(order as never, NOW);
    expect(res.attempted).toBe(true);
    expect(h.completeOrderMock).toHaveBeenCalledTimes(1);
    expect(h.completeOrderMock).toHaveBeenCalledWith(
      expect.objectContaining({ outTradeNo: PEND, tradeNo: "ord_1", apiTradeNo: "sub_1" })
    );
    const lifecycle = parseParam(PEND).lifecycle as Record<string, unknown>;
    expect(lifecycle.lastReconcileAttemptAt).toBe(NOW.toISOString());
    expect(lifecycle.reconciledVia).toBe("status");
  });

  it("已 paid 订单不触发主动对账", async () => {
    const order = pendingOrder({ payment_status: "paid", period_end: "2027-01-01T00:00:00Z" });
    const res = await maybeReconcileOwnPendingOrder(order as never, NOW);
    expect(res.attempted).toBe(false);
    expect(h.getCreemCheckoutMock).not.toHaveBeenCalled();
  });
});

describe("recoverMembershipOrder：查询故障与不存在", () => {
  it("查询故障 → ORDER_QUERY_FAILED（不误报不存在）", async () => {
    h.faults.select = true;
    const out = await recoverMembershipOrder(OUT, { now: NOW, ignoreGrace: true });
    expect(out.status).toBe("failed");
    expect(out.code).toBe("ORDER_QUERY_FAILED");
  });

  it("订单不存在 → skipped ORDER_NOT_FOUND", async () => {
    const out = await recoverMembershipOrder(OUT, { now: NOW, ignoreGrace: true });
    expect(out.status).toBe("skipped");
    expect(out.code).toBe("ORDER_NOT_FOUND");
  });
});

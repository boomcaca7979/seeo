// ===== 部分退款并发安全测试（R38.2）=====
// 真实 orders/service.ts + 内存 orders 表（真实 PostgREST 语义：条件 UPDATE 过滤当前行，
// 未命中返回 PGRST116）。验证：
//   - 两笔并发部分退款：不丢累计、不重复累计、订单保持 paid、不触发会员重算
//   - 并发部分退款累计达到全额：只标记一次 refunded，会员重算单飞（RPC 只执行一次）
//   - 同一退款凭证并发重复到达：只累计一次
//   - 不同币种不直接相加、不误判全额
//   - 退款重算失败后重试：attempts 递增、lastError 记录；done 后不再重复 RPC
//   - 预置 paymentReview 的历史订单：真实全额退款后 paymentReview 置 resolved、needsReview 清除

import { describe, it, expect, vi, beforeEach } from "vitest";

interface Row {
  [k: string]: unknown;
}

const h = vi.hoisted(() => ({
  orders: new Map<string, Row>(),
  rpcCalls: [] as string[],
  recomputeFault: false,
  writes: 0,
  rpcDelayMs: 0,
}));

function matchFilters(row: Row, filters: Array<[string, unknown]>): boolean {
  return filters.every(([col, val]) =>
    val === null ? row[col] == null : row[col] === val
  );
}

function makeAdmin() {
  return {
    from(table: string) {
      if (table !== "orders") throw new Error(`unexpected table ${table}`);
      return {
        select() {
          const filters: Array<[string, unknown]> = [];
          const api: Record<string, unknown> = {
            eq(col: string, val: unknown) {
              filters.push([col, val]);
              return api;
            },
            is(col: string, val: unknown) {
              filters.push([col, val]);
              return api;
            },
            async single() {
              const rows = [...h.orders.values()].filter((r) => matchFilters(r, filters));
              if (rows.length !== 1) {
                return { data: null, error: { code: "PGRST116", message: "0 rows" } };
              }
              return { data: { ...rows[0] }, error: null };
            },
          };
          return api;
        },
        update(patch: Row) {
          const filters: Array<[string, unknown]> = [];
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
                  const rows = [...h.orders.values()].filter((r) => matchFilters(r, filters));
                  if (rows.length !== 1) {
                    return { data: null, error: { code: "PGRST116", message: "0 rows updated" } };
                  }
                  // 条件更新：仅更新当前仍满足过滤条件的行（CAS 语义）
                  for (const row of rows) Object.assign(row, patch);
                  h.writes += 1;
                  return { data: { ...rows[0] }, error: null };
                },
              };
            },
            then(resolve: (v: unknown) => void, reject: (e: unknown) => void) {
              const rows = [...h.orders.values()].filter((r) => matchFilters(r, filters));
              for (const row of rows) Object.assign(row, patch);
              h.writes += 1;
              Promise.resolve({ data: null, error: null }).then(resolve, reject);
            },
          };
          return api;
        },
      };
    },
    async rpc(fn: string) {
      h.rpcCalls.push(fn);
      if (h.rpcDelayMs > 0) {
        await new Promise((r) => setTimeout(r, h.rpcDelayMs));
      }
      if (h.recomputeFault) {
        return { data: null, error: { message: "primary database unavailable" } };
      }
      return { data: "free", error: null };
    },
  };
}

vi.mock("@/lib/supabase/admin", () => ({ getAdminClient: () => makeAdmin() }));

import { handleRefundSuccess, retryRefundRecompute } from "./service";

const OUT = "S20261201120000REFUNDC";
const TX = "tran_c_1";

function seedOrder(overrides: Row = {}): Row {
  const order: Row = {
    id: "order-c1",
    user_id: "u1",
    out_trade_no: OUT,
    trade_no: "ord_c1",
    api_trade_no: "sub_c1",
    plan: "lite",
    amount: 1.49,
    currency: "USD",
    payment_channel: "creem",
    payment_status: "paid",
    paid_at: "2026-11-01T00:05:00Z",
    refund_status: null,
    refund_amount: null,
    refunded_at: null,
    period_type: "30d",
    period_end: "2027-01-01T00:00:00Z",
    clientip: null,
    param: null,
    created_at: "2026-11-01T00:00:00Z",
    updated_at: "2026-11-01T00:00:00Z",
    ...overrides,
  };
  h.orders.set(OUT, order);
  return order;
}

function order(): Row {
  return h.orders.get(OUT)!;
}

function param(): Record<string, unknown> {
  const raw = order().param;
  return raw ? (JSON.parse(String(raw)) as Record<string, unknown>) : {};
}

function refunds(): { items: Record<string, { amountCents: number; currency: string }>; lastCumulativeCents: number; lastClassification: string; needsReview: boolean } {
  return param().refunds as never;
}

beforeEach(() => {
  vi.clearAllMocks();
  h.orders.clear();
  h.rpcCalls = [];
  h.recomputeFault = false;
  h.writes = 0;
  h.rpcDelayMs = 0;
});

describe("部分退款并发（CAS 累计）", () => {
  it("两笔并发部分退款（不同 refund id）→ 累计 100 分、台账两笔、订单保持 paid、不重算会员", async () => {
    seedOrder();
    const [a, b] = await Promise.all([
      handleRefundSuccess({
        outTradeNo: OUT,
        refundAmount: 0.5,
        outRefundNo: "ref_a",
        refundCurrency: "USD",
        transactionId: TX,
        transactionAmountPaid: 1.49,
      }),
      handleRefundSuccess({
        outTradeNo: OUT,
        refundAmount: 0.5,
        outRefundNo: "ref_b",
        refundCurrency: "USD",
        transactionId: TX,
        transactionAmountPaid: 1.49,
      }),
    ]);
    expect(a.ok).toBe(true);
    expect(b.ok).toBe(true);
    expect([a.refund, b.refund].sort()).toEqual(["partial", "partial"]);
    expect(order().payment_status).toBe("paid");
    expect(order().refund_status).toBeNull();
    expect(order().refund_amount).toBe(1);
    const ledger = refunds();
    expect(ledger.lastCumulativeCents).toBe(100);
    expect(ledger.lastClassification).toBe("partial");
    expect(Object.keys(ledger.items).sort()).toEqual(["ref_a", "ref_b"]);
    expect(h.rpcCalls).toHaveLength(0);
  });

  it("并发部分退款累计达到全额（0.50 + 0.99）→ 仅一次 refunded + 会员重算 RPC 仅执行一次", async () => {
    seedOrder();
    h.rpcDelayMs = 5; // 拉长 RPC 窗口，检验并发调用不会重复执行 RPC
    const results = await Promise.all([
      handleRefundSuccess({
        outTradeNo: OUT,
        refundAmount: 0.5,
        outRefundNo: "ref_full_a",
        refundCurrency: "USD",
        transactionId: TX,
        transactionAmountPaid: 1.49,
      }),
      handleRefundSuccess({
        outTradeNo: OUT,
        refundAmount: 0.99,
        outRefundNo: "ref_full_b",
        refundCurrency: "USD",
        transactionId: TX,
        transactionAmountPaid: 1.49,
      }),
    ]);
    const o = order();
    expect(o.payment_status).toBe("refunded");
    expect(o.refund_status).toBe("succeeded");
    expect(o.refund_amount).toBe(1.49);
    const ledger = refunds();
    expect(ledger.lastCumulativeCents).toBe(149);
    expect(Object.keys(ledger.items).sort()).toEqual(["ref_full_a", "ref_full_b"]);
    // 至少有一个调用完成全额重算；RPC 只允许执行一次（单飞租约）
    expect(h.rpcCalls.filter((f) => f === "recompute_membership_after_refund")).toHaveLength(1);
    const marker = param().refund_recompute as Record<string, unknown>;
    expect(marker.status).toBe("done");
    expect(marker.attempts).toBe(1);
    expect(results.some((r) => r.ok)).toBe(true);
  });

  it("同一退款凭证并发重复到达 → 只累计一次（金额不翻倍）", async () => {
    seedOrder();
    const [a, b] = await Promise.all([
      handleRefundSuccess({
        outTradeNo: OUT,
        refundAmount: 0.5,
        outRefundNo: "ref_dup",
        refundCurrency: "USD",
        transactionId: TX,
        transactionAmountPaid: 1.49,
      }),
      handleRefundSuccess({
        outTradeNo: OUT,
        refundAmount: 0.5,
        outRefundNo: "ref_dup",
        refundCurrency: "USD",
        transactionId: TX,
        transactionAmountPaid: 1.49,
      }),
    ]);
    expect(a.ok).toBe(true);
    expect(b.ok).toBe(true);
    expect([a.refund, b.refund].sort()).toEqual(["duplicate", "partial"]);
    expect(refunds().lastCumulativeCents).toBe(50);
    expect(Object.keys(refunds().items)).toEqual(["ref_dup"]);
    expect(order().refund_amount).toBe(0.5);
  });

  it("不同币种的部分退款不直接相加（USD 0.50 + EUR 0.50 仍是 partial，不误判全额）", async () => {
    seedOrder();
    const first = await handleRefundSuccess({
      outTradeNo: OUT,
      refundAmount: 0.5,
      outRefundNo: "ref_usd",
      refundCurrency: "USD",
      transactionId: TX,
      transactionAmountPaid: 1.49,
    });
    expect(first.refund).toBe("partial");
    // EUR 退款且缺少同币种 transaction.amount_paid → 口径不明：绝不判全额，记录 needsReview
    const second = await handleRefundSuccess({
      outTradeNo: OUT,
      refundAmount: 0.5,
      outRefundNo: "ref_eur",
      refundCurrency: "EUR",
      transactionId: TX,
    });
    expect(second.refund).toBe("partial");
    expect(order().payment_status).toBe("paid");
    const ledger = refunds();
    expect(ledger.lastCumulativeCents).toBe(50);
    expect(ledger.needsReview).toBe(true);
    expect(Object.keys(ledger.items).sort()).toEqual(["ref_eur", "ref_usd"]);
    // refund_amount 仅记录订单币种（USD）口径，不被 EUR 覆盖
    expect(order().refund_amount).toBe(0.5);
    expect(h.rpcCalls).toHaveLength(0);
  });

  it("同一 refund id 换金额重放 → 幂等 duplicate，不再累计", async () => {
    seedOrder();
    const first = await handleRefundSuccess({
      outTradeNo: OUT,
      refundAmount: 0.5,
      outRefundNo: "ref_replay",
      refundCurrency: "USD",
      transactionAmountPaid: 1.49,
    });
    expect(first.refund).toBe("partial");
    const replay = await handleRefundSuccess({
      outTradeNo: OUT,
      refundAmount: 1.49,
      outRefundNo: "ref_replay",
      refundCurrency: "USD",
      transactionAmountPaid: 1.49,
    });
    expect(replay.refund).toBe("duplicate");
    expect(order().payment_status).toBe("paid");
    expect(order().refund_amount).toBe(0.5);
  });
});

describe("退款后会员重算：失败可重试与幂等", () => {
  it("RPC 失败 → marker pending + attempts 记录 + lastError；重试成功后 done 且不再重复 RPC", async () => {
    seedOrder();
    h.recomputeFault = true;
    const failed = await handleRefundSuccess({
      outTradeNo: OUT,
      refundAmount: 1.49,
      outRefundNo: "ref_rpc_fail",
      refundCurrency: "USD",
      transactionAmountPaid: 1.49,
    });
    expect(failed.ok).toBe(false);
    expect(failed.refund).toBe("full");
    expect(failed.retryable).toBe(true);
    expect(failed.code).toBe("MEMBERSHIP_RECOMPUTE_FAILED");
    const m1 = param().refund_recompute as Record<string, unknown>;
    expect(m1.status).toBe("pending");
    expect(m1.attempts).toBe(1);
    expect(String(m1.lastError)).toContain("unavailable");
    expect(order().payment_status).toBe("refunded");

    h.recomputeFault = false;
    const retried = await retryRefundRecompute(OUT);
    expect(retried.ok).toBe(true);
    expect(retried.membershipRecompute).toBe("done");
    const m2 = param().refund_recompute as Record<string, unknown>;
    expect(m2.status).toBe("done");
    expect(m2.attempts).toBe(2);
    expect(h.rpcCalls.filter((f) => f === "recompute_membership_after_refund")).toHaveLength(2);

    // 再次重试：done 幂等，不再调用 RPC
    const again = await retryRefundRecompute(OUT);
    expect(again.ok).toBe(true);
    expect(h.rpcCalls.filter((f) => f === "recompute_membership_after_refund")).toHaveLength(2);
  });

  it("人工处理记录在手：已 requeue 的 paymentReview 在真实全额退款后置 resolved", async () => {
    seedOrder({
      param: JSON.stringify({
        lifecycle: {
          needsReview: true,
          reviewReason: "payment_rejected",
          paymentReview: {
            status: "manual_action_required",
            reasonCode: "MEMBERSHIP_PERMANENT_IMMUTABLE",
            reason: "permanent entitlement",
            detectedAt: "2026-11-02T00:00:00Z",
            orderNo: OUT,
            paidAmount: 1.49,
            currency: "USD",
          },
        },
      }),
    });
    const res = await handleRefundSuccess({
      outTradeNo: OUT,
      refundAmount: 1.49,
      outRefundNo: "ref_manual",
      refundCurrency: "USD",
      transactionAmountPaid: 1.49,
    });
    expect(res.ok).toBe(true);
    expect(res.refund).toBe("full");
    const lifecycle = param().lifecycle as Record<string, unknown>;
    const review = lifecycle.paymentReview as Record<string, unknown>;
    expect(review.status).toBe("resolved");
    expect(review.resolvedReason).toBe("refund_completed");
    expect(typeof review.resolvedAt).toBe("string");
    expect(lifecycle.needsReview).toBe(false);
  });
});

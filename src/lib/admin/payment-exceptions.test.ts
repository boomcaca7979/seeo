// ===== Owner Console 支付异常订单筛选单测（纯函数）=====

import { describe, it, expect } from "vitest";
import {
  buildPaymentExceptionReport,
  buildPaymentExceptionRow,
  availableActions,
} from "./payment-exceptions";
import type { OrderRow } from "./snapshot";

const NOW = new Date("2026-12-02T00:00:00Z");

function order(over: Partial<OrderRow> = {}): OrderRow {
  return {
    id: "o1",
    user_id: "u1",
    out_trade_no: "S20261101120000EXC001",
    plan: "lite",
    amount: 1.49,
    currency: "USD",
    payment_channel: "creem",
    payment_status: "paid",
    paid_at: "2026-11-01T00:05:00Z",
    refund_status: null,
    refund_amount: null,
    refunded_at: null,
    created_at: "2026-11-01T00:00:00Z",
    period_end: "2027-01-01T00:00:00Z",
    param: null,
    ...over,
  };
}

function withParam(data: Record<string, unknown>, over: Partial<OrderRow> = {}): OrderRow {
  return order({ param: JSON.stringify(data), ...over });
}

describe("buildPaymentExceptionRow 正常订单不误报", () => {
  it("已支付且会员已开通（granted）→ null", () => {
    const o = withParam({ creem: { membership: { status: "granted", attempts: 1 } } });
    expect(buildPaymentExceptionRow(o, NOW)).toBeNull();
  });

  it("custom 支付订单无 period_end → 不属于会员异常", () => {
    const o = order({ plan: "custom", amount: 89.99, period_end: null });
    expect(buildPaymentExceptionRow(o, NOW)).toBeNull();
  });

  it("退款已完成（refund_recompute=done）→ null", () => {
    const o = withParam(
      { refund_recompute: { status: "done", attempts: 1, at: "2026-11-02T00:00:00Z" } },
      { payment_status: "refunded", refund_status: "succeeded" }
    );
    expect(buildPaymentExceptionRow(o, NOW)).toBeNull();
  });

  it("未满 24h 的 pending 订单不报长期待支付；param 非法 JSON 不抛错", () => {
    const fresh = order({
      payment_status: "pending",
      paid_at: null,
      period_end: null,
      created_at: "2026-12-01T23:00:00Z",
    });
    expect(buildPaymentExceptionRow(fresh, NOW)).toBeNull();
    const bad = order({ param: "{not json" });
    expect(buildPaymentExceptionRow(bad, NOW)).toBeNull();
  });
});

describe("永久拒绝已付款订单（paymentReview）", () => {
  const review = {
    status: "manual_action_required",
    reasonCode: "MEMBERSHIP_PERMANENT_IMMUTABLE",
    reason: "permanent entitlement is not changed by payment events",
    detectedAt: "2026-11-01T00:06:00Z",
    orderNo: "S20261101120000EXC001",
    paidAmount: 1.49,
    currency: "USD",
  };

  it("manual_action_required → payment_rejected / critical，记录实付金额、订单号、原因与状态", () => {
    const o = withParam({
      lifecycle: { needsReview: true, reviewReason: "payment_rejected", paymentReview: review },
    });
    const row = buildPaymentExceptionRow(o, NOW)!;
    expect(row).not.toBeNull();
    expect(row.kinds).toContain("payment_rejected");
    expect(row.severity).toBe("critical");
    expect(row.reviewStatus).toBe("manual_action_required");
    expect(row.reasonCode).toBe("MEMBERSHIP_PERMANENT_IMMUTABLE");
    expect(row.paidAmount).toBe(1.49);
    expect(row.detectedAt).toBe("2026-11-01T00:06:00Z");
    expect(row.reason).toContain("permanent entitlement");
    expect(row.currency).toBe("USD");
    expect(row.outTradeNo).toBe("S20261101120000EXC001");
    // 人工处理订单不再提供自动补开（避免反复被永久拒绝），只允许确认已阅
    expect(availableActions(row)).toEqual(["acknowledge"]);
  });

  it("acknowledged → 降为 warning，不再提供 acknowledge 按钮", () => {
    const o = withParam({
      lifecycle: {
        needsReview: true,
        reviewReason: "payment_rejected",
        paymentReview: { ...review, status: "acknowledged", acknowledgedAt: "2026-11-02T00:00:00Z" },
      },
    });
    const row = buildPaymentExceptionRow(o, NOW)!;
    expect(row.kinds).toContain("payment_rejected");
    expect(row.severity).toBe("warning");
    expect(row.acknowledgedAt).toBe("2026-11-02T00:00:00Z");
    expect(availableActions(row)).not.toContain("acknowledge");
    expect(availableActions(row)).not.toContain("retry_membership");
  });

  it("resolved（退款完成）→ 不再作为异常列出；注意 membership.rejected 仍存在也不误报", () => {
    const o = withParam(
      {
        creem: { membership: { status: "rejected", attempts: 1, code: "MEMBERSHIP_PERMANENT_IMMUTABLE" } },
        lifecycle: {
          needsReview: false,
          reviewReason: "payment_rejected",
          paymentReview: {
            ...review,
            status: "resolved",
            resolvedAt: "2026-11-03T00:00:00Z",
            resolvedReason: "refund_completed",
          },
        },
      },
      { payment_status: "refunded", refund_status: "succeeded" }
    );
    expect(buildPaymentExceptionRow(o, NOW)).toBeNull();
  });

  it("仅 membership.status=rejected 但尚未写 paymentReview 的历史订单 → 仍识别为 payment_rejected", () => {
    const o = withParam({
      creem: { membership: { status: "rejected", attempts: 1, code: "PLAN_DOWNGRADE_NOT_ALLOWED" } },
    });
    const row = buildPaymentExceptionRow(o, NOW)!;
    expect(row.kinds).toContain("payment_rejected");
    expect(row.reviewStatus).toBeNull();
  });
});

describe("会员未开通 / 退款重算 / 重试耗尽 / 长期 pending / 核验失败", () => {
  it("已支付但 marker=failed → membership_pending，可手动补开会员", () => {
    const o = withParam({
      creem: {
        membership: {
          status: "failed",
          attempts: 3,
          lastAttemptAt: "2026-12-01T00:00:00Z",
          lastError: "rpc timeout",
        },
      },
    });
    const row = buildPaymentExceptionRow(o, NOW)!;
    expect(row.kinds).toEqual(["membership_pending"]);
    expect(row.severity).toBe("critical");
    expect(row.membershipStatus).toBe("failed");
    expect(row.membershipLastError).toBe("rpc timeout");
    expect(availableActions(row)).toContain("retry_membership");
  });

  it("已支付但 period_end 为空（历史订单无 marker）→ membership_pending", () => {
    const row = buildPaymentExceptionRow(order({ period_end: null }), NOW)!;
    expect(row.kinds).toContain("membership_pending");
  });

  it("退款已成功但 refund_recompute 未完成 → refund_recompute_pending + 可重试", () => {
    const o = withParam(
      {
        refund_recompute: {
          status: "pending",
          attempts: 2,
          at: "2026-11-02T00:00:00Z",
          lastError: "primary database unavailable",
        },
      },
      { payment_status: "refunded", refund_status: "succeeded", refund_amount: 1.49 }
    );
    const row = buildPaymentExceptionRow(o, NOW)!;
    expect(row.kinds).toEqual(["refund_recompute_pending"]);
    expect(row.refundRecomputeStatus).toBe("pending");
    expect(row.refundRecomputeAttempts).toBe(2);
    expect(row.refundRecomputeLastError).toContain("unavailable");
    expect(availableActions(row)).toEqual(["retry_refund_recompute"]);
  });

  it("重试耗尽（lifecycle.recoveryExhausted 或 attempts≥24）→ recovery_exhausted / critical", () => {
    const o = withParam({
      lifecycle: {
        needsReview: true,
        reviewReason: "membership_recovery_exhausted",
        recoveryExhausted: { action: "membership", attempts: 24, at: "2026-12-01T00:00:00Z" },
      },
      creem: { membership: { status: "failed", attempts: 24 } },
      period_end: null,
    });
    const row = buildPaymentExceptionRow(o, NOW)!;
    expect(row.kinds).toEqual(expect.arrayContaining(["membership_pending", "recovery_exhausted"]));
    expect(row.severity).toBe("critical");
    expect(row.recoveryExhausted).toBe(true);
    expect(row.recoveryExhaustedAction).toBe("membership");
    expect(row.recoveryExhaustedAttempts).toBe(24);
    expect(availableActions(row)).toContain("retry_membership");
  });

  it("超过 24h 的 pending → pending_overdue / warning，可手动核验对账", () => {
    const o = order({
      payment_status: "pending",
      paid_at: null,
      period_end: null,
      created_at: "2026-11-30T00:00:00Z",
    });
    const row = buildPaymentExceptionRow(o, NOW)!;
    expect(row.kinds).toEqual(["pending_overdue"]);
    expect(row.severity).toBe("warning");
    expect(availableActions(row)).toEqual(["reconcile"]);
  });

  it("渠道已付款但核验不一致（pending + reconcileReasons）→ reconcile_needs_review / critical", () => {
    const o = withParam(
      {
        lifecycle: {
          needsReview: true,
          reviewReason: "reconcile_verification_failed",
          reconcileReasons: ["amount_mismatch", "product_mismatch"],
          lastCheckedAt: "2026-12-01T00:00:00Z",
          lastCheckoutStatus: "completed",
        },
        creem: { checkout_id: "ch_1" },
      },
      { payment_status: "pending", paid_at: null, period_end: null, created_at: "2026-11-30T00:00:00Z" }
    );
    const row = buildPaymentExceptionRow(o, NOW)!;
    expect(row.kinds).toEqual(
      expect.arrayContaining(["reconcile_needs_review", "pending_overdue"])
    );
    expect(row.severity).toBe("critical");
    expect(row.reconcileReasons).toEqual(["amount_mismatch", "product_mismatch"]);
    expect(row.paymentStatus).toBe("pending");
    expect(availableActions(row)).toEqual(["reconcile"]);
  });

  it("退款币种口径不明（refunds.needsReview）→ refund_needs_review / warning", () => {
    const o = withParam({
      refunds: { needsReview: true, items: {}, lastCumulativeCents: 120, currency: "EUR" },
    });
    const row = buildPaymentExceptionRow(o, NOW)!;
    expect(row.kinds).toEqual(["refund_needs_review"]);
    expect(row.severity).toBe("warning");
  });
});

describe("buildPaymentExceptionReport 汇总与排序", () => {
  it("统计各类型数量，critical 排在 warning 之前，忽略无异常订单", () => {
    const orders: OrderRow[] = [
      withParam({ creem: { membership: { status: "granted" } } }), // 正常
      order({
        id: "p1",
        out_trade_no: "S_PENDING_OVERDUE",
        payment_status: "pending",
        paid_at: null,
        period_end: null,
        created_at: "2026-11-30T00:00:00Z",
      }),
      withParam(
        {
          lifecycle: {
            needsReview: true,
            reviewReason: "payment_rejected",
            paymentReview: {
              status: "manual_action_required",
              reasonCode: "MEMBERSHIP_PERMANENT_IMMUTABLE",
              reason: "permanent",
              detectedAt: "2026-11-01T00:06:00Z",
              orderNo: "S_REJECTED",
              paidAmount: 4.49,
              currency: "USD",
            },
          },
        },
        { id: "r1", out_trade_no: "S_REJECTED", plan: "pro", amount: 4.49, paid_at: "2026-11-01T00:05:00Z" }
      ),
      withParam(
        { creem: { membership: { status: "failed", attempts: 2 } } },
        { id: "m1", out_trade_no: "S_MEMBERSHIP_FAILED", period_end: null }
      ),
    ];
    const report = buildPaymentExceptionReport(orders, NOW);
    expect(report.total).toBe(3);
    expect(report.critical).toBe(2);
    expect(report.byKind.payment_rejected).toBe(1);
    expect(report.byKind.membership_pending).toBe(1);
    expect(report.byKind.pending_overdue).toBe(1);
    expect(report.byKind.refund_recompute_pending).toBe(0);
    // critical 在前；同为 critical 按付款时间倒序（同为默认时间时按订单号倒序）
    expect(report.rows[0].severity).toBe("critical");
    expect(report.rows[1].severity).toBe("critical");
    expect(report.rows[2].severity).toBe("warning");
    expect(report.rows[0].outTradeNo).toBe("S_REJECTED");
    expect(report.rows[1].outTradeNo).toBe("S_MEMBERSHIP_FAILED");
  });
});

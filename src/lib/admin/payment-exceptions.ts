// ===== Owner Console：支付 / 权益异常订单筛选（纯函数，无 IO）=====
//
// 数据来源：getOrdersSnapshot()（Supabase orders 全列，含 param JSON）。
// 把「已付款但无权益 / 补偿耗尽 / 退款重算未完成 / 长期 pending / 自动对账核验失败」
// 转换成管理员可读的待处理列表，供 /admin/payments 展示与操作。
// 所有状态判断均基于 orders.param.lifecycle / membership / refund_recompute 既有标记，
// 不新增数据库字段。

import type { OrderRow } from "@/lib/admin/snapshot";

/** 与 src/lib/orders/recovery.ts 的 PENDING_EXPIRE_AFTER_HOURS 保持一致 */
export const PENDING_OVERDUE_HOURS = 24;
export const MEMBERSHIP_RECOVERY_MAX_ATTEMPTS_UI = 24;
export const REFUND_RECOMPUTE_MAX_ATTEMPTS_UI = 24;

export type PaymentExceptionKind =
  | "payment_rejected"
  | "membership_pending"
  | "recovery_exhausted"
  | "refund_recompute_pending"
  | "pending_overdue"
  | "reconcile_needs_review"
  | "refund_needs_review";

export type PaymentReviewStatus = "manual_action_required" | "acknowledged" | "resolved";

export interface PaymentExceptionRow {
  orderId: string;
  outTradeNo: string;
  userId: string;
  plan: string;
  amount: number;
  currency: string;
  paymentChannel: string | null;
  paymentStatus: string;
  paidAt: string | null;
  refundStatus: string | null;
  refundAmount: number | null;
  refundedAt: string | null;
  createdAt: string;
  periodEnd: string | null;

  kinds: PaymentExceptionKind[];
  severity: "critical" | "warning";

  // 永久拒绝 / 人工处理状态（lifecycle.paymentReview）
  reviewStatus: PaymentReviewStatus | null;
  reasonCode: string | null;
  reason: string | null;
  paidAmount: number | null;
  detectedAt: string | null;
  acknowledgedAt: string | null;
  resolvedAt: string | null;
  resolvedReason: string | null;

  needsReview: boolean;
  reviewReason: string | null;
  reconcileReasons: string[];
  unverifiedReason: string | null;
  lastCheckedAt: string | null;
  lastCheckoutStatus: string | null;

  membershipStatus: string | null;
  membershipAttempts: number | null;
  membershipLastError: string | null;
  membershipLastAttemptAt: string | null;

  refundRecomputeStatus: string | null;
  refundRecomputeAttempts: number | null;
  refundRecomputeLastError: string | null;

  recoveryExhausted: boolean;
  recoveryExhaustedAction: string | null;
  recoveryExhaustedAt: string | null;
  recoveryExhaustedAttempts: number | null;
}

export interface PaymentExceptionReport {
  generatedAt: string;
  total: number;
  critical: number;
  byKind: Record<PaymentExceptionKind, number>;
  rows: PaymentExceptionRow[];
}

function asRecord(v: unknown): Record<string, unknown> | null {
  return typeof v === "object" && v !== null && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : null;
}

function parseParam(raw: string | null): Record<string, unknown> {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    return asRecord(parsed) ?? {};
  } catch {
    return {};
  }
}

function str(v: unknown): string | null {
  return typeof v === "string" && v.length > 0 ? v : null;
}

function num(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

function parseTime(v: unknown): number {
  if (typeof v !== "string") return NaN;
  return Date.parse(v);
}

export function emptyKindCounts(): Record<PaymentExceptionKind, number> {
  return {
    payment_rejected: 0,
    membership_pending: 0,
    recovery_exhausted: 0,
    refund_recompute_pending: 0,
    pending_overdue: 0,
    reconcile_needs_review: 0,
    refund_needs_review: 0,
  };
}

/** 把单条订单解析为异常行；无异常返回 null */
export function buildPaymentExceptionRow(
  order: OrderRow,
  now: Date = new Date()
): PaymentExceptionRow | null {
  const param = parseParam(order.param);
  const lifecycle = asRecord(param.lifecycle) ?? {};
  const paymentReview = asRecord(lifecycle.paymentReview);
  const creem = asRecord(param.creem);
  const membership = asRecord(creem?.membership) ?? asRecord(param.membership);
  const refundRecompute = asRecord(param.refund_recompute);
  const refunds = asRecord(param.refunds);
  const recoveryExhausted = asRecord(lifecycle.recoveryExhausted);

  const reviewStatusRaw = str(paymentReview?.status);
  const reviewStatus: PaymentReviewStatus | null =
    reviewStatusRaw === "manual_action_required" ||
    reviewStatusRaw === "acknowledged" ||
    reviewStatusRaw === "resolved"
      ? reviewStatusRaw
      : null;

  const membershipStatus = str(membership?.status);
  const membershipAttempts = num(membership?.attempts);
  const membershipLastError = str(membership?.lastError);
  const membershipLastAttemptAt = str(membership?.lastAttemptAt);

  const refundRecomputeStatus = str(refundRecompute?.status);
  const refundRecomputeAttempts = num(refundRecompute?.attempts);
  const refundRecomputeLastError = str(refundRecompute?.lastError);

  const needsReview = lifecycle.needsReview === true;
  const reviewReason = str(lifecycle.reviewReason);
  const reconcileReasons = Array.isArray(lifecycle.reconcileReasons)
    ? lifecycle.reconcileReasons.filter((x): x is string => typeof x === "string")
    : [];
  const unverifiedReason = str(lifecycle.unverifiedReason);

  const kinds: PaymentExceptionKind[] = [];

  const resolvedReview = reviewStatus === "resolved";
  const isRejected =
    order.payment_status === "paid" &&
    !resolvedReview &&
    (membershipStatus === "rejected" ||
      reviewStatusRaw !== null ||
      reviewReason === "payment_rejected");
  if (isRejected) kinds.push("payment_rejected");

  const isReconcileReview =
    order.payment_status === "pending" &&
    (reviewReason === "reconcile_verification_failed" ||
      reviewReason === "reconcile_complete_order_failed" ||
      reconcileReasons.length > 0);
  if (isReconcileReview) kinds.push("reconcile_needs_review");

  const isMembershipPending =
    order.payment_status === "paid" &&
    order.payment_channel === "creem" &&
    order.plan !== "custom" &&
    !isRejected &&
    (membershipStatus === "failed" ||
      membershipStatus === "pending" ||
      order.period_end == null);
  if (isMembershipPending) kinds.push("membership_pending");

  const refundIncomplete =
    order.payment_status === "refunded" &&
    refundRecomputeStatus !== null &&
    refundRecomputeStatus !== "done";
  if (refundIncomplete) kinds.push("refund_recompute_pending");

  const exhaustedAction = str(recoveryExhausted?.action);
  const exhaustedAt = str(recoveryExhausted?.at);
  const exhaustedAttempts = num(recoveryExhausted?.attempts);
  const isExhausted =
    exhaustedAction !== null ||
    (membershipAttempts ?? 0) >= MEMBERSHIP_RECOVERY_MAX_ATTEMPTS_UI ||
    (refundRecomputeAttempts ?? 0) >= REFUND_RECOMPUTE_MAX_ATTEMPTS_UI;
  if (isExhausted) kinds.push("recovery_exhausted");

  const createdMs = parseTime(order.created_at);
  const pendingOverdueMs = PENDING_OVERDUE_HOURS * 3_600_000;
  const isPendingOverdue =
    order.payment_status === "pending" &&
    order.payment_channel === "creem" &&
    Number.isFinite(createdMs) &&
    now.getTime() - createdMs >= pendingOverdueMs;
  if (isPendingOverdue) kinds.push("pending_overdue");

  if (refunds?.needsReview === true) kinds.push("refund_needs_review");

  if (kinds.length === 0) return null;

  const criticalKinds: PaymentExceptionKind[] = [
    "payment_rejected",
    "membership_pending",
    "recovery_exhausted",
    "refund_recompute_pending",
    "reconcile_needs_review",
  ];
  let severity: "critical" | "warning" = kinds.some((k) => criticalKinds.includes(k))
    ? "critical"
    : "warning";
  // 已确认（acknowledged）的永久拒绝降为 warning，但仍保留在列表中
  if (kinds.length === 1 && kinds[0] === "payment_rejected" && reviewStatus === "acknowledged") {
    severity = "warning";
  }

  return {
    orderId: order.id,
    outTradeNo: order.out_trade_no,
    userId: order.user_id,
    plan: order.plan,
    amount: order.amount,
    currency: order.currency,
    paymentChannel: order.payment_channel,
    paymentStatus: order.payment_status,
    paidAt: order.paid_at,
    refundStatus: order.refund_status,
    refundAmount: order.refund_amount,
    refundedAt: order.refunded_at,
    createdAt: order.created_at,
    periodEnd: order.period_end,

    kinds,
    severity,

    reviewStatus,
    reasonCode: str(paymentReview?.reasonCode),
    reason: str(paymentReview?.reason),
    paidAmount: num(paymentReview?.paidAmount),
    detectedAt: str(paymentReview?.detectedAt),
    acknowledgedAt: str(paymentReview?.acknowledgedAt),
    resolvedAt: str(paymentReview?.resolvedAt),
    resolvedReason: str(paymentReview?.resolvedReason),

    needsReview,
    reviewReason,
    reconcileReasons,
    unverifiedReason,
    lastCheckedAt: str(lifecycle.lastCheckedAt),
    lastCheckoutStatus: str(lifecycle.lastCheckoutStatus),

    membershipStatus,
    membershipAttempts,
    membershipLastError,
    membershipLastAttemptAt,

    refundRecomputeStatus,
    refundRecomputeAttempts,
    refundRecomputeLastError,

    recoveryExhausted: isExhausted,
    recoveryExhaustedAction: exhaustedAction,
    recoveryExhaustedAt: exhaustedAt,
    recoveryExhaustedAttempts: exhaustedAttempts,
  };
}

export function buildPaymentExceptionReport(
  orders: OrderRow[],
  now: Date = new Date()
): PaymentExceptionReport {
  const rows: PaymentExceptionRow[] = [];
  const byKind = emptyKindCounts();
  for (const order of orders) {
    const row = buildPaymentExceptionRow(order, now);
    if (!row) continue;
    rows.push(row);
    for (const kind of row.kinds) byKind[kind] += 1;
  }
  rows.sort((a, b) => {
    if (a.severity !== b.severity) return a.severity === "critical" ? -1 : 1;
    const ta = parseTime(a.paidAt ?? a.detectedAt ?? a.createdAt);
    const tb = parseTime(b.paidAt ?? b.detectedAt ?? b.createdAt);
    if (Number.isFinite(ta) && Number.isFinite(tb) && ta !== tb) return tb - ta;
    return b.outTradeNo.localeCompare(a.outTradeNo);
  });
  const critical = rows.filter((r) => r.severity === "critical").length;
  return {
    generatedAt: now.toISOString(),
    total: rows.length,
    critical,
    byKind,
    rows,
  };
}

/** 管理员可对该异常行执行的操作（UI 按钮可见性依据） */
export function availableActions(row: PaymentExceptionRow): Array<
  "retry_membership" | "reconcile" | "retry_refund_recompute" | "acknowledge"
> {
  const actions: Array<
    "retry_membership" | "reconcile" | "retry_refund_recompute" | "acknowledge"
  > = [];
  if (
    row.kinds.includes("membership_pending") ||
    (row.kinds.includes("recovery_exhausted") && row.paymentStatus === "paid")
  ) {
    if (row.reviewStatus !== "manual_action_required" && row.reviewStatus !== "acknowledged") {
      actions.push("retry_membership");
    }
  }
  if (
    row.paymentStatus === "pending" &&
    (row.kinds.includes("pending_overdue") || row.kinds.includes("reconcile_needs_review"))
  ) {
    actions.push("reconcile");
  }
  if (row.kinds.includes("refund_recompute_pending")) actions.push("retry_refund_recompute");
  if (row.reviewStatus === "manual_action_required") actions.push("acknowledge");
  return actions;
}

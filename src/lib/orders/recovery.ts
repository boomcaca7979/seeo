// ===== 支付补偿恢复（服务端可信任务）=====
// 背景：
//   - Creem webhook 自动重试仅 5 次 / 24 小时内（30s, 5m, 30m, 6h），之后停止；
//     若订单已 paid 但会员 RPC 持续失败，或退款已置 refunded 但 recompute 失败，
//     仅靠 Creem 重投会在 24h 后永久丢失权益/降级。
//   - 生产部署在 Vercel Hobby：Cron 只能每天一次（vercel.json: "30 0 * * *"），
//     因此恢复机制**不依赖每小时 Cron**：
//       a) 支付结果页轮询 /api/payment/creem/status 时，对本人的 pending 订单做节流对账（秒级恢复）；
//       b) 管理员后台「支付异常」可手动触发单订单重试/对账；
//       c) 每日 Cron 兜底扫库补偿（含超期 pending 过期核验与自动对账）。
//
// 安全与并发（R38.2）：
//   - 仅可信服务端执行（route 校验 CRON_SECRET，fail-closed）；
//   - 单订单任务认领：在 orders.param.recovery.lock 写入带 token 与过期时间的租约（CAS 条件更新），
//     同一订单同一时刻只有一个任务在执行；进程崩溃后租约自然过期；attempts 仍由权益标记准确累计；
//   - 所有更新幂等：completeOrder 条件 UPDATE + RPC greatest；退款重算见 service.ts 的单飞租约；
//   - 已成功开通/已退款完成的订单不再重复处理；已退款订单绝不重新开通（service 层拒绝）；
//   - 重试达到上限后写入明确的管理员待处理状态（lifecycle.needsReview + recoveryExhausted）；
//   - 失败原因与时间记录在 membership / refund_recompute 标记与 lifecycle 中，管理员面板可查询；
//   - 绝不删除订单；只有 Creem 明确返回 expired 的 24h+ pending 订单才条件标记 failed。

import { getAdminClient } from "@/lib/supabase/admin";
import { getCreemConfig } from "@/lib/creem/config";
import {
  completeOrder,
  retryRefundRecompute,
  parseOrderParam,
  getMembershipMarker,
  getRefundRecomputeMarker,
  getOrderByOutTradeNo,
  getOrderCreemCheckoutId,
  MEMBERSHIP_RECOVERY_MAX_ATTEMPTS,
  REFUND_RECOMPUTE_MAX_ATTEMPTS,
  type MembershipMarker,
  type OrderRecord,
} from "./service";
import {
  asRecord,
  acquireOrderRecoveryLock,
  releaseOrderRecoveryLock,
  patchOrderLifecycle,
} from "./param-cas";
import { verifyCreemPaymentForOrder } from "./reconcile";

export interface PaymentRecoverySummary {
  membership: {
    scanned: number;
    retried: number;
    recovered: number;
    failed: number;
    skippedExhausted: number;
    locked: number;
  };
  refunds: {
    scanned: number;
    retried: number;
    recovered: number;
    failed: number;
    skippedExhausted: number;
    locked: number;
  };
  pendingExpiry: {
    scanned: number;
    expired: number;
    skippedUnverified: number;
    flaggedPaid: number;
    reconciled: number;
    needsReview: number;
    locked: number;
  };
}

export type RecoveryAction = "membership" | "refund_recompute" | "pending_reconcile";

export type RecoveryStatus =
  | "recovered"
  | "failed"
  | "skipped"
  | "locked"
  | "exhausted"
  | "needs_review"
  | "unverified"
  | "expired"
  | "not_paid";

export interface RecoveryOutcome {
  ok: boolean;
  action: RecoveryAction;
  status: RecoveryStatus;
  /** 本次是否真正发起了补偿调用（用于统计 retried） */
  attempted: boolean;
  code?: string;
  detail?: string;
}

/** 刚支付不久的订单留给 webhook 处理，正常路径不抢跑 */
const MEMBERSHIP_RETRY_GRACE_MS = 10 * 60 * 1000;
/** 长时间未付款的 pending 订单进入过期核验（24h） */
const PENDING_EXPIRE_AFTER_MS = 24 * 60 * 60 * 1000;
const SCAN_LIMIT = 200;
/** 单订单补偿租约（远大于单次处理的正常耗时；崩溃后自动过期） */
export const RECOVERY_LOCK_TTL_MS = 5 * 60 * 1000;
/** 支付结果页对账：订单创建后至少等待一小段时间再查渠道（给 webhook 自然到达的窗口） */
const OWN_RECONCILE_MIN_AGE_MS = 15 * 1000;
/** 同一订单两次主动对账之间的最小间隔（防止轮询放大 Creem API 调用） */
const OWN_RECONCILE_THROTTLE_MS = 15 * 1000;

export const PENDING_EXPIRE_AFTER_HOURS = 24;

type AdminClient = NonNullable<ReturnType<typeof getAdminClient>>;

function emptySummary(): PaymentRecoverySummary {
  return {
    membership: {
      scanned: 0,
      retried: 0,
      recovered: 0,
      failed: 0,
      skippedExhausted: 0,
      locked: 0,
    },
    refunds: {
      scanned: 0,
      retried: 0,
      recovered: 0,
      failed: 0,
      skippedExhausted: 0,
      locked: 0,
    },
    pendingExpiry: {
      scanned: 0,
      expired: 0,
      skippedUnverified: 0,
      flaggedPaid: 0,
      reconciled: 0,
      needsReview: 0,
      locked: 0,
    },
  };
}

async function markRecoveryExhausted(
  admin: AdminClient,
  order: OrderRecord,
  action: RecoveryAction,
  attempts: number,
  nowIso: string
): Promise<void> {
  const lifecycle = asRecord(parseOrderParam(order).lifecycle) ?? {};
  const existing = asRecord(lifecycle.recoveryExhausted);
  if (existing?.action === action && lifecycle.needsReview === true) return;
  await patchOrderLifecycle(admin, order.out_trade_no, {
    needsReview: true,
    reviewReason: `${action}_recovery_exhausted`,
    recoveryExhausted: { action, attempts, at: nowIso },
  });
}

/** 已支付但被永久拒绝的历史订单：补写人工处理标记（金额/订单号/原因/状态），供管理员识别 */
async function ensureRejectedReviewMarker(
  admin: AdminClient,
  order: OrderRecord,
  marker: MembershipMarker
): Promise<void> {
  const lifecycle = asRecord(parseOrderParam(order).lifecycle) ?? {};
  const existing = asRecord(lifecycle.paymentReview);
  if (existing && typeof existing.status === "string") return;
  const paymentReview = {
    status: "manual_action_required",
    reasonCode: marker.code ?? "MEMBERSHIP_REJECTED",
    reason: marker.reason ?? "会员开通被永久拒绝",
    detectedAt: marker.lastAttemptAt || new Date().toISOString(),
    orderNo: order.out_trade_no,
    paidAmount: order.amount,
    currency: order.currency,
    ...(order.paid_at ? { paidAt: order.paid_at } : {}),
  };
  await patchOrderLifecycle(admin, order.out_trade_no, {
    needsReview: true,
    reviewReason: "payment_rejected",
    paymentReview,
  });
}

/**
 * 单订单会员补开（带任务租约）。
 * 适用：订单已 paid、marker 为 failed/pending（或历史无 marker 且 period_end 为空）。
 */
export async function recoverMembershipOrder(
  outTradeNo: string,
  options: { now?: Date; ignoreGrace?: boolean } = {}
): Promise<RecoveryOutcome> {
  const action: RecoveryAction = "membership";
  const now = options.now ?? new Date();
  const admin = getAdminClient();
  if (!admin) {
    return { ok: false, action, status: "failed", attempted: false, code: "ADMIN_CLIENT_UNAVAILABLE" };
  }
  const lookup = await getOrderByOutTradeNo(outTradeNo);
  if (lookup.kind === "failure") {
    return { ok: false, action, status: "failed", attempted: false, code: "ORDER_QUERY_FAILED", detail: lookup.reason };
  }
  if (lookup.kind !== "found") {
    return { ok: false, action, status: "skipped", attempted: false, code: "ORDER_NOT_FOUND" };
  }
  const order = lookup.order;
  if (order.plan === "custom" || order.payment_channel !== "creem" || order.payment_status !== "paid") {
    return { ok: false, action, status: "skipped", attempted: false, code: "NOT_APPLICABLE" };
  }
  const marker = getMembershipMarker(order);
  if (marker?.status === "rejected") {
    await ensureRejectedReviewMarker(admin, order, marker);
    return {
      ok: false,
      action,
      status: "skipped",
      attempted: false,
      code: marker.code ?? "MEMBERSHIP_REJECTED",
      detail: "rejected_requires_manual_review",
    };
  }
  const needsRetry = marker
    ? marker.status === "failed" || marker.status === "pending"
    : order.period_end == null;
  if (!needsRetry) {
    return { ok: true, action, status: "skipped", attempted: false, code: "ALREADY_GRANTED" };
  }
  if (!options.ignoreGrace && marker?.status === "pending") {
    const paidMs = Date.parse(order.paid_at ?? order.created_at);
    if (
      Number.isFinite(paidMs) &&
      now.getTime() - paidMs >= 0 &&
      now.getTime() - paidMs < MEMBERSHIP_RETRY_GRACE_MS
    ) {
      return { ok: false, action, status: "skipped", attempted: false, code: "FRESH_PAYMENT" };
    }
  }
  if ((marker?.attempts ?? 0) >= MEMBERSHIP_RECOVERY_MAX_ATTEMPTS) {
    await markRecoveryExhausted(admin, order, action, marker?.attempts ?? 0, now.toISOString());
    return { ok: false, action, status: "exhausted", attempted: false, code: "MEMBERSHIP_RECOVERY_EXHAUSTED" };
  }

  const lock = await acquireOrderRecoveryLock(admin, order, action, now, RECOVERY_LOCK_TTL_MS);
  if (!lock) {
    return { ok: false, action, status: "locked", attempted: false, code: "RECOVERY_LOCKED" };
  }
  try {
    const result = await completeOrder({
      outTradeNo: order.out_trade_no,
      paidAmount: order.amount,
      periodEndIso: marker?.periodEnd,
      // 无 marker 的历史订单需要强制尝试一次；有 marker 的走正常 failed/pending 重试
      forceMembershipRetry: !marker,
    });
    if (result.ok && (result.membership === "granted" || result.membership === "already_granted")) {
      return { ok: true, action, status: "recovered", attempted: true };
    }
    if (result.membership === "rejected") {
      await patchOrderLifecycle(admin, order.out_trade_no, {
        needsReview: true,
        reviewReason: "payment_rejected",
      });
      return {
        ok: false,
        action,
        status: "needs_review",
        attempted: true,
        code: result.code,
        detail: result.error,
      };
    }
    return {
      ok: false,
      action,
      status: "failed",
      attempted: true,
      code: result.code ?? "MEMBERSHIP_RPC_FAILED",
      detail: result.error,
    };
  } catch (err) {
    return {
      ok: false,
      action,
      status: "failed",
      attempted: true,
      code: "RECOVERY_EXCEPTION",
      detail: err instanceof Error ? err.message : String(err),
    };
  } finally {
    await releaseOrderRecoveryLock(admin, order.out_trade_no, lock.token);
  }
}

/**
 * 单订单退款重算补偿（带任务租约）。
 * 适用：订单已 refunded 且 refund_recompute 标记为 pending。
 */
export async function recoverRefundOrder(
  outTradeNo: string,
  options: { now?: Date } = {}
): Promise<RecoveryOutcome> {
  const action: RecoveryAction = "refund_recompute";
  const now = options.now ?? new Date();
  const admin = getAdminClient();
  if (!admin) {
    return { ok: false, action, status: "failed", attempted: false, code: "ADMIN_CLIENT_UNAVAILABLE" };
  }
  const lookup = await getOrderByOutTradeNo(outTradeNo);
  if (lookup.kind === "failure") {
    return { ok: false, action, status: "failed", attempted: false, code: "ORDER_QUERY_FAILED", detail: lookup.reason };
  }
  if (lookup.kind !== "found") {
    return { ok: false, action, status: "skipped", attempted: false, code: "ORDER_NOT_FOUND" };
  }
  const order = lookup.order;
  if (order.payment_channel !== "creem" || order.payment_status !== "refunded") {
    return { ok: false, action, status: "skipped", attempted: false, code: "NOT_APPLICABLE" };
  }
  const marker = getRefundRecomputeMarker(order);
  if (!marker || marker.status === "done") {
    return { ok: true, action, status: "skipped", attempted: false, code: "ALREADY_DONE" };
  }
  if ((marker.attempts ?? 0) >= REFUND_RECOMPUTE_MAX_ATTEMPTS) {
    await markRecoveryExhausted(admin, order, action, marker.attempts, now.toISOString());
    return { ok: false, action, status: "exhausted", attempted: false, code: "REFUND_RECOVERY_EXHAUSTED" };
  }
  const lock = await acquireOrderRecoveryLock(admin, order, action, now, RECOVERY_LOCK_TTL_MS);
  if (!lock) {
    return { ok: false, action, status: "locked", attempted: false, code: "RECOVERY_LOCKED" };
  }
  try {
    const result = await retryRefundRecompute(outTradeNo);
    if (result.ok) {
      return { ok: true, action, status: "recovered", attempted: true };
    }
    if (result.code === "MEMBERSHIP_RECOMPUTE_IN_PROGRESS") {
      return { ok: false, action, status: "locked", attempted: true, code: result.code };
    }
    return {
      ok: false,
      action,
      status: "failed",
      attempted: true,
      code: result.code ?? "MEMBERSHIP_RECOMPUTE_FAILED",
      detail: result.error,
    };
  } catch (err) {
    return {
      ok: false,
      action,
      status: "failed",
      attempted: true,
      code: "RECOVERY_EXCEPTION",
      detail: err instanceof Error ? err.message : String(err),
    };
  } finally {
    await releaseOrderRecoveryLock(admin, order.out_trade_no, lock.token);
  }
}

async function markPendingOrderExpired(
  admin: AdminClient,
  outTradeNo: string,
  nowIso: string
): Promise<boolean> {
  for (let attempt = 0; attempt < 3; attempt++) {
    const lookup = await getOrderByOutTradeNo(outTradeNo);
    if (lookup.kind !== "found") return false;
    const order = lookup.order;
    if (order.payment_status !== "pending") return false;
    const param = parseOrderParam(order);
    const nextParam = JSON.stringify({
      ...param,
      lifecycle: {
        ...(asRecord(param.lifecycle) ?? {}),
        expired: true,
        expiredAt: nowIso,
        reason: "checkout_expired",
        checkoutStatus: "expired",
      },
    });
    try {
      const base = admin
        .from("orders")
        .update({ payment_status: "failed", param: nextParam })
        .eq("out_trade_no", outTradeNo)
        .eq("payment_status", "pending");
      const filtered = order.param === null ? base.is("param", null) : base.eq("param", order.param);
      const { data, error } = await filtered.select("out_trade_no").single();
      if (!error && data) return true;
    } catch (err) {
      console.error("[PaymentRecovery] 过期待付订单标记失败:", outTradeNo, err);
    }
  }
  return false;
}

/**
 * 单订单 pending 对账（带任务租约）：
 *   - 调 Creem 只读查询并严格核验（见 reconcile.ts）；
 *   - 已付款且核验通过 → 走 completeOrder 幂等落本地（订单 paid + 会员开通）；
 *   - 核验不通过 → 标记 needsReview（不授予权益，管理员可见）；
 *   - 渠道 expired 且已超过 24h → 条件 UPDATE 标记 failed + lifecycle.expired（不删除订单）。
 */
export async function recoverPendingOrder(
  outTradeNo: string,
  options: { now?: Date; source?: "cron" | "admin" | "status" } = {}
): Promise<RecoveryOutcome> {
  const action: RecoveryAction = "pending_reconcile";
  const now = options.now ?? new Date();
  const nowIso = now.toISOString();
  const admin = getAdminClient();
  if (!admin) {
    return { ok: false, action, status: "failed", attempted: false, code: "ADMIN_CLIENT_UNAVAILABLE" };
  }
  const lookup = await getOrderByOutTradeNo(outTradeNo);
  if (lookup.kind === "failure") {
    return { ok: false, action, status: "failed", attempted: false, code: "ORDER_QUERY_FAILED", detail: lookup.reason };
  }
  if (lookup.kind !== "found") {
    return { ok: false, action, status: "skipped", attempted: false, code: "ORDER_NOT_FOUND" };
  }
  const order = lookup.order;
  if (order.payment_status !== "pending" || order.payment_channel !== "creem") {
    return { ok: false, action, status: "skipped", attempted: false, code: "NOT_APPLICABLE" };
  }
  if (!getOrderCreemCheckoutId(order)) {
    await patchOrderLifecycle(admin, outTradeNo, {
      unverifiedReason: "missing_checkout_id",
      lastCheckedAt: nowIso,
    });
    return { ok: false, action, status: "unverified", attempted: false, code: "missing_checkout_id" };
  }
  const config = getCreemConfig();
  if (!config) {
    await patchOrderLifecycle(admin, outTradeNo, {
      unverifiedReason: "creem_not_configured",
      lastCheckedAt: nowIso,
    });
    return { ok: false, action, status: "unverified", attempted: false, code: "creem_not_configured" };
  }

  const lock = await acquireOrderRecoveryLock(admin, order, action, now, RECOVERY_LOCK_TTL_MS);
  if (!lock) {
    return { ok: false, action, status: "locked", attempted: false, code: "RECOVERY_LOCKED" };
  }
  try {
    const verification = await verifyCreemPaymentForOrder(order, config, now);

    if (verification.kind === "not_paid") {
      await patchOrderLifecycle(admin, outTradeNo, {
        lastCheckedAt: nowIso,
        lastCheckoutStatus: verification.checkoutStatus,
      });
      return { ok: true, action, status: "not_paid", attempted: false, detail: verification.checkoutStatus };
    }

    if (verification.kind === "expired") {
      const createdMs = Date.parse(order.created_at);
      if (Number.isFinite(createdMs) && now.getTime() - createdMs >= PENDING_EXPIRE_AFTER_MS) {
        const expired = await markPendingOrderExpired(admin, outTradeNo, nowIso);
        if (expired) return { ok: true, action, status: "expired", attempted: true };
        return { ok: false, action, status: "skipped", attempted: true, code: "EXPIRY_CAS_LOST" };
      }
      await patchOrderLifecycle(admin, outTradeNo, {
        lastCheckedAt: nowIso,
        lastCheckoutStatus: "expired",
      });
      return { ok: false, action, status: "skipped", attempted: false, code: "EXPIRED_NOT_DUE" };
    }

    if (verification.kind === "unverified") {
      await patchOrderLifecycle(admin, outTradeNo, {
        unverifiedReason: verification.reason,
        lastCheckedAt: nowIso,
      });
      return { ok: false, action, status: "unverified", attempted: false, code: verification.reason };
    }

    if (verification.kind === "needs_review") {
      await patchOrderLifecycle(admin, outTradeNo, {
        needsReview: true,
        reviewReason: "reconcile_verification_failed",
        reconcileReasons: verification.reasons,
        lastCheckedAt: nowIso,
        lastCheckoutStatus: "completed",
      });
      console.error("[PaymentRecovery] 渠道显示已付款但核验未通过（保留待人工处理）:", {
        outTradeNo,
        reasons: verification.reasons,
      });
      return {
        ok: false,
        action,
        status: "needs_review",
        attempted: false,
        code: "RECONCILE_VERIFICATION_FAILED",
        detail: verification.reasons.join(","),
      };
    }

    // paid_verified：核验全部通过 → 走与 webhook 相同的 completeOrder 幂等入口
    const result = await completeOrder({
      outTradeNo: order.out_trade_no,
      tradeNo: verification.tradeNo,
      apiTradeNo: verification.apiTradeNo ?? undefined,
      paidAmount: order.amount,
      periodEndIso: verification.periodEndIso,
      creem: {
        checkoutId: verification.checkoutId,
        customerId: verification.customerId ?? undefined,
        subscriptionId: verification.subscriptionId ?? undefined,
      },
    });
    if (
      result.ok &&
      (result.membership === "granted" ||
        result.membership === "already_granted" ||
        result.membership === "not_applicable")
    ) {
      await patchOrderLifecycle(admin, outTradeNo, {
        needsReview: false,
        reconciledAt: nowIso,
        reconciledVia: options.source ?? "recovery",
        lastCheckedAt: nowIso,
        lastCheckoutStatus: "completed",
      });
      return { ok: true, action, status: "recovered", attempted: true };
    }
    if (result.membership === "rejected") {
      await patchOrderLifecycle(admin, outTradeNo, {
        needsReview: true,
        reviewReason: "payment_rejected",
        lastCheckedAt: nowIso,
      });
      return {
        ok: false,
        action,
        status: "needs_review",
        attempted: true,
        code: result.code,
        detail: result.error,
      };
    }
    if (result.retryable) {
      await patchOrderLifecycle(admin, outTradeNo, { lastCheckedAt: nowIso });
      return {
        ok: false,
        action,
        status: "failed",
        attempted: true,
        code: result.code ?? "RECONCILE_FAILED",
        detail: result.error,
      };
    }
    await patchOrderLifecycle(admin, outTradeNo, {
      needsReview: true,
      reviewReason: "reconcile_complete_order_failed",
      lastCheckedAt: nowIso,
    });
    return {
      ok: false,
      action,
      status: "needs_review",
      attempted: true,
      code: result.code,
      detail: result.error,
    };
  } catch (err) {
    return {
      ok: false,
      action,
      status: "failed",
      attempted: true,
      code: "RECOVERY_EXCEPTION",
      detail: err instanceof Error ? err.message : String(err),
    };
  } finally {
    await releaseOrderRecoveryLock(admin, outTradeNo, lock.token);
  }
}

/**
 * 支付结果页主动对账（用户本人订单；由 /api/payment/creem/status 调用）。
 * 不依赖每小时 Cron：用户回到支付结果页轮询时即可触发核验与补开。
 * 节流：订单创建 ≥15s 且距上次主动对账 ≥15s 才查询渠道。
 */
export async function maybeReconcileOwnPendingOrder(
  order: OrderRecord,
  now: Date = new Date()
): Promise<{ attempted: boolean; order: OrderRecord; outcome?: RecoveryOutcome }> {
  try {
    if (order.payment_status !== "pending" || order.payment_channel !== "creem") {
      return { attempted: false, order };
    }
    if (!getOrderCreemCheckoutId(order)) return { attempted: false, order };
    const admin = getAdminClient();
    if (!admin) return { attempted: false, order };
    const createdMs = Date.parse(order.created_at);
    if (!Number.isFinite(createdMs) || now.getTime() - createdMs < OWN_RECONCILE_MIN_AGE_MS) {
      return { attempted: false, order };
    }
    const lifecycle = asRecord(parseOrderParam(order).lifecycle) ?? {};
    const lastMs =
      typeof lifecycle.lastReconcileAttemptAt === "string"
        ? Date.parse(lifecycle.lastReconcileAttemptAt)
        : NaN;
    if (Number.isFinite(lastMs) && now.getTime() - lastMs < OWN_RECONCILE_THROTTLE_MS) {
      return { attempted: false, order };
    }
    await patchOrderLifecycle(admin, order.out_trade_no, {
      lastReconcileAttemptAt: now.toISOString(),
    });
    const outcome = await recoverPendingOrder(order.out_trade_no, { now, source: "status" });
    const reload = await getOrderByOutTradeNo(order.out_trade_no);
    return {
      attempted: true,
      order: reload.kind === "found" ? reload.order : order,
      outcome,
    };
  } catch (err) {
    console.error("[PaymentRecovery] 支付结果页对账异常:", order.out_trade_no, err);
    return { attempted: false, order };
  }
}

/**
 * 每日 Cron 入口（vercel.json "30 0 * * *"，Hobby 兼容）：
 *   1. 已支付但会员未开通（含订阅续费同步失败）→ 租约 + 幂等补开；
 *   2. 已退款但会员重算未完成 → 租约 + 幂等重算；
 *   3. 超过 24h 仍 pending → 只读核验 Creem：expired 才标 failed；completed/paid 通过严格核验则自动对账，
 *      核验不通过则保留待人工处理（绝不删除订单）。
 */
export async function recoverPayments(now: Date = new Date()): Promise<PaymentRecoverySummary> {
  const admin = getAdminClient();
  if (!admin) throw new Error("admin client 不可用（SUPABASE_SERVICE_ROLE_KEY 缺失）");
  const nowMs = now.getTime();
  const summary = emptySummary();

  // ---------- 1. 已支付但会员未开通（含订阅续费同步失败）----------
  const { data: paidRows, error: paidErr } = await admin
    .from("orders")
    .select("*")
    .eq("payment_status", "paid")
    .eq("payment_channel", "creem")
    .order("created_at", { ascending: false })
    .limit(SCAN_LIMIT);
  if (paidErr) throw new Error(`扫描已支付订单失败：${paidErr.message}`);

  for (const row of (paidRows as unknown as OrderRecord[] | null) ?? []) {
    const order = row;
    if (order.plan === "custom") continue;
    summary.membership.scanned += 1;
    const marker = getMembershipMarker(order);
    if (marker?.status === "rejected") {
      // 永久拒绝（如 Owner 永久 Pro / 降级）：不重试，只确保管理员可见人工处理状态
      await ensureRejectedReviewMarker(admin, order, marker);
      continue;
    }
    const needsRetry = marker
      ? marker.status === "failed" || marker.status === "pending"
      : order.period_end == null;
    if (!needsRetry) continue;

    const outcome = await recoverMembershipOrder(order.out_trade_no, { now });
    if (outcome.attempted) summary.membership.retried += 1;
    if (outcome.status === "recovered") {
      summary.membership.recovered += 1;
    } else if (outcome.status === "failed" || outcome.status === "needs_review") {
      summary.membership.failed += 1;
      console.error("[PaymentRecovery] 会员补开未成功:", {
        outTradeNo: order.out_trade_no,
        code: outcome.code,
        detail: outcome.detail,
      });
    } else if (outcome.status === "exhausted") {
      summary.membership.skippedExhausted += 1;
    } else if (outcome.status === "locked") {
      summary.membership.locked += 1;
    }
  }

  // ---------- 2. 已退款但会员重算未完成 ----------
  const { data: refundedRows, error: refundedErr } = await admin
    .from("orders")
    .select("*")
    .eq("payment_status", "refunded")
    .eq("payment_channel", "creem")
    .order("created_at", { ascending: false })
    .limit(SCAN_LIMIT);
  if (refundedErr) throw new Error(`扫描已退款订单失败：${refundedErr.message}`);

  for (const row of (refundedRows as unknown as OrderRecord[] | null) ?? []) {
    const order = row;
    summary.refunds.scanned += 1;
    const marker = getRefundRecomputeMarker(order);
    if (!marker || marker.status === "done") continue;

    const outcome = await recoverRefundOrder(order.out_trade_no, { now });
    if (outcome.attempted) summary.refunds.retried += 1;
    if (outcome.status === "recovered") {
      summary.refunds.recovered += 1;
    } else if (outcome.status === "failed") {
      summary.refunds.failed += 1;
      console.error("[PaymentRecovery] 退款重算未成功:", {
        outTradeNo: order.out_trade_no,
        code: outcome.code,
        detail: outcome.detail,
      });
    } else if (outcome.status === "exhausted") {
      summary.refunds.skippedExhausted += 1;
    } else if (outcome.status === "locked") {
      summary.refunds.locked += 1;
    }
  }

  // ---------- 3. 长期 pending 订单：过期核验 + 已付款自动对账（不删除订单）----------
  const cutoffIso = new Date(nowMs - PENDING_EXPIRE_AFTER_MS).toISOString();
  const { data: pendingRows, error: pendingErr } = await admin
    .from("orders")
    .select("*")
    .eq("payment_status", "pending")
    .eq("payment_channel", "creem")
    .lt("created_at", cutoffIso)
    .order("created_at", { ascending: true })
    .limit(100);
  if (pendingErr) throw new Error(`扫描 pending 订单失败：${pendingErr.message}`);

  for (const row of (pendingRows as unknown as OrderRecord[] | null) ?? []) {
    const order = row;
    summary.pendingExpiry.scanned += 1;
    const outcome = await recoverPendingOrder(order.out_trade_no, { now, source: "cron" });
    if (outcome.status === "expired") {
      summary.pendingExpiry.expired += 1;
    } else if (outcome.status === "recovered") {
      summary.pendingExpiry.reconciled += 1;
    } else if (outcome.status === "needs_review") {
      summary.pendingExpiry.flaggedPaid += 1;
      summary.pendingExpiry.needsReview += 1;
      console.error("[PaymentRecovery] 渠道显示已付款但无法自动对账（需人工处理）:", {
        outTradeNo: order.out_trade_no,
        detail: outcome.detail,
      });
    } else if (outcome.status === "unverified" || outcome.status === "not_paid") {
      summary.pendingExpiry.skippedUnverified += 1;
    } else if (outcome.status === "locked") {
      summary.pendingExpiry.locked += 1;
    }
  }

  return summary;
}

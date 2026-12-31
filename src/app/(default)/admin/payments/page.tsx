// ===== /admin/payments：支付 / 权益异常订单（Owner Console，仅 checkAdmin 可见）=====
// 数据：orders 快照（getOrdersSnapshot）+ orders.param 既有标记（lifecycle / membership /
// refund_recompute）。不新增表、不改表结构。
// 用途：
//   - 已付款但永久拒绝（Owner 内部账号 / 降级）→ 人工处理状态与退款流程入口；
//   - 已付款但会员未开通 / 补偿耗尽 / 退款后重算未完成 / 长期 pending / 自动对账核验失败；
//   - 支持手动补开会员、Creem 只读核验对账、重试会员重算、确认人工处理。

import { checkAdmin } from "@/lib/admin/auth";
import AdminGuardMessage from "@/components/admin/guard-message";
import { getOrdersSnapshot } from "@/lib/admin/snapshot";
import {
  buildPaymentExceptionReport,
  type PaymentExceptionKind,
  type PaymentExceptionRow,
} from "@/lib/admin/payment-exceptions";
import {
  Badge,
  Card,
  Empty,
  Section,
  Unavailable,
  formatMoney,
  formatWhen,
} from "@/components/admin/ui";
import PaymentExceptionActions from "@/components/admin/PaymentExceptionActions";

export const dynamic = "force-dynamic";

const KIND_LABELS: Record<PaymentExceptionKind, string> = {
  payment_rejected: "已付款 · 权益永久拒绝",
  membership_pending: "已付款 · 会员未开通",
  recovery_exhausted: "补偿重试耗尽",
  refund_recompute_pending: "退款后重算未完成",
  pending_overdue: "长期待支付",
  reconcile_needs_review: "渠道已付款 · 核验未通过",
  refund_needs_review: "退款币种口径不明",
};

const REVIEW_STATUS_LABELS: Record<string, string> = {
  manual_action_required: "待人工处理",
  acknowledged: "已确认 · 待解决",
  resolved: "已解决",
};

function kindTone(kind: PaymentExceptionKind): "bad" | "warn" | "info" {
  if (kind === "payment_rejected" || kind === "recovery_exhausted") return "bad";
  if (kind === "membership_pending" || kind === "refund_recompute_pending") return "warn";
  return "info";
}

function money(amount: number | null | undefined, currency: string | null | undefined): string {
  if (amount === null || amount === undefined || !Number.isFinite(Number(amount))) return "—";
  return formatMoney(Math.round(Number(amount) * 100), String(currency ?? "").toUpperCase() || "USD");
}

function ExceptionCard({ row }: { row: PaymentExceptionRow }) {
  return (
    <Card className="p-4">
      <div className="flex flex-wrap items-center gap-2">
        {row.kinds.map((kind) => (
          <Badge key={kind} tone={kindTone(kind)}>
            {KIND_LABELS[kind]}
          </Badge>
        ))}
        <Badge tone={row.severity === "critical" ? "bad" : "warn"}>
          {row.severity === "critical" ? "需处理" : "观察"}
        </Badge>
        {row.reviewStatus ? (
          <Badge tone={row.reviewStatus === "resolved" ? "good" : "warn"}>
            {REVIEW_STATUS_LABELS[row.reviewStatus] ?? row.reviewStatus}
          </Badge>
        ) : null}
        <span className="ml-auto font-mono text-xs text-ink-40">{formatWhen(row.createdAt)}</span>
      </div>

      <div className="mt-3 flex flex-wrap items-baseline gap-x-4 gap-y-1 text-sm">
        <span className="font-mono text-xs text-ink">{row.outTradeNo}</span>
        <span className="text-ink-60">
          {row.plan} · {money(row.amount, row.currency)}
          {row.paidAt ? ` · 付款 ${formatWhen(row.paidAt)}` : ""}
        </span>
        <span className="text-xs text-ink-40">
          状态 {row.paymentStatus}
          {row.refundStatus ? ` / 退款 ${row.refundStatus}` : ""}
          {row.refundAmount != null ? ` ${money(row.refundAmount, row.currency)}` : ""}
        </span>
      </div>

      {row.reviewStatus ? (
        <div className="mt-3 rounded-md border border-line bg-paper px-3 py-2 text-xs leading-5 text-ink-60">
          <div>
            人工处理记录：{REVIEW_STATUS_LABELS[row.reviewStatus] ?? row.reviewStatus}
            {row.reasonCode ? ` · 拒绝原因 ${row.reasonCode}` : ""}
            {row.paidAmount != null ? ` · 实付 ${money(row.paidAmount, row.currency)}` : ""}
            {row.detectedAt ? ` · 发现于 ${formatWhen(row.detectedAt)}` : ""}
          </div>
          {row.reason ? <div className="mt-1 break-words">说明：{row.reason}</div> : null}
          {row.acknowledgedAt ? (
            <div className="mt-1">确认时间：{formatWhen(row.acknowledgedAt)}</div>
          ) : null}
          {row.resolvedAt ? (
            <div className="mt-1">
              解决时间：{formatWhen(row.resolvedAt)}
              {row.resolvedReason ? ` · ${row.resolvedReason}` : ""}
            </div>
          ) : null}
        </div>
      ) : null}

      <div className="mt-3 space-y-1 text-xs text-ink-60">
        {row.membershipStatus || row.membershipAttempts != null ? (
          <div>
            会员标记：{row.membershipStatus ?? "无"}
            {row.membershipAttempts != null ? ` · 尝试 ${row.membershipAttempts} 次` : ""}
            {row.membershipLastAttemptAt ? ` · 最近 ${formatWhen(row.membershipLastAttemptAt)}` : ""}
            {row.membershipLastError ? ` · ${row.membershipLastError}` : ""}
          </div>
        ) : null}
        {row.refundRecomputeStatus ? (
          <div>
            退款重算：{row.refundRecomputeStatus}
            {row.refundRecomputeAttempts != null ? ` · 尝试 ${row.refundRecomputeAttempts} 次` : ""}
            {row.refundRecomputeLastError ? ` · ${row.refundRecomputeLastError}` : ""}
          </div>
        ) : null}
        {row.needsReview || row.reviewReason ? (
          <div>
            复核标记：{row.reviewReason ?? "needsReview"}
            {row.reconcileReasons.length > 0 ? ` · ${row.reconcileReasons.join(", ")}` : ""}
          </div>
        ) : null}
        {row.unverifiedReason ? <div>无法核验：{row.unverifiedReason}</div> : null}
        {row.lastCheckedAt || row.lastCheckoutStatus ? (
          <div>
            最近核验：{formatWhen(row.lastCheckedAt)}
            {row.lastCheckoutStatus ? ` · 渠道状态 ${row.lastCheckoutStatus}` : ""}
          </div>
        ) : null}
        {row.recoveryExhausted ? (
          <div className="text-neg">
            补偿已耗尽
            {row.recoveryExhaustedAction ? `（${row.recoveryExhaustedAction}）` : ""}
            {row.recoveryExhaustedAttempts != null ? ` · ${row.recoveryExhaustedAttempts} 次` : ""}
            {row.recoveryExhaustedAt ? ` · ${formatWhen(row.recoveryExhaustedAt)}` : ""}
          </div>
        ) : null}
      </div>

      <div className="mt-3">
        <PaymentExceptionActions row={row} />
      </div>
    </Card>
  );
}

export default async function AdminPaymentsPage() {
  const guard = await checkAdmin();
  if (!guard.ok) return <AdminGuardMessage code={guard.code} error={guard.error} />;

  const snapshot = await getOrdersSnapshot();
  if (!snapshot.available) {
    return (
      <div className="space-y-3">
        <Unavailable reason={snapshot.error ?? "订单快照不可用"} />
      </div>
    );
  }

  const report = buildPaymentExceptionReport(snapshot.rows, new Date());

  return (
    <div className="space-y-4">
      <Section
        title="支付 / 权益异常订单"
        meta={
          <span>
            共 {report.total} 笔（需处理 {report.critical} 笔）
            {snapshot.truncated ? " · 快照已截断" : ""}
          </span>
        }
      >
        <div className="flex flex-wrap gap-2 text-xs text-ink-60">
          {(Object.keys(KIND_LABELS) as PaymentExceptionKind[]).map((kind) => (
            <span key={kind} className="rounded-sm border border-line bg-paper px-2 py-1">
              {KIND_LABELS[kind]}：{report.byKind[kind]}
            </span>
          ))}
        </div>
        <p className="mt-3 text-xs leading-5 text-ink-40">
          已付款但被永久拒绝的订单不会重试开通，也不会自动退款；请按实付金额在 Creem
          后台人工退款（退款完成后订单会转为 refunded 并自动把人工处理记录置为已解决）。
          手动操作均复用 Cron 同一幂等入口（租约 + 单订单重试上限 24 次）。
        </p>
      </Section>

      {report.rows.length === 0 ? (
        <Empty>暂无支付 / 权益异常订单</Empty>
      ) : (
        <div className="space-y-3">
          {report.rows.map((row) => (
            <ExceptionCard key={row.orderId} row={row} />
          ))}
        </div>
      )}
    </div>
  );
}

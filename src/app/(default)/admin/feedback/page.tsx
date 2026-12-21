// ===== /admin/feedback：用户反馈管理（Owner Console，仅 checkAdmin 可见）=====
// 数据：Supabase public.product_feedback（RLS：仅本人可插入/读取；owner 经 service_role 读取/更新）
// 能力：按状态/类型筛选、查看正文与评分、更新处理状态（new / in_progress / resolved）与管理员备注。
// 隐私：本页内容仅 owner 可见；不输出用户邮箱/UUID（仅列表内部使用 user_id 已由服务层丢弃展示）。

import Link from "next/link";
import {
  Badge,
  Card,
  Empty,
  Unavailable,
} from "@/components/admin/ui";
import { checkAdmin } from "@/lib/admin/auth";
import AdminGuardMessage from "@/components/admin/guard-message";
import {
  FEEDBACK_STATUSES,
  FEEDBACK_TYPES,
  isFeedbackStatus,
  isFeedbackType,
  listFeedbackAdmin,
  type FeedbackRow,
  type FeedbackStatus,
  type FeedbackType,
} from "@/lib/feedback/service";
import FeedbackAdminControls from "@/components/admin/FeedbackAdminControls";

export const dynamic = "force-dynamic";

const TYPE_LABELS: Record<FeedbackType, string> = {
  bug: "问题（Bug）",
  feature: "功能建议",
  experience: "使用体验",
  other: "其他",
};

const STATUS_LABELS: Record<FeedbackStatus, string> = {
  new: "待处理",
  in_progress: "处理中",
  resolved: "已解决",
};

const MODULE_LABELS: Record<string, string> = {
  dashboard: "工作台",
  audit: "审计",
  reports: "报告",
  keywords: "关键词",
  competitors: "竞品",
  settings: "设置",
  other: "其他",
};

function statusTone(status: FeedbackStatus): "warn" | "info" | "good" {
  if (status === "new") return "warn";
  if (status === "in_progress") return "info";
  return "good";
}

/** 管理端时间：统一为 UTC `YYYY-MM-DD HH:mm:ss`（兼容 Postgres 的 +00:00 与小数秒） */
function formatFeedbackWhen(iso: string | null | undefined): string {
  if (!iso) return "—";
  return iso
    .replace("T", " ")
    .replace(/\.\d+/, "")
    .replace(/(Z|[+-]\d{2}:?\d{2})$/, "");
}

function buildHref(params: { status?: string | null; type?: string | null }): string {
  const sp = new URLSearchParams();
  if (params.status) sp.set("status", params.status);
  if (params.type) sp.set("type", params.type);
  const q = sp.toString();
  return q ? `/admin/feedback?${q}` : "/admin/feedback";
}

function FeedbackItem({ row }: { row: FeedbackRow }) {
  return (
    <Card className="p-4">
      <div className="flex flex-wrap items-center gap-2">
        <Badge tone={statusTone(row.status)}>{STATUS_LABELS[row.status]}</Badge>
        <Badge tone="neutral">{TYPE_LABELS[row.type]}</Badge>
        <span className="text-xs text-ink-60">{MODULE_LABELS[row.module] ?? row.module}</span>
        {row.rating !== null ? (
          <span className="font-mono text-xs text-ink-60">满意度 {row.rating}/5</span>
        ) : null}
        <span className="ml-auto font-mono text-xs text-ink-40">{formatFeedbackWhen(row.createdAt)}</span>
      </div>
      <p className="mt-3 whitespace-pre-wrap break-words text-sm leading-6 text-ink">
        {row.content}
      </p>
      {row.adminNote ? (
        <p className="mt-3 rounded-md border border-line bg-paper px-3 py-2 text-xs leading-5 text-ink-60">
          管理员备注：{row.adminNote}
        </p>
      ) : null}
      <FeedbackAdminControls id={row.id} status={row.status} adminNote={row.adminNote} />
    </Card>
  );
}

export default async function AdminFeedbackPage({
  searchParams,
}: {
  searchParams: Promise<{ status?: string; type?: string }>;
}) {
  const guard = await checkAdmin();
  if (!guard.ok) return <AdminGuardMessage code={guard.code} error={guard.error} />;
  const sp = await searchParams;
  const statusFilter = isFeedbackStatus(sp.status) ? sp.status : null;
  const typeFilter = isFeedbackType(sp.type) ? sp.type : null;

  const result = await listFeedbackAdmin({
    status: statusFilter,
    type: typeFilter,
    limit: 100,
  });

  const statusFilters: Array<{ value: FeedbackStatus | null; label: string }> = [
    { value: null, label: "全部状态" },
    ...FEEDBACK_STATUSES.map((s) => ({ value: s, label: STATUS_LABELS[s] })),
  ];
  const typeFilters: Array<{ value: FeedbackType | null; label: string }> = [
    { value: null, label: "全部类型" },
    ...FEEDBACK_TYPES.map((t) => ({ value: t, label: TYPE_LABELS[t] })),
  ];

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="text-sm font-semibold text-ink">用户反馈</div>
          <div className="mt-1 text-xs text-ink-40">
            共 {result.total} 条匹配 · 最多显示最近 100 条 · 仅 owner 可见
          </div>
        </div>
        <Link href="/admin/product" className="text-xs font-medium text-brand hover:underline">
          ← 返回产品运营看板
        </Link>
      </div>

      <div className="flex flex-wrap items-center gap-4">
        <div className="flex flex-wrap items-center gap-1">
          <span className="text-xs text-ink-40">状态</span>
          {statusFilters.map((f) => {
            const active = statusFilter === f.value;
            return (
              <Link
                key={f.value ?? "all"}
                href={buildHref({ status: f.value, type: typeFilter })}
                className={`rounded-md border px-2 py-1 text-xs ${
                  active
                    ? "border-brand bg-brand/15 text-ink"
                    : "border-line bg-card text-ink-60 hover:bg-line-soft"
                }`}
              >
                {f.label}
              </Link>
            );
          })}
        </div>
        <div className="flex flex-wrap items-center gap-1">
          <span className="text-xs text-ink-40">类型</span>
          {typeFilters.map((f) => {
            const active = typeFilter === f.value;
            return (
              <Link
                key={f.value ?? "all"}
                href={buildHref({ status: statusFilter, type: f.value })}
                className={`rounded-md border px-2 py-1 text-xs ${
                  active
                    ? "border-brand bg-brand/15 text-ink"
                    : "border-line bg-card text-ink-60 hover:bg-line-soft"
                }`}
              >
                {f.label}
              </Link>
            );
          })}
        </div>
      </div>

      {!result.available ? (
        <Unavailable reason="product_feedback 不可用（0020 迁移可能尚未应用或 Supabase admin 未配置）" />
      ) : result.rows.length === 0 ? (
        <Empty>当前筛选条件下没有反馈</Empty>
      ) : (
        <div className="space-y-3">
          {result.rows.map((row) => (
            <FeedbackItem key={row.id} row={row} />
          ))}
        </div>
      )}
    </div>
  );
}

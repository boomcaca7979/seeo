"use client";

// ===== 核心产品闭环：Finding 列表 + 优化行动（创建 / 状态流转 / 备注 / 复验） =====
// 数据全部来自持久化 API（/api/findings、/api/actions/finding），刷新后仍在。
// 诚实边界：
//   - 手动「完成工作」只进入 awaiting_verification，由复验审计决定 verified / 仍存在 / 无法验证；
//   - 没有验证证据时不显示「已验证解决」；
//   - 行动与问题都不会被物理删除，忽略保留原因与操作记录。

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useLocale, useTranslations } from "next-intl";
import { useToast } from "@/components/dashboard/Toast";
import { resolveApiErrorMessage } from "@/lib/billing-error-client";
import { StatusBadge } from "@/components/viz/StatusBadge";
import { SectionCard, EmptyBlock, fmtNum } from "@/components/audit/ui";
import type { VizTone } from "@/components/viz/tokens";

type FindingStatus = "new" | "persisting" | "resolved" | "regressed" | "dismissed" | "unverified";
type ActionStatus = "open" | "in_progress" | "awaiting_verification" | "verified" | "dismissed" | "regressed";

interface FindingEventItem {
  event: string;
  detail: string | null;
  created_at: string;
  audit_id: number | null;
}

interface FindingItem {
  id: number;
  fingerprint: string;
  ruleId: string;
  url: string;
  severity: "error" | "warning" | "notice";
  title: string;
  detail: string;
  suggestion: string | null;
  status: FindingStatus;
  firstSeenAt: string;
  lastSeenAt: string;
  firstAuditId: number | null;
  lastAuditId: number | null;
  resolvedAt: string | null;
  resolvedAuditId: number | null;
  regressedAt: string | null;
  regressedAuditId: number | null;
  regressionCount: number;
  dismissReason: string | null;
  events?: FindingEventItem[];
}

interface ActionEventItem {
  event: string;
  at: string;
  by?: string | null;
  detail?: string | null;
  auditId?: number | null;
}

interface ActionVerificationFinding {
  fingerprint: string;
  findingId: number;
  ruleId: string;
  url: string;
  status: string;
  outcome: string | null;
  reason: string | null;
}

interface ActionVerification {
  auditId: number;
  checkedAt?: string;
  outcome: "resolved" | "still_present" | "unable_to_verify" | "regressed";
  findings?: ActionVerificationFinding[];
  resolved?: number;
  stillPresent?: number;
  unable?: number;
}

interface ActionItem {
  id: number;
  domain: string;
  title: string;
  description: string | null;
  priority: string;
  status: ActionStatus;
  owner: string | null;
  dueDate: string | null;
  note: string | null;
  executionNote: string | null;
  linkedFindings: FindingItem[];
  verification: ActionVerification | null;
  lastVerifiedAuditId: number | null;
  verifiedAt: string | null;
  dismissedReason: string | null;
  events: ActionEventItem[];
  createdAt: string;
  updatedAt: string;
}

interface VerificationSummary {
  id: number;
  auditId: number;
  previousAuditId: number | null;
  comparedAt: string;
  comparable: boolean;
  incomparableReason: string | null;
  counts: { resolved: number; stillPresent: number; regressed: number; newIssue: number; unableToVerify: number };
}

interface FindingsData {
  domain: string;
  findings: FindingItem[];
  counts: {
    total: number;
    new: number;
    persisting: number;
    resolved: number;
    regressed: number;
    dismissed: number;
    unverified: number;
    bySeverity: { error: number; warning: number; notice: number };
  };
  verification: VerificationSummary | null;
  verificationHistory: VerificationSummary[];
  actions: ActionItem[];
  latestAudit: { id: number; depth: "quick" | "full"; status: string; finishedAt: string | null } | null;
}

const FINDING_STATUS_TONE: Record<FindingStatus, VizTone> = {
  new: "warn",
  persisting: "warn",
  resolved: "pos",
  regressed: "neg",
  dismissed: "neutral",
  unverified: "info",
};

const ACTION_STATUS_TONE: Record<ActionStatus, VizTone> = {
  open: "warn",
  in_progress: "info",
  awaiting_verification: "accent",
  verified: "pos",
  dismissed: "neutral",
  regressed: "neg",
};

function appendZ(iso: string): string {
  if (!iso) return iso;
  return /Z$|[+-]\d{2}:?\d{2}$/.test(iso) ? iso : iso.replace(" ", "T") + "Z";
}

function fmtTime(iso: string | null | undefined, locale: "en" | "zh"): string {
  if (!iso) return "—";
  const d = new Date(appendZ(iso));
  if (Number.isNaN(d.getTime())) return iso;
  try {
    return d.toLocaleString(locale === "zh" ? "zh-CN" : "en-US", {
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    });
  } catch {
    return iso;
  }
}

function localized(raw: string, locale: "en" | "zh"): string {
  const trimmed = raw.trim();
  if (trimmed.startsWith("{")) {
    try {
      const obj = JSON.parse(trimmed) as { en?: string; zh?: string };
      if (typeof obj.en === "string" || typeof obj.zh === "string") {
        return locale === "zh" ? obj.zh ?? obj.en ?? raw : obj.en ?? obj.zh ?? raw;
      }
    } catch {
      // fallthrough
    }
  }
  return raw;
}

export default function FindingActionsPanel({
  domain,
  projectId,
  initialRule,
  onAuditStarted,
}: {
  domain: string;
  projectId?: string | null;
  initialRule?: string | null;
  onAuditStarted?: () => void;
}) {
  const t = useTranslations("dashboard.findingActions");
  const locale = useLocale() as "en" | "zh";
  const { show, Toast } = useToast();

  const [data, setData] = useState<FindingsData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [filterStatus, setFilterStatus] = useState<FindingStatus | "all" | "unresolved">("all");
  const [sortBy, setSortBy] = useState<"severity" | "lastSeen">("severity");
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [expandedActionId, setExpandedActionId] = useState<number | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [createMode, setCreateMode] = useState<"findings" | "custom" | null>(null);
  const [form, setForm] = useState({
    title: "",
    description: "",
    priority: "medium",
    owner: "",
    dueDate: "",
    note: "",
  });
  const [pollingAuditId, setPollingAuditId] = useState<number | null>(null);
  const ruleAppliedRef = useRef<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      const res = await fetch(`/api/findings?domain=${encodeURIComponent(domain)}`, { cache: "no-store" });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.data) {
        setError(resolveApiErrorMessage(json?.code ? { code: json.code } : {}, locale, t("loadFailed")));
        return;
      }
      setData(json.data as FindingsData);
    } catch {
      setError(t("loadFailed"));
    } finally {
      setLoading(false);
    }
  }, [domain, locale, t]);

  useEffect(() => {
    const id = window.setTimeout(() => {
      setLoading(true);
      setSelected(new Set());
      setExpandedActionId(null);
      void load();
    }, 0);
    return () => window.clearTimeout(id);
  }, [load]);

  // 支持从审计页跳转过来时按规则预选问题
  useEffect(() => {
    if (!data || !initialRule || ruleAppliedRef.current === `${initialRule}:${domain}`) return;
    ruleAppliedRef.current = `${initialRule}:${domain}`;
    const ids = data.findings
      .filter((f) => f.ruleId === initialRule && f.status !== "dismissed" && f.status !== "resolved")
      .map((f) => f.id);
    if (ids.length > 0) {
      const timer = window.setTimeout(() => setSelected(new Set(ids)), 0);
      return () => window.clearTimeout(timer);
    }
  }, [data, initialRule, domain]);

  // 复验审计轮询：审计结束后重新加载验证结果
  useEffect(() => {
    if (!pollingAuditId) return;
    let cancelled = false;
    const tick = async () => {
      try {
        const res = await fetch(`/api/audit/status?id=${pollingAuditId}`, { cache: "no-store" });
        const json = await res.json().catch(() => null);
        const status = json?.data?.status as string | undefined;
        if (cancelled) return;
        if (status && status !== "running") {
          setPollingAuditId(null);
          await load();
          onAuditStarted?.();
        }
      } catch {
        // 轮询失败下次继续
      }
    };
    const timer = window.setInterval(() => void tick(), 3000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [pollingAuditId, load, onAuditStarted]);

  const unresolvedCount = useMemo(() => {
    if (!data) return 0;
    return data.findings.filter((f) => ["new", "persisting", "regressed", "unverified"].includes(f.status)).length;
  }, [data]);

  const visibleFindings = useMemo(() => {
    if (!data) return [];
    let list = data.findings;
    if (filterStatus === "unresolved") {
      list = list.filter((f) => ["new", "persisting", "regressed", "unverified"].includes(f.status));
    } else if (filterStatus !== "all") {
      list = list.filter((f) => f.status === filterStatus);
    }
    const sevRank = { error: 3, warning: 2, notice: 1 } as const;
    return [...list].sort((a, b) => {
      if (sortBy === "lastSeen") return (b.lastSeenAt ?? "").localeCompare(a.lastSeenAt ?? "");
      return sevRank[b.severity] - sevRank[a.severity] || (b.lastSeenAt ?? "").localeCompare(a.lastSeenAt ?? "");
    });
  }, [data, filterStatus, sortBy]);

  const toggleSelect = (id: number) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const selectAllUnresolved = () => {
    if (!data) return;
    setSelected(
      new Set(
        data.findings
          .filter((f) => ["new", "persisting", "regressed", "unverified"].includes(f.status))
          .map((f) => f.id)
      )
    );
  };

  const openCreate = (mode: "findings" | "custom") => {
    const selectedFindings = data?.findings.filter((f) => selected.has(f.id)) ?? [];
    const ruleIds = [...new Set(selectedFindings.map((f) => f.ruleId))];
    setForm({
      title:
        mode === "custom"
          ? ""
          : ruleIds.length === 1
            ? `Fix ${ruleIds[0]} (${selectedFindings.length})`
            : `Fix ${selectedFindings.length} SEO findings`,
      description: "",
      priority: selectedFindings.some((f) => f.severity === "error") ? "high" : "medium",
      owner: "",
      dueDate: "",
      note: "",
    });
    setCreateMode(mode);
  };

  async function submitCreate() {
    if (!createMode) return;
    setBusy("create");
    try {
      const res = await fetch("/api/actions/finding", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          domain,
          projectId: projectId && /^\d+$/.test(projectId) ? Number(projectId) : undefined,
          findingIds: createMode === "findings" ? [...selected] : [],
          title: form.title,
          description: form.description,
          priority: form.priority,
          owner: form.owner,
          dueDate: form.dueDate,
          note: form.note,
        }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.data) {
        show(resolveApiErrorMessage(json?.code ? { code: json.code } : {}, locale, t("createFailed")), "error");
        return;
      }
      show(json.duplicate ? t("duplicateNotice") : t("created"), json.duplicate ? "info" : "success");
      setCreateMode(null);
      setSelected(new Set());
      setExpandedActionId(json.data.action?.id ?? null);
      await load();
      onAuditStarted?.();
    } catch {
      show(t("createFailed"), "error");
    } finally {
      setBusy(null);
    }
  }

  async function patchAction(id: number, patch: Record<string, unknown>, successKey?: string) {
    setBusy(`action:${id}`);
    try {
      const res = await fetch(`/api/actions/finding/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(patch),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok) {
        show(resolveApiErrorMessage(json?.code ? { code: json.code } : {}, locale, t("updateFailed")), "error");
        return;
      }
      if (successKey) show(t(successKey as "statusChanged"), "success");
      await load();
    } catch {
      show(t("updateFailed"), "error");
    } finally {
      setBusy(null);
    }
  }

  async function submitFindingOp(findingId: number, operation: "dismiss" | "reopen") {
    let reason: string | null = null;
    if (operation === "dismiss") {
      reason = window.prompt(t("dismissReason"), "");
      if (reason === null) return;
    }
    setBusy(`finding:${findingId}`);
    try {
      const res = await fetch("/api/findings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ domain, findingId, operation, reason }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok) {
        show(resolveApiErrorMessage(json?.code ? { code: json.code } : {}, locale, t("updateFailed")), "error");
        return;
      }
      show(t("statusChanged"), "success");
      setSelected((prev) => {
        const next = new Set(prev);
        next.delete(findingId);
        return next;
      });
      await load();
    } catch {
      show(t("updateFailed"), "error");
    } finally {
      setBusy(null);
    }
  }

  async function startReaudit() {
    setBusy("reaudit");
    try {
      const depth = data?.latestAudit?.depth === "full" ? "full" : "quick";
      const res = await fetch("/api/audit/reaudit", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ domain, depth }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok) {
        show(resolveApiErrorMessage(json?.code ? { code: json.code } : {}, locale, t("reauditFailed")), "error");
        return;
      }
      show(t("reauditStarted"), "success");
      setPollingAuditId(Number(json.data?.auditId ?? 0) || null);
      onAuditStarted?.();
    } catch {
      show(t("reauditFailed"), "error");
    } finally {
      setBusy(null);
    }
  }

  if (loading && !data) {
    return (
      <div className="mt-5 space-y-3">
        {[0, 1].map((i) => (
          <div key={i} className="h-20 animate-pulse rounded-lg border border-line bg-paper" />
        ))}
      </div>
    );
  }

  if (error && !data) {
    return (
      <div className="card-a mt-5 border-neg p-4">
        <p className="font-sans text-sm text-neg">{error}</p>
      </div>
    );
  }

  if (!data) return null;

  const latestVerification = data.verificationHistory[0] ?? null;
  const selectedCount = selected.size;

  return (
    <div className="mt-5 space-y-4">
      {/* ===== 标题 + 计数 + 操作 ===== */}
      <SectionCard
        title={t("title")}
        subtitle={t("counts", {
          total: fmtNum(data.counts.total),
          unresolved: fmtNum(unresolvedCount),
          resolved: fmtNum(data.counts.resolved),
        })}
        right={
          <div className="flex flex-wrap items-center gap-2">
            <button
              onClick={() => void load()}
              disabled={loading}
              className="btn-secondary px-3 py-1.5 text-xs disabled:opacity-60"
            >
              {loading ? t("loading") : t("refresh")}
            </button>
            <button onClick={() => openCreate("custom")} className="btn-secondary px-3 py-1.5 text-xs">
              {t("createCustom")}
            </button>
          </div>
        }
      >
        {/* 复验结果汇总（真实数据；可比较性如实说明） */}
        {latestVerification ? (
          <div className="flex flex-wrap items-center gap-2 font-mono text-xs">
            <span className="text-ink-40">{t("lastVerification")}:</span>
            <span className="text-ink-60">
              {t("verificationSummary", {
                auditId: latestVerification.auditId,
                resolved: latestVerification.counts.resolved,
                stillPresent: latestVerification.counts.stillPresent,
                unable: latestVerification.counts.unableToVerify,
              })}
            </span>
            {!latestVerification.comparable && (
              <span className="badge-warn">{t("verificationIncomparable")}</span>
            )}
            <Link href={`/app/audit?domain=${encodeURIComponent(domain)}`} className="text-brand hover:underline">
              {t("goAudit")} →
            </Link>
          </div>
        ) : (
          <p className="font-sans text-xs text-ink-40">{t("verification.empty")}</p>
        )}

        {data.findings.length === 0 ? (
          <div className="mt-3">
            <EmptyBlock title={t("empty")} />
            <div className="mt-3">
              <Link href="/app/audit" className="btn-primary px-3 py-1.5 text-xs">
                {t("goAudit")}
              </Link>
            </div>
          </div>
        ) : null}
      </SectionCard>

      {/* ===== 行动列表 ===== */}
      {data.actions.length > 0 && (
        <SectionCard title={t("actionListTitle")} bodyClassName="mt-0">
          <div className="divide-y divide-line-soft">
            {data.actions.map((action) => {
              const open = expandedActionId === action.id;
              const linkedCount = action.linkedFindings?.length ?? 0;
              return (
                <div key={action.id} data-testid={`finding-action-${action.id}`}>
                  <button
                    onClick={() => setExpandedActionId(open ? null : action.id)}
                    className="flex w-full flex-wrap items-center gap-x-3 gap-y-1 px-3 py-3 text-left transition-colors hover:bg-line-soft/40"
                  >
                    <StatusBadge
                      label={t(`actionStatus.${action.status}` as "actionStatus.open")}
                      tone={ACTION_STATUS_TONE[action.status] ?? "info"}
                    />
                    <span className="min-w-0 flex-1 truncate font-sans text-sm font-medium text-ink">
                      {action.title}
                    </span>
                    <span className="font-mono text-xs text-ink-40">
                      {linkedCount > 0 ? `${linkedCount} · ${t("linkedFindings")}` : t("noLinkedFindings")}
                    </span>
                    <span className="font-mono text-xs text-ink-40">{fmtTime(action.updatedAt, locale)}</span>
                    <span className="font-mono text-xs text-ink-40">{open ? "▾" : "▸"}</span>
                  </button>

                  {open && (
                    <div className="space-y-4 bg-line-soft/20 px-4 py-4">
                      {/* 描述 / 元信息 */}
                      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                        <div className="text-xs">
                          <div className="font-mono text-ink-40">{t("description")}</div>
                          <p className="mt-1 font-sans text-ink-60">{action.description || "—"}</p>
                        </div>
                        <div className="text-xs">
                          <div className="font-mono text-ink-40">{t("priority")}</div>
                          <div className="mt-1 font-sans text-ink-60">
                            {t(`priority${action.priority === "high" ? "High" : action.priority === "low" ? "Low" : "Medium"}` as "priorityHigh")}
                            {action.owner ? ` · ${action.owner}` : ""}
                            {action.dueDate ? ` · ${action.dueDate}` : ""}
                          </div>
                        </div>
                        <div className="text-xs">
                          <div className="font-mono text-ink-40">{t("statusLabel")}</div>
                          <div className="mt-1 font-sans text-ink-60">
                            {t(`actionStatus.${action.status}` as "actionStatus.open")}
                          </div>
                          <div className="mt-0.5 font-mono text-[0.625rem] text-ink-40">
                            {t("createdAtLabel")}: {fmtTime(action.createdAt, locale)}
                          </div>
                        </div>
                        <div className="text-xs">
                          <div className="font-mono text-ink-40">{t("lastVerification")}</div>
                          <div className="mt-1 font-sans text-ink-60">
                            {action.verification
                              ? `${t(`verificationOutcome.${action.verification.outcome}` as "verificationOutcome.resolved")} · #${action.verification.auditId}`
                              : t("verificationNone")}
                          </div>
                        </div>
                      </div>

                      {/* 关联问题 */}
                      <div>
                        <div className="font-mono text-xs text-ink-40">{t("linkedFindings")}</div>
                        {linkedCount === 0 ? (
                          <p className="mt-1 font-sans text-xs text-ink-40">{t("noLinkedFindings")}</p>
                        ) : (
                          <ul className="mt-1 space-y-1">
                            {action.linkedFindings.map((f) => (
                              <li key={f.id} className="flex flex-wrap items-center gap-2 font-mono text-xs">
                                <StatusBadge
                                  label={t(`findingStatus.${f.status}` as "findingStatus.new")}
                                  tone={FINDING_STATUS_TONE[f.status] ?? "info"}
                                />
                                <span className="text-ink">{f.ruleId}</span>
                                <span className="break-all text-ink-40">{f.url.replace(/^https?:\/\//, "")}</span>
                                <span className="text-ink-40">· {f.severity}</span>
                                <span className="text-ink-40">· {fmtTime(f.lastSeenAt, locale)}</span>
                                {f.resolvedAt ? (
                                  <span className="text-pos">{t("resolvedAt")} {fmtTime(f.resolvedAt, locale)}</span>
                                ) : null}
                                {f.regressedAt ? (
                                  <span className="text-neg">
                                    {t("regressedAt")} {fmtTime(f.regressedAt, locale)}
                                    {f.regressionCount > 1 ? ` · ${t("regressionCount", { n: f.regressionCount })}` : ""}
                                  </span>
                                ) : null}
                              </li>
                            ))}
                          </ul>
                        )}
                      </div>

                      {/* 备注 / 执行说明（可保存） */}
                      <ActionNotes
                        action={action}
                        disabled={busy === `action:${action.id}`}
                        onSave={(patch) =>
                          patchAction(action.id, patch, Object.keys(patch).some((k) => k !== "status") ? "saved" : "statusChanged")
                        }
                      />

                      {/* 最近验证结果明细 */}
                      {action.verification?.findings && action.verification.findings.length > 0 && (
                        <div>
                          <div className="font-mono text-xs text-ink-40">{t("lastVerification")}</div>
                          <ul className="mt-1 space-y-0.5 font-mono text-xs text-ink-60">
                            {action.verification.findings.map((vf) => (
                              <li key={vf.fingerprint} className="break-all">
                                {vf.ruleId} · {vf.url.replace(/^https?:\/\//, "")} →{" "}
                                {vf.outcome ? t(`verificationOutcome.${vf.outcome}` as "verificationOutcome.resolved") : t(`findingStatus.${vf.status as FindingStatus}` as "findingStatus.new")}
                                {vf.reason ? ` (${vf.reason})` : ""}
                              </li>
                            ))}
                          </ul>
                        </div>
                      )}

                      {/* 操作记录 */}
                      <div>
                        <div className="font-mono text-xs text-ink-40">{t("operations")}</div>
                        <ol className="mt-1 space-y-1">
                          {[...action.events].reverse().map((ev, i) => (
                            <li key={`${ev.event}-${i}`} className="font-mono text-xs text-ink-60">
                              <span className="text-ink-40">{fmtTime(ev.at, locale)}</span>{" "}
                              <span className="text-ink">{eventLabel(ev.event, t)}</span>
                              {ev.detail ? <span className="text-ink-40"> — {ev.detail}</span> : null}
                            </li>
                          ))}
                        </ol>
                      </div>

                      {/* 下一步操作（每个按钮都执行真实 API 调用） */}
                      <div>
                        <div className="font-mono text-xs text-ink-40">{t("nextStep")}</div>
                        <div className="mt-1 flex flex-wrap items-center gap-2">
                          {action.status === "open" && (
                            <button
                              disabled={busy === `action:${action.id}`}
                              onClick={() => void patchAction(action.id, { status: "in_progress" }, "statusChanged")}
                              className="btn-primary px-3 py-1.5 text-xs disabled:opacity-60"
                            >
                              {t("startWork")}
                            </button>
                          )}
                          {(action.status === "open" || action.status === "in_progress") && (
                            <button
                              disabled={busy === `action:${action.id}`}
                              onClick={() => void patchAction(action.id, { status: "awaiting_verification" }, "statusChanged")}
                              className="btn-secondary px-3 py-1.5 text-xs disabled:opacity-60"
                            >
                              {t("markDone")}
                            </button>
                          )}
                          {action.status === "awaiting_verification" && (
                            <>
                              <button
                                disabled={busy === "reaudit"}
                                onClick={() => void startReaudit()}
                                className="btn-primary px-3 py-1.5 text-xs disabled:opacity-60"
                              >
                                {busy === "reaudit" ? t("verifying") : t("verifyNow")}
                              </button>
                              <button
                                disabled={busy === `action:${action.id}`}
                                onClick={() => void patchAction(action.id, { status: "in_progress" }, "statusChanged")}
                                className="btn-secondary px-3 py-1.5 text-xs disabled:opacity-60"
                              >
                                {t("resumeWork")}
                              </button>
                            </>
                          )}
                          {action.status === "regressed" && (
                            <>
                              <button
                                disabled={busy === `action:${action.id}`}
                                onClick={() => void patchAction(action.id, { status: "in_progress" }, "statusChanged")}
                                className="btn-primary px-3 py-1.5 text-xs disabled:opacity-60"
                              >
                                {t("resumeWork")}
                              </button>
                              <button
                                disabled={busy === "reaudit"}
                                onClick={() => void startReaudit()}
                                className="btn-secondary px-3 py-1.5 text-xs disabled:opacity-60"
                              >
                                {t("verifyNow")}
                              </button>
                            </>
                          )}
                          {action.status === "verified" && (
                            <>
                              <span className="font-sans text-xs text-pos">{t("actionStatus.verified")}</span>
                              <button
                                disabled={busy === "reaudit"}
                                onClick={() => void startReaudit()}
                                className="btn-secondary px-3 py-1.5 text-xs disabled:opacity-60"
                              >
                                {busy === "reaudit" ? t("verifying") : t("recheck")}
                              </button>
                            </>
                          )}
                          {action.status === "dismissed" && (
                            <button
                              disabled={busy === `action:${action.id}`}
                              onClick={() => void patchAction(action.id, { status: "open" }, "statusChanged")}
                              className="btn-secondary px-3 py-1.5 text-xs disabled:opacity-60"
                            >
                              {t("reopenAction")}
                            </button>
                          )}
                          {action.status !== "dismissed" && action.status !== "verified" && (
                            <button
                              disabled={busy === `action:${action.id}`}
                              onClick={() => {
                                const reason = window.prompt(t("dismissReason"), "");
                                if (reason === null) return;
                                void patchAction(action.id, { status: "dismissed", dismissedReason: reason }, "statusChanged");
                              }}
                              className="btn-secondary px-3 py-1.5 text-xs disabled:opacity-60"
                            >
                              {t("dismissAction")}
                            </button>
                          )}
                        </div>
                        {action.dismissedReason ? (
                          <p className="mt-1 font-sans text-xs text-ink-40">
                            {t("dismissReason")}: {action.dismissedReason}
                          </p>
                        ) : null}
                        <p className="mt-1 font-sans text-xs text-ink-40">{t("statusChangedHint")}</p>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </SectionCard>
      )}

      {/* ===== 问题列表 ===== */}
      {data.findings.length > 0 && (
        <SectionCard
          title={t("findingListTitle")}
          bodyClassName="mt-0"
          right={
            <div className="flex flex-wrap items-center gap-2">
              <label className="flex items-center gap-1 font-mono text-xs text-ink-40">
                {t("filterStatus")}
                <select
                  value={filterStatus}
                  onChange={(e) => setFilterStatus(e.target.value as FindingStatus | "all" | "unresolved")}
                  className="rounded-md border border-line bg-card px-2 py-1 font-mono text-xs text-ink"
                >
                  <option value="all">{t("filterAll")}</option>
                  <option value="unresolved">{t("filterUnresolved")}</option>
                  <option value="new">{t("findingStatus.new")}</option>
                  <option value="persisting">{t("findingStatus.persisting")}</option>
                  <option value="resolved">{t("findingStatus.resolved")}</option>
                  <option value="regressed">{t("findingStatus.regressed")}</option>
                  <option value="unverified">{t("findingStatus.unverified")}</option>
                  <option value="dismissed">{t("findingStatus.dismissed")}</option>
                </select>
              </label>
              <label className="flex items-center gap-1 font-mono text-xs text-ink-40">
                {t("sort")}
                <select
                  value={sortBy}
                  onChange={(e) => setSortBy(e.target.value as "severity" | "lastSeen")}
                  className="rounded-md border border-line bg-card px-2 py-1 font-mono text-xs text-ink"
                >
                  <option value="severity">{t("sortSeverity")}</option>
                  <option value="lastSeen">{t("sortLastSeen")}</option>
                </select>
              </label>
              <button
                onClick={selectAllUnresolved}
                className="btn-secondary px-2 py-1 text-xs"
              >
                {t("selectAll")}
              </button>
            </div>
          }
        >
          {/* 批量创建栏 */}
          <div className="mb-3 flex flex-wrap items-center gap-2 border-b border-line-soft pb-3">
            <button
              disabled={selectedCount === 0}
              onClick={() => openCreate("findings")}
              className="btn-primary px-3 py-1.5 text-xs disabled:opacity-60"
              data-testid="create-action-from-findings"
            >
              {t("createFromFindings", { n: selectedCount })}
            </button>
            {selectedCount > 0 && (
              <span className="font-mono text-xs text-ink-40">{t("selected", { n: selectedCount })}</span>
            )}
            {selectedCount > 0 && (
              <button
                onClick={() => setSelected(new Set())}
                className="font-mono text-xs text-ink-40 hover:text-ink"
              >
                {t("cancel")}
              </button>
            )}
          </div>

          <div className="divide-y divide-line-soft">
            {visibleFindings.map((f) => {
              const selectable = f.status !== "dismissed" && f.status !== "resolved";
              const isSelected = selected.has(f.id);
              const title = localized(f.title, locale) || f.ruleId;
              return (
                <div key={f.id} className="flex flex-wrap items-start gap-3 px-3 py-3" data-testid={`finding-${f.id}`}>
                  {selectable ? (
                    <input
                      type="checkbox"
                      checked={isSelected}
                      onChange={() => toggleSelect(f.id)}
                      aria-label={`select ${f.ruleId} ${f.url}`}
                      className="mt-1 h-4 w-4 flex-none"
                    />
                  ) : (
                    <span className="mt-1 h-4 w-4 flex-none" />
                  )}
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <StatusBadge
                        label={t(`findingStatus.${f.status}` as "findingStatus.new")}
                        tone={FINDING_STATUS_TONE[f.status] ?? "info"}
                      />
                      <span className="font-sans text-sm font-medium text-ink">{title}</span>
                      <span className="badge-info font-mono text-[0.625rem]">{f.severity}</span>
                      {f.regressionCount > 0 && (
                        <span className="badge-err font-mono text-[0.625rem]">
                          {t("regressionCount", { n: f.regressionCount })}
                        </span>
                      )}
                    </div>
                    <div className="mt-1 break-all font-mono text-xs text-ink-60">
                      {f.ruleId} · {f.url.replace(/^https?:\/\//, "")}
                    </div>
                    <div className="mt-0.5 font-sans text-xs text-ink-60">{localized(f.detail, locale)}</div>
                    <div className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5 font-mono text-xs text-ink-40">
                      <span>
                        {t("firstSeen")}: {fmtTime(f.firstSeenAt, locale)}
                        {f.firstAuditId ? ` (#${f.firstAuditId})` : ""}
                      </span>
                      <span>
                        {t("lastSeen")}: {fmtTime(f.lastSeenAt, locale)}
                        {f.lastAuditId ? ` (#${f.lastAuditId})` : ""}
                      </span>
                      {f.resolvedAt && (
                        <span className="text-pos">
                          {t("resolvedAt")}: {fmtTime(f.resolvedAt, locale)}
                          {f.resolvedAuditId ? ` (#${f.resolvedAuditId})` : ""}
                        </span>
                      )}
                      {f.regressedAt && (
                        <span className="text-neg">
                          {t("regressedAt")}: {fmtTime(f.regressedAt, locale)}
                          {f.regressedAuditId ? ` (#${f.regressedAuditId})` : ""}
                        </span>
                      )}
                    </div>
                    {f.dismissReason && (
                      <div className="mt-0.5 font-sans text-xs text-ink-40">
                        {t("dismissReason")}: {f.dismissReason}
                      </div>
                    )}
                  </div>
                  <div className="flex flex-none items-center gap-2">
                    {selectable ? (
                      <button
                        disabled={busy === `finding:${f.id}`}
                        onClick={() => void submitFindingOp(f.id, "dismiss")}
                        className="btn-secondary px-2 py-1 text-xs disabled:opacity-60"
                      >
                        {t("dismiss")}
                      </button>
                    ) : f.status === "dismissed" ? (
                      <button
                        disabled={busy === `finding:${f.id}`}
                        onClick={() => void submitFindingOp(f.id, "reopen")}
                        className="btn-secondary px-2 py-1 text-xs disabled:opacity-60"
                      >
                        {t("reopen")}
                      </button>
                    ) : null}
                  </div>
                </div>
              );
            })}
            {visibleFindings.length === 0 && (
              <p className="px-3 py-6 text-center font-sans text-xs text-ink-40">{t("noMatch")}</p>
            )}
          </div>
        </SectionCard>
      )}

      {/* ===== 创建行动弹窗 ===== */}
      {createMode && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-ink/40 p-4" role="dialog" aria-modal="true">
          <div className="card-a w-full max-w-lg p-5">
            <div className="font-display text-base font-semibold text-ink">
              {createMode === "findings" ? t("createFromFindings", { n: selectedCount }) : t("createCustom")}
            </div>
            <div className="mt-4 space-y-3">
              <label className="block">
                <span className="font-mono text-xs text-ink-40">{t("actionTitle")}</span>
                <input
                  value={form.title}
                  onChange={(e) => setForm({ ...form, title: e.target.value })}
                  className="mt-1 w-full rounded-md border border-line bg-card px-2 py-1.5 font-sans text-sm text-ink"
                />
              </label>
              <label className="block">
                <span className="font-mono text-xs text-ink-40">{t("description")}</span>
                <textarea
                  value={form.description}
                  onChange={(e) => setForm({ ...form, description: e.target.value })}
                  rows={2}
                  className="mt-1 w-full rounded-md border border-line bg-card px-2 py-1.5 font-sans text-sm text-ink"
                />
              </label>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <label className="block">
                  <span className="font-mono text-xs text-ink-40">{t("priority")}</span>
                  <select
                    value={form.priority}
                    onChange={(e) => setForm({ ...form, priority: e.target.value })}
                    className="mt-1 w-full rounded-md border border-line bg-card px-2 py-1.5 font-sans text-sm text-ink"
                  >
                    <option value="low">{t("priorityLow")}</option>
                    <option value="medium">{t("priorityMedium")}</option>
                    <option value="high">{t("priorityHigh")}</option>
                  </select>
                </label>
                <label className="block">
                  <span className="font-mono text-xs text-ink-40">{t("owner")}</span>
                  <input
                    value={form.owner}
                    onChange={(e) => setForm({ ...form, owner: e.target.value })}
                    className="mt-1 w-full rounded-md border border-line bg-card px-2 py-1.5 font-sans text-sm text-ink"
                  />
                </label>
                <label className="block">
                  <span className="font-mono text-xs text-ink-40">{t("dueDate")}</span>
                  <input
                    type="date"
                    value={form.dueDate}
                    onChange={(e) => setForm({ ...form, dueDate: e.target.value })}
                    className="mt-1 w-full rounded-md border border-line bg-card px-2 py-1.5 font-sans text-sm text-ink"
                  />
                </label>
              </div>
              <label className="block">
                <span className="font-mono text-xs text-ink-40">{t("note")}</span>
                <textarea
                  value={form.note}
                  onChange={(e) => setForm({ ...form, note: e.target.value })}
                  rows={2}
                  className="mt-1 w-full rounded-md border border-line bg-card px-2 py-1.5 font-sans text-sm text-ink"
                />
              </label>
            </div>
            <div className="mt-5 flex justify-end gap-2">
              <button onClick={() => setCreateMode(null)} className="btn-secondary px-3 py-1.5 text-xs">
                {t("cancel")}
              </button>
              <button
                disabled={busy === "create" || (createMode === "custom" && !form.title.trim())}
                onClick={() => void submitCreate()}
                className="btn-primary px-3 py-1.5 text-xs disabled:opacity-60"
                data-testid="submit-create-action"
              >
                {busy === "create" ? t("creating") : t("create")}
              </button>
            </div>
          </div>
        </div>
      )}

      <Toast />
    </div>
  );
}

const KNOWN_EVENTS = new Set([
  "created",
  "in_progress",
  "awaiting_verification",
  "verified",
  "dismissed",
  "open",
  "regressed",
  "verification_failed",
  "verification_inconclusive",
  "note_updated",
  "execution_note_updated",
  "reopened",
]);

function eventLabel(event: string, t: (key: string) => string): string {
  if (KNOWN_EVENTS.has(event)) {
    return t(`events.${event}`);
  }
  return event;
}

/** 备注/执行说明编辑块：保存时才发请求，保存后刷新持久化数据 */
function ActionNotes({
  action,
  disabled,
  onSave,
}: {
  action: ActionItem;
  disabled: boolean;
  onSave: (patch: Record<string, string>) => void | Promise<void>;
}) {
  const t = useTranslations("dashboard.findingActions");
  const [note, setNote] = useState(action.note ?? "");
  const [executionNote, setExecutionNote] = useState(action.executionNote ?? "");
  const dirty = note !== (action.note ?? "") || executionNote !== (action.executionNote ?? "");

  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <label className="block">
        <span className="font-mono text-xs text-ink-40">{t("note")}</span>
        <textarea
          value={note}
          onChange={(e) => setNote(e.target.value)}
          rows={2}
          className="mt-1 w-full rounded-md border border-line bg-card px-2 py-1.5 font-sans text-xs text-ink"
        />
      </label>
      <label className="block">
        <span className="font-mono text-xs text-ink-40">{t("executionNote")}</span>
        <textarea
          value={executionNote}
          onChange={(e) => setExecutionNote(e.target.value)}
          rows={2}
          className="mt-1 w-full rounded-md border border-line bg-card px-2 py-1.5 font-sans text-xs text-ink"
        />
      </label>
      <div className="sm:col-span-2">
        <button
          disabled={disabled || !dirty}
          onClick={() => void onSave({ note, executionNote })}
          className="btn-secondary px-3 py-1.5 text-xs disabled:opacity-60"
        >
          {disabled ? t("saving") : t("saveNote")}
        </button>
      </div>
    </div>
  );
}

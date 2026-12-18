"use client";

import { useEffect, useState, useRef } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useTranslations, useLocale } from "next-intl";
import ScoreRing from "@/components/dashboard/ScoreRing";
import { TableSkeleton } from "@/components/dashboard/Skeleton";
import { formatNumber, intlLocale } from "@/lib/ui-locale";

interface IssueGroup {
  checkId: string;
  checkName: string;
  severity: "error" | "warning" | "notice";
  affectedPages: number;
  sampleUrl: string;
  detail: string;
  suggestion: string | null;
}

interface ComparisonIssue {
  checkId: string;
  checkName: string;
  message: string;
  url: string;
  severity: string;
}

interface ComparisonData {
  current: { score: number; issues: number; checkedAt: string };
  previous: { score: number; issues: number; checkedAt: string } | null;
  scoreChange: number;
  issuesChange: number;
  newIssues: ComparisonIssue[];
  resolvedIssues: ComparisonIssue[];
  unchangedIssues: ComparisonIssue[];
}

interface HistoryItem {
  id: number;
  score: number | null;
  issuesCount: number;
  errors: number;
  warnings: number;
  notices: number;
  checkedAt: string;
  engineVersion: string | null;
  ruleSetVersion: string | null;
  depth?: "quick" | "full" | null;
  pagesCrawled?: number | null;
}

interface AuditData {
  id: number;
  domain: string;
  status: "running" | "completed" | "completed_with_warnings" | "failed";
  pagesCrawled: number;
  healthScore: number | null;
  errors: number;
  warnings: number;
  notices: number;
  startedAt: string;
  finishedAt: string | null;
  issues: IssueGroup[];
  comparison?: ComparisonData | null;
  history?: HistoryItem[];
  pagesOk?: number | null;
  pagesFailed?: number | null;
  scanScope?: string | null;
  dataSource?: string | null;
  error?: string | null;
  errorCode?: string | null;
  dashboard?: { partial?: boolean; depth?: string } | null;
}

interface VerificationResultItem {
  fingerprint: string;
  findingId: number | null;
  ruleId: string;
  url: string;
  title: string;
  severity: string;
  outcome: "resolved" | "still_present" | "regressed" | "new_issue" | "unable_to_verify";
  reason: string | null;
  previousStatus: string | null;
  currentStatus: string;
}

interface VerificationSummary {
  auditId: number;
  previousAuditId: number | null;
  comparedAt: string;
  comparable: boolean;
  incomparableReason: string | null;
  counts: { resolved: number; stillPresent: number; regressed: number; newIssue: number; unableToVerify: number };
  results: VerificationResultItem[];
}

interface LoopAction {
  id: number;
  title: string;
  status: string;
  priority?: string;
  owner?: string | null;
  dueDate?: string | null;
  verifiedAt?: string | null;
  linkedFindings?: Array<{ id: number; title: string; status: string; url: string; ruleId: string }>;
}

interface LoopData {
  counts: { total: number; resolved: number; regressed: number; dismissed: number; new: number; persisting: number; unverified: number };
  verification: VerificationSummary | null;
  actions: LoopAction[];
}

const severityConfig = {
  error: { label: "severityError", badge: "badge-err", dot: "bg-neg", printColor: "#B23B34" },
  warning: { label: "severityWarning", badge: "badge-warn", dot: "bg-warn", printColor: "#8a6a00" },
  notice: { label: "severityNotice", badge: "badge-info", dot: "bg-ink-25", printColor: "#6b7280" },
} as const;

const STORAGE_KEY = "seeo:last-audit-domain";

function formatTime(iso: string | null, locale: "en" | "zh"): string {
  if (!iso) return "—";
  try {
    const d = new Date(iso.endsWith("Z") ? iso : iso + "Z");
    if (Number.isNaN(d.getTime())) return iso;
    return d.toLocaleString(intlLocale(locale), { hour12: false });
  } catch {
    return iso;
  }
}

function localizedTitle(raw: string, locale: "en" | "zh"): string {
  try {
    const parsed = JSON.parse(raw) as { en?: string; zh?: string };
    if (parsed && typeof parsed === "object" && (parsed[locale] || parsed.en)) return parsed[locale] ?? parsed.en ?? raw;
  } catch {
    // plain text title
  }
  return raw;
}

export default function AuditReportPrintPage() {
  const router = useRouter();
  const t = useTranslations("dashboard.printAudit");
  const tf = useTranslations("dashboard.findingActions");
  const locale = useLocale() as "en" | "zh";
  const [audit, setAudit] = useState<AuditData | null>(null);
  const [loop, setLoop] = useState<LoopData | null>(null);
  const [loading, setLoading] = useState(true);
  const [notFound, setNotFound] = useState(false);
  const [domain, setDomain] = useState<string>("");
  const initRef = useRef(false);

  useEffect(() => {
    if (initRef.current) return;
    initRef.current = true;
    // 数据来源优先级：URL ?domain=&audit= > localStorage（旧入口兼容）。
    // URL 参数让「指定某次审计」的打印报告可刷新、可分享，不依赖浏览器状态；
    // 无 URL 参数时回退到审计页写入的最近域名（行为与历史版本一致）。
    const params = new URLSearchParams(window.location.search);
    const urlDomain = (params.get("domain") ?? "").trim();
    const auditParamRaw = (params.get("audit") ?? "").trim();
    const auditId = /^\d+$/.test(auditParamRaw) ? Number(auditParamRaw) : null;
    const saved = (() => {
      try {
        return localStorage.getItem(STORAGE_KEY) ?? "";
      } catch {
        return "";
      }
    })();
    const effectiveDomain = urlDomain || saved;
    // 状态写入放进微任务，而不是 effect 同步路径、也不是 setTimeout + cleanup clearTimeout：
    //   - 同步 setState 命中 react-hooks/set-state-in-effect（级联渲染）；
    //   - 定时器版本会被开发模式 StrictMode 的「挂载→卸载→重挂载」取消，第二次又被上面的
    //     initRef 短路，domain 永不写入：URL 带 domain 也永久停在骨架屏，
    //     空状态还错报「尚未选择审计域名」。微任务不受 cleanup 取消，每次挂载只发起一次取数。
    queueMicrotask(() => {
      if (!effectiveDomain) {
        setNotFound(true);
        setLoading(false);
        return;
      }
      setDomain(effectiveDomain);
      void (async () => {
        try {
          const auditQuery = auditId !== null ? `&audit=${auditId}` : "";
          const res = await fetch(`/api/audit/latest?domain=${encodeURIComponent(effectiveDomain)}${auditQuery}`, { cache: "no-store" });
          const json = await res.json();
          if (res.ok) {
            if (!json.data) {
              setNotFound(true);
            } else if (json.data.status !== "completed" && json.data.status !== "completed_with_warnings") {
              setNotFound(true);
            } else {
              const loaded = json.data as AuditData;
              setAudit(loaded);
              // 闭环数据（行动 / 验证结果）按同一域名 + 当前审计 id 读取；失败不阻断报告主体
              try {
                const loopRes = await fetch(
                  `/api/findings?domain=${encodeURIComponent(effectiveDomain)}&audit=${loaded.id}`,
                  { cache: "no-store" }
                );
                if (loopRes.ok) {
                  const loopJson = await loopRes.json();
                  setLoop((loopJson?.data ?? null) as LoopData | null);
                }
              } catch {
                setLoop(null);
              }
            }
          } else {
            setNotFound(true);
          }
        } catch {
          setNotFound(true);
        } finally {
          setLoading(false);
        }
      })();
    });
  }, []);

  const handlePrint = () => {
    window.print();
  };

  const handleBack = () => {
    router.push("/app/audit");
  };

  if (loading) {
    return (
      <div className="mx-auto max-w-5xl p-6 lg:p-8 print:hidden">
        <TableSkeleton rows={4} />
        <div className="mt-4">
          <TableSkeleton rows={8} />
        </div>
      </div>
    );
  }

  if (notFound || !audit) {
    return (
      <div className="mx-auto max-w-3xl p-6 lg:p-8 print:hidden">
        <div className="card-a border border-dashed border-line p-12 text-center">
          {/* 空状态也要有页面级 <h1>：已加载分支的报告头是 h1，
              否则直接进来看不到报告的读者（含读屏）没有任何标题可定位。 */}
          <h1 className="font-display text-lg font-semibold text-ink">
            {t("emptyTitle")}
          </h1>
          <p className="mt-3 font-sans text-sm text-ink-60">
            {domain
              ? t("emptyWithDomain", { domain })
              : t("emptyNoDomain")}
          </p>
          <p className="mt-1 font-mono text-xs text-ink-40">
            {t("emptyHint")}
          </p>
          <button
            onClick={handleBack}
            className="btn-primary mt-6"
          >
            {t("emptyAction")}
          </button>
          <div className="mt-3">
            <Link href="/app/reports" className="btn-secondary">
              {t("gotoReports")}
            </Link>
          </div>
        </div>
      </div>
    );
  }

  const healthScore = audit.healthScore ?? 0;
  const scoreLevel = healthScore >= 80 ? t("scoreLevelGood") : healthScore >= 60 ? t("scoreLevelPass") : t("scoreLevelPoor");
  const scopeValue = audit.scanScope?.startsWith("full")
    ? t("scopeFull")
    : audit.scanScope?.startsWith("quick")
      ? t("scopeQuick")
      : null;
  const sourceValue = audit.dataSource === "live-crawl" ? t("sourceLive") : audit.dataSource ? audit.dataSource : t("sourceUnknown");
  const pagesFailed = audit.pagesFailed ?? 0;
  const coverageWarning =
    audit.status === "completed_with_warnings" ||
    pagesFailed > 0 ||
    audit.dashboard?.partial === true ||
    audit.errorCode === "PAGES_FAILED" ||
    audit.errorCode === "PARTIAL_CRAWL";
  const verification = loop?.verification ?? null;
  const actions = loop?.actions ?? [];
  const history = audit.history ?? [];
  const comparison = audit.comparison ?? null;
  const unableResults = verification?.results.filter((r) => r.outcome === "unable_to_verify") ?? [];
  const reasonLabel = (reason: string): string => {
    const known = ["page_not_checked", "rule_not_executed", "audit_incomplete", "no_snapshot", "rule_set_changed", "engine_changed"];
    return known.includes(reason) ? t(`unableReason.${reason}` as "unableReason.page_not_checked") : reason;
  };

  return (
    <div className="mx-auto max-w-5xl p-6 lg:p-8 print-area">
      {/* 操作栏（打印时隐藏） */}
      <div className="mb-6 flex flex-wrap items-center justify-between gap-2 print:hidden">
        <button
          onClick={handleBack}
          className="btn-secondary"
        >
          {t("backBtn")}
        </button>
        <div className="flex items-center gap-2">
          <Link href={`/app/audit?domain=${encodeURIComponent(audit.domain)}&audit=${audit.id}`} className="btn-secondary">
            {t("emptyAction")}
          </Link>
          <button
            onClick={handlePrint}
            className="btn-primary"
          >
            <svg viewBox="0 0 24 24" fill="none" className="h-4 w-4">
              <path d="M6 9V2h12v7" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
              <path d="M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
              <rect x="6" y="14" width="12" height="8" rx="1" stroke="currentColor" strokeWidth="1.8" />
            </svg>
            {t("printBtn")}
          </button>
        </div>
      </div>

      {/* 报告头 */}
      <div className="card-a p-6 print-header">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <div className="font-mono text-xs text-ink-40 print-mono">{t("reportLabel")}</div>
            <h1 className="mt-2 font-display text-2xl font-semibold tracking-tight text-ink print-title sm:text-3xl">
              {audit.domain}
            </h1>
            <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 font-mono text-xs text-ink-60 print-mono">
              <span>{t("metaTime", { value: formatTime(audit.finishedAt ?? audit.startedAt, locale) })}</span>
              <span>·</span>
              <span>{t("metaPages", { value: formatNumber(audit.pagesCrawled, locale) })}</span>
              {typeof audit.pagesOk === "number" ? (
                <>
                  <span>·</span>
                  <span>{t("metaPagesOk", { value: formatNumber(audit.pagesOk, locale) })}</span>
                </>
              ) : null}
              {pagesFailed > 0 ? (
                <>
                  <span>·</span>
                  <span className="text-warn">{t("metaPagesFailed", { value: formatNumber(pagesFailed, locale) })}</span>
                </>
              ) : null}
              {scopeValue ? (
                <>
                  <span>·</span>
                  <span>{t("metaScope", { value: scopeValue })}</span>
                </>
              ) : null}
              <span>·</span>
              <span>{t("metaDataSource", { value: sourceValue })}</span>
              <span>·</span>
              <span>{t("metaReportId", { value: `#${audit.id}` })}</span>
              {audit.status === "completed_with_warnings" ? (
                <>
                  <span>·</span>
                  <span className="badge-warn print-mono">{t("statusWarnings")}</span>
                </>
              ) : null}
            </div>
          </div>
          <div className="flex items-center gap-3 print-score-block">
            <ScoreRing score={healthScore} size={88} thickness={8} />
            <div>
              <div className="font-display text-base font-semibold text-ink print-title">{t("healthLabel")}</div>
              <div className="font-mono text-xs text-ink-40 print-mono">{scoreLevel}</div>
            </div>
          </div>
        </div>
      </div>

      {/* 覆盖范围警告：未完成部分保留说明，不把未检查当作已解决 */}
      {coverageWarning ? (
        <div className="mt-4 rounded-lg border border-warn/30 bg-warn/5 p-4 print-card">
          <div className="font-display text-sm font-semibold text-ink print-title">{t("warningTitle")}</div>
          {audit.error ? <p className="mt-1 break-all font-sans text-sm text-ink-60 print-cell">{audit.error}</p> : null}
          <p className="mt-1 font-sans text-xs text-ink-60 print-mono">{t("warningBody")}</p>
        </div>
      ) : null}

      {/* 三级计数 */}
      <div className="mt-4 grid grid-cols-3 gap-4">
        <div className="card-a p-5 print-card">
          <div className="flex items-center gap-2">
            <span className="h-2 w-2 rounded-full bg-neg print-dot-error" />
            <span className="font-mono text-xs text-ink-40 print-mono">{t("severityError")}</span>
          </div>
          <div className="mt-2 font-mono text-3xl font-semibold text-neg print-num-error">
            {formatNumber(audit.errors, locale)}
          </div>
          <div className="mt-1 font-mono text-xs text-ink-40 print-mono">{t("errorHint")}</div>
        </div>
        <div className="card-a p-5 print-card">
          <div className="flex items-center gap-2">
            <span className="h-2 w-2 rounded-full bg-warn print-dot-warning" />
            <span className="font-mono text-xs text-ink-40 print-mono">{t("severityWarning")}</span>
          </div>
          <div className="mt-2 font-mono text-3xl font-semibold text-warn print-num-warning">
            {formatNumber(audit.warnings, locale)}
          </div>
          <div className="mt-1 font-mono text-xs text-ink-40 print-mono">{t("warningHint")}</div>
        </div>
        <div className="card-a p-5 print-card">
          <div className="flex items-center gap-2">
            <span className="h-2 w-2 rounded-full bg-ink-25 print-dot-notice" />
            <span className="font-mono text-xs text-ink-40 print-mono">{t("severityNotice")}</span>
          </div>
          <div className="mt-2 font-mono text-3xl font-semibold text-ink print-num-notice">
            {formatNumber(audit.notices, locale)}
          </div>
          <div className="mt-1 font-mono text-xs text-ink-40 print-mono">{t("noticeHint")}</div>
        </div>
      </div>

      {/* 问题清单 */}
      <div className="mt-6">
        <div className="flex items-center justify-between">
          <h2 className="font-display text-lg font-semibold text-ink print-title">
            {t("issuesTitle")}
          </h2>
          <span className="font-mono text-xs text-ink-40 print-mono">
            {t("issuesCount", { n: audit.issues.length })}
          </span>
        </div>

        {audit.issues.length === 0 ? (
          <div className="card-a mt-4 border border-dashed border-line p-10 text-center">
            <div className="font-display text-base font-semibold text-ink-40">{t("noIssuesTitle")}</div>
            <p className="mt-2 font-sans text-sm text-ink-40">{t("noIssuesHint")}</p>
          </div>
        ) : (
          <div className="card-a mt-4 overflow-hidden print-table">
            <div className="overflow-x-auto">
              <table className="w-full">
                <thead>
                  <tr className="border-b border-line-soft bg-line-soft/40 print-thead">
                    <th className="px-4 py-3 text-left font-mono text-xs font-semibold text-ink-40 print-mono">{t("thAction")}</th>
                    <th className="px-4 py-3 text-left font-mono text-xs font-semibold text-ink-40 print-mono">{t("thSeverity")}</th>
                    <th className="px-4 py-3 text-left font-mono text-xs font-semibold text-ink-40 print-mono">{t("thAffected")}</th>
                    <th className="px-4 py-3 text-left font-mono text-xs font-semibold text-ink-40 print-mono">{t("thDetail")}</th>
                    <th className="px-4 py-3 text-left font-mono text-xs font-semibold text-ink-40 print-mono">{t("thSampleUrl")}</th>
                    <th className="px-4 py-3 text-left font-mono text-xs font-semibold text-ink-40 print-mono">{t("thSuggestion")}</th>
                  </tr>
                </thead>
                <tbody>
                  {audit.issues.map((issue, idx) => {
                    const cfg = severityConfig[issue.severity];
                    return (
                      <tr
                        key={`${issue.checkId}-${idx}`}
                        className="border-b border-line-soft print-row"
                      >
                        <td className="px-4 py-3 font-sans text-sm font-medium text-ink print-cell-title">
                          {issue.checkName}
                        </td>
                        <td className="px-4 py-3">
                          <span
                            className={`${cfg.badge} print-badge`}
                            data-severity={issue.severity}
                          >
                            <span className={`h-1.5 w-1.5 rounded-full ${cfg.dot} print-dot`} />
                            {t(cfg.label)}
                          </span>
                        </td>
                        <td className="px-4 py-3 font-mono text-sm text-ink print-cell">
                          {formatNumber(issue.affectedPages, locale)}
                        </td>
                        <td className="px-4 py-3 font-sans text-sm text-ink-60 print-cell">
                          {issue.detail}
                        </td>
                        <td className="px-4 py-3 font-mono text-sm text-ink-60 print-cell">
                          <span className="block max-w-[200px] truncate" title={issue.sampleUrl}>
                            {issue.sampleUrl.replace(/^https?:\/\//, "")}
                          </span>
                        </td>
                        <td className="px-4 py-3 font-sans text-sm text-ink-60 print-cell">
                          {issue.suggestion ?? "—"}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>

      {/* 优化行动 */}
      <div className="mt-6">
        <div className="flex items-center justify-between">
          <h2 className="font-display text-lg font-semibold text-ink print-title">{t("actionsTitle")}</h2>
          <span className="font-mono text-xs text-ink-40 print-mono">
            {actions.length > 0 ? actions.length : ""}
          </span>
        </div>
        {!loop ? (
          <div className="card-a mt-4 border border-dashed border-line p-6 text-center font-sans text-sm text-ink-40">
            {t("dataInsufficient")}
          </div>
        ) : actions.length === 0 ? (
          <div className="card-a mt-4 border border-dashed border-line p-6 text-center font-sans text-sm text-ink-40">
            {t("actionsEmpty")}
          </div>
        ) : (
          <div className="card-a mt-4 overflow-hidden print-table">
            <div className="overflow-x-auto">
              <table className="w-full">
                <thead>
                  <tr className="border-b border-line-soft bg-line-soft/40 print-thead">
                    <th className="px-4 py-3 text-left font-mono text-xs font-semibold text-ink-40 print-mono">#</th>
                    <th className="px-4 py-3 text-left font-mono text-xs font-semibold text-ink-40 print-mono">{t("thType")}</th>
                    <th className="px-4 py-3 text-left font-mono text-xs font-semibold text-ink-40 print-mono">{t("thSeverity")}</th>
                    <th className="px-4 py-3 text-left font-mono text-xs font-semibold text-ink-40 print-mono">{t("thTime")}</th>
                  </tr>
                </thead>
                <tbody>
                  {actions.map((a) => (
                    <tr key={a.id} className="border-b border-line-soft print-row">
                      <td className="px-4 py-3 font-mono text-sm text-ink-60 print-cell">#{a.id}</td>
                      <td className="px-4 py-3 font-sans text-sm text-ink print-cell-title">
                        {a.title}
                        {a.linkedFindings && a.linkedFindings.length > 0 ? (
                          <div className="mt-1 font-mono text-xs text-ink-40 print-mono">
                            {a.linkedFindings.map((f) => `${f.ruleId} · ${localizedTitle(f.title, locale)} · ${tf(`findingStatus.${f.status}`)}`).join(" | ")}
                          </div>
                        ) : null}
                      </td>
                      <td className="px-4 py-3 print-cell">
                        <span className="badge-info print-badge">{tf(`actionStatus.${a.status}`)}</span>
                      </td>
                      <td className="px-4 py-3 font-mono text-sm text-ink-60 print-cell">
                        {a.verifiedAt ? formatTime(a.verifiedAt, locale) : "—"}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>

      {/* 重新审计验证 */}
      <div className="mt-6">
        <h2 className="font-display text-lg font-semibold text-ink print-title">{t("verificationTitle")}</h2>
        {!loop ? (
          <div className="card-a mt-4 border border-dashed border-line p-6 text-center font-sans text-sm text-ink-40">
            {t("dataInsufficient")}
          </div>
        ) : !verification ? (
          <div className="card-a mt-4 border border-dashed border-line p-6 text-center font-sans text-sm text-ink-40">
            {t("verificationEmpty")}
          </div>
        ) : (
          <div className="card-a mt-4 p-5 print-card">
            <div className="flex flex-wrap items-center gap-2 font-mono text-xs text-ink-60 print-mono">
              <span>
                {verification.previousAuditId !== null
                  ? t("verificationMeta", { audit: verification.auditId, prev: verification.previousAuditId })
                  : `#${verification.auditId}`}
              </span>
              {!verification.comparable ? <span className="badge-warn print-badge">{t("verificationIncomparable")}</span> : null}
            </div>
            <div className="mt-2 flex flex-wrap gap-2">
              <span className="badge-pos print-badge">{t("resolved")} {verification.counts.resolved}</span>
              <span className="badge-err print-badge">{t("stillPresent")} {verification.counts.stillPresent}</span>
              <span className="badge-warn print-badge">{t("regressed")} {verification.counts.regressed}</span>
              <span className="badge-info print-badge">{t("newIssue")} {verification.counts.newIssue}</span>
              <span className="badge-info print-badge">{t("unableToVerify")} {verification.counts.unableToVerify}</span>
            </div>
            {verification.results.length > 0 ? (
              <div className="mt-4 overflow-x-auto">
                <table className="w-full">
                  <thead>
                    <tr className="border-b border-line-soft bg-line-soft/40 print-thead">
                      <th className="px-3 py-2 text-left font-mono text-xs font-semibold text-ink-40 print-mono">{t("thType")}</th>
                      <th className="px-3 py-2 text-left font-mono text-xs font-semibold text-ink-40 print-mono">{t("thSampleUrl")}</th>
                      <th className="px-3 py-2 text-left font-mono text-xs font-semibold text-ink-40 print-mono">{t("thSeverity")}</th>
                      <th className="px-3 py-2 text-left font-mono text-xs font-semibold text-ink-40 print-mono">{t("thDetail")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {verification.results.map((r, idx) => (
                      <tr key={`${r.fingerprint}-${idx}`} className="border-b border-line-soft print-row">
                        <td className="px-3 py-2 font-sans text-sm text-ink print-cell">{localizedTitle(r.title, locale)}</td>
                        <td className="px-3 py-2 font-mono text-sm text-ink-60 print-cell">
                          <span className="block max-w-[220px] truncate" title={r.url}>{r.url.replace(/^https?:\/\//, "")}</span>
                        </td>
                        <td className="px-3 py-2 font-mono text-sm text-ink-60 print-cell">{t(cfgLabel(r.severity))}</td>
                        <td className="px-3 py-2 print-cell">
                          <span className={`${outcomeBadge(r.outcome)} print-badge`}>{tf(`verificationOutcome.${r.outcome}`)}</span>
                          {r.reason ? <span className="ml-2 font-mono text-xs text-ink-40 print-mono">{reasonLabel(r.reason)}</span> : null}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : null}
          </div>
        )}

        {/* 无法验证内容单独列示 */}
        {verification ? (
          <div className="mt-4">
            <div className="font-mono text-xs text-ink-40 print-mono">{t("unableTitle")}</div>
            {unableResults.length === 0 ? (
              <p className="mt-1 font-sans text-xs text-ink-40 print-mono">{t("unableEmpty")}</p>
            ) : (
              <ul className="mt-1 space-y-1">
                {unableResults.map((r, idx) => (
                  <li key={`${r.fingerprint}-unable-${idx}`} className="font-sans text-xs text-ink-60 print-cell">
                    {localizedTitle(r.title, locale)} · {r.url.replace(/^https?:\/\//, "")}
                    {r.reason ? ` · ${reasonLabel(r.reason)}` : ""}
                  </li>
                ))}
              </ul>
            )}
          </div>
        ) : null}
      </div>

      {/* 历史审计比较 */}
      <div className="mt-6">
        <h2 className="font-display text-lg font-semibold text-ink print-title">{t("historyTitle")}</h2>
        {history.length <= 1 && !comparison?.previous ? (
          <div className="card-a mt-4 border border-dashed border-line p-6 text-center font-sans text-sm text-ink-40">
            {t("historyEmpty")}
          </div>
        ) : (
          <div className="card-a mt-4 p-5 print-card">
            {comparison?.previous ? (
              <div className="font-mono text-xs text-ink-60 print-mono">
                {t("prevComparable", { id: history[1]?.id ?? 0 })} · {t("historyScore", { score: comparison.previous.score })} → {t("historyScore", { score: comparison.current.score })}
              </div>
            ) : null}
            {comparison && (comparison.newIssues.length > 0 || comparison.resolvedIssues.length > 0) ? (
              <div className="mt-2 flex flex-wrap gap-2">
                <span className="badge-pos print-badge">{t("resolved")} {comparison.resolvedIssues.length}</span>
                <span className="badge-warn print-badge">{t("newIssue")} {comparison.newIssues.length}</span>
              </div>
            ) : null}
            {history.length > 1 ? (
              <div className="mt-3 overflow-x-auto">
                <table className="w-full">
                  <thead>
                    <tr className="border-b border-line-soft bg-line-soft/40 print-thead">
                      <th className="px-3 py-2 text-left font-mono text-xs font-semibold text-ink-40 print-mono">{t("thTime")}</th>
                      <th className="px-3 py-2 text-left font-mono text-xs font-semibold text-ink-40 print-mono">{t("healthLabel")}</th>
                      <th className="px-3 py-2 text-left font-mono text-xs font-semibold text-ink-40 print-mono">{t("issuesTitle")}</th>
                      <th className="px-3 py-2 text-left font-mono text-xs font-semibold text-ink-40 print-mono">{t("thScope")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {history.slice(0, 8).map((h) => (
                      <tr key={h.id} className={`border-b border-line-soft print-row ${h.id === audit.id ? "bg-line-soft/30" : ""}`}>
                        <td className="px-3 py-2 font-mono text-sm text-ink-60 print-cell">
                          #{h.id} · {formatTime(h.checkedAt, locale)}
                        </td>
                        <td className="px-3 py-2 font-mono text-sm text-ink print-cell">
                          {h.score !== null ? t("historyScore", { score: h.score }) : "—"}
                        </td>
                        <td className="px-3 py-2 font-mono text-sm text-ink-60 print-cell">{t("historyIssues", { n: h.issuesCount })}</td>
                        <td className="px-3 py-2 font-mono text-sm text-ink-60 print-cell">
                          {h.depth === "full" ? t("scopeFull") : h.depth === "quick" ? t("scopeQuick") : "—"}
                          {typeof h.pagesCrawled === "number" ? ` · ${h.pagesCrawled}` : ""}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : null}
          </div>
        )}
      </div>

      {/* 页脚（打印时显示） */}
      <div className="mt-8 hidden border-t border-line-soft pt-4 font-mono text-xs text-ink-40 print-footer">
        {t("footer", { time: formatTime(audit.finishedAt ?? audit.startedAt, locale), domain: audit.domain })}
      </div>
    </div>
  );
}

function cfgLabel(severity: string): "severityError" | "severityWarning" | "severityNotice" {
  return severity === "error" ? "severityError" : severity === "warning" ? "severityWarning" : "severityNotice";
}

function outcomeBadge(outcome: VerificationResultItem["outcome"]): string {
  if (outcome === "resolved") return "badge-pos";
  if (outcome === "still_present") return "badge-err";
  if (outcome === "regressed") return "badge-warn";
  return "badge-info";
}

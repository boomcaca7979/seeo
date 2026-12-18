"use client";

// ===== Audit 页 / 历史视图：问题与行动闭环摘要（真实持久化数据） =====
// 数据：/api/findings?domain=&audit= —— 当前审计对应的验证结果、验证历史、行动状态计数、问题计数。
// 诚实边界：无验证结果时只显示空状态；不可比审计明确标注；数字全部来自服务端持久化记录。

import { useEffect, useState } from "react";
import Link from "next/link";
import { useTranslations } from "next-intl";

interface VerificationSummary {
  auditId: number;
  previousAuditId: number | null;
  comparedAt: string;
  comparable: boolean;
  incomparableReason: string | null;
  counts: { resolved: number; stillPresent: number; regressed: number; newIssue: number; unableToVerify: number };
}

interface FindingsLoopData {
  counts: { total: number; new: number; persisting: number; resolved: number; regressed: number; dismissed: number; unverified: number };
  verification: VerificationSummary | null;
  verificationHistory: VerificationSummary[];
  actions: Array<{ status: string }>;
}

export default function FindingsLoopSummary({ domain, auditId }: { domain: string; auditId: number | null }) {
  const t = useTranslations("dashboard.audit");
  const tf = useTranslations("dashboard.findingActions");
  const [data, setData] = useState<FindingsLoopData | null>(null);
  const [hidden, setHidden] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!domain) return;
    let cancelled = false;
    const auditQuery = auditId !== null ? `&audit=${auditId}` : "";
    void (async () => {
      try {
        setFailed(false);
        const res = await fetch(`/api/findings?domain=${encodeURIComponent(domain)}${auditQuery}`, { cache: "no-store" });
        if (cancelled) return;
        if (res.status === 401 || res.status === 403) {
          // 访客 / 无权访问：不显示该面板（不泄露不存在的数据）
          setHidden(true);
          return;
        }
        if (!res.ok) {
          setFailed(true);
          return;
        }
        const json = await res.json().catch(() => null);
        if (!cancelled) setData((json?.data ?? null) as FindingsLoopData | null);
      } catch {
        if (!cancelled) setFailed(true);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [domain, auditId]);

  if (hidden) return null;
  if (failed) {
    return <div className="mt-4 font-sans text-xs text-ink-40">{tf("loadFailed")}</div>;
  }
  if (!data) return null;

  const actionCounts = { open: 0, awaiting: 0, verified: 0, other: 0 };
  for (const a of data.actions) {
    if (a.status === "open" || a.status === "in_progress") actionCounts.open++;
    else if (a.status === "awaiting_verification" || a.status === "regressed") actionCounts.awaiting++;
    else if (a.status === "verified") actionCounts.verified++;
    else actionCounts.other++;
  }

  const v = data.verification;

  return (
    <section className="card-a mt-4 p-5 print:hidden">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="font-display text-base font-semibold text-ink">{t("loopTitle")}</h2>
          <span className="font-mono text-xs text-ink-40">{t("loopFindingsTotal", { total: data.counts.total })}</span>
        </div>
        <Link href={`/app/actions?domain=${encodeURIComponent(domain)}`} className="font-mono text-xs text-brand hover:underline">
          {tf("verification.viewActions")} →
        </Link>
      </div>
      <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-xs text-ink-40">
        <span>
          {t("loopActionCounts", {
            open: actionCounts.open,
            awaiting: actionCounts.awaiting,
            verified: actionCounts.verified,
          })}
        </span>
      </div>

      {v ? (
        <div className="mt-3">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-mono text-xs text-ink-60">
              {v.previousAuditId !== null
                ? t("loopAuditLabel", { id: v.auditId }) + " ↔ " + t("loopAuditLabel", { id: v.previousAuditId })
                : t("loopAuditLabel", { id: v.auditId })}
            </span>
            {!v.comparable ? <span className="badge-warn">{tf("verification.incomparable")}</span> : null}
          </div>
          <div className="mt-2 flex flex-wrap gap-2">
            <span className="badge-pos">{tf("verification.resolved")} {v.counts.resolved}</span>
            <span className="badge-err">{tf("verification.stillPresent")} {v.counts.stillPresent}</span>
            <span className="badge-warn">{tf("verification.regressed")} {v.counts.regressed}</span>
            <span className="badge-info">{tf("verification.newIssue")} {v.counts.newIssue}</span>
            <span className="badge-info">{tf("verification.unable")} {v.counts.unableToVerify}</span>
          </div>
        </div>
      ) : (
        <p className="mt-2 font-sans text-xs text-ink-40">{t("loopVerificationEmpty")}</p>
      )}

      {data.verificationHistory.length > 1 ? (
        <div className="mt-3 border-t border-line-soft pt-2">
          <div className="font-mono text-xs text-ink-40">{tf("verification.title")}</div>
          <ul className="mt-1 space-y-1">
            {data.verificationHistory.slice(1, 6).map((h) => (
              <li key={h.auditId} className="flex flex-wrap items-center gap-x-2 font-mono text-xs text-ink-60">
                <span>{t("loopAuditLabel", { id: h.auditId })}</span>
                <span className="text-pos">{tf("verification.resolved")} {h.counts.resolved}</span>
                <span className="text-neg">{tf("verification.stillPresent")} {h.counts.stillPresent}</span>
                <span className="text-warn">{tf("verification.regressed")} {h.counts.regressed}</span>
                <span className="text-ink-40">{tf("verification.newIssue")} {h.counts.newIssue}</span>
                <span className="text-ink-40">{tf("verification.unable")} {h.counts.unableToVerify}</span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </section>
  );
}

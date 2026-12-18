"use client";

// ===== Owner 历史身份审核面板（/admin/recovery）=====
// 沿用 Owner Console 现有交互模式（服务端 checkAdmin + admin API）：
//   - 待处理申请列表（申请人邮箱/验证状态/申请内容）；
//   - 批准（需关联 Owner 核验过的旧 UUID + confidence A/B + 审查理由）；
//   - 拒绝（必须给理由）；撤销已生效映射（保留审计）；
//   - 活动映射历史。

import { useCallback, useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import PageHeader from "@/components/viz/PageHeader";
import { useToast } from "@/components/dashboard/Toast";

interface ClaimRow {
  id: string;
  authUserId: string;
  status: "pending" | "approved" | "rejected" | "cancelled";
  claimReference: string;
  evidenceSummary: string;
  submittedAt: string;
  resolutionNote: string | null;
  applicantEmail: string | null;
  emailConfirmed: boolean;
}

interface MappingRow {
  oldUserId: string;
  newAuthUserId: string;
  confidence: string;
  reviewedAt: string;
  reviewedBy: string;
}

const STATUS_STYLE: Record<ClaimRow["status"], string> = {
  pending: "bg-warn/15 text-warn",
  approved: "bg-positive/15 text-positive",
  rejected: "bg-danger/15 text-danger",
  cancelled: "bg-ink-25/20 text-ink-60",
};

export default function AdminRecoveryPage() {
  const t = useTranslations("dashboard.recoveryAdmin");
  const tCommon = useTranslations("dashboard.common");
  const { show: toast } = useToast();

  const [claims, setClaims] = useState<ClaimRow[] | null>(null);
  const [mappings, setMappings] = useState<MappingRow[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [actionBusy, setActionBusy] = useState<string | null>(null);
  // 每条 pending 申请的审批表单状态
  const [oldUserId, setOldUserId] = useState<Record<string, string>>({});
  const [confidence, setConfidence] = useState<Record<string, "A" | "B">>({});
  const [reviewNote, setReviewNote] = useState<Record<string, string>>({});
  const [revokeReason, setRevokeReason] = useState<Record<string, string>>({});

  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/admin/identity-claims", { cache: "no-store" });
      if (!res.ok) {
        const json = (await res.json().catch(() => ({}))) as { code?: string; error?: string };
        setClaims(null);
        setMappings(null);
        setLoadError(json.error ?? `${res.status}`);
        return;
      }
      const json = (await res.json()) as { data: { claims: ClaimRow[]; mappings: MappingRow[] } };
      setClaims(json.data.claims);
      setMappings(json.data.mappings);
      setLoadError(null);
    } catch {
      setLoadError("network");
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const res = await fetch("/api/admin/identity-claims", { cache: "no-store" });
        if (cancelled) return;
        if (!res.ok) {
          const json = (await res.json().catch(() => ({}))) as { error?: string };
          setClaims(null);
          setMappings(null);
          setLoadError(json.error ?? String(res.status));
          return;
        }
        const json = (await res.json()) as { data: { claims: ClaimRow[]; mappings: MappingRow[] } };
        if (cancelled) return;
        setClaims(json.data.claims);
        setMappings(json.data.mappings);
        setLoadError(null);
      } catch {
        if (cancelled) return;
        setLoadError("network");
      }
    })();
    return () => { cancelled = true; };
  }, []);

  async function post(body: Record<string, unknown>, successMsg: string, busyKey: string) {
    if (actionBusy) return;
    setActionBusy(busyKey);
    try {
      const res = await fetch("/api/admin/identity-claims", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (res.ok) {
        toast(successMsg, "success");
        await load();
      } else {
        const json = (await res.json().catch(() => ({}))) as { error?: string };
        toast(json.error ?? tCommon("error"), "error");
      }
    } catch {
      toast(tCommon("error"), "error");
    } finally {
      setActionBusy(null);
    }
  }

  function handleApprove(c: ClaimRow) {
    const oid = (oldUserId[c.id] ?? "").trim();
    const conf = confidence[c.id] ?? "A";
    const note = (reviewNote[c.id] ?? "").trim();
    if (!oid) {
      toast(t("errorOldIdRequired"), "error");
      return;
    }
    if (!note) {
      toast(t("errorNoteRequired"), "error");
      return;
    }
    void post(
      { action: "approve", requestId: c.id, oldUserId: oid, confidence: conf, reviewNote: note },
      t("successApproved"),
      `approve-${c.id}`
    );
  }

  return (
    <div className="dash-container p-4 lg:p-8">
      <PageHeader title={t("title")} />

      {loadError ? (
        <div className="card-a mt-6 p-6 text-sm text-danger">
          {t("errorLoad")}
          <button onClick={() => void load()} className="ml-2 underline">
            {tCommon("retry")}
          </button>
        </div>
      ) : claims === null ? (
        <p className="mt-6 text-sm text-ink-60">{tCommon("loading")}</p>
      ) : (
        <div className="mt-6 space-y-6">
          {/* 待处理 / 全部申请 */}
          <section>
            <h2 className="font-display text-lg font-semibold text-ink">{t("claimsTitle")}</h2>
            {claims.length === 0 ? (
              <p className="mt-3 text-sm text-ink-60">{t("emptyClaims")}</p>
            ) : (
              <ul className="mt-3 space-y-4">
                {claims.map((c) => (
                  <li key={c.id} className="card-a p-6">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${STATUS_STYLE[c.status]}`}>
                        {t(`status_${c.status}`)}
                      </span>
                      <span className="text-xs text-ink-60">
                        {new Date(c.submittedAt).toLocaleString()}
                      </span>
                      {c.applicantEmail && (
                        <span className="text-xs text-ink-60">
                          {c.applicantEmail}
                          {c.emailConfirmed ? "" : ` · ${t("emailUnverified")}`}
                        </span>
                      )}
                    </div>
                    <p className="mt-2 text-sm font-medium text-ink">{c.claimReference}</p>
                    <p className="mt-1 whitespace-pre-wrap text-sm leading-relaxed text-ink-60">
                      {c.evidenceSummary}
                    </p>
                    {c.resolutionNote && (
                      <p className="mt-1 text-xs text-ink-60">{c.resolutionNote}</p>
                    )}

                    {c.status === "pending" && (
                      <div className="mt-4 space-y-3 rounded-md border border-line bg-line-soft/40 p-4">
                        <div className="grid gap-3 sm:grid-cols-2">
                          <div>
                            <label className="font-mono text-xs uppercase tracking-wide text-ink-60" htmlFor={`oid-${c.id}`}>
                              {t("fieldOldUserId")}
                            </label>
                            <input
                              id={`oid-${c.id}`}
                              value={oldUserId[c.id] ?? ""}
                              onChange={(e) => setOldUserId((m) => ({ ...m, [c.id]: e.target.value }))}
                              placeholder="00000000-0000-0000-0000-000000000000"
                              className="mt-1 w-full rounded-md border border-line bg-card px-3 py-2 font-mono text-xs text-ink focus:border-accent focus:outline-none"
                            />
                          </div>
                          <div>
                            <label className="font-mono text-xs uppercase tracking-wide text-ink-60" htmlFor={`conf-${c.id}`}>
                              {t("fieldConfidence")}
                            </label>
                            <select
                              id={`conf-${c.id}`}
                              value={confidence[c.id] ?? "A"}
                              onChange={(e) => setConfidence((m) => ({ ...m, [c.id]: e.target.value as "A" | "B" }))}
                              className="mt-1 w-full rounded-md border border-line bg-card px-3 py-2 text-sm text-ink focus:border-accent focus:outline-none"
                            >
                              <option value="A">A</option>
                              <option value="B">B</option>
                            </select>
                          </div>
                        </div>
                        <div>
                          <label className="font-mono text-xs uppercase tracking-wide text-ink-60" htmlFor={`note-${c.id}`}>
                            {t("fieldReviewNote")}
                          </label>
                          <textarea
                            id={`note-${c.id}`}
                            value={reviewNote[c.id] ?? ""}
                            onChange={(e) => setReviewNote((m) => ({ ...m, [c.id]: e.target.value }))}
                            rows={2}
                            maxLength={1000}
                            className="mt-1 w-full rounded-md border border-line bg-card px-3 py-2 text-sm text-ink focus:border-accent focus:outline-none"
                          />
                        </div>
                        <div className="flex flex-wrap gap-2">
                          <button
                            onClick={() => handleApprove(c)}
                            disabled={actionBusy === `approve-${c.id}`}
                            className="btn-primary disabled:opacity-50"
                          >
                            {actionBusy === `approve-${c.id}` ? tCommon("loading") : t("approve")}
                          </button>
                          <button
                            onClick={() => {
                              const note = (reviewNote[c.id] ?? "").trim();
                              if (!note) {
                                toast(t("errorNoteRequired"), "error");
                                return;
                              }
                              void post(
                                { action: "reject", requestId: c.id, reviewNote: note },
                                t("successRejected"),
                                `reject-${c.id}`
                              );
                            }}
                            disabled={actionBusy === `reject-${c.id}`}
                            className="btn-secondary disabled:opacity-50"
                          >
                            {t("reject")}
                          </button>
                        </div>
                      </div>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </section>

          {/* 活动映射与撤销 */}
          <section>
            <h2 className="font-display text-lg font-semibold text-ink">{t("mappingsTitle")}</h2>
            {mappings !== null && mappings.length === 0 ? (
              <p className="mt-3 text-sm text-ink-60">{t("emptyMappings")}</p>
            ) : (
              <ul className="mt-3 space-y-3">
                {(mappings ?? []).map((m) => (
                  <li key={m.oldUserId} className="card-a p-4">
                    <div className="flex flex-wrap items-center gap-2 text-xs text-ink-60">
                      <span className="rounded-full bg-positive/15 px-2 py-0.5 text-xs font-medium text-positive">
                        {t("statusMappingActive")}
                      </span>
                      <span className="font-mono">{m.confidence}</span>
                      <span>{new Date(m.reviewedAt).toLocaleString()}</span>
                      <span>· {m.reviewedBy}</span>
                    </div>
                    <p className="mt-2 break-all font-mono text-xs text-ink-60">
                      {m.oldUserId.slice(0, 8)}… → {m.newAuthUserId.slice(0, 8)}…
                    </p>
                    <div className="mt-3 flex flex-wrap items-center gap-2">
                      <input
                        value={revokeReason[m.oldUserId] ?? ""}
                        onChange={(e) => setRevokeReason((s) => ({ ...s, [m.oldUserId]: e.target.value }))}
                        placeholder={t("placeholderRevokeReason")}
                        maxLength={500}
                        className="min-w-0 flex-1 rounded-md border border-line bg-card px-3 py-1.5 text-xs text-ink focus:border-accent focus:outline-none"
                      />
                      <button
                        onClick={() => {
                          const reason = (revokeReason[m.oldUserId] ?? "").trim();
                          if (!reason) {
                            toast(t("errorNoteRequired"), "error");
                            return;
                          }
                          void post(
                            { action: "revoke", oldUserId: m.oldUserId, reason },
                            t("successRevoked"),
                            `revoke-${m.oldUserId}`
                          );
                        }}
                        disabled={actionBusy === `revoke-${m.oldUserId}`}
                        className="btn-secondary text-xs disabled:opacity-50"
                      >
                        {t("revoke")}
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      )}
    </div>
  );
}

"use client";

// ===== 历史数据恢复面板（Settings → 数据恢复 tab）=====
// 用户端策略 B 申请入口：
//   - 提交申请（旧账户凭据/订单参考 + 说明）→ 进入 Owner 人工审核；
//   - 查看自己的申请状态；取消未处理的申请；
//   - 不展示任何旧 UUID / 他人申请；邮箱相同不构成自动认领。

import { useCallback, useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { useToast } from "@/components/dashboard/Toast";
import { isAuthEnabled } from "@/lib/auth-config";

interface ClaimRow {
  id: string;
  status: "pending" | "approved" | "rejected" | "cancelled";
  claimReference: string;
  submittedAt: string;
  reviewedAt: string | null;
  resolutionNote: string | null;
}

const STATUS_STYLE: Record<ClaimRow["status"], string> = {
  pending: "bg-warn/15 text-warn",
  approved: "bg-positive/15 text-positive",
  rejected: "bg-danger/15 text-danger",
  cancelled: "bg-ink-25/20 text-ink-60",
};

export default function IdentityRecoveryPanel() {
  const t = useTranslations("dashboard.recovery");
  const tCommon = useTranslations("dashboard.common");
  const { show: toast } = useToast();

  const [claims, setClaims] = useState<ClaimRow[] | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [claimReference, setClaimReference] = useState("");
  const [evidenceSummary, setEvidenceSummary] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [cancellingId, setCancellingId] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/account/identity-claim", { cache: "no-store" });
      if (!res.ok) {
        setClaims(null);
        setLoadError(true);
        return;
      }
      const json = (await res.json()) as { data: ClaimRow[] };
      setClaims(json.data);
      setLoadError(false);
    } catch {
      setClaims(null);
      setLoadError(true);
    }
  }, []);

  useEffect(() => {
    if (!isAuthEnabled) return;
    let cancelled = false;
    void (async () => {
      try {
        const res = await fetch("/api/account/identity-claim", { cache: "no-store" });
        if (cancelled) return;
        if (!res.ok) {
          setClaims(null);
          setLoadError(true);
          return;
        }
        const json = (await res.json()) as { data: ClaimRow[] };
        if (cancelled) return;
        setClaims(json.data);
        setLoadError(false);
      } catch {
        if (cancelled) return;
        setClaims(null);
        setLoadError(true);
      }
    })();
    return () => { cancelled = true; };
  }, []);

  const pending = claims?.find((c) => c.status === "pending") ?? null;

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (submitting) return; // 防重复提交（同步闸门）
    if (!claimReference.trim() || !evidenceSummary.trim()) {
      toast(t("errorRequired"), "error");
      return;
    }
    setSubmitting(true);
    try {
      const res = await fetch("/api/account/identity-claim", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ claimReference, evidenceSummary }),
      });
      if (res.status === 201) {
        toast(t("successSubmitted"), "success");
        setClaimReference("");
        setEvidenceSummary("");
        await load();
      } else {
        const json = (await res.json().catch(() => ({}))) as { code?: string };
        const key =
          json.code === "EMAIL_NOT_VERIFIED"
            ? t("errorEmailNotVerified")
            : json.code === "PENDING_EXISTS"
              ? t("errorPendingExists")
              : json.code === "SERVICE_UNAVAILABLE"
                ? t("errorService")
                : t("errorSubmit");
        toast(key, "error");
      }
    } catch {
      toast(t("errorSubmit"), "error");
    } finally {
      setSubmitting(false);
    }
  }

  async function handleCancel(id: string) {
    if (cancellingId) return;
    setCancellingId(id);
    try {
      const res = await fetch(`/api/account/identity-claim?id=${encodeURIComponent(id)}`, {
        method: "DELETE",
      });
      if (res.ok) {
        toast(t("successCancelled"), "success");
        await load();
      } else {
        toast(t("errorCancel"), "error");
      }
    } catch {
      toast(t("errorCancel"), "error");
    } finally {
      setCancellingId(null);
    }
  }

  // 演示模式：不提供申请入口（无真实账户体系）
  if (!isAuthEnabled) {
    return (
      <div className="card-a p-6">
        <h2 className="font-display text-lg font-semibold text-ink">{t("title")}</h2>
        <p className="mt-3 text-sm text-ink-60">{t("demoMode")}</p>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* 说明区 */}
      <div className="card-a p-6">
        <h2 className="font-display text-lg font-semibold text-ink">{t("title")}</h2>
        <p className="mt-2 text-sm leading-relaxed text-ink-60">{t("intro")}</p>
        <ul className="mt-3 list-disc space-y-1 pl-5 text-xs leading-relaxed text-ink-60">
          <li>{t("noteNotAutomatic")}</li>
          <li>{t("noteEmailNotSufficient")}</li>
          <li>{t("notePrivacy")}</li>
        </ul>
      </div>

      {/* 提交表单（有 pending 时禁止再提交） */}
      <div className="card-a p-6">
        <h3 className="text-base font-semibold text-ink">{t("formTitle")}</h3>
        {pending ? (
          <p className="mt-3 text-sm text-ink-60">{t("pendingBlocker")}</p>
        ) : (
          <form onSubmit={handleSubmit} className="mt-4 space-y-4">
            <div>
              <label htmlFor="claim-reference" className="font-mono text-xs uppercase tracking-wide text-ink-60">
                {t("fieldReference")}
              </label>
              <input
                id="claim-reference"
                value={claimReference}
                onChange={(e) => setClaimReference(e.target.value)}
                maxLength={300}
                placeholder={t("placeholderReference")}
                className="mt-1 w-full rounded-md border border-line bg-card px-3 py-2 text-sm text-ink focus:border-accent focus:outline-none"
              />
            </div>
            <div>
              <label htmlFor="claim-evidence" className="font-mono text-xs uppercase tracking-wide text-ink-60">
                {t("fieldEvidence")}
              </label>
              <textarea
                id="claim-evidence"
                value={evidenceSummary}
                onChange={(e) => setEvidenceSummary(e.target.value)}
                maxLength={2000}
                rows={4}
                placeholder={t("placeholderEvidence")}
                className="mt-1 w-full rounded-md border border-line bg-card px-3 py-2 text-sm text-ink focus:border-accent focus:outline-none"
              />
              <p className="mt-1 text-xs text-ink-60">
                {evidenceSummary.length}/2000
              </p>
            </div>
            <button
              type="submit"
              disabled={submitting}
              className="btn-primary disabled:opacity-50"
            >
              {submitting ? t("submitting") : t("submit")}
            </button>
          </form>
        )}
      </div>

      {/* 我的申请 */}
      <div className="card-a p-6">
        <h3 className="text-base font-semibold text-ink">{t("myRequests")}</h3>
        {loadError ? (
          <div className="mt-4 rounded-md bg-danger/10 p-4 text-sm text-danger">
            {t("errorLoad")}
            <button onClick={() => void load()} className="ml-2 underline">
              {tCommon("retry")}
            </button>
          </div>
        ) : claims === null ? (
          <p className="mt-4 text-sm text-ink-60">{tCommon("loading")}</p>
        ) : claims.length === 0 ? (
          <p className="mt-4 text-sm text-ink-60">{t("emptyRequests")}</p>
        ) : (
          <ul className="mt-4 space-y-3">
            {claims.map((c) => (
              <li key={c.id} className="rounded-md border border-line p-4">
                <div className="flex flex-wrap items-center gap-2">
                  <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${STATUS_STYLE[c.status]}`}>
                    {t(`status_${c.status}`)}
                  </span>
                  <span className="text-xs text-ink-60">
                    {new Date(c.submittedAt).toLocaleString()}
                  </span>
                </div>
                <p className="mt-2 text-sm text-ink">{c.claimReference}</p>
                {c.resolutionNote && (
                  <p className="mt-1 text-xs text-ink-60">{t("reviewNoteLabel")}{c.resolutionNote}</p>
                )}
                {c.status === "pending" && (
                  <button
                    onClick={() => void handleCancel(c.id)}
                    disabled={cancellingId === c.id}
                    className="mt-3 text-xs text-ink-60 underline hover:text-ink disabled:opacity-50"
                  >
                    {cancellingId === c.id ? t("cancelling") : t("cancel")}
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

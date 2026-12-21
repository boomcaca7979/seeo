"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { useTranslations } from "next-intl";
import { useCreateProject } from "@/components/dashboard/CreateProjectContext";
import {
  computeOnboardingGuide,
  type OnboardingFactsView,
  type OnboardingStepKey,
} from "@/lib/onboarding/guide";

interface OnboardingProps {
  displayName: string;
  /** demo = 演示模式（无账号）；live = 真实账号。演示标识只应在 demo 模式出现 */
  mode?: "demo" | "live";
  /** 当前账号真实项目数（Supabase 本人项目） */
  projectCount?: number;
  /** 真实业务事实（服务端读取；读取失败为 null，不伪造完成状态） */
  facts?: OnboardingFactsView | null;
}

/** 游客审计 → 注册后的承接 key：audit 页在审计启动时写入（既有机制） */
const LAST_AUDIT_DOMAIN_KEY = "seeo:last-audit-domain";

/** 已知审计失败错误码（未知一律按 default 文案，不透出原始错误文本） */
const KNOWN_FAILURE_CODES = new Set([
  "INVALID_URL",
  "STARTPAGE_UNPARSED",
  "PAGES_FAILED",
  "PARTIAL_CRAWL",
  "TIMEOUT",
  "NETWORK",
]);

export default function Onboarding({
  displayName,
  mode = "demo",
  projectCount = 0,
  facts = null,
}: OnboardingProps) {
  const t = useTranslations("dashboard.shared.onboarding");
  const { openCreateProject } = useCreateProject();

  // 游客审计承接：注册后若 localStorage 记录了刚刚审计的域名，显示直达卡
  const [lastAuditDomain, setLastAuditDomain] = useState<string | null>(null);
  useEffect(() => {
    (async () => {
      try {
        const d = window.localStorage.getItem(LAST_AUDIT_DOMAIN_KEY)?.trim() ?? "";
        if (d) setLastAuditDomain(d);
      } catch {
        // localStorage 不可用：静默回退
      }
    })();
  }, []);

  const guide = useMemo(
    () => computeOnboardingGuide(facts, projectCount),
    [facts, projectCount]
  );

  const failureReasonKey = (code: string | null) =>
    code && KNOWN_FAILURE_CODES.has(code) ? code : "default";

  const subtitle = guide.firstValueReached
    ? t("subtitleDone")
    : guide.hasProgress
      ? t("subtitleContinue")
      : t("subtitle");

  const action = guide.nextAction;

  return (
    <div className="dash-container px-6 py-8 sm:px-8">
      {/* eyebrow 行 */}
      <div className="flex items-center justify-between font-sans text-xs text-ink-40">
        <span>{t("eyebrowWelcome")}</span>
        <span>{mode === "demo" ? t("eyebrowUpdated") : t("eyebrowUpdatedLive")}</span>
      </div>

      {/* 主标题 */}
      <div className="mt-3">
        <h1
          className="font-display font-semibold tracking-tight text-ink"
          style={{ fontSize: 32, lineHeight: 1.2 }}
        >
          {t("greeting", { name: displayName })}
        </h1>
        <p className="mt-2 max-w-2xl font-sans text-sm text-ink-60">{subtitle}</p>
      </div>

      {/* Onboarding 区块 */}
      <section className="mt-8">
        <div className="flex items-center gap-3">
          <h2 className="font-display text-lg font-semibold text-ink">{t("sectionTitle")}</h2>
          {guide.hasProgress && !guide.firstValueReached ? (
            <span className="badge-info">{t("resumeBadge")}</span>
          ) : null}
          <div className="hairline flex-1" />
        </div>

        {/* 游客审计承接卡：刚刚完成游客审计并注册的用户直达原结果，不重新开始 */}
        {lastAuditDomain && !guide.firstValueReached && (
          <div className="mt-4 flex flex-col items-start justify-between gap-3 rounded-lg border border-brand/30 bg-card px-4 py-4 sm:flex-row sm:items-center sm:px-5">
            <div className="min-w-0">
              <div className="flex items-center gap-2 font-sans text-sm font-semibold text-ink">
                <span className="h-2 w-2 flex-none rounded-full bg-pos" aria-hidden />
                {t("auditReadyTitle")}
              </div>
              <p className="mt-1 font-sans text-xs text-ink-60">
                {t("auditReadyDesc", { domain: lastAuditDomain })}
              </p>
            </div>
            <Link
              href={`/app/audit?domain=${encodeURIComponent(lastAuditDomain)}`}
              className="btn-primary flex-none"
            >
              {t("auditReadyCta")}
            </Link>
          </div>
        )}

        <div className="mt-4 card-a p-6 sm:p-8">
          {/* 真实进度 */}
          <div className="flex items-center justify-between gap-3">
            <span className="font-mono text-xs uppercase tracking-wide text-ink-40">
              {t("progressLabel")}
            </span>
            <span className="font-mono text-xs text-ink-60">
              {t("progressCount", { done: guide.completedCount, total: guide.steps.length })}
            </span>
          </div>
          <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-line-soft" aria-hidden>
            <div
              className="h-full rounded-full bg-brand transition-colors"
              style={{ width: `${Math.round((guide.completedCount / guide.steps.length) * 100)}%` }}
            />
          </div>

          {/* 6 步引导：状态全部来自真实业务事实 */}
          <ol className="mt-5 space-y-2">
            {guide.steps.map((step, i) => {
              const isDone = step.done;
              const isCurrent = !isDone && guide.currentStep === step.key;
              return (
                <li
                  key={step.key}
                  aria-current={isCurrent ? "step" : undefined}
                  className={`flex gap-3 rounded-md border px-3 py-3 ${
                    isCurrent
                      ? "border-brand/40 bg-brand/5"
                      : "border-line bg-paper"
                  }`}
                >
                  <span
                    className={`mt-0.5 flex h-6 w-6 flex-none items-center justify-center rounded-full border font-mono text-xs ${
                      isDone
                        ? "border-pos/40 bg-pos/10 text-pos"
                        : isCurrent
                          ? "border-brand/50 bg-brand/15 text-ink"
                          : "border-line text-ink-40"
                    }`}
                    aria-hidden
                  >
                    {isDone ? "✓" : String(i + 1).padStart(2, "0")}
                  </span>
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span
                        className={`font-sans text-sm font-semibold ${
                          isDone || isCurrent ? "text-ink" : "text-ink-60"
                        }`}
                      >
                        {t(`steps.${step.key as OnboardingStepKey}.title`)}
                      </span>
                      <span className="font-mono text-xs uppercase tracking-wide text-ink-40">
                        {isDone
                          ? t("stateDone")
                          : isCurrent
                            ? t("stateCurrent")
                            : t("stateUpcoming")}
                      </span>
                    </div>
                    <p className="mt-1 font-sans text-xs leading-5 text-ink-60">
                      {t(`steps.${step.key as OnboardingStepKey}.desc`)}
                    </p>
                  </div>
                </li>
              );
            })}
          </ol>

          {/* 首次价值解释 */}
          {!guide.firstValueReached && (
            <div className="mt-5 rounded-md border border-line bg-paper px-4 py-3">
              <div className="font-sans text-sm font-semibold text-ink">
                {t("firstValueTitle")}
              </div>
              <p className="mt-1 font-sans text-xs leading-5 text-ink-60">
                {t("firstValueDesc")}
              </p>
            </div>
          )}

          {/* 最近一次审计的真实状态：进行中 / 失败重试 / 报告已就绪 */}
          {guide.latestOutcome === "running" && action.key === "watch_audit" && (
            <div className="mt-4 flex flex-col items-start justify-between gap-3 rounded-md border border-brand/30 bg-brand/5 px-4 py-3 sm:flex-row sm:items-center">
              <div className="min-w-0">
                <div className="font-sans text-sm font-semibold text-ink">
                  {t("runningTitle")}
                </div>
                <p className="mt-1 font-sans text-xs text-ink-60">{t("runningDesc")}</p>
              </div>
              <Link href={action.href ?? "/app/audit"} className="btn-secondary flex-none">
                {t("ctaWatch")}
              </Link>
            </div>
          )}

          {guide.latestFailure && (
            <div className="mt-4 flex flex-col items-start justify-between gap-3 rounded-md border border-warn/40 bg-warn/10 px-4 py-3 sm:flex-row sm:items-center">
              <div className="min-w-0">
                <div className="font-sans text-sm font-semibold text-ink">
                  {t("failedTitle")}
                </div>
                <p className="mt-1 font-sans text-xs leading-5 text-ink-60">
                  {t("failedDesc", {
                    domain: guide.latestFailure.domain,
                    reason: t(`failureReason.${failureReasonKey(guide.latestFailure.errorCode)}`),
                  })}
                </p>
              </div>
              {action.key === "retry_audit" && (
                <Link href={action.href ?? "/app/audit"} className="btn-primary flex-none">
                  {t("ctaRetry")}
                </Link>
              )}
            </div>
          )}

          {guide.latestOutcome === "succeeded" &&
            !guide.firstValueReached &&
            action.key === "view_report" && (
              <div className="mt-4 rounded-md border border-pos/30 bg-pos/5 px-4 py-3">
                <div className="font-sans text-sm font-semibold text-ink">
                  {t("reportReadyTitle")}
                </div>
                <p className="mt-1 font-sans text-xs leading-5 text-ink-60">
                  {facts?.latestSuccessfulAudit?.healthScore != null
                    ? t("reportReadyDescScore", {
                        score: facts.latestSuccessfulAudit.healthScore,
                      })
                    : t("reportReadyDesc")}
                </p>
              </div>
            )}

          {/* 主 CTA：下一步永远是「根据真实状态计算出的那一件事」 */}
          <div className="mt-6 flex flex-col items-center gap-2">
            {action.key === "create_project" && (
              <button
                type="button"
                onClick={openCreateProject}
                className="btn-primary px-8 py-3 text-base"
              >
                {t("ctaCreateProject")}
              </button>
            )}
            {action.key === "open_audit" && (
              <Link href={action.href ?? "/app/audit"} className="btn-primary px-8 py-3 text-base">
                {t("cta")}
              </Link>
            )}
            {action.key === "retry_audit" && (
              <Link href={action.href ?? "/app/audit"} className="btn-primary px-8 py-3 text-base">
                {t("ctaRetry")}
              </Link>
            )}
            {action.key === "watch_audit" && (
              <Link href={action.href ?? "/app/audit"} className="btn-primary px-8 py-3 text-base">
                {t("ctaWatch")}
              </Link>
            )}
            {action.key === "view_report" && (
              <Link href={action.href ?? "/app/audit"} className="btn-primary px-8 py-3 text-base">
                {t("ctaViewReport")}
              </Link>
            )}
            {action.key === "none" && (
              <Link href="/app" className="btn-primary px-8 py-3 text-base">
                {t("ctaDone")}
              </Link>
            )}
            <p className="font-sans text-xs text-ink-40">{t("ctaNote")}</p>
          </div>
        </div>
      </section>
    </div>
  );
}

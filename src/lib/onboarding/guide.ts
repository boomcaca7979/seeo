// ===== R29 首次使用动态引导：纯状态推导（无 IO，便于单测）=====
// 事实来源：项目数（Supabase 本人项目）+ getOnboardingFacts（Turso 真实审计/报告/处理/复测记录）。
// 纪律：步骤是否完成只看真实业务事实，绝不因「访问了某个页面」而置完成，也不生成演示数据。

export type OnboardingStepKey =
  | "account"
  | "project"
  | "audit"
  | "report"
  | "act"
  | "reaudit";

export const ONBOARDING_STEP_KEYS: readonly OnboardingStepKey[] = [
  "account",
  "project",
  "audit",
  "report",
  "act",
  "reaudit",
];

export interface OnboardingFactsView {
  hasSuccessfulAudit: boolean;
  hasViewedReport: boolean;
  hasActedOnIssue: boolean;
  hasReaudit: boolean;
  latestAudit: {
    id: number;
    domain: string;
    status: string;
    error: string | null;
    errorCode: string | null;
    healthScore: number | null;
    startedAt: string;
    finishedAt: string | null;
    depth: string;
  } | null;
  latestSuccessfulAudit: {
    id: number;
    domain: string;
    healthScore: number | null;
    finishedAt: string | null;
  } | null;
}

export type LatestAuditOutcome = "none" | "running" | "failed" | "unusable" | "succeeded";

export type OnboardingActionKey =
  | "create_project"
  | "open_audit"
  | "retry_audit"
  | "watch_audit"
  | "view_report"
  | "none";

export interface OnboardingGuideState {
  steps: Array<{ key: OnboardingStepKey; done: boolean }>;
  currentStep: OnboardingStepKey | null;
  completedCount: number;
  /** 首次价值 = 成功审计完成 且 用户真实打开过对应报告（隐藏引导的唯一条件） */
  firstValueReached: boolean;
  /** 最近一次审计（唯一最新一行）的结果分类，用于失败重试/进行中提示 */
  latestOutcome: LatestAuditOutcome;
  /** 最近一次审计明确失败或结果不可用时的重试提示（含错误码，不含原始错误文本） */
  latestFailure: { errorCode: string | null; domain: string } | null;
  nextAction: { key: OnboardingActionKey; href: string | null; domain: string | null };
  /** 是否存在真实进度（用于回访时显示「继续上次进度」而不是从零欢迎） */
  hasProgress: boolean;
}

function auditHref(domain: string | null | undefined): string {
  const d = (domain ?? "").trim();
  return d ? `/app/audit?domain=${encodeURIComponent(d)}` : "/app/audit";
}

function classifyLatest(latest: OnboardingFactsView["latestAudit"]): LatestAuditOutcome {
  if (!latest) return "none";
  if (latest.status === "running") return "running";
  const completed = latest.status === "completed" || latest.status === "completed_with_warnings";
  if (!completed) return "failed";
  if ((latest.errorCode ?? "") === "STARTPAGE_UNPARSED") return "unusable";
  return "succeeded";
}

export function computeOnboardingGuide(
  facts: OnboardingFactsView | null,
  projectCount: number
): OnboardingGuideState {
  const latestAudit = facts?.latestAudit ?? null;
  const latestOutcome = classifyLatest(latestAudit);
  const hasAuditRecord = latestAudit !== null;

  const doneMap: Record<OnboardingStepKey, boolean> = {
    // 能进入真实账号的首屏即已注册成功；访客/demo 不走引导
    account: true,
    // 「添加网站」：已创建项目，或已有真实审计记录（直接审计/认领而来的站点同样算已添加）
    project: projectCount > 0 || hasAuditRecord,
    audit: !!facts?.hasSuccessfulAudit,
    report: !!facts?.hasViewedReport,
    act: !!facts?.hasActedOnIssue,
    reaudit: !!facts?.hasReaudit,
  };

  const steps = ONBOARDING_STEP_KEYS.map((key) => ({ key, done: doneMap[key] }));
  const completedCount = steps.filter((s) => s.done).length;
  const currentStep = steps.find((s) => !s.done)?.key ?? null;
  const firstValueReached = doneMap.audit && doneMap.report;

  const latestFailure =
    latestAudit && (latestOutcome === "failed" || latestOutcome === "unusable")
      ? {
          errorCode:
            latestAudit.errorCode ??
            (latestOutcome === "unusable" ? "STARTPAGE_UNPARSED" : null),
          domain: latestAudit.domain,
        }
      : null;

  let nextAction: OnboardingGuideState["nextAction"] = {
    key: "none",
    href: null,
    domain: null,
  };

  if (!firstValueReached) {
    if (!doneMap.project) {
      nextAction = { key: "create_project", href: null, domain: null };
    } else if (currentStep === "audit") {
      if (latestOutcome === "running" && latestAudit) {
        nextAction = {
          key: "watch_audit",
          href: auditHref(latestAudit.domain),
          domain: latestAudit.domain,
        };
      } else if (latestFailure) {
        nextAction = {
          key: "retry_audit",
          href: auditHref(latestFailure.domain),
          domain: latestFailure.domain,
        };
      } else {
        const domain = latestAudit?.domain ?? null;
        nextAction = { key: "open_audit", href: auditHref(domain), domain };
      }
    } else if (currentStep === "report") {
      const ok = facts?.latestSuccessfulAudit ?? null;
      nextAction = ok
        ? {
            key: "view_report",
            href: `/app/audit?domain=${encodeURIComponent(ok.domain)}&audit=${ok.id}`,
            domain: ok.domain,
          }
        : {
            key: "open_audit",
            href: auditHref(latestAudit?.domain ?? null),
            domain: latestAudit?.domain ?? null,
          };
    } else if (currentStep === "act") {
      nextAction = { key: "open_audit", href: "/app", domain: null };
    } else if (currentStep === "reaudit") {
      const domain = facts?.latestSuccessfulAudit?.domain ?? null;
      nextAction = { key: "open_audit", href: auditHref(domain), domain };
    }
  }

  return {
    steps,
    currentStep,
    completedCount,
    firstValueReached,
    latestOutcome,
    latestFailure,
    nextAction,
    hasProgress: doneMap.project || doneMap.audit || doneMap.report,
  };
}

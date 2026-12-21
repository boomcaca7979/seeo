import { describe, it, expect } from "vitest";
import { computeOnboardingGuide, type OnboardingFactsView } from "./guide";

function facts(over: Partial<OnboardingFactsView> = {}): OnboardingFactsView {
  return {
    hasSuccessfulAudit: false,
    hasViewedReport: false,
    hasActedOnIssue: false,
    hasReaudit: false,
    latestAudit: null,
    latestSuccessfulAudit: null,
    ...over,
  };
}

describe("首次使用 6 步动态引导推导", () => {
  it("无项目无事实：账号已完成，当前步骤=创建项目，不假装任何后续步骤完成", () => {
    const g = computeOnboardingGuide(null, 0);
    expect(g.steps.map((s) => s.done)).toEqual([true, false, false, false, false, false]);
    expect(g.currentStep).toBe("project");
    expect(g.completedCount).toBe(1);
    expect(g.firstValueReached).toBe(false);
    expect(g.nextAction.key).toBe("create_project");
    expect(g.hasProgress).toBe(false);
  });

  it("已有项目但未审计：当前步骤=首次审计，下一步打开审计页", () => {
    const g = computeOnboardingGuide(facts(), 1);
    expect(g.currentStep).toBe("audit");
    expect(g.nextAction).toEqual({ key: "open_audit", href: "/app/audit", domain: null });
    expect(g.hasProgress).toBe(true);
  });

  it("最近审计失败：给出真实失败码与重试入口，而不是标记完成", () => {
    const g = computeOnboardingGuide(
      facts({
        latestAudit: {
          id: 3,
          domain: "fail.example",
          status: "failed",
          error: "raw error text",
          errorCode: "PAGES_FAILED",
          healthScore: null,
          startedAt: "2026-06-01 01:00:00",
          finishedAt: "2026-06-01 01:00:05",
          depth: "quick",
        },
      }),
      1
    );
    expect(g.currentStep).toBe("audit");
    expect(g.latestOutcome).toBe("failed");
    expect(g.latestFailure).toEqual({ errorCode: "PAGES_FAILED", domain: "fail.example" });
    expect(g.nextAction.key).toBe("retry_audit");
    expect(g.nextAction.href).toBe("/app/audit?domain=fail.example");
    expect(g.steps.find((s) => s.key === "audit")?.done).toBe(false);
  });

  it("STARTPAGE_UNPARSED 归类为不可用结果，不算成功审计", () => {
    const g = computeOnboardingGuide(
      facts({
        latestAudit: {
          id: 4,
          domain: "unparsed.example",
          status: "completed_with_warnings",
          error: null,
          errorCode: "STARTPAGE_UNPARSED",
          healthScore: 0,
          startedAt: "2026-06-01 01:00:00",
          finishedAt: "2026-06-01 01:00:05",
          depth: "quick",
        },
      }),
      1
    );
    expect(g.latestOutcome).toBe("unusable");
    expect(g.latestFailure?.errorCode).toBe("STARTPAGE_UNPARSED");
    expect(g.steps.find((s) => s.key === "audit")?.done).toBe(false);
    expect(g.nextAction.key).toBe("retry_audit");
  });

  it("审计进行中：下一步=查看进度", () => {
    const g = computeOnboardingGuide(
      facts({
        latestAudit: {
          id: 5,
          domain: "run.example",
          status: "running",
          error: null,
          errorCode: null,
          healthScore: null,
          startedAt: "2026-06-01 01:00:00",
          finishedAt: null,
          depth: "full",
        },
      }),
      1
    );
    expect(g.latestOutcome).toBe("running");
    expect(g.nextAction.key).toBe("watch_audit");
    expect(g.nextAction.href).toBe("/app/audit?domain=run.example");
  });

  it("成功审计但未打开报告：当前步骤=打开报告，直达对应审计（含 audit id）", () => {
    const g = computeOnboardingGuide(
      facts({
        hasSuccessfulAudit: true,
        latestSuccessfulAudit: { id: 77, domain: "ok.example", healthScore: 86, finishedAt: "2026-06-02 01:00:00" },
        latestAudit: {
          id: 77,
          domain: "ok.example",
          status: "completed",
          error: null,
          errorCode: null,
          healthScore: 86,
          startedAt: "2026-06-02 01:00:00",
          finishedAt: "2026-06-02 01:00:10",
          depth: "quick",
        },
      }),
      1
    );
    expect(g.steps.map((s) => s.done)).toEqual([true, true, true, false, false, false]);
    expect(g.currentStep).toBe("report");
    expect(g.firstValueReached).toBe(false);
    expect(g.nextAction).toEqual({
      key: "view_report",
      href: "/app/audit?domain=ok.example&audit=77",
      domain: "ok.example",
    });
  });

  it("成功审计 + 已打开报告：达成首次价值（引导隐藏），后续步骤仍以真实事实为准", () => {
    const base = {
      hasSuccessfulAudit: true,
      hasViewedReport: true,
      latestSuccessfulAudit: { id: 77, domain: "ok.example", healthScore: 86, finishedAt: "2026-06-02 01:00:00" },
    };
    const g = computeOnboardingGuide(facts(base), 1);
    expect(g.firstValueReached).toBe(true);
    expect(g.currentStep).toBe("act");
    expect(g.nextAction.key).toBe("none");
    expect(g.completedCount).toBe(4);

    const all = computeOnboardingGuide(
      facts({ ...base, hasActedOnIssue: true, hasReaudit: true }),
      2
    );
    expect(all.completedCount).toBe(6);
    expect(all.currentStep).toBeNull();
    expect(all.firstValueReached).toBe(true);
  });

  it("只有失败审计记录的用户也视为已添加网站（有真实站点记录），当前步骤仍是审计重试", () => {
    const g = computeOnboardingGuide(
      facts({
        latestAudit: {
          id: 9,
          domain: "x.example",
          status: "failed",
          error: null,
          errorCode: null,
          healthScore: null,
          startedAt: "2026-06-01 01:00:00",
          finishedAt: null,
          depth: "quick",
        },
      }),
      0
    );
    expect(g.steps.find((s) => s.key === "project")?.done).toBe(true);
    expect(g.currentStep).toBe("audit");
    expect(g.nextAction.key).toBe("retry_audit");
    expect(g.latestFailure).toEqual({ errorCode: null, domain: "x.example" });
  });
});

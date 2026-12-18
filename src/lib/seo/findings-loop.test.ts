// ===== 核心闭环集成测试（真实隔离 SQLite 库，不触碰任何生产库） =====
// 覆盖：Finding 稳定指纹 / 生命周期 / Action 状态机 / 再审计验证 / Regressed /
//       不完整审计不误标已解决 / 规则版本变化不可比 / 行动验证联动 / 权限隔离。

import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "seeo-loop-"));
const DOMAIN = "loop.example.com";
const OTHER_DOMAIN = "other.example.com";
const USER_A = "user-a";
const USER_B = "user-b";

type Db = typeof import("@/lib/db");
type FindingsMod = typeof import("./findings");
type ActionsMod = typeof import("./finding-actions");

let db: Db;
let findingsMod: FindingsMod;
let actionsMod: ActionsMod;

interface RuleSpec {
  ruleId: string;
  status: "pass" | "fail";
  pageLevel?: "page" | "site";
}
interface IssueSpec {
  type: string;
  severity?: "error" | "warning" | "notice";
  url: string;
  detail?: string;
}
interface AuditSpec {
  status?: "completed" | "completed_with_warnings" | "failed";
  depth?: "quick" | "full";
  ruleSetVersion?: string;
  engineVersion?: string;
  rules: RuleSpec[];
  pages: Array<{ url: string; ok?: boolean }>;
  issues: IssueSpec[];
  partial?: boolean;
  skipSnapshot?: boolean;
}

async function runAuditFixture(userId: string, domain: string, spec: AuditSpec) {
  const depth = spec.depth ?? "full";
  const audit = await db.createAudit(userId, domain, depth);
  if (spec.status === "failed") {
    await db.finishAudit(userId, audit.id, {
      health_score: 0,
      errors: 1,
      warnings: 0,
      notices: 0,
      status: "failed",
      error: "simulated failure",
      engine_version: spec.engineVersion ?? "v2",
      rule_set_version: spec.ruleSetVersion ?? "2.0",
    });
    return audit.id;
  }
  for (const issue of spec.issues) {
    await db.addAuditIssue(userId, {
      audit_id: audit.id,
      type: issue.type,
      severity: issue.severity ?? "warning",
      url: issue.url,
      detail: issue.detail ?? issue.type,
      suggestion: null,
    });
  }
  const snapshot = spec.skipSnapshot
    ? null
    : {
        engineVersion: spec.engineVersion ?? "v2",
        ruleSetVersion: spec.ruleSetVersion ?? "2.0",
        depth,
        generatedAt: new Date().toISOString(),
        partial: !!spec.partial,
        pagesCrawled: spec.pages.length,
        indexablePages: spec.pages.filter((p) => p.ok !== false).length,
        score: 100,
        grade: "A",
        rules: spec.rules.map((r) => ({
          ruleId: r.ruleId,
          name: { en: r.ruleId, zh: r.ruleId },
          status: r.status,
          pageLevel: r.pageLevel ?? "page",
          findings: r.status === "fail" ? 1 : 0,
        })),
        findings: [],
        pages: spec.pages.map((p) => ({
          url: p.url,
          finalUrl: p.url,
          ok: p.ok !== false,
          status: p.ok === false ? 500 : 200,
        })),
      };
  await db.finishAudit(userId, audit.id, {
    health_score: 90,
    errors: 0,
    warnings: spec.issues.length,
    notices: 0,
    status: spec.status ?? "completed",
    pages_detail: JSON.stringify(spec.pages.map((p) => ({ url: p.url, status: 200, responseTimeMs: 10, ok: p.ok !== false }))),
    engine_version: spec.engineVersion ?? "v2",
    rule_set_version: spec.ruleSetVersion ?? "2.0",
    dashboard_json: snapshot ? JSON.stringify(snapshot) : null,
    pages_ok: spec.pages.filter((p) => p.ok !== false).length,
    pages_failed: spec.pages.filter((p) => p.ok === false).length,
  });
  return audit.id;
}

beforeAll(async () => {
  process.env.NEXT_PUBLIC_ENABLE_AUTH = "false";
  process.env.TURSO_DATABASE_URL = `file://${tmpDir}/loop.db`;
  process.env.TURSO_AUTH_TOKEN = "local-test-token";
  process.env.SEO_SQLITE_DB_PATH = `${tmpDir}/unused-local.db`;
  vi.resetModules();
  db = await import("@/lib/db");
  findingsMod = await import("./findings");
  actionsMod = await import("./finding-actions");
});

afterAll(async () => {
  try {
    db?.closeDb();
  } catch {
    // ignore
  }
  try {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  } catch {
    // ignore
  }
});

describe("核心产品闭环：Finding + Action + Re-audit Verification", () => {
  it("场景 A/B/C/D：发现 → 建行动 → 完成待验证 → 复验解决/仍存在/重新出现/无法验证", async () => {
    const URL_HOME = `https://${DOMAIN}/`;
    const URL_A = `https://${DOMAIN}/a`;

    // ---- Audit 1：发现两个问题 ----
    const a1 = await runAuditFixture(USER_A, DOMAIN, {
      rules: [
        { ruleId: "missing-title", status: "fail" },
        { ruleId: "broken-links", status: "fail" },
      ],
      pages: [{ url: URL_HOME }, { url: URL_A }],
      issues: [
        { type: "missing-title", severity: "error", url: URL_HOME, detail: "Missing title" },
        { type: "broken-links", severity: "warning", url: URL_A, detail: "Broken link" },
      ],
    });
    const s1 = await findingsMod.syncFindingsAfterAudit(USER_A, DOMAIN, a1);
    expect(s1.skipped).toBe(false);
    expect(s1.newCount).toBe(2);

    let findings = await db.listFindings(USER_A, DOMAIN);
    expect(findings).toHaveLength(2);
    const titleFinding = findings.find((f) => f.rule_id === "missing-title")!;
    const brokenFinding = findings.find((f) => f.rule_id === "broken-links")!;
    expect(titleFinding.status).toBe("new");
    expect(titleFinding.fingerprint).toBe(findingsMod.findingFingerprint("missing-title", "https://loop.example.com"));

    // 稳定指纹：同一 rule+url（尾斜杠/hash 差异）得到同一指纹
    expect(findingsMod.findingFingerprint("missing-title", "https://loop.example.com/#top")).toBe(
      titleFinding.fingerprint
    );

    // ---- 从多个 Finding 创建行动（批量） + 幂等 ----
    const created = await actionsMod.createFindingAction(USER_A, {
      domain: DOMAIN,
      findingIds: [titleFinding.id, brokenFinding.id],
      priority: "high",
      owner: "tester",
      dueDate: "2026-12-31",
      note: "initial note",
    });
    expect(created.duplicate).toBe(false);
    expect(created.detail.action.status).toBe("open");
    const actionId = created.detail.action.id;
    const dup = await actionsMod.createFindingAction(USER_A, {
      domain: DOMAIN,
      findingIds: [brokenFinding.id, titleFinding.id],
    });
    expect(dup.duplicate).toBe(true);
    expect(dup.detail.action.id).toBe(actionId);

    // 用户不能直接把行动置为 verified
    await expect(
      actionsMod.updateFindingActionForUser(USER_A, actionId, { status: "verified" })
    ).rejects.toMatchObject({ code: "VERIFICATION_REQUIRED" });

    // open → in_progress → awaiting_verification + 记录执行备注
    await actionsMod.updateFindingActionForUser(USER_A, actionId, { status: "in_progress" });
    await actionsMod.updateFindingActionForUser(USER_A, actionId, {
      executionNote: "已补 title 并修复链接",
    });
    const awaiting = await actionsMod.updateFindingActionForUser(USER_A, actionId, {
      status: "awaiting_verification",
    });
    expect(awaiting.action.status).toBe("awaiting_verification");
    expect(awaiting.action.events.map((e) => e.event)).toEqual(
      expect.arrayContaining(["created", "in_progress", "execution_note_updated", "awaiting_verification"])
    );

    // ---- Audit 2：title 已修复，broken-links 仍存在 ----
    const a2 = await runAuditFixture(USER_A, DOMAIN, {
      rules: [
        { ruleId: "missing-title", status: "pass" },
        { ruleId: "broken-links", status: "fail" },
      ],
      pages: [{ url: URL_HOME }, { url: URL_A }],
      issues: [{ type: "broken-links", severity: "warning", url: URL_A, detail: "Broken link" }],
    });
    const s2 = await findingsMod.syncFindingsAfterAudit(USER_A, DOMAIN, a2);
    expect(s2.resolvedCount).toBe(1);
    expect(s2.persistingCount).toBe(1);

    const v2 = await db.getVerificationByAudit(USER_A, a2);
    expect(v2).not.toBeNull();
    expect(v2!.resolved_count).toBe(1);
    expect(v2!.still_present_count).toBe(1);
    const v2Results = JSON.parse(v2!.results_json) as Array<{ ruleId: string; outcome: string }>;
    expect(v2Results.find((r) => r.ruleId === "missing-title")?.outcome).toBe("resolved");
    expect(v2Results.find((r) => r.ruleId === "broken-links")?.outcome).toBe("still_present");

    let action = await actionsMod.getFindingActionDetail(USER_A, actionId);
    // 仍存在问题 → 不自动 Verified，回到 in_progress 供用户继续处理
    expect(action!.action.status).toBe("in_progress");
    expect(action!.action.verification).toMatchObject({ outcome: "still_present" });

    // 用户再次提交验证
    await actionsMod.updateFindingActionForUser(USER_A, actionId, { status: "awaiting_verification" });

    // ---- Audit 3：两个问题都解决 ----
    const a3 = await runAuditFixture(USER_A, DOMAIN, {
      rules: [
        { ruleId: "missing-title", status: "pass" },
        { ruleId: "broken-links", status: "pass" },
      ],
      pages: [{ url: URL_HOME }, { url: URL_A }],
      issues: [],
    });
    const s3 = await findingsMod.syncFindingsAfterAudit(USER_A, DOMAIN, a3);
    expect(s3.resolvedCount).toBe(1);
    action = await actionsMod.getFindingActionDetail(USER_A, actionId);
    expect(action!.action.status).toBe("verified");
    expect(action!.action.verifiedAt).not.toBeNull();
    expect(action!.action.lastVerifiedAuditId).toBe(a3);

    // ---- Audit 4：title 问题重新出现（Regressed），broken-links 仍存在 ----
    const a4 = await runAuditFixture(USER_A, DOMAIN, {
      rules: [
        { ruleId: "missing-title", status: "fail" },
        { ruleId: "broken-links", status: "fail" },
      ],
      pages: [{ url: URL_HOME }, { url: URL_A }],
      issues: [
        { type: "missing-title", severity: "error", url: URL_HOME, detail: "Missing title again" },
        { type: "broken-links", severity: "warning", url: URL_A, detail: "Broken link" },
      ],
    });
    const s4 = await findingsMod.syncFindingsAfterAudit(USER_A, DOMAIN, a4);
    expect(s4.regressedCount).toBe(2);
    findings = await db.listFindings(USER_A, DOMAIN);
    const titleAfter = findings.find((f) => f.rule_id === "missing-title")!;
    expect(titleAfter.status).toBe("regressed");
    expect(titleAfter.regression_count).toBe(1);
    // 保留首次发现与上次解决（首次被验证解决的审计）的历史审计 id
    expect(titleAfter.first_audit_id).toBe(a1);
    expect(titleAfter.resolved_audit_id).toBe(a2);
    expect(titleAfter.regressed_audit_id).toBe(a4);
    const events = await db.listFindingEvents(USER_A, titleFinding.id);
    expect(events.map((e) => e.event)).toEqual(expect.arrayContaining(["discovered", "resolved", "regressed"]));

    action = await actionsMod.getFindingActionDetail(USER_A, actionId);
    expect(action!.action.status).toBe("regressed");

    // 用户可以重新恢复处理
    const resumed = await actionsMod.updateFindingActionForUser(USER_A, actionId, { status: "in_progress" });
    expect(resumed.action.status).toBe("in_progress");

    // ---- 场景 D：不完整审计不得把未检查的问题标为已解决 ----
    const brokenAction = await actionsMod.createFindingAction(USER_A, {
      domain: DOMAIN,
      findingIds: [brokenFinding.id],
      title: "Fix broken link",
    });
    const brokenActionId = brokenAction.detail.action.id;
    await actionsMod.updateFindingActionForUser(USER_A, brokenActionId, { status: "in_progress" });
    await actionsMod.updateFindingActionForUser(USER_A, brokenActionId, { status: "awaiting_verification" });

    // 先让 broken-links 重新处于未解决状态（上一轮审计中它仍存在）
    // Audit 5：只抓到首页，/a 未抓取，且 broken-links 规则未执行
    const a5 = await runAuditFixture(USER_A, DOMAIN, {
      rules: [{ ruleId: "missing-title", status: "fail" }],
      pages: [{ url: URL_HOME, ok: true }],
      issues: [{ type: "missing-title", severity: "error", url: URL_HOME, detail: "Missing title again" }],
      partial: true,
    });
    const s5 = await findingsMod.syncFindingsAfterAudit(USER_A, DOMAIN, a5);
    const brokenAfter5 = (await db.listFindings(USER_A, DOMAIN)).find((f) => f.rule_id === "broken-links")!;
    expect(brokenAfter5.status).not.toBe("resolved");
    const v5 = await db.getVerificationByAudit(USER_A, a5);
    const v5Results = JSON.parse(v5!.results_json) as Array<{ ruleId: string; outcome: string; reason: string }>;
    const brokenV5 = v5Results.find((r) => r.ruleId === "broken-links")!;
    expect(brokenV5.outcome).toBe("unable_to_verify");
    expect(["rule_not_executed", "page_not_checked"]).toContain(brokenV5.reason);
    expect(s5.unableCount).toBeGreaterThanOrEqual(1);
    const brokenActionAfter5 = await actionsMod.getFindingActionDetail(USER_A, brokenActionId);
    expect(brokenActionAfter5!.action.status).toBe("awaiting_verification");
    expect(brokenActionAfter5!.action.verification).toMatchObject({ outcome: "unable_to_verify" });

    // Audit 6：审计失败 → 不改变任何 Finding 状态
    const a6 = await runAuditFixture(USER_A, DOMAIN, {
      status: "failed",
      rules: [],
      pages: [],
      issues: [],
    });
    const s6 = await findingsMod.syncFindingsAfterAudit(USER_A, DOMAIN, a6);
    expect(s6.skipped).toBe(true);
    expect((await db.listFindings(USER_A, DOMAIN)).find((f) => f.rule_id === "broken-links")!.status).not.toBe(
      "resolved"
    );

    // Audit 7：规则集版本变化 → 不可直接比较，不自动判定已解决
    const a7 = await runAuditFixture(USER_A, DOMAIN, {
      ruleSetVersion: "3.0",
      rules: [
        { ruleId: "missing-title", status: "pass" },
        { ruleId: "broken-links", status: "pass" },
      ],
      pages: [{ url: URL_HOME }, { url: URL_A }],
      issues: [],
    });
    const s7 = await findingsMod.syncFindingsAfterAudit(USER_A, DOMAIN, a7);
    const v7 = await db.getVerificationByAudit(USER_A, a7);
    expect(v7!.comparable).toBe(false);
    expect(v7!.incomparable_reason).toBe("rule_set_changed");
    expect(s7.resolvedCount).toBe(0);
    const brokenAfter7 = (await db.listFindings(USER_A, DOMAIN)).find((f) => f.rule_id === "broken-links")!;
    expect(brokenAfter7.status).not.toBe("resolved");

    // 用户 dismiss / reopen：保留原因与操作记录，不物理删除
    const dismissed = await findingsMod.setFindingUserStatus(USER_A, brokenFinding.id, "dismiss", "won't fix");
    expect(dismissed.ok).toBe(true);
    if (dismissed.ok) {
      expect(dismissed.finding.status).toBe("dismissed");
      expect(dismissed.finding.dismiss_reason).toBe("won't fix");
    }
    const reopened = await findingsMod.setFindingUserStatus(USER_A, brokenFinding.id, "reopen");
    expect(reopened.ok && reopened.finding.status).toBe("persisting");

    // Analytics 闭环事件：真实落库、去重、归属当前用户（失败不影响主流程）
    const { getAdapter } = await import("@/lib/db/migrations");
    const adapter = await getAdapter();
    const analyticsRows = (await adapter.query(
      `SELECT event_name, user_id, ref_id FROM analytics_events
       WHERE user_id = ? AND event_name IN
         ('finding_created','action_created','action_completed','verification_succeeded')
       ORDER BY id`,
      [USER_A]
    )) as Array<{ event_name: string; user_id: string; ref_id: string }>;
    const names = analyticsRows.map((r) => r.event_name);
    // 两次标记 awaiting_verification 只记一次 action_completed（按 action id 去重）
    expect(names.filter((n) => n === "finding_created")).toHaveLength(1);
    expect(names.filter((n) => n === "action_created")).toHaveLength(2);
    expect(names.filter((n) => n === "action_completed")).toHaveLength(2);
    expect(names.filter((n) => n === "verification_succeeded")).toHaveLength(1);
    // 跨 Workspace 隔离：用户 B 名下没有任何 A 的事件
    const rowsB = (await adapter.query(
      `SELECT id FROM analytics_events WHERE user_id = ?`,
      [USER_B]
    )) as Array<{ id: number }>;
    expect(rowsB).toHaveLength(0);
  });

  it("Workspace 隔离：只能用当前用户读取/操作自己的 Finding 与 Action", async () => {
    const findingsA = await db.listFindings(USER_A, DOMAIN);
    expect(findingsA.length).toBeGreaterThan(0);
    // 用户 B 看不到用户 A 的 Finding
    expect(await db.listFindings(USER_B, DOMAIN)).toEqual([]);
    // 用户 B 不能按 id 读取用户 A 的 Finding / 修改状态 / 读取行动
    const target = findingsA[0];
    expect(await db.getFindingById(USER_B, target.id)).toBeNull();
    const res = await findingsMod.setFindingUserStatus(USER_B, target.id, "dismiss");
    expect(res.ok).toBe(false);
    // 用户 B 不能在用户 A 的域名下创建行动（引用他人 Finding）
    await expect(
      actionsMod.createFindingAction(USER_B, { domain: DOMAIN, findingIds: [target.id] })
    ).rejects.toMatchObject({ code: "FINDING_NOT_FOUND" });

    const actionsA = await db.listFindingActions(USER_A, { domain: DOMAIN });
    expect(actionsA.length).toBeGreaterThan(0);
    expect(await db.getFindingActionById(USER_B, actionsA[0].id)).toBeNull();
    await expect(
      actionsMod.updateFindingActionForUser(USER_B, actionsA[0].id, { note: "hack" })
    ).rejects.toMatchObject({ code: "ACTION_NOT_FOUND" });
    // 另一个域名的行动列表隔离
    expect(await db.listFindingActions(USER_A, { domain: OTHER_DOMAIN })).toEqual([]);
  });

  it("自定义行动：无 Finding 也能创建，允许重复标题，但状态机仍受约束", async () => {
    const c1 = await actionsMod.createFindingAction(USER_A, {
      domain: OTHER_DOMAIN,
      title: "Update robots.txt",
      description: "manual task",
    });
    const c2 = await actionsMod.createFindingAction(USER_A, {
      domain: OTHER_DOMAIN,
      title: "Update robots.txt",
    });
    expect(c1.duplicate).toBe(false);
    expect(c2.duplicate).toBe(false);
    expect(c1.detail.action.id).not.toBe(c2.detail.action.id);
    // 跳过 in_progress 直接 awaiting_verification 是允许的（用户可直接声明完成）
    const a = await actionsMod.updateFindingActionForUser(USER_A, c1.detail.action.id, {
      status: "awaiting_verification",
    });
    expect(a.action.status).toBe("awaiting_verification");
    // verified 不能由用户设置
    await expect(
      actionsMod.updateFindingActionForUser(USER_A, c1.detail.action.id, { status: "verified" })
    ).rejects.toMatchObject({ code: "VERIFICATION_REQUIRED" });
    // dismissed 保留原因
    const d = await actionsMod.updateFindingActionForUser(USER_A, c1.detail.action.id, {
      status: "dismissed",
      dismissedReason: "out of scope",
    });
    expect(d.action.status).toBe("dismissed");
    expect(d.action.dismissedReason).toBe("out of scope");
  });
});

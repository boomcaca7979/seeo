// ===== R29 第一方产品事件 + 指标口径（真实临时 SQLite）=====
// 验证：事件幂等/无 ref 拒写/非真实用户拒写/props 清洗/账户删除清理/90 天清理；
// 指标：激活（7 天内建项目 + 成功审计 + 打开对应报告）、首次价值时间、回访、
// 失败率、按日趋势、错误事件聚合，且 0 分母返回 null（不冒充 0%）。

import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

const dbDir = fs.mkdtempSync(path.join(os.tmpdir(), "seeo-r29-"));

type Adapter = {
  run: (sql: string, params?: unknown[]) => Promise<{ changes: number; lastInsertRowid: number | bigint }>;
  get: (sql: string, params?: unknown[]) => Promise<unknown>;
  query: (sql: string, params?: unknown[]) => Promise<unknown[]>;
  close: () => void;
};

let adapter: Adapter;
let events: typeof import("./product-events");
let productDb: typeof import("@/lib/db/product");
let metrics: typeof import("./product-metrics");
let readonly: typeof import("./readonly");

beforeAll(async () => {
  process.env.NEXT_PUBLIC_ENABLE_AUTH = "false";
  process.env.TURSO_DATABASE_URL = `file://${dbDir}/r29.db`;
  process.env.TURSO_AUTH_TOKEN = "test-token";
  delete process.env.TURSO_READONLY_DATABASE_URL;
  delete process.env.TURSO_READONLY_AUTH_TOKEN;
  vi.resetModules();

  const migrations = await import("@/lib/db/migrations");
  adapter = (await migrations.getAdapter()) as unknown as Adapter;
  events = await import("./product-events");
  productDb = await import("@/lib/db/product");
  metrics = await import("./product-metrics");
  readonly = await import("./readonly");
});

afterAll(() => {
  try { adapter?.close(); } catch { /* ignore */ }
  try { fs.rmSync(dbDir, { recursive: true, force: true }); } catch { /* ignore */ }
});

describe("事件写入约束与幂等", () => {
  const U1 = "r29-user-11111111";

  it("同一 (event,user,ref) 只写一次；无 ref 的非会话事件拒写", async () => {
    expect(await events.recordProjectCreated(U1, "project-abc")).toBe(true);
    expect(await events.recordProjectCreated(U1, "project-abc")).toBe(false);
    expect(await events.recordProductEvent({ event: "app_active", userId: U1 })).toBe(false);
    const rows = await adapter.query("SELECT * FROM product_events WHERE user_id = ? AND event_name = 'project_created'", [U1]);
    expect(rows.length).toBe(1);
  });

  it("访客 / 演示 / 过短标识不记录", async () => {
    expect(await events.recordProjectCreated("guest:abcdef", 1)).toBe(false);
    expect(await events.recordProjectCreated("demo-user", 1)).toBe(false);
    expect(await events.recordProjectCreated("short", 1)).toBe(false);
    expect(await events.recordProjectCreated("", 1)).toBe(false);
  });

  it("login_completed 每用户每 UTC 日幂等", async () => {
    const u = "r29-user-login-2222";
    const day1 = new Date("2026-06-01T10:00:00Z");
    const day2 = new Date("2026-06-02T01:00:00Z");
    expect(await events.recordLoginCompleted(u, day1)).toBe(true);
    expect(await events.recordLoginCompleted(u, day1)).toBe(false);
    expect(await events.recordLoginCompleted(u, day2)).toBe(true);
  });

  it("props 清洗：拒绝敏感键（domain/url/keyword/email/token/query），截断长值，保留短标量", async () => {
    const clean = events.sanitizeProductProps({
      depth: "full",
      score: 88,
      ok: true,
      domain: "secret.example",
      keyword: "secret kw",
      url: "https://secret.example/?q=1",
      email: "a@b.com",
      query: "q",
      access_token: "tok",
      longValue: "x".repeat(500),
    });
    expect(clean).toEqual({ depth: "full", score: 88, ok: true, longValue: "x".repeat(120) });
    expect(events.sanitizeProductProps(null)).toBeNull();
    expect(events.sanitizeProductProps({ domain: "x" })).toBeNull();
  });

  it("审计事件只记录状态/分数/错误码，不含错误原文或域名", async () => {
    const u = "r29-user-audit-3333";
    await events.recordAuditStarted(u, 501, { depth: "full", projectId: 7 });
    await events.recordAuditCompleted(u, 501, { status: "completed", healthScore: 82, errors: 1, warnings: 2, depth: "full" });
    await events.recordAuditFailed(u, 502, { errorCode: "PAGES_FAILED", depth: "quick" });
    const rows = (await adapter.query(
      "SELECT event_name, ref_id, props FROM product_events WHERE user_id = ? ORDER BY id",
      [u]
    )) as Array<{ event_name: string; ref_id: string; props: string | null }>;
    expect(rows.map((r) => r.event_name)).toEqual(["audit_started", "audit_completed", "audit_failed"]);
    expect(JSON.parse(rows[0].props!)).toEqual({ auditId: 501, depth: "full", projectId: 7 });
    expect(JSON.parse(rows[1].props!)).toEqual({ auditId: 501, status: "completed", healthScore: 82, errors: 1, warnings: 2, depth: "full" });
    expect(JSON.parse(rows[2].props!)).toEqual({ auditId: 502, errorCode: "PAGES_FAILED", depth: "quick" });
  });

  it("账户删除清理只删该用户的 product_events", async () => {
    const a = "r29-user-del-aaaa";
    const b = "r29-user-del-bbbb";
    await events.recordProjectCreated(a, "p1");
    await events.recordProjectCreated(b, "p1");
    expect(await events.purgeProductEventsForDeletedAccount(a)).toBe(1);
    expect(await adapter.query("SELECT 1 FROM product_events WHERE user_id = ?", [a])).toEqual([]);
    expect((await adapter.query("SELECT 1 FROM product_events WHERE user_id = ?", [b])).length).toBe(1);
  });

  it("90 天保留清理：删除过期事件与错误事件，保留近期数据", async () => {
    const u = "r29-user-old-cccc";
    await productDb.insertProductEventRow({
      eventName: "app_active",
      userId: u,
      refId: "active:old",
      createdAt: "2020-01-01 00:00:00",
    });
    await adapter.run(
      "INSERT INTO product_error_events (error_code, category, module, request_id, created_at) VALUES (?, ?, ?, ?, ?)",
      ["LEGACY_ERROR", "system", "legacy", "req-old", "2020-01-01 00:00:00"]
    );
    const res = await events.runProductRetentionCleanup();
    expect(res.eventsDeleted).toBeGreaterThanOrEqual(1);
    expect(res.errorsDeleted).toBeGreaterThanOrEqual(1);
    expect(await adapter.query("SELECT 1 FROM product_events WHERE user_id = ?", [u])).toEqual([]);
    expect(await adapter.query("SELECT 1 FROM product_error_events WHERE error_code = 'LEGACY_ERROR'")).toEqual([]);
  });
});

describe("首次使用事实（getOnboardingFacts）", () => {
  it("区分失败/成功/已查看/已处理/已复测", async () => {
    const u = "r29-user-facts-4444";
    let facts = await productDb.getOnboardingFacts(u);
    expect(facts.hasSuccessfulAudit).toBe(false);
    expect(facts.latestAudit).toBeNull();

    await adapter.run(
      `INSERT INTO audits (domain, user_id, status, health_score, error, error_code, started_at, finished_at, depth)
       VALUES ('fail.test', ?, 'failed', NULL, 'boom', 'PAGES_FAILED', '2026-06-01 01:00:00', '2026-06-01 01:00:05', 'quick')`,
      [u]
    );
    facts = await productDb.getOnboardingFacts(u);
    expect(facts.hasSuccessfulAudit).toBe(false);
    expect(facts.latestAudit?.status).toBe("failed");
    expect(facts.latestAudit?.errorCode).toBe("PAGES_FAILED");

    // STARTPAGE_UNPARSED 不算成功审计
    await adapter.run(
      `INSERT INTO audits (domain, user_id, status, health_score, error, error_code, started_at, finished_at, depth)
       VALUES ('unparsed.test', ?, 'completed_with_warnings', 0, 'unparsed', 'STARTPAGE_UNPARSED', '2026-06-02 01:00:00', '2026-06-02 01:00:05', 'quick')`,
      [u]
    );
    facts = await productDb.getOnboardingFacts(u);
    expect(facts.hasSuccessfulAudit).toBe(false);
    expect(facts.hasViewedReport).toBe(false);

    const okAudit = await adapter.run(
      `INSERT INTO audits (domain, user_id, status, health_score, error, error_code, started_at, finished_at, depth)
       VALUES ('ok.test', ?, 'completed', 88, NULL, NULL, '2026-06-03 01:00:00', '2026-06-03 01:00:10', 'quick')`,
      [u]
    );
    const auditId = Number(okAudit.lastInsertRowid);
    facts = await productDb.getOnboardingFacts(u);
    expect(facts.hasSuccessfulAudit).toBe(true);
    expect(facts.hasViewedReport).toBe(false);
    expect(facts.latestSuccessfulAudit?.id).toBe(auditId);
    expect(facts.latestSuccessfulAudit?.domain).toBe("ok.test");

    expect(await productDb.userOwnsAudit(u, auditId)).toBe(true);
    expect(await productDb.userOwnsAudit("r29-user-other-xxxx", auditId)).toBe(false);

    await events.recordReportViewed(u, auditId);
    facts = await productDb.getOnboardingFacts(u);
    expect(facts.hasViewedReport).toBe(true);

    // 同一域名第二次成功审计 → hasReaudit
    await adapter.run(
      `INSERT INTO audits (domain, user_id, status, health_score, started_at, finished_at, depth)
       VALUES ('ok.test', ?, 'completed', 90, '2026-06-04 01:00:00', '2026-06-04 01:00:10', 'quick')`,
      [u]
    );
    facts = await productDb.getOnboardingFacts(u);
    expect(facts.hasReaudit).toBe(true);

    // 问题处理状态变化 → hasActedOnIssue
    await adapter.run(
      `INSERT INTO audit_issue_resolutions (user_id, domain, rule_id, status) VALUES (?, 'ok.test', 'missing_title', 'fixed_claimed')`,
      [u]
    );
    facts = await productDb.getOnboardingFacts(u);
    expect(facts.hasActedOnIssue).toBe(true);
  });
});

describe("产品运营指标口径", () => {
  const NOW = new Date("2026-06-25T12:00:00Z");

  beforeAll(async () => {
    // 清空业务表，构造可控数据
    await adapter.run("DELETE FROM product_events");
    await adapter.run("DELETE FROM product_error_events");

    const seed = async (
      userId: string,
      at: string,
      eventName: string,
      refId: string | null,
      props?: Record<string, unknown>
    ) => {
      await productDb.insertProductEventRow({
        eventName,
        userId,
        refId,
        props: props ? JSON.stringify(props) : null,
        createdAt: at,
      });
    };

    // u1：窗口内（6/19）注册，6 天内未满 7 天 → 非成熟；完整激活流程 + 报告与审计对应
    await seed("metric-u1", "2026-06-19 09:00:00", "signup_completed", "signup");
    await seed("metric-u1", "2026-06-19 09:01:00", "project_created", "project:1");
    await seed("metric-u1", "2026-06-19 09:02:00", "audit_started", "audit:1", { auditId: 1, projectId: 11, depth: "quick" });
    await seed("metric-u1", "2026-06-19 09:03:00", "audit_completed", "audit:1", { auditId: 1 });
    await seed("metric-u1", "2026-06-19 09:05:00", "report_viewed", "audit:1", { auditId: 1 });
    await seed("metric-u1", "2026-06-20 10:00:00", "app_active", "active:2026-06-20");
    await seed("metric-u1", "2026-06-24 10:00:00", "app_active", "active:2026-06-24");

    // u2：更早注册（成熟），但只完成审计未打开报告 → 未激活；有一次失败审计
    await seed("metric-u2", "2026-06-10 08:00:00", "signup_completed", "signup");
    await seed("metric-u2", "2026-06-10 08:01:00", "project_created", "project:2");
    await seed("metric-u2", "2026-06-10 08:02:00", "audit_started", "audit:2", { auditId: 2, projectId: 12 });
    await seed("metric-u2", "2026-06-10 08:03:00", "audit_completed", "audit:2", { auditId: 2 });
    await seed("metric-u2", "2026-06-21 08:02:00", "audit_started", "audit:3", { auditId: 3, projectId: 12 });
    await seed("metric-u2", "2026-06-21 08:03:00", "audit_failed", "audit:3", { auditId: 3, errorCode: "PAGES_FAILED" });

    // u3：窗口外成熟注册（不计入窗口 cohort），但窗口内打开报告（非对应？对应自身审计）
    await seed("metric-u3", "2026-05-01 08:00:00", "signup_completed", "signup");
    await seed("metric-u3", "2026-06-20 08:00:00", "project_created", "project:3");
    await seed("metric-u3", "2026-06-20 08:01:00", "audit_started", "audit:4", { auditId: 4, projectId: 13 });
    await seed("metric-u3", "2026-06-20 08:02:00", "audit_completed", "audit:4", { auditId: 4 });
    await seed("metric-u3", "2026-06-20 08:03:00", "report_viewed", "audit:4", { auditId: 4 });
    await seed("metric-u3", "2026-06-21 09:01:00", "audit_started", "audit:5", { auditId: 5, projectId: 13 });
    await seed("metric-u3", "2026-06-21 09:02:00", "audit_completed", "audit:5", { auditId: 5 });
    await seed("metric-u3", "2026-06-21 08:00:00", "keyword_created", "keyword:9");
    await seed("metric-u3", "2026-06-21 08:01:00", "competitor_created", "competitor:9");
    await seed("metric-u3", "2026-06-21 08:02:00", "feedback_submitted", "feedback:abc", { type: "bug", module: "dashboard" });

    // 错误事件（窗口内 2 条）
    await adapter.run(
      "INSERT INTO product_error_events (error_code, category, module, request_id, created_at) VALUES (?,?,?,?,?)",
      ["AUDIT_EXECUTION_FAILED", "system", "audit", "req-1", "2026-06-20 08:00:00"]
    );
    await adapter.run(
      "INSERT INTO product_error_events (error_code, category, module, request_id, created_at) VALUES (?,?,?,?,?)",
      ["AUDIT_EXECUTION_FAILED", "system", "audit", "req-2", "2026-06-21 08:00:00"]
    );
  });

  it("窗口 7 天：漏斗、转化与失败率（0 分母返回 null）", async () => {
    const db = readonly.wrapReadonlyAdapter(adapter as never);
    const m = await metrics.getProductOpsMetrics(7, { db, now: NOW });
    expect(m.fromDay).toBe("2026-06-19");
    expect(m.toDay).toBe("2026-06-25");
    expect(m.hasEvents).toBe(true);
    expect(m.registeredUsersTotal).toBe(3);
    expect(m.funnel.signups).toBe(1);
    expect(m.funnel.projectCreatorUsers).toBe(2);
    expect(m.funnel.auditCompletedUsers).toBe(2);
    expect(m.funnel.reportViewerUsers).toBe(2);
    expect(m.funnel.feedbackUsers).toBe(1);
    expect(m.features.auditCompleted).toEqual({ events: 3, users: 2 });
    expect(m.activation.cohortSignups).toBe(1);
    expect(m.activation.activatedUsers).toBe(1);
    expect(m.activation.signupToProjectRate).toBe(1);
    expect(m.activation.projectToAuditRate).toBe(1);
    expect(m.activation.auditToReportRate).toBe(1);
    expect(m.activation.timeToFirstValue.sampleSize).toBe(1);
    expect(m.activation.timeToFirstValue.avgMinutes).toBeCloseTo(5, 5);
    // 7 天窗口内没有满 7 天的 cohort → 激活率与 7 日回访率为 null（数据积累中）
    expect(m.activation.matureSignups).toBe(0);
    expect(m.activation.activationRate).toBeNull();
    expect(m.usage.newUser7dReturnRate).toBeNull();
    expect(m.usage.activatedReturnRate).toBe(1);
    expect(m.usage.auditSuccessRate).toBeCloseTo(3 / 4, 5);
    expect(m.usage.auditFailureRate).toBeCloseTo(1 / 4, 5);
    expect(m.usage.repeatAuditRatio).toBe(0.5);
    expect(m.usage.projectsPerUser).toBe(2);
    expect(m.features.keywordCreated).toEqual({ events: 1, users: 1 });
    expect(m.features.reportViewed).toEqual({ events: 2, users: 2 });
    expect(m.usage.auditsPerProject).toBeCloseTo(4 / 3, 5);
    expect(m.failures.errorEvents).toBe(2);
    expect(m.failures.topErrorCodes[0]).toEqual({ code: "AUDIT_EXECUTION_FAILED", count: 2 });
    expect(m.daily.length).toBe(7);
    expect(m.daily.find((d) => d.day === "2026-06-19")?.signups).toBe(1);
    expect(m.daily.find((d) => d.day === "2026-06-20")?.auditCompleted).toBe(1);
  });

  it("窗口 30 天：成熟 cohort 激活率与回访率可计算", async () => {
    const db = readonly.wrapReadonlyAdapter(adapter as never);
    const m = await metrics.getProductOpsMetrics(30, { db, now: NOW });
    expect(m.fromDay).toBe("2026-05-27");
    expect(m.activation.cohortSignups).toBe(2); // u1 + u2
    expect(m.activation.matureSignups).toBe(1); // u2（6/10 注册，已满 7 天）
    expect(m.activation.activatedUsers).toBe(1); // u1 激活
    expect(m.activation.activationRate).toBe(0); // u2 成熟但未激活 → 0/1 = 0（真实 0，不是 null）
    expect(m.usage.newUser7dReturnRate).toBe(0);
    expect(m.usage.activatedReturnRate).toBe(1); // u1 激活日 6/19 之后 6/20 有 app_active
    expect(m.usage.wau).toBe(1);
    expect(m.usage.dauAvg).toBeCloseTo(2 / 30, 5);
    expect(m.usage.auditsPerProject).toBeCloseTo(5 / 3, 5);
    expect(m.usage.repeatAuditRatio).toBeCloseTo(1 / 3, 5);
    expect(m.usage.auditSuccessRate).toBeCloseTo(4 / 5, 5);
  });

  it("无事件窗口：hasEvents=false 且所有比率为 null，绝不伪造 0%", async () => {
    await adapter.run("DELETE FROM product_events");
    await adapter.run("DELETE FROM product_error_events");
    const db = readonly.wrapReadonlyAdapter(adapter as never);
    const m = await metrics.getProductOpsMetrics(7, { db, now: NOW });
    expect(m.hasEvents).toBe(false);
    expect(m.registeredUsersTotal).toBe(0);
    expect(m.funnel.signups).toBe(0);
    expect(m.activation.activationRate).toBeNull();
    expect(m.activation.signupToProjectRate).toBeNull();
    expect(m.activation.projectToAuditRate).toBeNull();
    expect(m.activation.auditToReportRate).toBeNull();
    expect(m.activation.timeToFirstValue.avgMinutes).toBeNull();
    expect(m.usage.newUser7dReturnRate).toBeNull();
    expect(m.usage.activatedReturnRate).toBeNull();
    expect(m.usage.projectsPerUser).toBeNull();
    expect(m.usage.auditsPerProject).toBeNull();
    expect(m.usage.repeatAuditRatio).toBeNull();
    expect(m.usage.auditFailureRate).toBeNull();
    expect(m.usage.auditSuccessRate).toBeNull();
    expect(m.failures.errorEvents).toBe(0);
    expect(m.daily.length).toBe(7);
    expect(m.daily.every((d) => d.activeUsers === 0 && d.signups === 0)).toBe(true);
  });
});

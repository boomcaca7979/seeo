// ===== R31 匿名免费审计转化漏斗指标（真实临时 SQLite + 只读包装器）=====
// 覆盖：匿名/账号身份严格隔离、同访客多次刷新/多次审计去重、审计成功/失败分开、
// 每日趋势补齐、0 分母返回 null、整体注册转化 30 天严格 cohort、90 天窗口事件纳入。

import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

const dbDir = fs.mkdtempSync(path.join(os.tmpdir(), "seeo-r31-funnel-"));

type Adapter = {
  run: (sql: string, params?: unknown[]) => Promise<{ changes: number; lastInsertRowid: number | bigint }>;
  get: (sql: string, params?: unknown[]) => Promise<unknown>;
  query: (sql: string, params?: unknown[]) => Promise<unknown[]>;
  close: () => void;
};

let adapter: Adapter;
let events: typeof import("./product-events");
let funnelMod: typeof import("./anonymous-funnel");
let readonly: typeof import("./readonly");

const ANON_A = "anon:" + "a".repeat(64);
const ANON_B = "anon:" + "b".repeat(64);
const ANON_C = "anon:" + "c".repeat(64);
const ANON_D = "anon:" + "d".repeat(64);
const ANON_E = "anon:" + "e".repeat(64);

const LOGIN_USER = "r31-login-user-1234";
const USER_B = "r31-signup-user-bbbb";
const USER_D = "r31-signup-user-dddd";

const NOW = new Date("2026-12-21T12:00:00Z");

async function seedAnon(
  event: Parameters<typeof events.recordAnonymousProductEvent>[0]["event"],
  anonymousId: string,
  refId: string,
  iso: string,
  props?: Record<string, unknown>
): Promise<boolean> {
  return events.recordAnonymousProductEvent({
    event,
    anonymousId,
    refId,
    props,
    occurredAt: new Date(iso),
  });
}

async function seedAccount(
  event: Parameters<typeof events.recordProductEvent>[0]["event"],
  userId: string,
  refId: string,
  iso: string
): Promise<boolean> {
  return events.recordProductEvent({
    event,
    userId,
    refId,
    occurredAt: new Date(iso),
  });
}

beforeAll(async () => {
  process.env.NEXT_PUBLIC_ENABLE_AUTH = "false";
  process.env.TURSO_DATABASE_URL = `file://${dbDir}/r31-funnel.db`;
  process.env.TURSO_AUTH_TOKEN = "test-token";
  delete process.env.TURSO_READONLY_DATABASE_URL;
  delete process.env.TURSO_READONLY_AUTH_TOKEN;
  vi.resetModules();

  const migrations = await import("@/lib/db/migrations");
  adapter = (await migrations.getAdapter()) as unknown as Adapter;
  events = await import("./product-events");
  funnelMod = await import("./anonymous-funnel");
  readonly = await import("./readonly");

  // ---- 访客 A：刷新/重复事件（同一日不同 ref 仍只算 1 人）+ 2 次审计（1 成功 1 失败）----
  await seedAnon("homepage_viewed", ANON_A, "view:2026-12-20", "2026-12-20T08:00:00Z", { page: "home", locale: "zh", device: "desktop" });
  await seedAnon("homepage_viewed", ANON_A, "view:2026-12-20", "2026-12-20T08:05:00Z");
  await seedAnon("homepage_viewed", ANON_A, "view:2026-12-20-extra", "2026-12-20T08:10:00Z");
  await seedAnon("free_audit_page_viewed", ANON_A, "page:2026-12-20", "2026-12-20T08:11:00Z");
  await seedAnon("free_audit_submitted", ANON_A, "submit:2026-12-20", "2026-12-20T08:12:00Z", { depth: "quick" });
  await seedAnon("audit_started", ANON_A, "audit:101", "2026-12-20T09:00:00Z", { auditId: 101 });
  await seedAnon("audit_completed", ANON_A, "audit:101", "2026-12-20T09:01:00Z", { auditId: 101, status: "completed" });
  await seedAnon("audit_started", ANON_A, "audit:102", "2026-12-20T10:00:00Z", { auditId: 102 });
  await seedAnon("audit_failed", ANON_A, "audit:102", "2026-12-20T10:01:00Z", { auditId: 102, errorCode: "CRAWL_TIMEOUT" });

  // ---- 访客 B：完成审计 + 查看报告 + 点击注册 CTA；注册成功并关联（报告后 1 小时）----
  await seedAnon("audit_started", ANON_B, "audit:103", "2026-12-20T11:00:00Z", { auditId: 103 });
  await seedAnon("audit_completed", ANON_B, "audit:103", "2026-12-20T11:01:00Z", { auditId: 103, status: "completed_with_warnings" });
  await seedAnon("audit_report_viewed", ANON_B, "audit:103", "2026-12-21T09:00:00Z", { auditId: 103 });
  await seedAnon("signup_cta_clicked", ANON_B, "cta:2026-12-21", "2026-12-21T09:05:00Z", { placement: "banner" });
  await events.linkAnonymousIdentityToAccount(ANON_B, USER_B);
  await events.recordSignupCompleted(USER_B, new Date("2026-12-21T10:00:00Z"));

  // ---- 访客 C：完成审计并查看报告但未注册（整体转化分母成员）----
  await seedAnon("audit_started", ANON_C, "audit:104", "2026-12-19T11:00:00Z", { auditId: 104 });
  await seedAnon("audit_completed", ANON_C, "audit:104", "2026-12-19T11:01:00Z", { auditId: 104, status: "completed" });
  await seedAnon("audit_report_viewed", ANON_C, "audit:104", "2026-12-19T12:00:00Z", { auditId: 104 });

  // ---- 访客 D：9/25 完成审计并查看报告，11/5 才注册（报告后 41 天，超出 30 天转化窗口）----
  await seedAnon("audit_started", ANON_D, "audit:105", "2026-09-25T09:00:00Z", { auditId: 105 });
  await seedAnon("audit_completed", ANON_D, "audit:105", "2026-09-25T09:01:00Z", { auditId: 105, status: "completed" });
  await seedAnon("audit_report_viewed", ANON_D, "audit:105", "2026-09-25T10:00:00Z", { auditId: 105 });
  await events.linkAnonymousIdentityToAccount(ANON_D, USER_D);
  await events.recordSignupCompleted(USER_D, new Date("2026-11-05T10:00:00Z"));

  // ---- 访客 E：仅存在于 7 天窗口之外（12-14，但在 90 天窗口内）----
  await seedAnon("homepage_viewed", ANON_E, "view:2026-12-14", "2026-12-14T08:00:00Z");
  await seedAnon("audit_started", ANON_E, "audit:106", "2026-12-14T09:00:00Z", { auditId: 106 });
  await seedAnon("audit_completed", ANON_E, "audit:106", "2026-12-14T09:01:00Z", { auditId: 106, status: "completed" });

  // ---- 登录用户审计（账号事件；不得混入匿名漏斗）----
  await seedAccount("audit_started", LOGIN_USER, "audit:201", "2026-12-20T12:00:00Z");
  await seedAccount("audit_started", LOGIN_USER, "audit:202", "2026-12-20T12:05:00Z");
  await seedAccount("audit_failed", LOGIN_USER, "audit:202", "2026-12-20T12:10:00Z");
  await seedAccount("audit_started", LOGIN_USER, "audit:201", "2026-12-20T12:00:00Z");
  await seedAccount("audit_completed", LOGIN_USER, "audit:201", "2026-12-20T12:20:00Z");
  await seedAccount("report_viewed", LOGIN_USER, "audit:201", "2026-12-20T12:30:00Z");
});

afterAll(() => {
  try { adapter?.close(); } catch { /* ignore */ }
  try { fs.rmSync(dbDir, { recursive: true, force: true }); } catch { /* ignore */ }
});

async function query(days: number) {
  return funnelMod.getAnonymousAuditFunnel(days, {
    db: readonly.wrapReadonlyAdapter(adapter),
    now: NOW,
  });
}

describe("匿名漏斗 7 天窗口", () => {
  it("阶段去重人数、审计成功/失败分开、登录用户审计独立统计", async () => {
    const f = await query(7);
    expect(f.windowDays).toBe(7);
    expect(f.fromDay).toBe("2026-12-15");
    expect(f.toDay).toBe("2026-12-21");
    expect(f.hasAnonymousEvents).toBe(true);

    expect(f.stages).toEqual({
      uniqueVisitors: 3,
      homepageViewed: 1,
      freeAuditPageViewed: 1,
      freeAuditSubmitted: 1,
      auditStarted: 3,
      auditCompleted: 3,
      auditFailed: 1,
      reportViewed: 2,
      signupCtaClicked: 1,
      signupCompleted: 1,
    });

    expect(f.audits).toEqual({
      anonymousStarted: 4,
      anonymousCompleted: 3,
      anonymousFailed: 1,
      anonymousReportViewed: 2,
      authenticatedStarted: 2,
      authenticatedCompleted: 1,
      authenticatedFailed: 1,
      authenticatedReportViewed: 1,
      repeatAnonymousVisitors: 1,
      reportCohortVisitors: 2,
      postReportSignupVisitors: 1,
    });
  });

  it("转化率按正确分子/分母；0 分母返回 null；整体注册转化按报告后 30 天严格 cohort", async () => {
    const f = await query(7);
    expect(f.conversion.homepageToAuditPage).toBeCloseTo(1 / 1);
    expect(f.conversion.auditPageToSubmitted).toBeCloseTo(1 / 1);
    expect(f.conversion.submittedToStarted).toBeCloseTo(3 / 1);
    expect(f.conversion.startedToCompleted).toBeCloseTo(3 / 3);
    expect(f.conversion.completedToReportViewed).toBeCloseTo(2 / 3);
    expect(f.conversion.reportToSignup).toBeCloseTo(1 / 2);
    expect(f.conversion.overallSignupConversion).toBeCloseTo(1 / 2);
  });

  it("每日趋势补齐 7 天；按 UTC 日聚合独立访客和注册成功", async () => {
    const f = await query(7);
    expect(f.daily).toHaveLength(7);
    expect(f.daily.map((d) => d.day)).toEqual([
      "2026-12-15",
      "2026-12-16",
      "2026-12-17",
      "2026-12-18",
      "2026-12-19",
      "2026-12-20",
      "2026-12-21",
    ]);
    const d19 = f.daily.find((d) => d.day === "2026-12-19")!;
    expect(d19.visitors).toBe(1);
    expect(d19.auditCompleted).toBe(1);
    expect(d19.reportViewed).toBe(1);
    const d20 = f.daily.find((d) => d.day === "2026-12-20")!;
    expect(d20.visitors).toBe(2);
    expect(d20.homepageViewed).toBe(1);
    expect(d20.freeAuditPageViewed).toBe(1);
    expect(d20.freeAuditSubmitted).toBe(1);
    expect(d20.auditStarted).toBe(2);
    expect(d20.auditCompleted).toBe(2);
    expect(d20.auditFailed).toBe(1);
    const d21 = f.daily.find((d) => d.day === "2026-12-21")!;
    expect(d21.visitors).toBe(1);
    expect(d21.reportViewed).toBe(1);
    expect(d21.signupCtaClicked).toBe(1);
    expect(d21.signupCompleted).toBe(1);
    expect(f.daily.find((d) => d.day === "2026-12-15")!.visitors).toBe(0);
  });
});

describe("匿名漏斗 90 天窗口", () => {
  it("纳入更早的匿名事件；超出生效 30 天窗口的注册不计入整体转化分子", async () => {
    const f = await query(90);
    expect(f.fromDay).toBe("2026-09-23");
    expect(f.stages.uniqueVisitors).toBe(5);
    expect(f.stages.homepageViewed).toBe(2);
    expect(f.stages.auditStarted).toBe(5);
    expect(f.stages.auditCompleted).toBe(5);
    expect(f.stages.reportViewed).toBe(3);
    expect(f.stages.signupCompleted).toBe(2);
    expect(f.audits.anonymousStarted).toBe(6);
    expect(f.audits.anonymousCompleted).toBe(5);
    expect(f.audits.anonymousFailed).toBe(1);
    expect(f.audits.anonymousReportViewed).toBe(3);
    expect(f.audits.repeatAnonymousVisitors).toBe(1);
    expect(f.audits.reportCohortVisitors).toBe(3);
    expect(f.audits.postReportSignupVisitors).toBe(1);
    expect(f.conversion.overallSignupConversion).toBeCloseTo(1 / 3);
    expect(f.conversion.reportToSignup).toBeCloseTo(2 / 3);
    expect(f.daily).toHaveLength(90);
  });
});

describe("空数据（0 分母）", () => {
  it("无匿名事件时所有阶段为 0、所有转化率为 null（不冒充 0%）、hasAnonymousEvents=false", async () => {
    // 用只读包装器包一个空 SQLite 副本（不触碰上面已播种的数据）
    const emptyDir = fs.mkdtempSync(path.join(os.tmpdir(), "seeo-r31-empty-"));
    const prevUrl = process.env.TURSO_DATABASE_URL;
    process.env.TURSO_DATABASE_URL = `file://${emptyDir}/empty.db`;
    process.env.TURSO_AUTH_TOKEN = "test-token";
    vi.resetModules();
    const migrations = await import("@/lib/db/migrations");
    const emptyAdapter = (await migrations.getAdapter()) as unknown as Adapter;
    try {
      const mod = await import("./anonymous-funnel");
      const ro = await import("./readonly");
      const f = await mod.getAnonymousAuditFunnel(7, {
        db: ro.wrapReadonlyAdapter(emptyAdapter),
        now: NOW,
      });
      expect(f.hasAnonymousEvents).toBe(false);
      expect(f.stages.uniqueVisitors).toBe(0);
      expect(f.stages.homepageViewed).toBe(0);
      expect(f.stages.auditCompleted).toBe(0);
      expect(f.audits.reportCohortVisitors).toBe(0);
      expect(f.audits.postReportSignupVisitors).toBe(0);
      for (const value of Object.values(f.conversion)) {
        expect(value).toBeNull();
      }
      expect(f.daily).toHaveLength(7);
      expect(f.daily.every((d) => d.visitors === 0 && d.auditCompleted === 0)).toBe(true);
    } finally {
      try { emptyAdapter.close(); } catch { /* ignore */ }
      try { fs.rmSync(emptyDir, { recursive: true, force: true }); } catch { /* ignore */ }
      process.env.TURSO_DATABASE_URL = prevUrl;
      vi.resetModules();
    }
  });
});

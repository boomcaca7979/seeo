// ===== R31 匿名产品事件写入 / 身份隔离 / 关联 / 清理（真实临时 SQLite）=====
// 覆盖：匿名事件白名单与身份格式校验、ref 幂等与 props 清洗、账号/匿名事件入口隔离、
// 匿名→账号关联（仅统计，不写 identity_map）、账户删除只解除关联并保留匿名事件、
// 90 天保留清理含 product_identity_links、账号指标排除匿名事件。

import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

const dbDir = fs.mkdtempSync(path.join(os.tmpdir(), "seeo-r31-events-"));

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

const ANON_A = "anon:" + "a".repeat(64);
const ANON_B = "anon:" + "b".repeat(64);
const USER_A = "r31-account-aaaaaaaa";
const USER_B = "r31-account-bbbbbbbb";

beforeAll(async () => {
  process.env.NEXT_PUBLIC_ENABLE_AUTH = "false";
  process.env.TURSO_DATABASE_URL = `file://${dbDir}/r31.db`;
  process.env.TURSO_AUTH_TOKEN = "test-token";
  delete process.env.TURSO_READONLY_DATABASE_URL;
  delete process.env.TURSO_READONLY_AUTH_TOKEN;
  vi.resetModules();

  const migrations = await import("@/lib/db/migrations");
  adapter = (await migrations.getAdapter()) as unknown as Adapter;
  events = await import("./product-events");
  productDb = await import("@/lib/db/product");
  metrics = await import("./product-metrics");
});

afterAll(() => {
  try { adapter?.close(); } catch { /* ignore */ }
  try { fs.rmSync(dbDir, { recursive: true, force: true }); } catch { /* ignore */ }
});

describe("匿名事件入口与校验", () => {
  it("白名单：仅匿名事件可写入；账号事件名/非法匿名 ID/缺少 ref 一律拒写", async () => {
    expect(
      await events.recordAnonymousProductEvent({
        event: "report_viewed" as never,
        anonymousId: ANON_A,
        refId: "audit:1",
      })
    ).toBe(false);
    expect(
      await events.recordAnonymousProductEvent({
        event: "homepage_viewed",
        anonymousId: "anon:short",
        refId: "view:2026-12-21",
      })
    ).toBe(false);
    expect(
      await events.recordAnonymousProductEvent({
        event: "homepage_viewed",
        anonymousId: "guest:" + "a".repeat(48),
        refId: "view:2026-12-21",
      })
    ).toBe(false);
    expect(
      await events.recordAnonymousProductEvent({
        event: "homepage_viewed",
        anonymousId: ANON_A,
        refId: null,
      })
    ).toBe(false);
    expect(
      await events.recordAnonymousProductEvent({
        event: "homepage_viewed",
        anonymousId: ANON_A,
        refId: "  ",
      })
    ).toBe(false);
  });

  it("账号入口拒绝匿名身份与匿名专属事件", async () => {
    expect(
      await events.recordProductEvent({ event: "audit_started", userId: ANON_A, refId: "audit:9" })
    ).toBe(false);
    expect(
      await events.recordProductEvent({ event: "homepage_viewed" as never, userId: USER_A, refId: "view:1" })
    ).toBe(false);
    expect(events.isTrackableProductUser(ANON_A)).toBe(false);
    expect(events.isTrackableProductUser("guest:" + "a".repeat(48))).toBe(false);
  });

  it("同一 (event, 匿名身份, ref) 只写一次；不同 ref 可继续写入", async () => {
    expect(
      await events.recordAnonymousProductEvent({
        event: "homepage_viewed",
        anonymousId: ANON_A,
        refId: "view:2026-12-21",
        props: { page: "home", locale: "zh", device: "desktop" },
      })
    ).toBe(true);
    expect(
      await events.recordAnonymousProductEvent({
        event: "homepage_viewed",
        anonymousId: ANON_A,
        refId: "view:2026-12-21",
      })
    ).toBe(false);
    expect(
      await events.recordAnonymousProductEvent({
        event: "homepage_viewed",
        anonymousId: ANON_A,
        refId: "view:2026-12-22",
      })
    ).toBe(true);
  });

  it("props 清洗：拒绝敏感键（domain/url/email/keyword/query/token）并截断超长值", async () => {
    const ok = await events.recordAnonymousProductEvent({
      event: "free_audit_page_viewed",
      anonymousId: ANON_B,
      refId: "page:2026-12-21",
      props: {
        page: "free_audit",
        locale: "en",
        domain: "secret.example",
        url: "https://secret.example/?q=1",
        email: "a@b.co",
        keyword: "secret kw",
        query: "q=1",
        token: "abc",
        long: "x".repeat(200),
      },
    });
    expect(ok).toBe(true);
    const row = (await adapter.get(
      "SELECT props FROM product_events WHERE user_id = ? AND event_name = 'free_audit_page_viewed'",
      [ANON_B]
    )) as { props: string };
    const parsed = JSON.parse(row.props) as Record<string, unknown>;
    expect(Object.keys(parsed).sort()).toEqual(["locale", "long", "page"]);
    expect(parsed.page).toBe("free_audit");
    expect(parsed.locale).toBe("en");
    expect((parsed.long as string).length).toBe(120);
    expect(JSON.stringify(parsed)).not.toContain("secret");
  });
});

describe("匿名生命周期事件助手与关联", () => {
  it("audit_started / completed / failed / report_viewed 均以 audit:<id> 为 ref 写入匿名身份", async () => {
    expect(await events.recordAnonymousAuditStarted(ANON_A, 501, { depth: "quick", projectId: null })).toBe(true);
    expect(await events.recordAnonymousAuditCompleted(ANON_A, 501, { status: "completed", healthScore: 88, errors: 2, warnings: 1, depth: "quick" })).toBe(true);
    expect(await events.recordAnonymousAuditFailed(ANON_A, 502, { errorCode: "CRAWL_TIMEOUT", depth: "quick" })).toBe(true);
    expect(await events.recordAnonymousAuditReportViewed(ANON_A, 501)).toBe(true);

    const rows = (await adapter.query(
      "SELECT event_name, ref_id, props FROM product_events WHERE user_id = ? ORDER BY event_name",
      [ANON_A]
    )) as Array<{ event_name: string; ref_id: string; props: string }>;
    const byEvent = new Map(rows.map((r) => [r.event_name, r]));
    expect(byEvent.get("audit_started")?.ref_id).toBe("audit:501");
    expect(JSON.parse(byEvent.get("audit_started")!.props)).toMatchObject({ auditId: 501, depth: "quick" });
    expect(byEvent.get("audit_completed")?.ref_id).toBe("audit:501");
    expect(JSON.parse(byEvent.get("audit_completed")!.props)).toMatchObject({ auditId: 501, status: "completed", healthScore: 88 });
    expect(byEvent.get("audit_failed")?.ref_id).toBe("audit:502");
    expect(JSON.parse(byEvent.get("audit_failed")!.props)).toMatchObject({ errorCode: "CRAWL_TIMEOUT" });
    expect(byEvent.get("audit_report_viewed")?.ref_id).toBe("audit:501");

    // 失败不产生成功事件（同一审计不会既 completed 又 failed 由调用方保证；重复成功幂等）
    expect(await events.recordAnonymousAuditCompleted(ANON_A, 501, { status: "completed" })).toBe(false);
  });

  it("匿名身份关联：仅真实账号可关联；重复关联幂等；不写 identity_map、不改变业务归属", async () => {
    expect(await events.linkAnonymousIdentityToAccount(ANON_B, USER_A)).toBe(true);
    expect(await events.linkAnonymousIdentityToAccount(ANON_B, USER_A)).toBe(false);
    expect(await events.linkAnonymousIdentityToAccount("anon:bad", USER_A)).toBe(false);
    expect(await events.linkAnonymousIdentityToAccount(ANON_B, "guest:" + "c".repeat(48))).toBe(false);
    expect(await events.linkAnonymousIdentityToAccount(ANON_B, "short")).toBe(false);

    const links = (await adapter.query(
      "SELECT anon_id, user_id FROM product_identity_links WHERE user_id = ?",
      [USER_A]
    )) as Array<{ anon_id: string; user_id: string }>;
    expect(links).toEqual([{ anon_id: ANON_B, user_id: USER_A }]);

    // identity_map 表若存在也不得被写入
    const mapTable = (await adapter.get(
      "SELECT name FROM sqlite_master WHERE type='table' AND name='identity_map'"
    )) as { name?: string } | undefined;
    if (mapTable?.name) {
      const mapped = (await adapter.get(
        "SELECT COUNT(*) AS c FROM identity_map WHERE legacy_user_id = ? OR user_id = ?",
        [ANON_B, ANON_B]
      )) as { c: number };
      expect(Number(mapped.c)).toBe(0);
    }
  });
});

describe("账号指标不混入匿名事件", () => {
  it("仅有匿名事件时账号指标为空（hasEvents=false，不计入活跃/漏斗/功能使用）", async () => {
    const m = await metrics.getProductOpsMetrics(30, {
      db: (await import("./readonly")).wrapReadonlyAdapter(adapter),
      now: new Date("2026-12-21T12:00:00Z"),
    });
    expect(m.hasEvents).toBe(false);
    expect(m.registeredUsersTotal).toBe(0);
    expect(m.funnel.signups).toBe(0);
    expect(m.usage.activeUsers).toBe(0);
    expect(m.features.auditStarted.events).toBe(0);
    expect(m.features.auditCompleted.events).toBe(0);
  });

  it("账号事件与匿名事件并存时，账号指标只统计账号事件", async () => {
    const now = new Date("2026-12-21T12:00:00Z");
    await events.recordSignupCompleted(USER_A, now);
    await events.recordProductEvent({
      event: "audit_started",
      userId: USER_A,
      refId: "audit:900",
      occurredAt: now,
    });
    const m = await metrics.getProductOpsMetrics(7, {
      db: (await import("./readonly")).wrapReadonlyAdapter(adapter),
      now,
    });
    expect(m.hasEvents).toBe(true);
    expect(m.funnel.signups).toBe(1);
    expect(m.funnel.auditStarterUsers).toBe(1);
    expect(m.features.auditCompleted.events).toBe(0);
    expect(m.usage.activeUsers).toBe(0);
  });
});

describe("账户删除与 90 天保留清理", () => {
  it("账户删除：删除该账号事件并解除匿名关联，但保留匿名事件与其他账号关联", async () => {
    await events.recordProjectCreated(USER_A, "project-1");
    await events.linkAnonymousIdentityToAccount(ANON_A, USER_B);

    const deleted = await events.purgeProductEventsForDeletedAccount(USER_A);
    expect(deleted).toBeGreaterThanOrEqual(2);

    const accountEvents = (await adapter.get(
      "SELECT COUNT(*) AS c FROM product_events WHERE user_id = ?",
      [USER_A]
    )) as { c: number };
    expect(Number(accountEvents.c)).toBe(0);
    const linksA = (await adapter.get(
      "SELECT COUNT(*) AS c FROM product_identity_links WHERE user_id = ?",
      [USER_A]
    )) as { c: number };
    expect(Number(linksA.c)).toBe(0);
    // 匿名事件保留（已匿名化，不再可关联）
    const anonEvents = (await adapter.get(
      "SELECT COUNT(*) AS c FROM product_events WHERE user_id LIKE 'anon:%'"
    )) as { c: number };
    expect(Number(anonEvents.c)).toBeGreaterThan(0);
    // 其他账号关联不受影响
    const linksB = (await adapter.get(
      "SELECT COUNT(*) AS c FROM product_identity_links WHERE user_id = ?",
      [USER_B]
    )) as { c: number };
    expect(Number(linksB.c)).toBe(1);
  });

  it("90 天保留清理：过期匿名事件、错误事件与匿名关联被删，近期数据保留，返回 linksDeleted", async () => {
    const oldDate = new Date(Date.now() - 100 * 24 * 60 * 60 * 1000);
    const OLD_ANON = "anon:" + "d".repeat(64);
    await events.recordAnonymousProductEvent({
      event: "homepage_viewed",
      anonymousId: OLD_ANON,
      refId: "view:old",
      occurredAt: oldDate,
    });
    await adapter.run(
      "INSERT INTO product_identity_links (anon_id, user_id, linked_at) VALUES (?, ?, datetime('now', '-100 days'))",
      [OLD_ANON, USER_B]
    );
    await adapter.run(
      "INSERT INTO product_error_events (error_code, category, module, request_id, created_at) VALUES ('AUDIT_FAILED', 'system', 'audit', 'old-req', datetime('now', '-100 days'))"
    );

    const res = await productDb.cleanupProductTables(90, 500);
    expect(res.linksDeleted).toBe(1);
    expect(res.eventsDeleted).toBeGreaterThanOrEqual(1);
    expect(res.errorsDeleted).toBeGreaterThanOrEqual(1);

    const oldLeft = (await adapter.get(
      "SELECT COUNT(*) AS c FROM product_events WHERE user_id = ?",
      [OLD_ANON]
    )) as { c: number };
    expect(Number(oldLeft.c)).toBe(0);
    const linkLeft = (await adapter.get(
      "SELECT COUNT(*) AS c FROM product_identity_links WHERE anon_id = ?",
      [OLD_ANON]
    )) as { c: number };
    expect(Number(linkLeft.c)).toBe(0);
    const recentAnon = (await adapter.get(
      "SELECT COUNT(*) AS c FROM product_events WHERE user_id = ?",
      [ANON_B]
    )) as { c: number };
    expect(Number(recentAnon.c)).toBeGreaterThan(0);
  });
});

// ===== R31 上线验证内部流量精确排除（只读统计层；不改原始事件）=====
// 指纹 = 记录 ID + created_at + event_name + ref_id；只排除 2 条已知验证事件，
// 同一时间窗口（甚至同一秒）内的其他访客不受影响。

import { describe, it, expect, afterAll, beforeAll, vi } from "vitest";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

type Adapter = {
  run: (sql: string, params?: unknown[]) => Promise<{ changes: number; lastInsertRowid: number | bigint }>;
  get: (sql: string, params?: unknown[]) => Promise<unknown>;
  query: (sql: string, params?: unknown[]) => Promise<unknown[]>;
  close: () => void;
};

const dbDir = fs.mkdtempSync(path.join(os.tmpdir(), "seeo-r31-internal-"));
let adapter: Adapter | null = null;
let funnelMod: typeof import("./anonymous-funnel");
let readonlyMod: typeof import("./readonly");
let metricsMod: typeof import("./product-metrics");

const ANON_A = "anon:" + "1".repeat(64);
const ANON_B = "anon:" + "2".repeat(64);
const ANON_REAL = "anon:" + "3".repeat(64);
const ANON_SAME_SECOND = "anon:" + "4".repeat(64);

async function insertEvent(
  id: number,
  eventName: string,
  userId: string,
  refId: string,
  createdAt: string
): Promise<void> {
  await adapter!.run(
    `INSERT INTO product_events (id, event_name, user_id, ref_id, props, created_at)
     VALUES (?, ?, ?, ?, NULL, ?)`,
    [id, eventName, userId, refId, createdAt]
  );
}

beforeAll(async () => {
  process.env.NEXT_PUBLIC_ENABLE_AUTH = "false";
  process.env.TURSO_DATABASE_URL = `file://${dbDir}/r31-internal.db`;
  process.env.TURSO_AUTH_TOKEN = "test-token";
  delete process.env.TURSO_READONLY_DATABASE_URL;
  delete process.env.TURSO_READONLY_AUTH_TOKEN;
  vi.resetModules();

  const migrations = await import("@/lib/db/migrations");
  adapter = (await migrations.getAdapter()) as unknown as Adapter;
  funnelMod = await import("./anonymous-funnel");
  metricsMod = await import("./product-metrics");
  readonlyMod = await import("./readonly");

  // R31 上线验证内部流量（精确两条）
  await insertEvent(19, "homepage_viewed", ANON_A, "view:2026-12-21", "2026-12-21 09:13:14");
  await insertEvent(20, "homepage_viewed", ANON_B, "view:2026-12-21", "2026-12-21 09:13:24");
  // 上线后的真实访客（不同 ID / 不同时间）
  await insertEvent(21, "homepage_viewed", ANON_REAL, "view:2026-12-21", "2026-12-21 10:02:54");
  // 同一秒的其他访客（不同 ID）：不得被一并排除
  await insertEvent(22, "homepage_viewed", ANON_SAME_SECOND, "view:2026-12-21", "2026-12-21 09:13:14");
});

afterAll(() => {
  try {
    adapter?.close();
  } catch {
    /* ignore */
  }
  try {
    fs.rmSync(dbDir, { recursive: true, force: true });
  } catch {
    /* ignore */
  }
});

describe("匿名漏斗内部验证流量排除", () => {
  it("只排除精确指纹的 2 条事件，同窗口/同一秒的其他访客仍计入，并返回排除计数", async () => {
    const f = await funnelMod.getAnonymousAuditFunnel(7, {
      db: readonlyMod.wrapReadonlyAdapter(adapter!),
      now: new Date("2026-12-21T12:00:00Z"),
    });
    expect(f.internalValidationEventsExcluded).toBe(2);
    expect(f.stages.homepageViewed).toBe(2);
    expect(f.stages.uniqueVisitors).toBe(2);
    expect(f.hasAnonymousEvents).toBe(true);
    const day = f.daily.find((d) => d.day === "2026-12-21")!;
    expect(day.homepageViewed).toBe(2);
    expect(day.visitors).toBe(2);
  });
});

describe("内部验证错误事件排除", () => {
  it("只排除精确指纹的 1 条白名单验证错误事件，其他错误事件正常统计", async () => {
    await adapter!.run(
      `INSERT INTO product_error_events (id, error_code, category, module, request_id, created_at)
       VALUES (1, 'PRODUCT_EVENT_INGEST_FAILED', 'validation', 'product_events', 'req-validation', '2026-12-21 09:13:25')`
    );
    await adapter!.run(
      `INSERT INTO product_error_events (id, error_code, category, module, request_id, created_at)
       VALUES (2, 'AUDIT_EXECUTION_FAILED', 'runtime', 'audit', 'req-real', '2026-12-21 10:00:00')`
    );
    const m = await metricsMod.getProductOpsMetrics(7, {
      db: readonlyMod.wrapReadonlyAdapter(adapter!),
      now: new Date("2026-12-21T12:00:00Z"),
    });
    expect(m.failures.internalValidationErrorsExcluded).toBe(1);
    expect(m.failures.errorEvents).toBe(1);
    expect(m.failures.topErrorCodes).toEqual([{ code: "AUDIT_EXECUTION_FAILED", count: 1 }]);
    const day = m.failures.errorsDaily.find((d) => d.day === "2026-12-21")!;
    expect(day.count).toBe(1);
  });
});

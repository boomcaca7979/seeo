// ===== R31 runAudit 匿名事件分派（真实临时 SQLite，INVALID_URL 快速失败路径）=====
// 验证：传入 analyticsAnonId 时审计失败写入匿名 audit_failed（不写账号事件、不写成功事件），
// 与持久化审计 row 的 error_code 一致；无匿名身份的 guest 不写账号事件；账号用户仍走账号事件。

import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

const dbDir = fs.mkdtempSync(path.join(os.tmpdir(), "seeo-r31-audit-"));

type Adapter = {
  get: (sql: string, params?: unknown[]) => Promise<unknown>;
  query: (sql: string, params?: unknown[]) => Promise<unknown[]>;
  close: () => void;
};

let adapter: Adapter;
let runAudit: typeof import("./audit").runAudit;
let createAudit: typeof import("@/lib/db/audits").createAudit;

const GUEST = "guest:" + "a".repeat(32);
const ACCOUNT = "r31-audit-account-1234";
const ANON = "anon:" + "f".repeat(64);

beforeAll(async () => {
  process.env.TURSO_DATABASE_URL = `file://${dbDir}/audit.db`;
  process.env.TURSO_AUTH_TOKEN = "test-token";
  delete process.env.TURSO_READONLY_DATABASE_URL;
  delete process.env.TURSO_READONLY_AUTH_TOKEN;
  vi.resetModules();
  const migrations = await import("@/lib/db/migrations");
  adapter = (await migrations.getAdapter()) as unknown as Adapter;
  createAudit = (await import("@/lib/db/audits")).createAudit;
  runAudit = (await import("./audit")).runAudit;
});

afterAll(() => {
  try { adapter?.close(); } catch { /* ignore */ }
  try { fs.rmSync(dbDir, { recursive: true, force: true }); } catch { /* ignore */ }
});

describe("runAudit 匿名/账号事件分派", () => {
  it("匿名访客：INVALID_URL 失败 → 持久化 failed + 写匿名 audit_failed（无 audit_completed）", async () => {
    const audit = await createAudit(GUEST, "invalid", "quick");
    const result = await runAudit(GUEST, audit.id, " ", { analyticsAnonId: ANON });
    expect(result.status).toBe("failed");

    const auditRow = (await adapter.get(
      "SELECT status, error_code FROM audits WHERE id = ?",
      [audit.id]
    )) as { status: string; error_code: string };
    expect(auditRow.status).toBe("failed");
    expect(auditRow.error_code).toBe("INVALID_URL");

    const events = (await adapter.query(
      "SELECT event_name, user_id, ref_id, props FROM product_events WHERE ref_id = ?",
      [`audit:${audit.id}`]
    )) as Array<{ event_name: string; user_id: string; ref_id: string; props: string }>;
    expect(events).toHaveLength(1);
    expect(events[0].event_name).toBe("audit_failed");
    expect(events[0].user_id).toBe(ANON);
    expect(JSON.parse(events[0].props)).toMatchObject({ auditId: audit.id, errorCode: "INVALID_URL", depth: "quick" });
    expect(events.some((e) => e.event_name === "audit_completed")).toBe(false);
  });

  it("guest 审计未传匿名身份：不写任何产品事件（guest 不可追踪）", async () => {
    const audit = await createAudit(GUEST, "invalid-guest", "quick");
    await runAudit(GUEST, audit.id, " ", {});
    const events = await adapter.query(
      "SELECT event_name FROM product_events WHERE ref_id = ?",
      [`audit:${audit.id}`]
    );
    expect(events).toHaveLength(0);
  });

  it("登录账号审计：未传匿名身份 → 写账号 audit_failed（user_id = 账号业务身份）", async () => {
    const audit = await createAudit(ACCOUNT, "invalid-account", "quick");
    await runAudit(ACCOUNT, audit.id, " ", {});
    const events = (await adapter.query(
      "SELECT event_name, user_id FROM product_events WHERE ref_id = ?",
      [`audit:${audit.id}`]
    )) as Array<{ event_name: string; user_id: string }>;
    expect(events).toHaveLength(1);
    expect(events[0].event_name).toBe("audit_failed");
    expect(events[0].user_id).toBe(ACCOUNT);
  });
});

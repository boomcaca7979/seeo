// ===== 核心产品闭环 Analytics 事件（数据质量测试）=====
// 覆盖：事件去重（同一 ref 只写一次）、guest/demo 不记、props 最小化（无 token/cookie/邮箱）、
// 失败静默（DB 异常不抛错，绝不影响 Audit/Action/Verification 主流程）。

import { describe, it, expect, vi, beforeEach } from "vitest";
import { SQLiteAdapter } from "../db/adapter";

function makeAdapter(): SQLiteAdapter {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const Database = require("better-sqlite3");
  const raw = new Database(":memory:");
  raw.exec(`
    CREATE TABLE analytics_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      event_name TEXT NOT NULL,
      user_id TEXT,
      anonymous_id TEXT,
      session_id TEXT,
      path TEXT,
      locale TEXT,
      referrer TEXT,
      source TEXT,
      medium TEXT,
      campaign TEXT,
      landing_page TEXT,
      ref_id TEXT,
      props TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      content TEXT,
      term TEXT
    );
    CREATE TABLE analytics_identities (
      anonymous_id TEXT PRIMARY KEY, user_id TEXT,
      first_touch_source TEXT, first_touch_medium TEXT, first_touch_campaign TEXT,
      first_touch_content TEXT, first_touch_term TEXT,
      first_landing_page TEXT, first_referrer TEXT,
      last_touch_source TEXT, last_touch_medium TEXT, last_touch_campaign TEXT,
      last_landing_page TEXT, last_referrer TEXT,
      first_seen_at TEXT NOT NULL DEFAULT (datetime('now')),
      last_seen_at TEXT NOT NULL DEFAULT (datetime('now')),
      bound_at TEXT
    );
  `);
  return new SQLiteAdapter(raw);
}

let currentAdapter: SQLiteAdapter;

vi.mock("../db/migrations", () => ({
  getAdapter: vi.fn(async () => currentAdapter),
}));

const {
  recordServerEventOnce,
  recordFindingCreated,
  recordActionCreated,
  recordActionCompleted,
  recordVerificationSucceeded,
  recordReauditStarted,
  recordReauditCompleted,
  recordQuotaUsed,
  insertEvent,
} = await import("./server");

const USER = "user-loop-1";

beforeEach(() => {
  currentAdapter = makeAdapter();
});

async function rows(): Promise<Array<Record<string, unknown>>> {
  return currentAdapter.query(`SELECT * FROM analytics_events ORDER BY id`) as Promise<Array<Record<string, unknown>>>;
}

describe("闭环事件去重", () => {
  it("finding_created：同一审计多次调用只写一条，newCount<=0 不写", async () => {
    expect(await recordFindingCreated(USER, 11, 3)).toBe(true);
    expect(await recordFindingCreated(USER, 11, 3)).toBe(false);
    expect(await recordFindingCreated(USER, 12, 0)).toBe(false);
    const r = await rows();
    expect(r).toHaveLength(1);
    expect(r[0].event_name).toBe("finding_created");
    expect(r[0].ref_id).toBe("11");
    expect(JSON.parse(String(r[0].props))).toEqual({ auditId: "11", newFindings: "3" });
  });

  it("action_created / action_completed 按 action id 去重", async () => {
    expect(await recordActionCreated(USER, 7, 2)).toBe(true);
    expect(await recordActionCreated(USER, 7, 2)).toBe(false);
    expect(await recordActionCompleted(USER, 7)).toBe(true);
    expect(await recordActionCompleted(USER, 7)).toBe(false);
    const r = await rows();
    expect(r.map((x) => x.event_name)).toEqual(["action_created", "action_completed"]);
    expect(r.every((x) => x.ref_id === "7")).toBe(true);
  });

  it("verification_succeeded：同一 action 只记首次（props 带 auditId）", async () => {
    expect(await recordVerificationSucceeded(USER, 7, 100)).toBe(true);
    expect(await recordVerificationSucceeded(USER, 7, 101)).toBe(false);
    const r = await rows();
    expect(r).toHaveLength(1);
    expect(r[0].ref_id).toBe("7");
    expect(JSON.parse(String(r[0].props))).toEqual({ actionId: "7", auditId: "100" });
  });

  it("reaudit_started / reaudit_completed 按 audit id 去重", async () => {
    expect(await recordReauditStarted(USER, 55)).toBe(true);
    expect(await recordReauditStarted(USER, 55)).toBe(false);
    expect(await recordReauditCompleted(USER, 55, "completed")).toBe(true);
    expect(await recordReauditCompleted(USER, 55, "completed")).toBe(false);
    const r = await rows();
    expect(r.map((x) => x.event_name)).toEqual(["reaudit_started", "reaudit_completed"]);
  });
});

describe("guest / demo 不产生账号级事件", () => {
  it("guest:{token} 与 demo-user 全部跳过", async () => {
    expect(await recordFindingCreated("guest:secret-token", 1, 2)).toBe(false);
    expect(await recordActionCreated("demo-user", 2, 1)).toBe(false);
    expect(await recordActionCompleted("guest:abc", 3)).toBe(false);
    expect(await recordVerificationSucceeded("guest:abc", 3, 9)).toBe(false);
    expect(await recordReauditStarted("guest:abc", 9)).toBe(false);
    expect(await recordQuotaUsed("guest:abc", "audit")).toBe(false);
    expect(await rows()).toHaveLength(0);
  });
});

describe("隐私：不记录 token / Cookie / 邮箱 / 业务敏感字段", () => {
  it("闭环事件只落最小 props", async () => {
    await insertEvent({
      event: "signup_completed",
      userId: USER,
      anonymousId: "anon-1",
      touch: { utmSource: "reddit", utmMedium: "social" },
    });
    await recordQuotaUsed(USER, "audit", { depth: "quick", token: "should-not-exist", email: "a@b.c" });
    const r = await rows();
    const quota = r.find((x) => x.event_name === "quota_used")!;
    const props = JSON.parse(String(quota.props));
    expect(props.resource).toBe("audit");
    expect(props.depth).toBe("quick");
    // 敏感键（token/email 等）即使误传也被剥离，绝不落库
    expect(props.token).toBeUndefined();
    expect(props.email).toBeUndefined();
    expect(JSON.stringify(quota)).not.toContain("should-not-exist");
    expect(JSON.stringify(quota)).not.toContain("a@b.c");
  });
});

describe("失败静默：Analytics 异常不抛出", () => {
  it("DB 不可用时 recordServerEventOnce 返回 false 且不抛错", async () => {
    currentAdapter = {
      get: async () => { throw new Error("db down"); },
      run: async () => { throw new Error("db down"); },
      query: async () => { throw new Error("db down"); },
    } as unknown as SQLiteAdapter;
    await expect(recordServerEventOnce({ event: "finding_created", userId: USER, refId: "1" })).resolves.toBe(false);
    await expect(recordFindingCreated(USER, 1, 2)).resolves.toBe(false);
    await expect(recordActionCreated(USER, 1, 1)).resolves.toBe(false);
    await expect(recordActionCompleted(USER, 1)).resolves.toBe(false);
    await expect(recordVerificationSucceeded(USER, 1, 2)).resolves.toBe(false);
    await expect(recordReauditStarted(USER, 2)).resolves.toBe(false);
    await expect(recordQuotaUsed(USER, "serpapi")).resolves.toBe(false);
  });
});

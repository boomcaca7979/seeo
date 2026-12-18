// ===== 产品闭环 / 留存 / TTFV / MAU 指标测试 =====
// 口径：所有指标均来自 analytics_events；无数据时返回 0/null，不制造留存率。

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
  getFunnelWindow,
  computeConversions,
  getTimeToFirstValue,
  getWeeklyReturn,
  getMonthlyActiveUsers,
} = await import("./funnel");
const {
  insertEvent,
  recordFindingCreated,
  recordActionCreated,
  recordActionCompleted,
  recordVerificationSucceeded,
  recordReauditStarted,
  recordQuotaUsed,
} = await import("./server");

beforeEach(() => {
  currentAdapter = makeAdapter();
});

async function age(eventName: string, modifier: string): Promise<void> {
  await currentAdapter.run(
    `UPDATE analytics_events SET created_at = datetime('now', ?) WHERE event_name = ?`,
    [modifier, eventName]
  );
}

describe("闭环漏斗指标", () => {
  it("计算首次审计完成率 / 首次 Finding 产生率 / Finding→Action / Action→Verified / 再审计率", async () => {
    // 用户 u1：注册 → 完成审计 → Finding → 行动 → 完成 → 再审计验证通过 → 再次审计
    await insertEvent({ event: "signup_completed", userId: "u1" });
    await insertEvent({ event: "activation_completed", userId: "u1" });
    await insertEvent({ event: "audit_started", userId: "u1", refId: "1" });
    await insertEvent({ event: "audit_completed", userId: "u1", refId: "1" });
    await recordFindingCreated("u1", 1, 2);
    await recordActionCreated("u1", 10, 2);
    await recordActionCompleted("u1", 10);
    await recordVerificationSucceeded("u1", 10, 2);
    await recordReauditStarted("u1", 2);
    await recordQuotaUsed("u1", "audit");

    // 用户 u2：注册 → 开始审计并完成（无 Finding）→ 自定义行动（未完成）
    await insertEvent({ event: "signup_completed", userId: "u2" });
    await insertEvent({ event: "activation_completed", userId: "u2" });
    await insertEvent({ event: "audit_started", userId: "u2", refId: "3" });
    await insertEvent({ event: "audit_completed", userId: "u2", refId: "3" });
    await recordActionCreated("u2", 11, 0);
    await recordQuotaUsed("u2", "audit");

    const w = await getFunnelWindow(7);
    expect(w.usersStartedAudit).toBe(2);
    expect(w.usersCompletedAudit).toBe(2);
    expect(w.findingUsers).toBe(1);
    expect(w.findingActionUsers).toBe(1);
    expect(w.actionCreatedUsers).toBe(2);
    expect(w.actionsCreated).toBe(2);
    expect(w.actionsCompleted).toBe(1);
    expect(w.actionsVerified).toBe(1);
    expect(w.reauditUsers).toBe(1);
    expect(w.quotaUsed).toBe(2);

    const c = computeConversions(w);
    expect(c.activationConversion).toBe(1);
    expect(c.auditCompletionRate).toBe(1);
    expect(c.firstAuditCompletionRate).toBe(1);
    expect(c.firstFindingRate).toBe(0.5); // 2 个激活用户中 1 个产生 Finding
    expect(c.findingToActionRate).toBe(1); // 产生 Finding 的用户都创建了行动
    expect(c.actionCompletionRate).toBe(0.5);
    expect(c.actionToVerifiedRate).toBe(0.5);
    expect(c.reauditRate).toBe(0.5);
  });

  it("无数据时所有新指标为 0 / null（不制造转化率）", async () => {
    const w = await getFunnelWindow(7);
    expect(w.findingUsers).toBe(0);
    expect(w.actionsVerified).toBe(0);
    const c = computeConversions(w);
    expect(c.auditCompletionRate).toBeNull();
    expect(c.firstAuditCompletionRate).toBeNull();
    expect(c.firstFindingRate).toBeNull();
    expect(c.findingToActionRate).toBeNull();
    expect(c.actionCompletionRate).toBeNull();
    expect(c.actionToVerifiedRate).toBeNull();
    expect(c.reauditRate).toBeNull();
  });
});

describe("Time to First Value", () => {
  it("计算 signup→首次 activation 的均值与中位数（仅窗口内激活，排除 guest）", async () => {
    await insertEvent({ event: "signup_completed", userId: "u1" });
    await insertEvent({ event: "activation_completed", userId: "u1" });
    await age("signup_completed", "-2 hours"); // 差 ≈ 2h = 7200s

    await insertEvent({ event: "signup_completed", userId: "u2" });
    await insertEvent({ event: "activation_completed", userId: "u2" });
    await currentAdapter.run(
      `UPDATE analytics_events SET created_at = datetime('now', '-4 hours') WHERE event_name = 'signup_completed' AND user_id = 'u2'`
    ); // 差 ≈ 4h = 14400s

    // guest 与无 signup 的用户不计
    await insertEvent({ event: "activation_completed", userId: "guest:abc" });
    await insertEvent({ event: "activation_completed", userId: "u3" });

    const ttfv = await getTimeToFirstValue(7);
    expect(ttfv.sampleSize).toBe(2);
    expect(ttfv.avgSeconds).toBeGreaterThan(10_700);
    expect(ttfv.avgSeconds).toBeLessThan(10_900);
    expect(ttfv.medianSeconds).toBeGreaterThan(10_700);
    expect(ttfv.medianSeconds).toBeLessThan(10_900);
  });

  it("无样本返回 0 / null", async () => {
    expect(await getTimeToFirstValue(7)).toEqual({ sampleSize: 0, avgSeconds: null, medianSeconds: null });
  });
});

describe("次周回访 / 月活跃用户", () => {
  it("上周活跃用户中本周再次活跃的比例；排除 guest/demo", async () => {
    // u1: 10 天前活跃 + 今天活跃（回访）
    await insertEvent({ event: "page_view", userId: "u1" });
    await age("page_view", "-10 days");
    await insertEvent({ event: "audit_started", userId: "u1", refId: "1" });
    // u2: 仅 10 天前活跃（未回访）
    await insertEvent({ event: "page_view", userId: "u2" });
    await currentAdapter.run(
      `UPDATE analytics_events SET created_at = datetime('now', '-10 days') WHERE event_name = 'page_view' AND user_id = 'u2'`
    );
    // guest 不参与
    await insertEvent({ event: "page_view", userId: "guest:x" });
    await age("page_view", "-10 days");

    const r = await getWeeklyReturn();
    expect(r.prevWeekActiveUsers).toBe(2);
    expect(r.returnedUsers).toBe(1);
    expect(r.nextWeekReturnRate).toBe(0.5);
  });

  it("无上周数据时回访率为 null（不制造 0 留存）", async () => {
    const r = await getWeeklyReturn();
    expect(r.prevWeekActiveUsers).toBe(0);
    expect(r.nextWeekReturnRate).toBeNull();
  });

  it("MAU：最近 30 天有事件的可追踪账号去重数", async () => {
    await insertEvent({ event: "login_completed", userId: "u1" });
    await insertEvent({ event: "page_view", userId: "u2" });
    await insertEvent({ event: "page_view", userId: "u3" });
    await currentAdapter.run(
      `UPDATE analytics_events SET created_at = datetime('now', '-31 days') WHERE user_id = 'u3'`
    );
    await insertEvent({ event: "page_view", userId: "guest:x" });
    expect(await getMonthlyActiveUsers(30)).toBe(2);
  });
});

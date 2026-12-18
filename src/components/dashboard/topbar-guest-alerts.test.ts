// ===== H-10 回归测试：访客（Guest Audit 模式）不得请求 /api/alerts =====
// 根因：Topbar 挂载时无条件 fetch /api/alerts，而该接口是注册用户专属
//（requireAuthOrDemo → 访客 401）。run-01/run-02 E2E 中访客页面均复现
// 非预期 401 /api/alerts，违反「仅权益接口允许静默 401」契约。
// 修复：isGuest 时不发请求、不渲染铃铛；登录用户行为不变；API 鉴权不放宽。
// 测试框架限制：无 @testing-library/react，按仓库惯例采用「源码契约断言」。

import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const SRC = readFileSync(fileURLToPath(new URL("./Topbar.tsx", import.meta.url)), "utf-8");
const API_SRC = readFileSync(
  fileURLToPath(new URL("../../app/api/alerts/route.ts", import.meta.url)),
  "utf-8",
);
const API_READ_SRC = readFileSync(
  fileURLToPath(new URL("../../app/api/alerts/read/route.ts", import.meta.url)),
  "utf-8",
);

describe("H-10：访客不发起 /api/alerts 请求", () => {
  it("alerts 拉取 effect 在 isGuest 时提前返回（不发请求）", () => {
    const effectStart = SRC.indexOf('fetch("/api/alerts"');
    expect(effectStart, "Topbar 仍应包含登录用户的 alerts 拉取").toBeGreaterThan(-1);
    // effect 起点到 fetch 之间必须先有 isGuest 短路
    const effectStart2 = SRC.indexOf("if (isGuest) return;", 0);
    expect(effectStart2, "缺少 isGuest 短路返回").toBeGreaterThan(-1);
    expect(effectStart2).toBeLessThan(effectStart);
    // 依赖数组包含 isGuest（防 stale closure）
    expect(SRC).toContain("}, [isGuest]);");
  });

  it("访客不渲染铃铛（避免永远空的通知中心）；登录用户铃铛保留", () => {
    // 铃铛容器整体包在 {!isGuest && (...)} 中
    const bellStart = SRC.indexOf('<div className="relative" ref={bellRef}>');
    expect(bellStart).toBeGreaterThan(-1);
    const guard = SRC.slice(Math.max(0, bellStart - 120), bellStart);
    expect(guard).toContain("{!isGuest && (");
    // 闭合：铃铛容器结束后必须闭合条件渲染
    const afterBell = SRC.slice(bellStart, SRC.indexOf("头像 + 用户菜单"));
    expect(afterBell.lastIndexOf(")}")).toBeGreaterThan(afterBell.lastIndexOf("</div>"));
  });

  it("未读小红点与标记已读逻辑不受影响（登录用户路径）", () => {
    expect(SRC).toContain("unread > 0 && (");
    expect(SRC).toContain('fetch("/api/alerts/read"');
    expect(SRC).toContain("handleMarkAllRead");
  });
});

describe("H-10：API 鉴权不得放宽", () => {
  it("/api/alerts 仍要求认证（requireAuthOrDemo → 401 AUTH_REQUIRED）", () => {
    expect(API_SRC).toContain("requireAuthOrDemo");
    expect(API_SRC).toContain('code: "AUTH_REQUIRED"');
    expect(API_SRC).toContain("status: 401");
    // 不得出现匿名/访客放行逻辑
    expect(API_SRC).not.toContain("resolveGuestOwner");
    expect(API_SRC).not.toContain("guestSessionCookie");
  });

  it("/api/alerts/read 仍要求认证", () => {
    expect(API_READ_SRC).toContain("requireAuthOrDemo");
    expect(API_READ_SRC).toContain("status: 401");
  });

  it("Alerts 数据仍按 user_id 隔离（listAlerts/countUnreadAlerts 以 auth.user.id 调用）", () => {
    expect(API_SRC).toContain("listAlerts(userId");
    expect(API_SRC).toContain("countUnreadAlerts(userId");
    // 策略 B（0018）：userId 现在经 requireTursoIdentity 解析（unmapped 时值 = authUserId，
    // 隔离语义不变）；旧字面量 `auth.user?.id ?? "demo-user"` 已被统一 helper 取代。
    expect(API_SRC).toContain("requireTursoIdentity(auth)");
    expect(API_SRC).toContain("const userId = tursoIdentity.userId;");
  });
});

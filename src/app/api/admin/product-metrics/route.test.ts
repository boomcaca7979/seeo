// ===== /api/admin/product-metrics 路由测试 =====
import { describe, it, expect, vi, beforeEach } from "vitest";

const guardState = { ok: true };
vi.mock("@/lib/admin/auth", () => ({
  checkAdmin: vi.fn(async () =>
    guardState.ok
      ? { ok: true, identity: { userId: "owner", email: "owner@example.com" } }
      : { ok: false, status: 403, code: "NOT_AN_ADMIN", error: "denied" }
  ),
}));

const metricsSpy = vi.fn();
vi.mock("@/lib/analytics/product-metrics", () => ({
  normalizeProductWindow: (raw: unknown) => ([7, 30, 90].includes(Number(raw)) ? Number(raw) : 7),
  getProductOpsMetrics: (...a: unknown[]) => metricsSpy(...(a as [])),
}));

const fbSpy = vi.fn();
vi.mock("@/lib/feedback/service", () => ({
  getFeedbackStats: (...a: unknown[]) => fbSpy(...(a as [])),
}));

const anonSpy = vi.fn();
vi.mock("@/lib/analytics/anonymous-funnel", () => ({
  getAnonymousAuditFunnel: (...a: unknown[]) => anonSpy(...(a as [])),
}));

import { GET } from "./route";

beforeEach(() => {
  guardState.ok = true;
  metricsSpy.mockReset().mockResolvedValue({
    windowDays: 30,
    fromDay: "2026-06-01",
    toDay: "2026-06-30",
    generatedAt: "2026-06-30T00:00:00Z",
    hasEvents: true,
    funnel: { signups: 1 },
  });
  fbSpy.mockReset().mockResolvedValue({ available: true, total: 1 });
  anonSpy.mockReset().mockResolvedValue({
    windowDays: 30,
    hasAnonymousEvents: true,
    stages: { uniqueVisitors: 5 },
  });
});

describe("GET /api/admin/product-metrics", () => {
  it("非管理员 → 403 且不读取指标", async () => {
    guardState.ok = false;
    const res = await GET(new Request("http://localhost/api/admin/product-metrics?days=30"));
    expect(res.status).toBe(403);
    expect((await res.json()).code).toBe("NOT_AN_ADMIN");
    expect(metricsSpy).not.toHaveBeenCalled();
  });

  it("days 归一化为 7/30/90；反馈统计起点与窗口一致", async () => {
    const res = await GET(new Request("http://localhost/api/admin/product-metrics?days=30"));
    expect(res.status).toBe(200);
    expect(metricsSpy).toHaveBeenCalledWith(30);
    expect(anonSpy).toHaveBeenCalledWith(30);
    expect(fbSpy).toHaveBeenCalledWith("2026-06-01T00:00:00.000Z");
    const body = await res.json();
    expect(body.data.windowDays).toBe(30);
    expect(body.data.metrics.funnel.signups).toBe(1);
    expect(body.data.anonymousFunnel.stages.uniqueVisitors).toBe(5);
    expect(body.data.feedback.total).toBe(1);

    await GET(new Request("http://localhost/api/admin/product-metrics?days=999"));
    expect(metricsSpy).toHaveBeenLastCalledWith(7);
    expect(anonSpy).toHaveBeenLastCalledWith(7);
  });

  it("匿名漏斗读取失败时账号指标仍返回 200，anonymousFunnel 为 null", async () => {
    anonSpy.mockRejectedValueOnce(new Error("no such table: product_identity_links"));
    const res = await GET(new Request("http://localhost/api/admin/product-metrics?days=7"));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.data.anonymousFunnel).toBeNull();
    expect(body.data.metrics.funnel.signups).toBe(1);
  });
});

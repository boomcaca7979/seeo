// ===== /api/admin/feedback 路由测试（checkAdmin fail-closed）=====
import { describe, it, expect, vi, beforeEach } from "vitest";

const guardState: {
  ok: boolean;
  status?: number;
  code?: string;
  error?: string;
  email?: string;
} = { ok: true, email: "owner@example.com" };

vi.mock("@/lib/admin/auth", () => ({
  checkAdmin: vi.fn(async () =>
    guardState.ok
      ? { ok: true, identity: { userId: "owner-uuid", email: guardState.email ?? "owner@example.com" } }
      : {
          ok: false,
          status: guardState.status ?? 403,
          code: guardState.code ?? "NOT_AN_ADMIN",
          error: guardState.error ?? "denied",
        }
  ),
}));

const listSpy = vi.fn();
const updateSpy = vi.fn();
vi.mock("@/lib/feedback/service", () => ({
  FEEDBACK_NOTE_MAX: 1000,
  isFeedbackStatus: (v: unknown) => v === "new" || v === "in_progress" || v === "resolved",
  isFeedbackType: (v: unknown) => v === "bug" || v === "feature" || v === "experience" || v === "other",
  listFeedbackAdmin: (...a: unknown[]) => listSpy(...(a as [])),
  updateFeedbackAdmin: (...a: unknown[]) => updateSpy(...(a as [])),
}));

import { GET, PATCH } from "./route";

function patchReq(body: unknown): Request {
  return new Request("http://localhost/api/admin/feedback", {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  guardState.ok = true;
  guardState.status = undefined;
  guardState.code = undefined;
  guardState.error = undefined;
  listSpy.mockReset();
  updateSpy.mockReset();
  vi.spyOn(console, "info").mockImplementation(() => undefined);
});

describe("管理员守卫（fail-closed）", () => {
  it.each([
    [503, "ADMIN_NOT_CONFIGURED"],
    [401, "AUTH_REQUIRED"],
    [403, "NOT_AN_ADMIN"],
  ])("GET/PATCH 均按 %i %s 拒绝，且不触碰服务层", async (status, code) => {
    guardState.ok = false;
    guardState.status = status;
    guardState.code = code;
    guardState.error = "denied";
    const g = await GET(new Request("http://localhost/api/admin/feedback"));
    expect(g.status).toBe(status);
    expect((await g.json()).code).toBe(code);
    const p = await PATCH(patchReq({ id: "x", status: "resolved" }));
    expect(p.status).toBe(status);
    expect((await p.json()).code).toBe(code);
    expect(listSpy).not.toHaveBeenCalled();
    expect(updateSpy).not.toHaveBeenCalled();
  });
});

describe("GET 列表", () => {
  it("status/type 合法性校验 → 400", async () => {
    let res = await GET(new Request("http://localhost/api/admin/feedback?status=done"));
    expect(res.status).toBe(400);
    expect((await res.json()).code).toBe("INVALID_STATUS");
    res = await GET(new Request("http://localhost/api/admin/feedback?type=foo"));
    expect(res.status).toBe(400);
    expect((await res.json()).code).toBe("INVALID_TYPE");
  });

  it("正常筛选参数透传；服务不可用 → 503 FEEDBACK_UNAVAILABLE", async () => {
    listSpy.mockResolvedValueOnce({ available: true, rows: [], total: 0 });
    const res = await GET(new Request("http://localhost/api/admin/feedback?status=new&type=bug&limit=10"));
    expect(res.status).toBe(200);
    expect(listSpy).toHaveBeenCalledWith({ status: "new", type: "bug", limit: 10 });

    listSpy.mockResolvedValueOnce({ available: false, rows: [], total: 0 });
    const bad = await GET(new Request("http://localhost/api/admin/feedback"));
    expect(bad.status).toBe(503);
    expect((await bad.json()).code).toBe("FEEDBACK_UNAVAILABLE");
  });
});

describe("PATCH 状态更新", () => {
  const ROW = {
    id: "7f9c24e8-3b21-4c5a-9d0e-6a8b1c2d3e4f",
    userId: "user-1",
    type: "bug",
    content: "hello world",
    rating: 4,
    module: "dashboard",
    status: "resolved",
    adminNote: "fixed",
    createdAt: "2026-06-01T00:00:00Z",
    updatedAt: "2026-06-02T00:00:00Z",
  };

  it("参数非法 → 400", async () => {
    let res = await PATCH(patchReq({ id: ROW.id, status: "done" }));
    expect(res.status).toBe(400);
    expect((await res.json()).code).toBe("INVALID_INPUT");
    res = await PATCH(patchReq({ id: ROW.id, status: "resolved", adminNote: "x".repeat(1001) }));
    expect(res.status).toBe(400);
    expect((await res.json()).code).toBe("NOTE_TOO_LONG");
    expect(updateSpy).not.toHaveBeenCalled();
  });

  it("成功更新并写审计日志（不记反馈正文）", async () => {
    updateSpy.mockResolvedValueOnce({ ok: true, row: ROW });
    const res = await PATCH(patchReq({ id: ROW.id, status: "resolved", adminNote: " fixed " }));
    expect(res.status).toBe(200);
    expect((await res.json()).data.id).toBe(ROW.id);
    expect(updateSpy).toHaveBeenCalledWith(ROW.id, { status: "resolved", adminNote: "fixed" });
    const logCalls = (console.info as unknown as { mock: { calls: unknown[][] } }).mock.calls;
    const logged = logCalls.map((c) => String(c[0])).join("\n");
    expect(logged).toContain("feedback_update");
    expect(logged).not.toContain("hello world");
  });

  it("不存在 → 404；不可用 → 503", async () => {
    updateSpy.mockResolvedValueOnce({ ok: false, reason: "not_found" });
    let res = await PATCH(patchReq({ id: ROW.id, status: "resolved" }));
    expect(res.status).toBe(404);
    expect((await res.json()).code).toBe("FEEDBACK_NOT_FOUND");

    updateSpy.mockResolvedValueOnce({ ok: false, reason: "unavailable" });
    res = await PATCH(patchReq({ id: ROW.id, status: "resolved" }));
    expect(res.status).toBe(503);
    expect((await res.json()).code).toBe("FEEDBACK_UNAVAILABLE");
  });
});

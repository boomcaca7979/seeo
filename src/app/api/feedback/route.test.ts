// ===== POST /api/feedback 路由测试 =====
import { describe, it, expect, vi, beforeEach } from "vitest";

const authState: {
  allowed: boolean;
  skip: boolean;
  user: { id: string } | null;
  identity: { tursoAvailable: boolean; tursoUserId: string | null };
} = {
  allowed: true,
  skip: false,
  user: { id: "auth-user-1" },
  identity: { tursoAvailable: true, tursoUserId: "turso-user-1" },
};

vi.mock("@/lib/auth", () => ({
  requireAuth: vi.fn(async () => ({
    allowed: authState.allowed,
    skip: authState.skip,
    user: authState.user,
    identity: {
      authUserId: "auth-user-1",
      legacyUserId: null,
      tursoUserId: authState.identity.tursoUserId,
      mappingStatus: authState.identity.tursoAvailable ? "native" : "unavailable",
      tursoAvailable: authState.identity.tursoAvailable,
    },
    plan: "free",
    subscriptionStatus: "inactive",
    limits: {},
  })),
}));

const rateState = { allowed: true };
vi.mock("@/lib/rate-limit", () => ({
  checkSlidingWindowRateLimit: vi.fn(() => ({
    allowed: rateState.allowed,
    remaining: rateState.allowed ? 9 : 0,
    retryAfterSeconds: rateState.allowed ? 0 : 30,
  })),
}));

const validateSpy = vi.fn();
const dupSpy = vi.fn();
const createSpy = vi.fn();
vi.mock("@/lib/feedback/service", () => ({
  validateFeedbackPayload: (...a: unknown[]) => validateSpy(...(a as [])),
  hasDuplicateRecentFeedback: (...a: unknown[]) => dupSpy(...(a as [])),
  createFeedback: (...a: unknown[]) => createSpy(...(a as [])),
}));

const reportSpy = vi.fn();
vi.mock("@/lib/observability/errors", () => ({
  resolveRequestId: () => "req-test-1234",
  errorBody: (error: string, code: string, requestId?: string, extra?: Record<string, unknown>) => ({
    error,
    code,
    ...(requestId ? { requestId } : {}),
    ...(extra ?? {}),
  }),
  reportProductError: (...a: unknown[]) => reportSpy(...(a as [])),
}));

const eventSpy = vi.fn();
vi.mock("@/lib/analytics/product-events", () => ({
  recordFeedbackSubmitted: (...a: unknown[]) => eventSpy("feedback", ...(a as [])),
  recordAppActive: (...a: unknown[]) => eventSpy("active", ...(a as [])),
}));

import { POST } from "./route";

function req(body: unknown): Request {
  return new Request("http://localhost/api/feedback", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

beforeEach(() => {
  authState.allowed = true;
  authState.skip = false;
  authState.user = { id: "auth-user-1" };
  authState.identity = { tursoAvailable: true, tursoUserId: "turso-user-1" };
  rateState.allowed = true;
  validateSpy.mockReset();
  dupSpy.mockReset();
  createSpy.mockReset();
  reportSpy.mockReset();
  eventSpy.mockClear();
  validateSpy.mockResolvedValue({ ok: true, type: "bug", content: "hello world", rating: 4, module: "dashboard" });
  dupSpy.mockResolvedValue(false);
  createSpy.mockResolvedValue({ ok: true, row: { id: "fb-1", createdAt: "2026-06-01T00:00:00Z", status: "new" } });
  reportSpy.mockResolvedValue("req-test-1234");
});

describe("POST /api/feedback", () => {
  it("未登录 → 401 AUTH_REQUIRED", async () => {
    authState.allowed = false;
    authState.user = null;
    const res = await POST(req({ type: "bug", content: "hello world" }));
    expect(res.status).toBe(401);
    expect((await res.json()).code).toBe("AUTH_REQUIRED");
    expect(createSpy).not.toHaveBeenCalled();
  });

  it("演示模式 → 400 DEMO_MODE", async () => {
    authState.skip = true;
    const res = await POST(req({ type: "bug", content: "hello world" }));
    expect(res.status).toBe(400);
    expect((await res.json()).code).toBe("DEMO_MODE");
  });

  it("限流 → 429 RATE_LIMITED + Retry-After", async () => {
    rateState.allowed = false;
    const res = await POST(req({ type: "bug", content: "hello world" }));
    expect(res.status).toBe(429);
    expect(res.headers.get("retry-after")).toBe("30");
    expect((await res.json()).code).toBe("RATE_LIMITED");
  });

  it("非法 JSON/载荷 → 400 并带稳定 code", async () => {
    let res = await POST(req("not json"));
    expect(res.status).toBe(400);
    expect((await res.json()).code).toBe("INVALID_JSON");
    validateSpy.mockResolvedValueOnce({ ok: false, code: "CONTENT_TOO_SHORT", error: "过短" });
    res = await POST(req({ type: "bug", content: "hi" }));
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.code).toBe("CONTENT_TOO_SHORT");
    expect(body.error).toBe("过短");
    expect(body.requestId).toBe("req-test-1234");
  });

  it("10 分钟内相同内容 → 409 DUPLICATE_FEEDBACK，不写库", async () => {
    dupSpy.mockResolvedValueOnce(true);
    const res = await POST(req({ type: "bug", content: "hello world" }));
    expect(res.status).toBe(409);
    expect((await res.json()).code).toBe("DUPLICATE_FEEDBACK");
    expect(createSpy).not.toHaveBeenCalled();
  });

  it("写入失败 → 503 FEEDBACK_SUBMIT_FAILED 并上报错误与 requestId（不暴露原始错误）", async () => {
    createSpy.mockResolvedValueOnce({ ok: false, reason: "unavailable", message: "relation missing" });
    const res = await POST(req({ type: "bug", content: "hello world" }));
    expect(res.status).toBe(503);
    const body = await res.json();
    expect(body.code).toBe("FEEDBACK_SUBMIT_FAILED");
    expect(body.requestId).toBe("req-test-1234");
    expect(JSON.stringify(body)).not.toContain("relation missing");
    expect(reportSpy).toHaveBeenCalledTimes(1);
    expect(reportSpy.mock.calls[0][0]).toMatchObject({ code: "FEEDBACK_SUBMIT_FAILED" });
  });

  it("成功 → 201，按会话身份写入（忽略客户端 userId），并记 feedback_submitted/app_active 事件", async () => {
    const res = await POST(
      req({ type: "bug", content: "hello world", rating: 4, module: "dashboard", userId: "attacker" })
    );
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ data: { id: "fb-1", createdAt: "2026-06-01T00:00:00Z", status: "new" } });
    expect(createSpy).toHaveBeenCalledWith({
      userId: "auth-user-1",
      type: "bug",
      content: "hello world",
      rating: 4,
      module: "dashboard",
    });
    // 事件只带 type/module + feedback id，不带正文
    expect(eventSpy).toHaveBeenCalledWith("feedback", "turso-user-1", "fb-1", { type: "bug", module: "dashboard" });
    expect(eventSpy).toHaveBeenCalledWith("active", "turso-user-1");
    expect(JSON.stringify(eventSpy.mock.calls)).not.toContain("hello world");
  });

  it("身份解析不可用：反馈仍可写入，但不拿 authUserId 冒充 Turso 身份记事件", async () => {
    authState.identity = { tursoAvailable: false, tursoUserId: null };
    const res = await POST(req({ type: "bug", content: "hello world" }));
    expect(res.status).toBe(201);
    expect(eventSpy).not.toHaveBeenCalled();
  });
});

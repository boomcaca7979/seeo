// ===== POST /api/product/events 路由测试 =====
import { describe, it, expect, vi, beforeEach } from "vitest";

const authState = {
  allowed: true,
  skip: false,
  user: { id: "auth-user-1" } as { id: string } | null,
  tursoOk: true,
  tursoUserId: "turso-user-1" as string | null,
};
vi.mock("@/lib/auth", () => ({
  requireAuth: vi.fn(async () => ({
    allowed: authState.allowed,
    skip: authState.skip,
    user: authState.user,
    identity: {
      authUserId: "auth-user-1",
      legacyUserId: null,
      tursoUserId: authState.tursoUserId,
      mappingStatus: authState.tursoOk ? "native" : "unavailable",
      tursoAvailable: authState.tursoOk,
    },
    plan: "free",
    subscriptionStatus: "inactive",
    limits: {},
  })),
}));

const profileState: { createdAt: string | null } = { createdAt: "2026-06-01T08:00:00.000Z" };
vi.mock("@/lib/supabase/server", () => ({
  createServer: vi.fn(async () => ({
    from: () => ({
      select: () => ({
        eq: () => ({
          maybeSingle: async () => ({
            data: profileState.createdAt ? { created_at: profileState.createdAt } : null,
            error: null,
          }),
        }),
      }),
    }),
  })),
}));

const rateState = { allowed: true };
vi.mock("@/lib/rate-limit", () => ({
  checkSlidingWindowRateLimit: vi.fn(() => ({
    allowed: rateState.allowed,
    remaining: 0,
    retryAfterSeconds: rateState.allowed ? 0 : 60,
  })),
}));

const signupSpy = vi.fn();
const loginSpy = vi.fn();
const anonEventSpy = vi.fn();
const linkSpy = vi.fn();
vi.mock("@/lib/analytics/product-events", () => ({
  isClientProductEvent: (v: string) => v === "signup_completed" || v === "login_completed",
  isClientAnonymousProductEvent: (v: string) =>
    v === "homepage_viewed" || v === "free_audit_page_viewed" || v === "signup_cta_clicked",
  recordSignupCompleted: (...a: unknown[]) => signupSpy(...(a as [])),
  recordLoginCompleted: (...a: unknown[]) => loginSpy(...(a as [])),
  recordAnonymousProductEvent: (...a: unknown[]) => anonEventSpy(...(a as [])),
  linkAnonymousIdentityToAccount: (...a: unknown[]) => linkSpy(...(a as [])),
  utcDayKey: () => "2026-12-21",
}));

const anonState = {
  anonId: "anon:" + "a".repeat(64),
  setCookie: "seeo_anon_id=abc; Path=/; HttpOnly; SameSite=Lax; Max-Age=2592000" as string | null,
  existingAnonId: null as string | null,
};
const resolveAnonSpy = vi.fn(() => ({
  anonId: anonState.anonId,
  token: "abc",
  setCookie: anonState.setCookie,
}));
const readAnonSpy = vi.fn(() => anonState.existingAnonId);
vi.mock("@/lib/analytics/anonymous-identity", () => ({
  resolveAnonymousIdentity: (...a: unknown[]) => resolveAnonSpy(...(a as [])),
  readExistingAnonymousId: (...a: unknown[]) => readAnonSpy(...(a as [])),
  coarseDeviceClass: () => "desktop",
}));

const reportSpy = vi.fn();
vi.mock("@/lib/observability/errors", () => ({
  resolveRequestId: () => "req-pe-1234",
  errorBody: (error: string, code: string, requestId?: string, extra?: Record<string, unknown>) => ({
    error,
    code,
    ...(requestId ? { requestId } : {}),
    ...(extra ?? {}),
  }),
  reportProductError: (...a: unknown[]) => reportSpy(...(a as [])),
}));

import { POST } from "./route";

function req(body: unknown, headers?: Record<string, string>): Request {
  return new Request("http://localhost/api/product/events", {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(headers ?? {}) },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  authState.allowed = true;
  authState.skip = false;
  authState.user = { id: "auth-user-1" };
  authState.tursoOk = true;
  authState.tursoUserId = "turso-user-1";
  profileState.createdAt = "2026-06-01T08:00:00.000Z";
  rateState.allowed = true;
  signupSpy.mockReset().mockResolvedValue(true);
  loginSpy.mockReset().mockResolvedValue(true);
  anonEventSpy.mockReset().mockResolvedValue(true);
  linkSpy.mockReset().mockResolvedValue(true);
  reportSpy.mockReset().mockResolvedValue("req-pe-1234");
  anonState.anonId = "anon:" + "a".repeat(64);
  anonState.setCookie = "seeo_anon_id=abc; Path=/; HttpOnly; SameSite=Lax; Max-Age=2592000";
  anonState.existingAnonId = null;
  resolveAnonSpy.mockClear();
  readAnonSpy.mockClear();
});

describe("POST /api/product/events", () => {
  it("仅客户端白名单事件可上报：其他事件 400 EVENT_NOT_ALLOWED 并记 PRODUCT_EVENT_INGEST_FAILED", async () => {
    const res = await POST(req({ type: "event", event: "project_created" }));
    expect(res.status).toBe(400);
    expect((await res.json()).code).toBe("EVENT_NOT_ALLOWED");
    expect(reportSpy).toHaveBeenCalledWith(
      expect.objectContaining({ code: "PRODUCT_EVENT_INGEST_FAILED" })
    );
    expect(signupSpy).not.toHaveBeenCalled();
  });

  it("未登录 → 401，不写任何事件", async () => {
    authState.allowed = false;
    authState.user = null;
    const res = await POST(req({ type: "event", event: "login_completed" }));
    expect(res.status).toBe(401);
    expect(loginSpy).not.toHaveBeenCalled();
  });

  it("signup_completed：用会话解析的 Turso 身份 + 服务端真实注册时间（忽略客户端 userId/occurredAt）", async () => {
    const res = await POST(
      req({ type: "event", event: "signup_completed", userId: "attacker", occurredAt: "1999-01-01" })
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, recorded: true });
    expect(signupSpy).toHaveBeenCalledWith("turso-user-1", new Date("2026-06-01T08:00:00.000Z"));
  });

  it("login_completed：调用 login_completed 幂等写入（不接收客户端时间）", async () => {
    const res = await POST(req({ type: "event", event: "login_completed" }));
    expect(res.status).toBe(200);
    expect(loginSpy).toHaveBeenCalledWith("turso-user-1");
    expect(signupSpy).not.toHaveBeenCalled();
  });

  it("profile.created_at 缺失或为未来时间时回退 null（由写入层取服务端当前时间）", async () => {
    profileState.createdAt = "2999-01-01T00:00:00.000Z";
    await POST(req({ type: "event", event: "signup_completed" }));
    expect(signupSpy).toHaveBeenCalledWith("turso-user-1", null);
  });

  it("客户端错误上报：仅接受 SIGNUP_FAILED / LOGIN_FAILED，其他 400", async () => {
    let res = await POST(req({ type: "error", code: "SIGNUP_FAILED", message: "should be ignored" }));
    expect(res.status).toBe(200);
    expect(reportSpy).toHaveBeenCalledWith(
      expect.objectContaining({ code: "SIGNUP_FAILED", meta: { source: "client_form" } })
    );
    // 不透传客户端 message
    expect(JSON.stringify(reportSpy.mock.calls)).not.toContain("should be ignored");

    res = await POST(req({ type: "error", code: "HACKED" }));
    expect(res.status).toBe(400);
    expect((await res.json()).code).toBe("INVALID_ERROR_CODE");
  });

  it("限流 → 429", async () => {
    rateState.allowed = false;
    const res = await POST(req({ type: "event", event: "login_completed" }));
    expect(res.status).toBe(429);
    expect(loginSpy).not.toHaveBeenCalled();
  });

  it("演示模式 → 200 recorded=false，不写事件", async () => {
    authState.skip = true;
    authState.user = null;
    const res = await POST(req({ type: "event", event: "login_completed" }));
    expect(res.status).toBe(200);
    expect((await res.json()).recorded).toBe(false);
    expect(loginSpy).not.toHaveBeenCalled();
  });

  it("未登录匿名事件：身份只取服务端匿名 Cookie（忽略请求体伪造身份），首次签发并回写 Cookie", async () => {
    authState.allowed = false;
    authState.user = null;
    const res = await POST(
      req(
        {
          type: "event",
          event: "homepage_viewed",
          locale: "zh",
          anonId: "anon:forged",
          anonymousId: "anon:forged",
          userId: "forged-user",
        },
        { "User-Agent": "Mozilla/5.0 (iPhone) Mobile" }
      )
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, recorded: true });
    expect(anonEventSpy).toHaveBeenCalledWith({
      event: "homepage_viewed",
      anonymousId: anonState.anonId,
      refId: "view:2026-12-21",
      props: { page: "home", locale: "zh", device: "desktop" },
    });
    expect(res.headers.get("set-cookie")).toContain("seeo_anon_id=abc");
    expect(signupSpy).not.toHaveBeenCalled();
  });

  it("匿名 CTA 点击：区分 placement，ref 按 UTC 日幂等", async () => {
    authState.allowed = false;
    authState.user = null;
    await POST(req({ type: "event", event: "signup_cta_clicked", placement: "export", locale: "en" }));
    expect(anonEventSpy).toHaveBeenCalledWith({
      event: "signup_cta_clicked",
      anonymousId: anonState.anonId,
      refId: "cta:2026-12-21",
      props: { page: "audit_report", locale: "en", device: "desktop", placement: "export" },
    });
  });

  it("已登录用户上报匿名事件：不写入匿名漏斗（recorded=false, reason=authenticated）", async () => {
    const res = await POST(req({ type: "event", event: "free_audit_page_viewed" }));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, recorded: false, reason: "authenticated" });
    expect(anonEventSpy).not.toHaveBeenCalled();
    expect(resolveAnonSpy).not.toHaveBeenCalled();
  });

  it("signup_completed 成功后关联当前浏览器匿名身份（服务端执行）；无匿名 Cookie 不关联、不生成", async () => {
    anonState.existingAnonId = "anon:" + "b".repeat(64);
    const res = await POST(req({ type: "event", event: "signup_completed" }));
    expect(res.status).toBe(200);
    expect(linkSpy).toHaveBeenCalledWith(anonState.existingAnonId, "turso-user-1");

    linkSpy.mockClear();
    anonState.existingAnonId = null;
    await POST(req({ type: "event", event: "signup_completed" }));
    expect(linkSpy).not.toHaveBeenCalled();
  });
});

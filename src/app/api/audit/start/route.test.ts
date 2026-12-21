// ===== POST /api/audit/start 匿名漏斗接线测试 =====
// 验证：匿名访客通过域名基础校验后记 free_audit_submitted；createAudit 成功后才记 audit_started；
// 匿名 Cookie 首次签发并回写到所有后续响应（含冷却 429）；runAudit 收到匿名分析身份以记
// audit_completed / audit_failed；登录用户不走匿名分支；非法域名不记任何事件。

import { describe, it, expect, vi, beforeEach } from "vitest";
import { createHash } from "node:crypto";

const afterCallbacks: Array<() => unknown> = [];
vi.mock("next/server", () => {
  class MockNextResponse {
    status: number;
    headers: Headers;
    private payload: unknown;
    constructor(payload: unknown, init?: { status?: number; headers?: Record<string, string> }) {
      this.status = init?.status ?? 200;
      this.headers = new Headers(init?.headers);
      this.payload = payload;
    }
    async json() {
      return this.payload;
    }
    static json(payload: unknown, init?: { status?: number; headers?: Record<string, string> }) {
      return new MockNextResponse(payload, init);
    }
  }
  return {
    NextResponse: MockNextResponse,
    after: (cb: () => unknown) => {
      afterCallbacks.push(cb);
    },
  };
});

const state = vi.hoisted(() => ({
  auth: {
    allowed: true,
    skip: false,
    user: null as { id: string } | null,
    plan: "free",
    limits: { audit_daily_limit: 3 },
  },
  guest: {
    ownerId: "guest:guest-token-1234",
    token: "guest-token-1234",
    setCookie: "seeo_guest_session=guest-token-1234; Path=/; HttpOnly; SameSite=Lax; Max-Age=86400",
  } as { ownerId: string; token: string; setCookie: string } | null,
  turso: { ok: true, userId: "turso-user-1234" },
  latest: null as Record<string, unknown> | null,
  project: null as { id: number } | null,
  createFails: false,
}));

const createAuditSpy = vi.fn();
const getLatestSpy = vi.fn();
const getProjectSpy = vi.fn();
const tryIncrementSpy = vi.fn();
const runAuditSpy = vi.fn();
const recordAuditStartedSpy = vi.fn();
const recordAppActiveSpy = vi.fn();
const recordAnonymousStartedSpy = vi.fn();
const recordAnonymousEventSpy = vi.fn();

vi.mock("@/lib/db", () => ({
  createAudit: (...a: unknown[]) => createAuditSpy(...(a as [])),
  getLatestAudit: (...a: unknown[]) => getLatestSpy(...(a as [])),
  getProjectByDomain: (...a: unknown[]) => getProjectSpy(...(a as [])),
  reapStaleRunningAudit: vi.fn(async () => state.latest),
  tryIncrementAuditDailyUsage: (...a: unknown[]) => tryIncrementSpy(...(a as [])),
}));

vi.mock("@/lib/auth", () => ({
  requireAuthAllowGuest: vi.fn(async () => state.auth),
  resolveGuestOwner: vi.fn(() => state.guest),
}));

vi.mock("@/lib/identity/require-turso", () => ({
  requireTursoIdentity: vi.fn(() => state.turso),
}));

vi.mock("@/lib/rate-limit", () => ({
  checkAuditRateLimit: vi.fn(() => ({ allowed: true, resetMs: 0 })),
  buildRateLimitKey: vi.fn(() => "rl-key"),
}));

vi.mock("@/lib/guards", () => {
  class FeatureNotAllowedError extends Error {}
  class PlanLimitError extends Error {}
  return {
    FeatureNotAllowedError,
    PlanLimitError,
    billingErrorToResponse: () => ({ status: 403, body: { error: "plan limit", code: "AUDIT_DAILY_LIMIT_REACHED" } }),
    requireFeature: vi.fn(async () => undefined),
  };
});

vi.mock("@/lib/audit", () => ({
  runAudit: (...a: unknown[]) => runAuditSpy(...(a as [])),
}));

vi.mock("@/lib/seo/audit-opportunity-trigger", () => ({
  autoScanOpportunitiesAfterAudit: vi.fn(async () => undefined),
}));

vi.mock("@/lib/analytics/product-events", () => ({
  recordAnonymousAuditStarted: (...a: unknown[]) => recordAnonymousStartedSpy(...(a as [])),
  recordAnonymousProductEvent: (...a: unknown[]) => recordAnonymousEventSpy(...(a as [])),
  recordAppActive: (...a: unknown[]) => recordAppActiveSpy(...(a as [])),
  recordAuditStarted: (...a: unknown[]) => recordAuditStartedSpy(...(a as [])),
  utcDayKey: () => "2026-12-21",
}));

vi.mock("@/lib/analytics/server", () => ({
  recordQuotaUsed: vi.fn(async () => undefined),
}));

vi.mock("@/lib/observability/errors", () => ({
  errorBody: (error: string, code: string, requestId?: string) => ({ error, code, requestId }),
  reportProductError: vi.fn(async () => "req-1"),
  resolveRequestId: () => "req-1",
}));

import { POST } from "./route";

function req(body: unknown, headers?: Record<string, string>): Request {
  return new Request("http://localhost/api/audit/start", {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(headers ?? {}) },
    body: JSON.stringify(body),
  });
}

const ANON_ID_RE = /^anon:[a-f0-9]{64}$/;

beforeEach(() => {
  afterCallbacks.length = 0;
  state.auth = {
    allowed: true,
    skip: false,
    user: null,
    plan: "free",
    limits: { audit_daily_limit: 3 },
  };
  state.guest = {
    ownerId: "guest:guest-token-1234",
    token: "guest-token-1234",
    setCookie: "seeo_guest_session=guest-token-1234; Path=/; HttpOnly; SameSite=Lax; Max-Age=86400",
  };
  state.turso = { ok: true, userId: "turso-user-1234" };
  state.latest = null;
  state.project = null;
  state.createFails = false;
  createAuditSpy.mockReset().mockImplementation(async () => {
    if (state.createFails) throw new Error("db down");
    return { id: 42, domain: "example.com", depth: "quick" };
  });
  getLatestSpy.mockReset().mockImplementation(async () => state.latest);
  getProjectSpy.mockReset().mockImplementation(async () => state.project);
  tryIncrementSpy.mockReset().mockResolvedValue({ ok: true, used: 1, limit: 3 });
  runAuditSpy.mockReset().mockResolvedValue({ status: "completed" });
  recordAuditStartedSpy.mockReset().mockResolvedValue(true);
  recordAppActiveSpy.mockReset().mockResolvedValue(true);
  recordAnonymousStartedSpy.mockReset().mockResolvedValue(true);
  recordAnonymousEventSpy.mockReset().mockResolvedValue(true);
});

describe("POST /api/audit/start", () => {
  it("匿名访客：域名校验通过记 free_audit_submitted；createAudit 成功后才记 audit_started；回写匿名 Cookie；runAudit 带匿名身份", async () => {
    const res = await POST(
      req(
        { domain: "example.com", depth: "quick" },
        { "x-forwarded-proto": "https", "user-agent": "Mozilla/5.0 (Macintosh)" }
      )
    );
    expect(res.status).toBe(200);
    expect((await res.json()).data.auditId).toBe(42);

    expect(recordAnonymousEventSpy).toHaveBeenCalledTimes(1);
    const submitted = recordAnonymousEventSpy.mock.calls[0][0] as {
      event: string;
      anonymousId: string;
      refId: string;
      props: Record<string, unknown>;
    };
    expect(submitted.event).toBe("free_audit_submitted");
    expect(submitted.anonymousId).toMatch(ANON_ID_RE);
    expect(submitted.refId).toBe("submit:2026-12-21");
    expect(submitted.props).toEqual({ depth: "quick", device: "desktop" });

    expect(recordAnonymousStartedSpy).toHaveBeenCalledWith(submitted.anonymousId, 42, {
      depth: "quick",
      projectId: null,
    });
    expect(recordAuditStartedSpy).toHaveBeenCalledWith("guest:guest-token-1234", 42, {
      depth: "quick",
      projectId: null,
    });

    const setCookie = res.headers.get("set-cookie") ?? "";
    expect(setCookie).toContain("seeo_anon_id=");
    expect(setCookie).toContain("HttpOnly");
    expect(setCookie).toContain("SameSite=Lax");
    expect(setCookie).toContain("Max-Age=2592000");
    expect(setCookie).toContain("Secure");
    expect(setCookie).toContain("seeo_guest_session=");

    // after() 中真实执行审计：把匿名分析身份传给 runAudit 以记录完成/失败事件
    expect(afterCallbacks).toHaveLength(1);
    await afterCallbacks[0]();
    expect(runAuditSpy).toHaveBeenCalledWith("guest:guest-token-1234", 42, "example.com", {
      depth: "quick",
      analyticsAnonId: submitted.anonymousId,
    });
  });

  it("已有合法匿名 Cookie：复用同一匿名身份，不重复签发", async () => {
    const token = "A".repeat(43);
    const expected = "anon:" + createHash("sha256").update(token, "utf8").digest("hex");
    const res = await POST(
      req({ domain: "example.com" }, { cookie: `seeo_anon_id=${token}` })
    );
    expect(res.status).toBe(200);
    expect(recordAnonymousEventSpy.mock.calls[0][0].anonymousId).toBe(expected);
    expect(recordAnonymousStartedSpy).toHaveBeenCalledWith(expected, 42, { depth: "quick", projectId: null });
    expect(res.headers.get("set-cookie") ?? "").not.toContain("seeo_anon_id=");
  });

  it("非法域名：400 INVALID_DOMAIN，不记任何匿名事件、不签发匿名 Cookie、不创建审计", async () => {
    const res = await POST(req({ domain: "not a domain!" }));
    expect(res.status).toBe(400);
    expect((await res.json()).code).toBe("INVALID_DOMAIN");
    expect(recordAnonymousEventSpy).not.toHaveBeenCalled();
    expect(recordAnonymousStartedSpy).not.toHaveBeenCalled();
    expect(createAuditSpy).not.toHaveBeenCalled();
    expect(res.headers.get("set-cookie")).toBeNull();
    expect(afterCallbacks).toHaveLength(0);
  });

  it("冷却拦截（429）：已记提交且新匿名 Cookie 仍回写到响应（不产生浏览器拿不到身份的事件）", async () => {
    state.latest = {
      id: 7,
      status: "completed",
      depth: "quick",
      started_at: new Date().toISOString().replace("T", " ").slice(0, 19),
    };
    const res = await POST(req({ domain: "example.com", depth: "quick" }));
    expect(res.status).toBe(429);
    expect((await res.json()).code).toBe("AUDIT_COOLDOWN");
    expect(recordAnonymousEventSpy).toHaveBeenCalledTimes(1);
    expect(recordAnonymousStartedSpy).not.toHaveBeenCalled();
    expect(createAuditSpy).not.toHaveBeenCalled();
    expect(res.headers.get("set-cookie") ?? "").toContain("seeo_anon_id=");
  });

  it("createAudit 失败：500 且不记 audit_started（只记 free_audit_submitted），匿名 Cookie 仍回写", async () => {
    state.createFails = true;
    const res = await POST(req({ domain: "example.com" }));
    expect(res.status).toBe(500);
    expect(recordAnonymousEventSpy).toHaveBeenCalledTimes(1);
    expect(recordAnonymousStartedSpy).not.toHaveBeenCalled();
    expect(res.headers.get("set-cookie") ?? "").toContain("seeo_anon_id=");
  });

  it("登录用户：不走匿名分支（不记匿名事件、不签发匿名 Cookie），runAudit 的 analyticsAnonId 为 null", async () => {
    state.auth = {
      allowed: true,
      skip: false,
      user: { id: "auth-user-1" },
      plan: "pro",
      limits: { audit_daily_limit: 20 },
    };
    state.guest = null;
    const res = await POST(req({ domain: "example.com" }));
    expect(res.status).toBe(200);
    expect(recordAnonymousEventSpy).not.toHaveBeenCalled();
    expect(recordAnonymousStartedSpy).not.toHaveBeenCalled();
    expect(recordAuditStartedSpy).toHaveBeenCalledWith("turso-user-1234", 42, {
      depth: "quick",
      projectId: null,
    });
    expect(res.headers.get("set-cookie") ?? "").not.toContain("seeo_anon_id=");
    await afterCallbacks[0]();
    expect(runAuditSpy).toHaveBeenCalledWith("turso-user-1234", 42, "example.com", {
      depth: "quick",
      analyticsAnonId: null,
    });
  });
});

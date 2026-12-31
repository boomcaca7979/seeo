// ===== R40 临时只读诊断接口测试（验证后随接口一并删除）=====
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const guardState: {
  ok: boolean;
  status?: number;
  code?: string;
  error?: string;
} = { ok: true };

vi.mock("@/lib/admin/auth", () => ({
  checkAdmin: vi.fn(async () =>
    guardState.ok
      ? { ok: true, identity: { userId: "owner-uuid", email: "owner@example.com" } }
      : {
          ok: false,
          status: guardState.status ?? 403,
          code: guardState.code ?? "NOT_AN_ADMIN",
          error: guardState.error ?? "denied",
        }
  ),
}));

import { GET } from "./route";

const LIVE_KEY = "creem_live_SUPERSECRET_KEY_9f8e7d";
const WEBHOOK_SECRET = "whsec_SUPERSECRET_WEBHOOK_123";
const LITE_ID = "prod_1lm34wwaIsim962h2ibpmx";
const PRO_ID = "prod_1uiX5hulyy4gpKIATnl1As";

function liteBody(overrides: Record<string, unknown> = {}) {
  return {
    id: LITE_ID,
    mode: "prod",
    object: "product",
    name: "SeeO Lite",
    description: "lite plan",
    price: 149,
    currency: "USD",
    billing_type: "recurring",
    billing_period: "every-month",
    status: "active",
    secret_field: "should-not-leak",
    ...overrides,
  };
}

function proBody(overrides: Record<string, unknown> = {}) {
  return {
    id: PRO_ID,
    mode: "prod",
    object: "product",
    name: "SeeO Pro",
    description: "pro plan",
    price: 449,
    currency: "USD",
    billing_type: "recurring",
    billing_period: "every-month",
    status: "active",
    ...overrides,
  };
}

const fetchMock = vi.fn();

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function okBoth() {
  fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.endsWith(LITE_ID)) return jsonResponse(liteBody());
    if (url.endsWith(PRO_ID)) return jsonResponse(proBody());
    return jsonResponse({ error: "unexpected" }, 500);
  });
}

beforeEach(() => {
  guardState.ok = true;
  guardState.status = undefined;
  guardState.code = undefined;
  guardState.error = undefined;
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
  vi.stubEnv("CREEM_API_KEY", LIVE_KEY);
  vi.stubEnv("CREEM_API_MODE", "live");
  vi.stubEnv("CREEM_WEBHOOK_SECRET", WEBHOOK_SECRET);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("R40 诊断接口 — 鉴权", () => {
  it("1. 未登录访问被拒绝（401）且不调用 Creem", async () => {
    guardState.ok = false;
    guardState.status = 401;
    guardState.code = "AUTH_REQUIRED";
    const res = await GET();
    expect(res.status).toBe(401);
    expect(await res.json()).toMatchObject({ code: "AUTH_REQUIRED" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("2. 非管理员访问被拒绝（403）且不调用 Creem", async () => {
    guardState.ok = false;
    guardState.status = 403;
    guardState.code = "NOT_AN_ADMIN";
    const res = await GET();
    expect(res.status).toBe(403);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("3. 管理员可访问并返回成功结果", async () => {
    okBoth();
    const res = await GET();
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.success).toBe(true);
    expect(body.mode).toBe("live");
    expect(body.apiAuthorized).toBe(true);
    expect(body.apiHost).toBe("api.creem.io");
    expect(body.liveModeConfirmed).toBe(true);
    expect(body.errorCode).toBeNull();
    expect(typeof body.checkedAt).toBe("string");
  });

  it("4. 未授权请求不会调用 Creem（ADMIN_NOT_CONFIGURED 503）", async () => {
    guardState.ok = false;
    guardState.status = 503;
    guardState.code = "ADMIN_NOT_CONFIGURED";
    const res = await GET();
    expect(res.status).toBe(503);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("R40 诊断接口 — 配置与密钥保护", () => {
  it("5a. CREEM_API_KEY 缺失返回 CONFIG_ERROR 且不调用 Creem", async () => {
    vi.stubEnv("CREEM_API_KEY", "");
    const res = await GET();
    expect(res.status).toBe(503);
    const body = await res.json();
    expect(body.success).toBe(false);
    expect(body.errorCode).toBe("CONFIG_ERROR");
    expect(body.apiAuthorized).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("5b. CREEM_API_MODE 非 live 返回 CONFIG_ERROR，绝不回退 Test API", async () => {
    vi.stubEnv("CREEM_API_MODE", "test");
    const res = await GET();
    expect(res.status).toBe(503);
    const body = await res.json();
    expect(body.errorCode).toBe("CONFIG_ERROR");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("16a. 配置为 live 但使用 test 前缀 Key → WRONG_ENVIRONMENT，不调用 Creem", async () => {
    vi.stubEnv("CREEM_API_KEY", "creem_test_SOMETHING");
    const res = await GET();
    expect(res.status).toBe(502);
    const body = await res.json();
    expect(body.errorCode).toBe("WRONG_ENVIRONMENT");
    expect(body.apiAuthorized).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("6. API Key 不会出现在响应中", async () => {
    okBoth();
    const res = await GET();
    const text = await res.text();
    expect(text).not.toContain(LIVE_KEY);
    expect(text).not.toContain("SUPERSECRET");
  });

  it("7. API Key 不会出现在日志中", async () => {
    const spies = [
      vi.spyOn(console, "log").mockImplementation(() => {}),
      vi.spyOn(console, "warn").mockImplementation(() => {}),
      vi.spyOn(console, "error").mockImplementation(() => {}),
      vi.spyOn(console, "info").mockImplementation(() => {}),
      vi.spyOn(console, "debug").mockImplementation(() => {}),
    ];
    okBoth();
    await GET();
    fetchMock.mockImplementation(async () => {
      throw new Error(`boom ${LIVE_KEY}`);
    });
    await GET();
    const allArgs = spies.flatMap((s) => s.mock.calls.flat().map((x) => String(x)));
    expect(allArgs.join(" ")).not.toContain(LIVE_KEY);
    expect(allArgs.join(" ")).not.toContain("SUPERSECRET");
  });

  it("8. CREEM_WEBHOOK_SECRET 不会出现在响应中", async () => {
    okBoth();
    const res = await GET();
    const text = await res.text();
    expect(text).not.toContain(WEBHOOK_SECRET);
    expect(text).not.toContain("SUPERSECRET");
  });

  it("仅返回白名单字段，不透传未知字段", async () => {
    okBoth();
    const res = await GET();
    const body = await res.json();
    expect(body.products.lite.secret_field).toBeUndefined();
    expect(JSON.stringify(body)).not.toContain("should-not-leak");
  });
});

describe("R40 诊断接口 — 商品读取", () => {
  it("9. Lite 商品读取成功且字段正确", async () => {
    okBoth();
    const res = await GET();
    const body = await res.json();
    expect(body.products.lite).toMatchObject({
      productId: LITE_ID,
      readable: true,
      name: "SeeO Lite",
      price: 149,
      currency: "USD",
      billingType: "recurring",
      billingPeriod: "every-month",
      mode: "prod",
      active: true,
    });
  });

  it("10. Pro 商品读取成功且字段正确", async () => {
    okBoth();
    const res = await GET();
    const body = await res.json();
    expect(body.products.pro).toMatchObject({
      productId: PRO_ID,
      readable: true,
      name: "SeeO Pro",
      price: 449,
      currency: "USD",
      billingType: "recurring",
      billingPeriod: "every-month",
      mode: "prod",
      active: true,
    });
  });

  it("只向 Production API Host 发起两次 GET /products/{id}", async () => {
    okBoth();
    await GET();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    for (const call of fetchMock.mock.calls) {
      const url = String(call[0]);
      const init = call[1] as RequestInit;
      expect(url.startsWith("https://api.creem.io/v1/products/")).toBe(true);
      expect(url).not.toContain("test-api");
      expect(init.method).toBe("GET");
      expect((init.headers as Record<string, string>)["x-api-key"]).toBe(LIVE_KEY);
    }
  });
});

describe("R40 诊断接口 — 错误分类", () => {
  function mockStatus(status: number, body: unknown = {}) {
    fetchMock.mockImplementation(async () => jsonResponse(body, status));
  }

  it("11. 401 → AUTHENTICATION_FAILED", async () => {
    mockStatus(401, { error: "unauthorized" });
    const res = await GET();
    expect(res.status).toBe(502);
    const body = await res.json();
    expect(body.errorCode).toBe("AUTHENTICATION_FAILED");
    expect(body.apiAuthorized).toBe(false);
    expect(body.success).toBe(false);
  });

  it("12. 403 → PERMISSION_DENIED", async () => {
    mockStatus(403, { error: "forbidden" });
    const res = await GET();
    expect(res.status).toBe(502);
    const body = await res.json();
    expect(body.errorCode).toBe("PERMISSION_DENIED");
    expect(body.apiAuthorized).toBe(false);
  });

  it("13a. 404 → PRODUCT_NOT_FOUND", async () => {
    mockStatus(404, { error: "Product not found" });
    const res = await GET();
    expect(res.status).toBe(404);
    const body = await res.json();
    expect(body.errorCode).toBe("PRODUCT_NOT_FOUND");
  });

  it("13b. 404 且响应指示 endpoint 错误 → ENDPOINT_ERROR", async () => {
    mockStatus(404, { code: "endpoint_not_found" });
    const res = await GET();
    const body = await res.json();
    expect(body.errorCode).toBe("ENDPOINT_ERROR");
  });

  it("14. 429 → RATE_LIMITED", async () => {
    mockStatus(429, { error: "rate limited" });
    const res = await GET();
    expect(res.status).toBe(429);
    const body = await res.json();
    expect(body.errorCode).toBe("RATE_LIMITED");
  });

  it("15. 超时 → NETWORK_TIMEOUT（504）", async () => {
    fetchMock.mockImplementation(async () => {
      const err = new Error("timed out");
      err.name = "TimeoutError";
      throw err;
    });
    const res = await GET();
    expect(res.status).toBe(504);
    const body = await res.json();
    expect(body.errorCode).toBe("NETWORK_TIMEOUT");
    expect(body.apiAuthorized).toBe(false);
  });

  it("5xx → CREEM_SERVER_ERROR", async () => {
    mockStatus(500, { error: "server" });
    const res = await GET();
    expect(res.status).toBe(502);
    const body = await res.json();
    expect(body.errorCode).toBe("CREEM_SERVER_ERROR");
  });

  it("16b. API 返回 mode=test → WRONG_ENVIRONMENT", async () => {
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith(LITE_ID)) return jsonResponse(liteBody({ mode: "test" }));
      return jsonResponse(proBody());
    });
    const res = await GET();
    expect(res.status).toBe(502);
    const body = await res.json();
    expect(body.errorCode).toBe("WRONG_ENVIRONMENT");
    expect(body.liveModeConfirmed).toBe(false);
    expect(body.success).toBe(false);
    expect(body.products.lite.mode).toBe("test");
  });

  it("17. 商品价格与预期不一致 → PRODUCT_CONFIGURATION_MISMATCH", async () => {
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith(LITE_ID)) return jsonResponse(liteBody({ price: 199 }));
      return jsonResponse(proBody());
    });
    const res = await GET();
    expect(res.status).toBe(502);
    const body = await res.json();
    expect(body.errorCode).toBe("PRODUCT_CONFIGURATION_MISMATCH");
    expect(body.success).toBe(false);
    expect(body.liveModeConfirmed).toBe(false);
    expect(body.products.lite.price).toBe(199);
  });

  it("两个商品读取不一致 → PARTIAL_FAILURE", async () => {
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith(LITE_ID)) return jsonResponse(liteBody());
      return jsonResponse({ error: "server" }, 500);
    });
    const res = await GET();
    expect(res.status).toBe(502);
    const body = await res.json();
    expect(body.errorCode).toBe("PARTIAL_FAILURE");
    expect(body.products.lite.readable).toBe(true);
    expect(body.products.pro.readable).toBe(false);
    expect(body.success).toBe(false);
  });

  it("响应商品 id 与请求不一致 → ENDPOINT_ERROR", async () => {
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith(LITE_ID)) return jsonResponse(liteBody({ id: "prod_other" }));
      return jsonResponse(proBody());
    });
    const res = await GET();
    const body = await res.json();
    expect(body.errorCode).toBe("PARTIAL_FAILURE");
    expect(body.products.lite.errorCode).toBe("ENDPOINT_ERROR");
    expect(body.products.lite.readable).toBe(false);
  });
});

describe("R40 诊断接口 — 无副作用与缓存", () => {
  it("18. 不引入/调用任何数据库模块，无数据库写入", async () => {
    const root = process.cwd();
    const routeSrc = readFileSync(
      join(root, "src/app/api/admin/creem/diagnostics/route.ts"),
      "utf8"
    );
    const libSrc = readFileSync(join(root, "src/lib/creem/diagnostics.ts"), "utf8");
    for (const src of [routeSrc, libSrc]) {
      expect(src).not.toMatch(/@\/lib\/(supabase|db|turso|orders)/);
      expect(src).not.toMatch(/getAdminClient|createServer|execute\(/);
    }
    // 所有外部调用均为 api.creem.io 的只读 GET
    okBoth();
    await GET();
    for (const call of fetchMock.mock.calls) {
      expect((call[1] as RequestInit).method).toBe("GET");
    }
  });

  it("19. PAYMENTS_ENABLED 不会被读取修改，无支付/订单操作", async () => {
    vi.stubEnv("PAYMENTS_ENABLED", "false");
    okBoth();
    await GET();
    expect(process.env.PAYMENTS_ENABLED).toBe("false");
    for (const call of fetchMock.mock.calls) {
      const url = String(call[0]);
      expect(url).toContain("api.creem.io/v1/products/");
      expect(url).not.toContain("checkouts");
      expect(url).not.toContain("subscriptions");
      expect(url).not.toContain("customers");
    }
  });

  it("20. 响应不缓存（成功/失败/未授权均带 no-store 与 Pragma）", async () => {
    okBoth();
    const okRes = await GET();
    expect(okRes.headers.get("cache-control")).toBe("no-store, private, max-age=0");
    expect(okRes.headers.get("pragma")).toBe("no-cache");

    fetchMock.mockImplementation(async () => jsonResponse({}, 401));
    const errRes = await GET();
    expect(errRes.headers.get("cache-control")).toBe("no-store, private, max-age=0");
    expect(errRes.headers.get("pragma")).toBe("no-cache");

    guardState.ok = false;
    guardState.status = 401;
    const denied = await GET();
    expect(denied.headers.get("cache-control")).toBe("no-store, private, max-age=0");
    expect(denied.headers.get("pragma")).toBe("no-cache");
  });
});

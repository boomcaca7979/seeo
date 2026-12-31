// ===== POST /api/billing/portal 测试 =====
// 安全契约：
//   - 未登录 → 401（不泄露任何账单信息）
//   - 只能访问本人账户：customer_id 由服务端按登录用户解析；请求体伪造 customer_id 一律无效
//   - 无 Creem 客户映射 → 404 NO_BILLING_ACCOUNT（不用邮箱查询他人账单）
//   - Creem API Key 只在服务端使用；Portal 链接 no-store，不持久化

import { describe, it, expect, vi, beforeEach } from "vitest";

const h = vi.hoisted(() => ({
  requireAuthMock: vi.fn(),
  resolveMock: vi.fn(),
  getConfigMock: vi.fn(),
  generateLinkMock: vi.fn(),
  CreemApiError: class CreemApiError extends Error {
    status: number;
    constructor(message: string, status: number) {
      super(message);
      this.status = status;
    }
  },
}));

vi.mock("@/lib/auth", () => ({ requireAuth: h.requireAuthMock }));
vi.mock("@/lib/creem/customer", () => ({ resolveCreemCustomerIdForUser: h.resolveMock }));
vi.mock("@/lib/creem/config", () => ({ getCreemConfig: h.getConfigMock }));
vi.mock("@/lib/creem/client", () => ({
  generateCreemCustomerPortalLink: h.generateLinkMock,
  CreemApiError: h.CreemApiError,
}));

import { POST } from "./route";

function req(body?: unknown): Request {
  return new Request("https://www.seeo.asia/api/billing/portal", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  h.requireAuthMock.mockResolvedValue({
    allowed: true,
    user: { id: "user-1" },
    skip: false,
  });
  h.resolveMock.mockResolvedValue({ kind: "found", customerId: "cust_own_123", source: "snapshot" });
  h.getConfigMock.mockReturnValue({
    apiKey: "creem_secret_key",
    apiBase: "https://api.creem.io/v1",
    mode: "live",
  });
  h.generateLinkMock.mockResolvedValue("https://creem.io/my-orders/login/abc123");
});

describe("POST /api/billing/portal", () => {
  it("未登录 → 401，不调用客户查询与 Creem API", async () => {
    h.requireAuthMock.mockResolvedValue({ allowed: false, user: null, skip: false });
    const res = await POST(req());
    expect(res.status).toBe(401);
    expect(h.resolveMock).not.toHaveBeenCalled();
    expect(h.generateLinkMock).not.toHaveBeenCalled();
  });

  it("演示模式/无真实用户（allowed=true, user=null）→ 401", async () => {
    h.requireAuthMock.mockResolvedValue({ allowed: true, user: null, skip: true });
    const res = await POST(req());
    expect(res.status).toBe(401);
    expect(h.generateLinkMock).not.toHaveBeenCalled();
  });

  it("已登录 → 使用服务端解析的本人 customerId 生成链接，响应 no-store", async () => {
    const res = await POST(req({ customer_id: "cust_attacker_999" }));
    expect(res.status).toBe(200);
    // 关键：只传本人 customerId，客户端伪造的 customer_id 绝不进入 Creem 调用
    expect(h.resolveMock).toHaveBeenCalledWith("user-1");
    expect(h.generateLinkMock).toHaveBeenCalledTimes(1);
    expect(h.generateLinkMock).toHaveBeenCalledWith(
      expect.objectContaining({ apiBase: "https://api.creem.io/v1" }),
      "cust_own_123"
    );
    expect(h.generateLinkMock).not.toHaveBeenCalledWith(expect.anything(), "cust_attacker_999");
    const json = (await res.json()) as { data: { url: string } };
    expect(json.data.url).toBe("https://creem.io/my-orders/login/abc123");
    expect(res.headers.get("cache-control")).toContain("no-store");
    // API Key 绝不下发给浏览器
    const text = JSON.stringify(json);
    expect(text).not.toContain("creem_secret_key");
  });

  it("伪造 customer_id 但没有本人 Creem 账户 → 404 NO_BILLING_ACCOUNT，绝不调用 Creem", async () => {
    h.resolveMock.mockResolvedValue({ kind: "none" });
    const res = await POST(req({ customer_id: "cust_victim_001" }));
    expect(res.status).toBe(404);
    const json = (await res.json()) as { code: string };
    expect(json.code).toBe("NO_BILLING_ACCOUNT");
    expect(h.generateLinkMock).not.toHaveBeenCalled();
  });

  it("客户映射查询故障 → 503 CUSTOMER_LOOKUP_FAILED（不误报无账户）", async () => {
    h.resolveMock.mockResolvedValue({ kind: "failure", reason: "db down" });
    const res = await POST(req());
    expect(res.status).toBe(503);
    const json = (await res.json()) as { code: string };
    expect(json.code).toBe("CUSTOMER_LOOKUP_FAILED");
  });

  it("Creem 配置缺失 → 503 PAYMENT_NOT_CONFIGURED", async () => {
    h.getConfigMock.mockReturnValue(null);
    const res = await POST(req());
    expect(res.status).toBe(503);
    const json = (await res.json()) as { code: string };
    expect(json.code).toBe("PAYMENT_NOT_CONFIGURED");
  });

  it("Creem 上游失败 → 502 PORTAL_LINK_FAILED，不泄露上游细节", async () => {
    h.generateLinkMock.mockRejectedValue(new h.CreemApiError("upstream 500 secret detail", 500));
    const res = await POST(req());
    expect(res.status).toBe(502);
    const json = (await res.json()) as { code: string; error: string };
    expect(json.code).toBe("PORTAL_LINK_FAILED");
    expect(json.error).not.toContain("secret detail");
  });
});

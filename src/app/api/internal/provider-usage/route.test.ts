// ===== 内部 Provider 用量统计端点鉴权与参数测试 =====
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const summaryMock = vi.fn();

vi.mock("@/lib/observability/provider-usage", () => ({
  getProviderUsageSummary: (...args: unknown[]) => summaryMock(...args),
  PROVIDER_PRICES: {
    serpapi: { unit: "request", unitPriceUsd: null, status: "unknown", note: "n" },
    dataforseo: { unit: "task", unitPriceUsd: null, status: "unknown", note: "n" },
    resend: { unit: "email", unitPriceUsd: null, status: "unknown", note: "n" },
    creem: { unit: "api_call", unitPriceUsd: null, status: "unknown", note: "n" },
    "self-crawl": { unit: "request", unitPriceUsd: 0, status: "zero", note: "n" },
    "self-compute": { unit: "operation", unitPriceUsd: 0, status: "zero", note: "n" },
  },
}));

import { GET } from "./route";

beforeEach(() => {
  summaryMock.mockReset().mockImplementation(async (filter: unknown, groupBy: string) => ({
    filter,
    groupBy,
    totals: { events: 0 },
    rows: [],
    generatedAt: "2026-12-15T00:00:00.000Z",
  }));
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("GET /api/internal/provider-usage", () => {
  it("CRON_SECRET 未配置时 fail-closed 401（不返回任何统计）", async () => {
    vi.stubEnv("CRON_SECRET", "");
    const res = await GET(new Request("http://localhost/api/internal/provider-usage"));
    expect(res.status).toBe(401);
    expect(summaryMock).not.toHaveBeenCalled();
  });

  it("错误或缺失 Bearer 令牌返回 401", async () => {
    vi.stubEnv("CRON_SECRET", "test-cron-secret");
    const res1 = await GET(new Request("http://localhost/api/internal/provider-usage"));
    const res2 = await GET(
      new Request("http://localhost/api/internal/provider-usage", { headers: { authorization: "Bearer wrong" } })
    );
    expect(res1.status).toBe(401);
    expect(res2.status).toBe(401);
    expect(summaryMock).not.toHaveBeenCalled();
  });

  it("授权后按 groupBy 与过滤条件返回汇总", async () => {
    vi.stubEnv("CRON_SECRET", "test-cron-secret");
    const res = await GET(
      new Request(
        "http://localhost/api/internal/provider-usage?groupBy=month&from=2026-12-01&to=2026-12-31&userId=u1&provider=serpapi&module=serp",
        { headers: { authorization: "Bearer test-cron-secret" } }
      )
    );
    expect(res.status).toBe(200);
    expect(summaryMock).toHaveBeenCalledWith(
      { from: "2026-12-01", to: "2026-12-31", userId: "u1", provider: "serpapi", module: "serp" },
      "month"
    );
    const body = (await res.json()) as { data: { groupBy: string; unitPriceCatalog: Record<string, { status: string }> } };
    expect(body.data.groupBy).toBe("month");
    expect(body.data.unitPriceCatalog.serpapi.status).toBe("unknown");
  });

  it("非法 groupBy 回退为 provider，不抛 500", async () => {
    vi.stubEnv("CRON_SECRET", "test-cron-secret");
    const res = await GET(
      new Request("http://localhost/api/internal/provider-usage?groupBy=evil", {
        headers: { authorization: "Bearer test-cron-secret" },
      })
    );
    expect(res.status).toBe(200);
    expect(summaryMock).toHaveBeenCalledWith(
      { from: null, to: null, userId: null, provider: null, module: null },
      "provider"
    );
  });
});

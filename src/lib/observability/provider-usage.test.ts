// ===== Provider 用量与成本可观测性测试（隔离 SQLite 库，不触碰仓库 data/seeo.db）=====
// 覆盖：
//   1. 真实外部请求按 1 请求/任务记录，未知单价保持 unknown、不编造金额
//   2. DataForSEO：内部 quota 单位与真实 API task 分列，互不冒充
//   3. 缓存命中 / 未配置 / 配额拒绝 / 重复跳过 / 营销 hold / 本地模拟不冒充外部请求
//   4. 自有爬虫/计算零外部单价：已知成本 0，不落入 unknown
//   5. provider/module/user/day/month 分组、过滤与月度累计
//   6. 显式 cost override 才记 known
//   7. consumeQuota / refundQuota 真实扣减与回滚的观测记录（含月度拒绝回滚日度）
//   8. searchSerp 集成：首调记外部请求 + 配额消耗，二次命中缓存记 0 请求 cache_hit
//   9. 记录不包含密钥/Cookie/Token 等敏感内容（列结构与写入值均无）

import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from "vitest";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "seeo-provider-usage-"));

let usage: typeof import("./provider-usage");
let cache: typeof import("@/lib/seo/cache");
let serpService: typeof import("@/lib/seo/serp-service");
let dataforseo: typeof import("@/lib/seo/dataforseo");
let db: typeof import("@/lib/db");
let getAdapter: (typeof import("@/lib/db/migrations"))["getAdapter"];

const originalFetch = globalThis.fetch;

function utcStamp() {
  const now = new Date();
  const iso = now.toISOString();
  return { day: iso.slice(0, 10), month: iso.slice(0, 7) };
}

beforeAll(async () => {
  process.env.NEXT_PUBLIC_ENABLE_AUTH = "false";
  delete process.env.TURSO_DATABASE_URL;
  delete process.env.TURSO_AUTH_TOKEN;
  process.env.SEO_SQLITE_DB_PATH = path.join(tmpDir, "usage.db");
  process.env.SERPAPI_KEY = "test-serpapi-key";
  process.env.SERPAPI_ENABLED = "true";
  process.env.DATAFORSEO_LOGIN = "test-dfs-login";
  process.env.DATAFORSEO_PASSWORD = "test-dfs-password";
  vi.resetModules();
  db = await import("@/lib/db");
  ({ getAdapter } = await import("@/lib/db/migrations"));
  usage = await import("./provider-usage");
  cache = await import("@/lib/seo/cache");
  serpService = await import("@/lib/seo/serp-service");
  dataforseo = await import("@/lib/seo/dataforseo");
});

afterEach(() => {
  globalThis.fetch = originalFetch;
});

afterAll(async () => {
  try {
    db?.closeDb();
  } catch {
    // ignore
  }
  try {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  } catch {
    // ignore
  }
});

describe("Provider 用量记录与成本口径", () => {
  it("SerpApi 真实请求：1 次 HTTP=1 次外部请求，未知单价记 unknown 不自填金额", async () => {
    await usage.recordProviderUsage({
      provider: "serpapi",
      module: "serp",
      operation: "search",
      userId: "u-serp",
      requestId: "req-serp-1",
      outcome: "success",
      httpRequests: 1,
      externalTasks: 1,
      durationMs: 123,
    });
    const summary = await usage.getProviderUsageSummary({ userId: "u-serp" });
    expect(summary.totals.events).toBe(1);
    expect(summary.totals.httpRequests).toBe(1);
    expect(summary.totals.externalTasks).toBe(1);
    expect(summary.totals.successes).toBe(1);
    expect(summary.totals.knownCostUsd).toBe(0);
    expect(summary.totals.unknownCostEvents).toBe(1);
    expect(summary.rows[0]).toMatchObject({
      key: "serpapi",
      provider: "serpapi",
      events: 1,
      httpRequests: 1,
      externalTasks: 1,
    });

    const adapter = await getAdapter();
    const raw = (await adapter.get(
      "SELECT provider, unit_price_usd, cost_usd, cost_status, request_id FROM provider_usage_events WHERE user_id = ?",
      ["u-serp"]
    )) as Record<string, unknown>;
    expect(raw.provider).toBe("serpapi");
    expect(raw.unit_price_usd).toBeNull();
    expect(raw.cost_usd).toBeNull();
    expect(raw.cost_status).toBe("unknown");
    expect(raw.request_id).toBe("req-serp-1");
  });

  it("DataForSEO：真实 API task 数与内部 quota 单位分列（1 次外部 HTTP 可含多 task）", async () => {
    await usage.recordProviderUsage({
      provider: "dataforseo",
      module: "keyword-metrics",
      operation: "keyword_metrics",
      userId: "u-dfs",
      requestId: "req-dfs-1",
      outcome: "quota_consumed",
      httpRequests: 0,
      externalTasks: 0,
      quotaUnits: 1,
    });
    await usage.recordProviderUsage({
      provider: "dataforseo",
      module: "keyword-metrics",
      operation: "keyword_metrics",
      userId: "u-dfs",
      requestId: "req-dfs-1",
      outcome: "success",
      httpRequests: 1,
      externalTasks: 3,
    });
    const summary = await usage.getProviderUsageSummary({ userId: "u-dfs" });
    expect(summary.totals.httpRequests).toBe(1);
    expect(summary.totals.externalTasks).toBe(3);
    expect(summary.totals.quotaConsumedUnits).toBe(1);
    expect(summary.totals.quotaRefundedUnits).toBe(0);
    // 内部 quota 行不计外部成本未知事件，只有真实外呼行计入
    expect(summary.totals.unknownCostEvents).toBe(1);
  });

  it("缓存命中/未配置/配额拒绝/重复跳过/营销 hold/本地模拟：均为 0 外部请求", async () => {
    const shared = { provider: "serpapi" as const, module: "serp", userId: "u-zeroed", httpRequests: 0, externalTasks: 0 };
    await usage.recordProviderUsage({ ...shared, outcome: "cache_hit" });
    await usage.recordProviderUsage({ ...shared, outcome: "unconfigured" });
    await usage.recordProviderUsage({ ...shared, outcome: "quota_rejected" });
    await usage.recordProviderUsage({ ...shared, outcome: "skipped_duplicate" });
    await usage.recordProviderUsage({ ...shared, outcome: "skipped_marketing_hold" });
    await usage.recordProviderUsage({ ...shared, outcome: "local_simulated" });

    const summary = await usage.getProviderUsageSummary({ userId: "u-zeroed" });
    expect(summary.totals.events).toBe(6);
    expect(summary.totals.httpRequests).toBe(0);
    expect(summary.totals.externalTasks).toBe(0);
    expect(summary.totals.cacheHits).toBe(1);
    expect(summary.totals.unconfigured).toBe(1);
    expect(summary.totals.quotaRejected).toBe(1);
    expect(summary.totals.skippedDuplicates).toBe(1);
    expect(summary.totals.skippedMarketingHold).toBe(1);
    expect(summary.totals.localSimulated).toBe(1);
    // 零外部请求行不产生「未知外部成本」
    expect(summary.totals.unknownCostEvents).toBe(0);
    expect(summary.totals.knownCostUsd).toBe(0);
  });

  it("自有爬虫/计算：零外部单价记为 known 0，不冒充未知成本", async () => {
    await usage.recordProviderUsage({
      provider: "self-crawl",
      module: "crawl",
      operation: "status_check",
      userId: "u-self",
      outcome: "success",
      httpRequests: 1,
      externalTasks: 1,
    });
    const summary = await usage.getProviderUsageSummary({ userId: "u-self" });
    expect(summary.totals.knownCostUsd).toBe(0);
    expect(summary.totals.unknownCostEvents).toBe(0);
    const adapter = await getAdapter();
    const raw = (await adapter.get(
      "SELECT unit_price_usd, cost_usd, cost_status FROM provider_usage_events WHERE user_id = ?",
      ["u-self"]
    )) as Record<string, unknown>;
    expect(raw.unit_price_usd).toBe(0);
    expect(raw.cost_usd).toBe(0);
    expect(raw.cost_status).toBe("zero");
  });

  it("显式 cost override 才产生 known 成本；否则始终保持 unknown", async () => {
    await usage.recordProviderUsage({
      provider: "dataforseo",
      module: "test",
      operation: "override",
      userId: "u-override",
      outcome: "success",
      httpRequests: 1,
      externalTasks: 2,
      costUsd: 0.00042,
    });
    const summary = await usage.getProviderUsageSummary({ userId: "u-override" });
    expect(summary.totals.knownCostUsd).toBeCloseTo(0.00042, 8);
    expect(summary.totals.unknownCostEvents).toBe(0);
    const adapter = await getAdapter();
    const raw = (await adapter.get(
      "SELECT cost_status, cost_usd, unit_price_usd FROM provider_usage_events WHERE user_id = ?",
      ["u-override"]
    )) as Record<string, unknown>;
    expect(raw.cost_status).toBe("known");
    expect(raw.cost_usd).toBeCloseTo(0.00042, 8);
    // 显式覆写也不编造未核实的官方单价
    expect(raw.unit_price_usd).toBeNull();
  });

  it("分组与过滤：module/user/day/month 与 from/to 过滤", async () => {
    await usage.recordProviderUsage({
      provider: "resend", module: "email", operation: "send:welcome", userId: "u-group-a",
      outcome: "success", httpRequests: 1, externalTasks: 1,
    });
    await usage.recordProviderUsage({
      provider: "creem", module: "payment", operation: "create_checkout", userId: "u-group-b",
      outcome: "failure", httpRequests: 1, externalTasks: 1,
    });
    await usage.recordProviderUsage({
      provider: "resend", module: "email", operation: "send:welcome", userId: null,
      outcome: "unconfigured", httpRequests: 0, externalTasks: 0,
    });

    const byModule = await usage.getProviderUsageSummary({}, "module");
    const emailRow = byModule.rows.find((r) => r.key === "email");
    const paymentRow = byModule.rows.find((r) => r.key === "payment");
    expect(emailRow).toMatchObject({ events: 2, httpRequests: 1, successes: 1, unconfigured: 1 });
    expect(paymentRow).toMatchObject({ events: 1, failures: 1 });

    const byProvider = await usage.getProviderUsageSummary({ provider: "creem" });
    expect(byProvider.rows).toHaveLength(1);
    expect(byProvider.rows[0].key).toBe("creem");
    expect(byProvider.totals.quotaConsumedUnits).toBe(0);

    const byUser = await usage.getProviderUsageSummary({}, "user");
    expect(byUser.rows.some((r) => r.key === "u-group-a")).toBe(true);
    expect(byUser.rows.some((r) => r.key === "unattributed")).toBe(true);

    const { day, month } = utcStamp();
    const byDay = await usage.getProviderUsageSummary({ provider: "resend" }, "day");
    expect(byDay.rows.find((r) => r.key === day)?.events).toBeGreaterThanOrEqual(2);
    const byMonth = await usage.getProviderUsageSummary({ provider: "resend" }, "month");
    expect(byMonth.rows.find((r) => r.key === month)?.events).toBeGreaterThanOrEqual(2);

    expect((await usage.getProviderUsageSummary({ from: day, to: day }, "provider")).totals.events).toBeGreaterThan(0);
    expect((await usage.getProviderUsageSummary({ from: "2000-01-01", to: "2000-01-02" })).totals.events).toBe(0);
    expect((await usage.getProviderUsageSummary({ module: "email", userId: "u-group-b" })).totals.events).toBe(0);
  });

  it("记录不落密钥/请求体/Cookie：表结构仅含计数与归属列", async () => {
    const adapter = await getAdapter();
    const cols = (await adapter.query("PRAGMA table_info(provider_usage_events)")) as Array<{ name: string }>;
    const names = cols.map((c) => c.name);
    for (const forbidden of ["api_key", "cookie", "token", "secret", "payload", "request_body", "response_body", "html"]) {
      expect(names).not.toContain(forbidden);
    }
    expect(names).toEqual(expect.arrayContaining([
      "provider", "module", "operation", "user_id", "request_id", "outcome",
      "http_requests", "external_tasks", "quota_units", "unit_price_usd", "cost_usd", "cost_status",
    ]));
  });

  it("summarize 单价表：所有第三方 Provider 官方单价为 unknown，自有为零", () => {
    expect(usage.PROVIDER_PRICES.serpapi.unitPriceUsd).toBeNull();
    expect(usage.PROVIDER_PRICES.serpapi.status).toBe("unknown");
    expect(usage.PROVIDER_PRICES.dataforseo.unitPriceUsd).toBeNull();
    expect(usage.PROVIDER_PRICES.dataforseo.status).toBe("unknown");
    expect(usage.PROVIDER_PRICES.resend.unitPriceUsd).toBeNull();
    expect(usage.PROVIDER_PRICES.creem.unitPriceUsd).toBeNull();
    expect(usage.PROVIDER_PRICES["self-crawl"].status).toBe("zero");
    expect(usage.PROVIDER_PRICES["self-compute"].status).toBe("zero");
  });
});

describe("配额扣减与回滚的真实观测", () => {
  it("Free SerpApi 日度 3 次边界：第 4 次拒绝记录 quota_rejected 且不冒充外部请求", async () => {
    const userId = "u-quota-daily";
    for (let i = 0; i < 3; i++) {
      await cache.consumeQuota(userId, "serpapi", "free");
    }
    await expect(cache.consumeQuota(userId, "serpapi", "free")).rejects.toThrow();
    const summary = await usage.getProviderUsageSummary({ userId, provider: "serpapi" });
    expect(summary.totals.quotaConsumedUnits).toBe(3);
    expect(summary.totals.quotaRejected).toBe(1);
    expect(summary.totals.httpRequests).toBe(0);
    expect(summary.totals.externalTasks).toBe(0);
    // 日度用量停在 3（拒绝的那次未落库）
    const adapter = await getAdapter();
    const daily = (await adapter.get(
      "SELECT used FROM api_usage_daily_per_user WHERE user_id = ? AND api_type = 'serpapi'",
      [userId]
    )) as { used: number } | undefined;
    expect(daily?.used).toBe(3);
  });

  it("月度拒绝时回滚已预扣的日度额度，并记录 quota_rejected", async () => {
    const userId = "u-quota-month-rollback";
    for (let i = 0; i < 30; i++) {
      const r = await db.tryIncrementUserApiUsage(userId, "serpapi", cacheMonth(), 30);
      expect(r.ok).toBe(true);
    }
    await expect(cache.consumeQuota(userId, "serpapi", "free")).rejects.toThrow();
    const adapter = await getAdapter();
    const daily = (await adapter.get(
      "SELECT used FROM api_usage_daily_per_user WHERE user_id = ? AND api_type = 'serpapi'",
      [userId]
    )) as { used: number } | undefined;
    expect(daily?.used ?? 0).toBe(0);
    const summary = await usage.getProviderUsageSummary({ userId });
    expect(summary.totals.quotaConsumedUnits).toBe(0);
    expect(summary.totals.quotaRejected).toBe(1);
  });

  it("refundQuota 记录 quota_refunded 并真实回滚月度用量", async () => {
    const userId = "u-quota-refund";
    await cache.consumeQuota(userId, "serpapi", "free");
    await cache.refundQuota(userId, "serpapi", "free");
    const summary = await usage.getProviderUsageSummary({ userId });
    expect(summary.totals.quotaConsumedUnits).toBe(1);
    expect(summary.totals.quotaRefundedUnits).toBe(1);
    const adapter = await getAdapter();
    const monthly = (await adapter.get(
      "SELECT used FROM api_usage_per_user WHERE user_id = ? AND api_type = 'serpapi'",
      [userId]
    )) as { used: number } | undefined;
    expect(monthly?.used ?? 0).toBe(0);
  });
});

describe("searchSerp 集成：真实外呼 ≠ 缓存命中", () => {
  it("首调：1 次外部请求 + 1 quota；重复同参：缓存命中 0 请求；外部请求与配额共享 requestId", async () => {
    const userId = "u-serp-int";
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        search_information: { total_results: 1 },
        organic_results: [{ position: 1, title: "T", link: "https://example.com/a", snippet: "s" }],
      }),
    } as unknown as Response);
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const params = { keyword: "seeo observability", location: "中国", device: "PC" as const };
    const first = await serpService.searchSerp(userId, "free", params);
    expect(first.fromCache).toBe(false);
    const second = await serpService.searchSerp(userId, "free", params);
    expect(second.fromCache).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const summary = await usage.getProviderUsageSummary({ userId, provider: "serpapi" });
    expect(summary.totals.httpRequests).toBe(1);
    expect(summary.totals.externalTasks).toBe(1);
    expect(summary.totals.cacheHits).toBe(1);
    expect(summary.totals.quotaConsumedUnits).toBe(1);
    expect(summary.totals.unknownCostEvents).toBe(1);

    const adapter = await getAdapter();
    const rows = (await adapter.query(
      "SELECT outcome, http_requests, quota_units, request_id, module FROM provider_usage_events WHERE user_id = ? AND provider = 'serpapi' ORDER BY id",
      [userId]
    )) as Array<{ outcome: string; http_requests: number; quota_units: number; request_id: string | null; module: string }>;
    const quotaRow = rows.find((r) => r.outcome === "quota_consumed");
    const externalRow = rows.find((r) => r.outcome === "success");
    const cacheRow = rows.find((r) => r.outcome === "cache_hit");
    expect(quotaRow).toBeDefined();
    expect(externalRow).toBeDefined();
    expect(cacheRow).toBeDefined();
    expect(quotaRow!.http_requests).toBe(0);
    expect(externalRow!.http_requests).toBe(1);
    expect(externalRow!.quota_units).toBe(0);
    expect(cacheRow!.http_requests).toBe(0);
    expect(cacheRow!.quota_units).toBe(0);
    expect(quotaRow!.module).toBe("serp");
    expect(externalRow!.module).toBe("serp");
    // 同一次用户操作：配额行与外呼行共享 requestId
    expect(quotaRow!.request_id).toBeTruthy();
    expect(externalRow!.request_id).toBe(quotaRow!.request_id);
  });
});

describe("DataForSEO 客户端集成：外部 task 计数与内部 quota 分开", () => {
  it("fetchKeywordMetrics 双端点 2 次外部请求 vs 1 个内部 quota 单位", async () => {
    const userId = "u-dfs-int";
    const dfsResponse = (taskResult: unknown) =>
      ({
        ok: true,
        status: 200,
        text: async () =>
          JSON.stringify({
            status_code: 20000,
            status_message: "Ok.",
            tasks: [{ status_code: 20000, status_message: "Ok.", result: taskResult }],
          }),
      }) as Response;
    const fetchMock = vi.fn().mockImplementation(async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("search_volume")) {
        return dfsResponse([{ items: [{ keyword: "seeo", search_volume: 100, competition_index: 10, cpc: 0.5 }] }]);
      }
      return dfsResponse([{ items: [{ keyword: "seeo", keyword_difficulty: 12 }] }]);
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    await usage.withProviderContext(
      { userId, module: "keyword-metrics", operation: "keyword_metrics" },
      async () => {
        await cache.consumeQuota(userId, "dataforseo", "pro");
        await dataforseo.fetchKeywordMetrics(["seeo"], { location: "中国" });
      }
    );
    expect(fetchMock).toHaveBeenCalledTimes(2);

    const summary = await usage.getProviderUsageSummary({ userId, provider: "dataforseo" });
    expect(summary.totals.httpRequests).toBe(2);
    expect(summary.totals.externalTasks).toBe(2);
    expect(summary.totals.quotaConsumedUnits).toBe(1);
    expect(summary.totals.successes).toBe(2);
    expect(summary.totals.unknownCostEvents).toBe(2);
    // 内部 quota 行不是外部 task：http/external 均为 0
    const adapter = await getAdapter();
    const quotaRows = (await adapter.query(
      "SELECT http_requests, external_tasks, module FROM provider_usage_events WHERE user_id = ? AND outcome = 'quota_consumed'",
      [userId]
    )) as Array<{ http_requests: number; external_tasks: number; module: string }>;
    expect(quotaRows).toHaveLength(1);
    expect(quotaRows[0]).toMatchObject({ http_requests: 0, external_tasks: 0, module: "keyword-metrics" });
  });
});

function cacheMonth(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}

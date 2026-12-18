// ===== Provider 用量与成本可观测性（轻量内部账本）=====
//
// 目标：把「一次用户操作」与「实际外部 Provider 调用」分开记录，便于核算成本与排查放大。
// 记录粒度：
//   - 外部调用行（http_requests / external_tasks > 0）：由底层 HTTP 客户端在真实发出请求后写入
//   - 配额/缓存/拒绝/未配置行（http_requests = 0）：由服务层写入
//   - DataForSEO 的 external_tasks 与内部 quota_units 分开：quota_units 由 consumeQuota 单独记录
// 隐私/安全：
//   - 只写 provider / module / operation / userId / requestId / 计数 / 结果 / 耗时 / 成本状态
//   - 绝不记录 API key、Cookie、Token、请求体、响应体或完整 URL query
//   - 记录失败绝不抛出到业务流程（可观测性不能拖垮产品）
// 成本口径：
//   - 只有明确已知单价或自有零外部单价的 Provider 才写 cost_usd
//   - 未知单价一律 null + cost_status='unknown'，绝不编造金额
//   - self-crawl 仅表示无外部 API 单价（基础设施成本未分摊，报告中说明）

import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import { getAdapter } from "@/lib/db/migrations";

export type ProviderName =
  | "serpapi"
  | "dataforseo"
  | "resend"
  | "creem"
  | "self-crawl"
  | "self-compute";

export type UsageOutcome =
  | "success"
  | "failure"
  | "cache_hit"
  | "quota_rejected"
  | "quota_consumed"
  | "quota_refunded"
  | "unconfigured"
  | "skipped_duplicate"
  | "skipped_marketing_hold"
  | "local_simulated";

export interface ProviderContextInput {
  userId?: string | null;
  module: string;
  operation?: string;
  requestId?: string;
  /** 可选：仅用于调用方显式记录内部配额单位时使用 */
  meta?: never;
}

export interface ProviderContext extends ProviderContextInput {
  requestId: string;
}

const storage = new AsyncLocalStorage<ProviderContext>();

export function newProviderContext(input: ProviderContextInput): ProviderContext {
  return {
    userId: input.userId ?? null,
    module: input.module || "unknown",
    operation: input.operation,
    requestId: input.requestId ?? randomUUID(),
  };
}

/**
 * 在归属上下文内执行一次 Provider 操作。
 * 底层客户端通过 currentProviderContext() 读取 userId/module/requestId，
 * 使同一次操作产生的多条外部请求共享 requestId 并归属到用户与功能模块。
 */
export function withProviderContext<T>(input: ProviderContextInput, fn: () => Promise<T>): Promise<T> {
  const ctx = newProviderContext(input);
  return storage.run(ctx, fn);
}

export function currentProviderContext(): ProviderContext | undefined {
  return storage.getStore();
}

export type ProviderCostStatus = "known" | "unknown" | "zero";

export interface ProviderPriceInfo {
  /** 计价单位说明（仅用于报告/展示，不参与自动换算） */
  unit: string;
  unitPriceUsd: number | null;
  status: ProviderCostStatus;
  note: string;
}

/**
 * 官方单价登记表。未核实的单价必须保持 unknown（禁止填估算值）。
 * DataForSEO 代码注释中的 ~$0.10/task 只是历史注释，不是已核实官方价，因此这里仍为 unknown。
 */
export const PROVIDER_PRICES: Record<ProviderName, ProviderPriceInfo> = {
  serpapi: {
    unit: "request",
    unitPriceUsd: null,
    status: "unknown",
    note: "SerpApi 官方单价/免费额度未在仓库与本次核实，按未知处理",
  },
  dataforseo: {
    unit: "task",
    unitPriceUsd: null,
    status: "unknown",
    note: "DataForSEO 官方单价未核实（代码注释 ~$0.10/task 不作为官方单价）",
  },
  resend: {
    unit: "email",
    unitPriceUsd: null,
    status: "unknown",
    note: "Resend 套餐/官方单价未核实",
  },
  creem: {
    unit: "api_call",
    unitPriceUsd: null,
    status: "unknown",
    note: "Creem 按交易收费，费率未核实；仅记录 API 调用次数",
  },
  "self-crawl": {
    unit: "request",
    unitPriceUsd: 0,
    status: "zero",
    note: "自有爬虫无外部 API 单价；托管/带宽成本未分摊",
  },
  "self-compute": {
    unit: "operation",
    unitPriceUsd: 0,
    status: "zero",
    note: "自有计算无外部 API 单价；服务器成本未分摊",
  },
};

export interface ProviderUsageEventInput {
  provider: ProviderName;
  module?: string;
  operation?: string;
  userId?: string | null;
  requestId?: string | null;
  outcome: UsageOutcome;
  httpRequests?: number;
  externalTasks?: number;
  quotaUnits?: number;
  durationMs?: number | null;
  /** 显式覆写成本（一般不需要；仅在已知免费/已核实单价时使用） */
  costUsd?: number | null;
}

function safeInt(v: number | undefined): number {
  if (v === undefined || !Number.isFinite(v) || v < 0) return 0;
  return Math.round(v);
}

function resolveCost(
  provider: ProviderName,
  httpRequests: number,
  externalTasks: number,
  override?: number | null
): { unitPriceUsd: number | null; costUsd: number | null; costStatus: ProviderCostStatus } {
  const price = PROVIDER_PRICES[provider] ?? PROVIDER_PRICES["self-compute"];
  const isExternal = httpRequests > 0 || externalTasks > 0;
  if (override !== undefined && override !== null && Number.isFinite(override)) {
    return { unitPriceUsd: null, costUsd: Math.round(override * 1e6) / 1e6, costStatus: "known" };
  }
  if (!isExternal) {
    return { unitPriceUsd: price.unitPriceUsd, costUsd: 0, costStatus: price.status === "unknown" ? "zero" : price.status };
  }
  if (price.status === "zero") {
    return { unitPriceUsd: 0, costUsd: 0, costStatus: "zero" };
  }
  if (price.status === "known" && price.unitPriceUsd !== null) {
    const units = provider === "dataforseo" ? externalTasks || httpRequests : httpRequests;
    const cost = Math.round(price.unitPriceUsd * units * 1e6) / 1e6;
    return { unitPriceUsd: price.unitPriceUsd, costUsd: cost, costStatus: "known" };
  }
  return { unitPriceUsd: null, costUsd: null, costStatus: "unknown" };
}

/** 记录一条 Provider 用量事件。失败静默（可观测性不能阻断主流程）。 */
export async function recordProviderUsage(input: ProviderUsageEventInput): Promise<void> {
  try {
    const httpRequests = safeInt(input.httpRequests);
    const externalTasks = safeInt(input.externalTasks);
    const quotaUnits = safeInt(input.quotaUnits);
    const cost = resolveCost(input.provider, httpRequests, externalTasks, input.costUsd);
    const db = await getAdapter();
    await db.run(
      `INSERT INTO provider_usage_events
        (provider, module, operation, user_id, request_id, outcome,
         http_requests, external_tasks, quota_units, unit_price_usd, cost_usd, cost_status, duration_ms)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        input.provider,
        String(input.module ?? "unknown").slice(0, 80),
        String(input.operation ?? "").slice(0, 120),
        input.userId ? String(input.userId).slice(0, 120) : null,
        input.requestId ? String(input.requestId).slice(0, 80) : null,
        input.outcome,
        httpRequests,
        externalTasks,
        quotaUnits,
        cost.unitPriceUsd,
        cost.costUsd,
        cost.costStatus,
        typeof input.durationMs === "number" && Number.isFinite(input.durationMs)
          ? Math.max(0, Math.round(input.durationMs))
          : null,
      ]
    );
  } catch {
    // 观测层失败不影响业务；不打印可能含敏感上下文的错误
  }
}

export interface ProviderUsageFilter {
  from?: string | null; // YYYY-MM-DD（含）
  to?: string | null; // YYYY-MM-DD（含）
  userId?: string | null;
  provider?: string | null;
  module?: string | null;
}

export type ProviderUsageGroupBy = "provider" | "module" | "user" | "day" | "month";

export interface ProviderUsageAggregateRow {
  key: string;
  provider: string | null;
  module: string | null;
  userId: string | null;
  day: string | null;
  month: string | null;
  events: number;
  httpRequests: number;
  externalTasks: number;
  quotaConsumedUnits: number;
  quotaRefundedUnits: number;
  successes: number;
  failures: number;
  cacheHits: number;
  quotaRejected: number;
  unconfigured: number;
  skippedDuplicates: number;
  skippedMarketingHold: number;
  localSimulated: number;
  knownCostUsd: number;
  unknownCostEvents: number;
}

export interface ProviderUsageSummary {
  filter: ProviderUsageFilter;
  groupBy: ProviderUsageGroupBy;
  totals: ProviderUsageAggregateRow;
  rows: ProviderUsageAggregateRow[];
  generatedAt: string;
}

interface RawAggRow {
  grp?: string | null;
  provider?: string | null;
  module?: string | null;
  user_id?: string | null;
  day?: string | null;
  month?: string | null;
  events?: number;
  http_requests?: number;
  external_tasks?: number;
  quota_consumed_units?: number;
  quota_refunded_units?: number;
  successes?: number;
  failures?: number;
  cache_hits?: number;
  quota_rejected?: number;
  unconfigured?: number;
  skipped_duplicates?: number;
  skipped_marketing_hold?: number;
  local_simulated?: number;
  known_cost_usd?: number;
  unknown_cost_events?: number;
}

const GROUP_EXPR: Record<ProviderUsageGroupBy, { expr: string; keyExpr: string }> = {
  provider: { expr: "provider", keyExpr: "provider" },
  module: { expr: "module", keyExpr: "module" },
  user: { expr: "COALESCE(user_id, 'unattributed')", keyExpr: "COALESCE(user_id, 'unattributed')" },
  day: { expr: "date(created_at)", keyExpr: "date(created_at)" },
  month: { expr: "strftime('%Y-%m', created_at)", keyExpr: "strftime('%Y-%m', created_at)" },
};

const AGG_SELECT = `
  COUNT(*) AS events,
  COALESCE(SUM(http_requests), 0) AS http_requests,
  COALESCE(SUM(external_tasks), 0) AS external_tasks,
  COALESCE(SUM(CASE WHEN outcome = 'quota_consumed' THEN quota_units ELSE 0 END), 0) AS quota_consumed_units,
  COALESCE(SUM(CASE WHEN outcome = 'quota_refunded' THEN quota_units ELSE 0 END), 0) AS quota_refunded_units,
  COALESCE(SUM(CASE WHEN outcome = 'success' THEN 1 ELSE 0 END), 0) AS successes,
  COALESCE(SUM(CASE WHEN outcome = 'failure' THEN 1 ELSE 0 END), 0) AS failures,
  COALESCE(SUM(CASE WHEN outcome = 'cache_hit' THEN 1 ELSE 0 END), 0) AS cache_hits,
  COALESCE(SUM(CASE WHEN outcome = 'quota_rejected' THEN 1 ELSE 0 END), 0) AS quota_rejected,
  COALESCE(SUM(CASE WHEN outcome = 'unconfigured' THEN 1 ELSE 0 END), 0) AS unconfigured,
  COALESCE(SUM(CASE WHEN outcome = 'skipped_duplicate' THEN 1 ELSE 0 END), 0) AS skipped_duplicates,
  COALESCE(SUM(CASE WHEN outcome = 'skipped_marketing_hold' THEN 1 ELSE 0 END), 0) AS skipped_marketing_hold,
  COALESCE(SUM(CASE WHEN outcome = 'local_simulated' THEN 1 ELSE 0 END), 0) AS local_simulated,
  COALESCE(SUM(CASE WHEN cost_status = 'known' THEN COALESCE(cost_usd, 0) ELSE 0 END), 0) AS known_cost_usd,
  COALESCE(SUM(CASE WHEN cost_status = 'unknown' AND (http_requests > 0 OR external_tasks > 0) THEN 1 ELSE 0 END), 0) AS unknown_cost_events
`;

function mapAggRow(r: RawAggRow, groupBy: ProviderUsageGroupBy): ProviderUsageAggregateRow {
  return {
    key: String(r.grp ?? ""),
    provider: r.provider ?? (groupBy === "provider" ? String(r.grp ?? "") : null),
    module: r.module ?? (groupBy === "module" ? String(r.grp ?? "") : null),
    userId: r.user_id ?? (groupBy === "user" ? String(r.grp ?? "") : null),
    day: r.day ?? (groupBy === "day" ? String(r.grp ?? "") : null),
    month: r.month ?? (groupBy === "month" ? String(r.grp ?? "") : null),
    events: Number(r.events ?? 0),
    httpRequests: Number(r.http_requests ?? 0),
    externalTasks: Number(r.external_tasks ?? 0),
    quotaConsumedUnits: Number(r.quota_consumed_units ?? 0),
    quotaRefundedUnits: Number(r.quota_refunded_units ?? 0),
    successes: Number(r.successes ?? 0),
    failures: Number(r.failures ?? 0),
    cacheHits: Number(r.cache_hits ?? 0),
    quotaRejected: Number(r.quota_rejected ?? 0),
    unconfigured: Number(r.unconfigured ?? 0),
    skippedDuplicates: Number(r.skipped_duplicates ?? 0),
    skippedMarketingHold: Number(r.skipped_marketing_hold ?? 0),
    localSimulated: Number(r.local_simulated ?? 0),
    knownCostUsd: Math.round(Number(r.known_cost_usd ?? 0) * 1e6) / 1e6,
    unknownCostEvents: Number(r.unknown_cost_events ?? 0),
  };
}

function buildWhere(filter: ProviderUsageFilter): { sql: string; params: string[] } {
  const clauses: string[] = [];
  const params: string[] = [];
  if (filter.from) {
    clauses.push("created_at >= ?");
    params.push(`${filter.from} 00:00:00`);
  }
  if (filter.to) {
    clauses.push("created_at < date(?, '+1 day')");
    params.push(filter.to);
  }
  if (filter.userId) {
    clauses.push("user_id = ?");
    params.push(filter.userId);
  }
  if (filter.provider) {
    clauses.push("provider = ?");
    params.push(filter.provider);
  }
  if (filter.module) {
    clauses.push("module = ?");
    params.push(filter.module);
  }
  return { sql: clauses.length ? `WHERE ${clauses.join(" AND ")}` : "", params };
}

/**
 * 汇总 Provider 用量与成本。
 * - groupBy=provider/module/user/day/month 分组明细
 * - totals 始终返回同过滤条件下的总体聚合
 * - knownCostUsd 只累加 cost_status='known'（含自有零单价）；未知单价事件计入 unknownCostEvents
 */
export async function getProviderUsageSummary(
  filter: ProviderUsageFilter = {},
  groupBy: ProviderUsageGroupBy = "provider"
): Promise<ProviderUsageSummary> {
  const db = await getAdapter();
  const where = buildWhere(filter);
  const g = GROUP_EXPR[groupBy];

  // 固定附加 provider/module/user/day/month 列，便于明细行携带上下文
  const rows = (await db.query(
    `SELECT ${g.keyExpr} AS grp,
            MIN(provider) AS provider,
            MIN(module) AS module,
            MIN(user_id) AS user_id,
            date(created_at) AS day,
            strftime('%Y-%m', created_at) AS month,
            ${AGG_SELECT}
     FROM provider_usage_events
     ${where.sql}
     GROUP BY ${g.expr}
     ORDER BY events DESC, grp ASC`,
    where.params
  )) as RawAggRow[];

  const totalRow = (await db.get(
    `SELECT
       MIN(provider) AS provider,
       MIN(module) AS module,
       MIN(user_id) AS user_id,
       date(created_at) AS day,
       strftime('%Y-%m', created_at) AS month,
       ${AGG_SELECT}
     FROM provider_usage_events
     ${where.sql}`,
    where.params
  )) as RawAggRow | undefined;

  const totals = mapAggRow({ ...(totalRow ?? {}), grp: "total" }, groupBy);
  return {
    filter,
    groupBy,
    totals,
    rows: rows.map((r) => mapAggRow(r, groupBy)),
    generatedAt: new Date().toISOString(),
  };
}

// ===== R40 临时只读诊断（Creem Live API Key / Product 核验）=====
// 仅由临时路由 /api/admin/creem/diagnostics 调用，验证完成后随路由一并删除。
//
// 安全约束：
//   - 绝不向响应/错误信息/日志输出 API Key、Webhook Secret 或其任何片段
//   - 仅使用 Production Live Base URL（https://api.creem.io/v1），无 Test 回退
//   - 仅发起两次只读 GET /products/{id}；无数据库读写、无支付业务操作
//   - 只返回白名单字段，不透传 Creem 原始响应

import { CREEM_LIVE_API_BASE } from "./config";

export const DIAGNOSTIC_LITE_PRODUCT_ID = "prod_1lm34wwaIsim962h2ibpmx";
export const DIAGNOSTIC_PRO_PRODUCT_ID = "prod_1uiX5hulyy4gpKIATnl1As";
export const DIAGNOSTIC_API_HOST = "api.creem.io";
export const DIAGNOSTIC_TIMEOUT_MS = 8_000;

export type DiagnosticErrorCode =
  | "CONFIG_ERROR"
  | "AUTHENTICATION_FAILED"
  | "PERMISSION_DENIED"
  | "PRODUCT_NOT_FOUND"
  | "ENDPOINT_ERROR"
  | "RATE_LIMITED"
  | "CREEM_SERVER_ERROR"
  | "NETWORK_TIMEOUT"
  | "NETWORK_ERROR"
  | "PARTIAL_FAILURE"
  | "WRONG_ENVIRONMENT"
  | "PRODUCT_CONFIGURATION_MISMATCH";

export interface DiagnosticProduct {
  productId: string;
  readable: boolean;
  name: string | null;
  /** Creem 官方字段 price：整数，单位 cents（1000 = $10.00） */
  price: number | null;
  currency: string | null;
  billingType: string | null;
  billingPeriod: string | null;
  /** 来自 Creem 响应 mode 字段（test | prod | sandbox），缺失为 null */
  mode: string | null;
  /** 由 Creem 响应 status（active | archived）推导；缺失为 null */
  active: boolean | null;
  status: string | null;
  errorCode?: DiagnosticErrorCode;
}

export interface DiagnosticBody {
  success: boolean;
  mode: "live";
  apiAuthorized: boolean;
  apiHost: string;
  liveModeConfirmed: boolean;
  checkedAt: string;
  errorCode: DiagnosticErrorCode | null;
  products: {
    lite: DiagnosticProduct;
    pro: DiagnosticProduct;
  } | null;
}

export interface DiagnosticResult {
  httpStatus: number;
  body: DiagnosticBody;
}

interface ExpectedProduct {
  key: "lite" | "pro";
  id: string;
  price: number;
  currency: string;
  billingType: string;
  billingPeriod: string;
}

const EXPECTED: ExpectedProduct[] = [
  {
    key: "lite",
    id: DIAGNOSTIC_LITE_PRODUCT_ID,
    price: 149,
    currency: "USD",
    billingType: "recurring",
    billingPeriod: "every-month",
  },
  {
    key: "pro",
    id: DIAGNOSTIC_PRO_PRODUCT_ID,
    price: 449,
    currency: "USD",
    billingType: "recurring",
    billingPeriod: "every-month",
  },
];

type FetchOutcome =
  | { ok: true; json: Record<string, unknown> }
  | { ok: false; errorCode: DiagnosticErrorCode };

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function mapNotFoundBody(text: string): DiagnosticErrorCode {
  try {
    const parsed: unknown = JSON.parse(text);
    if (isRecord(parsed)) {
      const hint = [parsed.code, parsed.error, parsed.message]
        .filter((x): x is string => typeof x === "string")
        .join(" ")
        .toLowerCase();
      if (hint.includes("endpoint") || hint.includes("route")) return "ENDPOINT_ERROR";
    }
  } catch {
    // 忽略不可解析响应体（不输出原文）
  }
  return "PRODUCT_NOT_FOUND";
}

async function readProduct(
  fetchImpl: typeof fetch,
  apiKey: string,
  productId: string,
  timeoutMs: number
): Promise<FetchOutcome> {
  let res: Response;
  try {
    res = await fetchImpl(
      `${CREEM_LIVE_API_BASE}/products/${encodeURIComponent(productId)}`,
      {
        method: "GET",
        headers: { "x-api-key": apiKey, accept: "application/json" },
        cache: "no-store",
        signal: AbortSignal.timeout(timeoutMs),
      }
    );
  } catch (err) {
    const name = err instanceof Error ? err.name : "";
    if (name === "TimeoutError" || name === "AbortError") {
      return { ok: false, errorCode: "NETWORK_TIMEOUT" };
    }
    return { ok: false, errorCode: "NETWORK_ERROR" };
  }

  if (!res.ok) {
    if (res.status === 401) return { ok: false, errorCode: "AUTHENTICATION_FAILED" };
    if (res.status === 403) return { ok: false, errorCode: "PERMISSION_DENIED" };
    if (res.status === 404) {
      const text = await res.text().catch(() => "");
      return { ok: false, errorCode: mapNotFoundBody(text) };
    }
    if (res.status === 429) return { ok: false, errorCode: "RATE_LIMITED" };
    if (res.status >= 500) return { ok: false, errorCode: "CREEM_SERVER_ERROR" };
    return { ok: false, errorCode: "ENDPOINT_ERROR" };
  }

  const parsed: unknown = await res.json().catch(() => null);
  if (!isRecord(parsed)) return { ok: false, errorCode: "ENDPOINT_ERROR" };
  return { ok: true, json: parsed };
}

function toDiagnosticProduct(
  expected: ExpectedProduct,
  json: Record<string, unknown>
): { product: DiagnosticProduct; issue: DiagnosticErrorCode | null } {
  const mode = typeof json.mode === "string" ? json.mode : null;
  const status = typeof json.status === "string" ? json.status : null;
  const active = status === "active" ? true : status === "archived" ? false : null;
  const product: DiagnosticProduct = {
    productId: expected.id,
    readable: true,
    name: typeof json.name === "string" ? json.name : null,
    price: typeof json.price === "number" && Number.isFinite(json.price) ? json.price : null,
    currency: typeof json.currency === "string" ? json.currency : null,
    billingType: typeof json.billing_type === "string" ? json.billing_type : null,
    billingPeriod: typeof json.billing_period === "string" ? json.billing_period : null,
    mode,
    active,
    status,
  };

  if (typeof json.id !== "string" || json.id !== expected.id) {
    product.readable = false;
    product.errorCode = "ENDPOINT_ERROR";
    return { product, issue: "ENDPOINT_ERROR" };
  }
  if (mode !== "prod") {
    // 包括 mode=test/sandbox 或缺失：生产环境不应返回非 prod 商品
    product.errorCode = "WRONG_ENVIRONMENT";
    return { product, issue: "WRONG_ENVIRONMENT" };
  }
  const mismatch =
    product.price !== expected.price ||
    product.currency !== expected.currency ||
    product.billingType !== expected.billingType ||
    product.billingPeriod !== expected.billingPeriod ||
    product.active !== true;
  if (mismatch) {
    product.errorCode = "PRODUCT_CONFIGURATION_MISMATCH";
    return { product, issue: "PRODUCT_CONFIGURATION_MISMATCH" };
  }
  return { product, issue: null };
}

function failedProduct(productId: string, errorCode: DiagnosticErrorCode): DiagnosticProduct {
  return {
    productId,
    readable: false,
    name: null,
    price: null,
    currency: null,
    billingType: null,
    billingPeriod: null,
    mode: null,
    active: null,
    status: null,
    errorCode,
  };
}

function httpStatusFor(code: DiagnosticErrorCode | null): number {
  switch (code) {
    case null:
      return 200;
    case "CONFIG_ERROR":
      return 503;
    case "PRODUCT_NOT_FOUND":
      return 404;
    case "RATE_LIMITED":
      return 429;
    case "NETWORK_TIMEOUT":
      return 504;
    case "AUTHENTICATION_FAILED":
    case "PERMISSION_DENIED":
    case "ENDPOINT_ERROR":
    case "CREEM_SERVER_ERROR":
    case "NETWORK_ERROR":
    case "PARTIAL_FAILURE":
    case "WRONG_ENVIRONMENT":
    case "PRODUCT_CONFIGURATION_MISMATCH":
    default:
      return 502;
  }
}

// 汇总优先级：配置 > 鉴权 > 限流 > 超时/网络 > 5xx > 404/其他 > 环境 > 配置不匹配 > 部分失败
const ERROR_PRIORITY: DiagnosticErrorCode[] = [
  "CONFIG_ERROR",
  "AUTHENTICATION_FAILED",
  "PERMISSION_DENIED",
  "RATE_LIMITED",
  "NETWORK_TIMEOUT",
  "NETWORK_ERROR",
  "CREEM_SERVER_ERROR",
  "PRODUCT_NOT_FOUND",
  "ENDPOINT_ERROR",
  "WRONG_ENVIRONMENT",
  "PRODUCT_CONFIGURATION_MISMATCH",
  "PARTIAL_FAILURE",
];

function pickPrimary(codes: DiagnosticErrorCode[]): DiagnosticErrorCode | null {
  for (const c of ERROR_PRIORITY) if (codes.includes(c)) return c;
  return null;
}

export interface DiagnosticOptions {
  fetchImpl?: typeof fetch;
  now?: () => Date;
  env?: Record<string, string | undefined>;
  timeoutMs?: number;
}

export async function runCreemDiagnostics(
  opts: DiagnosticOptions = {}
): Promise<DiagnosticResult> {
  const env = opts.env ?? process.env;
  const fetchImpl = opts.fetchImpl ?? fetch;
  const now = opts.now ?? (() => new Date());
  const timeoutMs = opts.timeoutMs ?? DIAGNOSTIC_TIMEOUT_MS;
  const checkedAt = now().toISOString();

  const base = {
    mode: "live" as const,
    apiHost: DIAGNOSTIC_API_HOST,
    checkedAt,
    products: null,
  };

  const apiKey = (env.CREEM_API_KEY ?? "").trim();
  const apiMode = (env.CREEM_API_MODE ?? "").trim().toLowerCase();

  if (!apiKey || apiMode !== "live") {
    // 禁止 Test 回退：API Key 缺失或 CREEM_API_MODE 非 live 时直接配置错误
    return {
      httpStatus: httpStatusFor("CONFIG_ERROR"),
      body: {
        ...base,
        success: false,
        apiAuthorized: false,
        liveModeConfirmed: false,
        errorCode: "CONFIG_ERROR",
      },
    };
  }

  if (apiKey.startsWith("creem_test_")) {
    // 仅做内部环境判定，不回显任何 Key 内容
    return {
      httpStatus: httpStatusFor("WRONG_ENVIRONMENT"),
      body: {
        ...base,
        success: false,
        apiAuthorized: false,
        liveModeConfirmed: false,
        errorCode: "WRONG_ENVIRONMENT",
      },
    };
  }

  const outcomes = await Promise.all(
    EXPECTED.map((expected) => readProduct(fetchImpl, apiKey, expected.id, timeoutMs))
  );

  const products: { lite: DiagnosticProduct; pro: DiagnosticProduct } = {
    lite: failedProduct(DIAGNOSTIC_LITE_PRODUCT_ID, "ENDPOINT_ERROR"),
    pro: failedProduct(DIAGNOSTIC_PRO_PRODUCT_ID, "ENDPOINT_ERROR"),
  };
  const issues: DiagnosticErrorCode[] = [];

  EXPECTED.forEach((expected, i) => {
    const outcome = outcomes[i];
    if (!outcome.ok) {
      products[expected.key] = failedProduct(expected.id, outcome.errorCode);
      issues.push(outcome.errorCode);
      return;
    }
    const parsed = toDiagnosticProduct(expected, outcome.json);
    products[expected.key] = parsed.product;
    if (parsed.issue) issues.push(parsed.issue);
  });

  let primary = pickPrimary(issues);
  const anyReadable = products.lite.readable || products.pro.readable;
  // 一个商品可读、另一个不可读 → PARTIAL_FAILURE
  if (products.lite.readable !== products.pro.readable) primary = "PARTIAL_FAILURE";
  const bothOk = issues.length === 0;
  const liveModeConfirmed =
    bothOk && products.lite.mode === "prod" && products.pro.mode === "prod";

  return {
    httpStatus: httpStatusFor(primary),
    body: {
      ...base,
      success: bothOk,
      // 仅当至少一个商品读取成功（Key 被接受）时为 true
      apiAuthorized: anyReadable,
      liveModeConfirmed,
      errorCode: primary,
      products,
    },
  };
}

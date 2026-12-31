// ===== Creem HTTP client（官方 REST API，标准 fetch，无第三方 SDK 依赖）=====
// 仅实现当前业务需要的 Checkout 创建；金额由 Creem 产品定价决定，
// SeeO 不向 Creem 传金额，只记录自己的期望金额用于 webhook 校验。

import type { CreemConfig } from "./config";
import { recordProviderUsage } from "@/lib/observability/provider-usage";

export interface CreemCheckoutParams {
  /** Creem 产品 ID（服务端常量映射，非前端输入） */
  productId: string;
  /** 商户请求号：SeeO 的 out_trade_no（webhook 回传 request_id / metadata 匹配订单） */
  requestId: string;
  /** 支付成功后浏览器跳转地址（仅展示用，支付成功以 webhook 为准） */
  successUrl: string;
  /** 随 checkout 携带的 metadata（webhook 原样回传，用于订单匹配） */
  metadata?: Record<string, string>;
  /** 预填客户邮箱（可选） */
  customerEmail?: string;
}

export interface CreemCheckoutResult {
  /** checkout session id（ch_ 开头） */
  id: string;
  /** 跳转支付的 URL */
  checkoutUrl: string;
}

export class CreemApiError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly traceId?: string
  ) {
    super(message);
    this.name = "CreemApiError";
  }
}

/**
 * 创建 Creem Checkout Session
 * POST {apiBase}/checkouts，x-api-key 认证
 * 官方响应字段：{ id, checkout_url, product_id, status }
 */
export async function createCreemCheckout(
  config: CreemConfig,
  params: CreemCheckoutParams
): Promise<CreemCheckoutResult> {
  const body: Record<string, unknown> = {
    product_id: params.productId,
    request_id: params.requestId,
    success_url: params.successUrl,
  };
  if (params.metadata) body.metadata = params.metadata;
  if (params.customerEmail) {
    body.customer = { email: params.customerEmail };
  }

  let res: Response;
  const t0 = Date.now();
  const usageBase = {
    provider: "creem" as const,
    module: "payment",
    operation: "create_checkout",
    userId: (params.metadata?.user_id as string | undefined) ?? null,
    requestId: params.requestId ?? null,
    httpRequests: 1,
    externalTasks: 1,
  };
  try {
    res = await fetch(`${config.apiBase}/checkouts`, {
      method: "POST",
      headers: {
        "x-api-key": config.apiKey,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(15_000),
    });
  } catch (err) {
    await recordProviderUsage({ ...usageBase, outcome: "failure", durationMs: Date.now() - t0 });
    throw new CreemApiError(
      `Creem API 网络错误: ${err instanceof Error ? err.message : String(err)}`,
      0
    );
  }

  if (!res.ok) {
    await recordProviderUsage({ ...usageBase, outcome: "failure", durationMs: Date.now() - t0 });
    const text = await res.text().catch(() => "");
    throw new CreemApiError(
      `Creem API ${res.status}: ${text.slice(0, 500)}`,
      res.status
    );
  }

  const json = (await res.json().catch(() => null)) as {
    id?: string;
    checkout_url?: string;
  } | null;
  if (!json?.id || !json?.checkout_url) {
    await recordProviderUsage({ ...usageBase, outcome: "failure", durationMs: Date.now() - t0 });
    throw new CreemApiError("Creem API 响应缺少 id / checkout_url", res.status);
  }
  await recordProviderUsage({ ...usageBase, outcome: "success", durationMs: Date.now() - t0 });
  return { id: json.id, checkoutUrl: json.checkout_url };
}

/**
 * 生成 Creem Customer Portal 登录链接（官方 REST：POST /v1/customers/billing）。
 * 安全：customerId 只由服务端从可信数据库解析（绝不接受客户端传入）；
 * 返回的链接是短期登录链接，不得持久化/记录日志。
 */
export async function generateCreemCustomerPortalLink(
  config: CreemConfig,
  customerId: string
): Promise<string> {
  const trimmed = customerId.trim();
  if (!trimmed || !/^[A-Za-z0-9_-]+$/.test(trimmed)) {
    throw new CreemApiError("invalid customer id", 400);
  }
  let res: Response;
  try {
    res = await fetch(`${config.apiBase}/customers/billing`, {
      method: "POST",
      headers: {
        "x-api-key": config.apiKey,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ customer_id: trimmed }),
      signal: AbortSignal.timeout(15_000),
    });
  } catch (err) {
    throw new CreemApiError(
      `Creem API 网络错误: ${err instanceof Error ? err.message : String(err)}`,
      0
    );
  }
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new CreemApiError(`Creem API ${res.status}: ${text.slice(0, 300)}`, res.status);
  }
  const json = (await res.json().catch(() => null)) as {
    customer_portal_link?: string;
  } | null;
  if (!json?.customer_portal_link || !/^https:\/\//.test(json.customer_portal_link)) {
    throw new CreemApiError("Creem API 响应缺少 customer_portal_link", res.status);
  }
  return json.customer_portal_link;
}

export interface CreemCheckoutStatus {
  status: string;
  orderStatus?: string | null;
  orderId?: string | null;
  subscriptionId?: string | null;
}

function entityId(v: unknown): string | null {
  if (typeof v === "string" && v) return v;
  if (typeof v === "object" && v !== null) {
    const id = (v as { id?: unknown }).id;
    if (typeof id === "string" && id) return id;
  }
  return null;
}

function asPlainRecord(v: unknown): Record<string, unknown> | null {
  return typeof v === "object" && v !== null && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : null;
}

/**
 * Creem Checkout 明细（官方 GET /v1/checkouts?checkout_id=...，用于安全对账）。
 * 覆盖 pending 订单「渠道已付款但本地仍 pending」的核验：请求号/元数据、商品、金额、币种、
 * 客户、订阅与订单关联全部来自 Creem 渠道响应，不信任任何客户端字段。
 */
export interface CreemCheckoutRecord {
  id: string;
  mode: string | null;
  status: string;
  requestId: string | null;
  metadata: Record<string, unknown> | null;
  /** product 可能是 ID 字符串或展开对象 */
  productId: string | null;
  customerId: string | null;
  subscriptionId: string | null;
  order: {
    id: string | null;
    status: string | null;
    amount: number | null;
    amountPaid: number | null;
    currency: string | null;
    productId: string | null;
    customerId: string | null;
    transactionId: string | null;
  } | null;
}

export async function getCreemCheckout(
  config: CreemConfig,
  checkoutId: string
): Promise<CreemCheckoutRecord | null> {
  if (!checkoutId || !/^[A-Za-z0-9_~-]+$/.test(checkoutId)) return null;
  try {
    const res = await fetch(
      `${config.apiBase}/checkouts?checkout_id=${encodeURIComponent(checkoutId)}`,
      {
        method: "GET",
        headers: { "x-api-key": config.apiKey },
        signal: AbortSignal.timeout(15_000),
      }
    );
    if (!res.ok) return null;
    const json = (await res.json().catch(() => null)) as Record<string, unknown> | null;
    if (!json || typeof json.id !== "string" || typeof json.status !== "string") return null;
    const orderRaw = asPlainRecord(json.order);
    const order = orderRaw
      ? {
          id: typeof orderRaw.id === "string" ? orderRaw.id : null,
          status: typeof orderRaw.status === "string" ? orderRaw.status : null,
          amount: typeof orderRaw.amount === "number" ? orderRaw.amount : null,
          amountPaid: typeof orderRaw.amount_paid === "number" ? orderRaw.amount_paid : null,
          currency: typeof orderRaw.currency === "string" ? orderRaw.currency : null,
          productId: entityId(orderRaw.product),
          customerId: entityId(orderRaw.customer),
          transactionId: entityId(orderRaw.transaction),
        }
      : null;
    return {
      id: json.id,
      mode: typeof json.mode === "string" ? json.mode : null,
      status: json.status,
      requestId: typeof json.request_id === "string" ? json.request_id : null,
      metadata: asPlainRecord(json.metadata),
      productId: entityId(json.product),
      customerId: entityId(json.customer),
      subscriptionId: entityId(json.subscription),
      order,
    };
  } catch {
    return null;
  }
}

/**
 * 只读查询 Checkout 状态（简化视图；保留给既有调用方与测试）。
 * 返回 null 表示查询失败/不可判定（调用方必须保守处理，不清理订单）。
 */
export async function getCreemCheckoutStatus(
  config: CreemConfig,
  checkoutId: string
): Promise<CreemCheckoutStatus | null> {
  const details = await getCreemCheckout(config, checkoutId);
  if (!details) return null;
  return {
    status: details.status,
    orderStatus: details.order?.status ?? null,
    orderId: details.order?.id ?? null,
    subscriptionId: details.subscriptionId,
  };
}

export interface CreemSubscriptionRecord {
  id: string;
  status: string | null;
  productId: string | null;
  customerId: string | null;
  currentPeriodStart: string | null;
  currentPeriodEnd: string | null;
  lastTransactionId: string | null;
  metadata: Record<string, unknown> | null;
}

/**
 * 只读查询订阅明细（官方 GET /v1/subscriptions?subscription_id=...）。
 * 用于核验订阅归属商品并取得真实周期结束时间；失败返回 null（保守处理）。
 */
export async function getCreemSubscription(
  config: CreemConfig,
  subscriptionId: string
): Promise<CreemSubscriptionRecord | null> {
  if (!subscriptionId || !/^[A-Za-z0-9_~-]+$/.test(subscriptionId)) return null;
  try {
    const res = await fetch(
      `${config.apiBase}/subscriptions?subscription_id=${encodeURIComponent(subscriptionId)}`,
      {
        method: "GET",
        headers: { "x-api-key": config.apiKey },
        signal: AbortSignal.timeout(15_000),
      }
    );
    if (!res.ok) return null;
    const json = (await res.json().catch(() => null)) as Record<string, unknown> | null;
    if (!json || typeof json.id !== "string") return null;
    return {
      id: json.id,
      status: typeof json.status === "string" ? json.status : null,
      productId: entityId(json.product),
      customerId: entityId(json.customer),
      currentPeriodStart:
        typeof json.current_period_start_date === "string" ? json.current_period_start_date : null,
      currentPeriodEnd:
        typeof json.current_period_end_date === "string" ? json.current_period_end_date : null,
      lastTransactionId:
        typeof json.last_transaction_id === "string" ? json.last_transaction_id : null,
      metadata: asPlainRecord(json.metadata),
    };
  } catch {
    return null;
  }
}

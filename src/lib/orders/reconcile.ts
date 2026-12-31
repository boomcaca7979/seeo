// ===== Creem 支付对账（只读核验，不产生扣款/退款）=====
// 目标（R38.2）：
//   - 本地订单仍为 pending，但 Creem 侧可能已经完成付款（webhook 丢失/处理失败）。
//   - 不能只靠人工查库；也不能仅凭「Creem 显示 completed」就开通权益。
//   - 本模块用服务端 Creem API 重新查询 Checkout（+ 订阅）并逐项核验：
//       订单绑定（request_id / metadata.out_trade_no）、用户（metadata.user_id）、
//       商品（当前模式对应 Product ID）、金额与币种、客户、订阅关联与真实周期。
//     全部通过才返回 paid_verified，由调用方走同一个 completeOrder 幂等开通；
//     任一不通过返回 needs_review（不授予权益，进入管理员待处理列表）。
//   - 纯核验逻辑不写数据库，便于单测与审计。

import {
  getCreemProductIds,
  type CreemConfig,
} from "@/lib/creem/config";
import {
  getCreemCheckout,
  getCreemSubscription,
  type CreemCheckoutRecord,
  type CreemSubscriptionRecord,
} from "@/lib/creem/client";
import { getOrderCreemCheckoutId, type OrderRecord } from "./service";

export type CreemVerificationResult =
  | {
      kind: "paid_verified";
      checkoutId: string;
      tradeNo: string;
      apiTradeNo: string | null;
      periodEndIso?: string;
      customerId: string | null;
      subscriptionId: string | null;
    }
  | { kind: "not_paid"; checkoutStatus: string; orderStatus: string | null }
  | { kind: "expired" }
  | { kind: "needs_review"; reasons: string[] }
  | { kind: "unverified"; reason: string };

const SUBSCRIPTION_UNPAID_STATUSES = new Set(["unpaid"]);

function str(v: unknown): string | null {
  return typeof v === "string" && v.trim() ? v.trim() : null;
}

function metaUserId(metadata: Record<string, unknown> | null): string | null {
  if (!metadata) return null;
  return str(metadata.user_id) ?? str(metadata.userId);
}

/**
 * 纯核验（给定渠道对象，不触网）：任何绑定不一致都返回 needs_review。
 * 只有全部核验通过才会返回 paid_verified。
 */
export function verifyCheckoutEntities(args: {
  order: OrderRecord;
  config: CreemConfig;
  checkout: CreemCheckoutRecord;
  subscription: CreemSubscriptionRecord | null;
  now: Date;
}): CreemVerificationResult {
  const { order, config, checkout, subscription, now } = args;

  if (checkout.status === "expired") return { kind: "expired" };
  const orderStatus = checkout.order?.status ?? null;
  const channelPaid = checkout.status === "completed" || orderStatus === "paid";
  if (!channelPaid) {
    return { kind: "not_paid", checkoutStatus: checkout.status, orderStatus };
  }

  const reasons: string[] = [];

  // 1. 订单绑定：request_id（创建时=out_trade_no）或 metadata.out_trade_no / metadata.order_id
  const meta = checkout.metadata;
  const requestMatches = checkout.requestId === order.out_trade_no;
  const metaOutMatches = str(meta?.out_trade_no) === order.out_trade_no;
  const metaOrderIdMatches = str(meta?.order_id) === order.id;
  if (!requestMatches && !metaOutMatches && !metaOrderIdMatches) {
    reasons.push("order_binding_mismatch");
  }

  // 2. 用户绑定：metadata.user_id（创建时由服务端写入）；若存在必须与订单 user_id 一致
  const checkoutUser = metaUserId(meta);
  if (checkoutUser !== null && checkoutUser !== order.user_id) {
    reasons.push("user_binding_mismatch");
  }

  // 3. 商品 / 套餐：当前 API 模式下的 Product ID 必须与订单套餐一致
  const expectedProduct = getCreemProductIds(config.mode)[order.plan];
  if (!expectedProduct) {
    reasons.push("invalid_plan");
  }
  const checkoutProduct = checkout.order?.productId ?? checkout.productId;
  if (!checkoutProduct || (expectedProduct && checkoutProduct !== expectedProduct)) {
    reasons.push("product_mismatch");
  }

  // 4. 金额 / 币种：订单口径（商品币种的最小单位）
  const expectedCents = Math.round(Number(order.amount) * 100);
  const orderCurrency = (order.currency || "").trim().toUpperCase();
  if (!checkout.order || !checkout.order.id) {
    reasons.push("order_missing");
  }
  if (
    !checkout.order ||
    typeof checkout.order.amount !== "number" ||
    !Number.isFinite(checkout.order.amount) ||
    checkout.order.amount !== expectedCents
  ) {
    reasons.push("amount_mismatch");
  }
  if (!checkout.order?.currency || checkout.order.currency.toUpperCase() !== orderCurrency) {
    reasons.push("currency_mismatch");
  }

  // 5. 客户一致性：若订单已存 customerId，则渠道返回必须一致
  const orderCustomer = str(order.param ? safeCreemField(order, "customerId") : null);
  if (orderCustomer && checkout.customerId && orderCustomer !== checkout.customerId) {
    reasons.push("customer_mismatch");
  }

  // 6. 订阅：lite/pro 为订阅商品，必须能取得订阅及有效周期；custom 为一次性服务
  let periodEndIso: string | undefined;
  let apiTradeNo: string | null = checkout.order?.id ?? null;
  if (order.plan !== "custom") {
    if (!checkout.subscriptionId) {
      reasons.push("subscription_missing");
    } else {
      apiTradeNo = checkout.subscriptionId;
      if (!subscription) {
        if (reasons.length > 0) return { kind: "needs_review", reasons };
        return { kind: "unverified", reason: "subscription_lookup_failed" };
      }
      if (subscription.id !== checkout.subscriptionId) {
        reasons.push("subscription_mismatch");
      }
      if (expectedProduct && subscription.productId !== expectedProduct) {
        reasons.push("subscription_product_mismatch");
      }
      if (
        checkout.customerId &&
        subscription.customerId &&
        checkout.customerId !== subscription.customerId
      ) {
        reasons.push("subscription_customer_mismatch");
      }
      const subUser = metaUserId(subscription.metadata);
      if (subUser !== null && subUser !== order.user_id) {
        reasons.push("subscription_user_mismatch");
      }
      if (subscription.status && SUBSCRIPTION_UNPAID_STATUSES.has(subscription.status)) {
        reasons.push("subscription_unpaid");
      }
      const endMs = subscription.currentPeriodEnd
        ? Date.parse(subscription.currentPeriodEnd)
        : NaN;
      if (!Number.isFinite(endMs)) {
        reasons.push("subscription_period_missing");
      } else if (endMs <= now.getTime()) {
        reasons.push("subscription_period_expired");
      } else {
        periodEndIso = subscription.currentPeriodEnd ?? undefined;
      }
    }
  }

  if (reasons.length > 0) return { kind: "needs_review", reasons };

  return {
    kind: "paid_verified",
    checkoutId: checkout.id,
    tradeNo: checkout.order!.id!,
    apiTradeNo,
    ...(periodEndIso ? { periodEndIso } : {}),
    customerId: checkout.customerId,
    subscriptionId: checkout.subscriptionId,
  };
}

function safeCreemField(order: OrderRecord, key: string): string | null {
  try {
    const parsed = JSON.parse(order.param ?? "{}") as {
      creem?: Record<string, unknown>;
    };
    return str(parsed?.creem?.[key]);
  } catch {
    return null;
  }
}

/**
 * 查询 Creem 并核验（会触网：Checkout + 订阅只读查询）。
 * 渠道查询失败返回 unverified，绝不据此清理订单或授予权益。
 */
export async function verifyCreemPaymentForOrder(
  order: OrderRecord,
  config: CreemConfig,
  now: Date = new Date()
): Promise<CreemVerificationResult> {
  const checkoutId = getOrderCreemCheckoutId(order);
  if (!checkoutId) return { kind: "unverified", reason: "missing_checkout_id" };
  if (order.payment_channel !== "creem") {
    return { kind: "needs_review", reasons: ["channel_not_creem"] };
  }

  const checkout = await getCreemCheckout(config, checkoutId);
  if (!checkout) return { kind: "unverified", reason: "checkout_lookup_failed" };
  if (checkout.status === "expired") return { kind: "expired" };
  if (checkout.status !== "completed" && checkout.order?.status !== "paid") {
    return {
      kind: "not_paid",
      checkoutStatus: checkout.status,
      orderStatus: checkout.order?.status ?? null,
    };
  }

  let subscription: CreemSubscriptionRecord | null = null;
  if (order.plan !== "custom" && checkout.subscriptionId) {
    // 查询失败时由 verifyCheckoutEntities 结合其它核验项判定：
    // 其它项已不通过则 needs_review；全部通过但订阅查不到 → unverified（保守，不授予）
    subscription = await getCreemSubscription(config, checkout.subscriptionId);
  }

  return verifyCheckoutEntities({ order, config, checkout, subscription, now });
}

// ===== Creem 支付自动对账纯核验逻辑测试（reconcile.ts）=====
// verifyCheckoutEntities 不触网：给定 Checkout / Subscription 对象做六项核验，
// 全部通过才 paid_verified；任一不一致必须 needs_review（绝不授予权益）。

import { describe, it, expect } from "vitest";
import { verifyCheckoutEntities } from "./reconcile";
import type { OrderRecord } from "./service";
import type { CreemCheckoutRecord, CreemSubscriptionRecord } from "@/lib/creem/client";
import type { CreemConfig } from "@/lib/creem/config";

const NOW = new Date("2026-12-01T12:00:00Z");
const LIVE_LITE = "prod_1lm34wwaIsim962h2ibpmx";
const LIVE_PRO = "prod_1uiX5hulyy4gpKIATnl1As";
const LIVE_CUSTOM = "prod_3bBTaiAZHIEICNYuJPYu2r";
const TEST_LITE = "prod_4kaNaABVOIgWfY62MkbnTf";

const CONFIG: CreemConfig = {
  apiKey: "k",
  apiBase: "https://api.creem.io/v1",
  mode: "live",
};

function order(over: Partial<OrderRecord> = {}): OrderRecord {
  return {
    id: "o1",
    user_id: "u1",
    out_trade_no: "S20261201120000RECON1",
    trade_no: null,
    api_trade_no: null,
    plan: "lite",
    amount: 1.49,
    currency: "USD",
    payment_channel: "creem",
    payment_status: "pending",
    paid_at: null,
    refund_status: null,
    refund_amount: null,
    refunded_at: null,
    period_type: "30d",
    period_end: null,
    clientip: null,
    param: JSON.stringify({ creem: { checkout_id: "ch_1" } }),
    created_at: "2026-12-01T00:00:00Z",
    updated_at: "2026-12-01T00:00:00Z",
    ...over,
  } as OrderRecord;
}

function checkout(over: Partial<CreemCheckoutRecord> = {}): CreemCheckoutRecord {
  return {
    id: "ch_1",
    mode: "live",
    status: "completed",
    requestId: "S20261201120000RECON1",
    metadata: {
      order_id: "o1",
      out_trade_no: "S20261201120000RECON1",
      user_id: "u1",
      plan: "lite",
    },
    productId: LIVE_LITE,
    customerId: "cus_1",
    subscriptionId: "sub_1",
    order: {
      id: "ord_1",
      status: "paid",
      amount: 149,
      amountPaid: 149,
      currency: "USD",
      productId: LIVE_LITE,
      customerId: "cus_1",
      transactionId: "tx_1",
    },
    ...over,
  };
}

function subscription(over: Partial<CreemSubscriptionRecord> = {}): CreemSubscriptionRecord {
  return {
    id: "sub_1",
    status: "active",
    productId: LIVE_LITE,
    customerId: "cus_1",
    currentPeriodStart: "2026-12-01T00:00:00Z",
    currentPeriodEnd: "2027-01-01T00:00:00Z",
    lastTransactionId: "tx_1",
    metadata: { user_id: "u1" },
    ...over,
  };
}

function verify(o: OrderRecord, c: CreemCheckoutRecord, s: CreemSubscriptionRecord | null = subscription()) {
  return verifyCheckoutEntities({ order: o, config: CONFIG, checkout: c, subscription: s, now: NOW });
}

describe("verifyCheckoutEntities：通过路径", () => {
  it("六项核验全部通过 → paid_verified（订单/用户/商品/金额/币种/客户/订阅周期）", () => {
    const r = verify(order(), checkout());
    expect(r).toEqual({
      kind: "paid_verified",
      checkoutId: "ch_1",
      tradeNo: "ord_1",
      apiTradeNo: "sub_1",
      periodEndIso: "2027-01-01T00:00:00Z",
      customerId: "cus_1",
      subscriptionId: "sub_1",
    });
  });

  it("custom 一次性订单：不需要订阅，按 order.id 作为 apiTradeNo", () => {
    const o = order({ plan: "custom", amount: 89.99 });
    const c = checkout({
      productId: LIVE_CUSTOM,
      subscriptionId: null,
      order: {
        id: "ord_custom",
        status: "paid",
        amount: 8999,
        amountPaid: 8999,
        currency: "USD",
        productId: LIVE_CUSTOM,
        customerId: "cus_1",
        transactionId: "tx_c",
      },
    });
    const r = verify(o, c, null);
    expect(r).toEqual({
      kind: "paid_verified",
      checkoutId: "ch_1",
      tradeNo: "ord_custom",
      apiTradeNo: "ord_custom",
      customerId: "cus_1",
      subscriptionId: null,
    });
  });

  it("test 模式使用 test 产品映射核验", () => {
    const testConfig = { ...CONFIG, mode: "test" as const };
    const o = order();
    const c = checkout({
      productId: TEST_LITE,
      order: { ...checkout().order!, productId: TEST_LITE },
    });
    const s = subscription({ productId: TEST_LITE });
    const r = verifyCheckoutEntities({ order: o, config: testConfig, checkout: c, subscription: s, now: NOW });
    expect(r.kind).toBe("paid_verified");
  });
});

describe("verifyCheckoutEntities：非付款 / 过期状态", () => {
  it("expired → expired（即使 order 有字段也不作为付款凭证）", () => {
    expect(verify(order(), checkout({ status: "expired" }))).toEqual({ kind: "expired" });
  });

  it("pending 且 order 非 paid → not_paid", () => {
    const c = checkout({
      status: "pending",
      order: { ...checkout().order!, status: "pending" },
    });
    expect(verify(order(), c)).toEqual({
      kind: "not_paid",
      checkoutStatus: "pending",
      orderStatus: "pending",
    });
  });
});

describe("verifyCheckoutEntities：任一不一致 → needs_review", () => {
  it("订单绑定不一致（request_id 与 metadata 均不匹配订单）", () => {
    const c = checkout({
      requestId: "S_OTHER",
      metadata: { out_trade_no: "S_OTHER", user_id: "u1" },
    });
    const r = verify(order(), c);
    expect(r).toMatchObject({ kind: "needs_review" });
    if (r.kind === "needs_review") expect(r.reasons).toContain("order_binding_mismatch");
  });

  it("仅 request_id 匹配也可通过绑定校验", () => {
    const c = checkout({ requestId: "S20261201120000RECON1", metadata: { user_id: "u1" } });
    expect(verify(order(), c).kind).toBe("paid_verified");
  });

  it("用户绑定不一致（metadata.user_id ≠ 订单 user_id）", () => {
    const c = checkout({ metadata: { out_trade_no: "S20261201120000RECON1", user_id: "u2" } });
    const r = verify(order(), c);
    expect(r.kind).toBe("needs_review");
    if (r.kind === "needs_review") expect(r.reasons).toContain("user_binding_mismatch");
  });

  it("商品不一致（不同模式/不同档位 Product ID）", () => {
    const c = checkout({
      productId: LIVE_PRO,
      order: { ...checkout().order!, productId: LIVE_PRO },
    });
    const r = verify(order(), c, subscription({ productId: LIVE_PRO }));
    expect(r.kind).toBe("needs_review");
    if (r.kind === "needs_review") {
      expect(r.reasons).toEqual(
        expect.arrayContaining(["product_mismatch", "subscription_product_mismatch"])
      );
    }
  });

  it("金额不一致（order.amount 必须等于订单金额*100）", () => {
    const c = checkout({ order: { ...checkout().order!, amount: 150 } });
    const r = verify(order(), c);
    expect(r.kind).toBe("needs_review");
    if (r.kind === "needs_review") expect(r.reasons).toContain("amount_mismatch");
  });

  it("币种不一致", () => {
    const c = checkout({ order: { ...checkout().order!, currency: "EUR" } });
    const r = verify(order(), c);
    expect(r.kind).toBe("needs_review");
    if (r.kind === "needs_review") expect(r.reasons).toContain("currency_mismatch");
  });

  it("订单已记录 customerId 且与渠道不一致 → customer_mismatch", () => {
    const o = order({
      param: JSON.stringify({ creem: { checkout_id: "ch_1", customerId: "cus_saved" } }),
    });
    const r = verify(o, checkout());
    expect(r.kind).toBe("needs_review");
    if (r.kind === "needs_review") expect(r.reasons).toContain("customer_mismatch");
  });

  it("缺少 checkout.order → order_missing + amount_mismatch", () => {
    const c = checkout({ order: null });
    const r = verify(order(), c);
    expect(r.kind).toBe("needs_review");
    if (r.kind === "needs_review") {
      expect(r.reasons).toEqual(expect.arrayContaining(["order_missing", "amount_mismatch"]));
    }
  });

  it("订阅缺失（lite/pro 必须有 subscriptionId）→ subscription_missing", () => {
    const c = checkout({ subscriptionId: null });
    const r = verify(order(), c, null);
    expect(r.kind).toBe("needs_review");
    if (r.kind === "needs_review") expect(r.reasons).toContain("subscription_missing");
  });

  it("订阅查询不到但其它项全部通过 → unverified（保守，不授予）", () => {
    const r = verify(order(), checkout(), null);
    expect(r).toEqual({ kind: "unverified", reason: "subscription_lookup_failed" });
  });

  it("订阅 ID/客户/用户/状态/周期 不一致 → 多项 needs_review", () => {
    const c = checkout({ subscriptionId: "sub_1" });
    const s = subscription({
      id: "sub_other",
      customerId: "cus_other",
      metadata: { user_id: "u2" },
      status: "unpaid",
      currentPeriodEnd: "2026-11-01T00:00:00Z",
    });
    const r = verify(order(), c, s);
    expect(r.kind).toBe("needs_review");
    if (r.kind === "needs_review") {
      expect(r.reasons).toEqual(
        expect.arrayContaining([
          "subscription_mismatch",
          "subscription_customer_mismatch",
          "subscription_user_mismatch",
          "subscription_unpaid",
          "subscription_period_expired",
        ])
      );
    }
  });

  it("订阅缺少周期结束时间 → subscription_period_missing", () => {
    const s = subscription({ currentPeriodEnd: null as unknown as string });
    const r = verify(order(), checkout(), s);
    expect(r.kind).toBe("needs_review");
    if (r.kind === "needs_review") expect(r.reasons).toContain("subscription_period_missing");
  });
});

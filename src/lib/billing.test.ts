// ===== Billing 商业化回归测试 =====
// 覆盖：PLAN_PRICING 价格表（Creem USD）、订阅有效性、套餐购买规则
//
// 说明：旧 PAYMENT_TEST_MODE / 测试价格机制已随 Yaolipay 移除废弃，
// Creem 测试通过官方 Test Mode（test-api.creem.io + 测试卡）完成，
// 无需本地价格覆盖，相关测试一并删除。

import { describe, it, expect } from "vitest";

describe("PLAN_PRICING 服务端权威价格表（Creem USD）", () => {
  it("lite：149 分（$1.49）/ 30 天兜底 / USD", async () => {
    const { PLAN_PRICING } = await import("@/lib/billing");
    expect(PLAN_PRICING.lite).toEqual({
      amountCents: 149,
      currency: "USD",
      periodDays: 30,
    });
  });

  it("pro：449 分（$4.49）/ 30 天兜底 / USD", async () => {
    const { PLAN_PRICING } = await import("@/lib/billing");
    expect(PLAN_PRICING.pro).toEqual({
      amountCents: 449,
      currency: "USD",
      periodDays: 30,
    });
  });

  it("custom：8999 分（$89.99）/ 一次性（periodDays=0）/ USD", async () => {
    const { PLAN_PRICING } = await import("@/lib/billing");
    expect(PLAN_PRICING.custom).toEqual({
      amountCents: 8999,
      currency: "USD",
      periodDays: 0,
    });
  });
});

describe("isSubscriptionActive 订阅有效性", () => {
  it("active + 未到期 → 有效", async () => {
    const { isSubscriptionActive } = await import("@/lib/billing");
    const future = new Date(Date.now() + 86_400_000).toISOString();
    expect(isSubscriptionActive("active", future)).toBe(true);
  });

  it("active + 已到期 → 无效（effectivePlan 降为 free）", async () => {
    const { isSubscriptionActive } = await import("@/lib/billing");
    const past = new Date(Date.now() - 86_400_000).toISOString();
    expect(isSubscriptionActive("active", past)).toBe(false);
  });

  it("expired / canceled / inactive 状态 → 无效", async () => {
    const { isSubscriptionActive } = await import("@/lib/billing");
    const future = new Date(Date.now() + 86_400_000).toISOString();
    expect(isSubscriptionActive("expired", future)).toBe(false);
    expect(isSubscriptionActive("canceled", future)).toBe(false);
    expect(isSubscriptionActive("inactive", future)).toBe(false);
  });
});

describe("canPurchasePlan 套餐购买规则（CASE 1-7）", () => {
  it("CASE 1: free → lite 允许，类型 PURCHASE", async () => {
    const { canPurchasePlan } = await import("@/lib/billing");
    expect(canPurchasePlan("free", "lite")).toEqual({
      allowed: true,
      purchaseType: "PURCHASE",
    });
  });

  it("CASE 2: free → pro 允许，类型 PURCHASE", async () => {
    const { canPurchasePlan } = await import("@/lib/billing");
    expect(canPurchasePlan("free", "pro")).toEqual({
      allowed: true,
      purchaseType: "PURCHASE",
    });
  });

  it("CASE 3: lite → lite 允许，类型 RENEWAL", async () => {
    const { canPurchasePlan } = await import("@/lib/billing");
    expect(canPurchasePlan("lite", "lite")).toEqual({
      allowed: true,
      purchaseType: "RENEWAL",
    });
  });

  it("CASE 4: lite → pro 允许，类型 UPGRADE", async () => {
    const { canPurchasePlan } = await import("@/lib/billing");
    expect(canPurchasePlan("lite", "pro")).toEqual({
      allowed: true,
      purchaseType: "UPGRADE",
    });
  });

  it("CASE 5: pro → pro 允许，类型 RENEWAL", async () => {
    const { canPurchasePlan } = await import("@/lib/billing");
    expect(canPurchasePlan("pro", "pro")).toEqual({
      allowed: true,
      purchaseType: "RENEWAL",
    });
  });

  it("CASE 6: pro → lite 必须拒绝，错误码 PLAN_DOWNGRADE_NOT_ALLOWED", async () => {
    const { canPurchasePlan } = await import("@/lib/billing");
    const result = canPurchasePlan("pro", "lite");
    expect(result.allowed).toBe(false);
    expect(result.errorCode).toBe("PLAN_DOWNGRADE_NOT_ALLOWED");
    expect(result.purchaseType).toBeUndefined();
  });

  it("CASE 7: 任意套餐（含 pro）→ custom 均允许（一次性服务）", async () => {
    const { canPurchasePlan } = await import("@/lib/billing");
    expect(canPurchasePlan("free", "custom")).toEqual({
      allowed: true,
      purchaseType: "PURCHASE",
    });
    expect(canPurchasePlan("pro", "custom")).toEqual({
      allowed: true,
      purchaseType: "PURCHASE",
    });
  });
});

describe("canPurchasePlan 永久权益预检（R38.2）", () => {
  it("CASE 8: 永久/内部授权（active + 无到期时间）购买 lite/pro → 拒绝 MEMBERSHIP_PERMANENT_IMMUTABLE", async () => {
    const { canPurchasePlan } = await import("@/lib/billing");
    const entitlement = { subscriptionStatus: "active" as const, currentPeriodEnd: null };
    for (const target of ["lite", "pro"] as const) {
      const result = canPurchasePlan("pro", target, entitlement);
      expect(result.allowed).toBe(false);
      expect(result.errorCode).toBe("MEMBERSHIP_PERMANENT_IMMUTABLE");
      expect(result.purchaseType).toBeUndefined();
    }
    // trialing + 无到期时间同样属于永久授权
    expect(
      canPurchasePlan("pro", "pro", { subscriptionStatus: "trialing", currentPeriodEnd: null })
    ).toMatchObject({ allowed: false, errorCode: "MEMBERSHIP_PERMANENT_IMMUTABLE" });
  });

  it("CASE 9: 永久授权仍可购买定制服务 custom（不影响会员权益）", async () => {
    const { canPurchasePlan } = await import("@/lib/billing");
    expect(
      canPurchasePlan("pro", "custom", { subscriptionStatus: "active", currentPeriodEnd: null })
    ).toEqual({ allowed: true, purchaseType: "PURCHASE" });
  });

  it("CASE 10: 正常订阅（active + 有到期时间）不受永久预检影响", async () => {
    const { canPurchasePlan } = await import("@/lib/billing");
    const entitlement = { subscriptionStatus: "active" as const, currentPeriodEnd: "2027-01-01T00:00:00Z" };
    expect(canPurchasePlan("lite", "pro", entitlement)).toEqual({
      allowed: true,
      purchaseType: "UPGRADE",
    });
    expect(canPurchasePlan("pro", "lite", entitlement)).toMatchObject({
      allowed: false,
      errorCode: "PLAN_DOWNGRADE_NOT_ALLOWED",
    });
    // 过期/非活跃订阅即使无到期时间也不视为永久授权（返回 free 重新购买路径）
    expect(
      canPurchasePlan("free", "lite", { subscriptionStatus: "expired", currentPeriodEnd: null })
    ).toEqual({ allowed: true, purchaseType: "PURCHASE" });
  });

  it("isPermanentEntitlement 纯函数边界", async () => {
    const { isPermanentEntitlement } = await import("@/lib/billing");
    expect(isPermanentEntitlement({ subscriptionStatus: "active", currentPeriodEnd: null })).toBe(true);
    expect(isPermanentEntitlement({ subscriptionStatus: "trialing", currentPeriodEnd: null })).toBe(true);
    expect(isPermanentEntitlement({ subscriptionStatus: "active", currentPeriodEnd: "2027-01-01T00:00:00Z" })).toBe(false);
    expect(isPermanentEntitlement({ subscriptionStatus: "inactive", currentPeriodEnd: null })).toBe(false);
    expect(isPermanentEntitlement(null)).toBe(false);
    expect(isPermanentEntitlement(undefined)).toBe(false);
  });
});

describe("PLAN_DISPLAY_INFO 对外展示价格必须同一货币", () => {
  // 支付通道是 Creem（USD）。免费版曾写成 "¥0"，与同屏的 $1.49 / $4.49 混排，
  // zh/en 两种语言下都会让用户把美元价读成人民币价。
  it("四个档位的 price 币种符号一致，且不出现 ¥", async () => {
    const { PLAN_DISPLAY_INFO } = await import("@/lib/billing");
    const prices = Object.values(PLAN_DISPLAY_INFO).map((p) => p.price);
    expect(prices.length).toBe(4);
    expect(prices.some((p) => p.includes("¥"))).toBe(false);
    const symbols = new Set(prices.map((p) => p.match(/^[^\d.]+/)?.[0] ?? ""));
    expect(symbols.size).toBe(1);
    expect([...symbols][0]).toBe("$");
  });
});

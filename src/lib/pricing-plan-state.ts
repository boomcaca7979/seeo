// ===== Pricing 页卡片状态机 =====
// 根据当前用户套餐（effectivePlan）决定每张套餐卡的徽章与 CTA 状态。
// 纯函数，供 pricing/page.tsx 与单元测试共用，保证 UI 规则与后端
// canPurchasePlan（src/lib/billing.ts）一致：
//   匿名 / free：lite/pro 均可购买（升级到 Lite / 升级到 Pro）
//   lite：lite 卡 = 当前套餐 + 续费 30 天；pro 卡 = 升级到 Pro
//   pro：lite 卡 = 不可降级（disabled）；pro 卡 = 当前套餐 + 续费 30 天
//
// currentPlan 语义：
//   undefined → 用户状态加载中（按钮 disabled，避免闪烁误导）
//   null       → 未登录（anonymous，按 free 规则展示）

import type { PlanTier } from "@/lib/auth";
import type { CheckoutPlan } from "@/lib/billing";

/** 卡片对应的 plan：会员档位（PlanTier）或定制服务（custom，非会员） */
export type PlanCardPlan = PlanTier | "custom";

export interface PlanCardBase {
  ctaLabel: string;
  ctaHref?: string;
  checkoutPlan?: CheckoutPlan;
  highlighted?: boolean;
}

export interface PlanCardLabels {
  /** 当前套餐续费 CTA 文案（按 locale 由调用方传入） */
  renew: string;
  /** 不可降级 CTA 文案（按 locale 由调用方传入） */
  noDowngrade: string;
  /** 收费总闸关闭时的 CTA 文案（可选；缺省用内置文案） */
  checkoutUnavailable?: string;
}

export interface PlanCardState {
  /** 卡片徽章：当前套餐优先于推荐 */
  badge: "current" | "recommended" | null;
  /** CTA 按钮文案 */
  ctaLabel: string;
  /** 按钮禁用（加载中 / 不可降级） */
  disabled: boolean;
  /** 行为类型：checkout = 发起支付；link = 跳转；none = 无动作（禁用按钮） */
  kind: "checkout" | "link" | "none";
  checkoutPlan?: CheckoutPlan;
  ctaHref?: string;
}

// 默认文案（中文）：保持既有调用与测试兼容；双语页面按 locale 覆盖
const DEFAULT_LABELS: PlanCardLabels = {
  renew: "续费 30 天",
  noDowngrade: "不可降级",
};

export function getPlanCardState(
  currentPlan: PlanTier | null | undefined,
  cardPlan: PlanCardPlan,
  base: PlanCardBase,
  labels: PlanCardLabels = DEFAULT_LABELS,
  options: { checkoutEnabled?: boolean } = {}
): PlanCardState {
  const state = resolvePlanCardState(currentPlan, cardPlan, base, labels);
  // 收费总闸（默认关闭，fail-closed）：关闭时任何 checkout 动作都降级为不可点击的占位按钮，
  // 不传 options 的调用方同样得到关闭态；仅显式 checkoutEnabled:true 才放行。
  if (options.checkoutEnabled === true) return state;
  if (state.kind !== "checkout") return state;
  return {
    ...state,
    kind: "none",
    disabled: true,
    checkoutPlan: undefined,
    ctaLabel: labels.checkoutUnavailable ?? "暂未开放购买",
  };
}

function resolvePlanCardState(
  currentPlan: PlanTier | null | undefined,
  cardPlan: PlanCardPlan,
  base: PlanCardBase,
  labels: PlanCardLabels
): PlanCardState {
  // 定制服务卡：与会员等级无关，任何用户（含 Pro）都可购买
  if (cardPlan === "custom") {
    return {
      badge: null,
      ctaLabel: base.ctaLabel,
      disabled: currentPlan === undefined,
      kind: base.checkoutPlan ? "checkout" : "link",
      checkoutPlan: base.checkoutPlan,
      ctaHref: base.ctaHref,
    };
  }

  // 加载中：保持原文案但禁用，避免先显示「升级到 Lite」再闪变为「当前套餐」
  if (currentPlan === undefined) {
    return {
      badge: base.highlighted ? "recommended" : null,
      ctaLabel: base.ctaLabel,
      disabled: true,
      kind: base.checkoutPlan ? "checkout" : "link",
      checkoutPlan: base.checkoutPlan,
      ctaHref: base.ctaHref,
    };
  }

  // 免费卡 / 匿名与 free 用户：保持后端下发的默认展示
  if (cardPlan === "free" || currentPlan === null || currentPlan === "free") {
    return {
      badge: base.highlighted ? "recommended" : null,
      ctaLabel: base.ctaLabel,
      disabled: false,
      kind: base.checkoutPlan ? "checkout" : "link",
      checkoutPlan: base.checkoutPlan,
      ctaHref: base.ctaHref,
    };
  }

  // 已登录付费用户看付费卡
  if (cardPlan === currentPlan) {
    // 当前套餐：同档允许续费 30 天
    return {
      badge: "current",
      ctaLabel: labels.renew,
      disabled: false,
      kind: "checkout",
      checkoutPlan: base.checkoutPlan,
    };
  }

  if (cardPlan === "lite" && currentPlan === "pro") {
    // Pro 用户看 Lite 卡：不可降级
    return {
      badge: null,
      ctaLabel: labels.noDowngrade,
      disabled: true,
      kind: "none",
    };
  }

  // lite 用户看 pro 卡：升级
  return {
    badge: base.highlighted ? "recommended" : null,
    ctaLabel: base.ctaLabel,
    disabled: false,
    kind: "checkout",
    checkoutPlan: base.checkoutPlan,
  };
}

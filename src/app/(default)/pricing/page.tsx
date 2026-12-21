"use client";

import { useState, useEffect, Suspense } from "react";
import { useSearchParams } from "next/navigation";
import { useTranslations } from "next-intl";
import Navbar from "@/components/Navbar";
import Footer from "@/components/Footer";
import { ToastProvider, useToast } from "@/components/dashboard/Toast";
import { getPlanCardState } from "@/lib/pricing-plan-state";
import { track } from "@/lib/analytics/client";
import PricingHero from "@/components/pricing/PricingHero";
import PricingCards from "@/components/pricing/PricingCards";
import FeatureComparison from "@/components/pricing/FeatureComparison";
import CustomService from "@/components/pricing/CustomService";
import PricingFAQ from "@/components/pricing/PricingFAQ";
import FinalCTA from "@/components/pricing/FinalCTA";
import type { CardFeature, PlanDisplay } from "@/components/pricing/types";

// 前端类型（与后端 PlanInfo 对应，只取展示所需字段）
interface PlanInfo {
  plan: string;
  isCustomService?: boolean;
  max_projects: number;
  max_tracked_keywords: number;
  max_competitors: number;
  max_keyword_groups: number;
  audit_daily_limit: number;
  audit_max_depth: number;
  serpapi_monthly_limit: number;
  serpapi_daily_limit: number;
  dataforseo_monthly_limit: number;
  content_check_monthly_limit: number;
  can_export_pdf: boolean;
  can_export_excel: boolean;
  can_email_report: boolean;
  display: {
    name: string;
    tagline: string;
    price: string;
    priceUnit: string;
    ctaLabel: string;
    checkoutPlan?: "lite" | "pro" | "custom";
    ctaHref?: string;
    highlighted?: boolean;
  };
}

const UNLIMITED = Number.MAX_SAFE_INTEGER;

export interface PricingPageProps {
  /**
   * 服务端注入的套餐初始数据（getDefaultPlanInfo()，与 /api/plans fallback
   * 同源）。传入时首屏价格直接随 SSR HTML 输出（SEO：curl 可见 Lite/Pro 价格，
   * 与 JSON-LD Offer 同源一致），客户端挂载后仍会拉取 /api/plans 刷新
   * DB 覆盖值；不传（如直接访问该文件对应路由）保持原有客户端拉取行为。
   */
  initialPlans?: PlanInfo[] | null;
}

export default function PricingPage({ initialPlans = null }: PricingPageProps) {
  return (
    <ToastProvider>
      {/* Checkout 取消回流提示单独包 Suspense：useSearchParams 会触发 CSR bailout，
          若包住整页会导致 SSR 输出空 body（缺 H1/H2/H3，技术审计误报） */}
      <Suspense fallback={null}>
        <CheckoutCancelToast />
      </Suspense>
      <PricingContent initialPlans={initialPlans} />
    </ToastProvider>
  );
}

/** Checkout 取消回流提示（?payment=cancel）：唯一依赖 useSearchParams 的部分 */
function CheckoutCancelToast() {
  const t = useTranslations();
  const searchParams = useSearchParams();
  const { show, Toast } = useToast();
  const isCheckoutCancel = searchParams.get("payment") === "cancel";
  useEffect(() => {
    if (isCheckoutCancel) {
      show(t("pricing.cancelToast"), "info");
    }
  }, [isCheckoutCancel, show, t]);
  return <Toast />;
}

function PricingContent({ initialPlans }: { initialPlans: PlanInfo[] | null }) {
  const t = useTranslations();
  const tp = useTranslations("plans");

  const { show, Toast } = useToast();
  // 漏斗事件：Pricing 页真实访问（挂载一次）
  useEffect(() => {
    track("pricing_viewed");
  }, []);
  // 服务端注入的初始套餐数据 → 首屏价格随 SSR HTML 输出（SEO S-06）
  const [plans, setPlans] = useState<PlanInfo[] | null>(initialPlans);
  const [loading, setLoading] = useState(initialPlans === null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  // 正在创建支付订单的 plan key（防止重复提交）
  const [purchasing, setPurchasing] = useState<string | null>(null);
  // 收费总闸真实状态（服务端 /api/plans 下发）：默认 false（fail-closed），
  // 关闭时付费卡 CTA 为不可点击占位，不发起任何 checkout 请求。
  const [checkoutEnabled, setCheckoutEnabled] = useState(false);

  // 当前用户套餐：undefined = 加载中；null = 未登录（anonymous/free）
  // 401 视为未登录，不是系统错误
  const [currentPlan, setCurrentPlan] = useState<"free" | "lite" | "pro" | null | undefined>(undefined);
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const res = await fetch("/api/account/usage", { cache: "no-store" });
        if (res.status === 401) {
          if (!cancelled) setCurrentPlan(null);
          return;
        }
        const json = await res.json();
        if (!cancelled && res.ok && json?.data?.plan) {
          setCurrentPlan(json.data.plan as "free" | "lite" | "pro");
        } else {
          // 查询失败按未登录处理，保持可购买（后端会再拦截）
          setCurrentPlan(null);
        }
      } catch {
        if (!cancelled) setCurrentPlan(null);
      }
    })();
    return () => { cancelled = true; };
  }, []);

  // 从 /api/plans 拉取套餐数据（统一数据源）。
  // 有服务端初始数据时仍然刷新（获取 plan_limits 表的 DB 覆盖值），
  // 但失败不再报错——首屏 SSR 已输出可用价格
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const res = await fetch("/api/plans", { cache: "no-store" });
        const json = await res.json();
        if (!cancelled && res.ok && Array.isArray(json.data)) {
          setPlans(json.data as PlanInfo[]);
          setCheckoutEnabled(json.checkoutEnabled === true);
        } else if (!cancelled && initialPlans === null) {
          setErrorMsg(t("pricing.loadFailed"));
        }
      } catch {
        if (!cancelled && initialPlans === null) setErrorMsg(t("pricing.networkError"));
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [t, initialPlans]);

  // 发起 Creem Checkout：
  // POST /api/payment/creem/create → 服务端创建 pending 订单 + Creem checkout → 跳转支付
  // 前端不传金额 / Product ID，仅传 plan key；支付结果以 Creem webhook 为准
  async function handleCheckoutClick(plan?: "lite" | "pro" | "custom") {
    if (!checkoutEnabled) {
      // 总闸关闭：不发起任何 checkout 请求（双保险，按钮已禁用）
      show(t("pricing.checkoutClosedNotice"), "info");
      return;
    }
    if (!plan) {
      show(t("pricing.paymentMigrating"), "info");
      return;
    }
    if (purchasing) return;
    setPurchasing(plan);
    try {
      const res = await fetch("/api/payment/creem/create", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ plan }),
      });
      if (res.status === 401) {
        // 未登录点击付费套餐：直接带来源跳注册（漏斗 A6，不留 toast 死端）
        window.location.assign(`/signup?redirect=${encodeURIComponent("/pricing")}`);
        return;
      }
      const json = await res.json().catch(() => null);
      if (res.ok && json?.data?.checkoutUrl) {
        // 业务事件：支付意图已在服务端真实创建（订单已落库），跳转 Checkout
        track("upgrade_started", { plan });
        window.location.assign(json.data.checkoutUrl as string);
        return; // 跳转后组件卸载，无需复位 purchasing
      }
      show(json?.error ?? t("pricing.paymentCreateFailed"), "error");
    } catch {
      show(t("pricing.paymentCreateFailed"), "error");
    } finally {
      setPurchasing(null);
    }
  }

  // ===== 展示数据派生（文案走 messages，额度为 /api/plans 真实数据） =====
  const fmt = (v: number) =>
    v >= UNLIMITED ? tp("unlimited") : v.toLocaleString();

  const memberPlans = (plans ?? []).filter(
    (p) => !p.isCustomService && ["free", "lite", "pro"].includes(p.plan)
  );
  const customPlan = (plans ?? []).find(
    (p) => p.isCustomService || p.plan === "custom"
  );

  const memberCards = memberPlans.map((p) => {
    const planKey = p.plan as "free" | "lite" | "pro";
    const features: CardFeature[] = [
      { text: tp("features.projects", { count: fmt(p.max_projects) }), included: true },
      { text: tp("features.keywords", { count: fmt(p.max_tracked_keywords) }), included: p.max_tracked_keywords > 0 },
      {
        text:
          p.audit_daily_limit >= UNLIMITED
            ? tp("features.auditsUnlimited")
            : tp("features.audits", { count: p.audit_daily_limit }),
        included: true,
      },
      { text: tp("features.contentChecks", { count: fmt(p.content_check_monthly_limit) }), included: p.content_check_monthly_limit > 0 },
      { text: tp("features.serpapi", { count: fmt(p.serpapi_monthly_limit) }), included: p.serpapi_monthly_limit > 0 },
      { text: tp("features.pdf"), included: p.can_export_pdf },
      { text: tp("features.excel"), included: p.can_export_excel },
      { text: tp("features.email"), included: p.can_email_report },
    ];
    const display: PlanDisplay = {
      plan: planKey,
      name: tp(`${planKey}.name` as "free.name"),
      tagline: tp(`${planKey}.tagline` as "free.tagline"),
      price: p.display.price,
      priceUnit: planKey === "free" ? "" : tp("priceUnit"),
      ctaLabel:
        planKey === "lite"
          ? tp("cta.upgradeLite")
          : planKey === "pro"
            ? tp("cta.upgradePro")
            : tp("cta.start"),
      checkoutPlan: p.display.checkoutPlan as "lite" | "pro" | undefined,
      // Free 卡「Start free」直达免费审计：/app 对未登录访客会被弹去登录（对新用户是断点），
      // 而 /app/audit 支持游客直接使用（阶段 1C）。
      // 只覆盖公开定价页这一张卡；billing.ts 中被 /api/plans 等多处共享的全局
      // ctaHref 配置保持不动。
      ctaHref: planKey === "free" ? "/app/audit" : p.display.ctaHref,
      highlighted: p.display.highlighted,
    };
    const state = getPlanCardState(
      currentPlan,
      planKey,
      {
        ctaLabel: display.ctaLabel,
        checkoutPlan: display.checkoutPlan,
        ctaHref: display.ctaHref,
        highlighted: display.highlighted,
      },
      {
        renew: tp("cta.renew"),
        noDowngrade: tp("cta.noDowngrade"),
        checkoutUnavailable: t("pricing.checkoutUnavailable"),
      },
      { checkoutEnabled }
    );
    return { display, features, state };
  });

  const customCard = customPlan
    ? {
        name: tp("custom.name"),
        tagline: tp("custom.tagline"),
        price: customPlan.display.price,
        priceUnit: tp("custom.priceUnit"),
        features: t.raw("pricing.customService.features") as string[],
        state: getPlanCardState(
          currentPlan,
          "custom",
          {
            ctaLabel: tp("cta.purchaseCustom"),
            checkoutPlan: customPlan.display.checkoutPlan,
            ctaHref: customPlan.display.ctaHref,
            highlighted: customPlan.display.highlighted,
          },
          {
            renew: tp("cta.renew"),
            noDowngrade: tp("cta.noDowngrade"),
            checkoutUnavailable: t("pricing.checkoutUnavailable"),
          },
          { checkoutEnabled }
        ),
      }
    : null;

  const planNames: Record<string, string> = {};
  for (const p of ["free", "lite", "pro"] as const) {
    planNames[p] = tp(`${p}.name` as "free.name");
  }

  return (
    <div className="min-h-screen bg-paper">
      <Navbar />

      <PricingHero />

      {/* 收费总闸关闭时的如实提示：付费购买尚未开放，功能与价格仅作参考 */}
      {!checkoutEnabled && (
        <div className="wide-shell mx-auto px-6 pb-6">
          <p
            role="status"
            className="mx-auto max-w-3xl rounded-md border border-line bg-card px-4 py-3 text-center font-sans text-xs leading-5 text-ink-60"
          >
            {t("pricing.checkoutClosedNotice")}
          </p>
        </div>
      )}

      {/* 外部数据源说明：排名追踪/竞品 SERP/市场指标依赖 SerpApi / DataForSEO，未配置时不返回数据 */}
      <div className="wide-shell mx-auto px-6 pb-6">
        <p
          role="status"
          className="mx-auto max-w-3xl rounded-md border border-line bg-card px-4 py-3 text-center font-sans text-xs leading-5 text-ink-60"
        >
          {t("pricing.providerNotice")}
        </p>
      </div>

      {/* 定价卡 */}
      <div className="pb-0">
        {loading ? (
          <div className="wide-shell px-6 py-16 text-center font-mono text-xs text-ink-40">
            {t("pricing.loading")}
          </div>
        ) : memberCards.length > 0 ? (
          <PricingCards
            memberCards={memberCards}
            purchasing={purchasing}
            onCheckout={(plan) => void handleCheckoutClick(plan)}
          />
        ) : (
          <div className="wide-shell px-6 py-16 text-center font-mono text-xs text-ink-40">
            {errorMsg ?? t("pricing.noPlans")}
          </div>
        )}
      </div>

      {/* 错误提示 */}
      {errorMsg && (
        <div className="mx-auto max-w-3xl px-6 pb-8">
          <div className="card-a border-neg p-4">
            <p className="font-sans text-sm text-neg text-center">{errorMsg}</p>
          </div>
        </div>
      )}

      {/* Compare Plans */}
      {memberPlans.length > 0 && (
        <FeatureComparison plans={memberPlans} planNames={planNames} />
      )}

      {/* Custom / Enterprise Service（独立区块，参考 Semrush Enterprise） */}
      {customCard && (
        <CustomService
          card={customCard}
          purchasing={purchasing === "custom"}
          onCheckout={(plan) => void handleCheckoutClick(plan)}
        />
      )}

      {/* FAQ */}
      <PricingFAQ />

      {/* 底部 CTA */}
      <FinalCTA />

      <Footer />
      <Toast />
    </div>
  );
}
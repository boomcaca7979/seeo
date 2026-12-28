// ===== 首页（/ 英文 · /zh 中文）=====
// 原 src/app/page.tsx 组合内联至此（旧文件在 multiple root layouts 重构中移除）。
// 文案全部走 messages（en.json / zh.json），本文件只负责组合与 locale 接线。

import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { setRequestLocale } from "next-intl/server";
import { isLocale } from "@/i18n/config";
import { publicPageMetadata } from "@/lib/seo/public-metadata";
import Navbar from "@/components/Navbar";
import Hero from "@/components/Hero";
import FeatureCards from "@/components/FeatureCards";
import HomeSeoCheck from "@/components/HomeSeoCheck";
import DashboardPreview from "@/components/DashboardPreview";
import HomeUseCases from "@/components/HomeUseCases";
import Footer from "@/components/Footer";
import JsonLd from "@/components/JsonLd";
import HomeViewTracker from "@/components/analytics/HomeViewTracker";
import HreflangAlternates from "@/components/HreflangAlternates";
import { softwareApplicationSchema } from "@/lib/seo/schema";

interface LocaleHomePageProps {
  params: Promise<{ locale: string }>;
}

// GPT 商家验证（business profile verification）：owner 提供的固定 token，
// 必须逐字输出到首页 <head>，不得改写/缩短/重新生成；经 metadata.other 渲染为
// <meta name="business-profile-verification" content="…" />，只作用于首页（/ 与 /zh）。
const BUSINESS_PROFILE_VERIFICATION =
  "lH8B0bcJWfTjieNiU9Wp4QF4uTkONpbugbIkDmi3C8w";

// 首页完整 metadata（title/desc + canonical + OG + Twitter + robots）：
// 页面级输出，不依赖 layout 兜底（layout 的 openGraph 会被页面浅合并覆盖）
export async function generateMetadata({
  params,
}: LocaleHomePageProps): Promise<Metadata> {
  const { locale } = await params;
  const base = await publicPageMetadata("/", locale);
  // 无效 locale 段 → 公共入口返回 404 metadata（与 not-found 边界同源）
  if (!isLocale(locale)) return base;
  // 追加 GPT 商家验证 meta（不影响任何已有 head 标签）
  return {
    ...base,
    other: {
      "business-profile-verification": BUSINESS_PROFILE_VERIFICATION,
    },
  };
}

export default async function LocaleHomePage({ params }: LocaleHomePageProps) {
  const { locale } = await params;
  // 无效 locale 段（如 /foobar 命中 [locale]）→ 404（[locale]/not-found.tsx）
  if (!isLocale(locale)) notFound();
  setRequestLocale(locale);
  const loc = locale;
  return (
    <>
      {/* 标准小写 hreflang（React hoist 到 <head>） */}
      <HreflangAlternates path="/" />
      <HomeViewTracker locale={loc} />
      {/* 首页产品实体：SoftwareApplication（价格来自 PLAN_PRICING 单一来源，语言随 locale） */}
      <JsonLd schema={softwareApplicationSchema(loc)} />
      <Navbar />
      <main className="flex-1">
        <Hero />
        <FeatureCards />
        <HomeSeoCheck />
        <DashboardPreview />
        <HomeUseCases />
      </main>
      <Footer />
    </>
  );
}

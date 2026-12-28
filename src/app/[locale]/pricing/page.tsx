// ===== /pricing（en）· /zh/pricing（zh）=====
// 复用 (default)/pricing/page 的客户端组件（文案已走 messages 按 locale 输出）；
// 本文件负责 locale 接线与双语 metadata（title/description/og/canonical/hreflang）。

import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { setRequestLocale } from "next-intl/server";
import { isLocale } from "@/i18n/config";
import { publicPageMetadata } from "@/lib/seo/public-metadata";
import { localePath } from "@/i18n/seo";
import { getDefaultPlanInfo } from "@/lib/billing";
import JsonLd from "@/components/JsonLd";
import HreflangAlternates from "@/components/HreflangAlternates";
import { breadcrumbSchema } from "@/lib/seo/schema";
import PricingPage from "../../(default)/pricing/page";

interface LocalePricingPageProps {
  params: Promise<{ locale: string }>;
}

export async function generateMetadata({
  params,
}: LocalePricingPageProps): Promise<Metadata> {
  const { locale } = await params;
  return publicPageMetadata("/pricing", locale);
}

export default async function LocalePricingPage({
  params,
}: LocalePricingPageProps) {
  const { locale } = await params;
  // 无效 locale 段（如 /foobar 命中 [locale]）→ 404（[locale]/not-found.tsx）
  if (!isLocale(locale)) notFound();
  setRequestLocale(locale);
  const loc = locale;
  return (
    <>
      {/* 标准小写 hreflang（React hoist 到 <head>） */}
      <HreflangAlternates path="/pricing" />
      {/* 面包屑按 locale 输出（zh 指向 /zh 与 /zh/pricing） */}
      <JsonLd
        schema={breadcrumbSchema(
          [
            { name: loc === "zh" ? "首页" : "Home", url: localePath(loc, "/") },
            { name: loc === "zh" ? "定价" : "Pricing", url: localePath(loc, "/pricing") },
          ],
          loc
        )}
      />
      {/* 服务端注入套餐价格（与 /api/plans fallback、JSON-LD Offer 同源）：
          首屏价格随 SSR HTML 输出，客户端挂载后经 /api/plans 刷新 DB 覆盖值 */}
      <PricingPage initialPlans={getDefaultPlanInfo()} />
    </>
  );
}

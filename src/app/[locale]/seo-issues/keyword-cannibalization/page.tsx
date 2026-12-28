// ===== /seo-issues/keyword-cannibalization 的 locale 接线：metadata（canonical / OG / Twitter）+ 小写 hreflang =====
// 文案来自 src/lib/seo/landing-pages.ts（单一来源），不额外走 messages 命名空间。

import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { setRequestLocale } from "next-intl/server";
import { isLocale } from "@/i18n/config";
import { publicPageMetadata } from "@/lib/seo/public-metadata";
import HreflangAlternates from "@/components/HreflangAlternates";
import IssueLandingPage from "@/components/seo-issues/IssueLandingPage";

const PAGE_ID = "seo_issues_keyword_cannibalization";
const PATH = "/seo-issues/keyword-cannibalization";

interface LocalePageProps {
  params: Promise<{ locale: string }>;
}

export async function generateMetadata({
  params,
}: LocalePageProps): Promise<Metadata> {
  const { locale } = await params;
  return publicPageMetadata("/seo-issues/keyword-cannibalization", locale);
}

export default async function LocalePage({ params }: LocalePageProps) {
  const { locale } = await params;
  if (!isLocale(locale)) notFound();
  setRequestLocale(locale);
  return (
    <>
      <HreflangAlternates path={PATH} />
      <IssueLandingPage pageId={PAGE_ID} />
    </>
  );
}

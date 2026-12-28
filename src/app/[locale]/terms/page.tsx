// ===== /terms（en）· /zh/terms（zh）=====
// 复用 (default)/terms/page 内容组件（文案已走 messages 按 locale 输出）；
// 本文件负责 locale 接线与双语 metadata（title/description/og/canonical/hreflang）。

import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { setRequestLocale } from "next-intl/server";
import { isLocale } from "@/i18n/config";
import { publicPageMetadata } from "@/lib/seo/public-metadata";
import HreflangAlternates from "@/components/HreflangAlternates";
import TermsPage from "../../(default)/terms/page";

interface LocaleTermsPageProps {
  params: Promise<{ locale: string }>;
}

export async function generateMetadata({
  params,
}: LocaleTermsPageProps): Promise<Metadata> {
  const { locale } = await params;
  return publicPageMetadata("/terms", locale);
}

export default async function LocaleTermsPage({
  params,
}: LocaleTermsPageProps) {
  const { locale } = await params;
  // 无效 locale 段（如 /foobar 命中 [locale]）→ 404（[locale]/not-found.tsx）
  if (!isLocale(locale)) notFound();
  setRequestLocale(locale);
  return (
    <>
      {/* 标准小写 hreflang（React hoist 到 <head>） */}
      <HreflangAlternates path="/terms" />
      <TermsPage />
    </>
  );
}

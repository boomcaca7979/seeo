// ===== /changelog（en）· /zh/changelog（zh）=====
// 复用 (default)/changelog/page 内容组件；本文件负责 locale 接线与双语 metadata。

import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { setRequestLocale } from "next-intl/server";
import { isLocale } from "@/i18n/config";
import { publicPageMetadata } from "@/lib/seo/public-metadata";
import HreflangAlternates from "@/components/HreflangAlternates";
import ChangelogPage from "../../(default)/changelog/page";

interface LocaleChangelogPageProps {
  params: Promise<{ locale: string }>;
}

export async function generateMetadata({
  params,
}: LocaleChangelogPageProps): Promise<Metadata> {
  const { locale } = await params;
  return publicPageMetadata("/changelog", locale);
}

export default async function LocaleChangelogPage({
  params,
}: LocaleChangelogPageProps) {
  const { locale } = await params;
  if (!isLocale(locale)) notFound();
  setRequestLocale(locale);
  return (
    <>
      <HreflangAlternates path="/changelog" />
      <ChangelogPage />
    </>
  );
}

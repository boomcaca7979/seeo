// ===== /guides/how-to-track-keyword-rankings（en）· /zh/guides/how-to-track-keyword-rankings（zh）=====
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { setRequestLocale } from "next-intl/server";
import { isLocale } from "@/i18n/config";
import { publicPageMetadata } from "@/lib/seo/public-metadata";
import HreflangAlternates from "@/components/HreflangAlternates";
import GuideKeywordRankingsPage from "../../../(default)/guides/how-to-track-keyword-rankings/page";

interface LocaleGuideKeywordRankingsPageProps {
  params: Promise<{ locale: string }>;
}

export async function generateMetadata({
  params,
}: LocaleGuideKeywordRankingsPageProps): Promise<Metadata> {
  const { locale } = await params;
  return publicPageMetadata("/guides/how-to-track-keyword-rankings", locale);
}

export default async function LocaleGuideKeywordRankingsPage({
  params,
}: LocaleGuideKeywordRankingsPageProps) {
  const { locale } = await params;
  if (!isLocale(locale)) notFound();
  setRequestLocale(locale);
  return (
    <>
      <HreflangAlternates path="/guides/how-to-track-keyword-rankings" />
      <GuideKeywordRankingsPage />
    </>
  );
}

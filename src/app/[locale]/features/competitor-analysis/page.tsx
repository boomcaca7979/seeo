// ===== /features/competitor-analysis（en）· /zh/features/competitor-analysis（zh）=====
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { setRequestLocale } from "next-intl/server";
import { isLocale } from "@/i18n/config";
import { publicPageMetadata } from "@/lib/seo/public-metadata";
import HreflangAlternates from "@/components/HreflangAlternates";
import CompetitorAnalysisFeaturePage from "../../../(default)/features/competitor-analysis/page";

interface LocaleCompetitorAnalysisPageProps {
  params: Promise<{ locale: string }>;
}

export async function generateMetadata({
  params,
}: LocaleCompetitorAnalysisPageProps): Promise<Metadata> {
  const { locale } = await params;
  return publicPageMetadata("/features/competitor-analysis", locale);
}

export default async function LocaleCompetitorAnalysisPage({
  params,
}: LocaleCompetitorAnalysisPageProps) {
  const { locale } = await params;
  if (!isLocale(locale)) notFound();
  setRequestLocale(locale);
  return (
    <>
      <HreflangAlternates path="/features/competitor-analysis" />
      <CompetitorAnalysisFeaturePage />
    </>
  );
}

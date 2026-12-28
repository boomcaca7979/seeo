// ===== /features/keyword-research（en）· /zh/features/keyword-research（zh）=====
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { setRequestLocale } from "next-intl/server";
import { isLocale } from "@/i18n/config";
import { publicPageMetadata } from "@/lib/seo/public-metadata";
import HreflangAlternates from "@/components/HreflangAlternates";
import KeywordResearchFeaturePage from "../../../(default)/features/keyword-research/page";

interface LocaleKeywordResearchPageProps {
  params: Promise<{ locale: string }>;
}

export async function generateMetadata({
  params,
}: LocaleKeywordResearchPageProps): Promise<Metadata> {
  const { locale } = await params;
  return publicPageMetadata("/features/keyword-research", locale);
}

export default async function LocaleKeywordResearchPage({
  params,
}: LocaleKeywordResearchPageProps) {
  const { locale } = await params;
  if (!isLocale(locale)) notFound();
  setRequestLocale(locale);
  return (
    <>
      <HreflangAlternates path="/features/keyword-research" />
      <KeywordResearchFeaturePage />
    </>
  );
}

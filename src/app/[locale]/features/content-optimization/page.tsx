// ===== /features/content-optimization（en）· /zh/features/content-optimization（zh）=====
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { setRequestLocale } from "next-intl/server";
import { isLocale } from "@/i18n/config";
import { publicPageMetadata } from "@/lib/seo/public-metadata";
import HreflangAlternates from "@/components/HreflangAlternates";
import ContentOptimizationFeaturePage from "../../../(default)/features/content-optimization/page";

interface LocaleContentOptimizationPageProps {
  params: Promise<{ locale: string }>;
}

export async function generateMetadata({
  params,
}: LocaleContentOptimizationPageProps): Promise<Metadata> {
  const { locale } = await params;
  return publicPageMetadata("/features/content-optimization", locale);
}

export default async function LocaleContentOptimizationPage({
  params,
}: LocaleContentOptimizationPageProps) {
  const { locale } = await params;
  if (!isLocale(locale)) notFound();
  setRequestLocale(locale);
  return (
    <>
      <HreflangAlternates path="/features/content-optimization" />
      <ContentOptimizationFeaturePage />
    </>
  );
}

// ===== /alternatives/semrush（en）· /zh/alternatives/semrush（zh）=====
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { setRequestLocale } from "next-intl/server";
import { isLocale } from "@/i18n/config";
import { publicPageMetadata } from "@/lib/seo/public-metadata";
import HreflangAlternates from "@/components/HreflangAlternates";
import AlternativesPageContent from "@/components/AlternativesPageContent";

interface LocaleSemrushAlternativePageProps {
  params: Promise<{ locale: string }>;
}

export async function generateMetadata({
  params,
}: LocaleSemrushAlternativePageProps): Promise<Metadata> {
  const { locale } = await params;
  return publicPageMetadata("/alternatives/semrush", locale);
}

export default async function LocaleSemrushAlternativePage({
  params,
}: LocaleSemrushAlternativePageProps) {
  const { locale } = await params;
  if (!isLocale(locale)) notFound();
  setRequestLocale(locale);
  return (
    <>
      <HreflangAlternates path="/alternatives/semrush" />
      <AlternativesPageContent
        namespace="alternativesSemrush"
        path="/alternatives/semrush"
        competitor="Semrush"
      />
    </>
  );
}

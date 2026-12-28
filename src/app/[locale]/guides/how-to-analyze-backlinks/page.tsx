// ===== /guides/how-to-analyze-backlinks（en）· /zh/guides/how-to-analyze-backlinks（zh）=====
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { setRequestLocale } from "next-intl/server";
import { isLocale } from "@/i18n/config";
import { publicPageMetadata } from "@/lib/seo/public-metadata";
import HreflangAlternates from "@/components/HreflangAlternates";
import GuideBacklinkAnalysisPage from "../../../(default)/guides/how-to-analyze-backlinks/page";

interface LocaleGuideBacklinkAnalysisPageProps {
  params: Promise<{ locale: string }>;
}

export async function generateMetadata({
  params,
}: LocaleGuideBacklinkAnalysisPageProps): Promise<Metadata> {
  const { locale } = await params;
  return publicPageMetadata("/guides/how-to-analyze-backlinks", locale);
}

export default async function LocaleGuideBacklinkAnalysisPage({
  params,
}: LocaleGuideBacklinkAnalysisPageProps) {
  const { locale } = await params;
  if (!isLocale(locale)) notFound();
  setRequestLocale(locale);
  return (
    <>
      <HreflangAlternates path="/guides/how-to-analyze-backlinks" />
      <GuideBacklinkAnalysisPage />
    </>
  );
}

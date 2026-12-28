// ===== /guides/how-to-do-a-technical-seo-audit（en）· /zh/guides/how-to-do-a-technical-seo-audit（zh）=====
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { setRequestLocale } from "next-intl/server";
import { isLocale } from "@/i18n/config";
import { publicPageMetadata } from "@/lib/seo/public-metadata";
import HreflangAlternates from "@/components/HreflangAlternates";
import GuideTechnicalSeoAuditPage from "../../../(default)/guides/how-to-do-a-technical-seo-audit/page";

interface LocaleGuideTechnicalSeoAuditPageProps {
  params: Promise<{ locale: string }>;
}

export async function generateMetadata({
  params,
}: LocaleGuideTechnicalSeoAuditPageProps): Promise<Metadata> {
  const { locale } = await params;
  return publicPageMetadata("/guides/how-to-do-a-technical-seo-audit", locale);
}

export default async function LocaleGuideTechnicalSeoAuditPage({
  params,
}: LocaleGuideTechnicalSeoAuditPageProps) {
  const { locale } = await params;
  if (!isLocale(locale)) notFound();
  setRequestLocale(locale);
  return (
    <>
      <HreflangAlternates path="/guides/how-to-do-a-technical-seo-audit" />
      <GuideTechnicalSeoAuditPage />
    </>
  );
}

import JsonLd from "@/components/JsonLd";
import Navbar from "@/components/Navbar";
import Footer from "@/components/Footer";
import { getLocale, getTranslations } from "next-intl/server";
import { localePath } from "@/i18n/seo";
import { breadcrumbSchema } from "@/lib/seo/schema";

// ===== /privacy 内容组件（en: /privacy · zh: /zh/privacy）=====
// 文案走 messages（privacyPage）。支持邮箱 support@seeo.asia 已由 Creem 合规审核确认。

export default async function PrivacyPage() {
  const t = await getTranslations("privacyPage");
  const locale = (await getLocale()) as "en" | "zh";
  const lpath = localePath(locale, "/privacy");

  const collectItems = t.raw("collectItems") as string[];

  return (
    <div className="min-h-screen bg-paper">
      <Navbar />
      <JsonLd
        schema={breadcrumbSchema(
          [
            { name: t("title"), url: lpath },
          ],
          locale
        )}
      />
      <div className="mx-auto max-w-3xl px-6 py-16">
        <h1 className="font-mono text-3xl font-semibold text-ink mb-8">{t("title")}</h1>
        <div className="space-y-6 text-ink-60 leading-relaxed">
          <section>
            <h2 className="font-mono text-lg font-semibold text-ink mb-2">{t("sections.collect")}</h2>
            <p>{t("collectIntro")}</p>
            <ul className="mt-2 list-inside list-disc space-y-1">
              {collectItems.map((item) => (
                <li key={item}>{item}</li>
              ))}
            </ul>
          </section>
          <section>
            <h2 className="font-mono text-lg font-semibold text-ink mb-2">{t("sections.use")}</h2>
            <p>{t("use")}</p>
            <p className="mt-2">{t("analytics")}</p>
          </section>
          <section>
            <h2 className="font-mono text-lg font-semibold text-ink mb-2">{t("sections.storage")}</h2>
            <p>{t("storage")}</p>
            <p className="mt-2">{t("retention")}</p>
          </section>
          <section>
            <h2 className="font-mono text-lg font-semibold text-ink mb-2">{t("sections.cookies")}</h2>
            <p>{t("cookies")}</p>
          </section>
          <section>
            <h2 className="font-mono text-lg font-semibold text-ink mb-2">{t("sections.contact")}</h2>
            <p>{t("contact")}</p>
            <a
              href="mailto:support@seeo.asia"
              className="mt-2 inline-block font-mono text-sm text-ink underline decoration-line underline-offset-4 transition-colors hover:decoration-ink"
            >
              support@seeo.asia
            </a>
          </section>
          <p className="pt-8 border-t border-line text-sm text-ink-40">{t("lastUpdated")}</p>
        </div>
      </div>
      <Footer />
    </div>
  );
}

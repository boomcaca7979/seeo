import Link from "next/link";
import { getLocale, getTranslations } from "next-intl/server";
import { localePath } from "@/i18n/seo";

// ===== 首页「免费 SEO 查询」区块 =====
// 目的：让搜索「SEO 查询 / SEO 工具」的访客快速看懂一次免费技术检查查什么、
// 从哪里开始、能看到什么结果，并给出两个上下文内链（技术审计页 / 排名追踪指南）。
// 纯服务端渲染，文案走 messages.homeSeoCheck（en / zh 同步维护）。
// 不引入新卡片体系：沿用 site-shell + 标题 / 列表 / 文本链接的既有排版。

export default async function HomeSeoCheck() {
  const t = await getTranslations("homeSeoCheck");
  const locale = (await getLocale()) as "en" | "zh";
  const checks = t.raw("checks") as string[];

  return (
    <section
      aria-labelledby="home-seo-check-title"
      className="bg-card px-5 py-10 sm:px-8 sm:py-12"
    >
      <div className="site-shell">
        <div className="mx-auto max-w-3xl">
          <h2
            id="home-seo-check-title"
            className="text-balance text-center font-display text-2xl font-semibold tracking-tight text-ink sm:text-3xl"
          >
            {t("title")}
          </h2>
          <p className="mt-4 font-sans text-sm leading-relaxed text-ink-80">
            {t("body")}
          </p>
          <ul className="mt-4 grid grid-cols-1 gap-2 sm:grid-cols-2">
            {checks.map((item) => (
              <li
                key={item}
                className="flex items-start gap-2 font-sans text-sm leading-relaxed text-ink-60"
              >
                <span
                  aria-hidden
                  className="mt-2 h-1 w-1 flex-none rounded-full bg-accent"
                />
                {item}
              </li>
            ))}
          </ul>
          <div className="mt-6 flex flex-wrap gap-x-5 gap-y-2">
            <Link
              href={localePath(locale, "/features/seo-audit")}
              className="inline-flex items-center gap-2 font-sans text-sm font-semibold text-accent transition-colors hover:text-ink"
            >
              {t("auditLink")}
              <span aria-hidden>→</span>
            </Link>
            <Link
              href={localePath(locale, "/guides/how-to-track-keyword-rankings")}
              className="inline-flex items-center gap-2 font-sans text-sm font-semibold text-accent transition-colors hover:text-ink"
            >
              {t("guideLink")}
              <span aria-hidden>→</span>
            </Link>
          </div>
        </div>
      </div>
    </section>
  );
}

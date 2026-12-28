// ===== 公开双语营销页 metadata 统一入口（单一事实来源）=====
//
// 为什么有这个文件：
//   31 个双语营销路径此前各自在 [locale]/*/page.tsx 里 getTranslations + 手写
//   seoMetadata 参数，seo-issues 页面再各自从 landing-pages 取文案，测试又维护了
//   一份不完整的 PAGES 映射（漏掉 /contact、/changelog 与 10 个 /seo-issues*），
//   导致一批过短描述长期未被发现（BING-SEO-01）。
//
// 现在：
//   - 路径清单 PUBLIC_MARKETING_PATHS = 参与 locale 路由的公开营销路径（唯一清单），
//     sitemap.ts 直接由它派生，不再各写一份。
//   - 文案不搬家、不复制：
//       · 静态营销页 → messages/{en,zh}.json 的 <namespace>.meta
//       · /seo-issues* → src/lib/seo/landing-pages.ts（内容单一来源）
//       · 暂缓上线页（backlink checker / backlink analysis）→ 按开关切换
//         <namespace>.metaUnavailable，并统一覆写 robots=noindex, follow
//   - 每个页面保留独立 title / description；EN / ZH 独立维护。
//   - 页面不存在 / 文案缺失 / 无效 locale → 404 metadata（canonical:null），
//     绝不回退到首页文案，避免「共享默认值造成大量重复描述」。
//
// 注意：robots 覆盖必须放在 seoMetadata() 之后——seoMetadata 对营销页写入 index:true。

import type { Metadata } from "next";
import { defaultLocale, isLocale, type Locale } from "@/i18n/config";
import { seoMetadata } from "@/i18n/seo";
import { notFoundPageMetadata } from "@/lib/not-found-meta";
import { isPublicPathEnabled } from "@/lib/seo/public-tools";
import { landingCopy, landingPageByPath } from "@/lib/seo/landing-pages";
import enMessages from "../../../messages/en.json";
import zhMessages from "../../../messages/zh.json";

export interface PublicPageCopy {
  title: string;
  description: string;
}

/**
 * 全部公开双语营销路径（与 src/i18n/locale-routed-paths.ts 的 LOCALE_ROUTED_PATHS
 * 一一对应，契约测试强制相等）。包含当前「暂缓上线」的 2 条路径：
 * 它们仍是公开页面，只是输出 noindex 且不进 sitemap。
 */
export const PUBLIC_MARKETING_PATHS: readonly string[] = [
  "/",
  "/pricing",
  "/docs",
  "/features/seo-audit",
  "/features/rank-tracking",
  "/features/backlink-analysis",
  "/features/keyword-research",
  "/features/competitor-analysis",
  "/features/content-optimization",
  "/alternatives/semrush",
  "/alternatives/ahrefs",
  "/guides/how-to-do-a-technical-seo-audit",
  "/guides/how-to-track-keyword-rankings",
  "/guides/how-to-analyze-backlinks",
  "/tools/backlink-checker",
  "/seo-issues",
  "/seo-issues/duplicate-title-tags",
  "/seo-issues/missing-canonical",
  "/seo-issues/pages-not-indexed",
  "/seo-issues/broken-internal-links",
  "/seo-issues/sitemap-errors",
  "/seo-issues/slow-pages",
  "/seo-issues/thin-content",
  "/seo-issues/orphan-pages",
  "/seo-issues/keyword-cannibalization",
  "/about",
  "/privacy",
  "/terms",
  "/refund",
  "/contact",
  "/changelog",
];

/** 静态营销页 → messages 命名空间（文案在 <namespace>.meta / .metaUnavailable） */
const MESSAGE_NAMESPACES: Record<string, string> = {
  "/": "homePage",
  "/pricing": "pricingPage",
  "/docs": "docsPage",
  "/features/seo-audit": "seoAudit",
  "/features/rank-tracking": "rankTracking",
  "/features/backlink-analysis": "backlinks",
  "/features/keyword-research": "keywordResearch",
  "/features/competitor-analysis": "competitorAnalysis",
  "/features/content-optimization": "contentOptimization",
  "/alternatives/semrush": "alternativesSemrush",
  "/alternatives/ahrefs": "alternativesAhrefs",
  "/guides/how-to-do-a-technical-seo-audit": "guideTechnicalSeoAudit",
  "/guides/how-to-track-keyword-rankings": "guideKeywordRankings",
  "/guides/how-to-analyze-backlinks": "guideBacklinkAnalysis",
  "/tools/backlink-checker": "backlinkChecker",
  "/about": "aboutPage",
  "/privacy": "privacyPage",
  "/terms": "termsPage",
  "/refund": "refundPage",
  "/contact": "contactPage",
  "/changelog": "changelogPage",
};

type MetaEntry = { title?: unknown; description?: unknown };

function pickCopy(entry: MetaEntry | undefined): PublicPageCopy | null {
  if (!entry || typeof entry.title !== "string" || typeof entry.description !== "string") {
    return null;
  }
  const title = entry.title.trim();
  const description = entry.description.trim();
  return title && description ? { title, description } : null;
}

/** 读取静态营销页文案；暂缓上线页面优先取 metaUnavailable（如实描述当前状态） */
function resolveStaticCopy(
  path: string,
  locale: Locale,
  enabled: boolean
): PublicPageCopy | null {
  const namespace = MESSAGE_NAMESPACES[path];
  if (!namespace) return null;
  const tree = (locale === "zh" ? zhMessages : enMessages) as unknown as Record<
    string,
    { meta?: MetaEntry; metaUnavailable?: MetaEntry } | undefined
  >;
  const group = tree[namespace];
  if (!group) return null;
  const entry = enabled ? group.meta : group.metaUnavailable ?? group.meta;
  return pickCopy(entry);
}

/** 读取 /seo-issues* 文案（landing-pages.ts 单一来源） */
function resolveLandingCopy(path: string, locale: Locale): PublicPageCopy | null {
  const page = landingPageByPath(path);
  if (!page) return null;
  const copy = landingCopy(page, locale);
  return pickCopy({ title: copy.metaTitle, description: copy.metaDescription });
}

/**
 * 取某公开路径在指定 locale 下的 metadata 文案；未知路径返回 null。
 * enabled 默认按当前部署开关（public-tools.ts）取值；测试用它同时校验启用/停用两套文案。
 */
export function getPublicPageCopy(
  path: string,
  locale: Locale,
  enabled: boolean = isPublicPathEnabled(path)
): PublicPageCopy | null {
  return resolveStaticCopy(path, locale, enabled) ?? resolveLandingCopy(path, locale);
}

/**
 * 公开营销页统一 metadata 生成器。
 * - 无效 locale → 404 metadata（canonical:null）
 * - 未知路径 / 文案缺失 → 404 metadata（canonical:null），不回退首页文案
 * - 暂缓上线路径 → 保留 title/description/canonical/OG，但 robots=noindex, follow
 * - 其余路径 → seoMetadata() 输出 index/follow + canonical + OG + Twitter
 */
export async function publicPageMetadata(
  path: string,
  localeParam: string
): Promise<Metadata> {
  if (!isLocale(localeParam)) {
    return notFoundPageMetadata(defaultLocale);
  }
  const locale = localeParam;
  if (!PUBLIC_MARKETING_PATHS.includes(path)) {
    return notFoundPageMetadata(locale);
  }
  const copy = getPublicPageCopy(path, locale);
  if (!copy) {
    return notFoundPageMetadata(locale);
  }
  const metadata = seoMetadata(locale, path, copy.title, copy.description);
  if (!isPublicPathEnabled(path)) {
    return { ...metadata, robots: { index: false, follow: true } };
  }
  return metadata;
}

// ===== 站点结构化数据（JSON-LD）生成器 =====
// 纯函数，供 layout / page 渲染 <script type="application/ld+json"> 使用
//
// 原则：
//   - 只输出可由代码/配置验证的真实字段，不编造公司/账号/评分
//   - 价格唯一来源是 billing.ts 的 PLAN_PRICING（服务端权威价格表）
//   - Organization / WebSite 全站输出；SoftwareApplication 首页输出；
//     BreadcrumbList 公开子页面输出

import { PLAN_PRICING } from "@/lib/billing";

export const SITE_URL = "https://www.seeo.asia";
export const SITE_NAME = "SeeO";

// SoftwareApplication 按 locale 输出的文案（en 面向英文 SaaS 市场，zh 保持原中文）
const APP_TEXT = {
  en: {
    description:
      "SeeO is an all-in-one SEO analytics platform: keyword research, rank tracking, technical SEO audits, competitor analysis, and content optimization.",
    offers: [
      { key: "free", name: "Free", description: "Free plan: for personal site owners and beginners" },
      { key: "lite", name: "Lite", description: "Lite plan: 30-day membership, one-time purchase" },
      { key: "pro", name: "Pro", description: "Pro plan: 30-day membership, one-time purchase" },
    ] as const,
  },
  zh: {
    description:
      "SeeO 是一站式 SEO 数据分析平台，提供关键词研究、排名追踪、技术审计、竞品分析与内容优化。",
    offers: [
      { key: "free", name: "免费版", description: "免费版：适合个人站长和初学者" },
      { key: "lite", name: "Lite 版", description: "Lite 版：30 天会员，一次性购买" },
      { key: "pro", name: "专业版", description: "专业版：30 天会员，一次性购买" },
    ] as const,
  },
} as const;

/** Organization：真实可验证字段。
 * logo 用已部署的品牌 OG 图（/og.jpg，1200×630）——public/brand/ 下虽有方形
 * logo 源文件，但尚未纳入部署，引用会 404；email 为公开业务邮箱
 * （全站 footer/contact 实际展示）。无真实社媒账号，不加 sameAs（不编造）。 */
export function organizationSchema(locale?: "en" | "zh") {
  return {
    "@context": "https://schema.org",
    "@type": "Organization",
    name: SITE_NAME,
    url: SITE_URL,
    description:
      "SeeO is an independent all-in-one SEO analytics platform: keyword research, rank tracking, technical SEO audits, competitor analysis, and content optimization.",
    logo: {
      "@type": "ImageObject",
      url: `${SITE_URL}/og.jpg`,
      width: 1200,
      height: 630,
    },
    email: "support@seeo.asia",
    ...(locale ? { inLanguage: locale === "zh" ? "zh-CN" : "en" } : {}),
  };
}

/** WebSite：无站内搜索功能，不加 SearchAction */
export function websiteSchema(locale?: "en" | "zh") {
  return {
    "@context": "https://schema.org",
    "@type": "WebSite",
    name: SITE_NAME,
    url: SITE_URL,
    ...(locale ? { inLanguage: locale === "zh" ? "zh-CN" : "en" } : {}),
  };
}

/**
 * SoftwareApplication：SeeO 以 SaaS Web 应用形式呈现
 * offers 与 PLAN_PRICING 保持单一数据源（免费版 $0 + Lite/Pro 按月订阅，USD）
 * locale：en/zh 输出对应语言的 name/description（价格仍来自 PLAN_PRICING）
 */
export function softwareApplicationSchema(locale: "en" | "zh" = "zh") {
  const text = APP_TEXT[locale];
  const priceOf = (key: "free" | "lite" | "pro") =>
    key === "free"
      ? { price: "0", priceCurrency: "USD" }
      : {
          price: (PLAN_PRICING[key].amountCents / 100).toFixed(2),
          priceCurrency: PLAN_PRICING[key].currency,
        };
  const pricingUrl = locale === "zh" ? `${SITE_URL}/zh/pricing` : `${SITE_URL}/pricing`;

  const offers = text.offers.map((o) => ({
    "@type": "Offer",
    name: o.name,
    ...priceOf(o.key),
    url: pricingUrl,
    description: o.description,
  }));

  return {
    "@context": "https://schema.org",
    "@type": "SoftwareApplication",
    name: SITE_NAME,
    url: SITE_URL,
    applicationCategory: "BusinessApplication",
    operatingSystem: "Web",
    description: text.description,
    inLanguage: locale === "zh" ? "zh-CN" : "en",
    offers,
  };
}

// SoftwareApplication 按 feature 页输出的文案（en/zh 双语，文案硬编码与 APP_TEXT 同源管理）
const FEATURE_APP_TEXT = {
  seoAudit: {
    en: {
      name: "SeeO SEO Audit Tool",
      description:
        "SEO audit tool that crawls your site with SeeO's own crawler, runs 20+ technical checks per page, and generates a prioritized SEO audit report with a 0-100 health score. Checks are deterministic — no external AI provider is involved.",
    },
    zh: {
      name: "SeeO SEO 审计工具",
      description:
        "SeeO SEO 审计工具：自动抓取网站、运行 20+ 项技术检查，生成带 0-100 健康分与优先级修复建议的 SEO 审计报告。",
    },
  },
  rankTracking: {
    en: {
      name: "SeeO Rank Tracker",
      description:
        "SEO rank tracker with daily keyword rank tracking by keyword, location, and device — SERP positions, ranking history, and volatility alerts. Requires SerpApi to be configured and enabled server-side; no ranking data is returned until then.",
    },
    zh: {
      name: "SeeO 排名追踪器",
      description:
        "SeeO 排名追踪器：按关键词、地区与设备每日追踪 Google 排名，记录排名历史并在排名波动时自动提醒。需在服务端配置并启用 SerpApi；未配置时不返回任何排名数据。",
    },
  },
  backlinks: {
    en: {
      name: "SeeO Backlink Analysis Tool",
      description:
        "Backlink analysis tool and SEO backlink checker: total backlinks, referring domains, Domain Rank, dofollow ratio, and anchor text analysis.",
    },
    zh: {
      name: "SeeO 外链分析工具",
      description:
        "SeeO 外链分析工具：查询总外链、引用域、Domain Rank、dofollow 比例与锚文本分布，评估外链质量。",
    },
  },
  keywordResearch: {
    en: {
      name: "SeeO Keyword Research Tool",
      description:
        "Keyword research tool that expands a seed term into related keywords and returns search volume, SEO difficulty, CPC, competition, search intent, and trend for each term. Market metrics require DataForSEO to be configured and enabled server-side; until then they are unavailable rather than estimated.",
    },
    zh: {
      name: "SeeO 关键词研究工具",
      description:
        "SeeO 关键词研究工具：从一个种子词扩展出相关关键词，并返回每个词的搜索量、SEO 难度、CPC、竞争度、搜索意图与趋势。搜索量、难度、CPC 等市场指标需在服务端配置并启用 DataForSEO；未配置时不提供这些指标，也不做估算。",
    },
  },
  competitorAnalysis: {
    en: {
      name: "SeeO Competitor Analysis Tool",
      description:
        "Competitor analysis tool that discovers who ranks for your keywords, then shows the keyword gap and shared versus unique terms between your site and a rival. SERP discovery requires SerpApi to be configured and enabled server-side; without it only manual competitor domains are available.",
    },
    zh: {
      name: "SeeO 竞品分析工具",
      description:
        "SeeO 竞品分析工具：发现与你在同一批关键词上竞争的域名，并对比你与竞品之间的关键词差距、共同词与独占词。SERP 竞品发现需在服务端配置并启用 SerpApi；未配置时仅可手动管理竞品域名。",
    },
  },
  contentOptimization: {
    en: {
      name: "SeeO Content Optimization Tool",
      description:
        "Content optimization tool that scores a page or draft for on-page SEO, readability, keyword density, heading structure, internal and external links, and image alt text.",
    },
    zh: {
      name: "SeeO 内容优化工具",
      description:
        "SeeO 内容优化工具：对页面或草稿进行页面 SEO、可读性、关键词密度、标题结构、内外链与图片 alt 评分，并给出优化建议。",
    },
  },
} as const;

export type FeatureAppKey = keyof typeof FEATURE_APP_TEXT;

/**
 * SoftwareApplication（feature 能力页）：每个 /features/* 页输出对应模块的 SoftwareApplication，
 * 与 WebPage / BreadcrumbList / FAQPage 并存。url 传 locale 相对路径（含 /zh 前缀）。
 */
export function featureAppSchema(
  page: FeatureAppKey,
  url: string,
  locale: "en" | "zh"
) {
  const text = FEATURE_APP_TEXT[page][locale];
  return {
    "@context": "https://schema.org",
    "@type": "SoftwareApplication",
    name: text.name,
    url: `${SITE_URL}${url}`,
    applicationCategory: "SEO Software",
    operatingSystem: "Web",
    description: text.description,
    inLanguage: locale === "zh" ? "zh-CN" : "en",
  };
}

/** WebApplication：公开免费工具页（如 /tools/*）。
 * 仅用于「无需账号即可直接使用」的真实可用工具；offers 价格固定为 0（免费预览），
 * 不声明评分、安装量等无法验证的字段。url 传 locale 相对路径（含 /zh 前缀）。 */
export function webApplicationSchema(
  input: {
    name: string;
    description: string;
    url: string;
  },
  locale: "en" | "zh" = "en"
) {
  return {
    "@context": "https://schema.org",
    "@type": "WebApplication",
    name: input.name,
    description: input.description,
    url: `${SITE_URL}${input.url}`,
    applicationCategory: "SEO Software",
    operatingSystem: "Web",
    browserRequirements: "Requires JavaScript",
    inLanguage: locale === "zh" ? "zh-CN" : "en",
    offers: {
      "@type": "Offer",
      price: "0",
      priceCurrency: "USD",
    },
  };
}

/** BreadcrumbList：items 为 [首页, ...层级页面]，url 传相对路径（以 / 开头）。
 * 绝对 URL 统一不带尾部斜杠（与 sitemap / canonical 形式一致） */
export function breadcrumbSchema(
  items: Array<{ name: string; url: string }>,
  locale?: "en" | "zh"
) {
  return {
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    ...(locale ? { inLanguage: locale === "zh" ? "zh-CN" : "en" } : {}),
    itemListElement: items.map((item, i) => ({
      "@type": "ListItem",
      position: i + 1,
      name: item.name,
      item: `${SITE_URL}${item.url === "/" ? "" : item.url.replace(/\/+$/, "")}`,
    })),
  };
}

/** AboutPage：品牌实体页（/about） */
export function aboutPageSchema(
  input: {
    name: string;
    description: string;
    url: string;
  },
  locale?: "en" | "zh"
) {
  return {
    "@context": "https://schema.org",
    "@type": "AboutPage",
    name: input.name,
    description: input.description,
    url: `${SITE_URL}${input.url}`,
    ...(locale ? { inLanguage: locale === "zh" ? "zh-CN" : "en" } : {}),
    mainEntity: {
      "@type": "Organization",
      name: SITE_NAME,
      url: SITE_URL,
    },
  };
}

/** WebPage：功能能力页（/features/*） */
export function webPageSchema(
  input: {
    name: string;
    description: string;
    url: string;
  },
  locale?: "en" | "zh"
) {
  return {
    "@context": "https://schema.org",
    "@type": "WebPage",
    name: input.name,
    description: input.description,
    url: `${SITE_URL}${input.url}`,
    ...(locale ? { inLanguage: locale === "zh" ? "zh-CN" : "en" } : {}),
    isPartOf: { "@type": "WebSite", name: SITE_NAME, url: SITE_URL },
  };
}

/**
 * FAQPage：仅当页面实际渲染相同 FAQ 内容时使用。
 * faqs 数据源必须与页面渲染共用同一常量，保证 HTML 内容 = JSON-LD。
 */
export function faqPageSchema(
  url: string,
  faqs: Array<{ q: string; a: string }>,
  locale?: "en" | "zh"
) {
  return {
    "@context": "https://schema.org",
    "@type": "FAQPage",
    url: `${SITE_URL}${url}`,
    ...(locale ? { inLanguage: locale === "zh" ? "zh-CN" : "en" } : {}),
    mainEntity: faqs.map((f) => ({
      "@type": "Question",
      name: f.q,
      acceptedAnswer: { "@type": "Answer", text: f.a },
    })),
  };
}

/** Article：教学 / 指南类页面（/guides/*）使用。
 * headline/description 来自页面渲染文案，url 传相对路径（以 / 开头）。 */
export function articleSchema(
  input: {
    name: string;
    description: string;
    url: string;
  },
  locale: "en" | "zh" = "en"
) {
  return {
    "@context": "https://schema.org",
    "@type": "Article",
    headline: input.name,
    description: input.description,
    inLanguage: locale === "zh" ? "zh-CN" : "en",
    mainEntityOfPage: {
      "@type": "WebPage",
      "@id": `${SITE_URL}${input.url}`,
    },
    publisher: {
      "@type": "Organization",
      name: SITE_NAME,
      url: SITE_URL,
    },
  };
}

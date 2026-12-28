// ===== SeeO 站点公开页 metadata 契约测试（BING-SEO-01 重写）=====
// 背景：Bing Webmaster Tools 指出大量页面 meta description 过短；根因之一是旧测试的
// PAGES 映射只覆盖 20 条路径，漏掉 /contact、/changelog 与 10 个 /seo-issues*，
// 且把中文描述也按 120 字符下限校验，导致 37–64 字的短描述长期未被发现。
//
// 现在测试直接消费统一入口 src/lib/seo/public-metadata.ts（= 页面真正调用的函数），
// 逐项验证 31 条公开双语路径 × EN/ZH：
//   1. 路径清单与 locale 路由白名单一致（单一来源，防漂移）
//   2. 每个可索引 URL 有非空 title/description；无模板占位符
//   3. 长度：EN 120–160 字符；ZH 50–90 字符（按 String.length 计）
//   4. 全站 title/description 唯一（含暂缓上线页的启用/停用两套文案）
//   5. EN 不含 CJK、ZH 必须为中文（防语言混用）
//   6. canonical / og:url / og:locale / OG / Twitter / robots 正确
//   7. hreflang 三向（en / zh-CN / x-default）与页面实际渲染的小写属性
//   8. sitemap：只收录启用路径的规范 URL（EN 无前缀 + ZH /zh），与 canonical 一一对应，
//      不包含暂缓上线页与私有路径
//   9. fallback：未知路径 / 无效 locale 返回 404 metadata（canonical:null），不回退首页文案
//  10. 暂缓上线页（DataForSEO 未配置）输出 metaUnavailable 文案 + noindex, follow
//  11. 私有页面（/app /login /signup /admin /payment /share 等）保持 noindex 且不进 sitemap

import { describe, it, expect, vi } from "vitest";
import { createElement } from "react";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { renderToStaticMarkup } from "react-dom/server";
import enMessages from "../../messages/en.json";
import zhMessages from "../../messages/zh.json";
import { LOCALE_ROUTED_PATHS } from "./locale-routed-paths";
import { hreflangAlternates, localePath, localeUrl } from "./seo";
import {
  PUBLIC_MARKETING_PATHS,
  getPublicPageCopy,
  publicPageMetadata,
} from "@/lib/seo/public-metadata";
import { isPublicPathEnabled } from "@/lib/seo/public-tools";
import HreflangAlternates from "../components/HreflangAlternates";
import sitemap from "../app/sitemap";

// notFoundPageMetadata() 走 next-intl getTranslations；这里按真实 messages 解析命名空间。
vi.mock("next-intl/server", async () => {
  const en = (await import("../../messages/en.json")).default as Record<string, unknown>;
  const zh = (await import("../../messages/zh.json")).default as Record<string, unknown>;
  return {
    getTranslations: async (arg?: { locale?: string; namespace?: string }) => {
      const table = arg?.locale === "zh" ? zh : en;
      let node: unknown = table;
      for (const part of (arg?.namespace ?? "").split(".").filter(Boolean)) {
        node = (node as Record<string, unknown> | undefined)?.[part];
      }
      return (key: string) =>
        (node as Record<string, string> | undefined)?.[key] ?? key;
    },
  };
});

const LOCALES = ["en", "zh"] as const;
const read = (rel: string) =>
  readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf-8");

const ENABLED_PATHS = PUBLIC_MARKETING_PATHS.filter((p) => isPublicPathEnabled(p));
const DISABLED_PATHS = PUBLIC_MARKETING_PATHS.filter((p) => !isPublicPathEnabled(p));
const HAS_CJK = /[\u4e00-\u9fff]/;
const PLACEHOLDER = /\{[^}]+\}|\bTODO\b|\bTBD\b|lorem ipsum|占位符|placeholder/i;
const DESC_RANGE = { en: [120, 160], zh: [50, 90] } as const;
const TITLE_MAX = 75;

describe("公开路径清单（单一来源）", () => {
  it("PUBLIC_MARKETING_PATHS 无重复，且与 LOCALE_ROUTED_PATHS 完全一致", () => {
    expect(new Set(PUBLIC_MARKETING_PATHS).size).toBe(PUBLIC_MARKETING_PATHS.length);
    expect([...PUBLIC_MARKETING_PATHS].sort()).toEqual(
      [...LOCALE_ROUTED_PATHS].sort()
    );
  });

  it("当前部署：29 条可索引路径 + 2 条暂缓上线路径（backlink checker / backlink analysis）", () => {
    expect(ENABLED_PATHS.length).toBe(29);
    expect([...DISABLED_PATHS].sort()).toEqual([
      "/features/backlink-analysis",
      "/tools/backlink-checker",
    ]);
  });
});

describe("公开页 metadata 完整性（真实调用 publicPageMetadata）", () => {
  for (const locale of LOCALES) {
    for (const path of PUBLIC_MARKETING_PATHS) {
      it(`[${locale}] ${path} title/description 非空、无占位符且语言正确`, async () => {
        const meta = await publicPageMetadata(path, locale);
        expect(typeof meta.title).toBe("string");
        expect(typeof meta.description).toBe("string");
        const title = meta.title as string;
        const description = meta.description as string;

        expect(title.trim().length, `${locale} ${path} title 为空`).toBeGreaterThan(0);
        expect(description.trim().length, `${locale} ${path} description 为空`).toBeGreaterThan(0);
        expect(description).not.toBe(title);
        expect(title.length, `${locale} ${path} title 过长`).toBeLessThanOrEqual(TITLE_MAX);
        expect(PLACEHOLDER.test(title), `${locale} ${path} title 含占位符`).toBe(false);
        expect(PLACEHOLDER.test(description), `${locale} ${path} description 含占位符`).toBe(false);

        if (locale === "en") {
          expect(HAS_CJK.test(title), `EN ${path} title 混入中文`).toBe(false);
          expect(HAS_CJK.test(description), `EN ${path} description 混入中文`).toBe(false);
        } else {
          expect(HAS_CJK.test(title), `ZH ${path} title 不是中文`).toBe(true);
          expect(HAS_CJK.test(description), `ZH ${path} description 不是中文`).toBe(true);
          expect((description.match(/[\u4e00-\u9fff]/g) ?? []).length).toBeGreaterThanOrEqual(20);
        }
      });

      it(`[${locale}] ${path} description 长度在目标区间（${DESC_RANGE[locale].join("-")}）`, async () => {
        const meta = await publicPageMetadata(path, locale);
        const description = meta.description as string;
        const [min, max] = DESC_RANGE[locale];
        expect(description.length, `${locale} ${path} description 过短`).toBeGreaterThanOrEqual(min);
        expect(description.length, `${locale} ${path} description 过长`).toBeLessThanOrEqual(max);
      });
    }
  }
});

describe("全站 title / description 唯一性（含启用/停用两套文案）", () => {
  it("所有公开页 title 互不相同", async () => {
    const entries: Array<[string, string]> = [];
    for (const locale of LOCALES) {
      for (const path of PUBLIC_MARKETING_PATHS) {
        const meta = await publicPageMetadata(path, locale);
        entries.push([`${locale} ${path}`, meta.title as string]);
      }
    }
    const values = entries.map(([, v]) => v);
    expect(new Set(values).size, "存在重复 title").toBe(values.length);
  });

  it("所有公开页 description 互不相同（含暂缓上线页的启用文案与停用文案）", async () => {
    const entries: Array<[string, string]> = [];
    for (const locale of LOCALES) {
      for (const path of PUBLIC_MARKETING_PATHS) {
        const meta = await publicPageMetadata(path, locale);
        entries.push([`${locale} ${path}`, meta.description as string]);
        // 暂缓上线页还要保证「启用后」的 meta 文案同样合规且不与任何描述重复
        if (!isPublicPathEnabled(path)) {
          const enabledCopy = getPublicPageCopy(path, locale, true);
          expect(enabledCopy, `${locale} ${path} 缺少启用态文案`).not.toBeNull();
          const [min, max] = DESC_RANGE[locale];
          expect(enabledCopy!.description.length).toBeGreaterThanOrEqual(min);
          expect(enabledCopy!.description.length).toBeLessThanOrEqual(max);
          entries.push([`${locale} ${path} (enabled)`, enabledCopy!.description]);
        }
      }
    }
    const values = entries.map(([, v]) => v);
    expect(new Set(values).size, "存在重复 description").toBe(values.length);
    // description 不得直接复用任一页面 title
    const titles = new Set<string>();
    for (const locale of LOCALES) {
      for (const path of PUBLIC_MARKETING_PATHS) {
        titles.add((await publicPageMetadata(path, locale)).title as string);
      }
    }
    for (const [label, v] of entries) {
      expect(titles.has(v), `${label} description 与某页 title 相同`).toBe(false);
    }
  });
});

describe("canonical / OpenGraph / Twitter / robots 输出", () => {
  for (const locale of LOCALES) {
    for (const path of PUBLIC_MARKETING_PATHS) {
      it(`[${locale}] ${path} canonical/OG/Twitter/robots 正确`, async () => {
        const meta = await publicPageMetadata(path, locale);
        const title = meta.title as string;
        const description = meta.description as string;

        expect(meta.alternates?.canonical).toBe(localePath(locale, path));
        expect(meta.openGraph?.url).toBe(localeUrl(locale, path));
        expect(meta.openGraph?.siteName).toBe("SeeO");
        expect(meta.openGraph?.locale).toBe(locale === "zh" ? "zh_CN" : "en_US");
        expect(meta.openGraph?.title).toBe(title);
        expect(meta.openGraph?.description).toBe(description);
        expect(meta.openGraph?.images).toEqual([
          { url: "/og.jpg", width: 1200, height: 630, alt: title },
        ]);
        expect((meta.twitter as { card?: string } | undefined)?.card).toBe("summary_large_image");
        expect(meta.twitter?.title).toBe(title);
        expect(meta.twitter?.description).toBe(description);
        expect(meta.twitter?.images).toEqual(["/og.jpg"]);

        if (isPublicPathEnabled(path)) {
          expect(meta.robots).toMatchObject({ index: true, follow: true });
        } else {
          expect(meta.robots).toEqual({ index: false, follow: true });
        }
      });
    }
  }
});

describe("Hreflang 三向对应（en / zh-CN / x-default → en）", () => {
  for (const path of PUBLIC_MARKETING_PATHS) {
    it(`${path} hreflang 与 canonical 一致`, () => {
      const alternates = hreflangAlternates(path);
      expect(alternates).toEqual([
        { hreflang: "en", href: localeUrl("en", path) },
        { hreflang: "zh-CN", href: localeUrl("zh", path) },
        { hreflang: "x-default", href: localeUrl("en", path) },
      ]);
      // 双向互指：EN 与 ZH 页面各自都能在 hreflang 集合里找到自己的 canonical
      const hrefs = alternates.map((a) => a.href);
      expect(hrefs).toContain(localeUrl("en", path));
      expect(hrefs).toContain(localeUrl("zh", path));
    });
  }

  it("页面组件实际渲染小写 hreflang 属性（非 camelCase hrefLang）", () => {
    const html = renderToStaticMarkup(createElement(HreflangAlternates, { path: "/pricing" }));
    expect(html).toContain('hreflang="en"');
    expect(html).toContain('hreflang="zh-CN"');
    expect(html).toContain('hreflang="x-default"');
    expect(html).toContain(`href="${localeUrl("en", "/pricing")}"`);
    expect(html).toContain(`href="${localeUrl("zh", "/pricing")}"`);
    expect(html).not.toContain("hrefLang");
  });
});

describe("sitemap.xml：只收录规范 URL", () => {
  const entries = sitemap();

  it("数量 = 可索引路径 × 2 语言；URL 互不重复", () => {
    expect(entries.length).toBe(ENABLED_PATHS.length * 2);
    const urls = entries.map((e) => e.url);
    expect(new Set(urls).size).toBe(urls.length);
  });

  it("URL 集合与可索引路径的 EN/ZH canonical 完全一致", () => {
    const expected = ENABLED_PATHS.flatMap((path) => [
      localeUrl("en", path),
      localeUrl("zh", path),
    ]).sort();
    const actual = entries.map((e) => e.url).sort();
    expect(actual).toEqual(expected);
  });

  it("每条 entry 附完整三向 hreflang alternates", () => {
    for (const path of ENABLED_PATHS) {
      for (const locale of LOCALES) {
        const url = localeUrl(locale, path);
        const entry = entries.find((e) => e.url === url);
        expect(entry, `sitemap 缺少 ${url}`).toBeDefined();
        expect(entry!.alternates).toEqual({
          languages: {
            en: localeUrl("en", path),
            "zh-CN": localeUrl("zh", path),
            "x-default": localeUrl("en", path),
          },
        });
      }
    }
  });

  it("不包含暂缓上线页、认证页与私有路径", () => {
    const urls = entries.map((e) => e.url);
    for (const path of DISABLED_PATHS) {
      expect(urls).not.toContain(localeUrl("en", path));
      expect(urls).not.toContain(localeUrl("zh", path));
    }
    for (const privatePath of [
      "/login",
      "/signup",
      "/app",
      "/admin",
      "/payment",
      "/unsubscribe",
      "/share/keyword-strategy/example",
      "/api/health",
    ]) {
      expect(urls.some((u) => u.includes(privatePath)), `sitemap 泄漏私有路径 ${privatePath}`).toBe(false);
    }
  });

  it("每条 sitemap URL 的 canonical 指向自身且允许索引", async () => {
    for (const path of ENABLED_PATHS) {
      for (const locale of LOCALES) {
        const meta = await publicPageMetadata(path, locale);
        expect(meta.alternates?.canonical).toBe(localePath(locale, path));
        expect(meta.robots).toMatchObject({ index: true, follow: true });
      }
    }
  });
});

describe("fallback：页面不存在 / 无效 locale 返回安全 404 metadata", () => {
  it("未知公开路径不回退首页文案，canonical 显式置 null", async () => {
    for (const locale of LOCALES) {
      for (const path of ["/this-page-does-not-exist", "/seo-issues/not-a-real-issue"]) {
        const meta = await publicPageMetadata(path, locale);
        expect(meta.alternates).toEqual({ canonical: null });
        const notFound = (locale === "zh" ? zhMessages : enMessages).notFoundPage as {
          title: string;
          desc: string;
        };
        expect(meta.title).toBe(notFound.title);
        expect(meta.description).toBe(notFound.desc);
        // 不得把 404 声明为可索引
        expect(meta.robots).toBeUndefined();
        expect(meta.openGraph).toEqual({
          locale: locale === "zh" ? "zh_CN" : "en_US",
        });
      }
    }
  });

  it("无效 locale 段（/de/pricing）返回 404 metadata，不输出英文营销文案", async () => {
    const meta = await publicPageMetadata("/pricing", "de");
    expect(meta.alternates).toEqual({ canonical: null });
    expect(meta.description).toBe(enMessages.notFoundPage.desc);
    expect(meta.robots).toBeUndefined();
  });

  it("未知路径的文案解析返回 null（不共享首页默认值）", () => {
    expect(getPublicPageCopy("/not-registered", "en")).toBeNull();
    expect(getPublicPageCopy("/not-registered", "zh")).toBeNull();
  });
});

describe("暂缓上线页：如实描述当前状态 + noindex, follow", () => {
  it("外链检查器使用 metaUnavailable 文案，且 robots noindex", async () => {
    for (const locale of LOCALES) {
      const meta = await publicPageMetadata("/tools/backlink-checker", locale);
      const expected =
        locale === "zh"
          ? zhMessages.backlinkChecker.metaUnavailable.description
          : enMessages.backlinkChecker.metaUnavailable.description;
      expect(meta.description).toBe(expected);
      expect(meta.robots).toEqual({ index: false, follow: true });
    }
  });

  it("外链分析 feature 页使用 backlinks.metaUnavailable 文案，且 robots noindex", async () => {
    for (const locale of LOCALES) {
      const meta = await publicPageMetadata("/features/backlink-analysis", locale);
      const expected =
        locale === "zh"
          ? zhMessages.backlinks.metaUnavailable.description
          : enMessages.backlinks.metaUnavailable.description;
      expect(meta.description).toBe(expected);
      expect(meta.robots).toEqual({ index: false, follow: true });
    }
  });
});

describe("认证页（noindex）本地化与不重复", () => {
  const auth = (locale: "en" | "zh") => {
    const ns = (locale === "en" ? enMessages : zhMessages).authPage as Record<string, string>;
    return {
      "/login": { title: ns.loginTitle, description: ns.loginDescription },
      "/signup": { title: ns.signupTitle, description: ns.signupDescription },
    };
  };

  it("EN/ZH 文案语言正确，且不与任何公开营销页 title/description 重复", async () => {
    const marketing: Array<{ title: string; description: string }> = [];
    for (const locale of LOCALES) {
      for (const path of PUBLIC_MARKETING_PATHS) {
        const meta = await publicPageMetadata(path, locale);
        marketing.push({ title: meta.title as string, description: meta.description as string });
      }
    }
    for (const locale of LOCALES) {
      for (const [path, meta] of Object.entries(auth(locale))) {
        expect(meta.title.trim().length).toBeGreaterThan(0);
        expect(meta.description.trim().length).toBeGreaterThan(0);
        if (locale === "en") {
          expect(HAS_CJK.test(meta.title)).toBe(false);
          expect(HAS_CJK.test(meta.description)).toBe(false);
        } else {
          expect(HAS_CJK.test(meta.title)).toBe(true);
          expect(HAS_CJK.test(meta.description)).toBe(true);
        }
        for (const m of marketing) {
          expect(meta.title, `${locale} ${path} 与营销页 title 重复`).not.toBe(m.title);
          expect(meta.description, `${locale} ${path} 与营销页 description 重复`).not.toBe(
            m.description
          );
        }
      }
    }
  });
});

describe("私有页面索引策略（不得暴露给索引）", () => {
  it("(default) 根布局兜底 robots noindex，且 /login /signup /payment 均在私有布局下", () => {
    const layout = read("../app/(default)/layout.tsx");
    expect(layout).toMatch(/robots:\s*\{[\s\S]*?index:\s*false/);
  });

  it("admin 布局显式 noindex, nofollow", () => {
    const admin = read("../app/(default)/admin/layout.tsx");
    expect(admin).toMatch(/robots:\s*\{\s*index:\s*false,\s*follow:\s*false\s*\}/);
  });

  it("私有动态分享页（/share/keyword-strategy/[token]）有页面级 description 且 noindex, nofollow", () => {
    const share = read("../app/(default)/share/keyword-strategy/[token]/page.tsx");
    expect(share).toMatch(/description:\s*"/);
    expect(share).toMatch(/robots:\s*\{\s*index:\s*false,\s*follow:\s*false\s*\}/);
  });

  it("robots.txt 禁止抓取 /app /api /payment，并声明 sitemap", () => {
    const robots = read("../app/robots.ts");
    for (const p of ["/app", "/api", "/payment"]) {
      expect(robots).toContain(`"${p}"`);
    }
    expect(robots).toContain("sitemap.xml");
  });
});

// ===== 公开外链功能发布门禁契约（BING-SEO-03）=====
//
// 安全原则（fail-closed）：外链检查器 / 外链分析页只有在
//   ① Owner 显式开启 BACKLINK_CHECKER_ENABLED=true 且
//   ② DataForSEO 凭据已配置（isDataForSeoConfigured）
// 同时成立时才对外可用。任一条件缺失都必须保持停用：
//   noindex + 不进 sitemap + unavailable 文案 + 不输出宣称可用的 Schema + 不显示表单/导流 CTA。
//
// 三个场景：
//   A：开关 false + DataForSEO 未配置（生产默认）→ 停用
//   B：开关 true  + DataForSEO 未配置           → 仍然停用（本轮修复的配置门禁缺陷）
//   C：开关 true  + DataForSEO 配置就绪（虚构测试值）→ 才允许启用
//
// 本文件只读 env 与源码；C 场景仅做环境就绪判定，不调用任何真实 DataForSEO / 数据库。

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const ENV_KEYS = ["BACKLINK_CHECKER_ENABLED", "DATAFORSEO_LOGIN", "DATAFORSEO_PASSWORD"] as const;
const ORIGINAL_ENV: Record<string, string | undefined> = Object.fromEntries(
  ENV_KEYS.map((k) => [k, process.env[k]])
);

const CHECKER_PATH = "/tools/backlink-checker";
const ANALYSIS_PATH = "/features/backlink-analysis";
const DISABLED = [CHECKER_PATH, ANALYSIS_PATH];

async function loadModules() {
  vi.resetModules();
  const tools = await import("./public-tools");
  const metadata = await import("./public-metadata");
  const sitemap = (await import("@/app/sitemap")).default;
  const route = await import("@/app/api/tools/backlink-checker/route");
  return { tools, metadata, sitemap, route };
}

function setEnv(flag: boolean, dataForSeo: boolean) {
  for (const k of ENV_KEYS) delete process.env[k];
  if (flag) process.env.BACKLINK_CHECKER_ENABLED = "true";
  if (dataForSeo) {
    process.env.DATAFORSEO_LOGIN = "test-login";
    process.env.DATAFORSEO_PASSWORD = "test-password";
  }
}

type SitemapFn = typeof import("@/app/sitemap").default;

function sitemapUrls(sitemapFn: SitemapFn): string[] {
  return sitemapFn().map((e) => e.url);
}

beforeEach(() => {
  vi.resetModules();
  for (const k of ENV_KEYS) delete process.env[k];
});

afterEach(() => {
  for (const k of ENV_KEYS) {
    if (ORIGINAL_ENV[k] === undefined) delete process.env[k];
    else process.env[k] = ORIGINAL_ENV[k];
  }
});

describe("场景 A：开关 false + DataForSEO 未配置（生产默认）", () => {
  it("isPublicPathEnabled=false，DISABLED_PUBLIC_PATHS 含两条路径", async () => {
    setEnv(false, false);
    const { tools } = await loadModules();
    expect(tools.BACKLINK_CHECKER_ENABLED).toBe(false);
    expect(tools.DISABLED_PUBLIC_PATHS).toEqual(DISABLED);
    expect(tools.isPublicPathEnabled(CHECKER_PATH)).toBe(false);
    expect(tools.isPublicPathEnabled(ANALYSIS_PATH)).toBe(false);
    expect(tools.isPublicPathEnabled("/features/rank-tracking")).toBe(true);
  });

  it("metadata=noindex,follow + metaUnavailable 文案；sitemap 不含两条路径（58 条）", async () => {
    setEnv(false, false);
    const { metadata, sitemap } = await loadModules();
    for (const path of DISABLED) {
      for (const locale of ["en", "zh"] as const) {
        const disabledCopy = metadata.getPublicPageCopy(path, locale, false);
        const enabledCopy = metadata.getPublicPageCopy(path, locale, true);
        expect(disabledCopy).not.toBeNull();
        expect(enabledCopy).not.toBeNull();
        expect(disabledCopy).not.toEqual(enabledCopy);

        const m = await metadata.publicPageMetadata(path, locale);
        expect(m.robots).toEqual({ index: false, follow: true });
        expect(m.description).toBe(disabledCopy!.description);
        expect(m.alternates?.canonical).toBeTruthy();
      }
    }
    const urls = sitemapUrls(sitemap);
    expect(urls).toHaveLength(58);
    expect(urls).not.toContain(`https://www.seeo.asia${CHECKER_PATH}`);
    expect(urls).not.toContain(`https://www.seeo.asia/zh${CHECKER_PATH}`);
    expect(urls).not.toContain(`https://www.seeo.asia${ANALYSIS_PATH}`);
    expect(urls).not.toContain(`https://www.seeo.asia/zh${ANALYSIS_PATH}`);
  });

  it("API 接口 fail-closed：未启用时直接 503 CHECKER_UNAVAILABLE（不进入限流/DB/provider）", async () => {
    setEnv(false, false);
    const { route } = await loadModules();
    const res = await route.POST(
      new Request("http://localhost/api/tools/backlink-checker", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ domain: "example.com" }),
      })
    );
    expect(res.status).toBe(503);
    const body = (await res.json()) as { code: string };
    expect(body.code).toBe("CHECKER_UNAVAILABLE");
  });
});

describe("场景 B：只设 BACKLINK_CHECKER_ENABLED=true 而 DataForSEO 未配置（配置门禁缺陷回归）", () => {
  it("仍然停用：开关意图为 true 但启用判定为 false", async () => {
    setEnv(true, false);
    const { tools } = await loadModules();
    expect(tools.BACKLINK_CHECKER_SWITCH_ENABLED).toBe(true);
    expect(tools.isDataForSeoConfigured()).toBe(false);
    expect(tools.BACKLINK_CHECKER_ENABLED).toBe(false);
    expect(tools.DISABLED_PUBLIC_PATHS).toEqual(DISABLED);
    expect(tools.isPublicPathEnabled(CHECKER_PATH)).toBe(false);
    expect(tools.isPublicPathEnabled(ANALYSIS_PATH)).toBe(false);
  });

  it("metadata=noindex,follow + metaUnavailable 文案；sitemap 仍不含两条路径（58 条）", async () => {
    setEnv(true, false);
    const { metadata, sitemap } = await loadModules();
    for (const path of DISABLED) {
      for (const locale of ["en", "zh"] as const) {
        const m = await metadata.publicPageMetadata(path, locale);
        expect(m.robots).toEqual({ index: false, follow: true });
        expect(m.description).toBe(metadata.getPublicPageCopy(path, locale, false)!.description);
      }
    }
    const urls = sitemapUrls(sitemap);
    expect(urls).toHaveLength(58);
    expect(urls).not.toContain(`https://www.seeo.asia${CHECKER_PATH}`);
    expect(urls).not.toContain(`https://www.seeo.asia/zh${ANALYSIS_PATH}`);
  });

  it("API 接口同样 fail-closed（503 CHECKER_UNAVAILABLE）", async () => {
    setEnv(true, false);
    const { route } = await loadModules();
    const res = await route.POST(
      new Request("http://localhost/api/tools/backlink-checker", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ domain: "example.com" }),
      })
    );
    expect(res.status).toBe(503);
    expect(((await res.json()) as { code: string }).code).toBe("CHECKER_UNAVAILABLE");
  });
});

describe("场景 C：开关 true + DataForSEO 配置就绪（虚构测试值）才允许启用", () => {
  it("启用：DISABLED_PUBLIC_PATHS 为空，isPublicPathEnabled=true", async () => {
    setEnv(true, true);
    const { tools } = await loadModules();
    expect(tools.BACKLINK_CHECKER_SWITCH_ENABLED).toBe(true);
    expect(tools.isDataForSeoConfigured()).toBe(true);
    expect(tools.BACKLINK_CHECKER_ENABLED).toBe(true);
    expect(tools.DISABLED_PUBLIC_PATHS).toEqual([]);
    expect(tools.isPublicPathEnabled(CHECKER_PATH)).toBe(true);
    expect(tools.isPublicPathEnabled(ANALYSIS_PATH)).toBe(true);
  });

  it("metadata 转 index + 启用态文案；sitemap 收录 EN/ZH 两条路径（62 条）", async () => {
    setEnv(true, true);
    const { metadata, sitemap } = await loadModules();
    for (const path of DISABLED) {
      for (const locale of ["en", "zh"] as const) {
        const enabledCopy = metadata.getPublicPageCopy(path, locale, true);
        const m = await metadata.publicPageMetadata(path, locale);
        expect(m.robots).toMatchObject({ index: true, follow: true });
        expect(m.description).toBe(enabledCopy!.description);
        expect(m.description).not.toBe(
          metadata.getPublicPageCopy(path, locale, false)!.description
        );
      }
    }
    const urls = sitemapUrls(sitemap);
    expect(urls).toHaveLength(62);
    expect(urls).toContain(`https://www.seeo.asia${CHECKER_PATH}`);
    expect(urls).toContain(`https://www.seeo.asia/zh${CHECKER_PATH}`);
    expect(urls).toContain(`https://www.seeo.asia${ANALYSIS_PATH}`);
    expect(urls).toContain(`https://www.seeo.asia/zh${ANALYSIS_PATH}`);
  });

  it("dataforseo.ts 复用的 isDataForSeoConfigured 与门禁判定同源", async () => {
    setEnv(true, true);
    vi.resetModules();
    const { isDataForSeoConfigured } = await import("./dataforseo");
    expect(isDataForSeoConfigured()).toBe(true);
  });
});

describe("页面级开关契约（Schema 输出 / 工具表单 / CTA 与同一常量联动）", () => {
  const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf-8");
  const analysis = read("../../app/(default)/features/backlink-analysis/page.tsx");
  const checker = read("../../app/(default)/tools/backlink-checker/page.tsx");

  it("/features/backlink-analysis：FAQPage 与 SoftwareApplication 均包裹在 BACKLINK_CHECKER_ENABLED 内", () => {
    expect(analysis).toMatch(
      /\{BACKLINK_CHECKER_ENABLED && \(\s*<>\s*<JsonLd schema=\{faqPageSchema\(lpath, faqs, locale\)\} \/>\s*<JsonLd schema=\{featureAppSchema\("backlinks", lpath, locale\)\} \/>\s*<\/>\s*\)\}/
    );
    // 页面不再有无条件输出：去掉被 gate 的那一处后不应残留其它 featureAppSchema / faqPageSchema 引用
    const occurrences = (re: RegExp) => (analysis.match(re) ?? []).length;
    expect(occurrences(/featureAppSchema\(/g)).toBe(1);
    expect(occurrences(/faqPageSchema\(/g)).toBe(1);
  });

  it("/features/backlink-analysis：停用态底部「使用外链分析」CTA 随开关隐藏", () => {
    // CTA 卡片必须包在 BACKLINK_CHECKER_ENABLED 条件内
    expect(analysis).toMatch(
      /\{BACKLINK_CHECKER_ENABLED && \(\s*<div className="mt-8 card-a p-6 text-center">[\s\S]*?t\("cta\.title"\)[\s\S]*?<\/div>\s*\)\}/
    );
  });

  it("/tools/backlink-checker：表单 / WebApplication / FAQPage / CTA 均由 enabled 或同一开关控制", () => {
    expect(checker).toContain("const enabled = BACKLINK_CHECKER_ENABLED;");
    expect(checker).toMatch(/\{enabled && \(\s*<JsonLd\s+schema=\{webApplicationSchema\(/);
    expect(checker).toContain("{enabled && faqs.length > 0 && <JsonLd schema={faqPageSchema(");
    expect(checker).toMatch(/\{enabled \? \(\s*<BacklinkChecker \/>/);
    // 停用态不渲染指向另一个停用页面的 CTA
    expect(checker).toMatch(
      /\{isPublicPathEnabled\(FEATURE_BACKLINK_ANALYSIS_PATH\) && \(/
    );
  });

  it("BACKLINK_CHECKER_ENABLED 只由 public-tools.ts 一处判定（页面/接口不各自读 env）", () => {
    expect(analysis).not.toContain("process.env.BACKLINK_CHECKER_ENABLED");
    expect(checker).not.toContain("process.env.BACKLINK_CHECKER_ENABLED");
    const route = read("../../app/api/tools/backlink-checker/route.ts");
    expect(route).not.toContain("process.env.BACKLINK_CHECKER_ENABLED");
    expect(route).toContain('if (!BACKLINK_CHECKER_ENABLED) return fail("CHECKER_UNAVAILABLE");');
  });
});

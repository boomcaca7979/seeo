// ===== /llms.txt 暂缓页下线行为测试（真实调用 GET）=====
//
// llms.txt 面向 AI crawler 公开分发站点 URL 清单。暂缓上线的公开页
// （/features/backlink-analysis 等）已被 noindex 且移出 sitemap，
// 这里也不得继续对外提供其 URL——否则等于给爬虫一份「被排除页面」的入口清单。
// 开关开启且 DataForSEO 已配置时才恢复。两个条件缺一即 fail-closed 停用
// （见 src/lib/seo/public-tools.ts）；flag 判定在模块作用域，故用 resetModules + env 切换。

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const ENV_KEYS = ["BACKLINK_CHECKER_ENABLED", "DATAFORSEO_LOGIN", "DATAFORSEO_PASSWORD"] as const;
const ORIGINAL_ENV = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));

async function loadRoute() {
  vi.resetModules();
  return import("./route");
}

beforeEach(() => {
  vi.resetModules();
  // 每个用例从「未配置任何相关 env」起步，模拟生产默认状态
  for (const k of ENV_KEYS) delete process.env[k];
});

afterEach(() => {
  for (const k of ENV_KEYS) {
    if (ORIGINAL_ENV[k] === undefined) delete process.env[k];
    else process.env[k] = ORIGINAL_ENV[k];
  }
});

describe("/llms.txt 暂缓路径下线", () => {
  it("场景 A：开关关闭且未配置 DataForSEO（生产默认）：不含任何 backlink-analysis URL，其余 URL 保留", async () => {
    const { GET } = await loadRoute();
    const res = GET();
    const body = await res.text();
    expect(body).not.toContain("/features/backlink-analysis");
    expect(body).toContain(`${"https://www.seeo.asia"}/pricing`);
    expect(body).toContain(`${"https://www.seeo.asia"}/features/seo-audit`);
    expect(body).toContain(`${"https://www.seeo.asia"}/login`);
  });

  it("场景 B：只设 BACKLINK_CHECKER_ENABLED=true 而 DataForSEO 未配置：仍然停用（fail-closed）", async () => {
    process.env.BACKLINK_CHECKER_ENABLED = "true";
    const { GET } = await loadRoute();
    const body = await (await GET()).text();
    expect(body).not.toContain("/features/backlink-analysis");
  });

  it("场景 C：开关开启且 DataForSEO 配置就绪（虚构测试值，不发起任何外部请求）：两条 backlink-analysis URL 恢复", async () => {
    process.env.BACKLINK_CHECKER_ENABLED = "true";
    process.env.DATAFORSEO_LOGIN = "test-login";
    process.env.DATAFORSEO_PASSWORD = "test-password";
    const { GET } = await loadRoute();
    const body = await (await GET()).text();
    expect(body).toContain("https://www.seeo.asia/features/backlink-analysis");
    expect(body).toContain("https://www.seeo.asia/zh/features/backlink-analysis");
    expect(body).toContain("Pro plan only");
  });
});

# SeeO — BING-SEO-04 生产发布范围隔离审查 / 部署清单

> 任务：`BING-SEO-04：SeeO 生产发布范围隔离审查`
> 依据：BING-SEO-01 / 02 / 03 实际修改记录 + 当前工作区逐 hunk 只读复核
> 本轮性质：**只读审查**。未修改任何业务代码，未执行 staging / commit / push / 部署，未复制项目或创建工作区副本，未修改数据库。

---

## 1. Git 基线（本轮开始记录）

| 项目 | 值 |
|---|---|
| 项目路径 | `/Users/boomcaca/projects/SeeO` |
| 分支 | `main` |
| HEAD 完整 SHA | `d0d33fba795a65466601b8e7ff8d3373899cbc64` |
| staged diff | 空（`git diff --cached` 无输出） |
| 工作区条目 | `git status --short` 101 行 = 3 个既有删除（`D`）+ 50 个已修改（`M`）+ 48 个未跟踪条目（`??`） |
| unstaged diff 统计 | `53 files changed, 808 insertions(+), 1386 deletions(-)`（53 = 50 个 M + 3 个既有删除） |
| `git diff --check` | 空（退出码 0，无空白错误） |
| 已跟踪文件改动范围 | 仅 `messages/*` 与 `src/**`；`package.json` / lock / `next.config.ts` / `tsconfig.json` / `eslint.config.mjs` / `vitest.config.ts` / `vercel.json` / `src/proxy.ts` / `src/i18n/seo.ts` / `src/app/robots.ts` / `src/app/llms.txt/route.ts` / `src/components/HreflangAlternates.tsx` **均未改** |
| 已提交前置依赖 | `HreflangAlternates` 所在提交 `3a4ba4d` 已是 HEAD 的祖先（`git merge-base --is-ancestor 3a4ba4d HEAD` 为真），无需随本批发布 |

**任务前基线（用于判定「原始状态」）**：BING-SEO-01 §2 记录，在 SEO 批次开始前 `git diff --stat` 仅为 `3 files changed, 419 deletions(-)`（即 3 个已删除文档），staged 为空，**没有任何已修改文件**。因此当前 50 个 `M` 文件全部由 BING-SEO-01/02/03 产生，不存在批次开始前遗留的「已修改业务文件」。

### 1.1 本地数据库 SHA-256（本轮开始）

| 数据库 | SHA-256 |
|---|---|
| `data/seeo.db` | `c5325b8038c89afb3f841324661d85fcc44ba7b4a1948c7f503694cb562ca4c9` |
| `.next/standalone/data/seeo.db` | `c5325b8038c89afb3f841324661d85fcc44ba7b4a1948c7f503694cb562ca4c9` |
| `data/seeo-ui-preview.db` | `78584c51162e9ef8f942ad22d8e3bc17404c2d856abde4a7c66332d687d5ecd4` |
| `data/seeo-ui-preview-b2.db` | `ad2173970ccab2fdbaa3a08785aa55140733dccd84eddc7283f3fe962371b869` |
| `data/seeo-admin-preview.db` | `cd97a205ab483975079010c00496c9c6c928b3fd146ede6efd19f6150f7a2351` |
| `.workbuddy/dev-shadow/seeo-phase1.db` | `8fa1ccdfcb2ffdbff519e6b8250449a188f22dc3210438cab8cae7f72f9355d9` |
| `.workbuddy/dev-shadow-guest/seeo-guest.db` | `0e7c59694555207c58b77fa83f9e1c09a3cfe31930f8ce55beacf694ea2d8d9d` |
| `/tmp/seeo-gate3-a.db`（隔离副本） | `cd97a205ab483975079010c00496c9c6c928b3fd146ede6efd19f6150f7a2351` |
| `/tmp/seeo-gate3-b.db`（隔离副本） | `cd97a205ab483975079010c00496c9c6c928b3fd146ede6efd19f6150f7a2351` |
| `/tmp/seeo-gate3-c.db`（隔离副本） | `cd97a205ab483975079010c00496c9c6c928b3fd146ede6efd19f6150f7a2351` |

（`data/seeo-admin-preview.db` 的当前哈希 `cd97a205…` 是 BING-SEO-01 期间一次本地预览服务写入造成的，已在 BING-SEO-01 §2 与 BING-SEO-02 中披露；该文件被 `.gitignore` 忽略，不进构建产物、不进生产。BING-SEO-03 与 BING-SEO-04 均未再改动任何数据库。）

---

## 2. 本次 SEO 修改文件总览

| 分组 | 数量 | 组成 | 是否随本次发布 |
|---|---:|---|---|
| **A. 本次 SEO 生产代码必需变更** | **47** | 45 个源码文件（44 修改 + 1 新增 `public-metadata.ts`）+ 2 个翻译文件（`messages/en.json`、`messages/zh.json`） | **必须进入生产发布** |
| **B. 本次 SEO 测试与验证代码** | **5** | 4 个修改测试 + 1 个新增测试 `public-tools.test.ts` | 建议进入仓库（自动化测试，不参与生产运行时） |
| **C. 本次 SEO 报告 / CSV / 外链计划文档** | **6** | 5 个已存在 + 本清单 1 个 | 仅仓库交付文档（非生产部署必需） |
| **D. 任务前已存在、与 SEO 无关的修改 / 删除 / 未跟踪** | 3 删除 + 45 未跟踪条目（展开 205 个文件） | 既有产品需求文档删除、`seo-growth/`、旧 `docs/*`、`evidence/` 等 | **不允许混入本次发布** |

计数校验：`3 D + 50 M + 48 ?? 条目 = 101` 行；`50 M = 45 A 代码/翻译 + 4 B 测试 + 1 B? ` 见下核对 —— 实际：

- `M` 共 50 = A 组 44 个源码修改 + 2 个翻译修改 + B 组 4 个测试修改 = 50 ✓
- `??` 共 48 条目 = A 组 1 个新源码 + B 组 1 个新测试 + C 组 1 个 `docs/seo/` 目录（含 6 个文件）+ D 组 45 个既有条目 ✓
- 本次 SEO 相关文件总数：**47 (A) + 5 (B) + 6 (C) = 58 个文件**

---

## 3. 逐个文件核对与变更归属

> 判定字段说明：
> - **原始状态**：BING-SEO-01 开始前。`clean` = HEAD 版本且无未提交修改；`—` = 文件尚不存在。
> - **非 SEO 改动**：指是否混有「既有产品修改」（BING-SEO 批次之外的业务修改）。
> - **发布**：`YES` = 进入生产发布；`YES(仓库)` = 仅进仓库；`NO` = 不进入本次发布。

### 3.1 A 组：SEO 生产代码必需变更（47 个文件，发布 = YES）

| 文件路径 | 原始状态 | 当前状态 | SEO 相关改动 | 非 SEO 改动 | 是否应进入发布 | 说明 |
|---|---|---|---|---|---|---|
| `messages/en.json` | clean | M | SEO-01：新增 `homePage.meta` / `pricingPage.meta`；重写 21 个静态页 `meta.description`；`backlinks`、`backlinkChecker` 新增/更新 `metaUnavailable`；`backlinks.meta`、`backlinks.metaUnavailable`。SEO-02：`alternativesSemrush/Ahrefs.providerNote`。SEO-03：`hero.badge/subtitle`、`features.cards` 排名卡 `desc`、3 个功能页 FAQ、alternatives intro/FAQ/对比表 `seeo` 行、`backlinks.freeTool` 扁平化 | **无**（批次外产品修改 0；含 SEO-03 产品可见文案修订，见 §4.1） | YES | **MIXED（批次内多子任务）**，必须整文件随批发布 |
| `messages/zh.json` | clean | M | 同上（中文对应；首页 meta 59 字） | **无**（同上） | YES | 与 `en.json` 键结构必须同步 |
| `src/lib/seo/public-metadata.ts` | —（新增） | ?? | SEO-01 统一 metadata 入口：`PUBLIC_MARKETING_PATHS`(31)、`getPublicPageCopy`、`publicPageMetadata`；停用页 noindex+`metaUnavailable`；未知路径/无效 locale 返回 404 metadata | 无 | YES | **新增源文件，不能遗漏**；被 31 个页面、layout、sitemap 依赖 |
| `src/lib/seo/public-tools.ts` | clean | M | SEO-03 fail-closed 门禁：`isDataForSeoConfigured()` + `BACKLINK_CHECKER_SWITCH_ENABLED` + `BACKLINK_CHECKER_ENABLED = 开关 && 已配置` | 无（行 37–55 全部为门禁语义） | YES | 所有页面 / metadata / sitemap / llms / API 的唯一开关源 |
| `src/lib/seo/dataforseo.ts` | clean | M | SEO-03：`isDataForSeoConfigured` 改为从 `./public-tools` re-export（避免两处判定漂移） | 无 | YES | 必须与 `public-tools.ts` 同批 |
| `src/lib/seo/schema.ts` | clean | M | SEO-03：`seoAudit` 英文描述移除 "AI SEO audit tool"（改为自建爬虫、无外部 AI）；SEO-02：`rankTracking` / `keywordResearch` / `competitorAnalysis` 的 EN/ZH SoftwareApplication 描述加 Provider 前提 | 无 | YES | **MIXED（批次内 02+03）**，整文件发布 |
| `src/lib/seo/landing-pages.ts` | clean | M | SEO-01：仅重写 10 个 `/seo-issues*` 落地页 EN/ZH `metaDescription` | 无（正文/标题/检测项字段未动） | YES | 被 `public-metadata.ts` 引用 |
| `src/lib/seo/indexnow-map.ts` | clean | M | SEO-01：`SEO_SHARED_FILES` 加 `public-metadata.ts`；`TRIGGER_OVERRIDES` 收窄 `landing-pages.ts` 到 10 个路径；`NEVER_TRIGGER_FILES` 加 `public-tools.ts` 与 `messages/*.json`；`MESSAGE_NAMESPACE_PATHS` 加 `homePage`/`pricingPage`（38 key） | 无 | YES | 仅被 `scripts/` 与测试引用，不参与运行时渲染；属于仓库内 SEO 归因配置，随批发布（无害）。存在 1 处过期注释（见 §10） |
| `src/app/sitemap.ts` | clean | M | SEO-01：删除手写 `bilingualPaths`，改为 `PUBLIC_MARKETING_PATHS.filter(p => !DISABLED_PUBLIC_PATHS.includes(p))` | 无 | YES | 必须与 `public-metadata.ts`、`public-tools.ts` 同批 |
| `src/app/manifest.ts` | clean | M | SEO-03：`description` 由 "AI-powered SEO platform" 改为真实能力描述 | 无 | YES | 与 `seoAudit` 去 AI 表述一致 |
| `src/app/api/tools/backlink-checker/route.ts` | clean | M | SEO-03：`POST` 开头 `if (!BACKLINK_CHECKER_ENABLED) return fail("CHECKER_UNAVAILABLE")`（503） | 无 | YES | Provider fail-closed 的 API 侧闭环 |
| `src/app/[locale]/layout.tsx` | clean | M | SEO-01：删除重复 `metaText`，改用 `getPublicPageCopy("/", loc)` | 无 | YES | 兜底 metadata 来源切换 |
| `src/app/[locale]/page.tsx` | clean | M | SEO-01：改用 `publicPageMetadata("/", locale)`，保留 `business-profile-verification` | 无 | YES | 首页 metadata |
| `src/app/[locale]/pricing/page.tsx` | clean | M | SEO-01：删除内联 `pricingMeta`，改用 `publicPageMetadata("/pricing", locale)` | 无 | YES | — |
| `src/app/[locale]/about/page.tsx` | clean | M | SEO-01：`generateMetadata` → `publicPageMetadata("/about", locale)` | 无 | YES | — |
| `src/app/[locale]/contact/page.tsx` | clean | M | SEO-01：同上（`/contact`） | 无 | YES | — |
| `src/app/[locale]/docs/page.tsx` | clean | M | SEO-01：同上（`/docs`） | 无 | YES | — |
| `src/app/[locale]/changelog/page.tsx` | clean | M | SEO-01：同上（`/changelog`） | 无 | YES | — |
| `src/app/[locale]/privacy/page.tsx` | clean | M | SEO-01：同上（`/privacy`） | 无 | YES | — |
| `src/app/[locale]/terms/page.tsx` | clean | M | SEO-01：同上（`/terms`） | 无 | YES | — |
| `src/app/[locale]/refund/page.tsx` | clean | M | SEO-01：同上（`/refund`） | 无 | YES | — |
| `src/app/[locale]/alternatives/semrush/page.tsx` | clean | M | SEO-01：`generateMetadata` → `publicPageMetadata("/alternatives/semrush", locale)` | 无 | YES | 正文 providerNote 由组件读 messages |
| `src/app/[locale]/alternatives/ahrefs/page.tsx` | clean | M | SEO-01：同上（`/alternatives/ahrefs`） | 无 | YES | — |
| `src/app/[locale]/features/seo-audit/page.tsx` | clean | M | SEO-01：同上（`/features/seo-audit`） | 无 | YES | — |
| `src/app/[locale]/features/rank-tracking/page.tsx` | clean | M | SEO-01：同上（`/features/rank-tracking`） | 无 | YES | — |
| `src/app/[locale]/features/backlink-analysis/page.tsx` | clean | M | SEO-01：同上（`/features/backlink-analysis`），停用态 noindex 逻辑移入统一入口 | 无 | YES | 与 `(default)` 页面的 schema/CTA 门控配套 |
| `src/app/[locale]/features/keyword-research/page.tsx` | clean | M | SEO-01：同上（`/features/keyword-research`） | 无 | YES | — |
| `src/app/[locale]/features/competitor-analysis/page.tsx` | clean | M | SEO-01：同上（`/features/competitor-analysis`） | 无 | YES | — |
| `src/app/[locale]/features/content-optimization/page.tsx` | clean | M | SEO-01：同上（`/features/content-optimization`） | 无 | YES | — |
| `src/app/[locale]/guides/how-to-do-a-technical-seo-audit/page.tsx` | clean | M | SEO-01：同上（`/guides/how-to-do-a-technical-seo-audit`） | 无 | YES | — |
| `src/app/[locale]/guides/how-to-track-keyword-rankings/page.tsx` | clean | M | SEO-01：同上（`/guides/how-to-track-keyword-rankings`） | 无 | YES | — |
| `src/app/[locale]/guides/how-to-analyze-backlinks/page.tsx` | clean | M | SEO-01：同上（`/guides/how-to-analyze-backlinks`） | 无 | YES | — |
| `src/app/[locale]/seo-issues/page.tsx` | clean | M | SEO-01：`generateMetadata` → `publicPageMetadata("/seo-issues", locale)` | 无 | YES | 文案来自 `landing-pages.ts` |
| `src/app/[locale]/seo-issues/duplicate-title-tags/page.tsx` | clean | M | SEO-01：同上（`/seo-issues/duplicate-title-tags`） | 无 | YES | — |
| `src/app/[locale]/seo-issues/missing-canonical/page.tsx` | clean | M | SEO-01：同上（`/seo-issues/missing-canonical`） | 无 | YES | — |
| `src/app/[locale]/seo-issues/pages-not-indexed/page.tsx` | clean | M | SEO-01：同上（`/seo-issues/pages-not-indexed`） | 无 | YES | — |
| `src/app/[locale]/seo-issues/broken-internal-links/page.tsx` | clean | M | SEO-01：同上（`/seo-issues/broken-internal-links`） | 无 | YES | — |
| `src/app/[locale]/seo-issues/sitemap-errors/page.tsx` | clean | M | SEO-01：同上（`/seo-issues/sitemap-errors`） | 无 | YES | — |
| `src/app/[locale]/seo-issues/slow-pages/page.tsx` | clean | M | SEO-01：同上（`/seo-issues/slow-pages`） | 无 | YES | — |
| `src/app/[locale]/seo-issues/thin-content/page.tsx` | clean | M | SEO-01：同上（`/seo-issues/thin-content`） | 无 | YES | — |
| `src/app/[locale]/seo-issues/orphan-pages/page.tsx` | clean | M | SEO-01：同上（`/seo-issues/orphan-pages`） | 无 | YES | — |
| `src/app/[locale]/seo-issues/keyword-cannibalization/page.tsx` | clean | M | SEO-01：同上（`/seo-issues/keyword-cannibalization`） | 无 | YES | — |
| `src/app/[locale]/tools/backlink-checker/page.tsx` | clean | M | SEO-01：`generateMetadata` → `publicPageMetadata("/tools/backlink-checker", locale)`（停用/启用文案切换统一入口处理） | 无 | YES | — |
| `src/app/(default)/features/backlink-analysis/page.tsx` | clean | M | SEO-02：`WebPage.description` 停用态改用 `unavailableNotice`；FAQPage/SoftwareApplication 仅在 `BACKLINK_CHECKER_ENABLED` 输出。SEO-03：底部「开始使用外链分析」CTA 仅在启用态渲染 | 无 | YES | **MIXED（批次内 02+03）** |
| `src/app/(default)/tools/backlink-checker/page.tsx` | clean | M | SEO-02：停用态 CTA 仅在 `isPublicPathEnabled("/features/backlink-analysis")` 时渲染（不再指向同为停用的页面） | 无 | YES | 停用态本就不渲染表单 |
| `src/app/(default)/share/keyword-strategy/[token]/page.tsx` | clean | M | SEO-01：补充页面级 `description`（保持 `robots: noindex,nofollow`） | 无 | YES | 私有动态分享页，仅 metadata 一行 |
| `src/components/AlternativesPageContent.tsx` | clean | M | SEO-02：对比表下方新增 `providerNote` 渲染行（1 行） | 无 | YES | 依赖 `messages` 中两条 `providerNote` |

### 3.2 B 组：SEO 测试与验证代码（5 个文件，建议进入仓库，非生产运行时）

| 文件路径 | 原始状态 | 当前状态 | SEO 相关改动 | 非 SEO 改动 | 是否应进入发布 | 说明 |
|---|---|---|---|---|---|---|
| `src/i18n/seo-metadata.test.ts` | clean | M（+367/−230） | SEO-01 按新契约整体重写（237 个用例）：路径清单、长度、唯一性、canonical/OG/Twitter、hreflang 小写属性、sitemap 58 条、404 fallback、停用页 noindex、私有页 | 无 | YES(仓库) | 随 A 组同仓库提交更安全 |
| `src/lib/seo/indexnow-map.test.ts` | clean | M（6 行） | SEO-01：命名空间计数 36 → 38 | 无 | YES(仓库) | 与 `indexnow-map.ts` 同步 |
| `src/lib/seo/landing-pages.test.ts` | clean | M（6 行） | SEO-01：H11 改为断言 `PUBLIC_MARKETING_PATHS` 含全部 H 路径 | 无 | YES(仓库) | 与 `sitemap.ts` 改法同步 |
| `src/app/llms.txt/route.test.ts` | clean | M（28 行） | SEO-03：三场景（默认停用 / 只设开关仍停用 / 开关+DataForSEO 就绪）+ env 清理与还原 | 无 | YES(仓库) | 对应 fail-closed 契约 |
| `src/lib/seo/public-tools.test.ts` | —（新增） | ?? | SEO-03 新增 13 用例：A/B/C 三场景（`isPublicPathEnabled`、`DISABLED_PUBLIC_PATHS`、metadata、sitemap 58/62、API 503）+ 页面 schema/CTA 门控源码契约 | 无 | YES(仓库) | **新增测试，不能遗漏** |

### 3.3 C 组：SEO 报告 / CSV / 外链计划文档（6 个文件，仅仓库交付，非生产部署必需）

| 文件路径 | 原始状态 | 当前状态 | 内容 | 是否进入生产部署 | 说明 |
|---|---|---|---|---|---|
| `docs/seo/reports/2026-12-28-bing-seo-remediation/FINAL_REPORT.md` | — | ?? | BING-SEO-01 最终报告 | **否**（仓库文档） | 审计报告 |
| `docs/seo/reports/2026-12-28-bing-seo-remediation/METADATA_AUDIT.csv` | — | ?? | 65 行 metadata 修复前后对照（58 可索引 + 4 停用 + 3 私有抽样） | **否** | 内部审计 CSV |
| `docs/seo/reports/2026-12-28-bing-seo-remediation/BACKLINK_GROWTH_PLAN.md` | — | ?? | 外链增长计划（BING-SEO-01 创建，BING-SEO-03 修订为 A–E 五类 + 月度指标） | **否** | 运营文档，**不是生产代码**；引用它不会改变线上行为 |
| `docs/seo/reports/2026-12-28-bing-seo-remediation/RELEASE_GATE_REVIEW.md` | — | ?? | BING-SEO-02 门禁审查（§1–§12）+ BING-SEO-03 最终验证（§13） | **否** | 门禁记录 |
| `docs/seo/reports/2026-12-28-bing-seo-remediation/FINAL_RELEASE_DECISION.md` | — | ?? | 五阶段状态 + 九项验收 + GO 结论（附 auth 例外） | **否** | 决策文档 |
| `docs/seo/reports/2026-12-28-bing-seo-remediation/BING_SEO_DEPLOY_MANIFEST.md` | — | ?? | **本文件**（BING-SEO-04 部署清单） | **否** | 本轮新建 |

> 说明：这 6 个文档位于 `docs/` 下，不参与 Next.js 构建产物（未被 `src/` import，也不在 `public/`），因此**不会进入生产部署内容**；它们仅为仓库交付物。

### 3.4 D 组：任务前已存在、与 SEO 无关的内容（必须排除）

| 类型 | 数量 | 具体内容 | 处理 |
|---|---:|---|---|
| 已删除（既有） | 3 | `SEO平台产品需求文档.docx`、`SeeO-产品需求文档.md`、`SeeO-设计文档-V2.md`（`git status` 显示 ` D`，为任务前 Owner 的删除） | **不恢复、不暂存**；不得因「清理工作区」而 restore |
| 未跟踪条目（既有，展开 205 个文件） | 45 个条目 | 见 §5 清单（`docs/reports/`、6 个 `docs/*-2026-11*.md`、`evidence/`、`seo-growth/` 30 项、`scripts/e2e/`、`scripts/income-sync.mjs`、`v1.yaml`、`v2.yaml`、`v3.yaml`、`nds2h3u0`、`vqihhurl`） | **不暂存、不删除、不覆盖** |

---

## 4. 混合修改文件清单（逐 hunk 归属）

**判定结论先说**：逐 hunk 复核后，**没有任何 hunk 属于「BING-SEO 批次之外的产品修改」**。有 4 个文件在 SEO 批次内部混合了多个子任务（SEO-01 / 02 / 03）；另有若干文件同时包含「metadata 改动」与「产品可见文案 / 门控改动」。这些都属于已通过 BING-SEO-03 验证的同一发布批次，**建议整文件发布，不做 hunk 拆分**（原因见 §4.3）。

### 4.1 `messages/en.json`（M，41 个 hunk）— MIXED（批次内 01 + 02 + 03）

| 新文件行号（hunk 起点） | 命名空间 / 键 | 归属 | 性质 |
|---|---|---|---|
| 6–17 | `homePage.meta`、`pricingPage.meta`（新增） | SEO-01 | metadata |
| 36、38 | `hero.badge`、`hero.subtitle` | SEO-03 | 产品可见文案（去「每日排名」前提） |
| 84 | `features.cards[rank].desc` | SEO-03 | 产品可见文案（SerpApi 前提） |
| 492 | `seoAudit.meta.description` | SEO-01 | metadata |
| 638 | `rankTracking.meta.description` | SEO-01 | metadata |
| 792 | `rankTracking.faqs[1].a` | SEO-03 | FAQ 文案（SerpApi 前提） |
| 853 | `backlinks.meta.description` | SEO-01 | metadata |
| 1074–1076 | `backlinks.freeTool`（取消双重嵌套） | SEO-03 | 缺陷修复（启用态 `MISSING_MESSAGE`） |
| 1082–1086 | `backlinks.metaUnavailable`（新增） | SEO-01 | metadata |
| 1091、1207、1328、1360、1386、1405、1492 | `docsPage` / `aboutPage` / `privacyPage` / `termsPage` / `refundPage` / `changelogPage` / `contactPage` 的 `meta.description` | SEO-01 | metadata |
| 5119 | `keywordResearch.meta.description` | SEO-01 | metadata |
| 5176 | `keywordResearch.faqs[0].a` | SEO-03 | FAQ 文案 |
| 5226 | `competitorAnalysis.meta.description` | SEO-01 | metadata |
| 5282、5286 | `competitorAnalysis.faqs[0..1].a` | SEO-03 | FAQ 文案 |
| 5323 | `contentOptimization.meta.description` | SEO-01 | metadata |
| 5419 | `alternativesSemrush.meta.description` | SEO-01 | metadata |
| 5423–5424 | `alternativesSemrush.providerNote`（新增） | SEO-02 | 页面可见数据源说明 |
| 5428、5433、5443、5487 | `alternativesSemrush` intro / 对比表 seeo 行 / FAQ[0] | SEO-03 | 产品可见文案（能力前提） |
| 5524 | `alternativesAhrefs.meta.description` | SEO-01 | metadata |
| 5528–5529 | `alternativesAhrefs.providerNote`（新增） | SEO-02 | 页面可见数据源说明 |
| 5533、5538、5548、5592 | `alternativesAhrefs` intro / 对比表 seeo 行 / FAQ[0] | SEO-03 | 产品可见文案 |
| 5629、5730、5852 | `guideTechnicalSeoAudit` / `guideKeywordRankings` / `guideBacklinkAnalysis` 的 `meta.description` | SEO-01 | metadata |
| 5974、5978 | `backlinkChecker.meta.description`、`backlinkChecker.metaUnavailable.description` | SEO-01 | metadata |

### 4.2 `messages/zh.json`（M，40 个 hunk）— MIXED（批次内 01 + 02 + 03）

结构、键与英文一一对应（新文件行号略不同）：

| 新文件行号（hunk 起点） | 命名空间 / 键 | 归属 |
|---|---|---|
| 6–17 | `homePage.meta`、`pricingPage.meta`（新增） | SEO-01 |
| 36、38、84 | `hero.badge`、`hero.subtitle`、`features.cards[rank].desc` | SEO-03 |
| 492、631、846 | `seoAudit` / `rankTracking` / `backlinks` 的 `meta.description` | SEO-01 |
| 785 | `rankTracking.faqs[1].a` | SEO-03 |
| 1067–1069 | `backlinks.freeTool` 扁平化 | SEO-03 |
| 1075–1079 | `backlinks.metaUnavailable`（新增） | SEO-01 |
| 1084、1200、1321、1353、1379、1398、1485 | `docsPage` … `contactPage` 的 `meta.description` | SEO-01 |
| 5112、5169、5219、5275、5279 | `keywordResearch.meta`/FAQ、`competitorAnalysis.meta`/FAQ | 01 / 03 |
| 5316 | `contentOptimization.meta.description` | SEO-01 |
| 5412、5416–5417、5421–5492 | `alternativesSemrush` meta（01）、`providerNote`（02）、intro/对比表/FAQ（03） | 02 / 03 |
| 5517、5521–5522、5526–5590 | `alternativesAhrefs` meta（01）、`providerNote`（02）、intro/对比表/FAQ（03） | 02 / 03 |
| 5622、5723、5845、5967 | 3 个 guide 的 `meta.description`、`backlinkChecker.meta.description` | SEO-01 |

### 4.3 其他含多类改动的文件

| 文件 | 改动行（新文件行号） | 归属 | 拆分建议 |
|---|---|---|---|
| `src/lib/seo/schema.ts` | L114（`seoAudit.en`）| SEO-03 | **整文件发布**；`seoAudit` 与 3 个 Provider 描述在同一个 `FEATURE_APP_TEXT` 对象，拆开无收益 |
| | L126、131（`rankTracking` EN/ZH）、L150、155（`keywordResearch`）、L162、167（`competitorAnalysis`） | SEO-02 | 同上 |
| `src/app/(default)/features/backlink-analysis/page.tsx` | L70、L85–91 | SEO-02 | **整文件发布**；与 L350–364 的 CTA 门控同属停用态语义 |
| | L350–364 | SEO-03 | 同上 |
| `src/app/(default)/tools/backlink-checker/page.tsx` | L14–19（import）、L109–120（停用态 CTA 门控） | SEO-02 | 整文件发布 |
| `src/app/api/tools/backlink-checker/route.ts` | L19（import）、L80–83（fail-closed guard） | SEO-03 | 整文件发布 |
| `src/lib/seo/public-tools.ts` | L17–31（注释）、L37–55（`isDataForSeoConfigured` / `SWITCH_ENABLED` / `ENABLED`） | SEO-03 | 整文件发布（所有调用方的单一开关源） |
| `src/lib/seo/indexnow-map.ts` | L99–105、L135–160、L163–178、L175+（`MESSAGE_NAMESPACE_PATHS` 新增 2 key） | SEO-01 | 整文件发布 |

**不存在无法安全隔离的混合 hunk**：每个 hunk 均可对应到 BING-SEO-01/02/03 的某一项修复；不存在「归属不明的既有业务修改」。唯一需要 Owner 知悉的是 §4.1/4.2 中 SEO-03 修改了首页 hero、功能卡与 alternatives 正文（产品可见文案）——它们不是 metadata 字段，但属于已通过 BING-SEO-03 验证的「产品文案真实性」修复；若只发布 metadata 而丢弃这些 hunk，会重新出现「每日排名追踪」等与 Provider 未配置相矛盾的表述，并与同一提交中的 FAQ/对比表文案不一致。**建议整批发布。**

---

## 5. 非 SEO 修改排除清单（D 组，禁止进入本次提交）

以下内容在本轮开始时即已存在，**不属于 BING-SEO 批次**；只读审查确认其内容未被本轮触碰：

**已删除（3，保持原样，不恢复、不暂存）**
```
SEO平台产品需求文档.docx
SeeO-产品需求文档.md
SeeO-设计文档-V2.md
```

**未跟踪条目（45 个条目 / 展开 205 个文件，保持原样，不暂存、不删除）**
```
docs/reports/
docs/seeo-organic-growth-strategy-2026-11.md
docs/seo-bing-attribution-2026-11.md
docs/seo-data-export-checklist-2026-11.md
docs/seo-gsc-attribution-2026-11.md
docs/seo-organic-visibility-attribution-2026-11.md
docs/seo-organic-visibility-diagnosis-2026-11-05.md
evidence/
nds2h3u0
scripts/e2e/
scripts/income-sync.mjs
seo-growth/CONTACT_EMAIL_CHECK_REPORT.md
seo-growth/DIRECTORY_MANUAL_SUBMISSION_CHECK.md
seo-growth/DIRECTORY_SUBMISSION_LOG.md
seo-growth/DIRECTORY_SUBMISSION_ORDER.md
seo-growth/PUBLIC_IDENTITY_CHECK_REPORT.md
seo-growth/PUBLIC_PAGE_STRUCTURE_REPORT.md
seo-growth/backlink-opportunities.md
seo-growth/copy-consistency-phase3-report.md
seo-growth/directory-assets.md
seo-growth/directory-assets/
seo-growth/directory-crm.csv
seo-growth/directory-submission-checklist.md
seo-growth/directory-submission-package.md
seo-growth/directory-submission-report-2026-11-03.md
seo-growth/directory-submission-report-phase2-2026-11-03.md
seo-growth/directory-submissions.csv
seo-growth/final-submission-state-2026-11-03.md
seo-growth/growth-execution-final-report-2026-11-03.md
seo-growth/linkable-assets.md
seo-growth/operations/2026-10-10/
seo-growth/operations/2026-10-13/
seo-growth/operations/day1/
seo-growth/operations/prospecting/
seo-growth/outreach-crm.csv
seo-growth/outreach-template.md
seo-growth/phase2-ranking-remediation-report.md
seo-growth/resource-pages.csv
seo-growth/round6-submission-results-2026-11-03.md
seo-growth/submission-packages/
seo-growth/weekly-report.md
v1.yaml
v2.yaml
v3.yaml
vqihhurl
```

**混入风险提示**：`git add -A`、`git add .`、`git add docs`、`git add seo-growth` 都会把上述既有内容带入提交；本批只能使用 **显式路径清单**（见 §6.1）。

---

## 6. 发布范围

### 6.1 必须进入生产发布的源码与翻译（A 组 47 个文件，显式路径清单）

> 仅供 Owner 手工执行时复制；**本轮未执行任何 `git add`**。

```
'messages/en.json'
'messages/zh.json'
'src/lib/seo/public-metadata.ts'
'src/lib/seo/public-tools.ts'
'src/lib/seo/dataforseo.ts'
'src/lib/seo/schema.ts'
'src/lib/seo/landing-pages.ts'
'src/lib/seo/indexnow-map.ts'
'src/app/sitemap.ts'
'src/app/manifest.ts'
'src/app/api/tools/backlink-checker/route.ts'
'src/app/[locale]/layout.tsx'
'src/app/[locale]/page.tsx'
'src/app/[locale]/pricing/page.tsx'
'src/app/[locale]/about/page.tsx'
'src/app/[locale]/contact/page.tsx'
'src/app/[locale]/docs/page.tsx'
'src/app/[locale]/changelog/page.tsx'
'src/app/[locale]/privacy/page.tsx'
'src/app/[locale]/terms/page.tsx'
'src/app/[locale]/refund/page.tsx'
'src/app/[locale]/alternatives/semrush/page.tsx'
'src/app/[locale]/alternatives/ahrefs/page.tsx'
'src/app/[locale]/features/seo-audit/page.tsx'
'src/app/[locale]/features/rank-tracking/page.tsx'
'src/app/[locale]/features/backlink-analysis/page.tsx'
'src/app/[locale]/features/keyword-research/page.tsx'
'src/app/[locale]/features/competitor-analysis/page.tsx'
'src/app/[locale]/features/content-optimization/page.tsx'
'src/app/[locale]/guides/how-to-do-a-technical-seo-audit/page.tsx'
'src/app/[locale]/guides/how-to-track-keyword-rankings/page.tsx'
'src/app/[locale]/guides/how-to-analyze-backlinks/page.tsx'
'src/app/[locale]/seo-issues/page.tsx'
'src/app/[locale]/seo-issues/duplicate-title-tags/page.tsx'
'src/app/[locale]/seo-issues/missing-canonical/page.tsx'
'src/app/[locale]/seo-issues/pages-not-indexed/page.tsx'
'src/app/[locale]/seo-issues/broken-internal-links/page.tsx'
'src/app/[locale]/seo-issues/sitemap-errors/page.tsx'
'src/app/[locale]/seo-issues/slow-pages/page.tsx'
'src/app/[locale]/seo-issues/thin-content/page.tsx'
'src/app/[locale]/seo-issues/orphan-pages/page.tsx'
'src/app/[locale]/seo-issues/keyword-cannibalization/page.tsx'
'src/app/[locale]/tools/backlink-checker/page.tsx'
'src/app/(default)/features/backlink-analysis/page.tsx'
'src/app/(default)/tools/backlink-checker/page.tsx'
'src/app/(default)/share/keyword-strategy/[token]/page.tsx'
'src/components/AlternativesPageContent.tsx'
```

> 路径总数 47；其中 `src/lib/seo/public-metadata.ts` 为新增文件（`??`），其余 46 个为已修改（`M`）。`src/lib/seo/indexnow-map.ts` 只被 `scripts/` 与测试引用，不参与运行时，但属于 SEO 归因配置且与 `tests` 同步修改，建议随批（若 Owner 要求最小运行时集合，可将其移出发布、仅随仓库测试提交——不影响页面渲染）。

### 6.2 建议进入仓库的自动化测试（B 组 5 个文件）

```
'src/i18n/seo-metadata.test.ts'
'src/lib/seo/indexnow-map.test.ts'
'src/lib/seo/landing-pages.test.ts'
'src/app/llms.txt/route.test.ts'
'src/lib/seo/public-tools.test.ts'
```

### 6.3 仅用于内部审计 / 仓库交付的文档（C 组 6 个文件）

```
'docs/seo/reports/2026-12-28-bing-seo-remediation/FINAL_REPORT.md'
'docs/seo/reports/2026-12-28-bing-seo-remediation/METADATA_AUDIT.csv'
'docs/seo/reports/2026-12-28-bing-seo-remediation/BACKLINK_GROWTH_PLAN.md'
'docs/seo/reports/2026-12-28-bing-seo-remediation/RELEASE_GATE_REVIEW.md'
'docs/seo/reports/2026-12-28-bing-seo-remediation/FINAL_RELEASE_DECISION.md'
'docs/seo/reports/2026-12-28-bing-seo-remediation/BING_SEO_DEPLOY_MANIFEST.md'
```

**C 组与生产部署的关系**：全部位于 `docs/`，不被 Next.js 打包，`next build` 不读取；`docs/seo/` 是唯一可安全 `git add` 的未跟踪目录（其中只有上述 SEO 文档）。`BACKLINK_GROWTH_PLAN.md` 是运营计划、`METADATA_AUDIT.csv` 是审计快照，二者均**不是**生产站点运行所需文件。

### 6.4 不允许混入本次发布的既有内容（D 组）

- 3 个既有删除（§5 第一段）——不加入暂存区、不恢复；
- 45 个既有未跟踪条目（§5 第二段）——不暂存、不删除；
- `data/**`、`.env*`、`.next/**`、`.workbuddy/**` 等忽略路径——不涉及（无改动）。

---

## 7. 发布完整性核对

| 核对项 | 依赖闭包 | 结论 |
|---|---|---|
| **Metadata 入口** | `public-metadata.ts` → `@/i18n/config`（未改）、`@/i18n/seo`（未改）、`@/lib/not-found-meta`（未改）、`public-tools.ts`（A）、`landing-pages.ts`（A）、`messages/en.json`+`zh.json`（A）；调用方：31 个 `[locale]` 页面（A）+ `layout.tsx`（A） | **完整**。不存在「只发 `public-metadata.ts` 而漏页面或消息」的情况：页面与消息都在 A 组清单。`notFoundPageMetadata` 使用的 `notFoundPage` 命名空间原本已存在且未改。 |
| **EN/ZH 消息键** | `homePage.meta`、`pricingPage.meta`（新）；`backlinks.metaUnavailable`（新）；`alternativesSemrush/Ahrefs.providerNote`（新）；`backlinks.freeTool.{title,desc,cta}`（由嵌套改扁平）；各页 `meta.description`（改写）；功能页 FAQ、alternatives intro/对比表（改写） | **完整**。`en` 与 `zh` 的键集合一致（2 个文件都在 A 组）。注意 `backlinks.freeTool` 的扁平化是**启用态必需**（否则渲染 `MISSING_MESSAGE`），必须与 `public-tools.ts` 门禁同时生效。 |
| **Provider Fail-Closed** | `public-tools.ts`（A：开关判定唯一源）← `dataforseo.ts`（A：re-export）← `public-metadata.ts`（A：停用态 noindex/文案）← `sitemap.ts`（A：排除停用路径）← `layout.tsx`（A：`DISABLED_PUBLIC_PATHS` 传给 Footer）← `(default)/features/backlink-analysis`（A：schema 与 CTA 门控）← `(default)/tools/backlink-checker`（A：CTA 门控）← `api/.../route.ts`（A：503）；未改但读取同一常量：`src/app/llms.txt/route.ts`、`src/components/Footer.tsx`（`disabledPaths` 透传） | **完整**。`llms.txt/route.ts`、`robots.ts` 未改且读取 `public-tools.ts`；只要 `public-tools.ts` 随批发布，停用/启用行为一致。 |
| **Sitemap / Robots** | `sitemap.ts`（A）+ `public-metadata.ts`（A，`PUBLIC_MARKETING_PATHS`）+ `public-tools.ts`（A，`DISABLED_PUBLIC_PATHS`）；`robots.ts` 未改 | **完整**。sitemap 为构建期产物，需重新构建部署（环境变量变更同理）。 |
| **Schema / FAQ** | `schema.ts`（A：seoAudit 去 AI、3 个功能页 Provider 前提）← 6 个 `[locale]/features/*` 页面（A，metadata 调用方 + 各 `(default)`/feature 组件中的 `featureAppSchema`/`faqPageSchema` 调用）；`landing-pages.ts`（A，10 个 seo-issues 文案）；`AlternativesPageContent.tsx`（A，providerNote 渲染）+ 2 个 alternatives locale 页（A） | **完整**。停用页 `backlink-analysis` 的 FAQPage/SoftwareApplication 已由 `BACKLINK_CHECKER_ENABLED` 条件包裹；`backlink-checker` 的 WebApplication/FAQPage 门控为 BING-SEO-02 已有改动（在 A 清单中）。 |
| **测试与配置条件** | 5 个 B 组测试；`vitest.config.ts`、`tsconfig.json`、`next.config.ts`、`package.json` 未改；`HreflangAlternates.tsx` 已在 HEAD（提交 `3a4ba4d`） | **完整**。B 组测试不参与生产运行时；发布不新增依赖、不改构建配置。 |
| **构建/部署前提** | `BACKLINK_CHECKER_ENABLED`、`DATAFORSEO_LOGIN/PASSWORD` 在模块作用域读取（构建期 + 服务端运行时） | 见 §8：环境变量变更后必须重新构建/部署，sitemap 与 noindex 才会随之切换。 |

**结论**：A 组 47 个文件构成闭合集合，无需引用 D 组或任何未列出文件；`git diff --stat` 中的 50 个 M 文件全部被 A/B 覆盖（44 代码 + 2 消息 + 4 测试），无遗漏、无多余。

---

## 8. Provider 环境条件（只列变量名，不含任何值）

| 环境变量 | 生产默认（当前） | 作用 / 门禁关系 | 本次发布是否要求改动 |
|---|---|---|---|
| `BACKLINK_CHECKER_ENABLED` | 未设置（视为关闭） | Owner 显式开关意图；`BACKLINK_CHECKER_SWITCH_ENABLED` | **不需要改**；保持未设置 |
| `DATAFORSEO_LOGIN`、`DATAFORSEO_PASSWORD` | 未设置 | `isDataForSeoConfigured()` 的输入；外链数据源 | **不需要改**；保持未设置（未配置期间 backlink 页面停用） |
| `SERPAPI_KEY` | 生产配置存在（名称见既有 env 文档） | `isSerpApiEnabled/Configured`；排名/关键词扩展/竞品 SERP 数据；**本次未改动其逻辑** | 不需要改 |
| `SERPAPI_ENABLED` | 视现有生产配置（本次未改） | 同上 | 不需要改 |
| AI / LLM Provider 变量 | **仓库中不存在任何 AI Provider 环境变量或调用**（全仓 `process.env.*` 无 OPENAI/ANTHROPIC 等；`src/lib/agent/runtime.ts` 明确无 LLM provider） | 发布后 `seoAudit` 的「无外部 AI」表述为真 | 不需要改 |

**外链功能的启用条件（fail-closed，三条同时满足）**：
1. `DATAFORSEO_LOGIN` 与 `DATAFORSEO_PASSWORD` 已配置（服务端，非 `NEXT_PUBLIC_`）；
2. `BACKLINK_CHECKER_ENABLED=true`；
3. 重新构建并部署（`sitemap.ts` 与页面停用/启用态是构建期/服务端模块常量，运行期不能热切换）。

只满足第 2 条而缺第 1 条 → 保持停用。**本次 SEO 修复发布不要求启用外链功能**；建议先按当前默认（停用）上线，待生产凭据与 Owner 确认后再单独开启并重新构建。

---

## 9. 发布后生产检查项目（只读）

> 以下为发布后（由 Owner 或授权执行者）在生产 `https://www.seeo.asia` 应做的只读验收；本轮均为 **NOT TESTED**（未部署）。

| # | 检查项 | 预期（默认停用态） |
|---|---|---|
| 1 | `GET /sitemap.xml` | 58 个 `<loc>`；不含 `/features/backlink-analysis`、`/tools/backlink-checker` 及其 `/zh` 版本 |
| 2 | `GET /robots.txt` | 与发布前一致（未改该文件） |
| 3 | `GET /llms.txt` | 不含 `backlink-analysis` URL；仍含 pricing / seo-audit / login |
| 4 | 14 个重点 URL（7 页 × EN/ZH） | HTTP 200；EN description 146–159 字符、ZH 62–86 字符；canonical 自身；`robots` 为 `index, follow`（功能/alternatives）或 `noindex, follow`（两停用页） |
| 5 | 每页 hreflang | `<head>` 内 3 条 `hreflang="en|zh-CN|x-default"`；页面中不再出现 `hrefLang` 大写属性 |
| 6 | 停用页 `/features/backlink-analysis`、`/tools/backlink-checker`（EN/ZH） | 有可见 unavailable 提示；无表单；无指向另一停用页的可见 CTA；无 FAQPage/SoftwareApplication/WebApplication JSON-LD（仅 Organization / WebSite / WebPage / BreadcrumbList） |
| 7 | 3 个功能页 + 2 个 alternatives 页 | 可见 Provider notice / Provider Note；JSON-LD 中 `SoftwareApplication` 描述含对应 Provider 前提 |
| 8 | `POST /api/tools/backlink-checker` | HTTP 503，`{"code":"CHECKER_UNAVAILABLE",...}` |
| 9 | 404 行为 | 未知路径与无效 locale 返回 404 metadata（`canonical: null`），不回退首页标题/描述 |
| 10 | 构建 / 运行日志 | 无 `MISSING_MESSAGE`（尤其 `backlinks.freeTool.*`） |
| 11 | 首页与 pricing | title/description 与新 messages 一致；`/pricing` 保留 FAQ/SoftwareApplication 等原有 schema |
| 12 | 发布之后 | 在 Bing Webmaster Tools 重新提交 sitemap / 请求重新抓取受影响 URL；抓取结果与索引变化另记为后续观测（当前 **NOT TESTED**） |

---

## 10. 未解决的例外与提醒

1. **既有 `src/lib/auth.test.ts` 1 项失败**：全量 vitest 为 `1 failed / 3960 passed / 10 skipped`，唯一失败在 `auth.test.ts`（HEAD 已引入 `createdAt`、旧断言未同步），与本批 SEO 修改无关，本轮未改动。发布前需 Owner 更新断言或书面豁免。
2. **BWT 外链基线 BLOCKED**：仍无 Bing Webmaster Tools 只读访问，高质量引用域 0、dofollow 外链 0 为如实记录，不阻塞本批代码发布。
3. **场景 C（外链启用态）未做 UI 遍历**：BING-SEO-03 对启用态只做了构建 + SSR（14 URL 在场景 A；场景 C 为两页 SSR + sitemap/llms/API），未跑 390/1280 的 UI 遍历。若 Owner 未来启用外链功能，需补 UI 验收。
4. **`src/lib/seo/indexnow-map.ts` 存在 1 处过期注释**：第 165 行附近仍有 `// ===== messages 命名空间归属（36 个顶层 key，全部必须有归属）=====`（实际已改为 38 key，且上方已新增 38 key 注释）。纯注释、不影响运行与测试；本轮按只读要求未修改，可由 Owner 后续顺手清理。
5. **`data/seeo-admin-preview.db`**：哈希 `cd97a205…` 与 BING-SEO-01 基线 `54881dc4…` 不同（原因是 BING-SEO-01 本地预览服务一次匿名事件写入，已披露）；BING-SEO-03/04 基线一致。该文件被 `.gitignore` 忽略，**不在任何发布路径中**。
6. **未跟踪文档与目录**：`docs/seo/` 下 6 个文件是本批唯一应新增的文档；其余 `docs/reports/`、`docs/*-2026-11*.md`、`seo-growth/`、`evidence/`、`scripts/e2e/` 等均与本批无关，禁止一并 `git add`。
7. **部署 / Bing 重抓 / 外链增长**：三者均为 NOT TESTED（未部署），本清单不改变这一事实。

---

## 11. 最终回答

### 能否在不覆盖、不丢失、不提交其他既有工作区修改的前提下，单独发布本次 SEO 修复？

**能。可以安全隔离发布。**

依据：

1. **批次边界清晰**：BING-SEO-01 开始时的基线为「仅 3 个既有删除、0 个已修改文件」，因此当前 **50 个已修改文件全部属于 SEO 批次**（44 个源码 + 2 个翻译 + 4 个测试），另有 2 个新增源文件/测试与 6 个文档，不存在批次开始前遗留的业务文件修改。
2. **逐 hunk 复核无批次外内容**：50 个 M 文件 + 1 个新增源码 + 1 个新增测试，全部 hunk 均可归到 BING-SEO-01（metadata 统一入口 / 描述重写 / sitemap / indexnow / 测试契约）、BING-SEO-02（外链停用态 CTA / schema / providerNote / 功能真实性）、BING-SEO-03（Provider fail-closed 门禁、文案真实性、API 503、`freeTool` 嵌套修复、manifest 去 AI）。**没有发现混入的既有产品修改 hunk**。
3. **唯一「混合」发生在 SEO 批次内部**（`messages/en.json`、`messages/zh.json`、`schema.ts`、两个 backlink 页面的 SEO-02+03 hunk）。这些 hunk 相互依赖（例如停用态页面调用 `t("unavailableNotice")`、`t("providerNote")`、`freeTool` 新键，启用态依赖 `BACKLINK_CHECKER_ENABLED` 门禁与 `messages` 新键），**应整文件随批发布**，不建议也无法在不破坏一致性的前提下拆成更小发布单元。
4. **无无法安全隔离的混合 hunk**：若需按最小范围发布，唯一可选项是把 `src/lib/seo/indexnow-map.ts` 与 5 个 B 组测试移至仅仓库提交（它们不参与运行时），但这不影响「能否安全隔离」的结论，因为它们在 A/B 清单内且不引用 D 组内容。
5. **发布操作约束（供 Owner 执行，本轮未执行任何一步）**：只使用 §6.1（+ §6.2/6.3 如需）的显式路径 `git add`，**禁止** `git add -A` / `git add .` / `git add docs` / `git add seo-growth`；3 个既有删除与 45 个既有未跟踪条目保持原样不动；不执行 `restore`/`reset`/`clean`；发布后重新构建部署（环境变量保持默认：不配置 DataForSEO、不设 `BACKLINK_CHECKER_ENABLED`）。

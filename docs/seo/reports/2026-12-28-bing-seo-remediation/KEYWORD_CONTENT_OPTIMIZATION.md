# BING-SEO-07：SeeO 搜索关键词驱动的内容优化

- 日期：2026-12-28（GMT+8）
- 项目：`/Users/boomcaca/projects/SeeO`
- 分支：`main`
- 本次开始前 HEAD / 当前生产 Commit：`94b88f899078fa70ca33ffa92e163227cef52f94`
- 数据来源：`/tmp/seeo-bing-seo-06/seeo.asia_KeywordReport_2026_12_28.csv`（SHA-256 `e10f254ad92121c1d89e961c1c4e9ac26782d82f950fcdb1680ace69c252aa40`，未修改）
- 分析文件：`/tmp/seeo-bing-seo-06/KEYWORD_ANALYSIS.md`（已在本次按新口径修订，SHA-256 `dcf8f27522fd743eeb1e4c138e84fbddca50ff89b4bb37f2813a52d56f79bf97`）
- 映射文件：`/tmp/seeo-bing-seo-06/KEYWORD_TO_PAGE_MAPPING.csv`（表头已按新口径修订，SHA-256 `0557b5d1c677d5f8bff9b9885fae66b0dcf539d1d797a628eea1e93498cf6ffa`）
- 执行边界：**仅修改现有公开页面正文、FAQ、合理内部链接与新增首页内容区块**；未提交 Git、未推送、未部署、未修改生产配置/数据库/环境变量、未安装依赖、未调用付费 SEO API、未购买外链、未发送邮件、未创建批量 SEO 页面、未改动任何 Title / Meta Description / Canonical / Hreflang / Sitemap / Robots。

---

## 0. 执行摘要

| 项目 | 结果 |
|---|---|
| 改动页面 | `/`、`/about`、`/features/rank-tracking`、`/guides/how-to-track-keyword-rankings`、`/features/seo-audit`、`/features/keyword-research`、`/features/content-optimization`（均 EN + ZH） |
| 新增区块 | 首页「先做一次免费的 SEO 查询 / Start with a free SEO check」区块（无新路由、无新页面） |
| 新增 FAQ | About +3、SEO Audit +3、Rank Tracking +1、指南 +3、Keyword Research +2、Content Optimization +2（中英同步；EN Audit 原有 1 条额外 FAQ，数量 12） |
| 新增内部链接 | 首页新增 2 个上下文链接（`/features/seo-audit`、`/guides/how-to-track-keyword-rankings`）；About 新增 3 个能力页内链；其余页面原有链接保留 |
| Metadata | **0 处改动**（title / description / canonical / hreflang / sitemap / robots 全部未变，metadata 契约测试通过） |
| 能力表述 | 所有依赖 SerpApi / DataForSEO 的能力均改为「配置并启用后」条件表述；未宣称未上线能力 |
| 验证 | TypeScript、ESLint、定向测试、生产构建、390/1280 EN/ZH 浏览器验收均通过（见第 8 节） |
| 交付状态 | 修改留在工作区，**未提交 / 未推送 / 未部署**，等待 Owner 审核 |

---

## 1. 原始关键词数据口径

原始 CSV 为 BWT Search Keywords 导出，列只有 `关键字 / 印象数 / 点击次数 / 点击率 / 平均排名`，**没有着陆页（Landing Page）列**，也没有日期窗口列。使用支持引号内逗号/换行的 CSV 解析逐行复核，结果如下：

| 指标 | 数值 | 说明 |
|---|---:|---|
| 数据行数 | 140 | 表头 1 行 + 数据 140 行 |
| 总曝光 | 1,286 | 与 CSV 求和一致 |
| 总点击 | 35 | 与 CSV 求和一致 |
| 全量 CTR | 2.72% | 35 / 1,286 |
| 加权平均排名 | 6.07 | 按曝光加权 |
| 异常查询 | 18 条 | 15 条含 `#R##N#` / `#TAB#` 的 UI 文本片段 + 3 条页面正文长句；合计 36 曝光、0 点击 |
| 有效查询 | 122 条 | 140 − 18 |
| 有效曝光 | 1,250 | 1,286 − 36（有效 CTR 2.80%） |
| 有点击查询 | 20 条 | 其中 3 条为「快排」类，合计 7 次点击 |
| 平均排名区间 | 全部落在 1.00–10.00 | 11–20 名 0 条、>20 名 0 条（可能受导出筛选/覆盖限制，不能当作全站无长尾证据） |

口径限制：

1. 导出时间窗口未知（文件名日期 2026-12-28，但 CSV 未给起止日期），不能把它当作日/周/月数据，也不能据此判断数据在发布前还是发布后。
2. 没有着陆页字段，无法知道 Bing 实际把哪个 URL 排到某条查询上。
3. 仅 140 行且集中在前 10 名，头部词 `seo` 一条占 37.9% 曝光，结论对头部高度敏感。
4. 仅 Bing 数据，不能外推到 Google 或其他引擎。
5. 本文件只分析关键词，**不包含、也不推断** Backlinks / Referring Domains / Anchor Texts。

---

## 2. 需要纠正的分析表述（已修正）

### 2.1 两个口径修正

| 原表述 | 纠正后 | 原因 |
|---|---|---|
| 「`/features/rank-tracking` 的曝光 / 点击 / CTR」「页面的 CTR 7.75%」「这些页面 0 曝光」「0 命中的页面」 | 一律改为 **Intent-mapped query cluster**：按现有页面定位把查询分配给最该承接的页面，表中的曝光/点击/CTR 是该查询簇的合计（cluster 指标），**不是该页面的实际曝光、页面点击或页面 CTR** | CSV 没有着陆页字段，无法做页面级归因 |
| 「20 个没有匹配到查询的页面（0 曝光）」 | 一律改为 **No query assigned by current intent mapping**：当前意图映射下没有查询分配到该页面，**不能据此认为这些页面在 Bing 上没有曝光** | 意图映射未分配 ≠ 实际零曝光 |

### 2.2 已修正的文件

- `/tmp/seeo-bing-seo-06/KEYWORD_ANALYSIS.md`：顶部加入口径修正说明；§2/§3 中涉及页面的 CTR 表述改为意图簇口径；§4 标题与 4.1 表头改为 `Intent-mapped query cluster` / `Cluster 曝光` / `Cluster 点击` / `Cluster CTR（非页面 CTR）`；4.2 标题改为 `No query assigned by current intent mapping` 并重写说明；§5、§6 相关引用同步改为意图簇口径。
- `/tmp/seeo-bing-seo-06/KEYWORD_TO_PAGE_MAPPING.csv`：表头 `映射页面` → `Intent-mapped query cluster`；`建议承接URL` → `建议承接URL（意图映射，非实际着陆页）`（140 行数据内容未变）。
- 原始 `/tmp/seeo-bing-seo-06/seeo.asia_KeywordReport_2026_12_28.csv` **未改动**，SHA-256 仍为 `e10f254ad92121c1d89e961c1c4e9ac26782d82f950fcdb1680ace69c252aa40`。

### 2.3 本报告自身的口径纪律

本报告后续凡提到「查询簇」的曝光/点击/CTR，均指 **Intent-mapped query cluster** 的合计，不代表对应 URL 的实际页面指标；凡提到「未分配查询的页面」，均指 **No query assigned by current intent mapping**，不表述为「没有曝光」。

---

## 3. 每个页面原本的问题

### 3.1 `/`（首页 EN / ZH）

1. **没有「SEO 查询」的可见说明**：首页可见内容只有 Hero（H1、URL 审计框、两个按钮、深色五步面板）、五张功能卡、真实审计演示和「按手上的活找工具」。`seo查询`（170 曝光 / 6 点击 / 6.86 名）与 `seo`（487 / 3 / 7.41）没有对应的具体说明区块。
2. **免费审计能查什么、免费与外部数据依赖的区别分散**：功能卡底部有 `providerNote`，但没有集中说明「单页快速审计（25 条页面级规则，免注册）→ 0–100 健康分 → P0/P1/P2 修复清单」与全站深度审计（Pro）及 Provider 依赖的差别。
3. **缺少首页到排名追踪指南的上下文链接**：首页没有指向 `/guides/how-to-track-keyword-rankings` 的链接（导航、功能卡、用例区均无）。
4. **Hero 里的 `hero.subtitle` / `hero.badge` 是未被 `Hero.tsx` 渲染的旧键**：首页可见正文很薄，产品价值主要由 H1、功能卡和演示区承担；本次未改变 Hero 视觉结构，也未重新引入副标题。
5. 品牌 `SeeO` 在首页可见文本中出现于 Logo、H1/按钮/卡片文案与 Footer，但缺少一句把「SeeO = SEO 工作台」与开始方式直接连起来的说明。

### 3.2 `/about`（EN / ZH）

1. FAQ 只有 5 条（AI？/ 搜索引擎？/ 安装？/ 数据存储？/ 刷新频率？），**没有**「SeeO 是什么」「官网是什么、如何开始」「目前哪些功能可用」三条品牌识别问答。
2. **能力描述存在事实偏差或缺少 Provider 前提**：
   - 技术审计写「20+ 项技术检查」，实际为 45 条规则（25 页面级 + 20 站点级）。
   - 排名追踪写「每日自动刷新」未写需服务端配置并启用 SerpApi。
   - 关键词研究未写扩词需 SerpApi、市场指标需 DataForSEO，且没有能力页内链。
   - 竞品分析写「SOV 份额」未写 SERP 发现与排名对比需 SerpApi，且没有能力页内链。
   - 内容优化写「对照 SERP Top10 分析页面内容覆盖」，与内容优化页实际的**本地规则页面检查**（关键词密度、标题结构、可读性、内外链、图片 alt）不一致，且没有能力页内链。
3. `how.process` / `how.output` 把排名追踪与波动预警写成无条件已运行，`how.output` 的 PDF/CSV 报告未标 Pro（实际 `pdf_export` / `excel_export` 最低套餐为 Pro）。
4. `dataSources` 列了 SerpApi、自建爬虫、Supabase Auth、Turso，**漏了 DataForSEO**（市场指标的数据来源）。
5. 原有 FAQ「数据多久刷新一次？」未写 SerpApi 条件和全站审计 Pro 限制。

### 3.3 `/features/rank-tracking`（EN / ZH）

1. 顶部已有 `providerNotice`（SerpApi 未配置时不展示/不生成排名），但 `subtitle`、`whatItDoes`、`how.process`、`how.output`、`monitoring.items[0]`、多条 FAQ 仍用无条件陈述（「每天自动记录真实排名」「排名报表可导出」）。
2. 「排名报表可导出」未说明前提（需已有真实排名数据、导出为 Pro 套餐功能）。
3. FAQ 未区分「排名查询 / 排名监测 / 排名追踪系统（软件）」这组搜索词。
4. 无说明未配置 SerpApi 时既不显示也不估算排名（`whatItDoes` 未写，仅顶部提示有）。

### 3.4 `/guides/how-to-track-keyword-rankings`（EN / ZH）

1. 原文 10 步从「确定追踪要回答什么问题」直接开始，**缺少**：关键词排名的定义、自己如何查一次排名（无痕窗口、固定搜索引擎/地区/设备/日期）、关键词追踪表字段、排名与点击率一起读、如何按标准选监测工具。
2. 第 10 步只讲「留存记录用于汇报」，没有把工具选择标准与 SerpApi 条件写进去。
3. 相关推荐 `related.rankTracking.desc` 与 CTA 副标题仍写「每日记录 Google 位置」而无条件说明（CTA 副标题在该页实际不渲染，仅用于 messages 一致性）。
4. 指南按既有约定**不输出 FAQPage JSON-LD**（仅 DOM 可见 FAQ，避免 thin/doorway），本次保持该约定；FAQPage Schema 一致性只适用于输出 FAQPage 的功能页与 About 页。

### 3.5 `/features/seo-audit`（EN / ZH）

1. 页面已有免费审计入口与流程，但 FAQ 未回答：SEO 健康度 0–100 分怎么读、90/80/60 分档、报告包含哪些字段、修复后用什么逻辑确认问题真正解决。
2. `checks` 只有 6 类，覆盖页面基础、可收录性、结构化数据、安全与性能、链接结构、重复一致性；**没有列出仅在 full 审计运行的站点级规则**（失效链接/重定向/孤岛页/深度/sitemap/robots/llms.txt/AI 爬虫访问）。
3. 已有到 `/guides/how-to-do-a-technical-seo-audit` 的上下文链接（Supporting guides 行保留，不需要新增）。
4. `related.rankTracking.desc` 写「每日 Google 追踪」未写 SerpApi 条件。

### 3.6 `/features/keyword-research`（EN / ZH）

1. 顶部有 `providerNotice`，但 `whatItDoes` 与 `how.process[0]` 仍以「SeeO 关键词研究工具接收一个种子词，先扩展…」的无条件语气描述扩词。
2. FAQ 未覆盖「关键词拓展 / SEO 找词怎么做」「搜索量数据从哪里来」这两类具体问法。
3. CTA 副标题写「免费版即可扩展种子词，无需信用卡」，未说明扩词需 SerpApi、市场指标需 DataForSEO。
4. `related.tracking.desc` 写「选好的词，每日追踪」无 SerpApi 条件。

### 3.7 `/features/content-optimization`（EN / ZH）

1. FAQ 未覆盖「关键词优化具体看哪些指标」「能否当在线编辑工作台用」；后者容易让搜索「seo 编辑工作台」的用户误以为 SeeO 是在线编辑器。
2. `who[0]` 中文漏字：「想在发布前做一次页面检查写手」。
3. FAQ「这和其他模块怎么联动？」提到排名追踪未标注 SerpApi 条件。
4. 页面本身已明确本地规则、不依赖外部索引，不需要新增 Provider 提示。

### 3.8 其他页面

- `/contact`：只有 1 条低量查询 `"seeo.asia" phone`（7 曝光 / 0 点击 / 4.71 名），意图为联系/电话；没有真实电话可展示，**不编造电话**，本次不改联系页。
- `/pricing`、`/docs`、`/alternatives/*`、`/seo-issues*`、法律页、`/changelog` 等：本 CSV 无对应查询分配，且不属于本次 140 词主意图，未修改。
- 停用页 `/features/backlink-analysis`、`/tools/backlink-checker`：保持 noindex 且不新增导流链接/内容。

---

## 4. 实际修改的文案

### 4.1 仓库文件清单

| 文件 | 类型 | 说明 |
|---|---|---|
| `messages/zh.json` | 修改 | 新增 `homeSeoCheck`；About / Rank Tracking / Guide / SEO Audit / Keyword Research / Content Optimization 文案与 FAQ 更新；metadata 未改 |
| `messages/en.json` | 修改 | 同上（EN 对称更新；EN Audit FAQ 由 9 条增至 12 条） |
| `src/components/HomeSeoCheck.tsx` | 新增 | 首页「免费 SEO 查询」服务端区块（标题、正文、4 条检查项、2 个 locale-aware 内链；无新卡片体系） |
| `src/app/[locale]/page.tsx` | 修改 | 引入并渲染 `<HomeSeoCheck />`，位于 `<FeatureCards />` 与 `<DashboardPreview />` 之间 |
| `docs/seo/reports/2026-12-28-bing-seo-remediation/KEYWORD_CONTENT_OPTIMIZATION.md` | 新增 | 本报告 |

未修改任何 `page.tsx` 的 `generateMetadata`、`public-metadata.ts`、`sitemap.ts`、`robots`、`indexnow-map.ts`、`public-tools.ts`、API 路由、Provider 配置、数据库迁移或依赖清单。

### 4.2 首页（新增区块）

- 标题：`先做一次免费的 SEO 查询` / `Start with a free SEO check`
- 正文：说明输入域名后由自建爬虫抓取真实页面，单页快速审计执行 25 条页面级规则、免注册可得 0–100 健康分与 P0/P1/P2 修复清单；全站深度审计（Pro）最多 50 页、全部 45 条规则；关键词扩展、搜索量等市场指标与排名追踪依赖 SerpApi / DataForSEO 服务端配置并启用。
- 4 条检查项：标题/meta/H1 层级；canonical/robots/sitemap 可收录性；结构化数据/OG/图片 alt；HTTPS/响应时间/站内链接/重复内容。
- 2 个上下文链接：`查看技术 SEO 审计 →`（`/features/seo-audit`，ZH 为 `/zh/features/seo-audit`）与 `关键词排名追踪指南 →`（`/guides/how-to-track-keyword-rankings`，ZH 带 `/zh`）。

### 4.3 About

- 新增 FAQ：`SeeO 是什么？`、`SeeO 的官方网站是什么，从哪里开始用？`、`SeeO 现在有哪些功能可用？`（EN 对称 3 条）。
- `faqs[4]`「数据多久刷新一次？」补 SerpApi 条件、单页（1 页）/ 全站（最多 50 页）深度与全站审计 Pro 说明。
- `how.process` / `how.output` 增加 SerpApi 条件、Pro 标注。
- `capabilities` 5 条全部校正/补齐：审计 20+ → 最多 45 项 + 0–100 健康分；排名追踪补 SerpApi 条件；关键词研究、竞品分析、内容优化补 provider 依赖与真实能力描述，并补上 `/features/keyword-research`、`/features/competitor-analysis`、`/features/content-optimization` 三个 href（原有审计、排名追踪链接保留）。
- `dataSources` 在 SerpApi 之后新增 `DataForSEO` 一行（搜索量、难度、CPC、竞争度等市场指标，配置并启用后）。

### 4.4 Rank Tracking 功能页

- `subtitle` 与 `whatItDoes` 第二句加 SerpApi 条件；`whatItDoes` 增加「未配置时不会生成任何排名数据，也不显示估算排名」。
- `how.process[0]`、`how.output[0]`、`monitoring.items[0].body`、FAQ「排名多久刷新一次？」「可以按地区和设备分别追踪吗？」「排名变化会通知我吗？」加条件。
- `how.process[5]` 与 `how.output[4]` 把「排名报表可导出」改为「已有真实排名数据后，可在报告页导出排名 CSV（导出为套餐功能）」。
- 新增 FAQ「关键词排名查询、排名监测和排名系统有什么区别？」。
- `cta.subtitle` 加条件（该页 CTA 实际只渲染标题与按钮，副标题不显示；同步修改以保持文案真实）。

### 4.5 排名追踪指南

- `steps` 从 10 步扩展为 13 步：新增 01「什么是关键词排名，怎么查」、05「建一张关键词追踪表」、09「把排名和点击率放在一起读」；原第 10 步合并为 13「用同一份记录汇报，并按标准选工具」（加入工具选择四项标准与 SeeO SerpApi 条件）；其余步骤只重新编号，正文未改。
- 新增 FAQ 3 条：「什么是关键词排名？」「如何查询关键词排名？」「怎么选关键词排名监测工具？」（原 5 条保留）。
- `related.rankTracking.desc` 与 `cta.subtitle` 加 SerpApi 条件（CTA 副标题在该页不渲染，仅同步 messages）。

### 4.6 SEO Audit

- `checks` 新增第 7 类「全站抓取与站点文件（全站审计）/ Site crawl and site files (full audit)」：失效链接与抓取错误、重定向链与循环、孤岛页与层级过深页面、sitemap 缺失/无效/覆盖率、robots.txt 可达性与误屏蔽、llms.txt 与 AI 爬虫访问。
- 新增 FAQ 3 条：「SEO 健康度评分怎么理解？」（0–100 规则扣分、四档：90–100 Excellent / 80–89 Good / 60–79 Needs Attention / 0–59 Critical、非 Google 排名分）、「一份 SEO 审计报告里包含什么？」（扣分拆解、P0/P1/P2 问题列表、页面快照字段、内链分布、历史对比、单页 25 条 / 全站 Pro 50 页 45 条）、「修复后怎么确认问题真的解决了？」（再审计、规则实际执行且页面被抓取才算验证，未测到记为无法验证）。
- `related.rankTracking.desc` 加 SerpApi 条件。
- 保留原有 `/guides/how-to-do-a-technical-seo-audit` 上下文链接及 `/guides/how-to-track-keyword-rankings` 链接。

### 4.7 Keyword Research

- `whatItDoes`、`how.process[0]` 加「配置并启用 SerpApi 后」。
- 新增 FAQ 2 条：「关键词拓展 / SEO 找词怎么做？」「搜索量数据从哪里来？」（明确 DataForSEO 依赖与「—」口径）。
- `cta.subtitle` 由「免费版即可扩展种子词，无需信用卡」改为「注册免费账号；关键词扩展需在服务端配置并启用 SerpApi，市场指标需 DataForSEO」。
- `related.tracking.desc` 加 SerpApi 条件。

### 4.8 Content Optimization

- `who[0]` 修正漏字：「页面检查写手」→「页面检查的写手」。
- FAQ「这和其他模块怎么联动？」补排名追踪需配置并启用 SerpApi。
- 新增 FAQ 2 条：「关键词优化具体看哪些指标？」（列出实际统计信号与不判断内容质量/意图的边界）、「它能当在线编辑工作台用吗？」（明确不是在线编辑器，不保存/改写稿件，只是发布前检查台）。

---

## 5. 修改前后对比

> 下表为重点字段的前后对比（完整差异见 `git diff messages/en.json messages/zh.json` 与 `src/app/[locale]/page.tsx`）。EN 为对等修改，不逐条重复。

### 5.1 首页

| 项目 | 修改前 | 修改后 |
|---|---|---|
| 页面顺序（`src/app/[locale]/page.tsx`） | Hero → FeatureCards → DashboardPreview → HomeUseCases | Hero → FeatureCards → **HomeSeoCheck** → DashboardPreview → HomeUseCases |
| SEO 查询区块 | 无 | 新增 H2「先做一次免费的 SEO 查询」/「Start with a free SEO check」+ 四句正文 + 4 条检查项 + 2 个上下文内链 |
| 免费与 Provider 边界 | 仅在功能卡底部 `providerNote` 出现 | 新块正文明确：单页快速审计 25 条页面级规则、免注册；全站深度审计（Pro）50 页 45 条；扩词/市场指标/排名追踪需 SerpApi 或 DataForSEO 配置并启用 |
| 首页 → 排名追踪指南 | 无链接 | 新增「关键词排名追踪指南 →」→ `/guides/how-to-track-keyword-rankings`（ZH `/zh/...`） |
| 首页 → 技术审计 | 功能卡 + 用例区已有链接 | 新块增加上下文链接「查看技术 SEO 审计 →」→ `/features/seo-audit` |

### 5.2 About

| 字段 | 修改前 | 修改后 |
|---|---|---|
| `how.process` | 自建爬虫抓取页面执行技术检查；SerpApi 查询关键词排名；定时任务每日自动刷新排名并生成波动预警 | 自建爬虫抓取页面执行技术检查；**在服务端配置并启用 SerpApi 后**查询关键词排名，并由定时任务每日自动刷新、生成波动预警 |
| `how.output` | 健康度评分与修复建议、排名趋势曲线、竞品对比、内容优化建议、可导出的 PDF / CSV 报告 | …排名趋势曲线**（需 SerpApi）**、竞品对比**（SERP 发现需 SerpApi）**、…可导出的 PDF / CSV 报告**（Pro）** |
| `capabilities[0].desc`（审计） | 自建爬虫抓取页面，执行 20+ 项技术检查并输出健康度评分 | 自建爬虫抓取页面，执行**最多 45 项**技术检查并输出 **0–100 健康分** |
| `capabilities[1].desc`（排名追踪） | 按关键词、地区、设备监控 Google 排名，每日自动刷新 | 同左 + **（需服务端配置并启用 SerpApi）** |
| `capabilities[2]`（关键词研究） | 种子词扩展相关关键词，市场指标以服务商可用数据为准；无链接 | 种子词扩展相关关键词**（需 SerpApi）**，搜索量、难度与 CPC 等市场指标以服务商数据为准**（需 DataForSEO）**；`href: /features/keyword-research` |
| `capabilities[3]`（竞品分析） | 对比竞品关键词排名与 SOV 份额，识别差距与机会；无链接 | 对比竞品关键词排名与声量份额，识别差距与机会**（SERP 发现与排名对比需 SerpApi）**；`href: /features/competitor-analysis` |
| `capabilities[4]`（内容优化） | 对照 SERP Top10 分析页面内容覆盖与优化空间；无链接 | **本地规则**检查页面关键词密度、标题结构、可读性、内外链与图片 alt，给出 0–100 页面评分与修复清单；`href: /features/content-optimization` |
| `dataSources` | SerpApi、自建爬虫、Supabase Auth、Turso | 在 SerpApi 后新增 **DataForSEO**：搜索量、难度（KD）、CPC、竞争度等关键词市场指标（配置并启用后） |
| `faqs[4]`（刷新频率） | 排名数据每日自动刷新一次，也可手动触发即时刷新。审计按需触发，支持单页与全站两种深度。 | **在服务端配置并启用 SerpApi 后**，排名数据每日自动刷新一次…；审计按需触发，支持单页（1 页）与全站（最多 50 页）两种深度，**全站深度审计为 Pro 功能**。 |
| `faqs` 新增 | 无 | 置顶 3 条品牌 FAQ：SeeO 是什么 / 官网与开始方式 / 当前可用功能与 Provider 边界 |

### 5.3 Rank Tracking 功能页

| 字段 | 修改前 | 修改后 |
|---|---|---|
| `subtitle` | 每天自动记录你在 Google 上的真实排名 — 按关键词、地区与设备做排名监控… | **在服务端配置并启用 SerpApi 后**，按关键词、地区与设备记录 Google 上的真实排名… |
| `whatItDoes` 第二句 | SeeO 按固定的每日节奏执行这件事——逐个查询…做对比。 | **在服务端配置并启用 SerpApi 后**，SeeO 按固定的每日节奏执行这件事……**未配置时不会生成任何排名数据，也不显示估算排名。** |
| `how.process[0]` | 定时任务每天执行一次… | **配置并启用 SerpApi 后**，定时任务每天执行一次… |
| `how.process[5]` | 排名报表可导出，方便给客户或团队做汇报 | **已有真实排名数据后，可在报告页导出排名 CSV（导出为套餐功能）**，方便给客户或团队做汇报 |
| `how.output[0]` | 每个关键词的每日排名记录与历史序列 | **配置并启用 SerpApi 后**，每个关键词的每日排名记录与历史序列 |
| `how.output[4]` | 可导出的排名报表，便于与客户或相关方共享 | **排名 CSV 报表导出（需已有真实排名数据与对应套餐）**，便于与客户或相关方共享 |
| `monitoring.items[0].body` | 定时任务每天刷新一次已追踪的关键词… | **配置并启用 SerpApi 后**，定时任务每天刷新一次已追踪的关键词… |
| FAQ 刷新 / 地区设备 / 通知 | 无条件的「每天/可以/会」 | 均以「在服务端配置并启用 SerpApi 后」开头 |
| FAQ 新增 | 无 | 「关键词排名查询、排名监测和排名系统有什么区别？」说明查询/监测/系统三词，并写明 SeeO 属第三类且需 SerpApi |
| `cta.subtitle` | 注册后添加项目和关键词，第一批排名记录会在次日刷新时生成 | 注册后添加项目和关键词；**在服务端配置并启用 SerpApi 后**，第一批排名记录会在次日刷新时生成 |

### 5.4 排名追踪指南

| 字段 | 修改前 | 修改后 |
|---|---|---|
| `steps` | 10 步（01 确定问题 → 10 留存记录汇报） | **13 步**：01 什么是关键词排名，怎么查（新）；02–04 沿用原 01–03；05 建一张关键词追踪表（新）；06–08 沿用原 04–06；09 把排名和点击率放在一起读（新）；10–12 沿用原 07–09；13 用同一份记录汇报，并按标准选工具（原 10 扩写，含工具四项标准与 SerpApi 条件） |
| `faqs` | 5 条（频率 / 设备 / 与浏览器差异 / 追踪多少词 / 掉排名先做什么） | 原有 5 条保留，前置新增 3 条：什么是关键词排名？/ 如何查询关键词排名？/ 怎么选关键词排名监测工具？ |
| `related.rankTracking.desc` | 每日记录 Google 位置并保留历史 | **配置 SerpApi 后**每日记录 Google 位置并保留历史 |
| `cta.subtitle` | SeeO 按关键词、地区与设备每天记录 Google 位置，并保留历史，让趋势读得出来 | **在服务端配置并启用 SerpApi 后**，SeeO 按关键词、地区与设备每天记录 Google 位置并保留历史，让趋势读得出来 |
| JSON-LD | WebPage + BreadcrumbList + Article，无 FAQPage | 不变（FAQ 仅 DOM，不输出 FAQPage Schema） |

### 5.5 SEO Audit

| 字段 | 修改前 | 修改后 |
|---|---|---|
| `checks` | 6 类：页面基础 / 可收录性与规范地址 / 结构化数据与分享 / 安全与性能 / 链接结构 / 重复与一致性 | 新增第 7 类「全站抓取与站点文件（全站审计）」：失效链接与抓取错误、重定向链与循环、孤岛页与过深页面、sitemap 缺失/无效/覆盖率、robots.txt 可达性与误屏蔽、llms.txt 与 AI 爬虫访问 |
| `faqs` | 8 条（EN 9 条） | 新增 3 条：SEO 健康度评分怎么理解？/ 一份 SEO 审计报告里包含什么？/ 修复后怎么确认问题真的解决了？→ ZH 11 条 / EN 12 条 |
| `related.rankTracking.desc` | 验证修复是否带动排名——每日 Google 追踪 | 配置 SerpApi 后每日追踪 Google 排名，验证修复是否带动排名 |
| 指南链接 | Supporting guides 行已有 `/guides/how-to-do-a-technical-seo-audit` | 保留不变（未新增重复链接） |

### 5.6 Keyword Research

| 字段 | 修改前 | 修改后 |
|---|---|---|
| `whatItDoes` 开头 | SeeO 关键词研究工具接收一个种子词，先扩展出一组相关关键词… | **在服务端配置并启用 SerpApi 后**，SeeO 关键词研究工具接收一个种子词，先扩展出一组相关关键词… |
| `how.process[0]` | 基于 SerpApi 的 Google 结果，把种子词扩展为相关词与短语匹配词 | **在服务端配置并启用 SerpApi 后**，基于 Google 关键词建议把种子词扩展为相关词与短语匹配词 |
| `faqs` 新增 | 无 | 「关键词拓展 / SEO 找词怎么做？」「搜索量数据从哪里来？」（明确 SerpApi / DataForSEO 依赖与「—」） |
| `cta.subtitle` | 免费版即可扩展种子词，无需信用卡 | 注册免费账号；关键词扩展需在服务端配置并启用 SerpApi，市场指标需 DataForSEO |
| `related.tracking.desc` | 选好的词，每日追踪 | 配置 SerpApi 后，追踪选好的词 |

### 5.7 Content Optimization

| 字段 | 修改前 | 修改后 |
|---|---|---|
| `who[0]` | 想在发布前做一次页面检查写手 | 想在发布前做一次页面检查**的**写手 |
| FAQ「这和其他模块怎么联动？」 | …还能在同一工作台用排名追踪持续观察。 | …还能在同一工作台用排名追踪持续观察**（需配置并启用 SerpApi）**。 |
| `faqs` 新增 | 无 | 「关键词优化具体看哪些指标？」「它能当在线编辑工作台用吗？」 |

---

## 6. 新增的 FAQ、Schema 与内部链接

### 6.1 新增 FAQ 数量与一致方式

| 页面 | FAQ 总数（ZH / EN） | 新增条数（语言各） | 新增问题 |
|---|---:|---:|---|
| `/about` | 8 / 8 | 3 | SeeO 是什么？/ 官网是什么、从哪里开始用？/ 现在有哪些功能可用？ |
| `/features/rank-tracking` | 11 / 11 | 1 | 关键词排名查询、排名监测和排名系统有什么区别？ |
| `/guides/how-to-track-keyword-rankings` | 8 / 8 | 3 | 什么是关键词排名？/ 如何查询关键词排名？/ 怎么选关键词排名监测工具？ |
| `/features/seo-audit` | 11 / 12 | 3 | SEO 健康度评分怎么理解？/ 一份 SEO 审计报告里包含什么？/ 修复后怎么确认问题真的解决了？ |
| `/features/keyword-research` | 8 / 8 | 2 | 关键词拓展 / SEO 找词怎么做？/ 搜索量数据从哪里来？ |
| `/features/content-optimization` | 8 / 8 | 2 | 关键词优化具体看哪些指标？/ 它能当在线编辑工作台用吗？ |

FAQPage Schema 与可见 FAQ 一致：

- About、SEO Audit、Rank Tracking、Keyword Research、Content Optimization 的页面组件均由同一个 `faqs` 数组同时渲染可见 FAQ 与 `faqPageSchema()`，没有单独的 schema 文案副本。
- 无头浏览器验收对上述 5 个页面逐条比对 JSON-LD `FAQPage.mainEntity` 的 `name` / `acceptedAnswer.text` 与页面可见文本：**全部一致**（`faqMatch=true`，见第 8 节）。
- 指南页沿用既有约定不输出 FAQPage Schema；其 JSON-LD 为 WebPage + BreadcrumbList + Article，可正常解析。

### 6.2 新增与保留的内部链接

| 来源 | 目标 | 状态 | 说明 |
|---|---|---|---|
| `/` 新 HomeSeoCheck 区块 | `/features/seo-audit`、`/guides/how-to-track-keyword-rankings` | **新增** | 使用 `localePath(locale, …)`，ZH 自动加 `/zh`；浏览器枚举确认 EN/ZH href 正确 |
| `/about` capabilities | `/features/keyword-research`、`/features/competitor-analysis`、`/features/content-optimization` | **新增** | 仍经过 `isPublicPathEnabled()` 过滤；审计、排名追踪原有链接保留 |
| `/features/seo-audit` | `/guides/how-to-do-a-technical-seo-audit` | 保留 | Supporting guides 行；另有排名追踪指南小链接 |
| `/features/seo-audit` related | `/features/rank-tracking` | 保留 | 原相关卡片 |
| `/features/rank-tracking` | `/guides/how-to-track-keyword-rankings`、`/features/seo-audit`、`/features/keyword-research` | 保留 | guide 卡片与 related 卡（停用外链页按开关过滤） |
| `/guides/how-to-track-keyword-rankings` | `/features/rank-tracking`、`/features/keyword-research`、`/features/seo-audit` | 保留 | related 卡片与 CTA 按钮 |
| `/features/keyword-research` / `content-optimization` | 已有功能页、指南与对比页链接 | 保留 | 未新增到停用页的链接 |

所有新增链接均为真实启用路由，未指向 `/features/backlink-analysis` 或 `/tools/backlink-checker` 等停用/暂缓路径。

---

## 7. 当前 Provider 能力边界

本次未修改任何 Provider 配置、环境变量或 API；构建与验收时显式置空 `SERPAPI_KEY`、`DATAFORSEO_LOGIN`、`DATAFORSEO_PASSWORD`，并使用隔离 SQLite 数据库（`/tmp/seeo-g7-build.db`、`/tmp/seeo-g7-start.db`），未调用任何付费 SEO API，也未写入受保护的本地预览库或生产数据库。

按 R30/R31 已登记的生产事实与代码实现，页面现在按以下边界表述：

| 能力 | 依赖 | 当前生产状态 | 本次文案口径 |
|---|---|---|---|
| 单页快速技术 SEO 审计（1 页 / 25 条页面级规则） | 自建爬虫 | 可用；免注册 guest 入口 | 首页、SEO Audit、About FAQ 明确「免注册」「25 条页面级规则」 |
| 全站深度审计（最多 50 页 / 45 条规则） | 自建爬虫 | 已实现，但 `full_audit` 最低套餐为 Pro | 新文案统一标「（Pro）」 |
| 审计历史对比 / P0/P1/P2 / 报告 | 自建爬虫 + Turso | 可用；PDF/CSV 导出 `pdf_export`/`excel_export` 最低 Pro | 新 FAQ 说明报告字段与再审计验证；About 标注 Pro |
| 内容优化（页面/草稿本地规则评分） | cheerio 本地解析 | 可用；不依赖外部索引 | 新 FAQ 明确本地规则、不是在线编辑器 |
| 关键词扩展 / 相关词 | SerpApi | 生产未配置 → 不返回扩展结果 | 首页、About、Keyword Research 全改为「配置并启用 SerpApi 后」 |
| 搜索量、难度（KD）、CPC、竞争度、趋势 | DataForSEO | 生产未配置 → 显示「—」或「未配置」 | FAQ 与 About dataSources 明确 DataForSEO 依赖 |
| 排名追踪（每日/地区/设备/历史/提醒） | SerpApi | 生产未配置 → 不展示、不刷新、不生成任何排名数据 | 功能页顶部 `providerNotice` 保留；正文/FAQ 全部加条件；明确未配置不估算 |
| 排名报表导出（CSV） | 真实排名数据 + `excel_export`（Pro） | 依赖 SerpApi 数据与套餐权限 | 改为「已有真实排名数据后…（导出为套餐功能）」 |
| 竞品分析（SERP 发现 / 排名对比 / 声量份额） | SerpApi（市场指标补全另需 DataForSEO） | 生产未配置 → 不返回 SERP 发现与排名对比 | About 描述加条件；页面原有 providerNotice 未动 |
| 外链分析 / Backlink Checker | DataForSEO 等 | 停用，noindex，不进 Sitemap | 不新增导流；About FAQ 写「外链分析目前尚未开放」 |
| AI 驱动分析 / LLM 排名 / GEO 评分 | — | 不存在 | 未做任何相关宣传；FAQ 保持「不是 AI 工具」 |

---

## 8. 测试结果

所有命令在 `/Users/boomcaca/projects/SeeO` 执行（构建在隔离副本 `/tmp/seeo-g7-build` 执行），数据为 2026-12-28 本机实测。

| # | 命令 / 检查 | 结果 | 退出码 | 说明 |
|---:|---|---|---:|---|
| 1 | `NODE_OPTIONS="" ./node_modules/.bin/tsc --noEmit` | 通过 | 0 | 无类型错误 |
| 2 | `NODE_OPTIONS="" ./node_modules/.bin/eslint .` | 通过（0 errors，13 既有 warnings） | 0 | warnings 均在既有脚本/测试（`scripts/e2e/*`、`src/lib/crawl/*`、`audit-engine-rules.test.ts`、`site-reports.test.ts`），改动 TSX 无新增 warning；JSON 被 eslint 忽略 |
| 3 | `vitest run`（8 个契约/页面测试文件：`seo-metadata`、`ui-refresh-contract`、`responsive-contract`、`messages-url-shape`、`schema`、`public-tools`、`public-navigation`、`page-metadata`） | 8 files / 322 tests 全部通过 | 0 | 覆盖 metadata 长度与唯一性、canonical/OG/Twitter/robots、hreflang、sitemap、UI 首页顺序、响应式契约、schema 生成 |
| 4 | `vitest run`（`seo-verification`、`structured-data`、`landing-pages`、`marketing-locale-404`、`seo`、`locale-routed-paths`、`footer-disabled-paths-*`） | 8 files / 196 tests 全部通过 | 0 | 公开页渲染与禁用路径行为 |
| 5 | `vitest run src/i18n src/app/[locale] src/lib/seo/schema.test.ts src/lib/seo/structured-data.test.ts` | 13 files / 478 tests 全部通过 | 0 | 与 #3/#4 有部分重叠，不重复计数为独立用例总数 |
| 6 | 隔离生产构建：`next build`（`/tmp/seeo-g7-build`，`VERCEL_ENV=development`，隔离 SQLite，`SERPAPI_KEY=` / `DATAFORSEO_*=` 置空） | 构建成功 | 0 | 日志 `/tmp/g7-build.log`；未触碰仓库内 `.next` 与本地预览库 |
| 7 | 无头 Chrome CDP 验收：14 个 URL × 2 视口（390×844、1280×800）= **28 组合** | 28/28 通过 | 0 | 0 控制台错误、0 未捕获异常、0 横向溢出；H1=1；EN `lang=en` / ZH `lang=zh-CN`（既有行为）；所有预期新增文本与内链存在；截图 `/tmp/seeo-g7-shots/`；结果 JSON `/tmp/seeo-g7-ui-check.json` |
| 8 | FAQPage Schema 与可见 FAQ 逐条比对 | 5 个页面（About / SEO Audit / Rank Tracking / Keyword Research / Content Optimization）× EN/ZH × 2 视口全部 `faqMatch=true` | — | 覆盖各页 8–12 条 FAQ 的 `name` 与 `acceptedAnswer.text` |
| 9 | JSON-LD 解析检查（14 个 URL，含 Home / Guide） | 全部可解析，bad=0 | 0 | Home：Organization/WebSite/SoftwareApplication；Guide：Organization/WebSite/WebPage/BreadcrumbList/Article（无 FAQPage） |
| 10 | Metadata 契约（`seo-metadata.test.ts` 237 tests） | 通过 | 0 | `git diff` 确认未修改任何 `.meta` title/description；Title/Description/Canonical/Hreflang/Sitemap/Robots 0 改动 |

验收覆盖的 URL（每页 EN + ZH）：

- `/`、`/zh`
- `/about`、`/zh/about`
- `/guides/how-to-track-keyword-rankings`、`/zh/guides/how-to-track-keyword-rankings`
- `/features/seo-audit`、`/zh/features/seo-audit`
- 额外回归：`/features/rank-tracking`、`/zh/features/rank-tracking`、`/features/keyword-research`、`/zh/features/keyword-research`、`/features/content-optimization`、`/zh/features/content-optimization`

未运行 / 未验证项（如实说明）：

- 全量 `npm test` 未重新运行：仓库存在既有 `src/lib/auth.test.ts` 1 项失败（历史已知，本次未触碰 Auth 相关文件/测试），且本沙箱全量测试不可靠；已以定向测试 + typecheck + lint + 构建替代。
- 生产部署 / Vercel 构建 / 线上域名验收 **NOT TESTED**：本次按要求不提交、不推送、不部署。
- Bing 重新抓取、IndexNow 状态、Bing Page × Query 与排名/CTR 变化 **NOT TESTED**。
- 真实外链数据（Backlinks / Referring Domains / Anchor Texts）仍**未取得**，未纳入本次任何判断。

其他保护确认：

- 开始前基线：HEAD `94b88f89…`、分支 `main`、staged diff 为空；工作区既有 3 个删除文件（`SEO平台产品需求文档.docx`、`SeeO-产品需求文档.md`、`SeeO-设计文档-V2.md`）与既有未跟踪条目全部保留未动。
- 未执行 `git reset / restore / checkout / clean / stash`；未 add / commit / push；未修改生产数据库或环境变量；未安装依赖；未调用付费 API；未修改 Provider 配置；未发送邮件。
- `git diff --check`：通过（无空白/行尾问题；messages JSON 为 LF）。

---

## 9. 不建议追逐的关键词

| 类别 | 数据（本 CSV） | 处理与理由 |
|---|---|---|
| 快排 / 灰色排名 | 8 条查询合计 119 曝光、7 点击；其中 `seo 快排工具` 47 曝光 / 0 点击 / 1.47 名、`seo快排软件` 31 / 0 / 1.16、`seo快排网页版` 11 / 0 / 2.36，前三条排在前 3 却零点击 | **不改写文案、不做工具页、不买词、不承诺排名提升**；若 Owner 另行决定，只能做科普/风险说明，且需明确 SeeO 不提供快排 |
| 页面文本/UI 碎片异常查询 | 18 条 / 36 曝光 / 0 点击（`#R##N#`、`#TAB#`、整段页面文案等） | 不是真实搜索需求，不纳入内容/关键词运营 |
| 本地服务/地域词 | `介休关键词seo排名`、`武汉seo关键词排名软件`、`广州关键词seo工具` 等各 1 曝光 | SeeO 不是本地代运营服务，无本地页，不做地域页 |
| 竞品/其他品牌词 | `seeself 观己`、`亚瑟流量审计`、`seaocean 免费seo审计` 等 1 曝光级；`seo asia` / `seo asia是什么组织` 合计 5 曝光 | 不为竞品品牌建页/买词；同名/相似实体关系未取得 Bing SERP 证据，**不得凭空宣称与任何机构无关**（见第 10 节） |
| 品牌混淆/噪音 | `共享看世界 seeo`、`共享看世界seoo`（合计 12 曝光 / 0 点击）、`seeo.ai` 查询、`seeo sata` / `seeo c` / `sieo` 等碎片 | 不承接、不投词；不把 `seeo.ai` 或其他实体当作 SeeO |
| 外链 / Backlinks 相关新内容 | 本 CSV 无对应查询；外链功能当前停用且外链数据未取得 | 不新增导流页或 doorway 页，等待外链功能与数据另行决策 |
| Semrush / Ahrefs 对比及批量 SEO 页面 | 本 CSV 中两个 `/alternatives/*` 页面无查询分配 | 不凭这份 140 行数据做替代词内容扩张；不批量建页 |

**新增页面评估（任务 F）**：默认不新增页面。`seo查询` 仍由首页承接（独立拆页会与首页高度重复/内耗，且条件 2、5 不满足）；快排与停用外链功能不建页；关键词排名追踪表模板、SEO 审计报告解读等 P2 主题留待第 10 节复测后再评估（条件 3、4 尚不充分）。本次未创建任何新路由。

---

## 10. 尚需 Bing Page × Query 数据验证的事项

1. **实际着陆页与页面级 CTR**：本 CSV 没有着陆页列；本报告所有页面归因均为 **Intent-mapped query cluster**。需要 BWT 的 Page × Query 明细导出，才能验证「这个 URL 对这条查询的真实曝光/点击/CTR」以及首页新块、功能页、指南的实际承接效果。
2. **No query assigned by current intent mapping 的 20 个页面**：当前映射未分配查询只说明没有查询归入该意图簇；需要页面级数据确认这些页面是否真的没有 Bing 曝光、是否有长尾排名。
3. **品牌 SERP 竞争**：`seeo` 154 曝光 / 1 点击 / 4.36 名、`seeo官网` 9 / 0 / 4.89、品牌及拼写变体合计 228 曝光 / 2 点击（0.88%）。同名实体竞争/首屏内容未取得真实 Bing SERP 证据（BING-SEO-06 浏览器采集仍 BLOCKED；本次未编造 SERP 结论）。在取得 SERP 截图或 Page × Query 数据前，**不重写 About/首页 Title 或 Description**；本次也未改动任何 metadata。
4. **导出窗口未知**：无法确认 CSV 是发布前还是发布后（生产 Commit `94b88f8` 为 2026-12-28 14:07 GMT+8，CSV 文件名日期 2026-12-28），也无法确定是 1/7/28 天；改后效果需在同一导出格式与周期下复测（建议 4 周后对照 `seo`、`seo查询`、`seeo`、`关键词排名`、`关键词排名系统`、`seo工具`、`seo优化`、指南相关词）。
5. **Bing 重新抓取与 IndexNow**：本次未触发 IndexNow/重新提交；BING-SEO-06 的 Sitemap 状态、IndexNow 记录、URL Inspection 与 Page Indexing 仍待浏览器能力恢复后重跑。
6. **CTR/排名提升未验证**：本次只做内容与内部链接优化，不承诺 CTR 或排名变化；也没有证据表明 4–10 名之间的排名会因本次文案改动而变化。
7. **`/contact` 的 `"seeo.asia" phone` 查询**：7 曝光 / 0 点击 / 4.71 名，见第 3.8 节；如 Owner 希望承接，需要提供真实可公开的联系方式（不编造电话）。
8. **仅建议、未改动的 metadata 观察**：EN About meta 描述包含「independent SEO analytics platform」；若 Owner 认为该措辞需要实体关系依据，可单独审阅后决定是否在下一次 metadata 变更中处理（本次未改）。
9. **外链维度**：Backlinks / Referring Domains / Anchor Texts 不在本 CSV 中，仍按 BING-SEO-06 单独处理（当前未取得）。

---

## 11. 交付与边界确认

- 交付文件：本报告 `docs/seo/reports/2026-12-28-bing-seo-remediation/KEYWORD_CONTENT_OPTIMIZATION.md`；代码改动见第 4.1 节。
- 工作区状态（本次新增/修改，均未提交）：`messages/en.json`、`messages/zh.json`、`src/app/[locale]/page.tsx`（M），`src/components/HomeSeoCheck.tsx`、本报告（??）。
- 未触碰任何既有删除/未跟踪工作（与 `/tmp/g7-baseline-status.txt` 对比一致）。
- 已停止，等待 Owner 审核。

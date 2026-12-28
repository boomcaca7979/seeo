# BING-SEO-07R1：SeeO 搜索内容优化最终事实核验

- 项目：`/Users/boomcaca/projects/SeeO`
- 基线 Commit：`94b88f899078fa70ca33ffa92e163227cef52f94`
- 核验对象：BING-SEO-07 新增/修改的中英文页面内容（首页、About、SEO Audit、Keyword Research、Content Optimization、Rank Tracking、关键词排名指南及首页免费检查说明块）
- 核验方式：逐项只读对照源码实现与页面文案；仅在发现**确切事实错误**时修改 `messages/en.json` / `messages/zh.json`（EN/ZH 同步），未重跑 BING-SEO-07、未改 Metadata、未改页面设计、未新增路由、未改数据库/Provider/生产配置、未提交/推送/部署。
- 本轮修改文件：仅 `messages/en.json`、`messages/zh.json`（每个语言 48 个字符串值，共 96 处；均由 `/tmp/r1-patch-messages.mjs` 带断言写入，修改前备份 `/tmp/r1-en.before.json`、`/tmp/r1-zh.before.json`）。工作区其余既有修改（含 BING-SEO-06/07 阶段产物）保持原样未清理。

---

## 一、事实核验总表

> 结论列：PASS = 实际实现与页面文案一致（含本轮修正后一致）；FAIL = 核验时发现确切不符。

| 事实项目 | 源码位置 | 实际实现 | 页面文案 | 结论 |
|---|---|---|---|---|
| 技术审计规则总数 | `src/lib/seo/audit-checks.ts:1446` `auditRules = [...pageRules, ...siteRules]`；`pageRuleIds` 1448、`siteRuleIds` 1449 | 25 条页面级规则 + 20 条站点级规则 = 45 个唯一 id，全部注册进 `auditRules`；无未启用/默认跳过规则。`nonCatalogCheckNames`（1515）仅含 `startpage-unparsed`（起始页不可解析时写入的审计级 issue，不计入覆盖与评分）与历史遗留 `js-redirect`（不在 catalog，仅历史读取映射） | 首页「25 条页面级规则 / 全部 45 条」；SEO Audit「up to 45 checks / 单次审计最多 45 项」「quick 25 项页面级」 | PASS（修复前 FAIL：EN/ZH `seoAudit.whatItDoes` 写「对每个页面最多运行 45 项」，实际每页 25 条页面级；已改） |
| quick / full 实际执行规则 | `audit-checks.ts:1487` `getExecutedCheckIds(depth)`；`audit-coverage.test.ts` 断言 quick=`pageRuleIds`、full=`allCheckMeta` | quick：1 页，执行 25 条页面级规则；full：最多 50 页，执行 45 条（页面级 + 站点级） | SEO Audit FAQ「A single-page quick audit runs the 25 page-level rules; multi-page audits add duplicate, dead-link, and sitemap checks」/ ZH 对应；首页新增块 | PASS |
| 健康度评分区间与算法 | `src/lib/seo/audit-score.ts:12` `SEVERITY_IMPACT={error:8,warning:4,notice:0.8}`；44–58 `ruleImpact`；60 `calculateHealthScoreV2`；20 `scoreGrade` | `impact = scoreWeight × SEVERITY_IMPACT × ratioFactor`（site 规则 ratio=1；error/warning `ratioFactor=0.3+0.7×受影响比例`；notice 纯比例）；`score = round(100 − Σimpact)`，夹在 0–100；与 2023 排名评分无关，纯规则评分 | SEO Audit FAQ 9「The health score is a 0–100 rule-based score… 90–100 Excellent, 80–89 Good, 60–79 Needs Attention, 0–59 Critical… not Google's ranking score」/ ZH 对应；首页「0–100 健康分」 | PASS |
| 健康度等级展示 | `audit-dashboard.ts:580` `grade: scoreGrade(score)`；`components/audit/Overview.tsx:292–298` 渲染 grade 本地化标签 | 与 `scoreGrade` 阈值 90/80/60 一致 | FAQ 9 四档描述与实现一致 | PASS |
| P0 / P1 / P2 分档 | `src/lib/seo/issue-priority.ts:41–91` `explainTechnicalPriority` | 可解释分值：严重度基础分（error 3 / warning 2 / notice 1）+ 受影响比例 ≥0.5 加 2、≥0.2 加 1 + 评分影响 ≥5 加 2、≥2 加 1 + pattern site-wide 加 2、repeated 加 1 + 站点级/低修复成本加 1；`score>=7 → P0`，`>=4 → P1`，否则 P2；逐条返回 reasons；并列时注明。UI：`IssuesCenter.tsx`、`Overview.tsx` 计数展示 | SEO Audit FAQ 7（EN）/ 6（ZH）与 `priorities.p0/p1/p2.body` 已改为评分分档（7 分及以上 / 4–6 分 / 3 分及以下） | PASS（修复前 FAIL：旧文案描述为「高严重度/大范围」「中等影响」，未给出真实阈值） |
| 全站审计页数上限 | `src/lib/audit.ts:73` `DEFAULT_CRAWL_LIMIT=50`；75 `QUICK_CRAWL_LIMIT=1`；116–118 `crawlLimitFor`；399 `while (queue.length > 0 && pagesCrawled < crawlLimit)` | quick=1 页；full 从起始页沿站内链接 BFS，上限 50 页；队列仍有待抓页时 `partial=true` → `completed_with_warnings`、`error_code=PARTIAL_CRAWL`（676），页面提示「达到抓取上限」 | 首页新增块、SEO Audit FAQ 2「up to 50 pages… if more pages are queued than the 50-page limit, the crawl stops at 50 and the audit is reported as a partial scan」/ ZH 对应 | PASS（修复前 FAIL：FAQ 2 称「crawls from your sitemap / 基于 sitemap 深度爬取」，实际从起始页沿站内链接 BFS） |
| 起始页不可解析 | `audit.ts:518–536` | 写入 `startpage-unparsed` 审计级 issue，状态 `completed_with_warnings`、`STARTPAGE_UNPARSED`，不伪造结果 | 无页面文案宣称相反行为 | PASS |
| 全站审计套餐权限 | `src/lib/billing.ts:232–242` `FEATURE_PLAN_GATE.full_audit = { minPlan: "pro", flagField: "audit_max_depth" }`；`guards.ts:67–76` `requireFeature` 抛 `FeatureNotAllowedError`；`api/audit/start/route.ts:107`、`api/audit/reaudit/route.ts:94` 服务端调用 | free：`audit_max_depth=1`、`audit_daily_limit=3`；lite：`audit_max_depth=2`、`audit_daily_limit=10`；pro：`audit_max_depth=5`、`audit_daily_limit=50`（billing.ts:164–218）。full 深度由服务端 `requireFeature(userId,"full_audit")` 强制，不依赖前端按钮；`/app/audit` UI 的 `canFullAudit` 仅控制展示 | SEO Audit FAQ 0/2/10 与首页新增块明确「全站审计（最多 50 页）需 Pro」；审计页免费/Pro 提示 | PASS（修复前 FAIL：FAQ 0 写「保存历史、全站审计与对比需免费账号」，实际全站审计需 Pro） |
| 审计创建与执行链路 | `api/audit/start/route.ts:45/107/188–223`；`audit.ts:317 runAudit` | 起始路由：`requireAuthAllowGuest`（未登录按 guest cookie 归属）→ 限流/冷却 → 原子扣每日额度 → `createAudit(userId, domain, depth)` 落库 → `after(() => runAudit(...))` 异步执行；`runAudit` 内按 `crawlLimitFor(depth)` 与 `getExecutedCheckIds(depth)` 真正执行；结果持久化后 `reverifyClaimedIssues`（725） | 页面文案「点击快速审计后由自建爬虫真实抓取页面」与实现一致 | PASS |
| 首页 Guest Audit 入口 | `components/Hero.tsx` → `components/UrlAuditBox.tsx:59–60`（提交后 `router.push('/app/audit?domain=…')`，此处不执行审计）；`lib/supabase/middleware.ts:158–159` `/app/audit` 豁免登录跳转；`app/audit/page.tsx:110, 678–690, 977–990` | 首页仅跳转；进入 `/app/audit` 后需点「快速审计」→ 确认弹窗 → `POST /api/audit/start`（depth=quick，guest 归属）；服务端真实执行自建爬虫抓取 1 页并返回仪表盘（`/api/audit/latest` 支持 guest cookie） | 首页 `homeSeoCheck.title/body` 已改为说明块：「在顶部输入框填域名→进入审计页点快速审计→执行 25 条页面级规则，返回 0–100 健康分与 P0/P1/P2 清单」；按钮为「查看技术 SEO 审计」「关键词排名追踪指南」信息链接，不再暗示本区块本身是独立审计工具 | PASS（修复前 FAIL：旧标题「Start with a free SEO check」+ body 称「输入域名…即可看到」，且 checks 混入 sitemap/重复内容等站点级项；已改） |
| 免注册 Guest 结果内容 | `app/audit/page.tsx:678–690, 717+`；`api/audit/latest/route.ts` guest 分支；`audit-dashboard.ts:116+` | Guest 与注册免费用户同享单页 quick 审计结果：健康分、问题清单、页面快照（仅历史保存/全站深度需账号或 Pro） | 首页新块与 SEO Audit FAQ 0 已说明「查看基础结果需运行快速审计；保存历史/对比需免费账号；全站需 Pro」 | PASS |
| 审计报告字段 | `audit-dashboard.ts:116` `DashboardSnapshot`（engineVersion/ruleSetVersion/depth/generatedAt/partial/pagesCrawled/indexablePages/score/grade/rules[]/findings[]/pages[]/scoreBreakdown/categories/coverage/crawler/content/linking/structuredData/aiSearch/robots/sitemap）；`RuleSnapshot` 含 ruleId/name/severity/pageLevel/status/findings/affectedPages/affectedRatio/scoreImpact/sampleUrl/sampleMessage/pattern | 服务端组装完整快照并下发，UI 相应区块渲染 | SEO Audit FAQ 9「每次审计输出健康分与扣分拆解、P0/P1/P2 问题列表（含严重度、受影响页面、示例 URL 与修复建议）、每个抓取页面的快照（标题、描述、H1、字数、状态码、canonical、是否 noindex 等）、站内链接分布、以及有上一次审计时的历史对比」 | PASS（修复前 FAIL：历史对比未写入 FAQ 9，已补「如有上一次审计」） |
| 页面快照字段 | `audit-dashboard.ts` `PageSnapshot`（url/finalUrl/status/ok/responseTimeMs/depth/hops/isRedirect/isLoop/source/pageType/wordCount/contentStatus/textHtmlRatio/title/description/h1/canonical/h1Count/internalLinks/externalLinks/inLinks/htmlSize/visibleTextSize/structuredDataStatus/structuredDataTypes/semanticMainCount/robotsNoindex/health/issueCount/errorCount/warningCount/noticeCount）；`CrawledPages.tsx:391–413, 556–568` 渲染表与详情 | 字段真实存在于抓取结果并由 UI 展示 | 文案列举项（title/description/H1/word count/status/canonical/noindex）均存在 | PASS |
| 内链分布 | `audit-dashboard.ts` `linking{avgInternalLinks, zeroInternalLinks, deepPages, orphans, linksToRedirects, depthDistribution}`；`Analysis.tsx` LinkingSection（105–160、342） | 由爬取图计算并返回，Analysis 页渲染 | SEO Audit FAQ 9 / ZH 均列「站内链接分布」；`seoAudit.checks[6]` 列孤岛页、层级过深页 | PASS |
| 历史对比 | `audit.ts:635–662` `getPreviousAudit` + `compareAudits`；`Overview.tsx` 与 `HistorySection.tsx` 渲染 | 存在上一次同域名审计时返回 comparison（评分、问题增减），首次审计无对比不伪造 | FAQ 9（EN/ZH）与 `seoAudit.how.output` 已写明「有上一次审计时」 | PASS |
| 再审计验证（issue verification） | `issue-verification.ts`；`work-queue.ts:398–412` `evaluateRuleVerification`；`db/issue-resolutions.ts:122–165` `recordResolutionVerification`；`audit.ts:725` 每次审计后 `reverifyClaimedIssues` | 规则未执行或无可用结果 → `inconclusive`（不改变原状态，不当作已修复）；规则在新审计中执行且无 finding → `pass` → `verified_resolved`；仍有 finding → `fail`。只有服务端校验流程可写 `verified_resolved` | SEO Audit FAQ 11（EN）/ 10（ZH）改为「新审计成功完成、该规则确实执行且不再检出才进入 verified；规则未执行（如快速审计不执行站点级规则）或无可用结果则保持未验证」 | PASS（修复前 FAIL：旧文案称「page is really crawled」即视为验证，与规则级校验实现不符） |
| SEO 审计 PDF 导出 | `app/audit/page.tsx` 导出弹窗（先调 `GET /api/reports/pdf?id=0` 服务端校验）；`api/reports/pdf/route.ts:36` `requireFeature("pdf_export")`；`billing.ts:237` `pdf_export.minPlan = "pro"` | PDF 审计报告为 Pro 专属，服务端校验；实际由 html2pdf 在客户端生成 | SEO Audit `how.output[3]`「PDF SEO audit report for sharing (Pro)」/「PDF 审计报告（Pro 专属）」 | PASS |
| SEO 审计 CSV 导出 | `api/reports/rankings/route.ts:47` 与 `api/reports/content-checks/route.ts:54` 均校验 `excel_export`（Pro）；`app/reports` 仅两类 CSV（关键词排名历史、内容检查历史）；审计快照无 CSV 路由 | 不存在「审计报告 CSV」导出；CSV 仅用于排名历史与内容检查历史，且均为 Pro 服务端校验 | SEO Audit FAQ 4 已改：「审计报告可在 Pro 下载 PDF；报告页 CSV 面向关键词排名历史与内容检查历史（同为 Pro），不包含审计报告本身」；`how.output[3]` 删除 CSV | PASS（修复前 FAIL：FAQ 4 与 `how.output[3]` 宣称有「PDF 与 CSV 审计报告（Pro）」） |
| 关键词研究扩展来源 | `keyword-research-service.ts:393–410` `researchKeywords` → `expandKeyword`；`serpapi.ts:697–698` 读取 Google 结果 `related_searches` / `related_questions`（PAA）；DataForSEO Labs 走 `keyword_suggestions`/`keyword_ideas`（需 DataForSEO 凭据）；`serpapi.ts:396` `ga=google_autocomplete`、`564` `engine=google_trends` 为独立按需接口 | SerpApi 无名为「Google keyword ideas」的引擎；关键词想法来自 DataForSEO Labs。Autocomplete / Trends 需用户触发，Trends 返回相对指数 | Keyword Research `how.process[0]` / `how.dataSource` / `faqs[0]` / `faqs[6]` 与 About `dataSources[0].scope` 已改为「related searches + PAA（SerpApi），Labs suggestions/ideas（DataForSEO，配置后）」；`faqs[0]` 补 Autocomplete/Trends 独立按需；`whatItDoes` 删「no exporting…进入内容优化」 | PASS（修复前 FAIL：多处写 Google keyword ideas） |
| 未配置 SerpApi 时的排名 | `serpapi.ts:257–286` `isSerpApiEnabled/Configured/assert`（未启用抛 `PROVIDER_DISABLED`，缺 KEY 抛 `INVALID_KEY`，不发请求）；`serp-service.ts:119–140` `searchRank` 先读缓存（132–133），命中直接返回；`refresh.ts` 批量刷新按项返回 error、不写新排名 | 未配置时不抓取/不生成新排名、不估算；此前已保存（缓存/数据库）的排名记录仍可读 | Rank Tracking FAQ 1、`how.providerNotice`、指南 `steps[12]` 与 FAQ 1 改为「不抓取/不生成新排名，已保存记录仍显示」 | PASS（修复前 FAIL：写「no ranking is shown / 不显示排名数据」，与缓存读取实现不符） |
| 未配置 DataForSEO 时的市场指标 | `dataforseo.ts:274` 未配置直接返回空；`fetchKeywordMetrics`（292–314）search_volume/cpc/competition/trend 走 `keywords_data/google_ads/search_volume/live`，difficulty 走 `dataforseo_labs/google/bulk_keyword_difficulty/live`，缺则为 null；`keyword-expand/page.tsx:281–291` null → `—` | 不估算，缺失显示「—」 | Keyword Research FAQ 0 已说明各指标来源与未配置时显示「—」、不编造 | PASS（修复前：未说明指标来源与「—」行为，属补充；原无相反宣称） |
| 内容优化输入（仅 URL） | `api/content/check/route.ts:151–158` 仅接受 `body.url`，缺失 400 `URL_REQUIRED`；`app/content/page.tsx` 仅 URL + 目标关键词输入框；`analyzeContent(html, url, targetKeywords, locale)`（`content-analyzer.ts`）；全仓库无文本草稿分析入口 | 只做「可访问页面 URL」的页面级检查，不解析粘贴草稿；定位为发布前后检查，不是编辑器 | Content Optimization 的 subtitle / whatItDoes / how.input / how.process[0]/[4] / how.output[3] / how.dataSource / who[1] / FAQ 0,1,4,6,7 / cta.subtitle、`features.cards[4].desc`、Semrush/Ahrefs 对比 `comparison[4].seeo` 已统一为「输入页面 URL + 目标关键词」；FAQ 1 明确「不能直接粘贴文本，需先把草稿发布到可访问 URL」 | PASS（修复前 FAIL：多处写「粘贴 URL 或草稿 / paste a plain-text draft」） |
| 内容优化评分构成 | `content-analyzer.ts:151–195` `calculateContentScore`：字数 20%、可读性 20%、关键词密度 15%、H1 8+H2 7、图片 alt 10%、title 长度 5 + meta 描述长度 5、基础 10（合计 100 上限取整）；`internalLinksCount`/`externalLinksCount`（28–29, 302–303）只返回不参与评分 | 纯本地规则，无 Provider 调用；链接数量仅展示不计分 | FAQ 0 / 6（EN/ZH）已列明评分构成与「内外链数量单独展示，不计入评分」 | PASS（修复前部分：旧文案未说明构成；已补） |
| 内容优化本地规则属性 | `api/content/check/route.ts:16–17,131,183` `requireAuthOrDemo` + `requireQuota(userId,"content_check")`；不 import 任何 SerpApi/DataForSEO 模块 | 本地规则分析，不调用外部数据源；需要登录（或 demo）并按月扣内容检查额度（free 10 / lite 50 / pro 300） | Content Optimization `how.dataSource` 改为「仅抓取页面 HTML 本地分析」；CTA 说明免费套餐可查页面 URL 清单 | PASS |
| 关键词分组与内容优化的关系 | `api/keywords/groups/[id]/members/route.ts` 仅写入 `keyword_group_members`（对已追踪关键词）；排名追踪页按组筛选；内容优化接口只读请求中的 `targetKeywords`，不读取分组 | 分组用于排名追踪筛选；内容优化目标关键词在运行时手填，不是「分组直接送入」 | Keyword Research `how.process[4]`「整理为命名分组，可在排名追踪中筛选」；`whatItDoes` 只保留「进入排名追踪」；FAQ 1/5/6 改为「同一账号可把词填为内容优化目标关键词」而非自动导入 | PASS（修复前 FAIL：`whatItDoes`/FAQ 多处称「直接成为内容优化输入、无需导出」） |
| AI 分析是否真实存在 | 全仓库无 AI/LLM provider 调用；`aboutPage.faqs[3]` 明示非 AI 工具；SEO 审计为确定性规则引擎 | 页面无 AI 驱动分析宣称（沿用既有非 AI 口径） | 未见新增 AI 宣称；BING-SEO-07 新增块也未宣称 AI | PASS |
| 外链分析 Provider 状态 | `public-tools.ts` BACKLINK_CHECKER 默认停用（需 `BACKLINK_CHECKER_ENABLED=true` 且 DataForSEO 凭据，fail-closed） | 默认不可用，不伪造外链数据 | 既有文案保持停用口径 | PASS |

---

## 二、本轮修改明细（修复前 → 修复后）

全部修改均在 `messages/en.json` 与 `messages/zh.json` 同步进行（每语言 48 个值，共 96 处；所有 `meta.*` 未改）。

| 命名空间 | 修改键 | 修复前问题 | 修复后要点 |
|---|---|---|---|
| `homeSeoCheck` | `title`, `body`, `checks[1]`, `checks[3]` | 标题/正文暗示「输入域名即可免注册看到评分」；检查项混入 sitemap、重复内容等站点级规则 | 标题改为「免费 SEO 检查能查什么 / What the free SEO check covers」；正文明确步骤（顶部输入 → 审计页点快速审计）与能力边界（25 条页面级、45 条全量、50 页上限、Pro 全站、外部数据源需配置）；检查项改为真实页面级范围 |
| `seoAudit` | `whatItDoes`, `how.output[3]`, `faqs[0].a`, `faqs[2].a`, `faqs[4].a`, `faqs[7].a`(ZH 6), `faqs[10].a`(ZH 9), `faqs[11].a`(ZH 10), `priorities.p0/p1/p2.body` | ① 每页 45 项 ② 免注册可保存历史/全站审计 ③ full 基于 sitemap ④ 有 CSV 审计报告 ⑤ P0/P1/P2 描述非真实阈值 ⑥ 历史对比漏写 ⑦ 再审计验证条件写成「page is really crawled」 | 分别改为：单次 45 项（每页 25 页面级）、全站需 Pro、起始页 BFS 50 页、仅 PDF 审计 + CSV 仅排名/内容检查历史、7/4 分档阈值与理由展示、补「有上一次审计时」、规则级验证（未执行=未验证） |
| `aboutPage` | `dataSources[0].scope`, `faqs[1].a` | scope 含 Google keyword ideas；FAQ 1 将全站审计与快速审计/免费账号混写 | scope 改为 Google related searches + PAA；FAQ 1 区分免账号 quick、免费账号保存历史/其他工具、全站需按实际路径进入 |
| `keywordResearch` | `whatItDoes`, `how.process[0]`, `how.process[4]`, `how.dataSource`, `capabilities[3].items`, `faqs[0].a`, `faqs[1].a`, `faqs[5].a`, `faqs[6].a`, `faqs[7].a` | Google keyword ideas；分组直接送入内容优化；扩展来源与指标来源不完整；趋势/指标未区分 | 改为 SerpApi related searches+PAA、DataForSEO Labs suggestions/ideas（配置后）+ 指标（search volume/difficulty/CPC/competition/trend，缺显「—」）、Autocomplete/Trends 按需；分组仅用于排名追踪筛选；内容优化目标关键词运行时填写 |
| `contentOptimization` | `subtitle`, `whatItDoes`, `how.input`, `how.process[0]`, `how.process[4]`, `how.output[3]`, `how.dataSource`, `who[1]`, `faqs[0].a`, `faqs[1].a`, `faqs[4].a`, `faqs[6].a`, `faqs[7].a`, `cta.subtitle` | 宣称支持粘贴草稿/文本；评分构成未说明；链接是否计分未说明 | 仅 URL + 至少一个目标关键词；cheerio 解析页面 HTML；本地规则；评分构成与「内外链数量不计分」写明；草稿需发布到可访问 URL（预览/测试/正式页）后再检测 |
| `rankTracking`、`guideKeywordRankings` | `how.providerNotice`, `faqs[1].a`, `steps[12].body` | 未配置 SerpApi 时「不显示排名」与缓存可读实现不符 | 改为「不抓取/不生成新排名，不估算；此前已保存记录仍可见」 |
| `features`、`alternativesSemrush`、`alternativesAhrefs` | `features.cards[4].desc`、两处 `comparison[4].seeo` | 内容优化描述含草稿暗示 | 统一为「页面 URL 的页面级 SEO/可读性/结构评分」 |

FAQ 数量未变（未增删条目，仅改答案/条目描述与个别问题）：About 8、SEO Audit EN 12 / ZH 11、Keyword Research 8、Content Optimization 8、Rank Tracking 11、指南 8。

---

## 三、未修改但已记录的观察（披露，不阻塞）

| 项目 | 位置 | 说明 | 处理 |
|---|---|---|---|
| Docs 页仍含「Google keyword ideas」 | `messages/en.json` → `docsPage.dataSources[0].scope`（ZH 无此措辞） | 与 Keyword Research 已修正的事实同源错误，位于 Docs 页，非 BING-SEO-07 本轮改动页面 | 按 R1 范围（不重复修改已有文案）未改；建议 Owner 决定是否单独开单修正 |
| Metadata 中「page or draft / 页面或草稿」 | `contentOptimization.meta.description`（EN/ZH） | 受保护 Metadata，本轮禁止修改；页面正文与 FAQ 已明确仅支持 URL | 记录；待 Owner 后续按 Metadata 流程决定 |
| `freeAudit.body`「输入域名，直接拿到…」 | `seoAudit.freeAudit`（EN/ZH） | 实际需进入 `/app/audit` 点击快速审计并确认，非输入即自动出结果；首页新块已写明步骤，FAQ 0 也写明需运行快速审计 | 未改（非新增文案且语义可解释为流程概括）；如需更严格可后续统一 |
| `docsPage.dataSources[0].scope` 同 docs 页外链说明 | — | 同第一项 | 同上 |
| 指南页无 FAQPage JSON-LD | `/en|zh/guides/how-to-track-keyword-rankings` | 页面可见 FAQ 正常渲染，但该路由未输出 FAQPage 结构化数据（既有实现） | 非本轮变更，记录 |
| `guideTechnicalSeoAudit.steps[0].body`「full crawl from your sitemap」 | 教学指南步骤文案 | 推荐用户从 sitemap 盘点全站 URL 的通用建议，非 SeeO 工具行为宣称 | 保留 |
| `contentOptimization.faqs[1].q`「我能在发布前分析草稿吗？」 | ZH FAQ 问题本身含「草稿」 | 回答明确「不能直接粘贴文本，需发布到可访问 URL」 | 保留（问答语义正确） |

---

## 四、验证记录（命令与退出码）

| 检查项 | 命令 | 结果 |
|---|---|---|
| JSON 合法性 | `node -e 'JSON.parse(...)'`（en/zh） | 通过（`json ok`） |
| 空白/冲突检查 | `git diff --check` | 退出码 0（无输出） |
| Metadata 未变 | 对比 `git show HEAD:messages/{en,zh}.json` 全部 `*.meta*` 叶子键 | EN 0 差异 / ZH 0 差异 |
| 暂存区 | `git diff --cached --stat` | 空（未 add/commit） |
| TypeScript | `NODE_OPTIONS="" ./node_modules/.bin/tsc --noEmit` | 退出码 0 |
| ESLint | `NODE_OPTIONS="" ./node_modules/.bin/eslint .` | 退出码 0（0 errors，13 条既有 warnings，均非本轮文件） |
| 定向 vitest | `vitest run` 20 个文件（i18n 契约/SEO metadata/schema/structured-data/landing-pages/audit 规则与评分/coverage/content 等） | 退出码 0，20 files / 657 tests 全部通过（含 `seo-metadata.test.ts` 237、`seo-verification.test.ts` 31、`schema.test.ts` 17、`structured-data.test.ts` 13、`messages-url-shape.test.ts` 2、`responsive-contract` 15、`ui-refresh-contract` 18 等） |
| 隔离构建 | 副本 `/tmp/seeo-r1-build`（rsync 排除 `.git/.next/data/seo-growth`，移除真实 `.env*`；`cp -al node_modules`）执行 `VERCEL_ENV=development TURSO_DATABASE_URL=file:///tmp/seeo-r1-build.db next build` | 退出码 0；`Compiled successfully` / `Finished TypeScript`；仅出现与上一轮相同的构建期 DB 凭据提示（未配置 DB，未创建数据库文件） |
| 隔离运行时 SSR 抽验 | `/tmp/seeo-r1-build` 副本 `next start -p 3191`（随后已停止） | 见下表 |

### 4.1 隔离运行时 HTTP 与 Schema 抽验

| 路由 | HTTP | FAQPage JSON-LD 条目 | JSON-LD 合法性 |
|---|---:|---:|---|
| `/en/`、`/zh/` | 200 | 无（非 FAQ 页） | 全部可解析 |
| `/en/about`、`/zh/about` | 200 | 8 / 8 | 全部可解析，Question 与可见 FAQ 文本一致 |
| `/en/features/seo-audit`、`/zh/features/seo-audit` | 200 | 12 / 11 | 全部可解析，12/11 个问题全部在可见正文匹配 |
| `/en/features/keyword-research`、`/zh/features/keyword-research` | 200 | 8 / 8 | 同上，8/8 匹配 |
| `/en/features/content-optimization`、`/zh/features/content-optimization` | 200 | 8 / 8 | 同上，8/8 匹配 |
| `/en/features/rank-tracking`、`/zh/features/rank-tracking` | 200 | 11 / 11 | 同上，11/11 匹配 |
| `/en/guides/how-to-track-keyword-rankings`、`/zh/guides/how-to-track-keyword-rankings` | 200 | 无 FAQPage（既有行为） | 无无效 JSON-LD |

并在渲染 HTML（移除 `<script>` 后）确认旧错误措辞已全部消失：`Start with a free SEO check`、`先做一次免费的 SEO 查询`、`runs up to 45 technical SEO checks on every page`、`对每个页面最多运行 45 项`、`crawls from your sitemap`、`基于 sitemap 深度爬取`、`paste a plain-text draft`、`粘贴草稿`、`content optimization tomorrow`、`Google keyword ideas`（Keyword Research 页）、`no ranking is shown`（Rank Tracking 与指南页）；新措辞（25/45、7 points or higher、CSV exports on the Reports page、no new ranking data is fetched、Score a page URL 等）均在页面出现。

---

## 五、六项最终结论

1. **产品事实真实性：PASS**
   本轮共修正 14 类确切事实错误（规则计数口径、P0/P1/P2 阈值、全站审计套餐与上限行为、sitemap 抓取描述、PDF/CSV 能力、历史对比、再审计验证条件、首页免费检查定位与检查项、关键词扩展来源、未配置 SerpApi 的排名行为、DataForSEO 缺失指标、关键词分组与内容优化关系、内容优化仅 URL 与评分构成等）。修复后所有核验项与源码实现一致；无 AI 分析、无虚构 Provider 数据。

2. **EN/ZH 一致性：PASS**
   每语言各 48 个值同步修改（共 96 处），EN/ZH 语义一致；FAQ 条目数量保持原样；全部 `meta.*` 相对 HEAD 0 差异；`messages-url-shape`、`seo-metadata` 等 i18n 契约测试通过。

3. **FAQ/Schema：PASS**
   6 个带 FAQPage 的页面（About、SEO Audit EN/ZH、Keyword Research、Content Optimization、Rank Tracking）在隔离构建中 HTTP 200，FAQPage JSON-LD 全部合法可解析，Schema 问题数与可见 FAQ 完全一致（8/8、12/11、8/8、8/8、11/11）。指南页既有地不输出 FAQPage JSON-LD，未受影响。

4. **TypeScript / Build：PASS**
   `tsc --noEmit` 0；`eslint .` 0 errors；定向 vitest 20 文件 657 tests 全过；`git diff --check` 空；隔离副本 `next build` 退出码 0。

5. **数据库安全：PASS**
   本轮未修改任何迁移/SQL/数据库文件，未连接生产 Turso/Supabase，未写入受保护的本地预览库；隔离构建/运行时副本未配置真实凭据且未创建或写入任何数据库文件（`/tmp/seeo-r1-build.db` 不存在）；未调用任何 SerpApi/DataForSEO 付费接口；未改 Provider 环境变量或生产配置。

6. **BING-SEO-07 发布条件：PASS**
   代码/文案层面 R1 核验通过，具备进入发布流程的条件。说明：按任务边界本轮未提交、未推送、未部署；发布动作本身未执行（NOT TESTED），需 Owner 审核后按正常流程提交推送。另有两项已披露的遗留观察（`docsPage.dataSources[0].scope` 的「Google keyword ideas」、`contentOptimization.meta.description` 的「page or draft / 页面或草稿」）位于本轮不修改范围，由 Owner 决定是否另开修正单；它们不改变本轮页面正文与 FAQ 已核实一致的事实。

---

## 六、操作边界确认

- 未重新执行 BING-SEO-07；未修改任何 Metadata；未改动页面设计与路由；未修改数据库 schema/数据；未修改 Provider 配置或环境变量；未创建/修改生产配置。
- 未执行 `git add` / `commit` / `push` / 部署；未清理历史工作区修改。
- 本轮仅修改：`messages/en.json`、`messages/zh.json`（工作区未提交）；新增：本报告 `docs/seo/reports/2026-12-28-bing-seo-remediation/KEYWORD_CONTENT_FINAL_REVIEW.md`。临时隔离目录 `/tmp/seeo-r1-build` 仅用于构建/运行时验证，已停止相关服务。

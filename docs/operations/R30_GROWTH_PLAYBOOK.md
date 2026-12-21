# SeeO R30 增长与运营 Playbook

> 版本：R30（2026-12-21）
> 适用环境：Production `https://www.seeo.asia`（Supabase `vlmlgbyfphcxubtqfdiw`、Turso 生产库）、Staging Supabase `iynvbfsrvffhqdaymzib`
> 关联文档：`docs/operations/R29_METRICS_DICTIONARY.md`（指标口径唯一来源）、`docs/operations/R29_PRODUCT_OPERATIONS.md`（事件/反馈/看板/清理手册）
> 原则：**没有数据就写 DATA INSUFFICIENT；不用 0% 冒充结论，不用页面访问量冒充活跃，不用开发者猜测冒充用户反馈。**

---

## 1. 当前真实状态（2026-12-21 只读核验）

| 项目 | 真实值 | 说明 |
| --- | --- | --- |
| Production Supabase `auth.users` | **0** | 最近 7/30/90 天新增注册均为 0；`profiles` 0、`projects` 0、`product_feedback` 0、`orders` 0、`identity_map` 0、`native_turso_identity` 0 |
| Production Turso `product_events` | **0** | R29 第一方事件表；当前无任何注册/激活/回访事件 |
| Production Turso `product_error_events` | **0** | 当前无产品错误事件 |
| Production Turso 历史遗留业务数据 | `projects` 12（7 个用户，2026-08-06 ~ 09-27）、`audits` 51（23 个用户，2026-08-06 ~ 11-05）、`audit_issues` 2079、`tracked_keywords` 4、`content_checks` 7、`competitors` 0 | 均早于当前生产认证库（2026-12-18 创建），**没有对应现行账号**，不能归属为当前真实用户；其中包含测试/开发期数据，**不得计入真实运营指标** |
| Production Turso 历史分析表 | `analytics_events` 251 行（12 月 69 行：12-04 3、12-15 14、12-18 49、12-21 3 条 R29 合成残留）；`provider_usage_events` 10 行（8 次 SerpApi `unconfigured`、2 次 self-crawl `success`，cost 0）；`audit_usage_per_user` 34 行（2026-12-21 1 行为 R29 合成残留） | 旧版归因/遥测表，**不是 R29 口径的活跃或运营指标**；R29 合成残留未清理（生产数据清理不在 R30 授权内） |
| 套餐与支付 | `plan_limits` 3 行：free / lite / pro；`orders` 0；`PAYMENTS_ENABLED` 代码级默认关闭 | 支付保持关闭；套餐价格与额度仅作展示参考 |
| 外部 Provider | SerpApi 未启用（`SERPAPI_ENABLED !== "true"`，生产 `provider_usage_events` 8 次 `unconfigured`、0 次真实请求）；DataForSEO 未配置；GSC 未接入；AI Provider 无 | 排名追踪、SERP 竞品发现、关键词市场指标、外链分析、AI Search 当前**不会返回真实数据**；界面按「未配置 / —」展示，不估算 |
| Supabase 存储 | 数据库 12 MB，业务表 0 行（`plan_limits` 3 行） | 无用户数据 |
| Vercel 用量/账单 | 无访问凭据 | 费用与调用量 **未知（DATA INSUFFICIENT）**；区域 `hkg1`，4 个每日 Cron（见 `vercel.json`） |

> 结论：**当前 Production 没有真实注册用户，也没有真实运营数据。** 本文件第 2–5 节给出的是「有数据后如何读」的口径与流程；现在看板上所有比率均为 DATA INSUFFICIENT，计数为 0。

---

## 2. 用户激活漏斗

定义唯一来源：`src/lib/analytics/product-metrics.ts`（详见 R29 指标字典第 5–6 节）。

```
访问 → 注册(signup_completed) → 创建项目(project_created) → 成功审计(audit_completed)
     → 打开对应报告(report_viewed) → 回访(app_active 在首份报告之后)
```

| 阶段 | 事件 | 去重口径 | 当前 Production |
| --- | --- | --- | --- |
| 注册 | `signup_completed`（ref `signup`，`occurred_at` 取 `profiles.created_at`） | 窗口内去重用户 | 0 |
| 创建项目 | `project_created`（ref `project:<id>`） | 窗口内去重用户 | 0 |
| 成功审计 | `audit_completed`（ref `audit:<id>`，排除 `STARTPAGE_UNPARSED`） | 窗口内去重用户 | 0 |
| 打开报告 | `report_viewed`（ref `audit:<id>`，仅 `/api/audit/latest` 归属校验通过后记录） | 窗口内去重用户 | 0 |
| 激活 | 注册后 7 天内：建项目 + 成功审计 + 打开**对应**审计报告 | 成熟 cohort（注册满 7 天）计算激活率 | 0 / 分母 0 → DATA INSUFFICIENT |
| 回访 | `app_active`（ref `active:<UTC 日>`，每用户每日一条） | 首次报告日之后再次活跃 | 0 / 分母 0 → DATA INSUFFICIENT |

诊断口径：
- 注册→建项目转化率低：看注册后是否到达 `/app` 引导页、是否打开「创建第一个项目」Modal；对应 `onboarding_started`（ref `v1`）。
- 建项目→审计完成低：看 `audit_started` 与 `audit_failed` 的比例、失败错误码（`product_error_events` + `audit_failed.props.errorCode`）。
- 审计→报告查看低：看审计完成后用户是否回到 `/app` 或打开 `/app/audit`；`report_viewed` 只认真实打开对应审计。
- **不得**把「注册了」当激活，**不得**把「登录了」当活跃（登录事件仅作漏斗参考 `login_completed`）。

---

## 3. 留存与使用深度定义

| 指标 | 定义 | 数据不足时的显示 |
| --- | --- | --- |
| DAU（均值） | 窗口内每日 `app_active` 去重用户的平均 | 0 用户时为 0（真实 0）；无事件时看板显示「数据积累中」 |
| WAU | 截至今日滚动 7 个 UTC 日的 `app_active` 去重用户 | 同上 |
| 新用户 7 日回访率 | 成熟注册 cohort（注册满 7 天）中，在注册日后 7 天内有 `app_active` 的比例 | 分母 0 → DATA INSUFFICIENT（`null`） |
| 已激活用户回访率 | 已激活用户中，在首次打开报告日之后再次 `app_active` 的比例 | 分母 0 → DATA INSUFFICIENT |
| 7 日留存（按注册日逐日） | 需要注册日 cohort 的逐日回访数据 | 数据不足 7 天或 0 用户 → DATA INSUFFICIENT |
| 重复审计用户比例 | 窗口内 `audit_completed` ≥ 2 的用户 / 有成功审计的用户 | 分母 0 → DATA INSUFFICIENT |
| 每用户项目数 | 窗口内 `project_created` 事件数 / 窗口内注册 cohort 人数 | 分母 0 → DATA INSUFFICIENT |
| 每项目审计数 | 带数字 `props.projectId` 的 `audit_started` 事件数 / 去重 `projectId` 数 | 分母 0 → DATA INSUFFICIENT |
| 审计失败率 | `audit_failed` /（`audit_completed` + `audit_failed`） | 分母 0 → DATA INSUFFICIENT |
| 首次价值时间 | 注册到首次打开对应审计报告的分钟数（均值 / 中位数 / 样本数） | 无激活样本 → DATA INSUFFICIENT |
| 功能使用 | `keyword_created`、`competitor_created`、`feedback_submitted` 等事件计数与去重用户 | 0 / 数据积累中 |

口径纪律：
- 所有比率分母为 0 时返回 `null`，UI 显示「— 分母为 0（数据积累中）」；**真实 0 才显示 0.0%**。
- 窗口为 UTC 自然日，含今日共 N 天（7/30/90）；事件保留 90 天。
- 反馈可选 1–5 分不是 NPS（样本非随机）；不计算 NPS。

---

## 4. 审计质量指标

数据来源：Turso `audits`、`audit_issues`、`audit_issue_resolutions`、`audit_findings`、`product_events`、`product_error_events`。

| 指标 | 计算 | 用途 | 当前 Production |
| --- | --- | --- | --- |
| 审计成功率 | 成功审计数 /（成功 + 失败）；`STARTPAGE_UNPARSED` 计为失败 | 判断引擎/目标站点可达性 | DATA INSUFFICIENT（0/0） |
| 失败类型 Top N | `audit_failed.props.errorCode`、`product_error_events.error_code` 分组 | 定位超时、不可达、解析失败 | 0 事件 |
| 平均审计耗时 | `audits.finished_at - started_at`（仅成功审计） | 性能与超时阈值 | DATA INSUFFICIENT；历史遗留 46 条样本均值 18.6s（范围 0–85s，仅参考） |
| 平均抓取页数 | `audits.pages_crawled` | 成本/深度 | 历史遗留均值 13.7 页（上限 50，仅参考） |
| 问题严重度分布 | `audit_issues.severity` = error / warning / notice | 报告是否「满屏 warning」 | 历史遗留 2079 条（description-length、title-length、inline-css、semantic-html 居前，仅参考） |
| 重复问题率 | 同一 `checkId` 跨审计重复出现比例 | 验证修复闭环 | 需 ≥2 次同域审计，当前 0 |
| 问题解决率 | `audit_issue_resolutions.status <> 'open'` / 已标记问题 | 行动闭环 | DATA INSUFFICIENT |
| 修复后复审计率 | 同域第 2 次成功审计 / 有成功审计的域名 | 验证「修复→验证」价值 | DATA INSUFFICIENT |
| 规则误报/漏报 | 抽样人工核对 `audit_issues.detail` 与真实页面 | 规则质量 | 无法在当前数据上计算；规则单测见 `src/lib/seo/audit-*.test.ts` |

已知历史事实（**不得**当作当前运营结论）：51 条遗留 `audits` 中 46 条 `completed`、5 条 `failed`（均为 2026-08-06 旧 SQLite 参数错误，早已修复）；7 条 `completed` 记录实际为 `startpage-unparsed`（健康分 0、1 个 error），现行代码已改为 `completed_with_warnings` + `error_code = STARTPAGE_UNPARSED`，且不计入成功审计与激活。

---

## 5. 用户反馈分类与处理

入口：Dashboard 卡片 + Settings「产品反馈」tab（`/api/feedback`，Supabase `product_feedback`，迁移 0020）。管理端：`/admin/feedback`（`checkAdmin()`，fail-closed）。当前 Production 反馈 **0 条 → DATA INSUFFICIENT**。

分类映射（反馈表单 `type` 为一级分类，运营可在备注中加二级主题标签）：

| 一级 type | 运营分类 | 典型主题标签（建议） | 建议优先级 |
| --- | --- | --- | --- |
| `bug` | 技术故障 | 审计失败/超时、报告打不开、登录注册、数据不持久化 | P0（阻断核心路径）→ 立即排查 |
| `experience` | 使用体验 / 界面易用性 | 引导不清、入口难找、表单困惑 | P1 |
| `feature` | SEO 功能需求 | 排名追踪、搜索量、竞品对比、导出、批量 | P2（按频次与付费价值排序） |
| `other` | 其他（数据准确性、性能、商业付费等） | 数值不准、速度慢、价格/发票 | 按内容人工归类 |
| 可选 `rating` 1–5 | 满意度参考 | — | 非 NPS，不外推 |

处理流程：
1. 新反馈 `status = new`；管理员在 `/admin/feedback` 查看，**不自动回复、不发邮件**。
2. 归类并在 `admin_note` 写处理结论/复现情况；状态改为 `in_progress`，解决后 `resolved`。
3. 涉及核心路径（注册/建项目/审计/报告/登录）的 `bug` 按第 8 节故障流程处理。
4. 周报汇总：各 type/status 数量、重复主题、影响核心业务的问题、建议优先级。**不对外披露用户身份或反馈原文**。
5. 无反馈时：写「本周无真实用户反馈（DATA INSUFFICIENT）」，**不得**用开发者猜测补位。

---

## 6. 每周运营检查流程（Owner / 运营，建议每周一 UTC 上午）

前提：Owner 已在 Production 配置受控 `ADMIN_USER_IDS`（本轮未配置、保持 fail-closed）；Agent 不得代为配置。只读查询通道：
- Supabase：`supabase db query --project-ref vlmlgbyfphcxubtqfdiw --linked "<SQL>"`（只读聚合，不导出邮箱/UUID）。
- Turso：使用生产只读凭据（`TURSO_READONLY_*`）；无生产写凭据。
- 看板：`https://www.seeo.asia/admin/product?days=7|30|90` 与 `/admin/feedback`。

Checklist：
1. **规模与质量**：Supabase `auth.users`、`public.profiles`、`public.projects` 总数与近 7 天增量；`product_feedback` 总数；`orders` 保持 0（支付关闭）。核对是否有测试/合成邮箱模式混入（如有，标记受测试数据影响，不随意删除真实数据）。
2. **漏斗**：看板 7/30/90 天漏斗（注册→建项目→审计完成→报告查看）、激活率（成熟 cohort）、首次价值时间；记录分子/分母，不只看百分比。
3. **活跃与留存**：DAU 均值、WAU、新用户 7 日回访率、已激活回访率、重复审计比例；样本 < 10 用户时同时记录绝对人数，不解读为趋势。
4. **审计质量**：失败率、失败错误码 Top、平均耗时/页数、重复问题、问题解决率；查 `product_error_events` Top code。
5. **功能使用**：`keyword_created`、`competitor_created`、`feedback_submitted` 事件数；关注使用了哪些功能、哪些功能无人使用。
6. **反馈**：`new` / `in_progress` / `resolved` 数量；超过 7 天未处理的 `new` 反馈逐条过一遍。
7. **Provider 与成本**：确认 `SERPAPI_ENABLED`、`DATAFORSEO_*`、`PAYMENTS_ENABLED` 仍为关闭/未配置（除非 Owner 明确决策开启）；查 `provider_usage_events` 是否有真实请求或费用；查 Vercel/Turso/Supabase 用量（如可取得）。
8. **数据卫生**：确认 `product_events` / `product_error_events` 90 天清理生效（`/api/automation/run` 响应 `data.productCleanup`）；确认无新增合成账号；发现遗留测试残留只记录、不擅自清理生产数据。
9. **产出**：用第 7 节模板写周报；每个结论标注 PASS / PARTIAL / FAIL / DATA INSUFFICIENT；更新下一周 1–3 个最高优先级动作。

---

## 7. 周度运营报告模板（复制使用）

```markdown
# SeeO 周度运营报告 · YYYY-Www（YYYY-MM-DD ~ YYYY-MM-DD）

## 0. 数据完整性声明
- 数据源：Supabase 生产库（auth/profiles/projects/product_feedback/orders）+ Turso product_events/product_error_events + /admin/product + /admin/feedback
- 当前注册用户总数：__；本周新增：__；是否存在测试/合成残留：__（是/否/未知）
- 数据不足项（DATA INSUFFICIENT）：__

## 1. 核心漏斗（近 7 天 / 近 30 天）
| 阶段 | 7 天人数 | 7 天转化率 | 30 天人数 | 30 天转化率 | 备注 |
| --- | --- | --- | --- | --- | --- |
| 注册（signup_completed） | | — | | — | |
| 创建项目（project_created） | | | | | |
| 成功审计（audit_completed） | | | | | |
| 打开报告（report_viewed） | | | | | |
| 激活（7 天内三项） | | 激活率（成熟 cohort） | | | 分母=成熟注册数 |
| 回访（app_active） | | | | | |

## 2. 活跃、留存与使用深度
| 指标 | 7 天 | 30 天 | 90 天 | 结论 |
| --- | --- | --- | --- | --- |
| DAU 均值 | | | | |
| WAU（滚动 7 日） | | | | |
| 新用户 7 日回访率 | | | | |
| 已激活用户回访率 | | | | |
| 重复审计用户比例 | | | | |
| 首次价值时间（均值/中位数/n） | | | | |
| 每用户项目数 / 每项目审计数 | | | | |

## 3. 审计质量与错误
- 审计成功率：__（成功 __ / 失败 __）；失败 Top 错误码：__
- 平均耗时：__s；平均抓取页数：__
- `product_error_events` Top code：__（总数 __）
- 问题解决率 / 复审计率：__

## 4. 用户反馈
- 总数 __（new __ / in_progress __ / resolved __）
- 类型分布：bug __ / experience __ / feature __ / other __
- 重复主题与核心路径问题：__
- 建议优先级与下一步：__

## 5. 成本与 Provider
- SerpApi / DataForSEO / AI：启用状态 __；真实请求 __；费用 __（未知写 DATA INSUFFICIENT）
- Vercel / Supabase / Turso 用量：__（不可得写 DATA INSUFFICIENT）
- 审计自托管资源：平均 __ 页/次，最大 __ 页

## 6. 本周决策与下周动作（最多 3 项）
1. 问题：__；证据：__；动作：__；负责人：__；成功指标：__
2. …
3. …

## 7. 结论标记
- 用户获取：PASS / PARTIAL / FAIL / DATA INSUFFICIENT
- 激活与留存：…
- 核心 SEO 价值验证：…
- 付费需求证据：…
- 是否具备开启收费条件：…
```

---

## 8. 产品故障处理流程

1. **发现**：用户反馈（`/admin/feedback`）、`product_error_events`、`audit_failed` 事件、`/api/health` 异常、审计失败率突升。
2. **定位**：用 `request_id`（如 `audit:<id>`）在服务端日志中查 `kind:"product_error"` JSON 行；错误码表在 `src/lib/observability/errors.ts`；审计记录查 `audits.error_code` / `audit_issues.type='startpage-unparsed'`。
3. **影响面**：只读查询受影响用户数、审计数、时间段；不导出真实用户邮箱/UUID。
4. **止血**：优先关闭坏路径（如回退最近提交、暂停 Cron），**不删除错误记录、不隐藏失败状态**。
5. **修复**：读取调用链 → 确认根因 → 修复 → 补回归测试 → 定向 Vitest/tsc/ESLint → **Staging 验证**（必要时合成账号验收后清理）→ 精确暂存、提交、推送 `main` 触发 Vercel Production 部署。
6. **发布核对**：GitHub Deployments API（Production、`sha` 匹配、`state=success`）；`/api/health` 200；关键页面 200；生产只读核验相关事件/错误表。
7. **复盘**：把根因、修复、测试、遗留写入周报/文档；如属规则误报，补规则测试与样本。

故障分级建议：
- P0：注册/登录/建项目/审计/报告核心路径不可用，或数据泄露风险 → 立即处理。
- P1：核心功能部分失败（如某类站点审计失败、报告读取报错）→ 当日内修复/降级。
- P2：体验/文案/非阻断问题 → 排入下一发布批次。

---

## 9. 免费用户体验检查（发布前 / 每月）

目标：保证「免注册免费审计」承诺真实可用，且不误导未配置能力。

1. **公开页面**（中英文）：`/`、`/zh`、`/pricing`、`/zh/pricing`、`/features/*`、`/zh/features/*`、`/login`、`/signup`、`/privacy`、`/terms`、`/admin/product`（应 `noindex`）。
2. **SEO 基础**：`robots.txt` 含 `Sitemap:`；`sitemap.xml` 所有 URL 200、无 `noindex`、canonical 自指、hreflang 成对；标题/描述非空；`/admin` 不被索引。
3. **免费路径**：`/` 的「Run free SEO audit / 免费跑一次审计」→ `/app/audit` 未登录可打开（200，不跳登录）；首页「Start free / 免费开始」→ `/signup`；登录后 `/app` 引导可达。
4. **未配置能力的诚实提示**：排名追踪、竞品 SERP、关键词市场指标、外链、AI Search 在未配置时显示「未配置 / —」或不可用说明；公开营销页含数据源可用性说明；定价页含支付未开放与数据源说明。
5. **4 尺寸 × 中英文**：375 / 390 / 430 / 1280px 无横向溢出（`scrollWidth <= innerWidth + 1`）；关键 CTA 可点击（先处理 Cookie 横幅遮挡）。
6. **性能基线**：`curl -w` 记录首页 TTFB / 总大小（当前约 0.23–0.53s TTFB，HTML 约 367–381 KB、12 个 JS chunk）；明显退化时排查。

---

## 10. Provider 成本检查

| 项目 | 当前状态 | 计费方式 | 当前成本 | 启用前置条件 |
| --- | --- | --- | --- | --- |
| SerpApi | **关闭**（`SERPAPI_ENABLED !== "true"`；生产 8 次 `unconfigured`、0 次真实请求） | 按次 | $0 | Owner 明确决定 + 配置 `SERPAPI_ENABLED=true` + `SERPAPI_KEY`；套餐月额度 free 30 / lite 300 / pro 2000 |
| DataForSEO | **未配置** | 按次 | $0 | 同上；月额度 free 0 / lite 5 / pro 30；外链、AI Search、关键词指标均依赖它 |
| AI Provider | 无 | — | $0 | 当前无独立 AI Provider 接入（AI Search 走 DataForSEO） |
| 自建审计爬虫 | 启用 | 自身 CPU/网络 | 无按次费用 | 每次 quick 1 页；full 上限 50 页（历史均值 13.7 页、均值 18.6s、最大 85s）；每日审计限额 free 3 / lite 10 / pro 50 |
| Supabase | 启用 | 项目套餐 | 未知（无账单数据）；库 12 MB、业务表 0 行 | 监控 DB 大小与 Auth MAU |
| Turso | 启用 | 套餐/行读写 | 未知（无账单数据）；审计表约 2.6 MB 为最大表 | 监控行数与读写；90 天事件清理已接 Cron |
| Vercel | 启用 | 函数/带宽/构建 | 未知（无账单数据）；4 个每日 Cron | 监控函数调用与构建时长 |

单位成本评估（每新增一个活跃用户 / 每个项目 / 每次审计）：
- **当前 DATA INSUFFICIENT**（无真实用户与账单数据）。
- 结构性判断：单次 full 审计最多 50 页抓取，是最重的自托管资源消耗；`product_events` 每用户每天最多 1 条 `app_active` + 业务事件，90 天保留，存储开销小；反馈表随账户删除级联。
- 护栏：SerpApi / DataForSEO 保持关闭；不在未定价前开启真实付费 Provider；如未来开启，先设置月度硬上限（`plan_limits` 已有额度字段）与 `provider_usage_events` 周检查。

---

## 11. 商业化决策依据（暂不开启收费）

当前事实：
- `PAYMENTS_ENABLED` 代码级默认关闭；Production `orders` 0、`creem_customers` 0、`creem_transactions` 0；Creem 未配置；定价页明确「付费购买暂未开放，Lite/Pro 仅作展示参考」。
- 真实付费需求证据：**DATA INSUFFICIENT**（0 用户、0 反馈、0 订单）。
- 套餐现状（`plan_limits`）：free（2 项目 / 3 关键词 / 3 竞品 / 30 SerpApi / 0 DataForSEO / 每日 3 审计 quick / 10 内容检查）、lite（3 / 30 / 10 / 300 / 5 / 10 / 50，$1.49/mo 展示价）、pro（10 / 200 / 50 / 2000 / 30 / 50 / 300，$4.49/mo 展示价，PDF/CSV 导出/邮件报告/深度 5）。

开启收费前必须同时满足（建议门槛，需 Owner 决策）：
1. 至少有真实用户完成激活并持续回访（例如 ≥ 20 个成熟注册 cohort、有 ≥ 4 周留存数据），且漏斗不是 0/0。
2. 至少一个核心付费驱动被真实使用验证（深度审计、多项目、历史对比、导出等），而非只有口头需求。
3. 反馈中出现可归类的付费诉求，且不是开发者猜测。
4. 单位成本可量化（Vercel/Turso/Supabase/Provider 账单可见），定价 > 边际成本。
5. 支付链路在 Staging 用测试模式验证通过，且有退款/对账流程。

在门槛达成前：**保持免费版可用、支付关闭、SerpApi/DataForSEO 关闭**；优先做激活与留存，不做付费墙。

---

## 12. 零付费获客计划（建议，不代发）

目标用户画像（待真实数据验证）：
- 独立站站长 / 小型内容站运营：需要先找到技术问题并验证修复，预算敏感。
- 个人 SEO 从业者 / 小型 SEO 顾问：多站点、需要给客户出报告（导出为 Pro 展示权益）。
- 内容团队：发布前做页面检查与关键词分组。

渠道（成本 $0，全部由 Owner 手动执行；Agent 不注册账号、不发布、不联系真实用户）：
1. **免费审计工具入口**：`/app/audit` 免注册可用；在独立站/SEO 社区以「免费技术审计 + 可验证证据」为钩子（不刷屏、不群发）。
2. **SEO 问题修复指南**（已有 11 个 `/seo-issues/*` 页面 + 3 篇 guides）：每篇给出可复现检查步骤，指向对应免费审计/内容检查。
3. **替代品对比页**（`/alternatives/semrush`、`/alternatives/ahrefs`）：只写真实已实现能力与未配置限制，不虚构价格/功能优势。
4. **开源/独立开发者社区**：分享技术审计规则、自托管爬虫实现与真实审计快照（不冒充客户案例）。
5. **可分享审计报告**（现有 PDF/CSV 导出为 Pro 展示权益，当前未开放购买）：待支付开启后再作为传播钩子。
6. **口碑/邮件**：只对主动提交反馈或注册的用户在合规前提下沟通；**禁止**擅自发营销邮件。

内容与衡量：
- 衡量指标（第一方）：注册数、注册→激活转化率、首次价值时间、7 日回访率、反馈数；**不接入 GA/GSC**，不使用页面访问量冒充活跃。若需渠道归因，可用既有 `analytics_events` 的 `source/medium` 作辅助参考，但明确标注为旧版归因、非活跃口径。
- 每周产出 1–2 篇内容/指南更新；每篇内容底部提供明确 CTA（免费审计/注册）；观察注册与激活变化，样本 < 10 时只记录绝对值。
- 成本：内容与社区运营为人力成本，现金成本 $0；不购买广告、不付费投放。

---

## 13. 核心 SEO 产品能力真实状态（2026-12-21）

| 能力 | 状态 | 证据 | 用户影响 / 最小修复方向 |
| --- | --- | --- | --- |
| Technical SEO Audit | **FULLY WORKING**（自托管） | `src/lib/audit.ts` + `src/lib/seo/audit-checks.ts`（46 个规则 id，含站点级规则）；`/app/audit` 未登录 200（guest 可跑）；R29 Staging/Production 合成验收成功；历史遗留 46 条完成审计 | 历史 7 条 `startpage-unparsed` 记录说明目标站点不可达/超时时需明确重试；现行代码已标 `completed_with_warnings` + `STARTPAGE_UNPARSED` 且不计成功/激活 |
| Keyword Research（扩词/市场指标） | **NOT CONFIGURED**（依赖 Provider）；关键词管理与分组可用 | `keyword-research-service.ts` 依赖 SerpApi（扩词）+ DataForSEO（指标）；生产 `provider_usage_events` SerpApi `unconfigured` 8 次、无 DataForSEO；`/app/keyword-magic` 等界面有「未配置/—」提示 | 未配置时不返回数据、不估算；公开页已加数据源可用性说明 |
| Rank Tracking | **NOT CONFIGURED**（SerpApi 未启用）；关键词追踪 CRUD 可用 | `serpapi.ts` `isSerpApiEnabled()` 需 `SERPAPI_ENABLED=true`；生产 8 次 `unconfigured` 预检、0 次真实请求；`/app/position-tracking` 有额度条与空态 | 当前不显示排名；公开页已加「需服务端配置并启用 SerpApi」说明 |
| Competitor Analysis | **PARTIALLY WORKING**：竞品域名管理可用；SERP 发现/排名对比/SOV/差距 **NOT CONFIGURED**（SerpApi / DataForSEO） | `competitor-service.ts` 依赖 SerpApi（discover/gap refresh）与 DataForSEO（指标补全）；`competitors` 0 行；竞品页无技术审计/内容结构对比实现 | 未配置时仅手动管理竞品域名；公开页已加说明；技术 SEO 对比为未实现需求 |
| Content Optimization | **FULLY WORKING**（本地规则，无 AI Provider 依赖） | `src/lib/seo/content-analyzer.ts`（cheerio 本地分析：字数/可读性/密度/标题/链接/图片 alt/标题建议）；`/api/content/check`；历史遗留 `content_checks` 7 行 | 不宣称 AI 分析；无 Provider 依赖 |
| Backlink Analysis / AI Search | **NOT CONFIGURED**（DataForSEO 未配置） | 公开页/API 明确 `unavailableNotice` / `DATAFORSEO_NOT_CONFIGURED` / `AI_SEARCH_NOT_CONFIGURED` | 不返回数据、不展示演示值 |

---

## 14. 文档变更记录

- 2026-12-21 R30：创建本文件；补充真实 Production 基线（0 用户/0 事件/0 反馈）、每周检查流程与周报模板、故障流程、Provider 成本与商业化门槛、公开页数据源可用性说明。

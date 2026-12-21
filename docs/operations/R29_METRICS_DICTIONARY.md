# SeeO R29 产品运营指标口径字典

> 版本：R29（2026-12）
> 唯一实现来源：`src/lib/analytics/product-events.ts`（事件写入/清洗）、`src/lib/analytics/product-metrics.ts`（指标计算）、`src/lib/db/product.ts`（SQL 查询与首次使用事实）
> 看板入口：`/admin/product`（Owner Console，`checkAdmin()` 保护）；接口：`GET /api/admin/product-metrics?days=7|30|90`

本字典只描述由 **第一方产品事件** 直接计算出的指标。凡是当前数据无法诚实计算的指标，均标注为 **DATA INSUFFICIENT（数据积累中）**，不会用 0%、页面访问量或第三方估算值填充。

---

## 1. 原则与诚实边界

1. **服务端权威**：12 类事件中的 10 类只由服务端在业务成功后写入；客户端只允许上报 `signup_completed` / `login_completed` 两类会话事件与两类认证失败错误码（`SIGNUP_FAILED` / `LOGIN_FAILED`），且身份只取自已验证 Session。
2. **不把页面访问量当活跃**：活跃来自 `app_active`（用户真实完成业务操作），不埋点、不采集页面浏览（PV/UV）作为活跃来源。
3. **不把注册当激活**：激活必须同时满足「注册 7 天内建项目 + 成功审计 + 打开对应报告」三项真实业务结果。
4. **分母为 0 一律 `null`**：不返回 0%，看板显示「数据积累中」/「—」。真实的 0（有成熟分母、无转化）才显示 0.0%。
5. **UTC 自然日**：所有按日口径、窗口起止、同一天去重键均使用 UTC；窗口「最近 N 天」= 含今日（UTC）在内的 N 个自然日，起点为 N-1 天前的 00:00:00 UTC。
6. **仅聚合，无用户明细**：`getProductOpsMetrics` 只返回计数与比率，不返回用户 ID、邮箱、域名、关键词、URL 或反馈正文。
7. **90 天保留**：`product_events` / `product_error_events` 只保留 90 天（每日 Cron + 每 50 次写入惰性清理），因此所有「累计」指标的实际口径是「**近 90 天保留窗口内**」。

---

## 2. 数据源

| 存储 | 表 | 内容 | 保留 |
| --- | --- | --- | --- |
| Turso（`SCHEMA_VERSION = 10`） | `product_events` | 账号级业务事件：`event_name`、`user_id`（Turso 业务身份）、`ref_id`（去重键）、`props`（受限 JSON）、`created_at`（UTC） | 90 天 |
| Turso | `product_error_events` | 产品错误事件：`error_code`、`category`、`module`、`request_id`、`created_at`（UTC）；不含堆栈/ токен/正文 | 90 天 |
| Supabase（`public.product_feedback`，迁移 0020） | `product_feedback` | 用户反馈：`type`、`content`、`rating`、`module`、`status`、`admin_note`、时间戳；RLS 仅本人 insert/select | 不自动删除（随账户 `on delete cascade` 清理） |

> 营销归因表 `analytics_events` / `analytics_identities` 与本口径无关，R29 未修改其追加式契约。

---

## 3. 事件字典（12 类，追加式契约）

去重键规则：`UNIQUE(event_name, user_id, ref_id) WHERE ref_id IS NOT NULL`，写入使用 `INSERT OR IGNORE`；**所有事件都必须带稳定 `ref_id`**，无 `ref_id` 一律拒绝写入（避免重复计数）。

| 事件名 | 业务含义 | 写入方（服务端权威） | 触发时机 | `ref_id` 格式 | 幂等/去重 | `props` |
| --- | --- | --- | --- | --- | --- | --- |
| `signup_completed` | 用户成功注册 | 客户端调用 `POST /api/product/events` | auth 注册成功后、会话已建立 | `signup` | 每用户只记一次（含多日回访不重复）；`created_at` 取服务端 `profiles.created_at`（缺失或未来时间回退服务端当前时间） | 无 |
| `login_completed` | 登录成功 | 客户端调用 `POST /api/product/events` | auth 登录成功后 | `login:<UTC YYYY-MM-DD>` | 每用户每 UTC 日最多一次 | 无 |
| `onboarding_started` | 打开首次使用引导 | 服务端 `/app` 页面（`recordOnboardingStarted`） | 无项目或未达成首次价值时渲染引导 | `v1` | 每用户只记一次（引导版本 v1） | 无 |
| `project_created` | 项目创建成功 | 服务端 `POST /api/projects` | 项目持久化成功之后（Supabase 返回行 / demo SQLite 写入后） | `project:<项目UUID或SQLite id>` | 每项目一次 | 无（不记名称/域名） |
| `audit_started` | 审计任务真正开始 | 服务端 `POST /api/audit/start` | `createAudit()` 成功持久化（`status=running`）之后、执行审计之前 | `audit:<auditId>` | 每审计一次 | `{ auditId, depth: "quick"|"full", projectId? }`（仅当域名已归属当前用户项目时带 `projectId`，数字） |
| `audit_completed` | 审计成功完成并落库 | 服务端 `src/lib/audit.ts`（`runAudit`） | 审计结果写入 `audits.status = completed / completed_with_warnings` 且 dashboard 落库之后 | `audit:<auditId>` | 每审计一次 | `{ auditId, status: "completed"|"completed_with_warnings", healthScore?, errors?, warnings?, depth? }` |
| `audit_failed` | 审计明确失败 | 服务端 `src/lib/audit.ts`（`runAudit`） | ① 无效 URL 直接失败；② 起始页无法解析 `STARTPAGE_UNPARSED`；③ 执行异常写入 `status=failed` 后 | `audit:<auditId>` | 每审计一次（与 `audit_completed` 互斥，同一 `ref_id` 不会两条都成功写入） | `{ auditId, errorCode (≤40 字符), depth? }`；不记域名/错误原文/堆栈 |
| `report_viewed` | 用户实际打开报告 | 服务端 `GET /api/audit/latest` | 返回的报告属于当前用户且对应审计为成功审计（非 `STARTPAGE_UNPARSED`）后 | `audit:<auditId>` | 每用户每审计只记一次（首次打开） | `{ auditId }` |
| `keyword_created` | 追踪关键词创建成功 | 服务端 `POST /api/tracking` | `addTrackedKeyword()` 成功之后 | `keyword:<keywordId>` | 每关键词一次 | 无（不记关键词原文） |
| `competitor_created` | 竞争对手创建成功 | 服务端 `POST /api/competitors` | `createCompetitor()` 成功之后 | `competitor:<competitorId>` | 每竞品一次 | 无（不记竞品域名/名称） |
| `feedback_submitted` | 用户反馈提交成功 | 服务端 `POST /api/feedback` | `product_feedback` 插入成功之后 | `feedback:<feedbackId>` | 每反馈一次 | `{ type, module }`（不记正文/评分/备注） |
| `app_active` | 用户有效进入产品并开展业务操作 | 服务端，随真实业务成功动作记录 | 创建项目、开始审计、打开成功报告、创建关键词、创建竞品、提交反馈成功时 | `active:<UTC YYYY-MM-DD>` | 每用户每 UTC 日最多一次 | 无 |

### 3.1 身份口径

- 事件 `user_id` = 已验证 Session 经 `requireTursoIdentity(auth)` / `resolveIdentityContext()` 解析出的 **Turso 业务身份**（`tursoUserId`），不是 Supabase Auth UUID，更不是客户端传入值。
- 访客 `guest:{token}` 与演示身份 `demo-user` 不写入任何产品事件（`isTrackableProductUser` 过滤）；身份长度限定 8–80 字符。
- `POST /api/product/events` 的 `type:"event"` 仅接受 `signup_completed` / `login_completed`；其他事件名一律 400 `EVENT_NOT_ALLOWED` 并记 `PRODUCT_EVENT_INGEST_FAILED`。请求体里的 `userId` / `occurredAt` 被忽略。
- `type:"error"` 仅接受白名单 `SIGNUP_FAILED` / `LOGIN_FAILED`，忽略任何客户端文本；其他 400 `INVALID_ERROR_CODE`。
- 限流：事件 60 次/分钟/IP、错误 30 次/分钟/IP（`product-events:<ip>` / `product-errors:<ip>`）。未登录 401 `AUTH_REQUIRED`；身份解析失败 503 `IDENTITY_UNAVAILABLE`；演示模式 200 `{ok:true, recorded:false, reason:"auth_disabled"}`。

### 3.2 `props` 清洗（`sanitizeProductProps`）

- 最多 8 个键；键名 trim 后 ≤32 字符；值只允许 `string | number | boolean`；字符串值 trim 后截断到 120 字符；数字必须有限；空值/数组/对象丢弃。
- 敏感键正则拒绝：`token|cookie|password|passwd|secret|email|authorization|api[_-]?key|session|domain|url|keyword|query`（大小写不敏感）。
- 因此事件表中不会出现关键词原文、竞品名/域名、完整 URL/查询参数、邮箱、Token、反馈正文。

### 3.3 写入失败与业务隔离

- `recordProductEvent` / `recordProductError` 永不抛错：写入失败静默返回 `false` / 返回新 `requestId` 并仅输出结构化日志。
- 业务事件均在业务成功之后写入；任何埋点失败不会改变业务响应与数据。`/api/product/events` 写失败仍返回 200 `{ok:false, recorded:false, requestId}`。
- 错误事件日志格式（单行 JSON，`console.error`）：`{ level:"error", kind:"product_error", code, category, module, requestId, at, errorName, errorSummary, meta }`；`errorSummary` 经脱敏（截断、去除换行，最多约 200 字符），不写堆栈、不写请求体、不写凭据；`requestId` 优先取请求头 `x-request-id`，否则生成 UUID。

---

## 4. 窗口定义

- `PRODUCT_METRIC_WINDOWS = [7, 30, 90]`，`normalizeProductWindow` 把非法值回退为 7。
- `toDay` = 当前 UTC 日期；`fromDay` = 今日往前 `N-1` 天；SQL 过滤条件 `created_at >= '<fromDay> 00:00:00' AND created_at <= '<今日当前 UTC 时刻>'`。
- 面板上的「按日趋势」补齐窗口内每一天（无事件日补 0），共 N 天，标签为 UTC `YYYY-MM-DD`。
- `hasEvents` = 窗口内 `product_events` 总数 > 0。为 false 时页面显示「数据积累中」，所有比率仍为 `null`。

---

## 5. 漏斗指标（窗口内，按去重用户数 `COUNT(DISTINCT user_id)`，除 `signups` 为窗口内注册 cohort 人数）

| 指标 | 字段 | 口径 |
| --- | --- | --- |
| 注册用户（窗口内） | `funnel.signups` | 窗口内 `signup_completed` 的 cohort 人数（`t0 = MIN(created_at)`，按用户去重） |
| 登录用户 | `funnel.loginUsers` | 窗口内 `login_completed` 去重用户 |
| 建项目用户 | `funnel.projectCreatorUsers` | 窗口内 `project_created` 去重用户 |
| 开始审计用户 | `funnel.auditStarterUsers` | 窗口内 `audit_started` 去重用户 |
| 完成审计用户 | `funnel.auditCompletedUsers` | 窗口内 `audit_completed` 去重用户（仅 completed / completed_with_warnings 且非 `STARTPAGE_UNPARSED`） |
| 查看报告用户 | `funnel.reportViewerUsers` | 窗口内 `report_viewed` 去重用户 |
| 提交反馈用户 | `funnel.feedbackUsers` | 窗口内 `feedback_submitted` 去重用户 |

> 漏斗各步是「窗口内发生过该动作的用户数」，**不是同一批注册 cohort 的逐级留存**；注册后的逐级转化见第 6 节。另：`signup_completed.created_at` 取真实注册时间，窗口内登录的老用户不会进入窗口内注册 cohort。

---

## 6. 激活与转化

### 6.1 激活定义（注册后 7 天内）

窗口内每个 `signup_completed` 用户形成一个 cohort，`t0 = 该用户窗口内最早的 signup_completed.created_at`（即真实注册时间）。满足以下**全部三项**才计为「已激活」：

1. `t0 <= project_created.created_at <= datetime(t0, '+7 days')`
2. `t0 <= audit_completed.created_at <= datetime(t0, '+7 days')`（成功审计；`STARTPAGE_UNPARSED` 不产出 `audit_completed`）
3. `t0 <= report_viewed.created_at <= datetime(t0, '+7 days')`，**且该 `report_viewed` 的 `ref_id` 与上述窗口内某条 `audit_completed` 的 `ref_id` 相同**（`audit:<id>`），即必须打开的是本次成功审计对应的报告。

> 仅「建了项目」「审计失败」「STARTPAGE_UNPARSED」「查看了别的审计报告」均不计激活。

### 6.2 激活与转化指标

| 指标 | 字段 | 公式 | 分母为 0 |
| --- | --- | --- | --- |
| 注册 cohort | `activation.cohortSignups` | 窗口内注册用户数 | — |
| 成熟 cohort | `activation.matureSignups` | cohort 中 `now - t0 >= 7 天`（且 `t0 <= now - 7 天`）的用户数 | — |
| 已激活用户 | `activation.activatedUsers` | cohort 中满足 6.1 的用户数 | — |
| **激活率** | `activation.activationRate` | 成熟 cohort 中已激活人数 ÷ 成熟 cohort 人数（`activatedMature / matureSignups`） | `null`（数据积累中） |
| 注册→建项目 | `activation.signupToProjectRate` | cohort 中 7 天内 `project_created` 的用户数 ÷ `cohortSignups` | `null` |
| 建项目→完成审计 | `activation.projectToAuditRate` | 窗口内建过项目的用户中，自其窗口内**首个项目**创建起 7 天内出现 `audit_completed` 的用户数 ÷ 窗口内建过项目的用户数 | `null` |
| 完成审计→查看报告 | `activation.auditToReportRate` | 窗口内有 `audit_completed` 的用户中，存在同 `ref_id` 的 `report_viewed` 的用户数 ÷ 窗口内有 `audit_completed` 的用户数 | `null` |
| 首次价值时间（平均/中位，分钟） | `activation.timeToFirstValue.{avgMinutes,medianMinutes}` | 已激活用户中：`首次满足条件 3 的 report_viewed.created_at - t0`（分钟）；样本数 `sampleSize`，无样本时均为 `null` | `null` |

> 激活率只对「成熟 cohort」计算，避免把刚注册未满 7 天的用户当作未激活。窗口为 7 天时成熟 cohort 通常为 0 → 显示「数据积累中」。

---

## 7. 活跃与留存（窗口内，事件口径）

| 指标 | 字段 | 口径 | 分母为 0 |
| --- | --- | --- | --- |
| 活跃用户 | `usage.activeUsers` | 窗口内 `app_active` 去重用户数 | — |
| 日均活跃（DAU 均值） | `usage.dauAvg` | 窗口内每个 UTC 日的 `app_active` 去重用户数之和 ÷ 窗口天数 N | — |
| 今日活跃 | `usage.dauLatest` | `toDay`（当前 UTC 日）的 `app_active` 去重用户数 | — |
| 周活跃（WAU） | `usage.wau` | 截至今日的滚动 7 个 UTC 日（`today-6d .. today`）内 `app_active` 去重用户数；因窗口最短为 7 天，数据总在窗口内完整 | — |
| 新用户 7 日回访率 | `usage.newUser7dReturnRate` | 成熟 cohort 中，在 `t0` 之后（`date(created_at) > date(t0)`）且不超过 `t0 + 7 天` 有 `app_active` 的用户数 ÷ `matureSignups` | `null` |
| 已激活用户回访率 | `usage.activatedReturnRate` | 已激活用户中，在首次打开对应报告日（`first_report` 的 UTC 日期）之后、窗口内有任一天 `app_active` 的用户数 ÷ `activatedUsers` | `null` |

说明：
- 「活跃」唯一来源是 `app_active`，它是业务动作的伴随事件（建项目/开始审计/打开成功报告/建关键词/建竞品/提交反馈），**不包含单纯页面浏览**；因此它衡量「有效使用」而非流量。
- 「回访」基于不同 UTC 日期的 `app_active`，同一日多次操作只算一天；同一天重复打开不计回访。
- 30/90 天窗口的 `activeUsers` 是窗口内去重，`dauAvg` 分母固定为窗口天数（含无事件日），不按有数据天数平均。

---

## 8. 使用深度与质量

| 指标 | 字段 | 口径 | 分母为 0 |
| --- | --- | --- | --- |
| 每用户项目数 | `usage.projectsPerUser` | 窗口内 `project_created` 事件数 ÷ `cohortSignups`（窗口内新注册用户数） | `null` |
| 每项目审计数 | `usage.auditsPerProject` | 窗口内 `audit_started` 中 `props.projectId` 为数字的事件数 ÷ 这些事件涉及的去重 `projectId` 数（仅统计归属当前用户项目的审计；已删项目/无项目归属的审计不计） | `null` |
| 重复审计比例 | `usage.repeatAuditRatio` | 窗口内 `audit_completed` 次数 ≥2 的用户数 ÷ 窗口内 `audit_completed` 次数 ≥1 的用户数 | `null` |
| 审计失败率 | `usage.auditFailureRate` | 窗口内 `audit_failed` 事件数 ÷（`audit_completed` + `audit_failed` 事件数） | `null` |
| 审计成功率 | `usage.auditSuccessRate` | 窗口内 `audit_completed` 事件数 ÷（`audit_completed` + `audit_failed` 事件数） | `null` |

> `audit_started` 没有对应完成/失败事件（如进程中断）时不计入失败率分母；成功率 + 失败率 = 100%（有分母时）。

### 8.1 功能使用（`features`，窗口内）

| 键 | 事件 | 字段 |
| --- | --- | --- |
| `projectCreated` | `project_created` | `{ events, users }` |
| `auditStarted` | `audit_started` | `{ events, users }` |
| `auditCompleted` | `audit_completed` | `{ events, users }` |
| `auditFailed` | `audit_failed` | `{ events, users }` |
| `reportViewed` | `report_viewed` | `{ events, users }` |
| `keywordCreated` | `keyword_created` | `{ events, users }` |
| `competitorCreated` | `competitor_created` | `{ events, users }` |
| `feedbackSubmitted` | `feedback_submitted` | `{ events, users }` |

`events` = 事件条数（受幂等约束后的真实条数）；`users` = 去重用户数。

### 8.2 按日趋势（`daily[]`）

窗口内每个 UTC 日一条：`{ day, activeUsers, signups, projectCreated, auditStarted, auditCompleted, auditFailed, reportViewed, keywordCreated, competitorCreated, feedbackSubmitted }`。`signups` 按 `signup_completed.created_at`（真实注册时间）归日；其余按事件 `created_at` 归日；无事件日为 0。

### 8.3 错误与失败事件（来自 `product_error_events`，非 `product_events`）

| 指标 | 字段 | 口径 |
| --- | --- | --- |
| 窗口内错误事件总数 | `failures.errorEvents` | 窗口内 `product_error_events` 行数 |
| 按日错误数 | `failures.errorsDaily[]` | 窗口内每个 UTC 日的错误事件数（补齐 0） |
| Top 错误码 | `failures.topErrorCodes[]` | 窗口内按 `error_code` 计数降序，最多 10 个 `{ code, count }` |

产品错误码（`src/lib/observability/errors.ts`）：`SIGNUP_FAILED`、`LOGIN_FAILED`、`PROJECT_CREATE_FAILED`、`PROJECT_UPDATE_FAILED`、`PROJECT_DELETE_FAILED`、`PROJECT_QUERY_FAILED`、`AUDIT_START_FAILED`、`AUDIT_EXECUTION_FAILED`、`REPORT_SAVE_FAILED`、`REPORT_READ_FAILED`、`KEYWORD_OP_FAILED`、`COMPETITOR_OP_FAILED`、`FEEDBACK_SUBMIT_FAILED`、`PRODUCT_EVENT_INGEST_FAILED`。每个错误码都有固定 `category`（validation/auth/permission/not_found/conflict/rate_limit/provider/system）与 `module`。

### 8.4 用户反馈统计（`GET /api/admin/product-metrics` 返回的 `feedback`，来自 `product_feedback`）

`getFeedbackStats(sinceIso)` 返回：`{ available, total, byStatus: { new, in_progress, resolved }, byType, pendingAllTime }`。
- `total` / `byStatus` / `byType`：`created_at >= fromDay 00:00:00 UTC` 的窗口内反馈。
- `pendingAllTime`：全时期 `status <> 'resolved'` 的反馈数（不限窗口）。
- 若迁移 0020 未应用或 Supabase admin 未配置：`available:false`，页面显示 Unavailable，不伪造 0。

---

## 9. 不可推导 / 数据不足的指标（DATA INSUFFICIENT）

以下指标当前**没有**第一方数据源，不得从现有事件硬凑或用第三方估算替代：

| 指标 | 原因 | 当前结论 |
| --- | --- | --- |
| D1 / D7 / D30 严格留存率（按注册日逐日回访） | 事件保留 90 天且目前历史数据不足；当前只提供「新用户 7 日回访率」近似口径（基于 `app_active`） | DATA INSUFFICIENT（数据积累中） |
| 付费转化率 / ARPU / LTV | 不在 R29 范围；支付与订单口径见 Owner Console 现有收入模块，不得混入产品漏斗 | 不在本字典 |
| 激活后第 7/30 日留存曲线 | 需更长窗口的同 cohort 逐日数据 | DATA INSUFFICIENT |
| 页面级行为（停留时长、点击、滚动、单页浏览） | 刻意不采集 PV/页面行为 | 不提供 |
| NPS / 满意度趋势 | 仅有反馈可选 1–5 评分，样本量小且非随机抽样，不构成 NPS | DATA INSUFFICIENT |
| 全时期累计注册数（超过 90 天） | `signup_completed` 90 天清理，`registeredUsersTotal` 仅代表保留期内去重注册用户；全时期注册数应查 Supabase `profiles` | 需另查 `profiles` |

---

## 10. 已知限制

1. **保留期截断**：90 天前的 `signup_completed` 被清理后，`registeredUsersTotal` 下降、长周期 cohort 不再出现在激活统计中；这是保留策略的直接结果。
2. **激活降级/升级**：若 7 天内已完成 `report_viewed`，但此后 `audit_completed` 对应事件因清理被删，则后来的重新计算可能改变历史指标——目前保留期 90 天 > 7 天，正常不会发生。
3. **每用户项目数**分母为窗口内新注册 cohort，不是全站活跃用户；它衡量「新注册用户的建项目强度」，跨窗口对比时需注意 cohort 大小。
4. **回访率基于 `app_active`**：只统计有业务动作的日子，不统计仅登录/仅打开页面（登录事件另见漏斗 `loginUsers`）。仅登录未操作的用户不算活跃。
5. **`projectToAuditRate`** 的审计不强制要求 `props.projectId` 与首项目一致，只要 7 天内有成功审计即算。
6. **`auditToReportRate`** 中 `report_viewed` 不限时间窗口，只要与窗口内 `audit_completed` 的 `ref_id` 匹配即算（打开历史报告也算，但事件本身按首次打开幂等）。
7. **测试/合成数据**：自动化测试、Staging 验收产生的合成事件不会自动从生产统计中「排除」——生产环境验收后必须按 `R29_PRODUCT_OPERATIONS.md` 第 10 节清理合成账号及其事件，清理后以实际保留数据为准。
8. **时区**：管理端未做本地时区转换，全部 UTC；跨时区用户在 UTC 日界附近可能被归到不同日。

---

## 11. R30 真实运营基线（2026-12-21 只读核验）

> 本节只记录生产真实数据状态，不改变上述任何口径。数据获取：Supabase `db query --linked/--project-ref` 只读；Turso `TURSO_READONLY_*` 只读；不写生产。

- Production `auth.users` = 0、`profiles` = 0、`projects` = 0、`product_feedback` = 0、`orders` = 0：近 7/30/90 天新增注册为 0，漏斗各阶段人数均为 0，`/admin/product` 7/30/90 均显示「数据积累中」。
- `product_events` = 0、`product_error_events` = 0：所有比率（激活率、回访率、失败率、重复审计比例、首次价值时间）分母为 0 → **DATA INSUFFICIENT（`null`）**，不得写成 0%。
- 历史遗留 Turso 业务数据（12 projects / 51 audits / 46 completed / 5 failed（均为 2026-08-06 旧 SQLite 参数错误）/ 7 条 `startpage-unparsed` completed / 2079 audit_issues；时间 2026-08-06 ~ 11-05）没有对应的现行认证账号（当前 Supabase 创建于 2026-12-18），**不得归入真实用户指标或用作当前审计成功率结论**。
- 12 月分析/遥测表残留：`analytics_events` 69 行（含 12-21 R29 合成 3 行）、`provider_usage_events` 10 行（8 次 SerpApi `unconfigured`、2 次 self-crawl，成本 0）、`audit_usage_per_user` 1 行（2026-12-21）。这些是旧版归因/遥测数据或 R29 合成残留，不属于 `product_events` 口径；生产数据清理不在 R30 授权内，按原样记录。
- 解读规则：真实用户数据恢复前，运营周报须将「用户获取 / 激活 / 留存 / 付费需求」标为 DATA INSUFFICIENT，不得以注册测试账号或历史遗留数据充当真实运营结果。

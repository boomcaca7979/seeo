# SeeO R29 产品运营手册（真实用户运营准备）

> 适用版本：R29（2026-12）
> 关联文档：`docs/operations/R29_METRICS_DICTIONARY.md`（指标口径，唯一实现 `src/lib/analytics/product-metrics.ts`）
> 适用环境：Production `https://www.seeo.asia`、Staging Supabase `iynvbfsrvffhqdaymzib`、Production Supabase `vlmlgbyfphcxubtqfdiw`

本手册覆盖第一方产品事件、首次使用引导、用户反馈、产品运营看板、错误可观测、数据保留与合成数据清理。所有能力均不引入新付费服务、不安装新依赖、不接入 GSC API / DataForSEO / 新按量 API。

---

## 1. 能力总览

| 能力 | 入口 | 存储 | 访问控制 |
| --- | --- | --- | --- |
| 第一方产品事件（账号事件 12 类 + 匿名专属 5 类；R31 追加匿名审计漏斗） | 账号事件服务端业务成功后写入 + 客户端仅 `POST /api/product/events`（登录/注册会话事件 + 认证失败错误码）；匿名页面/CTA 事件客户端上报（身份只取服务端匿名 Cookie）；匿名审计生命周期事件由服务端写入 | Turso `product_events`、`product_identity_links`、`product_error_events`（`SCHEMA_VERSION = 11`） | 账号身份来自 Session；访客/demo 不记账号事件；匿名身份来自 `seeo_anon_id` HttpOnly Cookie；限流 |
| 首次使用动态引导 | `/app`（`Onboarding.tsx` + `src/lib/onboarding/guide.ts`） | 读取 Turso 真实业务事实（`getOnboardingFacts`） | 登录用户本人 |
| 用户反馈 | Dashboard 卡片入口（`FeedbackLauncher`）+ Settings「用户反馈」tab（`FeedbackForm`） | Supabase `public.product_feedback`（迁移 0020） | RLS：仅本人 insert/select；`POST /api/feedback` 限流 10 次/10 分钟/用户 |
| 产品运营看板 | `/admin/product`（7/30/90 天切换） | 读取 `product_events` / `product_error_events` / `product_feedback` 聚合 | `checkAdmin()`（`ADMIN_USER_IDS`，未配置 503、未登录 401、非白名单 403） |
| 反馈管理 | `/admin/feedback`（状态/类型筛选、改状态 `new/in_progress/resolved`、管理员备注 ≤1000 字） | `product_feedback` | `checkAdmin()`；API 同样守卫 |
| 错误可观测 | 结构化 JSON 日志 + `product_error_events` | Turso `product_error_events` | 无用户明细；不记凭据/正文 |
| 数据保留 | 90 天：每日 Cron + 每 50 次事件写入触发惰性清理（单批 ≤500 行） | — | Cron 需 `CRON_SECRET` |
| 隐私说明 | `/privacy`（中英文） | `messages/zh.json`、`messages/en.json` 的 `privacyPage` | 公开 |

---

## 2. 数据模型与迁移

### 2.1 Turso（代码自动迁移，`src/lib/db/migrations.ts`）

- `SCHEMA_VERSION = 11`（R31 由 10 升至 11）；新增表：
  - `product_events(id INTEGER PK AUTOINCREMENT, event_name TEXT NOT NULL, user_id TEXT NOT NULL, ref_id TEXT, props TEXT, created_at TEXT NOT NULL DEFAULT datetime('now'))`
    - 索引：`idx_product_events_name_time(event_name, created_at)`、`idx_product_events_user_time(user_id, created_at)`、`idx_product_events_time(created_at)`
    - 去重：部分唯一索引 `idx_product_events_dedupe ON product_events(event_name, user_id, ref_id) WHERE ref_id IS NOT NULL`；写入用 `INSERT OR IGNORE`
    - `user_id` 取值：账号事件 = Turso 业务身份 `tursoUserId`；匿名访客事件 = `anon:` + SHA-256(匿名 Cookie 令牌) 的 64 位 hex（见第 15 节）
  - `product_identity_links(id INTEGER PK AUTOINCREMENT, anon_id TEXT NOT NULL, user_id TEXT NOT NULL, linked_at TEXT NOT NULL DEFAULT (datetime('now')), UNIQUE(anon_id, user_id))`
    - 索引：`idx_product_identity_links_user(user_id, linked_at)`、`idx_product_identity_links_anon(anon_id, linked_at)`
    - R31 匿名→账号转化关联表（仅统计用途）；只在服务端验证注册会话成功后写入；不参与登录/权限/业务归属，不写 `identity_map`
  - `product_error_events(id INTEGER PK AUTOINCREMENT, error_code TEXT NOT NULL, category TEXT NOT NULL, module TEXT NOT NULL, request_id TEXT, created_at TEXT NOT NULL DEFAULT datetime('now'))`
    - 索引：`idx_product_error_events_time(created_at)`、`idx_product_error_events_code(error_code)`
- **迁移指纹契约**：`src/lib/db/schema-init.test.ts` 的 `MIGRATE_BODY_SHA256` 与迁移体绑定。任何修改 `migrations.ts` 迁移体的提交都必须同步重算该常量，否则测试失败。
- 应用方式：无需手工操作，应用启动/首个 DB 请求时自动执行 `migrate()`；Staging 与 Production 的 Turso 由部署后的首个请求自动升级。首次初始化后可在日志中观察到迁移完成；本地/隔离环境可用 `getOnboardingFacts` 与 `recordProductEvent` 冒烟验证表存在。

### 2.2 Supabase（迁移 0020，必须手工 apply）

- 文件：`supabase/migrations/0020_product_feedback.sql`
- 表 `public.product_feedback`：
  - `id uuid PK default gen_random_uuid()`、`user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE`
  - `type text CHECK (type IN ('bug','feature','experience','other'))`
  - `content text CHECK (char_length(content) BETWEEN 1 AND 2000)`
  - `rating smallint CHECK (rating IS NULL OR rating BETWEEN 1 AND 5)`
  - `module text CHECK (char_length(module) BETWEEN 1 AND 40)`
  - `status text CHECK (status IN ('new','in_progress','resolved')) DEFAULT 'new'`
  - `admin_note text CHECK (admin_note IS NULL OR char_length(admin_note) <= 1000)`
  - `created_at timestamptz DEFAULT now()`、`updated_at timestamptz DEFAULT now()` + 更新触发器 `touch_product_feedback_updated_at`
- 权限：
  - `GRANT SELECT, INSERT ON public.product_feedback TO authenticated`（**不授予 UPDATE/DELETE**）
  - `GRANT ALL ON public.product_feedback TO service_role`
  - 启用 RLS；policy：`product_feedback_insert_own`（`WITH CHECK (user_id = auth.uid())`）、`product_feedback_select_own`（`USING (user_id = auth.uid())`）；无 update/delete policy
- 应用命令（先 dry-run 确认唯一 pending 为 0020）：

```bash
supabase migration list --project-ref <REF>        # 可选：核对 0001–0019 已一致
supabase db push --project-ref <REF> --dry-run     # 期望仅列出 0020_product_feedback.sql
supabase db push --project-ref <REF>               # 应用
supabase db push --project-ref <REF> --dry-run     # 期望 up to date
```

- 远程 catalog 校验 SQL（通过 `supabase db query --project-ref <REF> --linked "<SQL>"`）：

```sql
-- 1) 表存在且 RLS 开启、表级权限仅 authenticated(SI) + service_role + postgres
select relname, relrowsecurity from pg_class where relname = 'product_feedback';
select grantee, string_agg(privilege_type, ',' order by privilege_type) as privs
  from information_schema.role_table_grants
 where table_name = 'product_feedback' group by grantee order by grantee;
-- 2) 仅两条 policy（insert/select 本人）
select policyname, cmd, roles, qual, with_check from pg_policies where tablename = 'product_feedback';
-- 3) 触发器与 check 约束
select tgname from pg_trigger where tgrelid = 'public.product_feedback'::regclass and not tgisinternal;
select conname, pg_get_constraintdef(oid) from pg_constraint where conrelid = 'public.product_feedback'::regclass;
```

- **不许**在 0020 未应用时上线 `/admin/product` 的反馈统计：`getFeedbackStats` 会降级为 `available:false`，页面显示 Unavailable，不阻塞其他指标与业务。

---

## 3. 第一方事件与业务接线点

完整事件字典见 `R29_METRICS_DICTIONARY.md` 第 3 节。运维需记住的接线点：

| 事件 | 代码位置 |
| --- | --- |
| `signup_completed` / `login_completed` | `src/components/auth/AuthForm.tsx` → `src/lib/analytics/product-client.ts` → `POST /api/product/events`（`src/app/api/product/events/route.ts`） |
| 认证失败错误码 `SIGNUP_FAILED` / `LOGIN_FAILED` | `AuthForm.tsx` → `reportClientAuthFailure` → `POST /api/product/events`（`type:"error"`） |
| `onboarding_started` | `src/app/(default)/(dashboard)/app/page.tsx`（渲染引导前） |
| `project_created` + `app_active` | `src/app/api/projects/route.ts` POST 成功后 |
| `audit_started` + `app_active` | `src/app/api/audit/start/route.ts` `createAudit()` 成功后 |
| `audit_completed` / `audit_failed` | `src/lib/audit.ts` `runAudit()` 落库成功/失败后 |
| `report_viewed` + `app_active` | `src/app/api/audit/latest/route.ts`（服务端校验归属与成功状态后） |
| `keyword_created` + `app_active` | `src/app/api/tracking/route.ts` POST 成功后 |
| `competitor_created` + `app_active` | `src/app/api/competitors/route.ts` POST 成功后 |
| `feedback_submitted` + `app_active` | `src/app/api/feedback/route.ts` 插入成功后 |
| 账户删除清理 | `src/app/api/account/delete/route.ts`（`purgeProductEventsForDeletedAccount(tursoUserId)`，在 `deleteUser` 成功后执行，best-effort） |
| 90 天保留清理 | `src/app/api/automation/run/route.ts`（GET Cron 授权通过后执行 `runProductRetentionCleanup()`，响应 `data.productCleanup = { eventsDeleted, errorsDeleted }`）；`product-events.ts` 每 50 次成功写入触发一次惰性清理 |

**约束（改动时保持）**：

- 写入失败永不抛错、永不阻断/改变业务响应。
- 不新增事件名、不删改已有事件名（追加式契约）；`PRODUCT_EVENT_NAMES` 为唯一名单。
- `props` 只允许短标量；新增 props 前核对不会包含域名/URL/关键词/竞品名/邮箱/Token/自由文本。
- 新增客户端可上报事件必须同步更新 `CLIENT_PRODUCT_EVENTS` 与服务端校验；目前仅登录/注册两类。
- 新增 API 错误码必须同步注册 `src/lib/errors/api-error-codes.ts` 与 `messages/zh.json` + `messages/en.json` 的 `apiErrors`（`api-error-catalog.test.ts` 会校验），并在响应体中保留 `error` 字段（`errorBody()` 或同对象 `error:`）。

---

## 4. 首次使用体验（动态 6 步引导）

- 状态计算纯函数：`src/lib/onboarding/guide.ts` 的 `computeOnboardingGuide(facts, projectCount)`；事实来源：`src/lib/db/product.ts` 的 `getOnboardingFacts(tursoUserId)`。
- 6 步：`account`（固定已完成）、`project`（项目数 > 0 或存在审计记录）、`audit`（存在成功审计：`status IN ('completed','completed_with_warnings')` 且 `COALESCE(error_code,'') <> 'STARTPAGE_UNPARSED'`）、`report`（存在 `report_viewed` 且 `ref_id = 'audit:' || 成功审计 id`）、`act`（问题处理状态发生变化：`audit_issue_resolutions` / `finding_actions` 非 open 或 `audit_findings` 为 resolved/dismissed）、`reaudit`（同域名成功审计 ≥ 2 次）。
- 进度只由真实业务数据推导，**不因访问页面而推进**。
- 首屏渲染：`/app` 服务端在 `projects.length === 0` 或 `!guide.firstValueReached` 时渲染 `<Onboarding … projectCount facts />`，并调用 `recordOnboardingStarted`；达成首次价值（成功审计 + 打开对应报告）后渲染常规工作台。`dashboard-first-paint.test.ts` 钉住首屏并行加载结构与字符串契约，修改 `app/page.tsx` 时勿破坏。
- 引导内容：进度条、6 步列表（已完成/当前/未开始）、首次价值解释、当前状态卡（审计运行中/最近失败原因与重试/报告已就绪去查看）、唯一主 CTA（按 `nextAction.key` 变化：`create_project`/`open_audit`/`retry_audit`/`watch_audit`/`view_report`/`none`）。
- 文案命名空间：`messages/*.json` 的 `dashboard.shared.onboarding.*`。
- 失败原因文案映射：`INVALID_URL`、`STARTPAGE_UNPARSED`、`PAGES_FAILED`、`PARTIAL_CRAWL`、`TIMEOUT`、`NETWORK`、`default`（未知错误码显示通用提示，不展示原始错误字符串）。

---

## 5. 用户反馈

### 5.1 用户侧

- **Dashboard 入口**：`/app` 底部卡片（`FeedbackLauncher module="dashboard" variant="card"`），点击打开弹窗表单。
- **Settings 入口**：`/app/settings` 新增「用户反馈」tab，内嵌 `FeedbackForm module="settings"`。
- 表单：类型（`bug` / `feature` / `experience` / `other`，必选）、内容（5–2000 字符，必填，前端计数）、满意度评分（可选 1–5）、固定模块标识（`dashboard` / `audit` / `reports` / `keywords` / `competitors` / `settings` / `other`，随入口自动带入，不接受用户自由输入模块名之外的任意路径）。
- 提交：`POST /api/feedback`，成功返回 201 `{ data: { id, createdAt, status } }`，前端显示成功状态并提供「再写一条」；失败映射错误码展示（含 `requestId`），按钮 `inFlight` 同步锁防重复提交。
- 服务端校验（`src/lib/feedback/service.ts`）：
  - 未登录 401 `AUTH_REQUIRED`；演示模式 400 `DEMO_MODE`；JSON 非法 400 `INVALID_JSON`；
  - 校验失败码：`INVALID_TYPE`、`INVALID_MODULE`、`CONTENT_TOO_SHORT`、`CONTENT_TOO_LONG`、`INVALID_RATING`；
  - 同用户 10 分钟内相同类型 + 相同规范化内容 → 409 `DUPLICATE_FEEDBACK`（`hasDuplicateRecentFeedback` 查询不可用时降级放行，不阻塞提交）；
  - 限流 `feedback:<authUserId>` 10 次/10 分钟 → 429 `RATE_LIMITED`（带 `Retry-After`）；
  - 写库只通过 `createServer()`（RLS 生效，`user_id = auth.uid()` 由服务端会话决定，忽略客户端 `user_id`）；`product_feedback` 不可用 → 503 `FEEDBACK_UNAVAILABLE` / 写入失败 → 500 `FEEDBACK_SUBMIT_FAILED`（同时 `reportProductError` 记错误事件）。
- 隐私：反馈正文只存 `product_feedback.content`，**不写入** `product_events` 或错误日志；`feedback_submitted` 事件只带 `{ type, module }`。

### 5.2 管理员侧（Owner Console）

- 页面 `/admin/feedback`：显示最近 100 条（`listFeedbackAdmin({ status, type, limit: 100 })`），支持状态筛选（全部/待处理/处理中/已解决）、类型筛选（全部/问题 Bug/功能建议/使用体验/其他）、总数提示。
- 每条展示：状态徽标、类型、固定模块标识、满意度评分（如有）、UTC 时间（`formatWhen` 按现有控制台约定）、正文（保留换行）、管理员备注（如有）；操作区 `FeedbackAdminControls` 可选择状态并填写备注（≤1000 字）保存。
- API：
  - `GET /api/admin/feedback?status=all|new|in_progress|resolved&type=&limit=1..200` → `{ data: { available, rows, total } }`；非法状态 400 `INVALID_STATUS`，非法类型 400 `INVALID_TYPE`；表不可用 503 `FEEDBACK_UNAVAILABLE`。
  - `PATCH /api/admin/feedback` body `{ id, status, adminNote? }` → 204/200 `{ data: row }`；非法 id 400 `INVALID_ID`，不存在 404 `FEEDBACK_NOT_FOUND`，超长备注 400 `NOTE_TOO_LONG`，缺失/非法状态 400 `INVALID_INPUT`，不可用 503 `FEEDBACK_UNAVAILABLE`，其他 500 `FEEDBACK_UPDATE_FAILED`。成功时输出结构化审计日志（`kind:"admin_action", action:"feedback_update", feedbackId, status, reviewedBy`），**不含反馈正文**。
  - 所有方法先执行 `checkAdmin()`：未配置 `ADMIN_USER_IDS` → 503 `ADMIN_NOT_CONFIGURED`；未登录 401；非白名单 403；普通用户不能读写任何反馈管理接口。
- 运维注意：Production 的 `ADMIN_USER_IDS` 由 Owner 管理，**R29 不修改 Production 的 `ADMIN_USER_IDS`**；未配置时 `/admin/*` 全部 fail-closed（显示未配置提示，不泄露数据）。Staging 如需验收，可仅在 Staging 环境变量配置受控管理员 UUID，验收后按需保留/移除。

---

## 6. 产品运营看板（`/admin/product`）

- 页面：`src/app/(default)/admin/product/page.tsx`；入口在 `AdminShell.tsx` 导航「产品运营」。
- 页面级守卫：`const guard = await checkAdmin(); if (!guard.ok) return <AdminGuardMessage code={guard.code} error={guard.error} />;`
- 数据来源：`getProductOpsMetrics(days)`（只读适配器 `getAnalyticsReadAdapter()`，仅允许单条 SELECT/WITH）+ `getFeedbackStats(fromDayT00:00:00.000Z)`。API `GET /api/admin/product-metrics?days=7|30|90` 返回同样聚合结构（供自动化/诊断使用）。
- 窗口切换：`WindowSwitcher` 7/30/90 天（UTC 自然日，含今日）。
- 页面区块：顶部核心计数（注册/登录/建项目/完成审计/查看报告/提交反馈用户）→ 注册与激活漏斗（7 步漏斗 + 激活指标含首次价值时间）→ 活跃、留存与产品使用（活跃用户、DAU 均值、WAU、新用户 7 日回访率；深度指标表）→ 功能使用（8 类事件 events/users）→ 按日趋势（活跃、注册、完成审计、查看报告 4 组柱状）→ 错误与失败事件（错误总数、审计失败数、失败率/成功率、按日错误趋势、Top 错误码）→ 用户反馈（窗口内统计 + 跳转 `/admin/feedback`）。
- **数据积累中**：`hasEvents=false` 时页面不显示一组伪造 0%，而是明确提示数据积累中；任何分母为 0 的比率显示 `—`（或对应提示），仅真实 0 显示 `0.0%`。`registeredUsersTotal` 受 90 天保留限制，口径见指标字典第 9 节。
- 窗口默认 7 天；非法 `days` 归一为 7（`normalizeProductWindow`）。

---

## 7. 错误可观测

- 唯一入口：`src/lib/observability/errors.ts`
  - `resolveRequestId(req)`：优先读请求头 `x-request-id`，否则生成 UUID；用于把 HTTP 响应与日志/数据库行关联。
  - `reportProductError({ code, requestId?, error?, meta? })`：纯观测，永不抛错；输出 `console.error(JSON.stringify({ level:"error", kind:"product_error", code, category, module, requestId, at, errorName, errorSummary, meta }))` 并写 `product_error_events(error_code, category, module, request_id, created_at)`；返回最终使用的 `requestId`。
  - `errorBody(error, code, requestId?, extra?)`：统一错误响应 `{ error, code, requestId?, ...extra }`，保持现有 `error` + `code` 契约。
  - `sanitizeErrorSummary`：压平空白、去控制字符、截断（约 200 字符），绝不写堆栈/请求体/凭据；`errorSummary` 仅来自 `Error.message` 或字符串错误摘要，不写 Cookie/Authorization。
- 已接入路由/模块：`src/app/api/projects/route.ts`（`PROJECT_QUERY_FAILED` / `PROJECT_CREATE_FAILED` / `PROJECT_UPDATE_FAILED` / `PROJECT_DELETE_FAILED`）、`src/app/api/audit/start/route.ts`（`AUDIT_START_FAILED`、`AUDIT_EXECUTION_FAILED`）、`src/lib/audit.ts`（`AUDIT_EXECUTION_FAILED`）、`src/app/api/reports/route.ts`（`REPORT_READ_FAILED` / `REPORT_SAVE_FAILED` / `REPORT_CREATE_FAILED`）、`src/app/api/reports/[id]/route.ts`（`REPORT_DELETE_FAILED`）、`src/app/api/tracking/route.ts`（`KEYWORD_OP_FAILED`）、`src/app/api/competitors/route.ts`（`COMPETITOR_OP_FAILED`）、`src/app/api/feedback/route.ts`（`FEEDBACK_SUBMIT_FAILED`）、`src/app/api/product/events/route.ts`（`PRODUCT_EVENT_INGEST_FAILED`、客户端 `SIGNUP_FAILED` / `LOGIN_FAILED`）、`AuthForm.tsx`（浏览器侧认证失败上报）。
- 定位步骤：
  1. 用户侧报错会带 `requestId`（界面错误下方显示）；用 `requestId` 在日志聚合中搜索 `"kind":"product_error"` 对应行，或用 SQL 查 `SELECT * FROM product_error_events WHERE request_id = '<id>' ORDER BY id DESC`。
  2. 无 requestId 时：`/admin/product` → 「错误与失败事件」看 Top 错误码与日趋势 → 再按 `error_code` + `module` 在日志中筛选。
  3. 审计执行失败可另用 `requestId = audit:<auditId>` 关联 `product_error_events.request_id` 与 `audits` 表。
- 隐私红线：不记录密码、Token、Cookie、Service Role Key、完整请求体、用户输入正文、邮箱、域名/URL、关键词原文、竞品名。新增错误码必须带 `category` 与 `module` 并在 `src/lib/observability/errors.ts` 的 `PRODUCT_ERROR_CODES` 注册（`errors.test.ts` 会校验）。

---

## 8. 隐私与费用

### 8.1 隐私说明（中英文同步更新）

`/privacy`（`messages/zh.json` / `messages/en.json` 的 `privacyPage`）已如实补充：
- 收集的第一方产品事件类型（注册/登录/引导/项目/审计/报告查看/关键词/竞品/反馈/产品内有效操作）及用途（运营指标与改进产品）；
- **不向第三方分析平台发送产品使用数据**（第一方事件存 Turso）；不采集页面级浏览行为 / 查询参数；
- 事件保留 90 天，到期自动清理；账户删除时清理该用户的产品事件（`product_events`），错误事件无用户关联、仅保留错误码/模块/时间（≤90 天）；
- 反馈内容、类型、可选评分、固定模块标识存储于 Supabase，仅本人可读取（RLS）与管理员运营处理；删除账户随 `auth.users` 级联删除；
- Cookie：仅使用维持登录会话与语言偏好所必需的 Cookie；
- R31 补充：第一方匿名统计 Cookie `seeo_anon_id`（HttpOnly、SameSite=Lax、Path=/、30 天，HTTPS 时加 Secure；仅存随机令牌，库中只存哈希；不由 IP/浏览器指纹/邮箱/手机号生成；清除 Cookie 即新匿名访客）；匿名事件 90 天保留；无 GA / 无第三方分析 / 不向广告平台共享；账户删除时清理可关联的账号事件与匿名关联记录，匿名事件保留为不可关联的匿名哈希（其他匿名访客不受影响）。中英文 `privacyPage` 已同步；
- 最后更新：2026 年 12 月（en: December 2026）。
- 登录/注册页底部新增「条款 · 隐私」链接（`AuthForm.tsx`，使用既有 `legalNoticePrefix` / `termsLink` / `privacyLink` 文案键）。

### 8.2 费用与外部依赖

- 无新增付费服务、无新增 npm 依赖、无基础设施升级。
- 未接入 GSC API、Google Cloud、DataForSEO、新按量 API、SerpApi（原有 SERPAPI_KEY 未新增调用点；排名查询等原有计费路径的行为未改）。
- 新增存储：Turso 两张表（每事件一行，90 天滚动清理，单批 ≤500 行/次，Cron 每日一次 + 每 50 次写入惰性一次）与 Supabase 一张 `product_feedback` 表；均使用现有免费/既有实例容量。
- 错误上报写入失败静默、不重试放大请求量；限流避免滥用写入。

---

## 9. Staging 验证流程（受控、可复现）

前置：`supabase` CLI 已登录（`supabase projects list` 可见 seeo-staging / seeo-production）；Staging Supabase `iynvbfsrvffhqdaymzib`；本地应用使用隔离的本地 Turso 文件库（`TURSO_DATABASE_URL=file:///tmp/<dir>/r29.db`、`TURSO_AUTH_TOKEN=local`）并设置 `VERCEL_ENV=preview`（生产守卫要求）与 Staging Supabase 的三把 key（URL / anon(publishable) / service_role）。**不得**把 Staging key 写入仓库或提交。

1. **应用 0020 到 Staging**：`supabase db push --project-ref iynvbfsrvffhqdaymzib --dry-run` → 确认仅 0020 → `db push` → 复跑 dry-run（up to date）→ 用第 2.2 节 catalog SQL 核对 RLS/权限/触发器。
2. **启动隔离实例**：`next build` + `next start`（或 dev，以 `localhost:PORT` 访问；不要用 `127.0.0.1`，避免 `blockCrossSiteDEV` 导致 HMR 失效）。真实浏览器用系统 Chrome headless + CDP（`--headless=new --remote-debugging-port=<port> --user-data-dir=/tmp/... --no-sandbox --disable-gpu`），避免依赖 playwright 内核下载。
3. **用户 A（合成邮箱，如 `seeo-r29-a-<run>@seeo-staging-test.invalid`）**：
   - 注册 → 自动登录 → `/app` 出现 6 步引导（步骤 1 已完成、当前步骤为建项目）；
   - 建项目（项目创建 Modal，真实写入 Supabase + 本地 Turso）→ `project_created`；
   - 用项目域名开始一次**真实自托管审计**（自托管爬虫抓取，不触发付费 Provider）→ `audit_started` → 等待完成（`audit_completed` 或 `audit_failed`，用真实结果判定步骤推进，不人为伪造成功）；
   - 打开报告（`GET /api/audit/latest` 或报告页，服务端记 `report_viewed`）→ 回 `/app` 检查引导：成功审计 + 已看报告后 `firstValueReached=true` 应离开引导显示工作台；
   - 添加追踪关键词（`keyword_created`）、竞争对手（`competitor_created`）；
   - 在 Dashboard 卡片入口 / Settings「用户反馈」tab 提交反馈（`feedback_submitted`，201）；
   - 退出再登录（`login_completed`，按 UTC 日幂等）→ 验证项目、关键词、竞品、反馈持久化；
   - 记录浏览器视口 375 / 390 / 430 / 1280px 的中英文截图（英文 Dashboard 通过 `NEXT_LOCALE=en` Cookie 切换）；检查无横向溢出与关键控件可点。
4. **用户 B（另一个合成邮箱，独立身份）**：
   - 注册/登录后看不到 A 的任何项目/审计/关键词/竞品/反馈；
   - 直接用 A 的资源 ID 请求对应 API/页面应 404（归属校验），不能通过伪造 `user_id` 写入/读取；
   - 独立提交反馈成功，且 `/admin/feedback` 中为两条不同 `user_id` 的记录。
5. **事件与权限核对**（Turso SQL 直查本地隔离库；Staging Supabase 用 `db query` 或 service_role 只读核对）：
   - `SELECT event_name, user_id, ref_id, COUNT(*) FROM product_events GROUP BY 1,2,3`：无重复 `(event_name,user_id,ref_id)`；A/B 事件不串用户；
   - 无敏感列值：`props` 不含域名/URL/关键词/竞品名/邮箱/Token/正文；`product_error_events` 无堆栈/正文；
   - 匿名/访客/演示身份不写入；`POST /api/product/events` 伪造 `userId`/`occurredAt` 被忽略（以 Session 解析身份与 `profiles.created_at` 为准）；非白名单事件 400；
   - 普通用户访问 `/admin/product`、`/admin/feedback` 及 `/api/admin/product-metrics`、`/api/admin/feedback` 被拒（未配置 `ADMIN_USER_IDS` → 503；已配置但非管理员 → 403；未登录 → 401），不返回任何运营数据。
6. **管理员验收**（仅在 Staging 环境临时配置受控 `ADMIN_USER_IDS=<合成管理员 auth UUID>`，不改 Production）：
   - 管理员登录（或按现有方式建立会话）访问 `/admin/product`：7/30/90 切换、漏斗、激活、「数据积累中」呈现、按日趋势、错误区、反馈统计；`/api/admin/product-metrics` 与页面一致；
   - `/admin/feedback`：列表、状态筛选、类型筛选；对一条反馈 PATCH 改状态 `new → in_progress → resolved` + 备注并刷新持久化；界面显示成功提示；
   - 普通用户会话直接调用 PATCH 应 403（不是 200/404 泄露）。
7. **账户删除清理**（合成用户 B 或 A）：在 Settings 账户页执行删除（需密码复核 + `DELETE` 确认）或在 Staging 用受控脚本调用 `POST /api/account/delete`；确认：
   - `product_events` 中该用户行数为 0（`purgeProductEventsForDeletedAccount` 在 `deleteUser` 成功后执行；若 `deleteUser` 失败则保留数据可重试）；
   - `product_feedback` 随 `auth.users` 级联删除（`ON DELETE CASCADE`）；
   - 登录该账号返回无效凭据；A/B 另一用户数据不受影响。
   - 注：`product_events` 清理在 `deleteUser` 之后执行属于 best-effort；若检测到残留，按第 10 节 SQL 补清并记录。
8. **合成数据清理**（验收结束后必须执行）：见第 10 节。

---

## 10. 合成数据清理手册

> 仅针对**本轮验收创建的合成身份**（命名可识别，如 `seeo-r29-*@seeo-staging-test.invalid` / `r29-*@example.com` 等），不得清理真实用户数据。清理前先只读查询确认目标集合，记录计数后再删除；清理后逐表复核。

### 10.1 Turso

1. 先找出合成用户对应的 Turso 业务身份（`tursoUserId` 可能与 Supabase Auth UUID **不同**）：
   - 有 0019 独立身份的新账户：查 `SELECT auth_user_id, turso_user_id FROM public.native_turso_identity WHERE auth_user_id IN (<合成 Auth UUID 列表>)`；
   - 有 0017 认领映射的账户：查 `SELECT new_auth_user_id, old_user_id FROM public.identity_map WHERE new_auth_user_id IN (<列表>) AND mapping_status = 'active'`（`old_user_id` 即 Turso 身份）；
   - 都没有的历史账户：`tursoUserId = auth_user_id`。
   - 应用内账户删除（`POST /api/account/delete`）会自动用解析出的 `tursoUserId` 清理该用户的 `product_events` 并级联删除 `product_feedback`；若走了应用内删除，仍需按下面 SQL 复核。
2. 只读核对（`<合成 user_id 列表>` 为上一步解析出的 `tursoUserId` 集合）：

```sql
SELECT user_id, event_name, COUNT(*) FROM product_events WHERE user_id IN (<合成 user_id 列表>) GROUP BY 1,2;
SELECT COUNT(*) FROM product_events WHERE user_id IN (<合成 user_id 列表>);
```

3. 删除产品事件（不要用宽泛条件）：

```sql
DELETE FROM product_events WHERE user_id IN (<合成 user_id 列表>);
```

4. 其他 Turso 表（projects/audits/keywords/competitors/audit_issues/…）的合成行按现有 R28 清理方式按 `user_id` 精确删除；`product_error_events` 不含 user_id，不能按用户删除（仅错误码/模块/时间，90 天自动过期），无需也无法按用户清理。
5. 复核：`SELECT COUNT(*) FROM product_events WHERE user_id IN (<列表>)` = 0。

### 10.2 Supabase（Staging / Production）

1. 先只读确认合成用户（按约定的可识别邮箱前缀过滤，禁止全表删除；R29 验收用前缀示例：`seeo.r29.%` 与 `seeo-r29-%`）：

```sql
SELECT id, email, created_at FROM auth.users WHERE email LIKE 'seeo.r29.%' OR email LIKE 'seeo-r29-%';
SELECT user_id, COUNT(*) FROM public.product_feedback WHERE user_id IN (<合成 UUID 列表>) GROUP BY 1;
SELECT id, user_id, type, module, status FROM public.product_feedback WHERE user_id IN (<合成 UUID 列表>);
```

2. 删除前确认反馈行；删除合成用户（`product_feedback` 会随 `auth.users` 级联删除；若直接删 `product_feedback` 也可，但推荐删 auth user 以连清 profiles/native_turso_identity 等）：

```sql
DELETE FROM auth.users WHERE id IN (<合成 UUID 列表>) AND (email LIKE 'seeo.r29.%' OR email LIKE 'seeo-r29-%');
```

3. 复核：

```sql
SELECT COUNT(*) FROM auth.users WHERE email LIKE 'seeo.r29.%' OR email LIKE 'seeo-r29-%'; -- 期望 0
SELECT COUNT(*) FROM public.product_feedback WHERE user_id IN (<列表>);    -- 期望 0
SELECT COUNT(*) FROM public.product_feedback WHERE content LIKE '%seeo-r29%' OR content LIKE '%R29 staging%'; -- 期望 0
```

> 若使用应用内删除（Settings → 账户删除）已完成用户删除，则 Supabase 侧应已级联清理；仍需按上面 SQL 复核，并清掉可能残留的 `product_events`（Turso）。
> 若 Staging 测试中把 `ADMIN_USER_IDS` 指向了合成管理员，验收后按 Staging 配置策略恢复/移除（不改 Production）。

---

## 11. 发布与回滚

### 11.1 发布顺序（建议）

1. 代码通过 `tsc --noEmit`、ESLint（新增/修改文件 0 error）、定向 Vitest、全量 Vitest（家用机/非沙箱；本沙箱全量结果不可信，见 `.workbuddy/memory` 说明）、`next build`（`/tmp` 副本排除 `.env*`）。
2. 先应用 Supabase 迁移 0020 到 **Staging** 并按第 9 节验收 → 再应用 0020 到 **Production**（`supabase db push --project-ref vlmlgbyfphcxubtqfdiw --dry-run` 确认仅 0020 → `db push` → catalog SQL 校验）→ 最后 `git push origin main` 触发 Vercel Production 自动部署（**不要手动 `vercel --prod`**）。
3. 部署后核对：GitHub Deployments API（Production、`sha` 匹配本次提交、`state=success`）；`https://www.seeo.asia/api/health` 200；首页/登录/隐私页 200；`/admin/product` 在 Production 无 `ADMIN_USER_IDS` 时 fail-closed。
4. 生产最小验收（合成身份）：注册→登录→建项目→免费审计→打开报告→`product_events` 有对应事件（`signup_completed` / `project_created` / `audit_started` / `audit_completed` / `report_viewed`）→提交反馈 201 → 普通用户访问管理接口被拒 → 中英文/移动端无横向溢出 → 验收后按第 10 节清理合成用户及其 Turso 事件并逐表核验。
5. 不应触碰：Production `ADMIN_USER_IDS`（保持未配置/fail-closed）、支付开关（不开启真实支付）、既有订单/支付数据、真实用户数据。

### 11.2 回滚

- **代码回滚**：通过 `git revert` 或重新部署上一已知良好提交；不要 Force Push。R29 代码对旧数据兼容：即使 0020 未应用，`/admin/product` 反馈区块降级 Unavailable、其余页面不受影响；`product_feedback` 相关 API 返回 503 `FEEDBACK_UNAVAILABLE`，不阻塞项目/审计/报告。
- **迁移回滚**：0020 仅新增表，不修改既有表。如需回退功能可保留表（不删除数据）；确需删除时仅 Owner 在确认无反馈数据依赖后手工 `DROP TABLE public.product_feedback`（会丢失反馈数据，需先导出）。
- **Turso 事件表**：v10 仅新增两张表与索引，不影响既有表；如需停止采集，可回退对应代码提交，表可保留（不再写入，90 天后清理函数也不再被调用时为静态数据；可手工 `DELETE FROM product_events WHERE created_at < datetime('now','-90 days')`）。
- **紧急关闭产品事件写入**：回退 `src/lib/analytics/product-events.ts` 的调用接线即可（事件层本身失败静默，不会导致业务失败）；不建议在生产手工改 `migrations.ts`（会破坏指纹契约测试）。

---

## 12. 禁止边界与运维红线

1. 不把 `seo-growth/`（含真实邮箱的潜客库/日志）、`docs/reports/`、`evidence/`、`scripts/e2e/`、`v*.yaml` 等未跟踪文件纳入提交；`seo-growth` 永不进公开站点、sitemap、client bundle、`src/app`、`public`。
2. 不在客户端收集/上报：关键词原文、竞品名/域名、完整 URL/查询参数、IP（错误表无 IP 列）、用户自由文本、邮箱、Token、密码、Cookie；`props` 新增键必须过 `sanitizeProductProps` 且不命中敏感键正则。
3. 不把 `product_events` 当审计/业务交易的权威账本（权威仍是 `audits`/`projects`/`orders` 等），事件仅用于运营指标。
4. 不把错误事件当业务失败的唯一证据；错误事件是观测辅助，必须配合业务表与日志排查。
5. 不开启真实支付、不发营销邮件、不改订单/支付数据、不批量改真实用户数据、不配置/修改 Production `ADMIN_USER_IDS`、不恢复 `ADMIN_EMAILS`、不用 `user_metadata` 提权。
6. 任何对 Staging/Production 的写操作前先只读核对目标集合与计数；清理合成数据后必须逐表复核并报告；不输出/提交任何密钥或真实用户邮箱/UUID。
7. 若再次出现 `sandbox-exec: data object length exceeds maximum (65535)` 立即停止操作并上报阻塞，不要绕过。

---

## 13. 常见问题排查

| 现象 | 可能原因 | 处理 |
| --- | --- | --- |
| `/admin/product` 显示「数据积累中」但已有用户操作 | 窗口内确实无事件、`product_events` 为空、或事件写入失败（身份不是真实注册账号/guest/demo 被过滤） | 查 `SELECT COUNT(*) FROM product_events`；查日志 `kind:"product_error"`；确认用户为真实注册且身份解析成功（`IDENTITY_UNAVAILABLE` 表示 Turso 身份不可用） |
| 反馈提交返回 503 `FEEDBACK_UNAVAILABLE` | 0020 未应用或 Supabase admin 未配置 | 按第 2.2 节应用 0020 并校验 catalog；查 `/api/health` |
| 反馈提交 409 `DUPLICATE_FEEDBACK` | 同用户 10 分钟内相同类型+相同内容 | 提示用户修改内容或稍后再试；属预期防重复 |
| 引导步骤不推进 | 真实业务未达成（如审计失败、未打开对应报告、`STARTPAGE_UNPARSED` 不算成功审计） | 查看 `getOnboardingFacts` 对应事实与 `/app/audit` 审计状态；不要手工改事件伪造进度 |
| 审计完成但无 `report_viewed` | 用户未实际通过 `/api/audit/latest` 打开报告（直接访问其他页面不算） | 属口径预期；看板 `auditToReportRate` 会反映 |
| 普通用户访问 `/api/admin/*` 得 503 | Production 未配置 `ADMIN_USER_IDS`（fail-closed 预期） | 不需要修复；仅 Owner 在对应环境配置受控白名单后才会返回 401/403 区分 |
| Cron 清理未执行 | `/api/automation/run` 未带有效 `CRON_SECRET` 或调度未运行 | 查 Cron 日志与 `data.productCleanup`；手工触发需带 `CRON_SECRET`（仅服务端）；表内过期行也可在下一轮 Cron/惰性清理中删除 |
| 管理端反馈筛选页码/数量 | 固定最多显示最近 100 条（`limit` ≤200） | 用 `GET /api/admin/feedback?limit=200` 或缩小筛选条件；不做全量导出（PII 保护） |

---

## 14. R30 真实运营状态与文档索引（2026-12-21）

- 当前 Production 真实运营基线：Supabase 认证用户 0、`profiles` 0、`projects` 0、`product_feedback` 0、`orders` 0；Turso `product_events` 0、`product_error_events` 0。所有真实用户指标 DATA INSUFFICIENT；历史遗留 Turso 业务行（12 projects / 51 audits，2026-08 ~ 11）无现行账号，不作真实用户统计。
- 公开页面数据源说明（R30 文案）：`FeatureCards` 下方 `features.providerNote`；`/features/rank-tracking`、`/features/keyword-research`、`/features/competitor-analysis` 标题下 `how.providerNotice`；`/pricing` 顶部 `pricing.providerNotice`（中英文同步）。仅说明 SerpApi / DataForSEO 依赖与未配置时的「未配置 / —」行为，不改变任何权益或 Provider 开关。
- 数据通道提醒：`supabase/.temp/linked-project.json` 与 `.env.development.local` 的 `SUPABASE_SERVICE_ROLE_KEY` 属于旧项目 `vivtpitzyaegnzpekawt`（已非当前生产/Staging），不得用于生产读写；生产 Supabase 只读查询用 `supabase db query --project-ref vlmlgbyfphcxubtqfdiw --linked`（聚合输出，不导出邮箱/UUID）；生产 Turso 只读用 `TURSO_READONLY_DATABASE_URL` / `TURSO_READONLY_AUTH_TOKEN`，仍无生产写凭据。
- Provider 状态：SerpApi 未启用（`SERPAPI_ENABLED !== "true"`）；DataForSEO 未配置；GSC 未接入；AI Search 依赖 DataForSEO 未配置；`PAYMENTS_ENABLED` 默认关闭；`orders` = 0。
- 周度流程、周报模板、故障处理、免费体验检查、成本检查、商业化门槛、零付费获客计划见 `docs/operations/R30_GROWTH_PLAYBOOK.md`。
- 已知历史遗留：生产 Turso `audit_usage_per_user` 1 行（2026-12-21）、`analytics_events` 69 行（12 月，含 R29 合成 3 行）、`provider_usage_events` 10 行（12 月）为 R29 清理未覆盖的旧版遥测表残留；无生产 Turso 写凭据，本轮不清理，不用于运营指标。

---

## 15. R31 匿名免费审计漏斗运维说明（2026-12）

- **无新增定时任务**：R31 未新增任何 Cron、自动周报或后台轮询；匿名数据只在真实用户访问（页面/审计/报告/注册）或 Owner 主动打开 `/admin/product`、调用 `/api/admin/product-metrics` 时产生/计算。既有 `/api/automation/run` 中的 90 天清理逻辑保持不变（如运行会一并清理匿名事件与 `product_identity_links`），不新增调度。
- **迁移**：`SCHEMA_VERSION 10 → 11`，`migrate()` 新增 `product_identity_links` 表与索引（仅新增表，不改既有表）；`MIGRATE_BODY_SHA256` 已同步（`src/lib/db/schema-init.test.ts`）。Staging 验证后，Production 部署完成后首个 DB 请求（如 `/api/health`）会自动执行迁移；可用只读查询确认表存在。若只读通道在迁移前查询匿名漏斗可能失败，管理接口会返回 `anonymousFunnel: null` 并显示 Unavailable，不阻塞账号指标。
- **匿名 Cookie**：`seeo_anon_id`（HttpOnly、SameSite=Lax、Path=/、Max-Age 2592000、仅 HTTPS 加 Secure）。首次由 `POST /api/product/events` 匿名事件或 `POST /api/audit/start` 签发；`GET /api/audit/latest` 只读不签发。清 Cookie 即新访客。**不要**在日志、错误上报、数据库或客服流程中记录原始 Cookie 令牌。
- **事件接线位置**：
  - `homepage_viewed`：`src/components/analytics/HomeViewTracker.tsx`（挂载于 `src/app/[locale]/page.tsx`）→ `POST /api/product/events`（`CLIENT_ANONYMOUS_PRODUCT_EVENTS` 白名单）；
  - `free_audit_page_viewed` / `signup_cta_clicked`：`src/app/(default)/(dashboard)/app/audit/page.tsx` 客户端挂载 effect / CTA onClick → 同一白名单接口；
  - `free_audit_submitted` / 匿名 `audit_started`：`src/app/api/audit/start/route.ts`（域名服务端校验通过后 / `createAudit()` 成功后）；
  - 匿名 `audit_completed` / `audit_failed`：`src/lib/audit.ts` `runAudit()`（按 `options.analyticsAnonId` 分派，仅在 `finishAudit()` 落库成功后写入；与持久化状态一致）；
  - `audit_report_viewed`：`src/app/api/audit/latest/route.ts`（归属校验后、成功审计且非 `STARTPAGE_UNPARSED`、带合法匿名 Cookie）；
  - 匿名→账号关联：`POST /api/product/events` 只在 `signup_completed` **真实写入成功**（`recorded=true`）后读取**已有**匿名 Cookie 写 `product_identity_links`（无 Cookie 不生成、不关联；不按邮箱匹配）。`signup_completed` 只接受 Supabase Auth 可信创建时间（`auth.users.created_at`）在 24 小时内的登录会话，老账号/缺失时间/未来时间被拒绝（`reason:"not_new_signup"`），不以 `profiles.created_at` 或客户端时间作为依据；同一账号 `ref="signup"` 唯一幂等。
- **指标查询**：`/admin/product` 新增「匿名免费审计转化漏斗（未登录访客）」区块（7/30/90 天），登录用户区块保留原有注册/激活/回访指标；`GET /api/admin/product-metrics` 返回 `anonymousFunnel`（读取失败为 `null`）。口径详见 `R29_METRICS_DICTIONARY.md` 第 12 节。
- **保留清理**：`cleanupProductTables()` 增加删除过期 `product_identity_links`（返回 `{ eventsDeleted, errorsDeleted, linksDeleted }`）；账户删除 `purgeProductEventsForDeletedAccount(userId)` 删除该账号事件并解除其匿名关联，不删除匿名访客事件本身、不触碰 Guest 身份/`identity_map`/历史业务数据。
- **隐私/费用边界**：无 IP 画像、无浏览器指纹、无完整 UA（仅粗粒度设备类别）、无第三方追踪、无 GA/GSC API/DataForSEO/SerpApi 新调用、无新增付费基础设施、无新增依赖。
- **合成数据清理（R31 补充）**：除按既有手册清理合成账号的 `product_events` 外，还需清理 `product_identity_links` 中对应 `user_id` 行，以及合成匿名访客的 `anon:<sha256>` 事件（先只读查询确认集合与计数，按精确 `anon_id`/`user_id` 删除，禁止全表清理）。
- **内部验证流量排除**：R31 上线验证的 2 条 `homepage_viewed`（`id=19/20`、`2026-12-21 09:13:14/09:13:24`）与 1 条 `PRODUCT_EVENT_INGEST_FAILED`（`id=1`、`2026-12-21 09:13:25`，白名单校验 POST `project_created` 产生）按精确记录指纹只在统计层排除（原始记录保留、不误伤同窗口其他访客/错误事件），看板与接口分别返回 `internalValidationEventsExcluded` / `internalValidationErrorsExcluded`；不得把这两条首页事件当作真实外部访客，也不得把该错误事件当作真实系统故障。
- **运营准备**：`docs/operations/R31_FIRST_USERS_LAUNCH.md`（目标画像、卖点、渠道方案、指标边界、反馈收集、上线前核对；仅方案，未执行发布/发邮件/广告）。

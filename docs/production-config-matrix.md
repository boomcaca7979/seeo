# Production 配置完整性矩阵（R22，2026-12-18）

生成方式：从 `src/` 实际代码 `process.env.*` 引用全量扫描（含动态读取），非凭记忆罗列。**本矩阵不含任何 Secret 明文、长度、前后缀或哈希。** 状态口径：PASS=已有真实连接/行为验证证据；STAGING-VERIFIED=Staging 已验证但 Production 未验证；FAIL=已证实存在问题；BLOCKED=需 Owner/外部操作；NOT TESTED=存在但本轮未验证。

## 1. 运行时必需（核心）

| 变量 | 模块 | 代码引用 | 必需 | 配置环境 | 正确来源 | 当前确认 | 状态 | 缺失时用户可见表现 |
|---|---|---|---|---|---|---|---|---|
| `TURSO_DATABASE_URL` | 业务数据库（项目/关键词/审计/排名） | `src/lib/db` 等约 41 处 | 是 | Vercel 服务端 | Turso 控制台 `libsql://seeo-boomcaca7979.aws-us-east-1.turso.io` | 本地 .env 存在；R13-14 只读实测过 Production Turso 存活 | PASS（连接有效性为 R13-14 证据） | 全部业务 API 5xx/不可用，Dashboard 无数据 |
| `TURSO_AUTH_TOKEN` | 同上 | 约 40 处 | 是 | Vercel 服务端 | Turso 控制台（写权限 token） | 同上 | PASS（同上） | 同上 |
| `NEXT_PUBLIC_SUPABASE_URL` | Auth/认证 + profiles/orders | 约 22 处 | 是（Auth 开启时） | Vercel（值可公开） | **新 Production Supabase** Settings→API | 旧 Production 值已失效（项目删除）；Staging 值仅限 Staging | BLOCKED（待新项目创建） | 登录/注册不可用；`NEXT_PUBLIC_ENABLE_AUTH=true` 时站点 Auth 全挂 |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | 同上 | 约 9 处 | 是（同上） | Vercel（值可公开） | 新项目 anon key | 同上 | BLOCKED（同上） | 同上 |
| `SUPABASE_SERVICE_ROLE_KEY` | 服务端管理操作（webhook 落库、admin、identity_map、purge） | 20 个服务端 .ts | 是（同上） | **仅 Vercel 服务端，绝不进 NEXT_PUBLIC_*** | 新项目 service_role key | 同上；客户端无读取（admin 页面 .tsx 中仅 UI 提示文字，非代码引用） | BLOCKED（同上） | Creem webhook 落库失败、admin/recovery 不可用、账户删除不可用 |
| `NEXT_PUBLIC_ENABLE_AUTH` | Auth 总开关 | `src/lib/auth` 等 40 处 | 是 | Vercel | **Production 必须为字面量 `true`**；`false`/缺省 = demo 身份模式（guest/demo-user 身份，非真实用户） | 代码与测试确认 false 语义；生产现值未验证 | NOT TESTED | 值错为 false 时：全部登录变成 demo 身份，无法真实注册 |
| `NEXT_PUBLIC_APP_URL` | 站点根 URL（回调、链接、sitemap） | 4 处 | 是 | Vercel | `https://www.seeo.asia` | 名单确认；生产现值未验证 | NOT TESTED | 邮件链接/回调指向错误域 |
| `ADMIN_EMAILS` | Owner Console 白名单 | `src/lib/admin/auth.ts`（fail-closed） | 是（用 admin 时） | Vercel 服务端 | Owner 邮箱 | 名称确认；生产现值未验证 | NOT TESTED | `/admin/*` 对所有人 403（fail-closed，不越权，只是不可用） |

## 2. 支付

| 变量 | 模块 | 代码引用 | 必需 | 配置环境 | 正确来源 | 当前确认 | 状态 | 缺失时用户可见表现 |
|---|---|---|---|---|---|---|---|---|
| `PAYMENTS_ENABLED` | 收费总闸 | `src/app/api/payment/creem/create/route.ts`（测试钉住 fail-closed） | 是（开收费时） | Vercel | 字面量 `true`（仅小写 true 放行） | 代码级确认：未设置时即使凭据齐全也拒绝建单——**不会错误授予权益** | NOT TESTED（生产值） | 未配置=付费下单被拒（安全方向） |
| `CREEM_API_KEY` | Creem 下单/API | `src/lib/creem` + create route | 是（同上） | Vercel 服务端 | Creem Dashboard（Live key） | 名称确认 | NOT TESTED | 下单失败提示，不授予权益 |
| `CREEM_WEBHOOK_SECRET` | Webhook HMAC 验签 | `src/app/api/payment/creem/webhook/route.ts`（未配置直接拒绝处理） | 是 | Vercel 服务端 | Creem Dashboard webhook 配置 | 代码级确认验签 + 幂等（duplicate 直接 received） | NOT TESTED | webhook 全拒 → 支付成功但权益不发放（订单停 pending） |
| `CREEM_API_MODE` | test/live 模式 | create/webhook | 是 | Vercel | 生产必须 `live` | 名称确认 | NOT TESTED | 模式错 → 打到 test API，下单失败 |
| Yaolipay | 无活跃集成 | 代码中仅剩历史订单语义（`orders.service.ts`：alipay/wxpay 历史渠道）与 `/api/payments/notify/retry` | 否 | — | — | R22 实测：Yaolipay 入站支付/回调路由已不存在于代码 | PASS（无集成=无配置缺口） | — |

**结论**：缺支付配置时不会错误授予权益——create 有 `PAYMENTS_ENABLED` fail-closed 总闸，webhook 无 secret 拒绝处理，权益发放只来自 webhook/订单核验路径。

## 3. 外部 SEO 数据源（可降级，非整站崩溃点）

| 变量 | 模块 | 代码引用 | 必需 | 缺失时用户可见表现 | 状态 |
|---|---|---|---|---|---|
| `SERPAPI_KEY` | SERP/排名查询 | `src/lib/seo/serpapi.ts`（请求前 `assertConfigured`） | 核心 SERP 功能需要 | 预检失败：不扣用户额度、明确报「服务端未配置」，其余功能不受影响（credential-guard 双防线：预检+回滚） | NOT TESTED（生产值）；降级行为有测试 |
| `DATAFORSEO_LOGIN` / `DATAFORSEO_PASSWORD` | 外链/关键词研究/AI 搜索 | `src/lib/seo/dataforseo.ts` 等 | 同类功能需要 | `DataForSeoNotConfiguredError` → 明确不可用提示 + 额度回滚；不崩溃、不伪造数据 | NOT TESTED（生产值）；降级行为有测试 |

## 4. 邮件与 Cron

| 变量 | 模块 | 缺失表现 | 状态 |
|---|---|---|---|
| `RESEND_API_KEY` | 事务/生命周期邮件 | 付款通知保持 pending、不烧重试次数（代码注释明确） | NOT TESTED（生产值） |
| `EMAIL_FROM` | 发件人 | 邮件发送路径异常/用默认值 | NOT TESTED |
| `OWNER_NOTIFY_EMAIL` | 付款成功通知接收人 | 缺省使用内置 fallback（.env.example 注明） | NOT TESTED |
| `CRON_SECRET` | 4 个 Vercel Cron 端点鉴权（`/api/automation/run`、`/api/cron/membership-expire`、`/api/email/sweep`、`/api/payments/notify/retry`，见 vercel.json） | 未配置时 cron 端点鉴权行为未验证 → NOT TESTED；自动化任务不可用 | NOT TESTED |

## 5. Owner Console 外部服务（可降级）

| 变量 | 模块 | 缺失表现 | 状态 |
|---|---|---|---|
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` | GSC OAuth + AdSense（可复用） | GSC 连接/AdSense 拉取不可用，admin 页显示未配置；不影响普通用户 | NOT TESTED（生产值） |
| `GSC_TOKEN_ENCRYPTION_KEY` | OAuth token 加密存储 | GSC 授权流程不可用 | NOT TESTED |
| `GSC_ADMIN_PROPERTY` / `GSC_OAUTH_REDIRECT_URI` / `GSC_ADMIN_OAUTH_REDIRECT_URI` | 属性指定/回调覆盖 | 多属性时取错；回调默认按 `NEXT_PUBLIC_APP_URL` 推导 | NOT TESTED |
| `ADSENSE_REFRESH_TOKEN` / `ADSENSE_CLIENT_ID` / `ADSENSE_CLIENT_SECRET` / `ADSENSE_ACCOUNT` | AdSense 收入拉取（`src/lib/admin/ads/adsense.ts` 动态读取，可与 GOOGLE_CLIENT_* 复用） | `AdProviderNotConfiguredError` → admin 收入页显示未配置；可 CSV 导入替代 | NOT TESTED |

## 6. 功能开关与公共工具限制

| 变量 | 模块 | 缺失表现 | 状态 |
|---|---|---|---|
| `BACKLINK_CHECKER_ENABLED` | `/tools/backlink-checker` feature flag（`src/lib/seo/public-tools.ts`，默认关闭） | 保持下线状态（符合「暂缓」决策） | PASS（默认关闭语义确认） |
| `PUBLIC_BACKLINK_IP_DAILY_LIMIT` / `PUBLIC_BACKLINK_GLOBAL_DAILY_LIMIT` | 公共外链查询限流 | 用代码内置默认值 | NOT TESTED |

## 7. 仅本地开发/CI/测试使用（**禁止配置进 Production**）

`SEO_SQLITE_DB_PATH`（本地隔离库路径）、`PLAYWRIGHT_CORE_PATH`、`CHROME_PATH`、`E2E_*`、`GATE_*`、`RUN_REAL_IMPORTS`/`RUN_INTEGRATION`/`REAL_GSC_ZIP`/`REAL_ADSENSE_CSV`、`INCOME_*`（income-sync 脚本）、`GITHUB_*`（CI 内置）、`HTTP_PROXY`/`HTTPS_PROXY`、`SEEO_PROJECT_ID`、`NEXT_PHASE`、`VITEST`、`NODE_ENV`、`PORT`/`HOSTNAME`（平台注入）。

## 8. 安全面结论（本轮核查项）

1. **Service Role Key 仅服务端使用：PASS**。全部读取点在服务端 .ts；两个 admin .tsx 的命中是 UI 提示文字（`reason="…需 SUPABASE_SERVICE_ROLE_KEY"`），非 env 读取。
2. **服务密钥进客户端 Bundle：未发现路径**（SUPABASE_SERVICE_ROLE_KEY / TURSO_AUTH_TOKEN / CREEM_* 均无 NEXT_PUBLIC_ 前缀、无客户端读取）。NOT TESTED：最终以生产构建产物 grep 为准（构建后抽查 `.next/static/chunks` 无该变量名）。
3. **Supabase URL/anon key 被误用于服务端管理：未发现**——管理路径一律走 service role client。
4. **Staging/Production 混用风险：存在且可控**——本地 `.env.local`/`.env.development.local` 含 Staging 值（未读取明文，按文件用途判断），`vercel.json` 无 env 注入；Vercel 环境变量按环境隔离需 Owner 在 Dashboard 核对（BLOCKED：本机 vercel CLI 未登录）。
5. **Turso 错连 Staging/其他库：未发现机制性风险**——单一 `TURSO_DATABASE_URL` 服务端变量；`.env.example` 有防混说明。生产值正确性属 Owner 核对项（NOT TESTED）。
6. **缺支付配置不授予权益：PASS**（PAYMENTS_ENABLED fail-closed 有测试钉住；webhook 无 secret 拒绝）。
7. **缺外部 SEO API 不崩站：PASS（代码级）**——预检+回滚双防线，明确不可用提示，不影响项目/账户/历史数据功能。

## 9. Production 配置准备清单（授权后直接可用）

1. 新 Supabase 创建后立即设：`NEXT_PUBLIC_SUPABASE_URL`、`NEXT_PUBLIC_SUPABASE_ANON_KEY`、`SUPABASE_SERVICE_ROLE_KEY`（服务端）、`ADMIN_EMAILS`。
2. 保留不动：`TURSO_DATABASE_URL`/`TURSO_AUTH_TOKEN`/`TURSO_READONLY_*`。
3. 核对现值：`NEXT_PUBLIC_ENABLE_AUTH=true`、`NEXT_PUBLIC_APP_URL=https://www.seeo.asia`、`PAYMENTS_ENABLED=true`、`CREEM_API_MODE=live`、`CRON_SECRET`、`RESEND_API_KEY`、`EMAIL_FROM`。
4. 按需：`SERPAPI_KEY`、`DATAFORSEO_LOGIN/PASSWORD`（核心 SERP/外链功能）、GSC/AdSense 组（Owner Console，可后补）。
5. 切换验证成功前不删除旧变量（改名保留），见 Runbook §10 回滚红线。

# 外部 SEO 服务与 Mock 边界清单（R22，2026-12-18）

从代码实测盘点。**原则：provider 不可用 → 明确不可用提示 + 额度回滚，不伪造数据、不让无关功能崩溃。** 不引入任何新的付费 API 作为上线前提；不接入 GSC API 的额外付费层（GSC OAuth 免费）。

## 1. 服务清单

| 服务 | 代码位置 | 认证 | 免费可用 | 核心功能？ | 当前配置验证状态 | 不可用时影响 |
|---|---|---|---|---|---|---|
| **DataForSEO** | `src/lib/seo/dataforseo.ts`（唯一出口）+ backlink/keyword-research/ai-search/competitor 等 service 层 | Basic（`DATAFORSEO_LOGIN/PASSWORD`） | 无免费层，按量付费 | 是（外链、关键词研究、AI 搜索、竞品） | NOT TESTED（生产值未验证；Staging 值未验真实连接） | 相关 API 返回 `DataForSeoNotConfiguredError` → 用户看到明确「未配置」提示 + 额度回滚（`credential-guard.ts` 双防线）；项目/账户/历史数据不受影响 |
| **SerpApi** | `src/lib/seo/serpapi.ts`（仅 API Route 引用，不进前端 bundle） | API Key（`SERPAPI_KEY`） | 有免费额度（约 250 次/月） | 是（SERP/排名） | NOT TESTED（同上） | 预检 `INVALID_KEY` 在扣额度前失败；明确报「服务端未配置」；不崩溃 |
| **Google Search Console（OAuth）** | `src/lib/seo/gsc-provider.ts` + `gsc-service.ts` + `/api/gsc/*`（用户级项目绑定）与 `/api/admin/gsc/*`（Owner） | OAuth（`GOOGLE_CLIENT_ID/SECRET`、`GSC_TOKEN_ENCRYPTION_KEY`） | 免费 | 增强（非上线前提） | NOT TESTED；本机无 GSC 凭据 | 连接页显示未连接/可重试；不依赖 GSC 的功能全部正常 |
| **Creem 支付** | `src/lib/creem` + `/api/payment/creem/*` | API Key + Webhook HMAC | — | 商业化（当前 `PAYMENTS_ENABLED` 收费总闸可关闭） | 代码级 PASS（fail-closed 有测试）；真实连接 NOT TESTED | 未配置 → 下单拒绝（安全方向），不授益 |
| **Resend 邮件** | `src/lib/email/*` | API Key（`RESEND_API_KEY`） | 免费层（100 封/天量级） | 增强（通知） | NOT TESTED | 付款通知保持 pending、不烧重试次数（代码注释明确）；无邮件功能不影响主流程 |
| **IndexNow** | `src/lib/seo/indexnow.ts` + `indexnow-github.ts` | 免费无鉴权（key 文件校验） | 完全免费 | 否（SEO 运营增强） | 公开 API；202 Accepted 语义已实现 | 提交失败不影响业务功能 |
| **AdSense** | `src/lib/admin/ads/adsense.ts`（Owner 收入拉取） | OAuth refresh token | 免费 | 否（Owner Console） | NOT TESTED | `AdProviderNotConfiguredError` → admin 页未配置提示；可 CSV 导入替代 |
| **Audit 爬虫** | `src/lib/crawl/`（cheerio，自托管） | 无 | 完全自托管免费 | 是（网站审计） | 核心路径无需外部凭据 | 目标站不可达时审计报明确失败 |
| **Agent Runtime** | `src/lib/agent/*` | 无（SeeO 无 LLM provider，结构化结果即交付物） | — | 否（MCP 工具层） | 不依赖外部 LLM | — |

## 2. Mock 边界核查结论

1. **全站唯一 Mock/演示数据**：`src/lib/demo/audit-demo-data.ts` —— 仅被公开营销页 `DashboardPreview.tsx` 使用，是 2026-10-15 对 seeo.asia 自身的真实审计快照（非编造客户数据），带时间与范围标注。**不进入登录后产品数据流。**
2. **生产数据源不含 Mock**：排名/关键词/外链/AI 搜索全部来自真实 provider 调用或 Turso 历史；provider 缺失时显示不可用，不切 Mock 兜底（诚实边界红线，代码与测试钉住）。
3. **降级语义统一**：`isPlatformCredentialError`（credential-guard.ts）——平台凭据错误回滚用户额度，QUOTA_EXCEEDED 等用户侧错误不回滚。
4. **付费路径 fail-closed**：`PAYMENTS_ENABLED` 未设置即拒绝收费；不会因配置缺失发放权益。

## 3. 上线前提判定

- **必须配置才能上线**（Auth 开启时）：Supabase 三件套、`NEXT_PUBLIC_ENABLE_AUTH=true`、Turso、`ADMIN_EMAILS`。
- **核心功能需要**（不配则对应功能显示不可用，站点仍可用）：`SERPAPI_KEY`、`DATAFORSEO_*`。
- **可后补**：GSC、AdSense、Resend、IndexNow、Creem（`PAYMENTS_ENABLED` 关闭时完全无支付功能，安全）。
- 用户点击未配置服务的实际表现：明确「服务未配置/不可用」提示 + 不扣额度；相关按钮不执行、不崩溃；与该服务无关的项目、账户、历史数据功能全部正常。

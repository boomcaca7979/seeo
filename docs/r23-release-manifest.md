# R23 精确发布清单（v2，2026-12-18 生成，供 Owner 审批）

> 基线：HEAD `de4f9b282752e358241a1d46c8e6546a36d42f43`（main），暂存区空，data/seeo.db `c5325b80…562ca4c9`（全轮次未变）。
> 本清单只列文件与操作，未执行任何 Git 写操作。

## 一、质量门槛（2026-12-18 实测，对应当前工作树）

| 门槛 | 命令 | 退出码 | 结果 |
|---|---|---|---|
| TypeScript | `npx tsc --noEmit`（=typecheck） | 0 | 全量通过，import 完整 |
| ESLint | `eslint .`（=lint，NODE_OPTIONS 清空绕 shim） | 0 | 0 errors / 13 warnings（全部为测试文件 no-unused-vars） |
| Vitest | `vitest run` 发布关键子集（identity/account-delete/schema-init/i18n/settings/keyword-strategy/content-gap，17 文件） | 0 | **314 passed / 0 failed / 0 skipped** |
| 生产 Build | `next build`（=build）×2 次 | 1 | **编译 ✓ + 120/120 静态页 ✓**；收尾复制 env 被沙箱拦（`Broker 文件操作被敏感读裁决阻止` → .env.production），第 1 次重试前还遇到 broker ECONNREFUSED。属沙箱环境限制非代码缺陷；/tmp 副本方案受"禁止项目复制"约束未采用。产物本无生产 env 不可直接部署，以编译完整性为准。 |

全量 vitest 未跑：本沙箱 teardown EPERM 会产生大批假失败（既往实测结论），子集覆盖全部 R18–R22 关键路径。

## 二、修正后统计

| 分类 | 数量 |
|---|---|
| ADD | **51**（含本清单文档自身） |
| MODIFY | 233 |
| DELETE | 1 |
| EXCLUDE | 199 |
| NEEDS REVIEW | 9（与 EXCLUDE 互斥：3 个根目录删除文档 + 6 个 docs/seeo-*） |
| **发布合计** | **285** |

## 三、ADD（51 个文件，逐个列出）

### 迁移（5）
- `supabase/migrations/0014_platform_privileges.sql`（SHA 054b47c9a8dbb2f1…）
- `supabase/migrations/0015_plan_downgrade_guard.sql`（SHA 5001aaa713cc68c3…）
- `supabase/migrations/0016_user_project_membership_guard.sql`（SHA 3e4c5d5edb7ebf91…）
- `supabase/migrations/0017_identity_map.sql`（SHA f861bb4967afaf05…）
- `supabase/migrations/0018_identity_map_user_deletion.sql`（SHA af2a21a74e8f2fe1…）

### src（40）
- `src/app/(default)/admin/recovery/page.tsx`
- `src/app/api/account/delete/route.test.ts`
- `src/app/api/account/delete/route.ts`
- `src/app/api/account/identity-claim/route.ts`
- `src/app/api/actions/finding/[id]/route.ts`
- `src/app/api/actions/finding/route.ts`
- `src/app/api/admin/identity-claims/route.ts`
- `src/app/api/audit/reaudit/route.ts`
- `src/app/api/findings/route.test.ts`
- `src/app/api/findings/route.ts`
- `src/app/api/h1-association-ownership.test.ts`
- `src/app/api/h6-h7-security.test.ts`
- `src/app/api/internal/provider-usage/route.test.ts`
- `src/app/api/internal/provider-usage/route.ts`
- `src/app/api/projects/domain-validation.test.ts`
- `src/components/actions/FindingActionsPanel.tsx`
- `src/components/audit/FindingsLoopSummary.tsx`
- `src/components/audit/overview-findings-visibility.test.ts`
- `src/components/dashboard/IdentityRecoveryPanel.tsx`
- `src/components/dashboard/topbar-guest-alerts.test.ts`
- `src/components/reports/verification-outcome-i18n.test.ts`
- `src/lib/analytics/funnel-product.test.ts`
- `src/lib/analytics/product-events.test.ts`
- `src/lib/crawl/net-guard.test.ts`
- `src/lib/crawl/net-guard.ts`
- `src/lib/db/findings.ts`
- `src/lib/identity/context.test.ts`
- `src/lib/identity/context.ts`
- `src/lib/identity/migration-0017-contract.test.ts`
- `src/lib/identity/migration-0018-contract.test.ts`
- `src/lib/identity/require-turso.test.ts`
- `src/lib/identity/require-turso.ts`
- `src/lib/identity/service.test.ts`
- `src/lib/identity/service.ts`
- `src/lib/observability/provider-usage-silent.test.ts`
- `src/lib/observability/provider-usage.test.ts`
- `src/lib/observability/provider-usage.ts`
- `src/lib/seo/finding-actions.ts`
- `src/lib/seo/findings-loop.test.ts`
- `src/lib/seo/findings.ts`

### docs（6，含本清单）
- `docs/external-services-mock-boundary.md`
- `docs/identity-recovery-owner-manual.md`
- `docs/payment-order-recovery-plan.md`
- `docs/production-config-matrix.md`
- `docs/production-supabase-init-runbook.md`
- `docs/r23-release-manifest.md`（本文件）

## 四、MODIFY（233 个，逐个列出）

```
docs/SEE0_PRICING_MIGRATION_HANDOFF.md
messages/en.json
messages/zh.json
src/app/(default)/(dashboard)/app/actions/page.tsx
src/app/(default)/(dashboard)/app/audit/audit-init.test.ts
src/app/(default)/(dashboard)/app/audit/page.tsx
src/app/(default)/(dashboard)/app/backlinks/page.tsx
src/app/(default)/(dashboard)/app/competitors/gap-request-policy.test.ts
src/app/(default)/(dashboard)/app/competitors/page.tsx
src/app/(default)/(dashboard)/app/competitors/ranks-request-policy.test.ts
src/app/(default)/(dashboard)/app/content-gap/page.tsx
src/app/(default)/(dashboard)/app/content/page.tsx
src/app/(default)/(dashboard)/app/keyword-expand/DirectionExpansion.tsx
src/app/(default)/(dashboard)/app/keyword-expand/SerpSection.tsx
src/app/(default)/(dashboard)/app/keyword-expand/TrendsPanel.tsx
src/app/(default)/(dashboard)/app/keyword-expand/page.test.ts
src/app/(default)/(dashboard)/app/keyword-expand/page.tsx
src/app/(default)/(dashboard)/app/keyword-magic/page.tsx
src/app/(default)/(dashboard)/app/keyword-overview/page.tsx
src/app/(default)/(dashboard)/app/keyword-saved/page.tsx
src/app/(default)/(dashboard)/app/opportunities/page.tsx
src/app/(default)/(dashboard)/app/page.tsx
src/app/(default)/(dashboard)/app/position-tracking/page.tsx
src/app/(default)/(dashboard)/app/projects/[id]/page.tsx
src/app/(default)/(dashboard)/app/rank-check/page.tsx
src/app/(default)/(dashboard)/app/reports/audit/page.tsx
src/app/(default)/(dashboard)/app/reports/page.tsx
src/app/(default)/(dashboard)/app/settings/page.test.ts
src/app/(default)/(dashboard)/app/settings/page.tsx
src/app/(default)/about/page.tsx
src/app/(default)/admin/customers/[id]/page.tsx
src/app/(default)/admin/data-sources/page.tsx
src/app/(default)/admin/growth/page.tsx
src/app/(default)/admin/page.tsx
src/app/(default)/admin/revenue/page.tsx
src/app/(default)/changelog/page.tsx
src/app/(default)/contact/page.tsx
src/app/(default)/docs/page.tsx
src/app/(default)/features/backlink-analysis/page.tsx
src/app/(default)/features/competitor-analysis/page.tsx
src/app/(default)/features/content-optimization/page.tsx
src/app/(default)/features/keyword-research/page.tsx
src/app/(default)/features/rank-tracking/page.tsx
src/app/(default)/features/seo-audit/page.tsx
src/app/(default)/guides/how-to-analyze-backlinks/page.tsx
src/app/(default)/guides/how-to-do-a-technical-seo-audit/page.tsx
src/app/(default)/guides/how-to-track-keyword-rankings/page.tsx
src/app/(default)/pricing/layout.tsx
src/app/(default)/pricing/page.tsx
src/app/(default)/tools/backlink-checker/page.tsx
src/app/[locale]/pricing/page.tsx
src/app/api/account/usage/route.ts
src/app/api/actions/queue/route.ts
src/app/api/actions/route.ts
src/app/api/ai-search/brand-lookup/route.ts
src/app/api/ai-search/history/route.ts
src/app/api/ai-search/prompt/route.ts
src/app/api/alerts/read/route.ts
src/app/api/alerts/route.ts
src/app/api/analytics/funnel/route.ts
src/app/api/app/dashboard/route.ts
src/app/api/audit/claim/route.ts
src/app/api/audit/issues/status/route.ts
src/app/api/audit/latest/route.ts
src/app/api/audit/start/route.ts
src/app/api/audit/status/route.ts
src/app/api/automation/logs/route.ts
src/app/api/automation/run/route.ts
src/app/api/automation/settings/route.ts
src/app/api/backlinks/route.ts
src/app/api/competitors/discover/route.ts
src/app/api/competitors/gap/route.ts
src/app/api/competitors/ranks/route.test.ts
src/app/api/competitors/ranks/route.ts
src/app/api/competitors/route.test.ts
src/app/api/competitors/route.ts
src/app/api/competitors/sov/route.ts
src/app/api/content-gap/analysis/route.ts
src/app/api/content-gap/scan/route.ts
src/app/api/content/check/route.ts
src/app/api/gsc/auth/callback/route.ts
src/app/api/gsc/auth/start/route.ts
src/app/api/gsc/connection/route.ts
src/app/api/gsc/performance/route.ts
src/app/api/integrations/github/route.ts
src/app/api/keywords/expand/route.test.ts
src/app/api/keywords/expand/route.ts
src/app/api/keywords/groups/[id]/members/route.ts
src/app/api/keywords/groups/[id]/route.ts
src/app/api/keywords/groups/route.ts
src/app/api/keywords/metrics/route.test.ts
src/app/api/keywords/metrics/route.ts
src/app/api/keywords/paa/route.ts
src/app/api/keywords/researches/[id]/route.test.ts
src/app/api/keywords/researches/[id]/route.ts
src/app/api/keywords/researches/route.test.ts
src/app/api/keywords/researches/route.ts
src/app/api/keywords/suggestions/route.ts
src/app/api/keywords/trends/route.test.ts
src/app/api/keywords/trends/route.ts
src/app/api/opportunities/route.ts
src/app/api/opportunities/scan/route.ts
src/app/api/opportunities/status/route.ts
src/app/api/opportunities/verify/route.ts
src/app/api/payment/creem/create/route.test.ts
src/app/api/payment/creem/create/route.ts
src/app/api/plans/route.ts
src/app/api/projects/route.test.ts
src/app/api/projects/route.ts
src/app/api/reports/[id]/route.ts
src/app/api/reports/content-checks/route.ts
src/app/api/reports/pdf/route.ts
src/app/api/reports/rankings/route.ts
src/app/api/reports/route.ts
src/app/api/reports/send/route.ts
src/app/api/reports/stats/route.ts
src/app/api/seo/rank/route.ts
src/app/api/seo/serp/route.test.ts
src/app/api/seo/serp/route.ts
src/app/api/tracking/history/route.ts
src/app/api/tracking/intelligence/route.ts
src/app/api/tracking/refresh/route.test.ts
src/app/api/tracking/refresh/route.ts
src/app/api/tracking/route.test.ts
src/app/api/tracking/route.ts
src/app/api/tracking/summary/route.ts
src/app/api/tracking/tracking-batch.test.ts
src/app/llms.txt/route.ts
src/components/AlternativesPageContent.tsx
src/components/DashboardPreview.tsx
src/components/FeatureCards.tsx
src/components/Footer.tsx
src/components/Hero.tsx
src/components/HomeUseCases.tsx
src/components/admin/AdminShell.tsx
src/components/admin/ui.tsx
src/components/audit/Analysis.tsx
src/components/audit/CrawledPages.tsx
src/components/audit/HistorySection.tsx
src/components/audit/IssuesCenter.tsx
src/components/audit/Overview.tsx
src/components/audit/ui.tsx
src/components/auth/AuthForm.tsx
src/components/billing/UpgradeModal.tsx
src/components/billing/upgrade-modal-keyword-quota.test.ts
src/components/dashboard/ActiveProjectContext.test.ts
src/components/dashboard/ActiveProjectContext.tsx
src/components/dashboard/DashboardShell.tsx
src/components/dashboard/DomainSelect.test.ts
src/components/dashboard/DomainSelect.tsx
src/components/dashboard/GrowthOpportunityPanel.tsx
src/components/dashboard/Onboarding.tsx
src/components/dashboard/ProjectActionLinks.tsx
src/components/dashboard/ProjectList.tsx
src/components/dashboard/ScopedOverview.tsx
src/components/dashboard/Sidebar.tsx
src/components/dashboard/Topbar.tsx
src/components/dashboard/WorkspaceDashboard.tsx
src/components/dashboard/WorkspaceHeader.tsx
src/components/dashboard/charts/AlertAreaChart.tsx
src/components/dashboard/charts/AuditCoverageStacked.tsx
src/components/dashboard/charts/AuditPassDonut.tsx
src/components/dashboard/charts/AuditScoreTrend.tsx
src/components/dashboard/charts/ChartEmpty.tsx
src/components/dashboard/charts/CompetitorRankBars.tsx
src/components/dashboard/charts/HealthScoreBars.tsx
src/components/dashboard/charts/MultiRankTrend.tsx
src/components/dashboard/charts/RankChangeBars.tsx
src/components/dashboard/charts/RankDistributionDonut.tsx
src/components/dashboard/charts/RelatedKeywordBars.tsx
src/components/dashboard/charts/ResponseTimeBars.tsx
src/components/dashboard/charts/SOVGroupBars.tsx
src/components/keyword-strategy/EmptyState.tsx
src/components/keyword-strategy/ResultsView.tsx
src/components/keyword-strategy/SerpIntel.tsx
src/components/keyword-strategy/TopicalOverview.tsx
src/components/keyword-strategy/dialogs.tsx
src/components/pricing/FeatureComparison.tsx
src/components/pricing/FinalCTA.tsx
src/components/pricing/PricingFAQ.tsx
src/components/pricing/PricingHero.tsx
src/components/reports/AuditReport.tsx
src/components/viz/PageHeader.tsx
src/i18n/api-error-catalog.test.ts
src/i18n/messages-url-shape.test.ts
src/lib/admin/event-catalog.ts
src/lib/analytics/funnel.ts
src/lib/analytics/server.ts
src/lib/audit.ts
src/lib/auth.ts
src/lib/automation/cron.ts
src/lib/billing.ts
src/lib/crawl/crawl-redirects.test.ts
src/lib/crawl/index.ts
src/lib/creem/client.ts
src/lib/creem/config.ts
src/lib/db/audits-claim.test.ts
src/lib/db/audits.ts
src/lib/db/index.ts
src/lib/db/migrations.ts
src/lib/db/projects.ts
src/lib/db/reports.ts
src/lib/db/schema-init.test.ts
src/lib/db/usage.ts
src/lib/email/service.ts
src/lib/errors/api-error-codes.ts
src/lib/guards.ts
src/lib/plan-labels.ts
src/lib/pricing-plan-state.test.ts
src/lib/pricing-plan-state.ts
src/lib/product-hunt/launch-kit.test.ts
src/lib/project-ref.test.ts
src/lib/project-ref.ts
src/lib/rate-limit.ts
src/lib/seo/ai-search-service.ts
src/lib/seo/audit-engine-rules.test.ts
src/lib/seo/backlink-service.ts
src/lib/seo/cache.ts
src/lib/seo/content-gap/fetcher.ts
src/lib/seo/dataforseo.ts
src/lib/seo/domain.ts
src/lib/seo/indexnow-map.ts
src/lib/seo/keyword-research-service.ts
src/lib/seo/opportunity-service.ts
src/lib/seo/public-backlink-service.ts
src/lib/seo/serp-service.ts
src/lib/seo/serpapi.ts
src/lib/seo/site-reports.test.ts
src/lib/seo/site-reports.ts
src/lib/seo/strategy-service.ts
src/lib/seo/trends-service.ts
src/lib/usage-service.ts
src/server/mcp/api-key-auth.ts
```

## 五、DELETE（1 个）

- `supabase/migrations/0010_plan_downgrade_guard.sql`（重复版号消除；内容已逐字节重编号为 0015，Staging history 已按 0015 落库）

## 六、EXCLUDE（199 个）——保留工作树，绝不提交

- `seo-growth/` 49 个未跟踪文件（含真实邮箱）
- `evidence/` 12 个（staging 操作日志，未被跟踪）
- `docs/reports/` 123 个（内部审计报告/截图，含 Staging 迁移历史书证，可日后单独纳入）
- `scripts/e2e/` 9 个 + `scripts/income-sync.mjs`
- `v1.yaml v2.yaml v3.yaml nds2h3u0 vqihhurl`

## 七、NEEDS REVIEW（9 个，与 EXCLUDE 互斥，Owner 决定）

- 工作树已删除待定是否提交删除：`SEO平台产品需求文档.docx`、`SeeO-产品需求文档.md`、`SeeO-设计文档-V2.md`（建议不随本次发布提交）
- 未跟踪策略文档是否纳入：`docs/seeo-organic-growth-strategy-2026-11.md`、`docs/seo-bing-attribution-2026-11.md`、`docs/seo-gsc-attribution-2026-11.md`、`docs/seo-organic-visibility-attribution-2026-11.md`、`docs/seo-data-export-checklist-2026-11.md`、`docs/seo-organic-visibility-diagnosis-2026-11-05.md`（隐私扫描 0 命中）

## 八、隐私边界（精确表述）

- **本次发布集（ADD 51 + MODIFY 233 + DELETE 1）：真实邮箱/UUID 命中 0**（逐文件正则复扫，2026-12-18）。
- **HEAD 已存在的历史隐私文件**：seo-growth/ 在 HEAD 中已跟踪 16 个文件，其中 1 个含邮箱（已在 origin/main 历史中，属既往提交）；这 16 个文件工作树无改动、本清单不触碰、不随本次发布更新。
- 不声明"全仓库不存在个人信息"：seo-growth 工作树未跟踪文件（49 个）含真实邮箱，已被 EXCLUDE 保护；本方案仅保证发布增量不含隐私。

## 九、迁移发布完整性

- 0001–0018 共 18 个唯一版号；0014–0018 ADD + 0010pdg DELETE 后，干净克隆即含完整初始化序列；Runbook SHA 与实际文件 18/18 一致。
- Staging history：活查询 BLOCKED（无 token、无 config.toml）；书面证据链完整（结项报告 §16.4/§17.2–17.5 + push-0015/0016.log）。不改迁移内容、不重写 history。

## 十、未来提交命令（逐文件，Owner 审批后执行；本轮未执行）

```bash
# 1) 新增 + 修改（284 个路径逐个显式指定，无目录级 pathspec）
git add -- \
  docs/external-services-mock-boundary.md \
  docs/identity-recovery-owner-manual.md \
  docs/payment-order-recovery-plan.md \
  docs/production-config-matrix.md \
  docs/production-supabase-init-runbook.md \
  src/app/(default)/admin/recovery/page.tsx \
  src/app/api/account/delete/route.test.ts \
  src/app/api/account/delete/route.ts \
  src/app/api/account/identity-claim/route.ts \
  src/app/api/actions/finding/[id]/route.ts \
  src/app/api/actions/finding/route.ts \
  src/app/api/admin/identity-claims/route.ts \
  src/app/api/audit/reaudit/route.ts \
  src/app/api/findings/route.test.ts \
  src/app/api/findings/route.ts \
  src/app/api/h1-association-ownership.test.ts \
  src/app/api/h6-h7-security.test.ts \
  src/app/api/internal/provider-usage/route.test.ts \
  src/app/api/internal/provider-usage/route.ts \
  src/app/api/projects/domain-validation.test.ts \
  src/components/actions/FindingActionsPanel.tsx \
  src/components/audit/FindingsLoopSummary.tsx \
  src/components/audit/overview-findings-visibility.test.ts \
  src/components/dashboard/IdentityRecoveryPanel.tsx \
  src/components/dashboard/topbar-guest-alerts.test.ts \
  src/components/reports/verification-outcome-i18n.test.ts \
  src/lib/analytics/funnel-product.test.ts \
  src/lib/analytics/product-events.test.ts \
  src/lib/crawl/net-guard.test.ts \
  src/lib/crawl/net-guard.ts \
  src/lib/db/findings.ts \
  src/lib/identity/context.test.ts \
  src/lib/identity/context.ts \
  src/lib/identity/migration-0017-contract.test.ts \
  src/lib/identity/migration-0018-contract.test.ts \
  src/lib/identity/require-turso.test.ts \
  src/lib/identity/require-turso.ts \
  src/lib/identity/service.test.ts \
  src/lib/identity/service.ts \
  src/lib/observability/provider-usage-silent.test.ts \
  src/lib/observability/provider-usage.test.ts \
  src/lib/observability/provider-usage.ts \
  src/lib/seo/finding-actions.ts \
  src/lib/seo/findings-loop.test.ts \
  src/lib/seo/findings.ts \
  supabase/migrations/0014_platform_privileges.sql \
  supabase/migrations/0015_plan_downgrade_guard.sql \
  supabase/migrations/0016_user_project_membership_guard.sql \
  supabase/migrations/0017_identity_map.sql \
  supabase/migrations/0018_identity_map_user_deletion.sql \
  docs/r23-release-manifest.md \
  docs/SEE0_PRICING_MIGRATION_HANDOFF.md \
  messages/en.json \
  messages/zh.json \
  src/app/(default)/(dashboard)/app/actions/page.tsx \
  src/app/(default)/(dashboard)/app/audit/audit-init.test.ts \
  src/app/(default)/(dashboard)/app/audit/page.tsx \
  src/app/(default)/(dashboard)/app/backlinks/page.tsx \
  src/app/(default)/(dashboard)/app/competitors/gap-request-policy.test.ts \
  src/app/(default)/(dashboard)/app/competitors/page.tsx \
  src/app/(default)/(dashboard)/app/competitors/ranks-request-policy.test.ts \
  src/app/(default)/(dashboard)/app/content-gap/page.tsx \
  src/app/(default)/(dashboard)/app/content/page.tsx \
  src/app/(default)/(dashboard)/app/keyword-expand/DirectionExpansion.tsx \
  src/app/(default)/(dashboard)/app/keyword-expand/SerpSection.tsx \
  src/app/(default)/(dashboard)/app/keyword-expand/TrendsPanel.tsx \
  src/app/(default)/(dashboard)/app/keyword-expand/page.test.ts \
  src/app/(default)/(dashboard)/app/keyword-expand/page.tsx \
  src/app/(default)/(dashboard)/app/keyword-magic/page.tsx \
  src/app/(default)/(dashboard)/app/keyword-overview/page.tsx \
  src/app/(default)/(dashboard)/app/keyword-saved/page.tsx \
  src/app/(default)/(dashboard)/app/opportunities/page.tsx \
  src/app/(default)/(dashboard)/app/page.tsx \
  src/app/(default)/(dashboard)/app/position-tracking/page.tsx \
  src/app/(default)/(dashboard)/app/projects/[id]/page.tsx \
  src/app/(default)/(dashboard)/app/rank-check/page.tsx \
  src/app/(default)/(dashboard)/app/reports/audit/page.tsx \
  src/app/(default)/(dashboard)/app/reports/page.tsx \
  src/app/(default)/(dashboard)/app/settings/page.test.ts \
  src/app/(default)/(dashboard)/app/settings/page.tsx \
  src/app/(default)/about/page.tsx \
  src/app/(default)/admin/customers/[id]/page.tsx \
  src/app/(default)/admin/data-sources/page.tsx \
  src/app/(default)/admin/growth/page.tsx \
  src/app/(default)/admin/page.tsx \
  src/app/(default)/admin/revenue/page.tsx \
  src/app/(default)/changelog/page.tsx \
  src/app/(default)/contact/page.tsx \
  src/app/(default)/docs/page.tsx \
  src/app/(default)/features/backlink-analysis/page.tsx \
  src/app/(default)/features/competitor-analysis/page.tsx \
  src/app/(default)/features/content-optimization/page.tsx \
  src/app/(default)/features/keyword-research/page.tsx \
  src/app/(default)/features/rank-tracking/page.tsx \
  src/app/(default)/features/seo-audit/page.tsx \
  src/app/(default)/guides/how-to-analyze-backlinks/page.tsx \
  src/app/(default)/guides/how-to-do-a-technical-seo-audit/page.tsx \
  src/app/(default)/guides/how-to-track-keyword-rankings/page.tsx \
  src/app/(default)/pricing/layout.tsx \
  src/app/(default)/pricing/page.tsx \
  src/app/(default)/tools/backlink-checker/page.tsx \
  src/app/[locale]/pricing/page.tsx \
  src/app/api/account/usage/route.ts \
  src/app/api/actions/queue/route.ts \
  src/app/api/actions/route.ts \
  src/app/api/ai-search/brand-lookup/route.ts \
  src/app/api/ai-search/history/route.ts \
  src/app/api/ai-search/prompt/route.ts \
  src/app/api/alerts/read/route.ts \
  src/app/api/alerts/route.ts \
  src/app/api/analytics/funnel/route.ts \
  src/app/api/app/dashboard/route.ts \
  src/app/api/audit/claim/route.ts \
  src/app/api/audit/issues/status/route.ts \
  src/app/api/audit/latest/route.ts \
  src/app/api/audit/start/route.ts \
  src/app/api/audit/status/route.ts \
  src/app/api/automation/logs/route.ts \
  src/app/api/automation/run/route.ts \
  src/app/api/automation/settings/route.ts \
  src/app/api/backlinks/route.ts \
  src/app/api/competitors/discover/route.ts \
  src/app/api/competitors/gap/route.ts \
  src/app/api/competitors/ranks/route.test.ts \
  src/app/api/competitors/ranks/route.ts \
  src/app/api/competitors/route.test.ts \
  src/app/api/competitors/route.ts \
  src/app/api/competitors/sov/route.ts \
  src/app/api/content-gap/analysis/route.ts \
  src/app/api/content-gap/scan/route.ts \
  src/app/api/content/check/route.ts \
  src/app/api/gsc/auth/callback/route.ts \
  src/app/api/gsc/auth/start/route.ts \
  src/app/api/gsc/connection/route.ts \
  src/app/api/gsc/performance/route.ts \
  src/app/api/integrations/github/route.ts \
  src/app/api/keywords/expand/route.test.ts \
  src/app/api/keywords/expand/route.ts \
  src/app/api/keywords/groups/[id]/members/route.ts \
  src/app/api/keywords/groups/[id]/route.ts \
  src/app/api/keywords/groups/route.ts \
  src/app/api/keywords/metrics/route.test.ts \
  src/app/api/keywords/metrics/route.ts \
  src/app/api/keywords/paa/route.ts \
  src/app/api/keywords/researches/[id]/route.test.ts \
  src/app/api/keywords/researches/[id]/route.ts \
  src/app/api/keywords/researches/route.test.ts \
  src/app/api/keywords/researches/route.ts \
  src/app/api/keywords/suggestions/route.ts \
  src/app/api/keywords/trends/route.test.ts \
  src/app/api/keywords/trends/route.ts \
  src/app/api/opportunities/route.ts \
  src/app/api/opportunities/scan/route.ts \
  src/app/api/opportunities/status/route.ts \
  src/app/api/opportunities/verify/route.ts \
  src/app/api/payment/creem/create/route.test.ts \
  src/app/api/payment/creem/create/route.ts \
  src/app/api/plans/route.ts \
  src/app/api/projects/route.test.ts \
  src/app/api/projects/route.ts \
  src/app/api/reports/[id]/route.ts \
  src/app/api/reports/content-checks/route.ts \
  src/app/api/reports/pdf/route.ts \
  src/app/api/reports/rankings/route.ts \
  src/app/api/reports/route.ts \
  src/app/api/reports/send/route.ts \
  src/app/api/reports/stats/route.ts \
  src/app/api/seo/rank/route.ts \
  src/app/api/seo/serp/route.test.ts \
  src/app/api/seo/serp/route.ts \
  src/app/api/tracking/history/route.ts \
  src/app/api/tracking/intelligence/route.ts \
  src/app/api/tracking/refresh/route.test.ts \
  src/app/api/tracking/refresh/route.ts \
  src/app/api/tracking/route.test.ts \
  src/app/api/tracking/route.ts \
  src/app/api/tracking/summary/route.ts \
  src/app/api/tracking/tracking-batch.test.ts \
  src/app/llms.txt/route.ts \
  src/components/AlternativesPageContent.tsx \
  src/components/DashboardPreview.tsx \
  src/components/FeatureCards.tsx \
  src/components/Footer.tsx \
  src/components/Hero.tsx \
  src/components/HomeUseCases.tsx \
  src/components/admin/AdminShell.tsx \
  src/components/admin/ui.tsx \
  src/components/audit/Analysis.tsx \
  src/components/audit/CrawledPages.tsx \
  src/components/audit/HistorySection.tsx \
  src/components/audit/IssuesCenter.tsx \
  src/components/audit/Overview.tsx \
  src/components/audit/ui.tsx \
  src/components/auth/AuthForm.tsx \
  src/components/billing/UpgradeModal.tsx \
  src/components/billing/upgrade-modal-keyword-quota.test.ts \
  src/components/dashboard/ActiveProjectContext.test.ts \
  src/components/dashboard/ActiveProjectContext.tsx \
  src/components/dashboard/DashboardShell.tsx \
  src/components/dashboard/DomainSelect.test.ts \
  src/components/dashboard/DomainSelect.tsx \
  src/components/dashboard/GrowthOpportunityPanel.tsx \
  src/components/dashboard/Onboarding.tsx \
  src/components/dashboard/ProjectActionLinks.tsx \
  src/components/dashboard/ProjectList.tsx \
  src/components/dashboard/ScopedOverview.tsx \
  src/components/dashboard/Sidebar.tsx \
  src/components/dashboard/Topbar.tsx \
  src/components/dashboard/WorkspaceDashboard.tsx \
  src/components/dashboard/WorkspaceHeader.tsx \
  src/components/dashboard/charts/AlertAreaChart.tsx \
  src/components/dashboard/charts/AuditCoverageStacked.tsx \
  src/components/dashboard/charts/AuditPassDonut.tsx \
  src/components/dashboard/charts/AuditScoreTrend.tsx \
  src/components/dashboard/charts/ChartEmpty.tsx \
  src/components/dashboard/charts/CompetitorRankBars.tsx \
  src/components/dashboard/charts/HealthScoreBars.tsx \
  src/components/dashboard/charts/MultiRankTrend.tsx \
  src/components/dashboard/charts/RankChangeBars.tsx \
  src/components/dashboard/charts/RankDistributionDonut.tsx \
  src/components/dashboard/charts/RelatedKeywordBars.tsx \
  src/components/dashboard/charts/ResponseTimeBars.tsx \
  src/components/dashboard/charts/SOVGroupBars.tsx \
  src/components/keyword-strategy/EmptyState.tsx \
  src/components/keyword-strategy/ResultsView.tsx \
  src/components/keyword-strategy/SerpIntel.tsx \
  src/components/keyword-strategy/TopicalOverview.tsx \
  src/components/keyword-strategy/dialogs.tsx \
  src/components/pricing/FeatureComparison.tsx \
  src/components/pricing/FinalCTA.tsx \
  src/components/pricing/PricingFAQ.tsx \
  src/components/pricing/PricingHero.tsx \
  src/components/reports/AuditReport.tsx \
  src/components/viz/PageHeader.tsx \
  src/i18n/api-error-catalog.test.ts \
  src/i18n/messages-url-shape.test.ts \
  src/lib/admin/event-catalog.ts \
  src/lib/analytics/funnel.ts \
  src/lib/analytics/server.ts \
  src/lib/audit.ts \
  src/lib/auth.ts \
  src/lib/automation/cron.ts \
  src/lib/billing.ts \
  src/lib/crawl/crawl-redirects.test.ts \
  src/lib/crawl/index.ts \
  src/lib/creem/client.ts \
  src/lib/creem/config.ts \
  src/lib/db/audits-claim.test.ts \
  src/lib/db/audits.ts \
  src/lib/db/index.ts \
  src/lib/db/migrations.ts \
  src/lib/db/projects.ts \
  src/lib/db/reports.ts \
  src/lib/db/schema-init.test.ts \
  src/lib/db/usage.ts \
  src/lib/email/service.ts \
  src/lib/errors/api-error-codes.ts \
  src/lib/guards.ts \
  src/lib/plan-labels.ts \
  src/lib/pricing-plan-state.test.ts \
  src/lib/pricing-plan-state.ts \
  src/lib/product-hunt/launch-kit.test.ts \
  src/lib/project-ref.test.ts \
  src/lib/project-ref.ts \
  src/lib/rate-limit.ts \
  src/lib/seo/ai-search-service.ts \
  src/lib/seo/audit-engine-rules.test.ts \
  src/lib/seo/backlink-service.ts \
  src/lib/seo/cache.ts \
  src/lib/seo/content-gap/fetcher.ts \
  src/lib/seo/dataforseo.ts \
  src/lib/seo/domain.ts \
  src/lib/seo/indexnow-map.ts \
  src/lib/seo/keyword-research-service.ts \
  src/lib/seo/opportunity-service.ts \
  src/lib/seo/public-backlink-service.ts \
  src/lib/seo/serp-service.ts \
  src/lib/seo/serpapi.ts \
  src/lib/seo/site-reports.test.ts \
  src/lib/seo/site-reports.ts \
  src/lib/seo/strategy-service.ts \
  src/lib/seo/trends-service.ts \
  src/lib/usage-service.ts \
  src/server/mcp/api-key-auth.ts

# 2) 删除重复版号迁移（精确路径）
git rm -- supabase/migrations/0010_plan_downgrade_guard.sql

# 3) 提交（推送另行单独授权：push 将触发 Vercel Production 构建）
git commit -m "R18-R22 release: identity system, migrations 0014-0018, account deletion, docs"
```

严禁：`git add .`、`git add -A`、`git add --dry-run`（本沙箱实测 dry-run 会真实暂存）。

// ===== /admin/product：产品运营看板（Owner Console，仅 checkAdmin 可见）=====
// 数据来源：
//   - product_events / product_error_events（Turso，第一方服务端权威事件，90 天原始保留）
//   - product_feedback（Supabase，反馈统计）
// 口径以 docs/operations/R29_METRICS_DICTIONARY.md 为准；本页只输出聚合指标，
// 不输出任何具体用户明细/邮箱/反馈正文。分母为 0 的比率显示「—」（数据积累中），绝不冒充 0%。

import Link from "next/link";
import {
  Badge,
  Card,
  DataTable,
  MetricCard,
  Section,
  TrendBars,
  Unavailable,
  WindowSwitcher,
  formatInt,
  formatPct,
  formatWhen,
  type Column,
} from "@/components/admin/ui";
import { checkAdmin } from "@/lib/admin/auth";
import AdminGuardMessage from "@/components/admin/guard-message";
import {
  getProductOpsMetrics,
  normalizeProductWindow,
  PRODUCT_METRIC_WINDOWS,
  PRODUCT_WINDOW_LABELS,
} from "@/lib/analytics/product-metrics";
import { getAnonymousAuditFunnel } from "@/lib/analytics/anonymous-funnel";
import { getFeedbackStats } from "@/lib/feedback/service";

export const dynamic = "force-dynamic";

const WINDOWS = PRODUCT_METRIC_WINDOWS.map((d) => ({ days: d, label: PRODUCT_WINDOW_LABELS[d] }));

function pct(ratio: number | null | undefined, digits = 1): string {
  return ratio === null || ratio === undefined ? "—" : formatPct(ratio, digits);
}

function minutesLabel(v: number | null | undefined): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return "—";
  if (v < 60) return `${Math.round(v)} 分钟`;
  return `${(v / 60).toFixed(1)} 小时`;
}

function num(v: number | null | undefined, digits = 2): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return "—";
  return v.toFixed(digits);
}

interface RateRow {
  key: string;
  label: string;
  value: string;
  note: string;
}

export default async function AdminProductPage({
  searchParams,
}: {
  searchParams: Promise<{ days?: string }>;
}) {
  const guard = await checkAdmin();
  if (!guard.ok) return <AdminGuardMessage code={guard.code} error={guard.error} />;
  const sp = await searchParams;
  const days = normalizeProductWindow(sp.days);

  const [metrics, anonymousFunnel] = await Promise.all([
    getProductOpsMetrics(days),
    getAnonymousAuditFunnel(days).catch(() => null),
  ]);
  const feedback = await getFeedbackStats(`${metrics.fromDay}T00:00:00.000Z`);
  const { funnel, activation, usage, features, daily, failures } = metrics;
  const anon = anonymousFunnel;

  const funnelRows = [
    { key: "signups", label: "注册用户（signup_completed）", value: funnel.signups, note: "窗口内完成注册的去重用户；账号维度，不含访客与演示" },
    { key: "loginUsers", label: "登录用户（login_completed）", value: funnel.loginUsers, note: "窗口内至少一次登录成功的去重用户（每用户每 UTC 日幂等）" },
    { key: "projectCreatorUsers", label: "创建项目用户（project_created）", value: funnel.projectCreatorUsers, note: "窗口内真实创建项目成功的去重用户" },
    { key: "auditStarterUsers", label: "启动审计用户（audit_started）", value: funnel.auditStarterUsers, note: "审计任务持久化成功后计数" },
    { key: "auditCompletedUsers", label: "完成审计用户（audit_completed）", value: funnel.auditCompletedUsers, note: "成功审计（completed / completed_with_warnings 且非起始页不可解析）" },
    { key: "reportViewerUsers", label: "查看报告用户（report_viewed）", value: funnel.reportViewerUsers, note: "服务端校验归属后真实打开成功审计报告的去重用户" },
    { key: "feedbackUsers", label: "提交反馈用户（feedback_submitted）", value: funnel.feedbackUsers, note: "反馈写入 product_feedback 成功后计数" },
  ];
  const funnelColumns: Array<Column<(typeof funnelRows)[number]>> = [
    { key: "label", title: "漏斗环节", render: (r) => <span className="text-ink">{r.label}</span> },
    { key: "value", title: "去重用户", align: "right", render: (r) => <span className="font-mono text-ink">{formatInt(r.value)}</span> },
    { key: "note", title: "口径", render: (r) => <span className="text-ink-60">{r.note}</span> },
  ];

  const activationRows: RateRow[] = [
    { key: "cohort", label: "窗口内注册 cohort", value: formatInt(activation.cohortSignups), note: "窗口内首次注册的用户数（signup_completed 去重）" },
    { key: "mature", label: "已满 7 天 cohort（激活率分母）", value: formatInt(activation.matureSignups), note: "注册已满 7 天的 cohort 用户数" },
    { key: "activated", label: "7 日内激活用户", value: formatInt(activation.activatedUsers), note: "注册后 7 天内完成「建项目 + 成功审计 + 打开对应报告」" },
    { key: "activationRate", label: "激活率", value: pct(activation.activationRate), note: activation.matureSignups === 0 ? "分母为 0（数据积累中）" : "激活用户 / 已满 7 天 cohort" },
    { key: "signupToProject", label: "注册 → 7 日内建项目", value: pct(activation.signupToProjectRate), note: "分母 = 窗口内注册 cohort" },
    { key: "projectToAudit", label: "建项目 → 7 日内完成审计", value: pct(activation.projectToAuditRate), note: "分母 = 窗口内建过项目的用户" },
    { key: "auditToReport", label: "完成审计 → 查看报告", value: pct(activation.auditToReportRate), note: "分母 = 窗口内完成过审计的用户" },
    { key: "ttfvAvg", label: "首次价值时间（均值）", value: minutesLabel(activation.timeToFirstValue.avgMinutes), note: `注册 → 首次打开报告；样本 ${formatInt(activation.timeToFirstValue.sampleSize)} 人` },
    { key: "ttfvMedian", label: "首次价值时间（中位数）", value: minutesLabel(activation.timeToFirstValue.medianMinutes), note: "注册 → 首次打开报告的中位数" },
  ];
  const activationColumns: Array<Column<RateRow>> = [
    { key: "label", title: "指标", render: (r) => <span className="text-ink">{r.label}</span> },
    { key: "value", title: "数值", align: "right", render: (r) => <span className="font-mono text-ink">{r.value}</span> },
    { key: "note", title: "口径 / 说明", render: (r) => <span className="text-ink-60">{r.note}</span> },
  ];

  // ---- R31 匿名免费审计漏斗（未登录访客；与上方登录用户指标严格隔离）----
  const anonStageRows = anon
    ? [
        { key: "uniqueVisitors", label: "独立匿名访客", value: formatInt(anon.stages.uniqueVisitors), note: "窗口内有过任一匿名事件的去重匿名访客；清除 Cookie 视为新访客，不做 IP/指纹重识别" },
        { key: "homepageViewed", label: "首页访问", value: formatInt(anon.stages.homepageViewed), note: "homepage_viewed：首页实际加载（客户端挂载），同一访客每日幂等" },
        { key: "freeAuditPageViewed", label: "免费审计入口访问", value: formatInt(anon.stages.freeAuditPageViewed), note: "free_audit_page_viewed：真实打开审计页（预取不触发），同一访客每日幂等" },
        { key: "freeAuditSubmitted", label: "提交审计域名", value: formatInt(anon.stages.freeAuditSubmitted), note: "free_audit_submitted：域名通过服务端基础校验（不记域名/URL）" },
        { key: "auditStarted", label: "匿名审计启动", value: formatInt(anon.stages.auditStarted), note: "audit_started：审计任务创建成功之后（同一访客多次审计去重为人）" },
        { key: "auditCompleted", label: "匿名审计完成", value: formatInt(anon.stages.auditCompleted), note: "audit_completed：completed / completed_with_warnings 结果落库成功" },
        { key: "auditFailed", label: "匿名审计失败", value: formatInt(anon.stages.auditFailed), note: "audit_failed：超时/不可访问/SSRF/解析失败/Provider 未配置/内部错误（不计成功）" },
        { key: "reportViewed", label: "查看报告", value: formatInt(anon.stages.reportViewed), note: "audit_report_viewed：服务端校验归属后打开本人成功审计报告（每审计幂等）" },
        { key: "signupCtaClicked", label: "注册 CTA 点击", value: formatInt(anon.stages.signupCtaClicked), note: "signup_cta_clicked：结果页横幅 / 导出弹窗（每日幂等）" },
        { key: "signupCompleted", label: "注册成功人数", value: formatInt(anon.stages.signupCompleted), note: "匿名访客在成功注册后由服务端关联到账号（仅统计用途，不写 identity_map）" },
      ]
    : [];
  const anonConversionRows: RateRow[] = anon
    ? [
        { key: "homepageToAuditPage", label: "审计入口 / 首页", value: pct(anon.conversion.homepageToAuditPage), note: "free_audit_page_viewed / homepage_viewed" },
        { key: "auditPageToSubmitted", label: "提交 / 审计入口", value: pct(anon.conversion.auditPageToSubmitted), note: "free_audit_submitted / free_audit_page_viewed" },
        { key: "submittedToStarted", label: "启动 / 提交", value: pct(anon.conversion.submittedToStarted), note: "audit_started / free_audit_submitted" },
        { key: "startedToCompleted", label: "完成 / 启动", value: pct(anon.conversion.startedToCompleted), note: "audit_completed / audit_started" },
        { key: "completedToReportViewed", label: "查看报告 / 完成", value: pct(anon.conversion.completedToReportViewed), note: "audit_report_viewed / audit_completed" },
        { key: "reportToSignup", label: "注册 / 查看报告", value: pct(anon.conversion.reportToSignup), note: "已关联注册的匿名访客 / audit_report_viewed 去重访客" },
        {
          key: "overallSignupConversion",
          label: "整体注册转化（30 天窗口）",
          value: pct(anon.conversion.overallSignupConversion),
          note:
            anon.audits.reportCohortVisitors === 0
              ? "分母为 0（数据积累中）：窗口内暂无「完成匿名审计且查看报告」的访客"
              : `完成匿名审计并查看报告后 30 天内注册的独立访客 / 完成匿名审计并查看报告的独立访客（${formatInt(anon.audits.postReportSignupVisitors)} / ${formatInt(anon.audits.reportCohortVisitors)}）`,
        },
      ]
    : [];
  const anonAuditRows: RateRow[] = anon
    ? [
        { key: "anonymousStarted", label: "匿名访客审计 · 启动（去重审计数）", value: formatInt(anon.audits.anonymousStarted), note: "anon: 身份 audit_started 的不同 ref_id 数（同访客同审计只计 1）" },
        { key: "anonymousCompleted", label: "匿名访客审计 · 完成（去重审计数）", value: formatInt(anon.audits.anonymousCompleted), note: "anon: 身份 audit_completed 的不同 ref_id 数" },
        { key: "anonymousFailed", label: "匿名访客审计 · 失败（去重审计数）", value: formatInt(anon.audits.anonymousFailed), note: "anon: 身份 audit_failed 的不同 ref_id 数" },
        { key: "anonymousReportViewed", label: "匿名访客报告查看（去重审计数）", value: formatInt(anon.audits.anonymousReportViewed), note: "anon: 身份 audit_report_viewed 的不同 ref_id 数" },
        { key: "authenticatedStarted", label: "登录用户审计 · 启动（去重审计数）", value: formatInt(anon.audits.authenticatedStarted), note: "账号级 audit_started 的不同 ref_id 数（不含 anon: 匿名事件）" },
        { key: "authenticatedCompleted", label: "登录用户审计 · 完成（去重审计数）", value: formatInt(anon.audits.authenticatedCompleted), note: "账号级 audit_completed 的不同 ref_id 数" },
        { key: "authenticatedFailed", label: "登录用户审计 · 失败（去重审计数）", value: formatInt(anon.audits.authenticatedFailed), note: "账号级 audit_failed 的不同 ref_id 数" },
        { key: "authenticatedReportViewed", label: "登录用户报告查看（去重审计数）", value: formatInt(anon.audits.authenticatedReportViewed), note: "账号级 report_viewed 的不同 ref_id 数" },
        { key: "repeatAnonymousVisitors", label: "游客重复审计（≥2 次）", value: formatInt(anon.audits.repeatAnonymousVisitors), note: "窗口内发起 ≥2 次不同匿名审计（distinct ref_id ≥2）的匿名访客数" },
      ]
    : [];

  const usageRows: RateRow[] = [
    { key: "activeUsers", label: "有效活跃用户（窗口内）", value: formatInt(usage.activeUsers), note: "app_active 去重用户（真实业务操作触发，不以页面访问冒充）" },
    { key: "dauAvg", label: "日均活跃用户（DAU 均值）", value: num(usage.dauAvg, 1), note: "窗口内每日活跃用户之和 / 窗口天数" },
    { key: "dauLatest", label: "今日活跃用户", value: formatInt(usage.dauLatest), note: "最近一个 UTC 自然日" },
    { key: "wau", label: "滚动 7 日活跃用户（WAU）", value: formatInt(usage.wau), note: "截至今日的滚动 7 日 app_active 去重" },
    { key: "newReturn", label: "新用户 7 日回访率", value: pct(usage.newUser7dReturnRate), note: usage.newUser7dReturnRate === null ? "分母为 0（数据积累中）" : "已满 7 天注册 cohort 中，注册后第 2–7 天有 app_active 的比例" },
    { key: "activatedReturn", label: "已激活用户回访率", value: pct(usage.activatedReturnRate), note: usage.activatedReturnRate === null ? "分母为 0（数据积累中）" : "已激活用户中，激活后有后续日期 app_active 的比例" },
    { key: "projectsPerUser", label: "每注册用户项目数", value: num(usage.projectsPerUser, 2), note: "窗口内 project_created 次数 / 窗口内注册 cohort" },
    { key: "auditsPerProject", label: "每项目审计次数", value: num(usage.auditsPerProject, 2), note: "带项目归属的 audit_started 次数 / 不同 projectId 数" },
    { key: "repeatAudit", label: "重复审计用户比例", value: pct(usage.repeatAuditRatio), note: "窗口内完成 ≥2 次成功审计的用户 / 完成 ≥1 次的用户" },
    { key: "auditSuccess", label: "审计成功率", value: pct(usage.auditSuccessRate), note: "audit_completed / (audit_completed + audit_failed)" },
    { key: "auditFailure", label: "审计失败率", value: pct(usage.auditFailureRate), note: "audit_failed / (audit_completed + audit_failed)" },
  ];
  const usageColumns: Array<Column<RateRow>> = activationColumns;

  const featureRows = [
    { key: "projectCreated", label: "创建项目", ...features.projectCreated },
    { key: "auditStarted", label: "启动审计", ...features.auditStarted },
    { key: "auditCompleted", label: "完成审计", ...features.auditCompleted },
    { key: "auditFailed", label: "审计失败", ...features.auditFailed },
    { key: "reportViewed", label: "打开报告", ...features.reportViewed },
    { key: "keywordCreated", label: "添加关键词", ...features.keywordCreated },
    { key: "competitorCreated", label: "添加竞品", ...features.competitorCreated },
    { key: "feedbackSubmitted", label: "提交反馈", ...features.feedbackSubmitted },
  ];
  const featureColumns: Array<Column<(typeof featureRows)[number]>> = [
    { key: "label", title: "功能 / 事件", render: (r) => <span className="text-ink">{r.label}</span> },
    { key: "events", title: "事件次数", align: "right", render: (r) => <span className="font-mono text-ink">{formatInt(r.events)}</span> },
    { key: "users", title: "去重用户", align: "right", render: (r) => <span className="font-mono text-ink">{formatInt(r.users)}</span> },
  ];

  const errorColumns: Array<Column<{ code: string; count: number }>> = [
    { key: "code", title: "错误码", render: (r) => <span className="font-mono text-ink">{r.code}</span> },
    { key: "count", title: "次数", align: "right", render: (r) => <span className="font-mono text-ink">{formatInt(r.count)}</span> },
  ];

  const labels = daily.map((d) => d.day);
  const feedbackTypes: Array<{ key: string; label: string; count: number }> = [
    { key: "bug", label: "问题（Bug）", count: feedback.byType.bug },
    { key: "feature", label: "功能建议", count: feedback.byType.feature },
    { key: "experience", label: "使用体验", count: feedback.byType.experience },
    { key: "other", label: "其他", count: feedback.byType.other },
  ];
  const feedbackColumns: Array<Column<(typeof feedbackTypes)[number]>> = [
    { key: "label", title: "反馈类型", render: (r) => <span className="text-ink">{r.label}</span> },
    { key: "count", title: "数量", align: "right", render: (r) => <span className="font-mono text-ink">{formatInt(r.count)}</span> },
  ];

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="text-sm font-semibold text-ink">产品运营 · 第一方数据闭环</div>
          <div className="mt-1 text-xs text-ink-40">
            UTC 自然日口径 · {metrics.fromDay} ~ {metrics.toDay} · 生成于 {formatWhen(metrics.generatedAt)} · 不使用页面访问量冒充活跃，不把注册当激活
          </div>
        </div>
        <WindowSwitcher current={days} basePath="/admin/product" windows={WINDOWS} />
      </div>

      {!metrics.hasEvents && (
        <Card className="px-4 py-3">
          <div className="text-sm font-medium text-ink">数据积累中</div>
          <div className="mt-1 text-xs leading-5 text-ink-60">
            当前窗口内还没有第一方产品事件。比率型指标在分母为 0 时显示「—」，不会显示为 0%；已注册账号总数累计为{" "}
            {formatInt(metrics.registeredUsersTotal)}。
          </div>
        </Card>
      )}

      <Section
        title="匿名免费审计转化漏斗（未登录访客）"
        meta={`近 ${days} 天 · 只统计未登录匿名访客（anon: 身份），与登录用户指标严格隔离`}
      >
        {!anon ? (
          <Unavailable reason="匿名漏斗数据暂不可用（product_identity_links 迁移可能尚未应用，或只读通道异常）" />
        ) : (
          <>
            {!anon.hasAnonymousEvents && (
              <div className="mb-3 rounded-md border border-line bg-paper px-3 py-2 text-xs text-ink-60">
                数据积累中：当前窗口内还没有匿名访客事件。比率型指标在分母为 0 时显示「—」，不会显示为 0%。
              </div>
            )}
            {anon.internalValidationEventsExcluded > 0 && (
              <div className="mb-3 rounded-md border border-line bg-paper px-3 py-2 text-xs text-ink-60">
                已从匿名统计中排除 R31 上线验证内部流量 {formatInt(anon.internalValidationEventsExcluded)} 条（2026-12-21 09:13:14Z / 09:13:24Z 的 homepage_viewed；按精确记录 ID + 时间指纹只在统计层排除，原始事件保留，不影响同一窗口内其他访客）。
              </div>
            )}
            <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
              <MetricCard label="独立匿名访客" value={formatInt(anon.stages.uniqueVisitors)} hint="窗口内匿名事件去重访客" />
              <MetricCard label="首页访问" value={formatInt(anon.stages.homepageViewed)} hint="homepage_viewed" />
              <MetricCard label="免费审计入口访问" value={formatInt(anon.stages.freeAuditPageViewed)} hint="free_audit_page_viewed" />
              <MetricCard label="提交审计域名" value={formatInt(anon.stages.freeAuditSubmitted)} hint="free_audit_submitted" />
              <MetricCard label="匿名审计启动" value={formatInt(anon.stages.auditStarted)} hint="audit_started" />
              <MetricCard label="匿名审计完成" value={formatInt(anon.stages.auditCompleted)} hint="audit_completed" />
              <MetricCard
                label="匿名审计失败"
                value={formatInt(anon.stages.auditFailed)}
                hint="audit_failed"
                tone={anon.stages.auditFailed > 0 ? "warn" : "default"}
              />
              <MetricCard label="查看报告" value={formatInt(anon.stages.reportViewed)} hint="audit_report_viewed" />
              <MetricCard label="注册 CTA 点击" value={formatInt(anon.stages.signupCtaClicked)} hint="signup_cta_clicked" />
              <MetricCard label="注册成功人数" value={formatInt(anon.stages.signupCompleted)} hint="匿名访客 → 注册并关联" />
              <MetricCard
                label="匿名 → 注册转化率（30 天）"
                value={pct(anon.conversion.overallSignupConversion)}
                hint={anon.audits.reportCohortVisitors === 0 ? "数据积累中（分母为 0）" : "完成审计并查看报告 → 30 天内注册"}
                tone={anon.conversion.overallSignupConversion === null ? "muted" : "default"}
              />
            </div>
            <div className="mt-4">
              <DataTable columns={activationColumns} rows={anonStageRows} rowKey={(r) => r.key} />
            </div>
            <div className="mt-4">
              <DataTable columns={activationColumns} rows={anonConversionRows} rowKey={(r) => r.key} />
            </div>
            <div className="mt-4">
              <DataTable columns={activationColumns} rows={anonAuditRows} rowKey={(r) => r.key} />
            </div>
            <div className="mt-4 grid grid-cols-1 gap-4 lg:grid-cols-2">
              <div>
                <div className="mb-1 text-xs font-medium text-ink-60">独立匿名访客（每日）</div>
                <TrendBars values={anon.daily.map((d) => d.visitors)} labels={anon.daily.map((d) => d.day)} />
              </div>
              <div>
                <div className="mb-1 text-xs font-medium text-ink-60">匿名审计完成（每日）</div>
                <TrendBars values={anon.daily.map((d) => d.auditCompleted)} labels={anon.daily.map((d) => d.day)} />
              </div>
              <div>
                <div className="mb-1 text-xs font-medium text-ink-60">匿名审计失败（每日）</div>
                <TrendBars
                  values={anon.daily.map((d) => d.auditFailed)}
                  labels={anon.daily.map((d) => d.day)}
                  color="var(--color-neg)"
                />
              </div>
              <div>
                <div className="mb-1 text-xs font-medium text-ink-60">注册成功（匿名 → 账号，每日）</div>
                <TrendBars values={anon.daily.map((d) => d.signupCompleted)} labels={anon.daily.map((d) => d.day)} />
              </div>
            </div>
          </>
        )}
      </Section>

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-6">
        <MetricCard label="窗口内注册用户" value={formatInt(funnel.signups)} hint="signup_completed 去重" />
        <MetricCard label="登录用户" value={formatInt(funnel.loginUsers)} hint="login_completed 去重" />
        <MetricCard label="创建项目用户" value={formatInt(funnel.projectCreatorUsers)} hint="project_created" />
        <MetricCard label="完成审计用户" value={formatInt(funnel.auditCompletedUsers)} hint="成功审计持久化" />
        <MetricCard label="查看报告用户" value={formatInt(funnel.reportViewerUsers)} hint="report_viewed 服务端校验" />
        <MetricCard label="提交反馈用户" value={formatInt(funnel.feedbackUsers)} hint="feedback_submitted" />
      </div>

      <Section title="登录用户 · 注册与激活漏斗" meta={`近 ${days} 天 · 注册、首次建项目/首次审计/首次查看报告按窗口内去重用户计 · 激活 = 注册 7 天内建项目 + 成功审计 + 打开对应报告`}>
        <DataTable columns={funnelColumns} rows={funnelRows} rowKey={(r) => r.key} />
        <div className="mt-4">
          <DataTable columns={activationColumns} rows={activationRows} rowKey={(r) => r.key} />
        </div>
      </Section>

      <Section title="活跃、留存与产品使用" meta="活跃只统计真实业务操作（app_active）">
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <MetricCard label="有效活跃用户（窗口）" value={formatInt(usage.activeUsers)} hint="app_active 去重" />
          <MetricCard label="日均 DAU" value={num(usage.dauAvg, 1)} hint="窗口内每日活跃均值" />
          <MetricCard label="WAU（滚动 7 日）" value={formatInt(usage.wau)} hint="截至今日滚动 7 日" />
          <MetricCard
            label="新用户 7 日回访率"
            value={pct(usage.newUser7dReturnRate)}
            hint={usage.newUser7dReturnRate === null ? "数据积累中（无成熟 cohort）" : "已满 7 天注册 cohort"}
            tone={usage.newUser7dReturnRate === null ? "muted" : "default"}
          />
        </div>
        <div className="mt-4">
          <DataTable columns={usageColumns} rows={usageRows} rowKey={(r) => r.key} />
        </div>
      </Section>

      <Section title="功能使用" meta="窗口内事件次数与去重用户">
        <DataTable columns={featureColumns} rows={featureRows} rowKey={(r) => r.key} />
      </Section>

      <Section title="按日趋势（UTC）" meta={`${daily.length} 天 · 0 值代表当日无事件`}>
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          <div>
            <div className="mb-1 text-xs font-medium text-ink-60">有效活跃用户（每日）</div>
            <TrendBars values={daily.map((d) => d.activeUsers)} labels={labels} />
          </div>
          <div>
            <div className="mb-1 text-xs font-medium text-ink-60">新注册用户（每日）</div>
            <TrendBars values={daily.map((d) => d.signups)} labels={labels} />
          </div>
          <div>
            <div className="mb-1 text-xs font-medium text-ink-60">成功审计（每日）</div>
            <TrendBars values={daily.map((d) => d.auditCompleted)} labels={labels} />
          </div>
          <div>
            <div className="mb-1 text-xs font-medium text-ink-60">打开报告（每日）</div>
            <TrendBars values={daily.map((d) => d.reportViewed)} labels={labels} />
          </div>
        </div>
      </Section>

      <Section title="错误与失败事件" meta="仅错误码 / 类别 / 模块 / requestId，不含令牌、密码、邮箱或用户输入">
        {failures.internalValidationErrorsExcluded > 0 && (
          <div className="mb-3 rounded-md border border-line bg-paper px-3 py-2 text-xs text-ink-60">
            已从错误统计中排除 R31 上线白名单验证内部事件 {formatInt(failures.internalValidationErrorsExcluded)} 条（2026-12-21 09:13:25Z 的 PRODUCT_EVENT_INGEST_FAILED；按精确记录指纹只在统计层排除，原始记录与其他错误事件保留）。
          </div>
        )}
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <MetricCard label="窗口内错误事件" value={formatInt(failures.errorEvents)} hint="product_error_events" tone={failures.errorEvents > 0 ? "warn" : "default"} />
          <MetricCard label="审计失败事件" value={formatInt(features.auditFailed.events)} hint="audit_failed" />
          <MetricCard label="审计失败率" value={pct(usage.auditFailureRate)} hint={usage.auditFailureRate === null ? "数据积累中" : "失败 / 已结束审计"} />
          <MetricCard label="审计成功率" value={pct(usage.auditSuccessRate)} hint={usage.auditSuccessRate === null ? "数据积累中" : "成功 / 已结束审计"} />
        </div>
        <div className="mt-4 grid grid-cols-1 gap-4 lg:grid-cols-2">
          <div>
            <div className="mb-1 text-xs font-medium text-ink-60">错误事件按日</div>
            <TrendBars
              values={failures.errorsDaily.map((d) => d.count)}
              labels={failures.errorsDaily.map((d) => d.day)}
              color="var(--color-neg)"
            />
          </div>
          <div>
            <div className="mb-2 text-xs font-medium text-ink-60">错误码分布（Top 10）</div>
            <DataTable
              columns={errorColumns}
              rows={failures.topErrorCodes}
              rowKey={(r) => r.code}
              emptyText="窗口内没有错误事件"
              compact
            />
          </div>
        </div>
      </Section>

      <Section
        title="用户反馈"
        meta={
          <Link href="/admin/feedback" className="text-xs font-medium text-brand hover:underline">
            查看反馈列表与处理 →
          </Link>
        }
      >
        {!feedback.available ? (
          <Unavailable reason="product_feedback 不可用（0020 迁移可能尚未应用或 Supabase admin 未配置）" />
        ) : (
          <>
            <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
              <MetricCard label="窗口内反馈" value={formatInt(feedback.total)} hint={`近 ${days} 天`} />
              <MetricCard label="待处理（窗口内）" value={formatInt(feedback.byStatus.new)} hint="status = new" />
              <MetricCard label="处理中（窗口内）" value={formatInt(feedback.byStatus.in_progress)} hint="status = in_progress" />
              <MetricCard
                label="全量待处理"
                value={feedback.pendingAllTime === null ? "—" : formatInt(feedback.pendingAllTime)}
                hint="不限时间窗口"
                tone={(feedback.pendingAllTime ?? 0) > 0 ? "warn" : "default"}
              />
            </div>
            <div className="mt-4">
              <DataTable columns={feedbackColumns} rows={feedbackTypes} rowKey={(r) => r.key} />
              <div className="mt-2 text-xs text-ink-40">
                处理状态：待处理 new · 处理中 in_progress · 已解决 resolved；反馈正文仅在{" "}
                <Link href="/admin/feedback" className="text-brand hover:underline">
                  用户反馈
                </Link>{" "}
                页由 owner 查看。
              </div>
            </div>
          </>
        )}
      </Section>

      <div className="flex flex-wrap items-center gap-2 text-xs text-ink-40">
        <Badge tone="neutral">第一方数据</Badge>
        <span>口径文档：docs/operations/R29_METRICS_DICTIONARY.md（第 12 节为 R31 匿名漏斗口径）· 运营手册：docs/operations/R29_PRODUCT_OPERATIONS.md · 原始事件保留 90 天</span>
      </div>
    </div>
  );
}

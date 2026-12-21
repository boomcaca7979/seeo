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

  const metrics = await getProductOpsMetrics(days);
  const feedback = await getFeedbackStats(`${metrics.fromDay}T00:00:00.000Z`);
  const { funnel, activation, usage, features, daily, failures } = metrics;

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

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-6">
        <MetricCard label="窗口内注册用户" value={formatInt(funnel.signups)} hint="signup_completed 去重" />
        <MetricCard label="登录用户" value={formatInt(funnel.loginUsers)} hint="login_completed 去重" />
        <MetricCard label="创建项目用户" value={formatInt(funnel.projectCreatorUsers)} hint="project_created" />
        <MetricCard label="完成审计用户" value={formatInt(funnel.auditCompletedUsers)} hint="成功审计持久化" />
        <MetricCard label="查看报告用户" value={formatInt(funnel.reportViewerUsers)} hint="report_viewed 服务端校验" />
        <MetricCard label="提交反馈用户" value={formatInt(funnel.feedbackUsers)} hint="feedback_submitted" />
      </div>

      <Section title="注册与激活漏斗" meta={`近 ${days} 天 · 激活 = 注册 7 天内建项目 + 成功审计 + 打开对应报告`}>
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
        <span>口径文档：docs/operations/R29_METRICS_DICTIONARY.md · 运营手册：docs/operations/R29_PRODUCT_OPERATIONS.md · 原始事件保留 90 天</span>
      </div>
    </div>
  );
}

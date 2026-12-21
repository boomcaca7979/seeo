// ===== R29 产品运营指标（第一方数据；唯一计算口径）=====
// 数据源：Turso product_events（账号级真实业务事件，服务端权威写入）。
// 口径文档：docs/operations/R29_METRICS_DICTIONARY.md（与本文件保持一致）。
//
// 诚实边界：
//   - 分母为 0 的比率一律返回 null（前端显示「数据积累中」），不伪造 0%；
//   - 时间窗口按 UTC 自然日（含今日共 N 天，起点 = N-1 天前 00:00:00 UTC）；
//   - 注册/登录/项目/审计/报告/关键词/竞品/反馈均按窗口内事件计算；
//   - 只统计账号级事件：`anon:` 前缀的匿名访客事件（R31 匿名漏斗）一律排除，
//     由 `anonymous-funnel.ts` 单独统计，两种口径绝不混用；
//   - 不使用页面访问量冒充活跃，不把注册当激活，不把未完成审计算作激活；
//   - 本函数不含用户明细输出（仅聚合计数），保护用户隐私。

import { getAnalyticsReadAdapter, type ReadonlyDBAdapter } from "@/lib/analytics/readonly";

/**
 * R31 上线验证内部错误事件：白名单校验 POST 非法事件 `project_created` 产生的
 * PRODUCT_EVENT_INGEST_FAILED（精确指纹 = id + 时间 + 错误码 + 类别 + 模块）。
 * 仅在统计查询中排除，不删除原始记录，也不排除任何其他错误事件。
 */
export const INTERNAL_VALIDATION_ERROR_EVENTS = [
  {
    id: 1,
    errorCode: "PRODUCT_EVENT_INGEST_FAILED",
    category: "validation",
    module: "product_events",
    createdAt: "2026-12-21 09:13:25",
  },
] as const;

const INTERNAL_VALIDATION_ERROR_MATCH_SQL =
  "(id = 1 AND error_code = 'PRODUCT_EVENT_INGEST_FAILED' AND category = 'validation' AND module = 'product_events' AND created_at = '2026-12-21 09:13:25')";

export const PRODUCT_METRIC_WINDOWS = [7, 30, 90] as const;
export type ProductMetricWindow = (typeof PRODUCT_METRIC_WINDOWS)[number];

export const PRODUCT_WINDOW_LABELS: Record<ProductMetricWindow, string> = {
  7: "最近 7 天",
  30: "最近 30 天",
  90: "最近 90 天",
};

export function normalizeProductWindow(raw: string | number | undefined | null): ProductMetricWindow {
  const n = Number(raw ?? 7);
  return (PRODUCT_METRIC_WINDOWS as readonly number[]).includes(n) ? (n as ProductMetricWindow) : 7;
}

export interface ProductOpsMetrics {
  windowDays: ProductMetricWindow;
  /** 窗口起止 UTC 日期（YYYY-MM-DD） */
  fromDay: string;
  toDay: string;
  generatedAt: string;
  /** 窗口内是否存在任何产品事件；false 时所有指标处于数据积累中 */
  hasEvents: boolean;
  /** 全时期累计注册用户（signup_completed 去重用户数） */
  registeredUsersTotal: number;

  funnel: {
    signups: number;
    loginUsers: number;
    projectCreatorUsers: number;
    auditStarterUsers: number;
    auditCompletedUsers: number;
    reportViewerUsers: number;
    feedbackUsers: number;
  };

  activation: {
    /** 窗口内注册的 cohort（去重用户） */
    cohortSignups: number;
    /** 注册已满 7 天的 cohort 人数（激活率分母） */
    matureSignups: number;
    /** cohort 中在注册后 7 天内完成「建项目 + 成功审计 + 看报告」的用户数 */
    activatedUsers: number;
    /** 成熟 cohort 的激活率；matureSignups=0 → null */
    activationRate: number | null;
    /** 注册→7 天内建项目 转化率（分母 = cohortSignups；0 → null） */
    signupToProjectRate: number | null;
    /** 建项目→7 天内完成审计 转化率（分母 = 窗口内建过项目的用户；0 → null） */
    projectToAuditRate: number | null;
    /** 完成审计→查看对应报告 转化率（分母 = 窗口内完成过审计的用户；0 → null） */
    auditToReportRate: number | null;
    /** 首次价值时间（注册 → 首次打开报告，分钟） */
    timeToFirstValue: {
      sampleSize: number;
      avgMinutes: number | null;
      medianMinutes: number | null;
    };
  };

  usage: {
    /** 窗口内有效活跃用户（app_active 去重） */
    activeUsers: number;
    /** 日均活跃用户（窗口内每日 DAU 之和 / 窗口天数） */
    dauAvg: number;
    /** 最近一个 UTC 日（今日）的 DAU */
    dauLatest: number;
    /** 截至今日的滚动 7 日活跃用户（WAU） */
    wau: number;
    /** 新用户 7 日回访率（成熟注册 cohort；分母 0 → null） */
    newUser7dReturnRate: number | null;
    /** 已激活用户回访率（激活后有后续日期 app_active；分母 0 → null） */
    activatedReturnRate: number | null;
    /** 每个注册用户创建的项目数（窗口内 project_created 次数 / cohortSignups） */
    projectsPerUser: number | null;
    /** 每个项目发起的审计次数（带项目归属的 audit_started / 不同 projectId） */
    auditsPerProject: number | null;
    /** 重复审计用户比例（≥2 次完成审计的用户 / ≥1 次完成审计的用户） */
    repeatAuditRatio: number | null;
    /** 审计失败率（audit_failed / (audit_completed + audit_failed)） */
    auditFailureRate: number | null;
    /** 审计成功率（audit_completed / (audit_completed + audit_failed)） */
    auditSuccessRate: number | null;
  };

  features: {
    projectCreated: { events: number; users: number };
    auditStarted: { events: number; users: number };
    auditCompleted: { events: number; users: number };
    auditFailed: { events: number; users: number };
    reportViewed: { events: number; users: number };
    keywordCreated: { events: number; users: number };
    competitorCreated: { events: number; users: number };
    feedbackSubmitted: { events: number; users: number };
  };

  /** 按 UTC 日趋势（含窗口内每一天，补齐 0） */
  daily: Array<{
    day: string;
    activeUsers: number;
    signups: number;
    projectCreated: number;
    auditStarted: number;
    auditCompleted: number;
    auditFailed: number;
    reportViewed: number;
    keywordCreated: number;
    competitorCreated: number;
    feedbackSubmitted: number;
  }>;

  failures: {
    /** 窗口内产品错误事件总数（product_error_events） */
    errorEvents: number;
    /** 按错误码聚合（Top 10） */
    topErrorCodes: Array<{ code: string; count: number }>;
    /** 产品错误事件按日（含 0） */
    errorsDaily: Array<{ day: string; count: number }>;
    /** 窗口内已排除的 R31 上线验证内部错误事件条数（原始记录保留） */
    internalValidationErrorsExcluded: number;
  };
}

export interface ProductMetricsDeps {
  db?: ReadonlyDBAdapter;
  now?: Date;
}

function pad(n: number): string {
  return String(n).padStart(2, "0");
}

export function utcDayString(d: Date): string {
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
}

function parseSqlUtc(value: string): number {
  const normalized = value.includes("T") ? value : value.replace(" ", "T");
  return Date.parse(/[Zz]|[+-]\d{2}:?\d{2}$/.test(normalized) ? normalized : `${normalized}Z`);
}

function ratio(num: number, den: number): number | null {
  return den > 0 ? num / den : null;
}

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}

interface SummaryRow {
  event_name: string;
  events: number | bigint;
  users: number | bigint;
}

interface PairRow {
  user_id: string;
  t0: string;
  did_project: number | bigint;
  did_audit: number | bigint;
  did_report: number | bigint;
  returned_7d: number | bigint;
  first_report: string | null;
}

interface ActiveRow {
  user_id: string;
  d: string;
}

interface DailyEventRow {
  d: string;
  event_name: string;
  c: number | bigint;
}

export async function getProductOpsMetrics(
  windowDaysInput: number | string | undefined | null,
  deps?: ProductMetricsDeps
): Promise<ProductOpsMetrics> {
  const windowDays = normalizeProductWindow(windowDaysInput);
  const now = deps?.now ?? new Date();
  const db = deps?.db ?? (await getAnalyticsReadAdapter());

  const toDay = utcDayString(now);
  const startDate = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  startDate.setUTCDate(startDate.getUTCDate() - (windowDays - 1));
  const fromDay = utcDayString(startDate);
  const since = `${fromDay} 00:00:00`;
  const nowSql = `${toDay} ${pad(now.getUTCHours())}:${pad(now.getUTCMinutes())}:${pad(now.getUTCSeconds())}`;
  const matureCutoff = new Date(now.getTime() - 7 * 86400 * 1000);
  const matureCutoffSql = `${utcDayString(matureCutoff)} ${pad(matureCutoff.getUTCHours())}:${pad(matureCutoff.getUTCMinutes())}:${pad(matureCutoff.getUTCSeconds())}`;
  const sevenDaysAgoDay = utcDayString(new Date(now.getTime() - 6 * 86400 * 1000));

  const [
    summaryRows,
    registeredTotalRow,
    cohortRows,
    projectAuditRows,
    auditReportRows,
    activeRows,
    completedByUserRows,
    auditStartedPropsRows,
    dailyEventRows,
    errorDailyRows,
    errorCodeRows,
    internalErrorExcludedRow,
  ] = (await Promise.all([
    db.query(
      `SELECT event_name, COUNT(*) AS events, COUNT(DISTINCT user_id) AS users
         FROM product_events
        WHERE user_id NOT LIKE 'anon:%' AND created_at >= ? AND created_at <= ?
        GROUP BY event_name`,
      [since, nowSql]
    ),
    db.get(
      `SELECT COUNT(DISTINCT user_id) AS c FROM product_events
        WHERE event_name = 'signup_completed' AND user_id NOT LIKE 'anon:%'`
    ),
    db.query(
      `SELECT s.user_id AS user_id, s.t0 AS t0,
              MAX(CASE WHEN p.event_name = 'project_created' AND p.created_at >= s.t0 AND p.created_at <= datetime(s.t0, '+7 days') THEN 1 ELSE 0 END) AS did_project,
              MAX(CASE WHEN p.event_name = 'audit_completed' AND p.created_at >= s.t0 AND p.created_at <= datetime(s.t0, '+7 days') THEN 1 ELSE 0 END) AS did_audit,
              MAX(CASE WHEN p.event_name = 'report_viewed' AND p.created_at >= s.t0 AND p.created_at <= datetime(s.t0, '+7 days')
                        AND EXISTS (SELECT 1 FROM product_events ac
                                     WHERE ac.user_id = s.user_id AND ac.event_name = 'audit_completed'
                                       AND ac.ref_id = p.ref_id
                                       AND ac.created_at >= s.t0 AND ac.created_at <= datetime(s.t0, '+7 days'))
                       THEN 1 ELSE 0 END) AS did_report,
              MAX(CASE WHEN p.event_name = 'app_active' AND date(p.created_at) > date(s.t0) AND p.created_at <= datetime(s.t0, '+7 days') THEN 1 ELSE 0 END) AS returned_7d,
              MIN(CASE WHEN p.event_name = 'report_viewed' AND p.created_at >= s.t0 AND p.created_at <= datetime(s.t0, '+7 days')
                        AND EXISTS (SELECT 1 FROM product_events ac
                                     WHERE ac.user_id = s.user_id AND ac.event_name = 'audit_completed'
                                       AND ac.ref_id = p.ref_id
                                       AND ac.created_at >= s.t0 AND ac.created_at <= datetime(s.t0, '+7 days'))
                       THEN p.created_at END) AS first_report
         FROM (SELECT user_id, MIN(created_at) AS t0
                 FROM product_events
                WHERE event_name = 'signup_completed' AND user_id NOT LIKE 'anon:%'
                  AND created_at >= ? AND created_at <= ?
                GROUP BY user_id) s
         LEFT JOIN product_events p
           ON p.user_id = s.user_id AND p.created_at >= s.t0 AND p.created_at <= ?
        GROUP BY s.user_id, s.t0`,
      [since, nowSql, nowSql]
    ),
    db.query(
      `SELECT x.user_id AS user_id,
              MAX(CASE WHEN e.event_name = 'audit_completed' AND e.created_at >= x.first_project AND e.created_at <= datetime(x.first_project, '+7 days') THEN 1 ELSE 0 END) AS did_audit
         FROM (SELECT user_id, MIN(created_at) AS first_project
                 FROM product_events
                WHERE event_name = 'project_created' AND user_id NOT LIKE 'anon:%'
                  AND created_at >= ? AND created_at <= ?
                GROUP BY user_id) x
         LEFT JOIN product_events e
           ON e.user_id = x.user_id AND e.created_at >= x.first_project AND e.created_at <= ?
        GROUP BY x.user_id`,
      [since, nowSql, nowSql]
    ),
    db.query(
      `SELECT a.user_id AS user_id,
              MAX(CASE WHEN r.id IS NOT NULL THEN 1 ELSE 0 END) AS viewed
         FROM (SELECT DISTINCT user_id, ref_id
                 FROM product_events
                WHERE event_name = 'audit_completed' AND user_id NOT LIKE 'anon:%'
                  AND created_at >= ? AND created_at <= ?) a
         LEFT JOIN product_events r
           ON r.user_id = a.user_id AND r.event_name = 'report_viewed' AND r.ref_id = a.ref_id
        GROUP BY a.user_id`,
      [since, nowSql]
    ),
    db.query(
      `SELECT user_id, date(created_at) AS d
         FROM product_events
        WHERE event_name = 'app_active' AND user_id NOT LIKE 'anon:%'
          AND created_at >= ? AND created_at <= ?
        GROUP BY user_id, date(created_at)`,
      [since, nowSql]
    ),
    db.query(
      `SELECT user_id, COUNT(*) AS c
         FROM product_events
        WHERE event_name = 'audit_completed' AND user_id NOT LIKE 'anon:%'
          AND created_at >= ? AND created_at <= ?
        GROUP BY user_id`,
      [since, nowSql]
    ),
    db.query(
      `SELECT props FROM product_events
        WHERE event_name = 'audit_started' AND user_id NOT LIKE 'anon:%'
          AND created_at >= ? AND created_at <= ?`,
      [since, nowSql]
    ),
    db.query(
      `SELECT date(created_at) AS d, event_name, COUNT(*) AS c
         FROM product_events
        WHERE user_id NOT LIKE 'anon:%' AND created_at >= ? AND created_at <= ?
        GROUP BY date(created_at), event_name`,
      [since, nowSql]
    ),
    db.query(
      `SELECT date(created_at) AS d, COUNT(*) AS c
         FROM product_error_events
        WHERE NOT ${INTERNAL_VALIDATION_ERROR_MATCH_SQL}
          AND created_at >= ? AND created_at <= ?
        GROUP BY date(created_at)`,
      [since, nowSql]
    ),
    db.query(
      `SELECT error_code AS code, COUNT(*) AS c
         FROM product_error_events
        WHERE NOT ${INTERNAL_VALIDATION_ERROR_MATCH_SQL}
          AND created_at >= ? AND created_at <= ?
        GROUP BY error_code ORDER BY c DESC LIMIT 10`,
      [since, nowSql]
    ),
    db.get(
      `SELECT COUNT(*) AS c
         FROM product_error_events
        WHERE ${INTERNAL_VALIDATION_ERROR_MATCH_SQL}
          AND created_at >= ? AND created_at <= ?`,
      [since, nowSql]
    ),
  ])) as [
    SummaryRow[],
    { c?: number | bigint } | undefined,
    PairRow[],
    Array<{ user_id: string; did_audit: number | bigint }>,
    Array<{ user_id: string; viewed: number | bigint }>,
    ActiveRow[],
    Array<{ user_id: string; c: number | bigint }>,
    Array<{ props: string | null }>,
    DailyEventRow[],
    Array<{ d: string; c: number | bigint }>,
    Array<{ code: string; c: number | bigint }>,
    { c?: number | bigint } | undefined,
  ];

  // ---- 事件摘要 ----
  const summary = new Map<string, { events: number; users: number }>();
  let totalEventsInWindow = 0;
  for (const row of summaryRows ?? []) {
    const events = Number(row.events ?? 0);
    const users = Number(row.users ?? 0);
    summary.set(String(row.event_name), { events, users });
    totalEventsInWindow += events;
  }
  const ev = (name: string) => summary.get(name) ?? { events: 0, users: 0 };
  const registeredUsersTotal = Number(registeredTotalRow?.c ?? 0);

  // ---- 激活 cohort ----
  const cohort = cohortRows ?? [];
  const ageMs = (t0: string) => now.getTime() - parseSqlUtc(t0);
  let matureSignups = 0;
  let activatedUsers = 0;
  let activatedMature = 0;
  let didProject = 0;
  let matureReturned = 0;
  const ttfMinutes: number[] = [];
  const activatedUserIds = new Set<string>();

  for (const row of cohort) {
    const isProject = Number(row.did_project) === 1;
    const isAudit = Number(row.did_audit) === 1;
    const isReport = Number(row.did_report) === 1;
    const activated = isProject && isAudit && isReport;
    const mature = ageMs(row.t0) >= 7 * 86400 * 1000 && row.t0 <= matureCutoffSql;
    if (isProject) didProject++;
    if (activated) {
      activatedUsers++;
      activatedUserIds.add(row.user_id);
      if (row.first_report) {
        const delta = parseSqlUtc(row.first_report) - parseSqlUtc(row.t0);
        if (Number.isFinite(delta) && delta >= 0) ttfMinutes.push(delta / 60000);
      }
    }
    if (mature) {
      matureSignups++;
      if (activated) activatedMature++;
      if (Number(row.returned_7d) === 1) matureReturned++;
    }
  }
  const cohortSignups = cohort.length;

  // ---- 项目→审计 ----
  const projectRows = projectAuditRows ?? [];
  const projectUsers = projectRows.length;
  const projectAuditUsers = projectRows.filter((r) => Number(r.did_audit) === 1).length;

  // ---- 审计→报告查看 ----
  const auditRows = auditReportRows ?? [];
  const auditUsers = auditRows.length;
  const auditViewedUsers = auditRows.filter((r) => Number(r.viewed) === 1).length;

  // ---- 活跃 / 回访 ----
  const activeByDay = new Map<string, Set<string>>();
  const activeDaysByUser = new Map<string, Set<string>>();
  let activeUsersInRange = 0;
  const activeUsersSet = new Set<string>();
  for (const row of activeRows ?? []) {
    const day = String(row.d);
    const user = String(row.user_id);
    activeUsersSet.add(user);
    let daySet = activeByDay.get(day);
    if (!daySet) {
      daySet = new Set();
      activeByDay.set(day, daySet);
    }
    daySet.add(user);
    let userDays = activeDaysByUser.get(user);
    if (!userDays) {
      userDays = new Set();
      activeDaysByUser.set(user, userDays);
    }
    userDays.add(day);
  }
  activeUsersInRange = activeUsersSet.size;

  let activatedReturned = 0;
  for (const row of cohort) {
    if (!activatedUserIds.has(row.user_id) || !row.first_report) continue;
    const reportDay = row.first_report.slice(0, 10);
    const days = activeDaysByUser.get(row.user_id);
    if (!days) continue;
    for (const d of days) {
      if (d > reportDay) {
        activatedReturned++;
        break;
      }
    }
  }

  // WAU：截至今日滚动 7 个 UTC 日（窗口 ≥ 7 天时数据完整；窗口固定为 7/30/90）
  const wauSet = new Set<string>();
  for (const [day, users] of activeByDay) {
    if (day >= sevenDaysAgoDay && day <= toDay) {
      for (const u of users) wauSet.add(u);
    }
  }

  // ---- 重复审计 / 审计失败率 ----
  const completedUsers = completedByUserRows ?? [];
  const repeatAuditUsers = completedUsers.filter((r) => Number(r.c) >= 2).length;
  const completedUsersCount = completedUsers.length;
  const auditCompletedEvents = ev("audit_completed").events;
  const auditFailedEvents = ev("audit_failed").events;
  const auditDenominator = auditCompletedEvents + auditFailedEvents;

  // ---- 每个项目审计次数 ----
  let startedWithProject = 0;
  const projectIds = new Set<string>();
  for (const row of auditStartedPropsRows ?? []) {
    if (!row.props) continue;
    try {
      const parsed = JSON.parse(row.props) as { projectId?: unknown };
      if (typeof parsed.projectId === "number" && Number.isFinite(parsed.projectId)) {
        startedWithProject++;
        projectIds.add(String(parsed.projectId));
      }
    } catch {
      // 忽略损坏 props
    }
  }

  // ---- 日趋势 ----
  const daysList: string[] = [];
  for (let i = 0; i < windowDays; i++) {
    const d = new Date(startDate.getTime() + i * 86400 * 1000);
    daysList.push(utcDayString(d));
  }
  const dailyMap = new Map<string, DailyEventRow[]>();
  for (const row of dailyEventRows ?? []) {
    const day = String(row.d);
    const list = dailyMap.get(day) ?? [];
    list.push(row);
    dailyMap.set(day, list);
  }
  const errorsByDay = new Map<string, number>();
  for (const row of errorDailyRows ?? []) errorsByDay.set(String(row.d), Number(row.c ?? 0));
  const daily = daysList.map((day) => {
    const counts = new Map<string, number>();
    for (const row of dailyMap.get(day) ?? []) counts.set(String(row.event_name), Number(row.c ?? 0));
    return {
      day,
      activeUsers: activeByDay.get(day)?.size ?? 0,
      signups: counts.get("signup_completed") ?? 0,
      projectCreated: counts.get("project_created") ?? 0,
      auditStarted: counts.get("audit_started") ?? 0,
      auditCompleted: counts.get("audit_completed") ?? 0,
      auditFailed: counts.get("audit_failed") ?? 0,
      reportViewed: counts.get("report_viewed") ?? 0,
      keywordCreated: counts.get("keyword_created") ?? 0,
      competitorCreated: counts.get("competitor_created") ?? 0,
      feedbackSubmitted: counts.get("feedback_submitted") ?? 0,
    };
  });
  const errorsDaily = daysList.map((day) => ({ day, count: errorsByDay.get(day) ?? 0 }));
  let errorEvents = 0;
  for (const r of errorDailyRows ?? []) errorEvents += Number(r.c ?? 0);

  const dauAvg =
    windowDays > 0
      ? daysList.reduce((sum, day) => sum + (activeByDay.get(day)?.size ?? 0), 0) / windowDays
      : 0;
  const dauLatest = activeByDay.get(toDay)?.size ?? 0;

  const projectCreatedEvents = ev("project_created").events;

  return {
    windowDays,
    fromDay,
    toDay,
    generatedAt: now.toISOString(),
    hasEvents: totalEventsInWindow > 0,
    registeredUsersTotal,
    funnel: {
      signups: cohortSignups,
      loginUsers: ev("login_completed").users,
      projectCreatorUsers: ev("project_created").users,
      auditStarterUsers: ev("audit_started").users,
      auditCompletedUsers: ev("audit_completed").users,
      reportViewerUsers: ev("report_viewed").users,
      feedbackUsers: ev("feedback_submitted").users,
    },
    activation: {
      cohortSignups,
      matureSignups,
      activatedUsers,
      activationRate: ratio(activatedMature, matureSignups),
      signupToProjectRate: ratio(didProject, cohortSignups),
      projectToAuditRate: ratio(projectAuditUsers, projectUsers),
      auditToReportRate: ratio(auditViewedUsers, auditUsers),
      timeToFirstValue: {
        sampleSize: ttfMinutes.length,
        avgMinutes:
          ttfMinutes.length > 0
            ? ttfMinutes.reduce((a, b) => a + b, 0) / ttfMinutes.length
            : null,
        medianMinutes: median(ttfMinutes),
      },
    },
    usage: {
      activeUsers: activeUsersInRange,
      dauAvg,
      dauLatest,
      wau: wauSet.size,
      newUser7dReturnRate: ratio(matureReturned, matureSignups),
      activatedReturnRate: ratio(activatedReturned, activatedUsers),
      projectsPerUser: ratio(projectCreatedEvents, cohortSignups),
      auditsPerProject: projectIds.size > 0 ? startedWithProject / projectIds.size : null,
      repeatAuditRatio: ratio(repeatAuditUsers, completedUsersCount),
      auditFailureRate: ratio(auditFailedEvents, auditDenominator),
      auditSuccessRate: ratio(auditCompletedEvents, auditDenominator),
    },
    features: {
      projectCreated: ev("project_created"),
      auditStarted: ev("audit_started"),
      auditCompleted: ev("audit_completed"),
      auditFailed: ev("audit_failed"),
      reportViewed: ev("report_viewed"),
      keywordCreated: ev("keyword_created"),
      competitorCreated: ev("competitor_created"),
      feedbackSubmitted: ev("feedback_submitted"),
    },
    daily,
    failures: {
      errorEvents,
      topErrorCodes: (errorCodeRows ?? []).map((r) => ({
        code: String(r.code),
        count: Number(r.c ?? 0),
      })),
      errorsDaily,
      internalValidationErrorsExcluded: Number(internalErrorExcludedRow?.c ?? 0),
    },
  };
}

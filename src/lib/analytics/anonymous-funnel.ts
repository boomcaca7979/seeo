// ===== R31 匿名免费审计转化漏斗（第一方匿名事件；唯一计算口径）=====
// 数据源：Turso product_events（user_id = 'anon:' + SHA-256(匿名 Cookie 令牌)）
//         + product_identity_links（注册成功后服务端建立匿名身份 → 账号关联，仅统计用途）。
// 口径文档：docs/operations/R29_METRICS_DICTIONARY.md 第 12 节（与本文件保持一致）。
//
// 诚实边界：
//   - 只统计 `anon:` 身份事件；账号事件（注册用户）由 product-metrics.ts 单独统计，绝不混用；
//   - 所有漏斗阶段人数 = 窗口内出现过对应事件的去重匿名访客（同一访客多次刷新/多次审计只算 1 人）；
//   - 分母为 0 的转化率一律返回 null（看板显示「数据积累中」/「—」），不显示 0%；
//   - 时间窗口按 UTC 自然日（含今日共 N 天）；每日趋势按 UTC 日聚合；
//   - 整体注册转化采用严格 cohort：窗口内完成匿名审计并查看对应报告的独立访客中，
//     在首次查看报告后 30 天（ANONYMOUS_SIGNUP_CONVERSION_WINDOW_DAYS）内完成注册的占比；
//   - 只返回聚合计数/比率，不返回任何匿名标识、用户 ID、域名或 URL。

import { getAnalyticsReadAdapter, type ReadonlyDBAdapter } from "@/lib/analytics/readonly";
import { normalizeProductWindow, utcDayString, type ProductMetricWindow } from "./product-metrics";

/** 匿名访客完成审计并查看报告后的注册转化窗口（天） */
export const ANONYMOUS_SIGNUP_CONVERSION_WINDOW_DAYS = 30;

/**
 * R31 上线验证内部流量（2026-12-21 09:13:14Z / 09:13:24Z 两条 homepage_viewed，
 * 精确指纹 = 记录 ID + created_at + event_name + ref_id）。
 * 仅在运营统计查询中排除，不修改/删除原始事件，也不排除同一时间窗口内其他访客。
 */
export const INTERNAL_VALIDATION_HOMEPAGE_EVENTS = [
  { id: 19, createdAt: "2026-12-21 09:13:14" },
  { id: 20, createdAt: "2026-12-21 09:13:24" },
] as const;

const INTERNAL_VALIDATION_MATCH_SQL =
  "(event_name = 'homepage_viewed' AND ref_id = 'view:2026-12-21' AND ((id = 19 AND created_at = '2026-12-21 09:13:14') OR (id = 20 AND created_at = '2026-12-21 09:13:24')))";

export interface AnonymousFunnelStageCounts {
  /** 窗口内有过任意匿名事件的独立匿名访客 */
  uniqueVisitors: number;
  homepageViewed: number;
  freeAuditPageViewed: number;
  freeAuditSubmitted: number;
  auditStarted: number;
  auditCompleted: number;
  auditFailed: number;
  reportViewed: number;
  signupCtaClicked: number;
  signupCompleted: number;
}

export interface AnonymousAuditFunnel {
  windowDays: ProductMetricWindow;
  fromDay: string;
  toDay: string;
  generatedAt: string;
  /** 窗口内是否存在匿名事件（false 时所有阶段人数为 0、比率全部 null） */
  hasAnonymousEvents: boolean;
  /** 窗口内已从所有匿名统计中排除的 R31 上线验证内部事件条数（原始事件保留） */
  internalValidationEventsExcluded: number;
  stages: AnonymousFunnelStageCounts;
  /** 审计归属区分：匿名 vs 登录用户；重复审计；报告后退化 cohort */
  audits: {
    anonymousStarted: number;
    anonymousCompleted: number;
    anonymousFailed: number;
    anonymousReportViewed: number;
    authenticatedStarted: number;
    authenticatedCompleted: number;
    authenticatedFailed: number;
    authenticatedReportViewed: number;
    /** 窗口内发起 ≥2 次不同匿名审计（distinct ref_id ≥2）的匿名访客数 */
    repeatAnonymousVisitors: number;
    /** 窗口内完成匿名审计且查看对应报告的独立匿名访客（整体转化分母） */
    reportCohortVisitors: number;
    /** 上述访客中在首次查看报告后 30 天内注册的独立匿名访客（整体转化分子） */
    postReportSignupVisitors: number;
  };
  conversion: {
    homepageToAuditPage: number | null;
    auditPageToSubmitted: number | null;
    submittedToStarted: number | null;
    startedToCompleted: number | null;
    completedToReportViewed: number | null;
    reportToSignup: number | null;
    overallSignupConversion: number | null;
  };
  daily: Array<{
    day: string;
    visitors: number;
    homepageViewed: number;
    freeAuditPageViewed: number;
    freeAuditSubmitted: number;
    auditStarted: number;
    auditCompleted: number;
    auditFailed: number;
    reportViewed: number;
    signupCtaClicked: number;
    signupCompleted: number;
  }>;
}

export interface AnonymousFunnelDeps {
  db?: ReadonlyDBAdapter;
  now?: Date;
}

type CountRow = { c?: number | bigint } | undefined;

function num(v: unknown): number {
  const n = Number(v ?? 0);
  return Number.isFinite(n) ? n : 0;
}

function ratio(numerator: number, denominator: number): number | null {
  return denominator > 0 ? numerator / denominator : null;
}

function pad(n: number): string {
  return String(n).padStart(2, "0");
}

export async function getAnonymousAuditFunnel(
  windowDaysInput: number | string | undefined | null,
  deps?: AnonymousFunnelDeps
): Promise<AnonymousAuditFunnel> {
  const windowDays = normalizeProductWindow(windowDaysInput);
  const now = deps?.now ?? new Date();
  const db = deps?.db ?? (await getAnalyticsReadAdapter());

  const toDay = utcDayString(now);
  const startDate = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  startDate.setUTCDate(startDate.getUTCDate() - (windowDays - 1));
  const fromDay = utcDayString(startDate);
  const since = `${fromDay} 00:00:00`;
  const nowSql = `${toDay} ${pad(now.getUTCHours())}:${pad(now.getUTCMinutes())}:${pad(now.getUTCSeconds())}`;

  const [
    stageRows,
    uniqueRow,
    anonAuditRows,
    authAuditRows,
    repeatRow,
    signupLinkedRow,
    reportCohortRow,
    postReportSignupRow,
    dailyEventRows,
    dailyVisitorRows,
    dailySignupRows,
    internalExcludedRow,
  ] = (await Promise.all([
    db.query(
      `SELECT event_name, COUNT(DISTINCT user_id) AS visitors
         FROM product_events
        WHERE user_id LIKE 'anon:%'
          AND NOT ${INTERNAL_VALIDATION_MATCH_SQL}
          AND created_at >= ? AND created_at <= ?
        GROUP BY event_name`,
      [since, nowSql]
    ),
    db.get(
      `SELECT COUNT(DISTINCT user_id) AS c
         FROM product_events
        WHERE user_id LIKE 'anon:%'
          AND NOT ${INTERNAL_VALIDATION_MATCH_SQL}
          AND created_at >= ? AND created_at <= ?`,
      [since, nowSql]
    ),
    db.query(
      `SELECT event_name, COUNT(DISTINCT ref_id) AS audits
         FROM product_events
        WHERE user_id LIKE 'anon:%'
          AND event_name IN ('audit_started','audit_completed','audit_failed','audit_report_viewed')
          AND created_at >= ? AND created_at <= ?
        GROUP BY event_name`,
      [since, nowSql]
    ),
    db.query(
      `SELECT event_name, COUNT(DISTINCT ref_id) AS audits
         FROM product_events
        WHERE user_id NOT LIKE 'anon:%'
          AND event_name IN ('audit_started','audit_completed','audit_failed','report_viewed')
          AND created_at >= ? AND created_at <= ?
        GROUP BY event_name`,
      [since, nowSql]
    ),
    db.get(
      `SELECT COUNT(*) AS c FROM (
         SELECT user_id FROM product_events
          WHERE user_id LIKE 'anon:%' AND event_name = 'audit_started'
            AND created_at >= ? AND created_at <= ?
          GROUP BY user_id
         HAVING COUNT(DISTINCT ref_id) >= 2
       ) t`,
      [since, nowSql]
    ),
    db.get(
      `SELECT COUNT(DISTINCT l.anon_id) AS c
         FROM product_identity_links l
         JOIN product_events s
           ON s.user_id = l.user_id
          AND s.event_name = 'signup_completed'
        WHERE l.anon_id LIKE 'anon:%'
          AND s.user_id NOT LIKE 'anon:%'
          AND s.created_at >= ? AND s.created_at <= ?`,
      [since, nowSql]
    ),
    db.get(
      `SELECT COUNT(DISTINCT e.user_id) AS c
         FROM product_events e
        WHERE e.user_id LIKE 'anon:%'
          AND e.event_name = 'audit_report_viewed'
          AND e.created_at >= ? AND e.created_at <= ?
          AND EXISTS (
            SELECT 1 FROM product_events c
             WHERE c.user_id = e.user_id
               AND c.event_name = 'audit_completed'
               AND c.ref_id = e.ref_id
          )`,
      [since, nowSql]
    ),
    db.get(
      `SELECT COUNT(DISTINCT rv.anon_id) AS c
         FROM (
           SELECT e.user_id AS anon_id, MIN(e.created_at) AS first_report_at
             FROM product_events e
            WHERE e.user_id LIKE 'anon:%'
              AND e.event_name = 'audit_report_viewed'
              AND e.created_at >= ? AND e.created_at <= ?
              AND EXISTS (
                SELECT 1 FROM product_events c
                 WHERE c.user_id = e.user_id
                   AND c.event_name = 'audit_completed'
                   AND c.ref_id = e.ref_id
              )
            GROUP BY e.user_id
         ) rv
         JOIN product_identity_links l ON l.anon_id = rv.anon_id
         JOIN product_events s
           ON s.user_id = l.user_id
          AND s.event_name = 'signup_completed'
        WHERE s.user_id NOT LIKE 'anon:%'
          AND s.created_at >= rv.first_report_at
          AND s.created_at <= datetime(rv.first_report_at, '+${ANONYMOUS_SIGNUP_CONVERSION_WINDOW_DAYS} days')`,
      [since, nowSql]
    ),
    db.query(
      `SELECT date(created_at) AS d, event_name, COUNT(DISTINCT user_id) AS visitors
         FROM product_events
        WHERE user_id LIKE 'anon:%'
          AND NOT ${INTERNAL_VALIDATION_MATCH_SQL}
          AND created_at >= ? AND created_at <= ?
        GROUP BY date(created_at), event_name`,
      [since, nowSql]
    ),
    db.query(
      `SELECT date(created_at) AS d, COUNT(DISTINCT user_id) AS visitors
         FROM product_events
        WHERE user_id LIKE 'anon:%'
          AND NOT ${INTERNAL_VALIDATION_MATCH_SQL}
          AND created_at >= ? AND created_at <= ?
        GROUP BY date(created_at)`,
      [since, nowSql]
    ),
    db.query(
      `SELECT date(s.created_at) AS d, COUNT(DISTINCT l.anon_id) AS c
         FROM product_identity_links l
         JOIN product_events s
           ON s.user_id = l.user_id
          AND s.event_name = 'signup_completed'
        WHERE l.anon_id LIKE 'anon:%'
          AND s.user_id NOT LIKE 'anon:%'
          AND s.created_at >= ? AND s.created_at <= ?
        GROUP BY date(s.created_at)`,
      [since, nowSql]
    ),
    db.get(
      `SELECT COUNT(*) AS c
         FROM product_events
        WHERE ${INTERNAL_VALIDATION_MATCH_SQL}
          AND created_at >= ? AND created_at <= ?`,
      [since, nowSql]
    ),
  ])) as [
    Array<{ event_name: string; visitors: number | bigint }>,
    CountRow,
    Array<{ event_name: string; audits: number | bigint }>,
    Array<{ event_name: string; audits: number | bigint }>,
    CountRow,
    CountRow,
    CountRow,
    CountRow,
    Array<{ d: string; event_name: string; visitors: number | bigint }>,
    Array<{ d: string; visitors: number | bigint }>,
    Array<{ d: string; c: number | bigint }>,
    CountRow,
  ];

  const stageMap = new Map<string, number>();
  let hasAnonymousEvents = false;
  for (const row of stageRows ?? []) {
    const visitors = num(row.visitors);
    stageMap.set(String(row.event_name), visitors);
    if (visitors > 0) hasAnonymousEvents = true;
  }
  const stage = (name: string) => stageMap.get(name) ?? 0;

  const signupCompleted = num(signupLinkedRow?.c);
  const uniqueVisitors = num(uniqueRow?.c);

  const anonAuditMap = new Map<string, number>();
  for (const row of anonAuditRows ?? []) anonAuditMap.set(String(row.event_name), num(row.audits));
  const authAuditMap = new Map<string, number>();
  for (const row of authAuditRows ?? []) authAuditMap.set(String(row.event_name), num(row.audits));
  const anonAudit = (name: string) => anonAuditMap.get(name) ?? 0;
  const authAudit = (name: string) => authAuditMap.get(name) ?? 0;

  const reportCohortVisitors = num(reportCohortRow?.c);
  const postReportSignupVisitors = num(postReportSignupRow?.c);

  const homepageViewed = stage("homepage_viewed");
  const freeAuditPageViewed = stage("free_audit_page_viewed");
  const freeAuditSubmitted = stage("free_audit_submitted");
  const auditStarted = stage("audit_started");
  const auditCompleted = stage("audit_completed");
  const auditFailed = stage("audit_failed");
  const reportViewed = stage("audit_report_viewed");
  const signupCtaClicked = stage("signup_cta_clicked");

  // ---- 日趋势（补齐窗口内每一天） ----
  const daysList: string[] = [];
  for (let i = 0; i < windowDays; i++) {
    daysList.push(utcDayString(new Date(startDate.getTime() + i * 86400 * 1000)));
  }
  const dailyStageMap = new Map<string, Map<string, number>>();
  for (const row of dailyEventRows ?? []) {
    const day = String(row.d);
    let m = dailyStageMap.get(day);
    if (!m) {
      m = new Map();
      dailyStageMap.set(day, m);
    }
    m.set(String(row.event_name), num(row.visitors));
  }
  const dailyVisitors = new Map<string, number>();
  for (const row of dailyVisitorRows ?? []) dailyVisitors.set(String(row.d), num(row.visitors));
  const dailySignups = new Map<string, number>();
  for (const row of dailySignupRows ?? []) dailySignups.set(String(row.d), num(row.c));

  const daily = daysList.map((day) => {
    const m = dailyStageMap.get(day);
    const s = (name: string) => m?.get(name) ?? 0;
    return {
      day,
      visitors: dailyVisitors.get(day) ?? 0,
      homepageViewed: s("homepage_viewed"),
      freeAuditPageViewed: s("free_audit_page_viewed"),
      freeAuditSubmitted: s("free_audit_submitted"),
      auditStarted: s("audit_started"),
      auditCompleted: s("audit_completed"),
      auditFailed: s("audit_failed"),
      reportViewed: s("audit_report_viewed"),
      signupCtaClicked: s("signup_cta_clicked"),
      signupCompleted: dailySignups.get(day) ?? 0,
    };
  });

  return {
    windowDays,
    fromDay,
    toDay,
    generatedAt: now.toISOString(),
    hasAnonymousEvents,
    internalValidationEventsExcluded: num(internalExcludedRow?.c),
    stages: {
      uniqueVisitors,
      homepageViewed,
      freeAuditPageViewed,
      freeAuditSubmitted,
      auditStarted,
      auditCompleted,
      auditFailed,
      reportViewed,
      signupCtaClicked,
      signupCompleted,
    },
    audits: {
      anonymousStarted: anonAudit("audit_started"),
      anonymousCompleted: anonAudit("audit_completed"),
      anonymousFailed: anonAudit("audit_failed"),
      anonymousReportViewed: anonAudit("audit_report_viewed"),
      authenticatedStarted: authAudit("audit_started"),
      authenticatedCompleted: authAudit("audit_completed"),
      authenticatedFailed: authAudit("audit_failed"),
      authenticatedReportViewed: authAudit("report_viewed"),
      repeatAnonymousVisitors: num(repeatRow?.c),
      reportCohortVisitors,
      postReportSignupVisitors,
    },
    conversion: {
      homepageToAuditPage: ratio(freeAuditPageViewed, homepageViewed),
      auditPageToSubmitted: ratio(freeAuditSubmitted, freeAuditPageViewed),
      submittedToStarted: ratio(auditStarted, freeAuditSubmitted),
      startedToCompleted: ratio(auditCompleted, auditStarted),
      completedToReportViewed: ratio(reportViewed, auditCompleted),
      reportToSignup: ratio(signupCompleted, reportViewed),
      overallSignupConversion: ratio(postReportSignupVisitors, reportCohortVisitors),
    },
    daily,
  };
}

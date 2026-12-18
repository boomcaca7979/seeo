// ===== Marketing Analytics：漏斗统计 =====
// 口径定义（分母不混用）：
//   Visitors          = 窗口内 page_view 的去重身份数（COALESCE(user_id, anonymous_id)）
//   Audits started    = audit_started 的去重 ref_id（audit id）数
//   Audits completed  = audit_completed 的去重 ref_id 数
//   Signups           = signup_completed 事件数
//   Activated users   = activation_completed 的去重 user_id 数
//   Returning users   = returning_user 的去重 user_id 数
//   Pricing views     = pricing_viewed 事件数
//   Upgrade starts    = upgrade_started 事件数
//   Paid users        = payment_completed 的去重 user_id 数
//   Users started     = audit_started 的去重 user_id 数（仅登录用户；访客 user_id 为空不计）
//   Users completed   = audit_completed 的去重 user_id 数
//   Finding users     = finding_created 的去重 user_id 数（本次同步产出新 Finding 的审计）
//   Action creators   = action_created 的去重 user_id 数
//   Actions created / completed / verified = 各自事件按 ref_id（action id）去重数
//   Reaudit users     = reaudit_started 的去重 user_id 数
//   Quota used        = quota_used 事件数（审计日额度 / 外部 API 配额消耗次数）
// 转化率：
//   audit_conversion       = audits_completed_unique_ref / visitors        （人数 → 次数，见字段注释）
//   signup_conversion      = signup_completed / audits_completed（次数比）
//   activation_conversion  = activated_users / signups                    （人数比）
//   paid_conversion        = paid_users / activated_users                  （人数比）
//   audit_completion_rate  = audits_completed / audits_started（ref 去重；开始→完成）
//   first_audit_completion_rate = users_completed / users_started（人数比）
//   first_finding_rate     = finding_users / activated_users（首次完成审计者中产生 Finding 的比例）
//   finding_to_action_rate = action_creators / finding_users（人数比）
//   action_completion_rate = actions_completed / actions_created（action 数比）
//   action_to_verified_rate = actions_verified / actions_created（action 数比；端到端）
//   reaudit_rate           = reaudit_users / activated_users（人数比）
//
// 留存/时间指标（独立函数，避免与窗口混用）：
//   Time to First Value = signup_completed → 首次 activation_completed 的秒数（均值/中位数）
//   次周回访            = 前 7~14 天活跃用户中，最近 7 天再次活跃的用户占比
//   月活跃用户（MAU）   = 最近 30 天有任一事件（user_id 非空）的去重用户数

import { getAdapter } from "@/lib/db/migrations";

export interface FunnelWindow {
  /** 窗口长度（天） */
  days: number;
  visitors: number;
  auditsStarted: number;
  auditsCompleted: number;
  signups: number;
  activatedUsers: number;
  returningUsers: number;
  pricingViews: number;
  upgradeStarts: number;
  paidUsers: number;
  usersStartedAudit: number;
  usersCompletedAudit: number;
  findingUsers: number;
  /** 同时有 finding_created 与 action_created 的去重用户数（Finding→Action 的分子） */
  findingActionUsers: number;
  actionCreatedUsers: number;
  actionsCreated: number;
  actionsCompleted: number;
  actionsVerified: number;
  reauditUsers: number;
  quotaUsed: number;
}

export interface FunnelConversions {
  /** audit_completed 去重审计 / visitors */
  auditConversion: number | null;
  /** signup_completed / audits_completed */
  signupConversion: number | null;
  /** activated_users / signups */
  activationConversion: number | null;
  /** paid_users / activated_users */
  paidConversion: number | null;
  /** 完成审计（ref 去重）/ 开始审计（ref 去重） */
  auditCompletionRate: number | null;
  /** 完成过审计的登录用户 / 开始过审计的登录用户 */
  firstAuditCompletionRate: number | null;
  /** 产出新 Finding 的用户 / 已激活用户 */
  firstFindingRate: number | null;
  /** 同时有 finding_created 与 action_created 的用户 / 产出 Finding 的用户 */
  findingToActionRate: number | null;
  /** 已标记完成的 action / 已创建的 action */
  actionCompletionRate: number | null;
  /** 验证通过的 action / 已创建的 action */
  actionToVerifiedRate: number | null;
  /** 发起复验的用户 / 已激活用户 */
  reauditRate: number | null;
}

export interface SourceRow {
  source: string;
  visitors: number;
  audits: number;
  signups: number;
  activated: number;
  paid: number;
}

function ratio(numerator: number, denominator: number): number | null {
  if (denominator <= 0) return null;
  return Math.round((numerator / denominator) * 1000) / 1000;
}

async function countEvent(db: Awaited<ReturnType<typeof getAdapter>>, event: string, days: number, distinct?: "user_id" | "ref_id"): Promise<number> {
  const agg = distinct ? `COUNT(DISTINCT ${distinct})` : "COUNT(*)";
  const row = await db.get(
    `SELECT ${agg} AS n FROM analytics_events
     WHERE event_name = ? AND created_at >= datetime('now', ?)`,
    [event, `-${days} days`]
  ) as { n: number } | undefined;
  return Number(row?.n ?? 0);
}

/** 单个时间窗的漏斗指标 */
export async function getFunnelWindow(days: number): Promise<FunnelWindow> {
  const db = await getAdapter();
  const since = `-${days} days`;

  // 访客去重：经 identities 表把「注册前的匿名行为」与「注册后的账号」合并为同一访客
  const visitorsRow = await db.get(
    `SELECT COUNT(DISTINCT COALESCE(i.user_id, e.anonymous_id)) AS n
     FROM analytics_events e
     LEFT JOIN analytics_identities i ON i.anonymous_id = e.anonymous_id
     WHERE e.event_name = 'page_view' AND e.created_at >= datetime('now', ?)`,
    [since]
  ) as { n: number } | undefined;

  // Finding → Action 的同一用户交集（避免把纯自定义行动计入转化分子导致比率失真）
  const findingActionRow = await db.get(
    `SELECT COUNT(DISTINCT a.user_id) AS n
     FROM analytics_events a
     WHERE a.event_name = 'action_created' AND a.user_id IS NOT NULL
       AND a.created_at >= datetime('now', ?)
       AND EXISTS (
         SELECT 1 FROM analytics_events f
         WHERE f.event_name = 'finding_created' AND f.user_id = a.user_id
           AND f.created_at >= datetime('now', ?)
       )`,
    [since, since]
  ) as { n: number } | undefined;

  return {
    days,
    visitors: Number(visitorsRow?.n ?? 0),
    auditsStarted: await countEvent(db, "audit_started", days, "ref_id"),
    auditsCompleted: await countEvent(db, "audit_completed", days, "ref_id"),
    signups: await countEvent(db, "signup_completed", days),
    activatedUsers: await countEvent(db, "activation_completed", days, "user_id"),
    returningUsers: await countEvent(db, "returning_user", days, "user_id"),
    pricingViews: await countEvent(db, "pricing_viewed", days),
    upgradeStarts: await countEvent(db, "upgrade_started", days),
    paidUsers: await countEvent(db, "payment_completed", days, "user_id"),
    usersStartedAudit: await countEvent(db, "audit_started", days, "user_id"),
    usersCompletedAudit: await countEvent(db, "audit_completed", days, "user_id"),
    findingUsers: await countEvent(db, "finding_created", days, "user_id"),
    findingActionUsers: Number(findingActionRow?.n ?? 0),
    actionCreatedUsers: await countEvent(db, "action_created", days, "user_id"),
    actionsCreated: await countEvent(db, "action_created", days, "ref_id"),
    actionsCompleted: await countEvent(db, "action_completed", days, "ref_id"),
    actionsVerified: await countEvent(db, "verification_succeeded", days, "ref_id"),
    reauditUsers: await countEvent(db, "reaudit_started", days, "user_id"),
    quotaUsed: await countEvent(db, "quota_used", days),
  };
}

export function computeConversions(w: FunnelWindow): FunnelConversions {
  return {
    auditConversion: ratio(w.auditsCompleted, w.visitors),
    signupConversion: ratio(w.signups, w.auditsCompleted),
    activationConversion: ratio(w.activatedUsers, w.signups),
    paidConversion: ratio(w.paidUsers, w.activatedUsers),
    auditCompletionRate: ratio(w.auditsCompleted, w.auditsStarted),
    firstAuditCompletionRate: ratio(w.usersCompletedAudit, w.usersStartedAudit),
    firstFindingRate: ratio(w.findingUsers, w.activatedUsers),
    findingToActionRate: ratio(w.findingActionUsers, w.findingUsers),
    actionCompletionRate: ratio(w.actionsCompleted, w.actionsCreated),
    actionToVerifiedRate: ratio(w.actionsVerified, w.actionsCreated),
    reauditRate: ratio(w.reauditUsers, w.activatedUsers),
  };
}

// ===== 留存 / 首次价值时间 / 月活（独立口径，不与窗口漏斗混用）=====

export interface TimeToFirstValue {
  /** 窗口内首次激活（activation_completed）且有 signup_completed 的用户数 */
  sampleSize: number;
  /** 注册 → 首次激活的平均秒数（无样本或负值被排除） */
  avgSeconds: number | null;
  /** 中位数秒数（偶数样本取中间两值均值） */
  medianSeconds: number | null;
}

/**
 * Time to First Value：signup_completed.created_at → 用户首次 activation_completed.created_at。
 * 激活值时刻在窗口内取样；注册时刻取该用户最早的 signup_completed（可早于窗口）。
 * 仅统计可追踪账号（排除 guest:/demo-user），异常或缺失样本返回 0/null，绝不制造数值。
 */
export async function getTimeToFirstValue(days: number): Promise<TimeToFirstValue> {
  try {
    const db = await getAdapter();
    const rows = await db.query(
      `WITH signups AS (
         SELECT user_id, MIN(created_at) AS signed_at
         FROM analytics_events
         WHERE event_name = 'signup_completed'
           AND user_id IS NOT NULL AND user_id NOT LIKE 'guest:%' AND user_id <> 'demo-user'
         GROUP BY user_id
       ),
       activations AS (
         SELECT user_id, MIN(created_at) AS activated_at
         FROM analytics_events
         WHERE event_name = 'activation_completed'
           AND user_id IS NOT NULL AND user_id NOT LIKE 'guest:%' AND user_id <> 'demo-user'
           AND created_at >= datetime('now', ?)
         GROUP BY user_id
       )
       SELECT (julianday(a.activated_at) - julianday(s.signed_at)) * 86400 AS secs
       FROM activations a
       JOIN signups s ON s.user_id = a.user_id
       WHERE (julianday(a.activated_at) - julianday(s.signed_at)) >= 0`,
      [`-${days} days`]
    ) as Array<{ secs: number }>;
    const values = rows
      .map((r) => Number(r.secs))
      .filter((n) => Number.isFinite(n) && n >= 0)
      .sort((a, b) => a - b);
    if (values.length === 0) return { sampleSize: 0, avgSeconds: null, medianSeconds: null };
    const avg = values.reduce((s, n) => s + n, 0) / values.length;
    const mid = Math.floor(values.length / 2);
    const median = values.length % 2 === 1 ? values[mid] : (values[mid - 1] + values[mid]) / 2;
    return {
      sampleSize: values.length,
      avgSeconds: Math.round(avg),
      medianSeconds: Math.round(median),
    };
  } catch {
    return { sampleSize: 0, avgSeconds: null, medianSeconds: null };
  }
}

export interface WeeklyReturn {
  /** 前一周（7~14 天前）有任一事件的去重用户数 */
  prevWeekActiveUsers: number;
  /** 其中最近 7 天再次活跃的用户数 */
  returnedUsers: number;
  /** returnedUsers / prevWeekActiveUsers（分母为 0 → null） */
  nextWeekReturnRate: number | null;
}

/** 次周回访：上周活跃用户在本周仍活跃的比例（排除 guest:/demo-user） */
export async function getWeeklyReturn(): Promise<WeeklyReturn> {
  try {
    const db = await getAdapter();
    const row = await db.get(
      `WITH prev AS (
         SELECT DISTINCT user_id FROM analytics_events
         WHERE user_id IS NOT NULL AND user_id NOT LIKE 'guest:%' AND user_id <> 'demo-user'
           AND created_at >= datetime('now', '-14 days')
           AND created_at < datetime('now', '-7 days')
       ),
       recent AS (
         SELECT DISTINCT user_id FROM analytics_events
         WHERE user_id IS NOT NULL AND user_id NOT LIKE 'guest:%' AND user_id <> 'demo-user'
           AND created_at >= datetime('now', '-7 days')
       )
       SELECT COUNT(*) AS prev_users,
              COALESCE(SUM(CASE WHEN r.user_id IS NOT NULL THEN 1 ELSE 0 END), 0) AS returned_users
       FROM prev p LEFT JOIN recent r ON r.user_id = p.user_id`
    ) as { prev_users: number; returned_users: number } | undefined;
    const prev = Number(row?.prev_users ?? 0);
    const returned = Number(row?.returned_users ?? 0);
    return {
      prevWeekActiveUsers: prev,
      returnedUsers: returned,
      nextWeekReturnRate: ratio(returned, prev),
    };
  } catch {
    return { prevWeekActiveUsers: 0, returnedUsers: 0, nextWeekReturnRate: null };
  }
}

/** 月活跃用户：最近 days 天（默认 30）有任一事件的可追踪账号去重数 */
export async function getMonthlyActiveUsers(days = 30): Promise<number> {
  try {
    const db = await getAdapter();
    const row = await db.get(
      `SELECT COUNT(DISTINCT user_id) AS n FROM analytics_events
       WHERE user_id IS NOT NULL AND user_id NOT LIKE 'guest:%' AND user_id <> 'demo-user'
         AND created_at >= datetime('now', ?)`,
      [`-${days} days`]
    ) as { n: number } | undefined;
    return Number(row?.n ?? 0);
  } catch {
    return 0;
  }
}

/** 按来源分组的核心漏斗（来源取各事件写入时的标准化 source） */
export async function getSourceBreakdown(days: number): Promise<SourceRow[]> {
  const db = await getAdapter();
  const since = `-${days} days`;

  const visitors = await db.query(
    `SELECT COALESCE(i.first_touch_source, e.source) AS source,
            COUNT(DISTINCT COALESCE(i.user_id, e.anonymous_id)) AS n
     FROM analytics_events e
     LEFT JOIN analytics_identities i ON i.anonymous_id = e.anonymous_id
     WHERE e.event_name = 'page_view' AND e.created_at >= datetime('now', ?)
     GROUP BY COALESCE(i.first_touch_source, e.source)`,
    [since]
  ) as Array<{ source: string; n: number }>;

  const audits = await db.query(
    `SELECT source, COUNT(DISTINCT ref_id) AS n
     FROM analytics_events
     WHERE event_name IN ('audit_started', 'audit_completed') AND created_at >= datetime('now', ?)
     GROUP BY source`,
    [since]
  ) as Array<{ source: string; n: number }>;

  const signups = await db.query(
    `SELECT source, COUNT(*) AS n
     FROM analytics_events
     WHERE event_name = 'signup_completed' AND created_at >= datetime('now', ?)
     GROUP BY source`,
    [since]
  ) as Array<{ source: string; n: number }>;

  const activated = await db.query(
    `SELECT source, COUNT(DISTINCT user_id) AS n
     FROM analytics_events
     WHERE event_name = 'activation_completed' AND created_at >= datetime('now', ?)
     GROUP BY source`,
    [since]
  ) as Array<{ source: string; n: number }>;

  const paid = await db.query(
    `SELECT source, COUNT(DISTINCT user_id) AS n
     FROM analytics_events
     WHERE event_name = 'payment_completed' AND created_at >= datetime('now', ?)
     GROUP BY source`,
    [since]
  ) as Array<{ source: string; n: number }>;

  const sources = new Set<string>();
  for (const rows of [visitors, audits, signups, activated, paid]) {
    for (const r of rows) sources.add(r.source);
  }

  const pick = (rows: Array<{ source: string; n: number }>, s: string) =>
    Number(rows.find((r) => r.source === s)?.n ?? 0);

  return [...sources]
    .map((source) => ({
      source,
      visitors: pick(visitors, source),
      audits: pick(audits, source),
      signups: pick(signups, source),
      activated: pick(activated, source),
      paid: pick(paid, source),
    }))
    .sort((a, b) => b.visitors - a.visitors || b.audits - a.audits);
}

/** 每日核心漏斗（近 N 天，按 UTC 日分组）—— 供每日推广复盘 */
export interface DailyFunnelRow {
  day: string;
  visitors: number;
  auditsStarted: number;
  auditsCompleted: number;
  signups: number;
  activatedUsers: number;
  returningUsers: number;
  pricingViews: number;
  upgradeStarts: number;
  paidUsers: number;
}

export async function getDailyFunnel(days: number): Promise<DailyFunnelRow[]> {
  const db = await getAdapter();
  const rows = await db.query(
    `SELECT date(created_at) AS day,
       COUNT(DISTINCT CASE WHEN event_name = 'page_view' THEN COALESCE(NULLIF(user_id, ''), anonymous_id) END) AS visitors, -- daily 粒度保留事件口径
       COUNT(DISTINCT CASE WHEN event_name = 'audit_started' THEN ref_id END) AS audits_started,
       COUNT(DISTINCT CASE WHEN event_name = 'audit_completed' THEN ref_id END) AS audits_completed,
       COUNT(CASE WHEN event_name = 'signup_completed' THEN 1 END) AS signups,
       COUNT(DISTINCT CASE WHEN event_name = 'activation_completed' THEN user_id END) AS activated_users,
       COUNT(DISTINCT CASE WHEN event_name = 'returning_user' THEN user_id END) AS returning_users,
       COUNT(CASE WHEN event_name = 'pricing_viewed' THEN 1 END) AS pricing_views,
       COUNT(CASE WHEN event_name = 'upgrade_started' THEN 1 END) AS upgrade_starts,
       COUNT(DISTINCT CASE WHEN event_name = 'payment_completed' THEN user_id END) AS paid_users
     FROM analytics_events
     WHERE created_at >= datetime('now', ?)
     GROUP BY date(created_at)
     ORDER BY day ASC`,
    [`-${days} days`]
  ) as Array<Record<string, unknown>>;

  return rows.map((r) => ({
    day: String(r.day),
    visitors: Number(r.visitors ?? 0),
    auditsStarted: Number(r.audits_started ?? 0),
    auditsCompleted: Number(r.audits_completed ?? 0),
    signups: Number(r.signups ?? 0),
    activatedUsers: Number(r.activated_users ?? 0),
    returningUsers: Number(r.returning_users ?? 0),
    pricingViews: Number(r.pricing_views ?? 0),
    upgradeStarts: Number(r.upgrade_starts ?? 0),
    paidUsers: Number(r.paid_users ?? 0),
  }));
}

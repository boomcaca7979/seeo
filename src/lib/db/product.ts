// ===== R29 第一方产品数据（Turso 业务库）=====
// 两张表：
//   product_events      账号级真实业务事件（服务端权威写入；90 天保留）
//   product_error_events 产品错误事件（仅错误码/类别/模块/请求关联 ID）
//
// 纪律：本模块只负责数据访问；身份、事件白名单、props 清洗在
// `src/lib/analytics/product-events.ts` / `src/lib/observability/errors.ts`。
// 所有查询都必须显式带 user_id 归属条件，绝不跨用户读取。

import { getAdapter } from "./migrations";
import type { DBParam } from "./adapter";

/** 产品事件 90 天原始保留期（日聚合未落库，指标按窗口实时计算） */
export const PRODUCT_EVENT_RETENTION_DAYS = 90;
/** 单次清理的最大删除行数（避免长时间锁表 / 远程超时） */
export const PRODUCT_CLEANUP_BATCH_LIMIT = 500;

export interface InsertProductEventRowInput {
  eventName: string;
  userId: string;
  refId?: string | null;
  props?: string | null;
  /** SQLite UTC "YYYY-MM-DD HH:MM:SS"（仅服务端已知的真实发生时间，如注册时间） */
  createdAt?: string | null;
}

/**
 * 写入一条产品事件；依赖 (event_name, user_id, ref_id) 部分唯一索引去重。
 * 返回是否真正写入（重复、无 ref 去重除外）。不吞异常——调用方策略层必须吞。
 */
export async function insertProductEventRow(input: InsertProductEventRowInput): Promise<boolean> {
  const db = await getAdapter();
  const res = await db.run(
    `INSERT OR IGNORE INTO product_events (event_name, user_id, ref_id, props, created_at)
     VALUES (?, ?, ?, ?, COALESCE(?, datetime('now')))`,
    [input.eventName, input.userId, input.refId ?? null, input.props ?? null, input.createdAt ?? null]
  );
  return Number(res.changes ?? 0) > 0;
}

export async function insertProductErrorEventRow(input: {
  errorCode: string;
  category: string;
  module: string;
  requestId?: string | null;
}): Promise<void> {
  const db = await getAdapter();
  await db.run(
    `INSERT INTO product_error_events (error_code, category, module, request_id)
     VALUES (?, ?, ?, ?)`,
    [input.errorCode, input.category, input.module, input.requestId ?? null]
  );
}

/**
 * 有界清理超过保留期的原始事件与错误事件。
 * 先按 id 子查询限额，再删除；重复调用直到返回 0 即完成积压清理。
 */
export async function cleanupProductTables(
  retentionDays = PRODUCT_EVENT_RETENTION_DAYS,
  limit = PRODUCT_CLEANUP_BATCH_LIMIT
): Promise<{ eventsDeleted: number; errorsDeleted: number; linksDeleted: number }> {
  const db = await getAdapter();
  const days = Math.max(1, Math.trunc(retentionDays));
  const cap = Math.max(1, Math.min(5000, Math.trunc(limit)));
  const eventsRes = await db.run(
    `DELETE FROM product_events WHERE id IN (
       SELECT id FROM product_events
        WHERE created_at < datetime('now', ?)
        ORDER BY id ASC LIMIT ?
     )`,
    [`-${days} days`, cap]
  );
  const errorsRes = await db.run(
    `DELETE FROM product_error_events WHERE id IN (
       SELECT id FROM product_error_events
        WHERE created_at < datetime('now', ?)
        ORDER BY id ASC LIMIT ?
     )`,
    [`-${days} days`, cap]
  );
  const linksRes = await db.run(
    `DELETE FROM product_identity_links WHERE id IN (
       SELECT id FROM product_identity_links
        WHERE linked_at < datetime('now', ?)
        ORDER BY id ASC LIMIT ?
     )`,
    [`-${days} days`, cap]
  );
  return {
    eventsDeleted: Number(eventsRes.changes ?? 0),
    errorsDeleted: Number(errorsRes.changes ?? 0),
    linksDeleted: Number(linksRes.changes ?? 0),
  };
}

/** 账户删除：清除该用户可关联的产品行为事件（错误事件不含用户标识，无需处理） */
export async function deleteProductEventsForUser(userId: string): Promise<number> {
  const db = await getAdapter();
  const res = await db.run(`DELETE FROM product_events WHERE user_id = ?`, [userId]);
  return Number(res.changes ?? 0);
}

/** R31：匿名分析身份 → 账号（Turso 业务身份）的转化关联；仅统计用途，幂等 */
export async function linkAnonymousIdentityRow(anonId: string, userId: string): Promise<boolean> {
  const db = await getAdapter();
  const res = await db.run(
    `INSERT OR IGNORE INTO product_identity_links (anon_id, user_id, linked_at)
     VALUES (?, ?, datetime('now'))`,
    [anonId, userId]
  );
  return Number(res.changes ?? 0) > 0;
}

/**
 * 账户删除：解除该账号的匿名转化关联（不删除匿名访客事件本身——
 * 这些事件以匿名哈希标识保存、不再可直接关联到已删除账号，也不影响其他匿名访客）。
 */
export async function deleteProductIdentityLinksForUser(userId: string): Promise<number> {
  const db = await getAdapter();
  const res = await db.run(`DELETE FROM product_identity_links WHERE user_id = ?`, [userId]);
  return Number(res.changes ?? 0);
}

// ---------- 首次使用引导：真实业务状态 ----------

export interface OnboardingFacts {
  /** 至少一次「成功完成」的审计（排除 failed / 起始页未能解析的不可用结果） */
  hasSuccessfulAudit: boolean;
  /** 至少一次成功审计的报告被用户真实打开过（report_viewed 事件且对应成功审计） */
  hasViewedReport: boolean;
  /** 用户对优先问题做过真实处理动作（处理状态/行动/问题生命周期发生变化） */
  hasActedOnIssue: boolean;
  /** 同一域名完成过至少 2 次成功审计（用于验证改善） */
  hasReaudit: boolean;
  /** 最近一次审计（按 started_at 倒序，含失败/不可用状态，用于给出真实失败原因与重试入口） */
  latestAudit: {
    id: number;
    domain: string;
    status: string;
    error: string | null;
    errorCode: string | null;
    healthScore: number | null;
    startedAt: string;
    finishedAt: string | null;
    depth: string;
  } | null;
  /** 最近一次成功审计（用于直达报告） */
  latestSuccessfulAudit: {
    id: number;
    domain: string;
    healthScore: number | null;
    finishedAt: string | null;
  } | null;
}

const SUCCESS_AUDIT_SQL =
  "a.status IN ('completed', 'completed_with_warnings') AND COALESCE(a.error_code, '') <> 'STARTPAGE_UNPARSED'";

export async function getOnboardingFacts(userId: string): Promise<OnboardingFacts> {
  const db = await getAdapter();
  const latest = (await db.get(
    `SELECT id, domain, status, error, error_code, health_score, started_at, finished_at, depth
       FROM audits WHERE user_id = ?
      ORDER BY COALESCE(finished_at, started_at) DESC, id DESC LIMIT 1`,
    [userId]
  )) as Record<string, unknown> | undefined;

  const latestOk = (await db.get(
    `SELECT a.id AS id, a.domain AS domain, a.health_score AS health_score, a.finished_at AS finished_at
       FROM audits a
      WHERE a.user_id = ? AND ${SUCCESS_AUDIT_SQL}
      ORDER BY COALESCE(a.finished_at, a.started_at) DESC, a.id DESC LIMIT 1`,
    [userId]
  )) as Record<string, unknown> | undefined;

  const viewed = await db.get(
    `SELECT 1 AS ok
       FROM product_events e
       JOIN audits a ON a.user_id = e.user_id AND e.ref_id = ('audit:' || a.id)
      WHERE e.user_id = ? AND e.event_name = 'report_viewed' AND ${SUCCESS_AUDIT_SQL}
      LIMIT 1`,
    [userId]
  );

  const actedResolution = await db.get(
    `SELECT 1 AS ok FROM audit_issue_resolutions
      WHERE user_id = ? AND status <> 'open' LIMIT 1`,
    [userId]
  );
  const actedAction = actedResolution
    ? null
    : await db.get(
        `SELECT 1 AS ok FROM finding_actions
          WHERE user_id = ? AND status <> 'open' LIMIT 1`,
        [userId]
      );
  const actedFinding = actedResolution || actedAction
    ? null
    : await db.get(
        `SELECT 1 AS ok FROM audit_findings
          WHERE user_id = ? AND status IN ('resolved', 'dismissed') LIMIT 1`,
        [userId]
      );

  const reaudit = await db.get(
    `SELECT domain FROM audits a
      WHERE a.user_id = ? AND ${SUCCESS_AUDIT_SQL}
      GROUP BY domain HAVING COUNT(*) >= 2 LIMIT 1`,
    [userId]
  );

  return {
    hasSuccessfulAudit: !!latestOk,
    hasViewedReport: !!viewed,
    hasActedOnIssue: !!(actedResolution || actedAction || actedFinding),
    hasReaudit: !!reaudit,
    latestAudit: latest
      ? {
          id: Number(latest.id),
          domain: String(latest.domain),
          status: String(latest.status),
          error: latest.error == null ? null : String(latest.error),
          errorCode: latest.error_code == null ? null : String(latest.error_code),
          healthScore: latest.health_score == null ? null : Number(latest.health_score),
          startedAt: String(latest.started_at),
          finishedAt: latest.finished_at == null ? null : String(latest.finished_at),
          depth: String(latest.depth ?? "quick"),
        }
      : null,
    latestSuccessfulAudit: latestOk
      ? {
          id: Number(latestOk.id),
          domain: String(latestOk.domain),
          healthScore: latestOk.health_score == null ? null : Number(latestOk.health_score),
          finishedAt: latestOk.finished_at == null ? null : String(latestOk.finished_at),
        }
      : null,
  };
}

/** 该用户是否拥有某条审计（服务端资源归属校验；非本人/不存在一律 false） */
export async function userOwnsAudit(userId: string, auditId: number): Promise<boolean> {
  const db = await getAdapter();
  const row = await db.get(
    `SELECT 1 AS ok FROM audits WHERE id = ? AND user_id = ? LIMIT 1`,
    [auditId, userId]
  );
  return !!row;
}

/** 产品事件只读查询辅助（运营看板/测试注入用） */
export async function queryProductEventRows<T = Record<string, unknown>>(
  sql: string,
  params: DBParam[] = []
): Promise<T[]> {
  const db = await getAdapter();
  return (await db.query(sql, params)) as T[];
}

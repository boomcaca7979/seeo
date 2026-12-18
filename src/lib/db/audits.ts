// ===== 审计领域：audits + audit_issues =====

import { getAdapter } from "./migrations";

export type AuditStatus = "running" | "completed" | "completed_with_warnings" | "failed" | "cancelled";

export interface AuditRow {
  id: number;
  domain: string;
  started_at: string;
  finished_at: string | null;
  pages_crawled: number;
  health_score: number | null;
  status: AuditStatus;
  errors: number;
  warnings: number;
  notices: number;
  comparison: string | null;
  error: string | null;
  depth: "quick" | "full";
  pages_detail: string | null;
  /** Audit Engine V2：引擎版本（如 v2） */
  engine_version: string | null;
  /** Audit Engine V2：规则集版本（如 2.0） */
  rule_set_version: string | null;
  /** Audit Dashboard V2：完整快照 JSON（页面/规则/分数/分类/报告） */
  dashboard_json: string | null;
  /** 核心闭环 v8：归属项目（可选；按 domain 仍可关联） */
  project_id?: number | null;
  /** 成功抓取（HTTP 2xx 且可解析）页面数；NULL = 旧审计未记录 */
  pages_ok?: number | null;
  /** 抓取失败（超时/网络/非 2xx/无法解析）页面数；NULL = 旧审计未记录 */
  pages_failed?: number | null;
  /** 扫描范围说明（如 quick/homepage-only、full/max-pages） */
  scan_scope?: string | null;
  /** 数据来源（如 live-crawl / legacy） */
  data_source?: string | null;
  /** 机器可读错误码（如 STARTPAGE_UNPARSED / RUN_FAILED） */
  error_code?: string | null;
}

export interface AuditIssueRow {
  id: number;
  audit_id: number;
  type: string;
  severity: "error" | "warning" | "notice";
  url: string;
  detail: string;
  suggestion: string | null;
}

export async function createAudit(userId: string, domain: string, depth: "quick" | "full" = "quick", projectId?: number | null): Promise<AuditRow> {
  const db = await getAdapter();
  const info = await db.run(`
    INSERT INTO audits (domain, status, depth, user_id, project_id, scan_scope, data_source) VALUES (?, 'running', ?, ?, ?, ?, 'live-crawl')
  `, [domain, depth, userId, projectId ?? null, depth === "full" ? "full:bfs" : "quick:homepage"]);
  const row = await db.get(`SELECT * FROM audits WHERE id = ?`, [info.lastInsertRowid]) as Record<string, unknown>;
  return rowToAudit(row);
}

function rowToAudit(row: Record<string, unknown>): AuditRow {
  return {
    id: Number(row.id),
    domain: String(row.domain),
    started_at: String(row.started_at),
    finished_at: row.finished_at ? String(row.finished_at) : null,
    pages_crawled: Number(row.pages_crawled),
    health_score: row.health_score === null ? null : Number(row.health_score),
    status: String(row.status) as AuditRow["status"],
    errors: Number(row.errors),
    warnings: Number(row.warnings),
    notices: Number(row.notices),
    comparison: row.comparison ? String(row.comparison) : null,
    error: row.error ? String(row.error) : null,
    depth: (row.depth === "full" ? "full" : "quick"),
    pages_detail: row.pages_detail ? String(row.pages_detail) : null,
    engine_version: row.engine_version ? String(row.engine_version) : null,
    rule_set_version: row.rule_set_version ? String(row.rule_set_version) : null,
    dashboard_json: row.dashboard_json ? String(row.dashboard_json) : null,
    project_id: row.project_id === null || row.project_id === undefined ? null : Number(row.project_id),
    pages_ok: row.pages_ok === null || row.pages_ok === undefined ? null : Number(row.pages_ok),
    pages_failed: row.pages_failed === null || row.pages_failed === undefined ? null : Number(row.pages_failed),
    scan_scope: row.scan_scope ? String(row.scan_scope) : null,
    data_source: row.data_source ? String(row.data_source) : null,
    error_code: row.error_code ? String(row.error_code) : null,
  };
}

export async function updateAuditProgress(userId: string, id: number, pagesCrawled: number): Promise<void> {
  const db = await getAdapter();
  await db.run(`UPDATE audits SET pages_crawled = ? WHERE id = ? AND user_id = ?`, [pagesCrawled, id, userId]);
}

export async function finishAudit(
  userId: string,
  id: number,
  params: {
    health_score: number;
    errors: number;
    warnings: number;
    notices: number;
    status?: "completed" | "completed_with_warnings" | "failed" | "cancelled";
    comparison?: string | null;
    error?: string | null;
    pages_detail?: string | null;
    /** Audit Engine V2 版本号（写库，供历史解释） */
    engine_version?: string | null;
    rule_set_version?: string | null;
    /** Audit Dashboard V2 完整快照 JSON */
    dashboard_json?: string | null;
    pages_ok?: number | null;
    pages_failed?: number | null;
    scan_scope?: string | null;
    data_source?: string | null;
    error_code?: string | null;
  }
): Promise<void> {
  const db = await getAdapter();
  const finalStatus = params.status ?? "completed";
  // WHERE 含 status = 'running'：runAudit 收尾时 audit 必为 running（不受影响）；
  // reapStaleRunningAudit 回收时只覆盖仍 running 的行，已 completed 的不会被误改为 failed。
  const res = await db.run(`
    UPDATE audits
    SET health_score = ?, errors = ?, warnings = ?, notices = ?, status = ?, finished_at = datetime('now'),
        comparison = COALESCE(?, comparison),
        error = COALESCE(?, error),
        pages_detail = COALESCE(?, pages_detail),
        engine_version = COALESCE(?, engine_version),
        rule_set_version = COALESCE(?, rule_set_version),
        dashboard_json = COALESCE(?, dashboard_json),
        pages_ok = COALESCE(?, pages_ok),
        pages_failed = COALESCE(?, pages_failed),
        scan_scope = COALESCE(?, scan_scope),
        data_source = COALESCE(?, data_source),
        error_code = COALESCE(?, error_code)
    WHERE id = ? AND user_id = ? AND status = 'running'
  `, [
    params.health_score,
    params.errors,
    params.warnings,
    params.notices,
    finalStatus,
    params.comparison ?? null,
    params.error ?? null,
    params.pages_detail ?? null,
    params.engine_version ?? null,
    params.rule_set_version ?? null,
    params.dashboard_json ?? null,
    params.pages_ok ?? null,
    params.pages_failed ?? null,
    params.scan_scope ?? null,
    params.data_source ?? null,
    params.error_code ?? null,
    id,
    userId
  ]);

  // Analytics（B 阶段）：注册用户首次拥有已完成的审计 → activation_completed。
  // 仅在本次确实完成（UPDATE 命中）时判定；guest/demo 不计入，同一用户只记一次。
  // 失败不影响业务。
  if ((finalStatus === "completed" || finalStatus === "completed_with_warnings") && Number(res.changes ?? 0) > 0) {
    try {
      const { trackActivationIfFirst } = await import("@/lib/analytics/server");
      await trackActivationIfFirst(userId);
    } catch {
      // analytics 失败不阻断审计收尾
    }
  }
}

export async function getAuditById(userId: string, id: number): Promise<AuditRow | null> {
  const db = await getAdapter();
  const row = await db.get(`SELECT * FROM audits WHERE id = ? AND user_id = ?`, [id, userId]) as Record<string, unknown> | undefined;
  return row ? rowToAudit(row) : null;
}

export async function getLatestAudit(userId: string, domain: string): Promise<AuditRow | null> {
  const db = await getAdapter();
  const row = await db.get(`
    SELECT * FROM audits WHERE domain = ? AND user_id = ? ORDER BY started_at DESC LIMIT 1
  `, [domain, userId]) as Record<string, unknown> | undefined;
  return row ? rowToAudit(row) : null;
}

/**
 * 某域名最近一次已完成审计（忽略 running / failed）。
 * 用于「问题处理状态」「基线捕获」等需要真实完成快照的场景 —— 新审计运行中时
 * 仍应基于上一份已完成审计校验，而不是因最新行是 running 就判定不存在。
 */
export async function getLatestCompletedAudit(userId: string, domain: string): Promise<AuditRow | null> {
  const db = await getAdapter();
  const row = await db.get(`
    SELECT * FROM audits
    WHERE domain = ? AND user_id = ? AND status IN ('completed', 'completed_with_warnings')
    ORDER BY started_at DESC, id DESC LIMIT 1
  `, [domain, userId]) as Record<string, unknown> | undefined;
  return row ? rowToAudit(row) : null;
}

/**
 * 若最近一次审计仍为 running 且已超过阈值，标记为 failed。
 *
 * 背景：/api/audit/start 用 after() 异步执行 runAudit。runAudit 内部总会调用
 * finishAudit(completed|failed) 收尾，但当 Vercel 在响应后回收函数实例（如套餐
 * maxDuration 限制）时，after() 可能根本未执行，导致审计行永久停留在 running。
 * 这会让前端在重新进入 /app/audit 时一直显示“审计进行中”，且 start 的 running
 * 拦截（409）阻止用户重跑——表现为“审计结果跨页面丢失”。
 *
 * 阈值 15 分钟：quick 审计 3-5s、full 审计 <3min，前端轮询窗口 5min，15min 远超
 * 这些，不会误杀仍在真实运行的审计；即便误杀，后续 finishAudit 仍会覆盖。
 */
const STALE_RUNNING_MS = 15 * 60 * 1000;

export async function reapStaleRunningAudit(userId: string, domain: string): Promise<AuditRow | null> {
  const latest = await getLatestAudit(userId, domain);
  if (!latest || latest.status !== "running") return latest;
  const startedAt = new Date(
    latest.started_at.endsWith("Z") ? latest.started_at : latest.started_at + "Z"
  ).getTime();
  if (Number.isNaN(startedAt)) return latest;
  if (Date.now() - startedAt < STALE_RUNNING_MS) return latest;
  await finishAudit(userId, latest.id, {
    health_score: 0,
    errors: 0,
    warnings: 0,
    notices: 0,
    status: "failed",
    error: "审计超时未完成（后台任务可能被服务器回收，请重新运行）",
    error_code: "AUDIT_TIMEOUT",
  });
  // 仅在真正回收时重读一次：内存中的 latest 已过期（status 仍 running），
  // 返回值必须与库内最终状态一致（2026-10 性能修复：调用方直接复用本返回值，
  // 不再对同一行重复调 getLatestAudit）。
  return getLatestAudit(userId, domain);
}

/** 获取某域名在指定 auditId 之前最近一次审计 */
export async function getPreviousAudit(userId: string, domain: string, currentAuditId: number): Promise<AuditRow | null> {
  const db = await getAdapter();
  const row = await db.get(`
    SELECT * FROM audits WHERE domain = ? AND id < ? AND user_id = ? ORDER BY started_at DESC LIMIT 1
  `, [domain, currentAuditId, userId]) as Record<string, unknown> | undefined;
  return row ? rowToAudit(row) : null;
}

export async function addAuditIssue(userId: string, params: {
  audit_id: number;
  type: string;
  severity: "error" | "warning" | "notice";
  url: string;
  detail: string;
  suggestion?: string | null;
}): Promise<void> {
  const db = await getAdapter();
  await db.run(`
    INSERT INTO audit_issues (audit_id, type, severity, url, detail, suggestion, user_id)
    VALUES (@audit_id, @type, @severity, @url, @detail, @suggestion, @user_id)
  `, [{ ...params, suggestion: params.suggestion ?? null, user_id: userId }]);
}

export async function getAuditIssues(userId: string, auditId: number): Promise<AuditIssueRow[]> {
  const db = await getAdapter();
  const rows = await db.query(`
    SELECT * FROM audit_issues WHERE audit_id = ? AND user_id = ? ORDER BY
      CASE severity WHEN 'error' THEN 0 WHEN 'warning' THEN 1 ELSE 2 END,
      type
  `, [auditId, userId]) as Record<string, unknown>[];
  return rows.map((r) => ({
    id: Number(r.id),
    audit_id: Number(r.audit_id),
    type: String(r.type),
    severity: String(r.severity) as AuditIssueRow["severity"],
    url: String(r.url),
    detail: String(r.detail),
    suggestion: r.suggestion ? String(r.suggestion) : null,
  }));
}

/** 获取某域名最近 N 次审计摘要（含 comparison JSON） */
export async function getAuditHistory(userId: string, domain: string, limit = 10): Promise<AuditRow[]> {
  const db = await getAdapter();
  const rows = await db.query(`
    SELECT * FROM audits WHERE domain = ? AND status IN ('completed', 'completed_with_warnings') AND user_id = ?
    ORDER BY started_at DESC LIMIT ?
  `, [domain, userId, limit]) as Record<string, unknown>[];
  return rows.map(rowToAudit);
}

/** 全局最近一次审计（不限域名） */
export async function getGlobalLatestAudit(userId: string): Promise<AuditRow | null> {
  const db = await getAdapter();
  const row = await db.get(`
    SELECT * FROM audits WHERE user_id = ? ORDER BY started_at DESC LIMIT 1
  `, [userId]) as Record<string, unknown> | undefined;
  return row ? rowToAudit(row) : null;
}

/** 获取某时间点之后的审计记录 */
export async function getAuditsSince(userId: string, sinceISO: string): Promise<AuditRow[]> {
  const db = await getAdapter();
  const sinceDate = sinceISO.slice(0, 10);
  const rows = await db.query(`
    SELECT * FROM audits WHERE date(started_at) >= ? AND user_id = ? ORDER BY started_at ASC
  `, [sinceDate, userId]) as Record<string, unknown>[];
  return rows.map(rowToAudit);
}

/**
 * 认领访客审计（H-7 加固）：登录/注册成功后，把**当前浏览器访客会话**
 * （guest:{token}，HttpOnly Cookie 由服务端签发）近 24h 内创建的审计记录
 * （及关联问题清单 / Finding 等）转移到当前账号。
 *
 * 安全边界：
 *   - 只接受服务端签发的 guest:<token> 归属键；匿名占位/非 guest 标识直接拒绝；
 *   - 只迁移仍属于该访客会话、近 24h、可选按规范化域名精确匹配的记录；
 *   - 不触碰其他访客会话、其他用户或超过 24h 的记录；
 *   - 认领后若当前用户名下存在同域名项目，自动关联 project_id（项目归属当前用户、
 *     域名与审计一致）；本项目归属由 (user_id, domain) 查询保证，不信任客户端；
 *   - 幂等：重复认领时已迁移记录不再匹配 guest 归属，返回 moved=0。
 * @returns 转移的审计记录条数
 */
export async function claimGuestAudits(guestUserId: string, userId: string, domain?: string): Promise<number> {
  // 仅允许迁移真实访客会话（随机令牌）；匿名占位或其他身份一律不迁移
  if (!/^guest:[a-f0-9]{32,64}$/i.test(guestUserId)) return 0;
  const normalizedDomain = domain?.trim().toLowerCase().replace(/^https?:\/\//i, "").replace(/\/.*$/, "") || undefined;

  const db = await getAdapter();
  const cutoff = new Date(Date.now() - 24 * 60 * 60 * 1000)
    .toISOString()
    .slice(0, 19)
    .replace("T", " ");
  // started_at 为 SQLite datetime('now')（UTC "YYYY-MM-DD HH:MM:SS"），cutoff 同格式
  const domainFilter = normalizedDomain ? " AND domain = ?" : "";
  const domainArgs = normalizedDomain ? [normalizedDomain] : [];

  // 1) 锁定本次可迁移的审计行（先查 id，后续所有同步只作用于这些行）
  //    项目归属校验：若审计已关联 project_id，该项目必须属于当前用户且域名一致；
  //    无法核实（含读取失败）的一律不迁移（fail-closed）。
  let rawCandidates: Array<{ id: number; domain: string; project_id: number | null }>;
  try {
    const rows = (await db.query(
      `SELECT id, domain, project_id FROM audits WHERE user_id = ? AND started_at >= ?${domainFilter}`,
      [guestUserId, cutoff, ...domainArgs]
    )) as Array<{ id: number; domain: string; project_id: number | null }>;
    rawCandidates = rows.map((r) => ({
      id: Number(r.id),
      domain: String(r.domain),
      project_id: r.project_id === null || r.project_id === undefined ? null : Number(r.project_id),
    }));
  } catch {
    // 旧库/最小测试表无 project_id 列：按无项目关联处理
    const rows = (await db.query(
      `SELECT id, domain FROM audits WHERE user_id = ? AND started_at >= ?${domainFilter}`,
      [guestUserId, cutoff, ...domainArgs]
    )) as Array<{ id: number; domain: string }>;
    rawCandidates = rows.map((r) => ({ id: Number(r.id), domain: String(r.domain), project_id: null }));
  }

  const candidates: typeof rawCandidates = [];
  const linked = rawCandidates.filter((r) => r.project_id !== null);
  let ownedProjects = new Map<number, string>();
  if (linked.length > 0) {
    const projectIds = Array.from(new Set(linked.map((r) => r.project_id as number)));
    try {
      const placeholdersP = projectIds.map(() => "?").join(", ");
      const rows = (await db.query(
        `SELECT id, domain FROM projects WHERE user_id = ? AND id IN (${placeholdersP})`,
        [userId, ...projectIds]
      )) as Array<{ id: number; domain: string }>;
      ownedProjects = new Map(rows.map((p) => [Number(p.id), String(p.domain).toLowerCase()]));
    } catch {
      ownedProjects = new Map();
    }
  }
  for (const row of rawCandidates) {
    if (row.project_id === null) {
      candidates.push(row);
      continue;
    }
    const ownedDomain = ownedProjects.get(row.project_id);
    if (ownedDomain && ownedDomain === row.domain.toLowerCase()) {
      candidates.push(row);
    }
    // 关联项目不属于当前用户 / 域名不一致 / 无法核实：不迁移
  }
  const ids = candidates.map((r) => r.id).filter((n) => Number.isInteger(n) && n > 0);
  if (ids.length === 0) return 0;
  const placeholders = ids.map(() => "?").join(", ");

  // 2) 关联问题清单随审计行一起迁移
  await db.run(
    `UPDATE audit_issues SET user_id = ? WHERE user_id = ? AND audit_id IN (${placeholders})`,
    [userId, guestUserId, ...ids]
  );

  // 3) 迁移审计行（条件中再次校验归属，防并发/重复认领）
  const res = await db.run(
    `UPDATE audits SET user_id = ? WHERE user_id = ? AND id IN (${placeholders})`,
    [userId, guestUserId, ...ids]
  );
  const moved = Number(res.changes ?? 0);
  if (moved === 0) return 0;

  // 4) 同域名项目归属当前用户 → 自动关联 project_id（失败不影响认领结果；
  //    最小测试库/旧库可能无 projects 表或 project_id 列）
  try {
    await db.run(
      `UPDATE audits
       SET project_id = (
         SELECT p.id FROM projects p WHERE p.user_id = audits.user_id AND p.domain = audits.domain LIMIT 1
       )
       WHERE id IN (${placeholders}) AND user_id = ? AND project_id IS NULL`,
      [...ids, userId]
    );
  } catch {
    // 无 project_id 列 / 无 projects 表：跳过自动关联
  }

  // 5) 核心闭环 v8：同步认领 Finding / 验证记录 / Finding 行动 / 问题状态（仅当表存在时）
  for (const table of [
    "audit_findings",
    "audit_finding_events",
    "audit_verifications",
    "finding_actions",
    "audit_issue_resolutions",
  ]) {
    try {
      await db.run(
        `UPDATE ${table} SET user_id = ? WHERE user_id = ?${domainFilter}`,
        normalizedDomain ? [userId, guestUserId, normalizedDomain] : [userId, guestUserId]
      );
    } catch {
      // 表缺失（旧库/最小测试表）不应阻断审计认领
    }
  }
  return moved;
}

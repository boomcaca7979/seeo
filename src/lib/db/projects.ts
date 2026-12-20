// ===== 项目领域：projects + competitors + 项目指标辅助 =====

import { getAdapter } from "./migrations";

// ---------- projects ----------

export interface ProjectRow {
  id: number;
  name: string;
  domain: string;
  created_at: string;
}

/**
 * 项目 + 指标（列表/工作台用）。
 * id 统一为 string：
 *   - 鉴权模式：Supabase projects.id（UUID，原样保留）
 *   - 演示模式：SQLite INTEGER id 转字符串
 * 保证 列表 key / 详情页 URL / DELETE API 全链路使用真实 ID。
 */
export interface ProjectWithMetrics extends Omit<ProjectRow, "id"> {
  id: string;
  trackedKeywordCount: number;
  healthScore: number | null;
  lastAuditTime: string | null;
  rankUp7d: number;
  rankDown7d: number;
  alertCount: number;
}

/** 指标构建入参：id 为 string（SQLite 整数或 Supabase UUID） */
export type ProjectWithMetricsInput = Omit<ProjectRow, "id"> & { id: string };

function rowToProject(row: Record<string, unknown>): ProjectRow {
  return {
    id: Number(row.id),
    name: String(row.name),
    domain: String(row.domain),
    created_at: String(row.created_at),
  };
}

export async function listProjects(userId: string): Promise<ProjectRow[]> {
  const db = await getAdapter();
  const rows = await db.query(`SELECT * FROM projects WHERE user_id = ? ORDER BY created_at ASC`, [userId]) as Record<string, unknown>[];
  return rows.map(rowToProject);
}

export async function addProject(userId: string, name: string, domain: string): Promise<ProjectRow> {
  const db = await getAdapter();
  const info = await db.run(`INSERT INTO projects (name, domain, user_id) VALUES (?, ?, ?)`, [name, domain, userId]);
  const row = await db.get(`SELECT * FROM projects WHERE id = ?`, [info.lastInsertRowid]) as Record<string, unknown>;
  return rowToProject(row);
}

/** 重命名项目（必须同时命中 id 与 user_id，归属不成立返回 false） */
export async function renameProject(userId: string, id: number, name: string): Promise<boolean> {
  const db = await getAdapter();
  const info = await db.run(`UPDATE projects SET name = ? WHERE id = ? AND user_id = ?`, [name, id, userId]);
  return info.changes > 0;
}

export async function removeProject(userId: string, id: number): Promise<boolean> {
  const db = await getAdapter();

  // 先确认项目存在并取 domain（用于按 domain 关联的表）
  const project = await db.get(`SELECT domain FROM projects WHERE id = ? AND user_id = ?`, [id, userId]) as
    | { domain: string }
    | undefined;
  if (!project) return false;
  const domain = project.domain;

  // 1. 获取该项目 domain 下的所有关键词 ID
  const keywords = await db.query(
    `SELECT id FROM tracked_keywords WHERE domain = ? AND user_id = ?`,
    [domain, userId]
  ) as Array<{ id: number }>;
  const keywordIds = keywords.map((k) => k.id);

  // 2. 删除关键词关联数据（rank_history / competitor_ranks / keyword_group_members）
  if (keywordIds.length > 0) {
    const placeholders = keywordIds.map(() => "?").join(",");
    await db.run(
      `DELETE FROM rank_history WHERE keyword_id IN (${placeholders}) AND user_id = ?`,
      [...keywordIds, userId]
    );
    await db.run(
      `DELETE FROM competitor_ranks WHERE keyword_id IN (${placeholders}) AND user_id = ?`,
      [...keywordIds, userId]
    );
    await db.run(
      `DELETE FROM keyword_group_members WHERE keyword_id IN (${placeholders}) AND user_id = ?`,
      [...keywordIds, userId]
    );
  }

  // 3. 删除竞品及其排名（competitors.project_id 直接关联）
  await db.run(
    `DELETE FROM competitor_ranks WHERE competitor_id IN (SELECT id FROM competitors WHERE project_id = ? AND user_id = ?) AND user_id = ?`,
    [id, userId, userId]
  );
  await db.run(`DELETE FROM competitors WHERE project_id = ? AND user_id = ?`, [id, userId]);

  // 4. 删除审计及其问题（audits 按 domain 关联）
  await db.run(
    `DELETE FROM audit_issues WHERE audit_id IN (SELECT id FROM audits WHERE domain = ? AND user_id = ?) AND user_id = ?`,
    [domain, userId, userId]
  );
  await db.run(`DELETE FROM audits WHERE domain = ? AND user_id = ?`, [domain, userId]);

  // 5. 删除内容检查（content_checks 按 url LIKE domain% 关联）
  await db.run(`DELETE FROM content_checks WHERE url LIKE ? AND user_id = ?`, [`${domain}%`, userId]);

  // 6. 删除告警（alerts 按 domain 关联）
  await db.run(`DELETE FROM alerts WHERE domain = ? AND user_id = ?`, [domain, userId]);

  // 7. 删除报告（reports.project_id 直接关联）
  await db.run(`DELETE FROM reports WHERE project_id = ? AND user_id = ?`, [id, userId]);

  // 8. 删除追踪关键词
  await db.run(`DELETE FROM tracked_keywords WHERE domain = ? AND user_id = ?`, [domain, userId]);

  // 8b. 核心产品闭环 v8：清理 Finding / 验证 / Finding 行动 / 规则级处理状态 / 观测 / 机会与执行 / 站点扫描
  const cleanup: Array<[string, unknown[]]> = [
    [`DELETE FROM audit_finding_events WHERE finding_id IN (SELECT id FROM audit_findings WHERE domain = ? AND user_id = ?)`, [domain, userId]],
    [`DELETE FROM audit_findings WHERE domain = ? AND user_id = ?`, [domain, userId]],
    [`DELETE FROM audit_verifications WHERE domain = ? AND user_id = ?`, [domain, userId]],
    [`DELETE FROM finding_actions WHERE domain = ? AND user_id = ?`, [domain, userId]],
    [`DELETE FROM audit_issue_resolutions WHERE domain = ? AND user_id = ?`, [domain, userId]],
    [`DELETE FROM task_observations WHERE domain = ? AND user_id = ?`, [domain, userId]],
    [`DELETE FROM seo_actions WHERE user_id = ? AND (project_id = ? OR opportunity_id IN (SELECT id FROM seo_opportunities WHERE project_id = ? AND user_id = ?))`, [userId, id, id, userId]],
    [`DELETE FROM seo_opportunities WHERE project_id = ? AND user_id = ?`, [id, userId]],
    [`DELETE FROM site_content_pages WHERE scan_id IN (SELECT id FROM site_scans WHERE domain = ? AND user_id = ?)`, [domain, userId]],
    [`DELETE FROM site_scans WHERE domain = ? AND user_id = ?`, [domain, userId]],
  ];
  for (const [sql, params] of cleanup) {
    try {
      await db.run(sql, params as Array<string | number | null>);
    } catch {
      // 旧库可能缺表：忽略单表清理失败，不阻断项目删除
    }
  }

  // 9. 删除项目本身
  await db.run(`DELETE FROM projects WHERE id = ? AND user_id = ?`, [id, userId]);

  return true;
}

export async function getProjectById(userId: string, id: number): Promise<ProjectRow | null> {
  const db = await getAdapter();
  const row = await db.get(`SELECT * FROM projects WHERE id = ? AND user_id = ?`, [id, userId]) as Record<string, unknown> | undefined;
  return row ? rowToProject(row) : null;
}

export async function getProjectByDomain(userId: string, domain: string): Promise<ProjectRow | null> {
  const db = await getAdapter();
  const row = await db.get(`SELECT * FROM projects WHERE domain = ? AND user_id = ?`, [domain, userId]) as Record<string, unknown> | undefined;
  return row ? rowToProject(row) : null;
}

// ---------- 项目指标辅助查询 ----------

export async function countTrackedKeywordsByDomain(userId: string, domain: string): Promise<number> {
  const db = await getAdapter();
  const row = await db.get(`SELECT COUNT(*) AS c FROM tracked_keywords WHERE domain = ? AND user_id = ?`, [domain, userId]) as { c: number };
  return row.c;
}

/** 获取某域名下追踪关键词近 7 天排名升降数 */
export async function getRankStats7d(userId: string, domain: string): Promise<{ up: number; down: number }> {
  const db = await getAdapter();
  const rows = await db.query(`
    SELECT
      today.position AS today_pos,
      past.position AS past_pos
    FROM tracked_keywords tk
    LEFT JOIN rank_history today
      ON today.keyword_id = tk.id AND today.date = date('now', 'localtime')
    LEFT JOIN rank_history past
      ON past.keyword_id = tk.id AND past.date = date('now', 'localtime', '-7 day')
    WHERE tk.domain = ? AND tk.user_id = ?
  `, [domain, userId]) as Record<string, unknown>[];

  let up = 0;
  let down = 0;
  for (const r of rows) {
    const todayPos = r.today_pos === null || r.today_pos === undefined ? null : Number(r.today_pos);
    const pastPos = r.past_pos === null || r.past_pos === undefined ? null : Number(r.past_pos);
    if (todayPos !== null && pastPos !== null) {
      if (todayPos < pastPos) up++;
      else if (todayPos > pastPos) down++;
    }
  }
  return { up, down };
}

/**
 * 批量构建项目指标（核心辅助函数）。
 * 用 4 次批量查询替代 4N 次循环查询，避免 N+1 问题；四次查询只依赖
 * userId + domains，相互独立 → 并行执行（2026-10 性能修复：远端 Turso 下
 * 把 4 次串行网络往返压缩为一层；本地 file: 驱动天然串行，无行为差异）。
 * - 批量统计 tracked_keywords
 * - 批量取最新 audit（MAX(id)）
 * - 批量计算近 7 天排名升降数
 * - 批量统计未读 alerts
 */
async function buildProjectsWithMetricsBase(
  userId: string,
  projects: ProjectWithMetricsInput[]
): Promise<ProjectWithMetrics[]> {
  if (projects.length === 0) return [];
  const db = await getAdapter();

  const domains = projects.map((p) => p.domain);
  const placeholders = domains.map(() => "?").join(",");

  const [keywordRows, auditRows, rankRows, alertRows] = await Promise.all([
    // 1. 批量获取关键词计数
    db.query(
      `SELECT domain, COUNT(*) AS c FROM tracked_keywords WHERE domain IN (${placeholders}) AND user_id = ? GROUP BY domain`,
      [...domains, userId]
    ) as Promise<Array<{ domain: string; c: number }>>,

    // 2. 批量获取每个 domain 的最新审计（MAX(id) 等价于 ORDER BY started_at DESC LIMIT 1）
    db.query(
      `SELECT domain, health_score, started_at, finished_at
       FROM audits
       WHERE domain IN (${placeholders}) AND user_id = ?
         AND id IN (SELECT MAX(id) FROM audits a2 GROUP BY a2.domain)`,
      [...domains, userId]
    ) as Promise<Array<{
        domain: string;
        health_score: number | null;
        started_at: string;
        finished_at: string | null;
      }>>,

    // 3. 批量获取每个 domain 近 7 天排名升降数（today vs 7-day-ago）
    db.query(
      `SELECT tk.domain,
         SUM(CASE WHEN today.position IS NOT NULL AND past.position IS NOT NULL
                   AND today.position < past.position THEN 1 ELSE 0 END) AS up,
         SUM(CASE WHEN today.position IS NOT NULL AND past.position IS NOT NULL
                   AND today.position > past.position THEN 1 ELSE 0 END) AS down
       FROM tracked_keywords tk
       LEFT JOIN rank_history today
         ON today.keyword_id = tk.id AND today.date = date('now', 'localtime')
       LEFT JOIN rank_history past
         ON past.keyword_id = tk.id AND past.date = date('now', 'localtime', '-7 day')
       WHERE tk.domain IN (${placeholders}) AND tk.user_id = ?
       GROUP BY tk.domain`,
      [...domains, userId]
    ) as Promise<Array<{ domain: string; up: number | null; down: number | null }>>,

    // 4. 批量获取每个 domain 未读预警数
    db.query(
      `SELECT domain, COUNT(*) AS c FROM alerts WHERE read = 0 AND domain IN (${placeholders}) AND user_id = ? GROUP BY domain`,
      [...domains, userId]
    ) as Promise<Array<{ domain: string; c: number }>>,
  ]);

  const keywordMap = new Map<string, number>();
  for (const r of keywordRows) keywordMap.set(r.domain, Number(r.c));

  const auditMap = new Map<string, { healthScore: number | null; lastTime: string }>();
  for (const r of auditRows) {
    auditMap.set(r.domain, {
      healthScore: r.health_score === null || r.health_score === undefined ? null : Number(r.health_score),
      lastTime: r.finished_at ?? r.started_at,
    });
  }

  const rankMap = new Map<string, { up: number; down: number }>();
  for (const r of rankRows) {
    rankMap.set(r.domain, {
      up: Number(r.up ?? 0),
      down: Number(r.down ?? 0),
    });
  }

  const alertMap = new Map<string, number>();
  for (const r of alertRows) alertMap.set(r.domain, Number(r.c));

  return projects.map((p) => {
    const audit = auditMap.get(p.domain);
    const rank = rankMap.get(p.domain);
    return {
      ...p,
      trackedKeywordCount: keywordMap.get(p.domain) ?? 0,
      healthScore: audit?.healthScore ?? null,
      lastAuditTime: audit?.lastTime ?? null,
      rankUp7d: rank?.up ?? 0,
      rankDown7d: rank?.down ?? 0,
      alertCount: alertMap.get(p.domain) ?? 0,
    };
  });
}

/** 获取所有项目及其指标（一次调用，工作台用）。
 *  查询次数固定 5 次（1 次取项目 + 4 次批量指标），与项目数无关。 */
export async function listProjectsWithMetrics(userId: string): Promise<ProjectWithMetrics[]> {
  const projects = await listProjects(userId);
  // SQLite INTEGER id → string，统一 ProjectWithMetrics.id 类型
  return buildProjectsWithMetricsBase(
    userId,
    projects.map((p) => ({ ...p, id: String(p.id) }))
  );
}

/**
 * 获取指定用户有权限的项目及其指标（启用鉴权时用）。
 * 通过 Supabase 的 projects 表（RLS 自动按 user_id 过滤）查询项目，
 * 再用 domain 关联本地 SQLite/Turso 获取指标（审计/排名/告警）。
 *
 * 注意：Supabase projects.id 是 UUID 字符串，原样保留到返回值，
 * 供项目列表 key / 详情页 URL / DELETE API 使用。
 * 同样使用批量查询避免 N+1（4N → 4 次）。
 */
export async function listProjectsWithMetricsForUser(
  userId: string,
  supabaseProjects: Array<{ id: string; name: string; domain: string; created_at: string }>
): Promise<ProjectWithMetrics[]> {
  return buildProjectsWithMetricsBase(userId, supabaseProjects);
}

/**
 * 单个项目 + 指标（项目详情页用）。
 * 与列表共用同一次批量构建，口径完全一致（不会出现"列表 78、详情 80"）。
 * id 传前端使用的项目 id（鉴权模式 Supabase UUID / 演示模式整数字符串）。
 */
export async function getProjectWithMetrics(
  userId: string,
  project: ProjectWithMetricsInput
): Promise<ProjectWithMetrics> {
  const rows = await buildProjectsWithMetricsBase(userId, [project]);
  return rows[0];
}

// ---------- competitors ----------

export interface Competitor {
  id: number;
  project_id: number;
  domain: string;
  name: string | null;
  created_at: string;
}

export interface CompetitorRank {
  id: number;
  competitor_id: number;
  keyword_id: number;
  rank: number | null;
  target_url: string | null;
  checked_at: string;
}

export interface CompetitorRankLatest {
  competitor_id: number;
  domain: string;
  rank: number | null;
  target_url: string | null;
  checked_at: string;
}

function rowToCompetitor(row: Record<string, unknown>): Competitor {
  return {
    id: Number(row.id),
    project_id: Number(row.project_id),
    domain: String(row.domain),
    name: row.name ? String(row.name) : null,
    created_at: String(row.created_at),
  };
}

export async function createCompetitor(userId: string, params: {
  project_id: number;
  domain: string;
  name?: string | null;
}): Promise<Competitor> {
  const db = await getAdapter();
  const info = await db.run(`
    INSERT INTO competitors (project_id, domain, name, user_id)
    VALUES (@project_id, @domain, @name, @user_id)
  `, [{
    project_id: params.project_id,
    domain: params.domain,
    name: params.name ?? null,
    user_id: userId,
  }]);
  const row = await db.get(`SELECT * FROM competitors WHERE id = ?`, [info.lastInsertRowid]) as Record<string, unknown>;
  return rowToCompetitor(row);
}

export async function listCompetitors(userId: string, projectId: number): Promise<Competitor[]> {
  const db = await getAdapter();
  const rows = await db.query(`
    SELECT * FROM competitors WHERE project_id = ? AND user_id = ? ORDER BY created_at ASC
  `, [projectId, userId]) as Record<string, unknown>[];
  return rows.map(rowToCompetitor);
}

/** 统计某项目下竞品数量（P3.5：套餐上限校验） */
export async function countCompetitors(userId: string, projectId: number): Promise<number> {
  const db = await getAdapter();
  const row = await db.get(
    `SELECT COUNT(*) AS c FROM competitors WHERE project_id = ? AND user_id = ?`,
    [projectId, userId]
  ) as { c: number };
  return row.c;
}

export async function deleteCompetitor(userId: string, id: number): Promise<boolean> {
  const db = await getAdapter();
  const info = await db.run(`DELETE FROM competitors WHERE id = ? AND user_id = ?`, [id, userId]);
  return info.changes > 0;
}

/**
 * 修改竞品（域名 / 名称）。归属校验写在 UPDATE 的 WHERE 中（id + user_id + 原 project_id），
 * 不能把竞品转移到其他项目或用户。域名变更时清除该竞品的旧域名排名缓存
 * （competitor_ranks 以 competitor_id 关联，若不清理会把旧域名排名错误归到新域名）；
 * 已保存的报告快照不受影响，也不改写历史行本身。
 */
export async function updateCompetitor(
  userId: string,
  id: number,
  patch: { domain?: string; name?: string | null }
): Promise<Competitor | null> {
  const db = await getAdapter();
  const existing = await getCompetitorById(userId, id);
  if (!existing) return null;
  const nextDomain = patch.domain ?? existing.domain;
  const nextName = patch.name !== undefined ? patch.name : existing.name;
  const info = await db.run(
    `UPDATE competitors SET domain = ?, name = ? WHERE id = ? AND user_id = ? AND project_id = ?`,
    [nextDomain, nextName, id, userId, existing.project_id]
  );
  if (info.changes === 0) return null;
  if (nextDomain.toLowerCase() !== existing.domain.toLowerCase()) {
    await db.run(
      `DELETE FROM competitor_ranks WHERE competitor_id = ? AND user_id = ?`,
      [id, userId]
    );
  }
  const row = await db.get(
    `SELECT * FROM competitors WHERE id = ? AND user_id = ?`,
    [id, userId]
  ) as Record<string, unknown> | undefined;
  return row ? rowToCompetitor(row) : null;
}

export async function getCompetitorById(userId: string, id: number): Promise<Competitor | null> {
  const db = await getAdapter();
  const row = await db.get(`SELECT * FROM competitors WHERE id = ? AND user_id = ?`, [id, userId]) as Record<string, unknown> | undefined;
  return row ? rowToCompetitor(row) : null;
}

export async function addCompetitorRank(userId: string, params: {
  competitor_id: number;
  keyword_id: number;
  rank: number | null;
  target_url: string | null;
}): Promise<void> {
  const db = await getAdapter();
  await db.run(`
    INSERT INTO competitor_ranks (competitor_id, keyword_id, rank, target_url, user_id)
    VALUES (@competitor_id, @keyword_id, @rank, @target_url, @user_id)
  `, [{ ...params, user_id: userId }]);
}

/** 获取某关键词下所有竞品的最新一条排名 */
export async function getLatestCompetitorRanks(userId: string, keywordId: number): Promise<CompetitorRankLatest[]> {
  const db = await getAdapter();
  const rows = await db.query(`
    SELECT cr.competitor_id, c.domain, cr.rank, cr.target_url, cr.checked_at
    FROM competitor_ranks cr
    JOIN competitors c ON c.id = cr.competitor_id
    WHERE cr.keyword_id = ? AND cr.user_id = ?
    AND cr.id = (
      SELECT cr2.id FROM competitor_ranks cr2
      WHERE cr2.competitor_id = cr.competitor_id AND cr2.keyword_id = cr.keyword_id
      ORDER BY cr2.checked_at DESC LIMIT 1
    )
    ORDER BY c.domain ASC
  `, [keywordId, userId]) as Record<string, unknown>[];
  return rows.map((r) => ({
    competitor_id: Number(r.competitor_id),
    domain: String(r.domain),
    rank: r.rank === null || r.rank === undefined ? null : Number(r.rank),
    target_url: r.target_url ? String(r.target_url) : null,
    checked_at: String(r.checked_at),
  }));
}

/** 获取某竞品在某关键词下的历史排名（按时间倒序） */
export async function getCompetitorRanksHistory(
  userId: string,
  competitorId: number,
  keywordId: number,
  limit = 30
): Promise<Array<{ rank: number | null; checked_at: string }>> {
  const db = await getAdapter();
  const rows = await db.query(`
    SELECT rank, checked_at FROM competitor_ranks
    WHERE competitor_id = ? AND keyword_id = ? AND user_id = ?
    ORDER BY checked_at DESC LIMIT ?
  `, [competitorId, keywordId, userId, limit]) as Record<string, unknown>[];
  return rows.map((r) => ({
    rank: r.rank === null || r.rank === undefined ? null : Number(r.rank),
    checked_at: String(r.checked_at),
  }));
}

/** 获取某关键词下所有竞品的所有排名记录（用于 SOV 趋势） */
export async function getCompetitorRanksByKeyword(
  userId: string,
  keywordId: number,
  days = 30
): Promise<Array<{
  competitor_id: number;
  domain: string;
  rank: number | null;
  checked_at: string;
}>> {
  const db = await getAdapter();
  const rows = await db.query(`
    SELECT cr.competitor_id, c.domain, cr.rank, cr.checked_at
    FROM competitor_ranks cr
    JOIN competitors c ON c.id = cr.competitor_id
    WHERE cr.keyword_id = ? AND cr.user_id = ?
    AND date(cr.checked_at) >= date('now', 'localtime', ?)
    ORDER BY cr.checked_at ASC
  `, [keywordId, userId, `-${days} day`]) as Record<string, unknown>[];
  return rows.map((r) => ({
    competitor_id: Number(r.competitor_id),
    domain: String(r.domain),
    rank: r.rank === null || r.rank === undefined ? null : Number(r.rank),
    checked_at: String(r.checked_at),
  }));
}

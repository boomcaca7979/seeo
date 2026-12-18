// ===== 核心产品闭环（v8）：Finding / 验证 / Finding 行动 数据层 =====
// 与既有 audits / audit_issues / seo_actions（opportunity 绑定）并存，不破坏旧链路。

import { getAdapter } from "./migrations";

export type FindingStatus = "new" | "persisting" | "resolved" | "regressed" | "dismissed" | "unverified";
export type FindingSeverity = "error" | "warning" | "notice";

export interface FindingRow {
  id: number;
  user_id: string;
  project_id: number | null;
  domain: string;
  fingerprint: string;
  rule_id: string;
  url: string;
  normalized_url: string;
  severity: FindingSeverity;
  title: string;
  detail: string;
  suggestion: string | null;
  evidence_json: string;
  status: FindingStatus;
  first_seen_at: string;
  last_seen_at: string;
  first_audit_id: number | null;
  last_audit_id: number | null;
  resolved_at: string | null;
  resolved_audit_id: number | null;
  regressed_at: string | null;
  regressed_audit_id: number | null;
  regression_count: number;
  dismiss_reason: string | null;
  created_at: string;
  updated_at: string;
}

export interface FindingEventRow {
  id: number;
  finding_id: number;
  user_id: string;
  domain: string;
  audit_id: number | null;
  event: string;
  detail: string | null;
  created_at: string;
}

export type VerificationOutcome = "resolved" | "still_present" | "regressed" | "new_issue" | "unable_to_verify";

export interface VerificationResult {
  fingerprint: string;
  findingId: number | null;
  ruleId: string;
  url: string;
  title: string;
  severity: FindingSeverity;
  outcome: VerificationOutcome;
  reason: string | null;
  previousStatus: FindingStatus | null;
  currentStatus: FindingStatus;
}

export interface VerificationRow {
  id: number;
  user_id: string;
  domain: string;
  audit_id: number;
  previous_audit_id: number | null;
  compared_at: string;
  comparable: boolean;
  incomparable_reason: string | null;
  resolved_count: number;
  still_present_count: number;
  regressed_count: number;
  new_count: number;
  unable_count: number;
  coverage_json: string;
  results_json: string;
  created_at: string;
}

export type FindingActionStatus =
  | "open"
  | "in_progress"
  | "awaiting_verification"
  | "verified"
  | "dismissed"
  | "regressed";

export interface FindingActionEvent {
  event: string;
  at: string;
  by?: string | null;
  detail?: string | null;
  auditId?: number | null;
}

export interface FindingActionRow {
  id: number;
  user_id: string;
  project_id: number | null;
  domain: string;
  title: string;
  description: string | null;
  action_type: string;
  status: FindingActionStatus;
  priority: string;
  owner: string | null;
  due_date: string | null;
  note: string | null;
  execution_note: string | null;
  finding_ids_json: string;
  finding_fingerprints_json: string;
  verification_json: string | null;
  last_verified_audit_id: number | null;
  verified_at: string | null;
  dismissed_reason: string | null;
  dedupe_key: string | null;
  events_json: string;
  created_at: string;
  updated_at: string;
}

function numOrNull(v: unknown): number | null {
  return v === null || v === undefined ? null : Number(v);
}

function strOrNull(v: unknown): string | null {
  return v === null || v === undefined ? null : String(v);
}

function rowToFinding(r: Record<string, unknown>): FindingRow {
  return {
    id: Number(r.id),
    user_id: String(r.user_id),
    project_id: numOrNull(r.project_id),
    domain: String(r.domain),
    fingerprint: String(r.fingerprint),
    rule_id: String(r.rule_id),
    url: String(r.url),
    normalized_url: String(r.normalized_url),
    severity: String(r.severity) as FindingSeverity,
    title: String(r.title ?? ""),
    detail: String(r.detail ?? ""),
    suggestion: strOrNull(r.suggestion),
    evidence_json: String(r.evidence_json ?? "{}"),
    status: String(r.status) as FindingStatus,
    first_seen_at: String(r.first_seen_at),
    last_seen_at: String(r.last_seen_at),
    first_audit_id: numOrNull(r.first_audit_id),
    last_audit_id: numOrNull(r.last_audit_id),
    resolved_at: strOrNull(r.resolved_at),
    resolved_audit_id: numOrNull(r.resolved_audit_id),
    regressed_at: strOrNull(r.regressed_at),
    regressed_audit_id: numOrNull(r.regressed_audit_id),
    regression_count: Number(r.regression_count ?? 0),
    dismiss_reason: strOrNull(r.dismiss_reason),
    created_at: String(r.created_at),
    updated_at: String(r.updated_at),
  };
}

function rowToVerification(r: Record<string, unknown>): VerificationRow {
  return {
    id: Number(r.id),
    user_id: String(r.user_id),
    domain: String(r.domain),
    audit_id: Number(r.audit_id),
    previous_audit_id: numOrNull(r.previous_audit_id),
    compared_at: String(r.compared_at),
    comparable: Number(r.comparable) !== 0,
    incomparable_reason: strOrNull(r.incomparable_reason),
    resolved_count: Number(r.resolved_count ?? 0),
    still_present_count: Number(r.still_present_count ?? 0),
    regressed_count: Number(r.regressed_count ?? 0),
    new_count: Number(r.new_count ?? 0),
    unable_count: Number(r.unable_count ?? 0),
    coverage_json: String(r.coverage_json ?? "{}"),
    results_json: String(r.results_json ?? "[]"),
    created_at: String(r.created_at),
  };
}

function rowToFindingAction(r: Record<string, unknown>): FindingActionRow {
  return {
    id: Number(r.id),
    user_id: String(r.user_id),
    project_id: numOrNull(r.project_id),
    domain: String(r.domain),
    title: String(r.title),
    description: strOrNull(r.description),
    action_type: String(r.action_type ?? "fix_finding"),
    status: String(r.status) as FindingActionStatus,
    priority: String(r.priority ?? "medium"),
    owner: strOrNull(r.owner),
    due_date: strOrNull(r.due_date),
    note: strOrNull(r.note),
    execution_note: strOrNull(r.execution_note),
    finding_ids_json: String(r.finding_ids_json ?? "[]"),
    finding_fingerprints_json: String(r.finding_fingerprints_json ?? "[]"),
    verification_json: strOrNull(r.verification_json),
    last_verified_audit_id: numOrNull(r.last_verified_audit_id),
    verified_at: strOrNull(r.verified_at),
    dismissed_reason: strOrNull(r.dismissed_reason),
    dedupe_key: strOrNull(r.dedupe_key),
    events_json: String(r.events_json ?? "[]"),
    created_at: String(r.created_at),
    updated_at: String(r.updated_at),
  };
}

// ---------------- Findings ----------------

export async function listFindings(userId: string, domain: string): Promise<FindingRow[]> {
  const db = await getAdapter();
  const rows = (await db.query(
    `SELECT * FROM audit_findings WHERE user_id = ? AND domain = ?
     ORDER BY CASE severity WHEN 'error' THEN 0 WHEN 'warning' THEN 1 ELSE 2 END, status, last_seen_at DESC`,
    [userId, domain]
  )) as Record<string, unknown>[];
  return rows.map(rowToFinding);
}

export async function getFindingById(userId: string, id: number): Promise<FindingRow | null> {
  const db = await getAdapter();
  const row = (await db.get(`SELECT * FROM audit_findings WHERE id = ? AND user_id = ?`, [id, userId])) as
    | Record<string, unknown>
    | undefined;
  return row ? rowToFinding(row) : null;
}

export async function getFindingsByIds(userId: string, ids: number[]): Promise<FindingRow[]> {
  if (ids.length === 0) return [];
  const db = await getAdapter();
  const placeholders = ids.map(() => "?").join(",");
  const rows = (await db.query(
    `SELECT * FROM audit_findings WHERE user_id = ? AND id IN (${placeholders})`,
    [userId, ...ids]
  )) as Record<string, unknown>[];
  return rows.map(rowToFinding);
}

export async function insertFinding(
  userId: string,
  data: {
    project_id?: number | null;
    domain: string;
    fingerprint: string;
    rule_id: string;
    url: string;
    normalized_url: string;
    severity: FindingSeverity;
    title: string;
    detail: string;
    suggestion?: string | null;
    evidence_json?: string;
    status?: FindingStatus;
    first_audit_id?: number | null;
    last_audit_id?: number | null;
    regressed_at?: string | null;
    regressed_audit_id?: number | null;
    regression_count?: number;
  }
): Promise<FindingRow> {
  const db = await getAdapter();
  const info = await db.run(
    `INSERT INTO audit_findings
      (user_id, project_id, domain, fingerprint, rule_id, url, normalized_url, severity, title, detail, suggestion,
       evidence_json, status, first_audit_id, last_audit_id, regressed_at, regressed_audit_id, regression_count)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      userId,
      data.project_id ?? null,
      data.domain,
      data.fingerprint,
      data.rule_id,
      data.url,
      data.normalized_url,
      data.severity,
      data.title,
      data.detail,
      data.suggestion ?? null,
      data.evidence_json ?? "{}",
      data.status ?? "new",
      data.first_audit_id ?? null,
      data.last_audit_id ?? null,
      data.regressed_at ?? null,
      data.regressed_audit_id ?? null,
      data.regression_count ?? 0,
    ]
  );
  const row = (await db.get(`SELECT * FROM audit_findings WHERE id = ?`, [info.lastInsertRowid])) as Record<string, unknown>;
  return rowToFinding(row);
}

const FINDING_UPDATE_COLUMNS = new Set([
  "project_id",
  "severity",
  "title",
  "detail",
  "suggestion",
  "evidence_json",
  "status",
  "last_seen_at",
  "last_audit_id",
  "resolved_at",
  "resolved_audit_id",
  "regressed_at",
  "regressed_audit_id",
  "regression_count",
  "dismiss_reason",
]);

export async function updateFinding(
  userId: string,
  id: number,
  patch: Partial<Record<string, string | number | null>>
): Promise<void> {
  const keys = Object.keys(patch).filter((k) => FINDING_UPDATE_COLUMNS.has(k));
  if (keys.length === 0) return;
  const db = await getAdapter();
  const sets = keys.map((k) => `${k} = ?`).join(", ");
  await db.run(
    `UPDATE audit_findings SET ${sets}, updated_at = datetime('now') WHERE id = ? AND user_id = ?`,
    [...keys.map((k) => patch[k] ?? null), id, userId]
  );
}

export async function addFindingEvent(
  userId: string,
  data: { finding_id: number; domain: string; audit_id?: number | null; event: string; detail?: string | null }
): Promise<void> {
  const db = await getAdapter();
  await db.run(
    `INSERT INTO audit_finding_events (finding_id, user_id, domain, audit_id, event, detail)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [data.finding_id, userId, data.domain, data.audit_id ?? null, data.event, data.detail ?? null]
  );
}

export async function listFindingEvents(userId: string, findingId: number, limit = 50): Promise<FindingEventRow[]> {
  const db = await getAdapter();
  const rows = (await db.query(
    `SELECT * FROM audit_finding_events WHERE finding_id = ? AND user_id = ? ORDER BY id DESC LIMIT ?`,
    [findingId, userId, limit]
  )) as Record<string, unknown>[];
  return rows.map((r) => ({
    id: Number(r.id),
    finding_id: Number(r.finding_id),
    user_id: String(r.user_id),
    domain: String(r.domain),
    audit_id: numOrNull(r.audit_id),
    event: String(r.event),
    detail: strOrNull(r.detail),
    created_at: String(r.created_at),
  }));
}

export async function listFindingEventsForDomain(
  userId: string,
  domain: string,
  limit = 200
): Promise<FindingEventRow[]> {
  const db = await getAdapter();
  const rows = (await db.query(
    `SELECT * FROM audit_finding_events WHERE user_id = ? AND domain = ? ORDER BY id DESC LIMIT ?`,
    [userId, domain, limit]
  )) as Record<string, unknown>[];
  return rows.map((r) => ({
    id: Number(r.id),
    finding_id: Number(r.finding_id),
    user_id: String(r.user_id),
    domain: String(r.domain),
    audit_id: numOrNull(r.audit_id),
    event: String(r.event),
    detail: strOrNull(r.detail),
    created_at: String(r.created_at),
  }));
}

// ---------------- Verifications ----------------

export async function saveVerification(
  userId: string,
  data: {
    domain: string;
    audit_id: number;
    previous_audit_id: number | null;
    comparable: boolean;
    incomparable_reason?: string | null;
    resolved_count: number;
    still_present_count: number;
    regressed_count: number;
    new_count: number;
    unable_count: number;
    coverage: unknown;
    results: VerificationResult[];
  }
): Promise<VerificationRow> {
  const db = await getAdapter();
  await db.run(
    `INSERT INTO audit_verifications
       (user_id, domain, audit_id, previous_audit_id, comparable, incomparable_reason,
        resolved_count, still_present_count, regressed_count, new_count, unable_count,
        coverage_json, results_json)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(user_id, audit_id) DO UPDATE SET
       previous_audit_id = excluded.previous_audit_id,
       compared_at = datetime('now'),
       comparable = excluded.comparable,
       incomparable_reason = excluded.incomparable_reason,
       resolved_count = excluded.resolved_count,
       still_present_count = excluded.still_present_count,
       regressed_count = excluded.regressed_count,
       new_count = excluded.new_count,
       unable_count = excluded.unable_count,
       coverage_json = excluded.coverage_json,
       results_json = excluded.results_json`,
    [
      userId,
      data.domain,
      data.audit_id,
      data.previous_audit_id,
      data.comparable ? 1 : 0,
      data.incomparable_reason ?? null,
      data.resolved_count,
      data.still_present_count,
      data.regressed_count,
      data.new_count,
      data.unable_count,
      JSON.stringify(data.coverage ?? {}),
      JSON.stringify(data.results),
    ]
  );
  const row = (await db.get(
    `SELECT * FROM audit_verifications WHERE user_id = ? AND audit_id = ?`,
    [userId, data.audit_id]
  )) as Record<string, unknown>;
  return rowToVerification(row);
}

export async function getVerificationByAudit(userId: string, auditId: number): Promise<VerificationRow | null> {
  const db = await getAdapter();
  const row = (await db.get(
    `SELECT * FROM audit_verifications WHERE user_id = ? AND audit_id = ?`,
    [userId, auditId]
  )) as Record<string, unknown> | undefined;
  return row ? rowToVerification(row) : null;
}

export async function listVerifications(userId: string, domain: string, limit = 20): Promise<VerificationRow[]> {
  const db = await getAdapter();
  const rows = (await db.query(
    `SELECT * FROM audit_verifications WHERE user_id = ? AND domain = ? ORDER BY compared_at DESC, id DESC LIMIT ?`,
    [userId, domain, limit]
  )) as Record<string, unknown>[];
  return rows.map(rowToVerification);
}

// ---------------- Finding Actions ----------------

export async function insertFindingAction(
  userId: string,
  data: {
    project_id?: number | null;
    domain: string;
    title: string;
    description?: string | null;
    action_type?: string;
    status?: FindingActionStatus;
    priority?: string;
    owner?: string | null;
    due_date?: string | null;
    note?: string | null;
    execution_note?: string | null;
    finding_ids: number[];
    finding_fingerprints: string[];
    dedupe_key?: string | null;
    events: FindingActionEvent[];
  }
): Promise<FindingActionRow> {
  const db = await getAdapter();
  const info = await db.run(
    `INSERT INTO finding_actions
      (user_id, project_id, domain, title, description, action_type, status, priority, owner, due_date, note,
       execution_note, finding_ids_json, finding_fingerprints_json, dedupe_key, events_json)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      userId,
      data.project_id ?? null,
      data.domain,
      data.title,
      data.description ?? null,
      data.action_type ?? "fix_finding",
      data.status ?? "open",
      data.priority ?? "medium",
      data.owner ?? null,
      data.due_date ?? null,
      data.note ?? null,
      data.execution_note ?? null,
      JSON.stringify(data.finding_ids),
      JSON.stringify(data.finding_fingerprints),
      data.dedupe_key ?? null,
      JSON.stringify(data.events),
    ]
  );
  const row = (await db.get(`SELECT * FROM finding_actions WHERE id = ?`, [info.lastInsertRowid])) as Record<string, unknown>;
  return rowToFindingAction(row);
}

export async function getFindingActionById(userId: string, id: number): Promise<FindingActionRow | null> {
  const db = await getAdapter();
  const row = (await db.get(`SELECT * FROM finding_actions WHERE id = ? AND user_id = ?`, [id, userId])) as
    | Record<string, unknown>
    | undefined;
  return row ? rowToFindingAction(row) : null;
}

export async function getFindingActionByDedupe(
  userId: string,
  domain: string,
  dedupeKey: string
): Promise<FindingActionRow | null> {
  const db = await getAdapter();
  const row = (await db.get(
    `SELECT * FROM finding_actions WHERE user_id = ? AND domain = ? AND dedupe_key = ?`,
    [userId, domain, dedupeKey]
  )) as Record<string, unknown> | undefined;
  return row ? rowToFindingAction(row) : null;
}

export async function listFindingActions(
  userId: string,
  opts: { domain?: string; projectId?: number | null; status?: FindingActionStatus } = {}
): Promise<FindingActionRow[]> {
  const db = await getAdapter();
  const where: string[] = ["user_id = ?"];
  const params: Array<string | number> = [userId];
  if (opts.domain) {
    where.push("domain = ?");
    params.push(opts.domain);
  }
  if (opts.projectId !== undefined && opts.projectId !== null) {
    where.push("project_id = ?");
    params.push(opts.projectId);
  }
  if (opts.status) {
    where.push("status = ?");
    params.push(opts.status);
  }
  const rows = (await db.query(
    `SELECT * FROM finding_actions WHERE ${where.join(" AND ")} ORDER BY updated_at DESC, id DESC LIMIT 500`,
    params
  )) as Record<string, unknown>[];
  return rows.map(rowToFindingAction);
}

const ACTION_UPDATE_COLUMNS = new Set([
  "title",
  "description",
  "priority",
  "owner",
  "due_date",
  "note",
  "execution_note",
  "status",
  "verification_json",
  "last_verified_audit_id",
  "verified_at",
  "dismissed_reason",
  "events_json",
]);

export async function updateFindingAction(
  userId: string,
  id: number,
  patch: Partial<Record<string, string | number | null>>
): Promise<void> {
  const keys = Object.keys(patch).filter((k) => ACTION_UPDATE_COLUMNS.has(k));
  if (keys.length === 0) return;
  const db = await getAdapter();
  const sets = keys.map((k) => `${k} = ?`).join(", ");
  await db.run(
    `UPDATE finding_actions SET ${sets}, updated_at = datetime('now') WHERE id = ? AND user_id = ?`,
    [...keys.map((k) => patch[k] ?? null), id, userId]
  );
}

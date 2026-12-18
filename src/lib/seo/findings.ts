// ===== 核心产品闭环：Finding 稳定身份 + 跨审计验证 =====
//
// 设计要点：
//   1. 稳定指纹 = ruleId + 规范化 URL（urlDedupKey），不依赖标题/文案/语言/计数；
//   2. 只有「本次审计成功完成 + 该规则确实执行 + 页面确实被抓取检查（或站点级资源规则）」
//      才允许把旧问题判为已解决；否则记为 Unable to Verify，绝不误标解决；
//   3. 规则集/引擎版本变化 → 标注不可直接比较，不自动判定解决；
//   4. 验证结果写 audit_verifications，并联动 finding_actions 状态：
//      用户点完成 → awaiting_verification；只有再审计充分证据才 verified；
//      仍存在 → 回到 in_progress；已验证后重新出现 → regressed。

import crypto from "node:crypto";
import { urlDedupKey } from "./audit-checks";
import type { DashboardSnapshot, RuleSnapshot } from "./audit-dashboard";
import {
  addFindingEvent,
  getAuditById,
  getAuditIssues,
  getFindingById,
  getPreviousAudit,
  insertFinding,
  listFindingActions,
  listFindings,
  saveVerification,
  updateFinding,
  updateFindingAction,
  type FindingActionEvent,
  type FindingActionRow,
  type FindingRow,
  type FindingSeverity,
  type FindingStatus,
  type VerificationOutcome,
  type VerificationResult,
} from "@/lib/db";

/** 站点资源型规则：finding 的 url 不是被爬取页面（robots.txt / sitemap / llms.txt / origin） */
const SITE_RESOURCE_RULES = new Set([
  "no-sitemap",
  "sitemap-invalid",
  "sitemap-bad-urls",
  "sitemap-redirects",
  "sitemap-coverage",
  "robots-unreachable",
  "robots-blocks-important",
  "ai-crawler-access",
  "llms-txt",
]);

/** 审计级别错误（不是站点 SEO 缺陷，不进入 Finding 生命周期） */
const AUDIT_LEVEL_ISSUES = new Set(["startpage-unparsed"]);

export function findingFingerprint(ruleId: string, url: string): string {
  const normalized = urlDedupKey(url);
  return crypto.createHash("sha256").update(`${ruleId}|${normalized}`).digest("hex").slice(0, 32);
}

export function normalizeFindingUrl(url: string): string {
  return urlDedupKey(url);
}

function severityRank(s: string): number {
  return s === "error" ? 3 : s === "warning" ? 2 : 1;
}

function isUsableAuditStatus(status: string): boolean {
  return status === "completed" || status === "completed_with_warnings";
}

function parseLocalized(raw: string): { en: string; zh: string } {
  const trimmed = raw.trim();
  if (trimmed.startsWith("{")) {
    try {
      const obj = JSON.parse(trimmed) as { en?: unknown; zh?: unknown };
      if (typeof obj.en === "string" || typeof obj.zh === "string") {
        return { en: String(obj.en ?? obj.zh ?? ""), zh: String(obj.zh ?? obj.en ?? "") };
      }
    } catch {
      // fallthrough
    }
  }
  return { en: trimmed, zh: trimmed };
}

function parseSnapshot(dashboardJson: string | null): DashboardSnapshot | null {
  if (!dashboardJson) return null;
  try {
    const parsed = JSON.parse(dashboardJson) as DashboardSnapshot;
    if (parsed && Array.isArray(parsed.rules) && Array.isArray(parsed.pages)) return parsed;
    return null;
  } catch {
    return null;
  }
}

interface AuditCoverage {
  snapshotAvailable: boolean;
  rules: Map<string, RuleSnapshot>;
  /** 本次审计成功抓取检查过的页面 URL 键 */
  coveredUrls: Set<string>;
  pagesCrawled: number;
  partial: boolean;
  depth: string;
}

function buildCoverage(snapshot: DashboardSnapshot | null, issues: Array<{ url: string }>): AuditCoverage {
  const rules = new Map<string, RuleSnapshot>();
  const coveredUrls = new Set<string>();
  if (snapshot) {
    for (const r of snapshot.rules) rules.set(r.ruleId, r);
    for (const p of snapshot.pages) {
      if (p.ok !== false) {
        coveredUrls.add(urlDedupKey(p.url));
        coveredUrls.add(urlDedupKey(p.finalUrl));
      }
    }
  }
  for (const i of issues) {
    // 本次审计实际产出了该 URL 的问题，说明该 URL 已被检查过
    coveredUrls.add(urlDedupKey(i.url));
  }
  return {
    snapshotAvailable: !!snapshot,
    rules,
    coveredUrls,
    pagesCrawled: snapshot?.pagesCrawled ?? 0,
    partial: !!snapshot?.partial,
    depth: snapshot?.depth ?? "quick",
  };
}

export interface SyncFindingsSummary {
  skipped: boolean;
  reason?: string;
  auditId: number;
  newCount: number;
  persistingCount: number;
  resolvedCount: number;
  regressedCount: number;
  unableCount: number;
  verificationId: number | null;
}

const EMPTY_SUMMARY: SyncFindingsSummary = {
  skipped: true,
  auditId: 0,
  newCount: 0,
  persistingCount: 0,
  resolvedCount: 0,
  regressedCount: 0,
  unableCount: 0,
  verificationId: null,
};

/**
 * 审计完成后同步 Finding 生命周期与验证结果。
 * 任何异常由调用方捕获，不影响审计本身的结果落库。
 */
export async function syncFindingsAfterAudit(
  userId: string,
  domain: string,
  auditId: number,
  opts?: { projectId?: number | null }
): Promise<SyncFindingsSummary> {
  const audit = await getAuditById(userId, auditId);
  if (!audit) return { ...EMPTY_SUMMARY, auditId };
  // 失败 / 取消 / 仍在进行：不做任何生命周期判定（尤其不能把旧问题标为已解决）
  if (!isUsableAuditStatus(audit.status)) {
    return { ...EMPTY_SUMMARY, auditId, reason: `audit_status_${audit.status}` };
  }

  const snapshot = parseSnapshot(audit.dashboard_json);
  const issues = await getAuditIssues(userId, auditId);
  const hasAuditLevelIssue = issues.some((i) => AUDIT_LEVEL_ISSUES.has(i.type));
  const coverage = buildCoverage(snapshot, issues);

  // 审计本身不可用于验证（抓取完全失败 / 无快照）
  const usableForVerification = !hasAuditLevelIssue && coverage.snapshotAvailable;

  // 版本可比性
  let comparable = true;
  let incomparableReason: string | null = null;
  const prevAudit = await getPreviousAudit(userId, domain, auditId);
  const prevCompleted = prevAudit && isUsableAuditStatus(prevAudit.status) ? prevAudit : null;
  if (prevCompleted) {
    if (
      prevCompleted.rule_set_version &&
      audit.rule_set_version &&
      prevCompleted.rule_set_version !== audit.rule_set_version
    ) {
      comparable = false;
      incomparableReason = "rule_set_changed";
    } else if (
      prevCompleted.engine_version &&
      audit.engine_version &&
      prevCompleted.engine_version !== audit.engine_version
    ) {
      comparable = false;
      incomparableReason = "engine_changed";
    }
  }

  // 本次审计观测到的问题（按指纹去重；同一 rule+url 只取最严重一条）
  const observed = new Map<
    string,
    { ruleId: string; url: string; severity: FindingSeverity; detail: string; suggestion: string | null }
  >();
  for (const issue of issues) {
    if (AUDIT_LEVEL_ISSUES.has(issue.type)) continue;
    const fp = findingFingerprint(issue.type, issue.url);
    const existingIssue = observed.get(fp);
    if (!existingIssue || severityRank(issue.severity) > severityRank(existingIssue.severity)) {
      observed.set(fp, {
        ruleId: issue.type,
        url: issue.url,
        severity: issue.severity,
        detail: issue.detail,
        suggestion: issue.suggestion,
      });
    }
  }

  const ruleNameOf = (ruleId: string): string => {
    const r = coverage.rules.get(ruleId);
    if (r?.name) return JSON.stringify(r.name);
    return "";
  };

  const existing = await listFindings(userId, domain);
  const byFp = new Map(existing.map((f) => [f.fingerprint, f]));
  const results: VerificationResult[] = [];
  const counts = { resolved: 0, still_present: 0, regressed: 0, new_issue: 0, unable_to_verify: 0 };
  let verificationId: number | null = null;

  const pushResult = (r: VerificationResult) => {
    results.push(r);
    counts[r.outcome]++;
  };

  // ---- 1. 已有 Finding：观测到 or 未观测到 ----
  for (const f of existing) {
    if (f.status === "dismissed") continue; // 用户已忽略：不参与验证统计，保持原状
    const hit = observed.get(f.fingerprint);

    if (hit) {
      // 观测到 → still present / regressed
      const prevStatus = f.status;
      if (prevStatus === "resolved") {
        await updateFinding(userId, f.id, {
          status: "regressed",
          severity: hit.severity,
          detail: hit.detail,
          suggestion: hit.suggestion,
          last_seen_at: new Date().toISOString(),
          last_audit_id: auditId,
          regressed_at: new Date().toISOString(),
          regressed_audit_id: auditId,
          regression_count: f.regression_count + 1,
        });
        await addFindingEvent(userId, {
          finding_id: f.id,
          domain,
          audit_id: auditId,
          event: "regressed",
          detail: "resolved issue detected again in re-audit",
        });
        pushResult({
          fingerprint: f.fingerprint,
          findingId: f.id,
          ruleId: f.rule_id,
          url: f.url,
          title: f.title,
          severity: hit.severity,
          outcome: "regressed",
          reason: "previously_resolved_now_detected",
          previousStatus: prevStatus,
          currentStatus: "regressed",
        });
      } else {
        const nextStatus: FindingStatus = prevStatus === "new" ? "persisting" : prevStatus;
        await updateFinding(userId, f.id, {
          status: nextStatus,
          severity: hit.severity,
          detail: hit.detail,
          suggestion: hit.suggestion,
          last_seen_at: new Date().toISOString(),
          last_audit_id: auditId,
        });
        if (prevStatus === "unverified") {
          await addFindingEvent(userId, {
            finding_id: f.id,
            domain,
            audit_id: auditId,
            event: "seen_again",
            detail: "previously unverified issue observed again",
          });
        }
        pushResult({
          fingerprint: f.fingerprint,
          findingId: f.id,
          ruleId: f.rule_id,
          url: f.url,
          title: f.title,
          severity: hit.severity,
          outcome: "still_present",
          reason: null,
          previousStatus: prevStatus,
          currentStatus: nextStatus,
        });
      }
      continue;
    }

    // 已解决且本次未观测到 → 保持已解决，不重复统计
    if (f.status === "resolved") continue;

    // ---- 未观测到：判定 resolved / unable_to_verify ----
    const markUnverified = async (reason: string) => {
      const changed = f.status !== "unverified";
      if (changed) {
        await updateFinding(userId, f.id, { status: "unverified" });
        await addFindingEvent(userId, {
          finding_id: f.id,
          domain,
          audit_id: auditId,
          event: "unverified",
          detail: reason,
        });
      }
      pushResult({
        fingerprint: f.fingerprint,
        findingId: f.id,
        ruleId: f.rule_id,
        url: f.url,
        title: f.title,
        severity: f.severity,
        outcome: "unable_to_verify",
        reason,
        previousStatus: f.status,
        currentStatus: "unverified",
      });
    };

    if (!usableForVerification) {
      if (!comparable) {
        pushResult({
          fingerprint: f.fingerprint,
          findingId: f.id,
          ruleId: f.rule_id,
          url: f.url,
          title: f.title,
          severity: f.severity,
          outcome: "unable_to_verify",
          reason: incomparableReason ?? "not_comparable",
          previousStatus: f.status,
          currentStatus: f.status,
        });
      } else {
        await markUnverified(hasAuditLevelIssue ? "audit_incomplete" : "no_snapshot");
      }
      continue;
    }

    if (!comparable) {
      pushResult({
        fingerprint: f.fingerprint,
        findingId: f.id,
        ruleId: f.rule_id,
        url: f.url,
        title: f.title,
        severity: f.severity,
        outcome: "unable_to_verify",
        reason: incomparableReason ?? "not_comparable",
        previousStatus: f.status,
        currentStatus: f.status,
      });
      continue;
    }

    const rule = coverage.rules.get(f.rule_id);
    if (!rule) {
      await markUnverified("rule_not_executed");
      continue;
    }

    const siteResource = SITE_RESOURCE_RULES.has(f.rule_id);
    const covered = coverage.coveredUrls.has(f.normalized_url);
    if (!siteResource && !covered) {
      await markUnverified("page_not_checked");
      continue;
    }

    // 规则已执行 +（页面已检查 或 站点资源规则）→ 判定为已解决（有充分验证证据）
    await updateFinding(userId, f.id, {
      status: "resolved",
      resolved_at: new Date().toISOString(),
      resolved_audit_id: auditId,
    });
    await addFindingEvent(userId, {
      finding_id: f.id,
      domain,
      audit_id: auditId,
      event: "resolved",
      detail: siteResource ? `rule ${f.rule_id} no longer reports this issue` : "page checked and issue no longer detected",
    });
    pushResult({
      fingerprint: f.fingerprint,
      findingId: f.id,
      ruleId: f.rule_id,
      url: f.url,
      title: f.title,
      severity: f.severity,
      outcome: "resolved",
      reason: null,
      previousStatus: f.status,
      currentStatus: "resolved",
    });
  }

  // ---- 2. 新发现的问题 ----
  const projectId = opts?.projectId ?? null;
  for (const [fp, hit] of observed) {
    if (byFp.has(fp)) continue;
    const title = ruleNameOf(hit.ruleId);
    const created = await insertFinding(userId, {
      project_id: projectId,
      domain,
      fingerprint: fp,
      rule_id: hit.ruleId,
      url: hit.url,
      normalized_url: urlDedupKey(hit.url),
      severity: hit.severity,
      title,
      detail: hit.detail,
      suggestion: hit.suggestion,
      evidence_json: JSON.stringify({
        auditId,
        ruleId: hit.ruleId,
        url: hit.url,
        metrics: snapshot?.findings.find(
          (sf) => sf.ruleId === hit.ruleId && urlDedupKey(sf.url) === urlDedupKey(hit.url)
        )?.metrics ?? null,
      }),
      status: "new",
      first_audit_id: auditId,
      last_audit_id: auditId,
    });
    await addFindingEvent(userId, {
      finding_id: created.id,
      domain,
      audit_id: auditId,
      event: "discovered",
      detail: `detected in audit #${auditId}`,
    });
    pushResult({
      fingerprint: fp,
      findingId: created.id,
      ruleId: hit.ruleId,
      url: hit.url,
      title,
      severity: hit.severity,
      outcome: "new_issue",
      reason: null,
      previousStatus: null,
      currentStatus: "new",
    });
  }

  // ---- 3. 落库验证结果 ----
  const saved = await saveVerification(userId, {
    domain,
    audit_id: auditId,
    previous_audit_id: prevCompleted?.id ?? null,
    comparable,
    incomparable_reason: incomparableReason,
    resolved_count: counts.resolved,
    still_present_count: counts.still_present,
    regressed_count: counts.regressed,
    new_count: counts.new_issue,
    unable_count: counts.unable_to_verify,
    coverage: {
      depth: coverage.depth,
      previousDepth: prevCompleted?.depth ?? null,
      partial: coverage.partial,
      pagesCrawled: coverage.pagesCrawled,
      rulesExecuted: coverage.rules.size,
      coveredUrls: coverage.coveredUrls.size,
      usableForVerification,
      auditStatus: audit.status,
    },
    results,
  });
  verificationId = saved.id;

  // ---- 4. 联动 Finding 行动状态 ----
  await applyVerificationToFindingActions(userId, domain, auditId, results);

  // 核心闭环埋点（Fire-and-forget）：本次同步产生了新 Finding（同一审计去重，失败不影响业务）
  if (counts.new_issue > 0) {
    try {
      const { recordFindingCreated } = await import("@/lib/analytics/server");
      await recordFindingCreated(userId, auditId, counts.new_issue);
    } catch {
      // analytics 失败不影响 Finding 同步与审计结果
    }
  }

  return {
    skipped: false,
    auditId,
    newCount: counts.new_issue,
    persistingCount: counts.still_present,
    resolvedCount: counts.resolved,
    regressedCount: counts.regressed,
    unableCount: counts.unable_to_verify,
    verificationId,
  };
}

/** 把本次再审计结果落实到用户创建的 Finding 行动 */
export async function applyVerificationToFindingActions(
  userId: string,
  domain: string,
  auditId: number,
  results: VerificationResult[]
): Promise<void> {
  const actions = await listFindingActions(userId, { domain });
  if (actions.length === 0) return;
  const findings = await listFindings(userId, domain);
  const byFp = new Map(findings.map((f) => [f.fingerprint, f]));
  const resultByFp = new Map(results.map((r) => [r.fingerprint, r]));

  for (const action of actions) {
    if (!["open", "in_progress", "awaiting_verification", "verified", "regressed"].includes(action.status)) continue;
    const fps = parseStringArray(action.finding_fingerprints_json);
    if (fps.length === 0) continue;
    const linked = fps.map((fp) => ({
      fp,
      finding: byFp.get(fp) ?? null,
      result: resultByFp.get(fp) ?? null,
    }));
    const known = linked.filter((s) => s.finding !== null) as Array<{
      fp: string;
      finding: FindingRow;
      result: VerificationResult | null;
    }>;
    if (known.length === 0) continue;

    const statuses = known.map((s) => s.finding.status);
    const allResolved = statuses.every((s) => s === "resolved" || s === "dismissed");
    const anyActive = statuses.some((s) => s === "new" || s === "persisting" || s === "regressed");
    const anyRegressed = statuses.some((s) => s === "regressed");
    const anyUnable = known.some((s) => s.result?.outcome === "unable_to_verify");
    const verification = {
      auditId,
      checkedAt: new Date().toISOString(),
      findings: known.map((s) => ({
        fingerprint: s.fp,
        findingId: s.finding.id,
        ruleId: s.finding.rule_id,
        url: s.finding.url,
        status: s.finding.status,
        outcome: s.result?.outcome ?? null,
        reason: s.result?.reason ?? null,
      })),
      resolved: statuses.filter((s) => s === "resolved").length,
      stillPresent: statuses.filter((s) => s === "new" || s === "persisting" || s === "regressed").length,
      unable: known.filter((s) => s.result?.outcome === "unable_to_verify").length,
    };

    const appendEvent = (event: string, detail: string, extra?: Partial<FindingActionEvent>) => {
      const events = [...parseEvents(action.events_json), { event, at: new Date().toISOString(), auditId, detail, ...extra }];
      return events;
    };

    if (action.status === "awaiting_verification" || action.status === "regressed") {
      if (allResolved) {
        await updateFindingAction(userId, action.id, {
          status: "verified",
          verified_at: new Date().toISOString(),
          last_verified_audit_id: auditId,
          verification_json: JSON.stringify({ ...verification, outcome: "resolved" }),
          events_json: JSON.stringify(appendEvent("verified", `verified by re-audit #${auditId}`)),
        });
        try {
          const { recordVerificationSucceeded } = await import("@/lib/analytics/server");
          await recordVerificationSucceeded(userId, action.id, auditId);
        } catch {
          // analytics 失败不影响验证状态落库
        }
      } else if (anyActive || anyRegressed) {
        await updateFindingAction(userId, action.id, {
          status: "in_progress",
          last_verified_audit_id: auditId,
          verification_json: JSON.stringify({ ...verification, outcome: "still_present" }),
          events_json: JSON.stringify(
            appendEvent("verification_failed", `re-audit #${auditId}: issue still present`)
          ),
        });
      } else if (anyUnable) {
        await updateFindingAction(userId, action.id, {
          last_verified_audit_id: auditId,
          verification_json: JSON.stringify({ ...verification, outcome: "unable_to_verify" }),
          events_json: JSON.stringify(
            appendEvent("verification_inconclusive", `re-audit #${auditId}: unable to verify`)
          ),
        });
      }
    } else if (action.status === "verified") {
      if (anyRegressed || anyActive) {
        await updateFindingAction(userId, action.id, {
          status: "regressed",
          last_verified_audit_id: auditId,
          verification_json: JSON.stringify({ ...verification, outcome: "regressed" }),
          events_json: JSON.stringify(appendEvent("regressed", `issue detected again in audit #${auditId}`)),
        });
      }
    } else if (action.status === "open" || action.status === "in_progress") {
      // 用户尚未声明完成：记录最新验证结果用于详情展示，不擅自改变状态
      const outcome = allResolved ? "resolved" : anyActive || anyRegressed ? "still_present" : anyUnable ? "unable_to_verify" : null;
      if (outcome && action.verification_json !== JSON.stringify({ ...verification, outcome })) {
        await updateFindingAction(userId, action.id, {
          last_verified_audit_id: auditId,
          verification_json: JSON.stringify({ ...verification, outcome }),
        });
      }
    }
  }
}

export function parseStringArray(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? arr.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

export function parseNumberArray(raw: string | null | undefined): number[] {
  if (!raw) return [];
  try {
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? arr.filter((x): x is number => typeof x === "number") : [];
  } catch {
    return [];
  }
}

export function parseEvents(raw: string | null | undefined): FindingActionEvent[] {
  if (!raw) return [];
  try {
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? (arr as FindingActionEvent[]) : [];
  } catch {
    return [];
  }
}

/** 用户对 Finding 执行 dismiss / reopen（保留历史与原因） */
export async function setFindingUserStatus(
  userId: string,
  findingId: number,
  operation: "dismiss" | "reopen",
  reason?: string | null
): Promise<{ ok: true; finding: FindingRow } | { ok: false; code: "NOT_FOUND" }> {
  const f = await getFindingById(userId, findingId);
  if (!f) return { ok: false, code: "NOT_FOUND" };
  if (operation === "dismiss") {
    await updateFinding(userId, f.id, {
      status: "dismissed",
      dismiss_reason: reason?.trim() ? reason.trim() : null,
    });
    await addFindingEvent(userId, {
      finding_id: f.id,
      domain: f.domain,
      audit_id: f.last_audit_id,
      event: "dismissed",
      detail: reason?.trim() ? reason.trim() : null,
    });
  } else {
    await updateFinding(userId, f.id, {
      status: "persisting",
      dismiss_reason: null,
    });
    await addFindingEvent(userId, {
      finding_id: f.id,
      domain: f.domain,
      audit_id: f.last_audit_id,
      event: "reopened",
      detail: "reopened by user",
    });
  }
  const updated = await getFindingById(userId, f.id);
  return { ok: true, finding: updated as FindingRow };
}

export function parseLocalizedText(raw: string | null | undefined, locale: "en" | "zh"): string {
  if (!raw) return "";
  const parsed = parseLocalized(raw);
  return locale === "zh" ? parsed.zh : parsed.en;
}

export function serializeFindingAction(a: FindingActionRow) {
  return {
    id: a.id,
    projectId: a.project_id,
    domain: a.domain,
    title: a.title,
    description: a.description,
    actionType: a.action_type,
    status: a.status,
    priority: a.priority,
    owner: a.owner,
    dueDate: a.due_date,
    note: a.note,
    executionNote: a.execution_note,
    findingIds: parseNumberArray(a.finding_ids_json),
    findingFingerprints: parseStringArray(a.finding_fingerprints_json),
    verification: a.verification_json ? safeJson(a.verification_json) : null,
    lastVerifiedAuditId: a.last_verified_audit_id,
    verifiedAt: a.verified_at,
    dismissedReason: a.dismissed_reason,
    events: parseEvents(a.events_json),
    createdAt: a.created_at,
    updatedAt: a.updated_at,
  };
}

export function serializeFinding(f: FindingRow) {
  return {
    id: f.id,
    projectId: f.project_id,
    domain: f.domain,
    fingerprint: f.fingerprint,
    ruleId: f.rule_id,
    url: f.url,
    normalizedUrl: f.normalized_url,
    severity: f.severity,
    title: f.title,
    detail: f.detail,
    suggestion: f.suggestion,
    evidence: safeJson(f.evidence_json),
    status: f.status,
    firstSeenAt: f.first_seen_at,
    lastSeenAt: f.last_seen_at,
    firstAuditId: f.first_audit_id,
    lastAuditId: f.last_audit_id,
    resolvedAt: f.resolved_at,
    resolvedAuditId: f.resolved_audit_id,
    regressedAt: f.regressed_at,
    regressedAuditId: f.regressed_audit_id,
    regressionCount: f.regression_count,
    dismissReason: f.dismiss_reason,
  };
}

function safeJson(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

export type { VerificationOutcome };

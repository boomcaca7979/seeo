// ===== 核心产品闭环：Finding 行动（用户可执行/可追踪的优化工作） =====
//
// 状态机：
//   open ──▶ in_progress ──▶ awaiting_verification ──(再审计证据)──▶ verified
//     │            │                  │
//     └────────────┴──────────────────┴──▶ dismissed（保留原因与操作记录）
//   verified ──(再审计重新发现)──▶ regressed ──▶ in_progress / awaiting_verification
//
// 关键约束：
//   - 用户手动「完成工作」只会进入 awaiting_verification，绝不能直接置为 verified；
//   - verified / regressed 只能由再审计验证逻辑写入；
//   - 每次状态变化都追加 events 操作记录；不物理删除。

import crypto from "node:crypto";
import {
  getFindingActionByDedupe,
  getFindingActionById,
  getFindingsByIds,
  getProjectById,
  insertFindingAction,
  listFindingActions,
  listFindings,
  updateFindingAction,
  type FindingActionEvent,
  type FindingActionRow,
  type FindingActionStatus,
  type FindingRow,
} from "@/lib/db";
import { parseEvents, parseNumberArray, serializeFinding, serializeFindingAction } from "./findings";

export type FindingActionErrorCode =
  | "INVALID_INPUT"
  | "FINDING_NOT_FOUND"
  | "PROJECT_NOT_FOUND"
  | "ACTION_NOT_FOUND"
  | "INVALID_TRANSITION"
  | "VERIFICATION_REQUIRED"
  | "FINDING_DISMISSED";

export class FindingActionError extends Error {
  code: FindingActionErrorCode;
  status: number;
  constructor(code: FindingActionErrorCode, message: string, status = 400) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

export const FINDING_ACTION_STATUSES: FindingActionStatus[] = [
  "open",
  "in_progress",
  "awaiting_verification",
  "verified",
  "dismissed",
  "regressed",
];

/** 用户可主动置位的目标状态（verified 只能由再审计写入） */
const USER_TARGETS: FindingActionStatus[] = [
  "open",
  "in_progress",
  "awaiting_verification",
  "dismissed",
];

const ALLOWED_TRANSITIONS: Record<FindingActionStatus, FindingActionStatus[]> = {
  open: ["in_progress", "awaiting_verification", "dismissed", "open"],
  in_progress: ["awaiting_verification", "open", "dismissed", "in_progress"],
  awaiting_verification: ["in_progress", "dismissed", "awaiting_verification"],
  verified: ["verified"],
  dismissed: ["open", "dismissed"],
  regressed: ["in_progress", "awaiting_verification", "open", "dismissed", "regressed"],
};

export function canUserTransition(from: FindingActionStatus, to: FindingActionStatus): boolean {
  if (!USER_TARGETS.includes(to)) return false;
  return ALLOWED_TRANSITIONS[from]?.includes(to) ?? false;
}

function nowISO(): string {
  return new Date().toISOString();
}

function dedupeKeyFor(fingerprints: string[]): string | null {
  if (fingerprints.length === 0) return null;
  const sorted = [...new Set(fingerprints)].sort();
  return crypto.createHash("sha256").update(sorted.join("|")).digest("hex").slice(0, 32);
}

export interface CreateFindingActionInput {
  domain: string;
  projectId?: number | null;
  findingIds?: number[];
  title?: string;
  description?: string;
  priority?: "low" | "medium" | "high";
  owner?: string;
  dueDate?: string;
  note?: string;
  executionNote?: string;
  actionType?: string;
  idempotencyKey?: string;
}

export interface FindingActionDetail {
  action: ReturnType<typeof serializeFindingAction>;
  findings: Array<ReturnType<typeof serializeFinding>>;
}

export async function createFindingAction(
  userId: string,
  input: CreateFindingActionInput
): Promise<{ duplicate: boolean; detail: FindingActionDetail }> {
  const domain = (input.domain ?? "").trim();
  if (!domain) throw new FindingActionError("INVALID_INPUT", "domain is required");
  const findingIds = Array.isArray(input.findingIds)
    ? [...new Set(input.findingIds.filter((n) => Number.isInteger(n) && n > 0))]
    : [];

  let findings: FindingRow[] = [];
  if (findingIds.length > 0) {
    findings = await getFindingsByIds(userId, findingIds);
    if (findings.length !== findingIds.length || findings.some((f) => f.domain !== domain)) {
      throw new FindingActionError("FINDING_NOT_FOUND", "One or more findings do not exist for this website", 404);
    }
    if (findings.some((f) => f.status === "dismissed")) {
      throw new FindingActionError("FINDING_DISMISSED", "Dismissed findings cannot be added to an action", 409);
    }
  }

  // H-1：关联的 project 必须属于当前用户且与本次行动的 domain 一致；
  // 同时校验 Finding 自带的 project_id，禁止把跨 Workspace 的项目引用写进行动。
  let resolvedProjectId: number | null = input.projectId ?? null;
  if (resolvedProjectId !== null) {
    if (!Number.isInteger(resolvedProjectId) || resolvedProjectId <= 0) {
      throw new FindingActionError("INVALID_INPUT", "Invalid projectId");
    }
    const project = await getProjectById(userId, resolvedProjectId);
    if (!project || project.domain.trim().toLowerCase() !== domain.toLowerCase()) {
      throw new FindingActionError("PROJECT_NOT_FOUND", "Project not found for this website", 404);
    }
  }
  if (resolvedProjectId === null) {
    resolvedProjectId = findings[0]?.project_id ?? null;
  } else if (findings.some((f) => f.project_id !== null && f.project_id !== resolvedProjectId)) {
    throw new FindingActionError("PROJECT_NOT_FOUND", "Project does not match the linked findings", 404);
  }
  if (resolvedProjectId !== null && input.projectId == null) {
    // 由 Finding 派生的 project_id 也必须归属当前用户（防御历史脏数据/跨租户引用）
    const project = await getProjectById(userId, resolvedProjectId);
    if (!project || project.domain.trim().toLowerCase() !== domain.toLowerCase()) {
      throw new FindingActionError("PROJECT_NOT_FOUND", "Project not found for this website", 404);
    }
  }

  const title = (input.title ?? "").trim();
  if (findingIds.length === 0 && !title) {
    throw new FindingActionError("INVALID_INPUT", "A title is required for a custom action");
  }

  const fingerprints = findings.map((f) => f.fingerprint);
  const dedupeKey = dedupeKeyFor(fingerprints);

  if (dedupeKey) {
    const existing = await getFindingActionByDedupe(userId, domain, dedupeKey);
    if (existing) {
      if (existing.status === "dismissed") {
        // 相同问题集合重新创建：把已忽略的行动重新打开（保留历史记录）
        const events = [
          ...parseEvents(existing.events_json),
          { event: "reopened", at: nowISO(), by: null, detail: "re-created from findings" },
        ];
        await updateFindingAction(userId, existing.id, {
          status: "open",
          dismissed_reason: null,
          events_json: JSON.stringify(events),
        });
      }
      const refreshed = (await getFindingActionById(userId, existing.id)) ?? existing;
      return { duplicate: true, detail: await buildDetail(userId, refreshed) };
    }
  }

  const defaultTitle =
    title ||
    (() => {
      const ruleIds = [...new Set(findings.map((f) => f.rule_id))];
      return ruleIds.length === 1
        ? `Fix ${ruleIds[0]} (${findings.length} ${findings.length === 1 ? "finding" : "findings"})`
        : `Fix ${findings.length} SEO findings`;
    })();

  const created = await insertFindingAction(userId, {
    project_id: resolvedProjectId,
    domain,
    title: defaultTitle,
    description: input.description?.trim() || null,
    action_type: input.actionType?.trim() || (findingIds.length > 0 ? "fix_finding" : "custom"),
    status: "open",
    priority: input.priority ?? "medium",
    owner: input.owner?.trim() || null,
    due_date: input.dueDate?.trim() || null,
    note: input.note?.trim() || null,
    execution_note: input.executionNote?.trim() || null,
    finding_ids: findingIds,
    finding_fingerprints: fingerprints,
    dedupe_key: dedupeKey,
    events: [{ event: "created", at: nowISO(), by: null, detail: findingIds.length > 0 ? `${findingIds.length} finding(s)` : "custom action" }],
  });

  // 核心闭环埋点：行动创建（同一 action 去重，失败静默不影响创建）
  try {
    const { recordActionCreated } = await import("@/lib/analytics/server");
    await recordActionCreated(userId, created.id, findingIds.length);
  } catch {
    // analytics 失败不影响行动创建
  }

  return { duplicate: false, detail: await buildDetail(userId, created) };
}

export interface UpdateFindingActionInput {
  status?: string;
  note?: string;
  executionNote?: string;
  owner?: string;
  dueDate?: string;
  priority?: string;
  title?: string;
  description?: string;
  dismissedReason?: string;
}

export async function updateFindingActionForUser(
  userId: string,
  id: number,
  input: UpdateFindingActionInput
): Promise<FindingActionDetail> {
  const action = await getFindingActionById(userId, id);
  if (!action) throw new FindingActionError("ACTION_NOT_FOUND", "Action not found", 404);

  const events = [...parseEvents(action.events_json)];
  const patch: Record<string, string | number | null> = {};
  let markedAwaitingVerification = false;

  if (input.status !== undefined) {
    const to = input.status as FindingActionStatus;
    if (!FINDING_ACTION_STATUSES.includes(to)) {
      throw new FindingActionError("INVALID_TRANSITION", `Unknown status: ${input.status}`, 409);
    }
    if (to === "verified" || to === "regressed") {
      throw new FindingActionError(
        "VERIFICATION_REQUIRED",
        "Verified/regressed can only be set by a re-audit verification",
        409
      );
    }
    if (to !== action.status) {
      if (!canUserTransition(action.status, to)) {
        throw new FindingActionError("INVALID_TRANSITION", `Cannot move from ${action.status} to ${to}`, 409);
      }
      patch.status = to;
      if (to === "awaiting_verification") markedAwaitingVerification = true;
      if (to === "dismissed") {
        patch.dismissed_reason = input.dismissedReason?.trim() || null;
      } else {
        patch.dismissed_reason = null;
      }
      events.push({
        event: to,
        at: nowISO(),
        by: null,
        detail:
          to === "awaiting_verification"
            ? "work marked done; awaiting re-audit verification"
            : to === "dismissed"
              ? input.dismissedReason?.trim() || "dismissed"
              : null,
      });
    }
  }

  if (input.title !== undefined) {
    const t = input.title.trim();
    if (!t) throw new FindingActionError("INVALID_INPUT", "title cannot be empty");
    patch.title = t;
  }
  if (input.description !== undefined) patch.description = input.description.trim() || null;
  if (input.note !== undefined) {
    patch.note = input.note.trim() || null;
    events.push({ event: "note_updated", at: nowISO(), by: null, detail: null });
  }
  if (input.executionNote !== undefined) {
    patch.execution_note = input.executionNote.trim() || null;
    events.push({ event: "execution_note_updated", at: nowISO(), by: null, detail: null });
  }
  if (input.owner !== undefined) patch.owner = input.owner.trim() || null;
  if (input.dueDate !== undefined) patch.due_date = input.dueDate.trim() || null;
  if (input.priority !== undefined) {
    if (!["low", "medium", "high"].includes(input.priority)) {
      throw new FindingActionError("INVALID_INPUT", "Invalid priority");
    }
    patch.priority = input.priority;
  }

  if (Object.keys(patch).length > 0 || events.length !== parseEvents(action.events_json).length) {
    patch.events_json = JSON.stringify(events);
    await updateFindingAction(userId, id, patch);
  }
  // 核心闭环埋点：用户标记完成（进入 awaiting_verification；同一 action 只记一次）
  if (markedAwaitingVerification) {
    try {
      const { recordActionCompleted } = await import("@/lib/analytics/server");
      await recordActionCompleted(userId, id);
    } catch {
      // analytics 失败不影响行动状态更新
    }
  }
  const refreshed = (await getFindingActionById(userId, id)) ?? action;
  return buildDetail(userId, refreshed);
}

async function buildDetail(userId: string, action: FindingActionRow): Promise<FindingActionDetail> {
  const ids = parseNumberArray(action.finding_ids_json);
  const rows = await getFindingsByIds(userId, ids);
  return {
    action: serializeFindingAction(action),
    findings: rows.map(serializeFinding),
  };
}

export async function getFindingActionDetail(userId: string, id: number): Promise<FindingActionDetail | null> {
  const action = await getFindingActionById(userId, id);
  if (!action) return null;
  return buildDetail(userId, action);
}

export async function listFindingActionDetails(
  userId: string,
  opts: { domain?: string; status?: FindingActionStatus; projectId?: number | null } = {}
): Promise<FindingActionDetail[]> {
  const actions = await listFindingActions(userId, opts);
  if (actions.length === 0) return [];
  const findings = opts.domain ? await listFindings(userId, opts.domain) : [];
  const byId = new Map(findings.map((f) => [f.id, f]));
  return actions.map((a) => {
    const ids = parseNumberArray(a.finding_ids_json);
    const rows = ids.map((fid) => byId.get(fid)).filter((x): x is FindingRow => !!x);
    return {
      action: serializeFindingAction(a),
      findings: rows.map(serializeFinding),
    };
  });
}

export type { FindingActionEvent };

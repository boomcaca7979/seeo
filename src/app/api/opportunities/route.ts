// ===== /api/opportunities =====
// GET：机会列表（?project_id=&status=&type=&limit=）或详情（?id=）
//      详情 = opportunity + 解析后的 evidence/signals/actionPlan/verification
// 授权：user → project（resolveSqliteProjectId + getProjectById）

import { NextResponse } from "next/server";
import { requireTursoIdentity, authUserIdFromAuth } from "@/lib/identity/require-turso";
import { getProjectById } from "@/lib/db";
import { getOpportunityById, listOpportunities } from "@/lib/db/opportunities";
import { listFindings, listFindingActions, type FindingActionRow } from "@/lib/db/findings";
import { requireAuthOrDemo } from "@/lib/auth";
import { resolveSqliteProjectId } from "@/lib/project-ref";
import { parseStringArray, serializeFinding, serializeFindingAction } from "@/lib/seo/findings";
import type { FindingRow } from "@/lib/db/findings";
import type { SeoApiError } from "@/lib/seo/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * 机会 ↔ Finding ↔ 行动 关联与真实性标注：
 * - detected：来自实际审计检测到的 Finding（可查看证据/严重度/页面/行动/复验状态）
 * - estimated：基于排名/内容/CTR/AI 信号的估算建议（不是已确认 SEO 缺陷）
 */
function enrichLinked(
  op: ReturnType<typeof parseOpportunity>,
  findings: FindingRow[],
  actions: FindingActionRow[]
) {
  const signals = (op.signals ?? {}) as Record<string, unknown>;
  const ruleId = typeof signals.ruleId === "string" ? signals.ruleId : null;
  const related = ruleId ? findings.filter((f) => f.rule_id === ruleId) : [];
  const fingerprints = new Set(related.map((f) => f.fingerprint));
  const relatedActions = actions.filter((a) =>
    parseStringArray(a.finding_fingerprints_json).some((fp) => fingerprints.has(fp))
  );
  const active = related.filter((f) => ["new", "persisting", "regressed", "unverified"].includes(f.status));
  const resolved = related.filter((f) => f.status === "resolved");
  const latestAction = relatedActions[0] ?? null;
  return {
    ...op,
    linkedFindings: related.slice(0, 20).map(serializeFinding),
    linkedActions: relatedActions.slice(0, 5).map(serializeFindingAction),
    linkage: {
      evidenceKind: related.length > 0 ? "detected" : op.type === "technical" ? "unverified" : "estimated",
      findingCount: related.length,
      unresolvedCount: active.length,
      resolvedCount: resolved.length,
      verifiedResolved:
        related.length > 0 && related.every((f) => f.status === "resolved" || f.status === "dismissed"),
      actionId: latestAction?.id ?? null,
      actionStatus: latestAction?.status ?? null,
    },
  };
}

function parseOpportunity(row: NonNullable<Awaited<ReturnType<typeof getOpportunityById>>>) {
  const parse = <T,>(raw: string | null, fallback: T): T => {
    if (!raw) return fallback;
    try { return JSON.parse(raw) as T; } catch { return fallback; }
  };
  return {
    id: row.id,
    type: row.type,
    targetType: row.target_type,
    targetValue: row.target_value,
    priority: row.priority,
    impact: row.impact,
    confidence: row.confidence,
    evidence: parse<Array<{ source: string; ref: string; summary: string; capturedAt: string }>>(row.evidence_json, []),
    signals: parse<Record<string, unknown>>(row.signals_json, {}),
    actionPlan: parse<{ executionMode: string; actionType: string; steps: string[] } | null>(row.action_plan_json, null),
    verification: parse<Array<{ check: string; status: string; detail: string | null; checkedAt: string | null }>>(row.verification_json, []),
    status: row.status,
    generatedAt: row.generated_at,
    lastEvaluatedAt: row.last_evaluated_at,
  };
}

export async function GET(req: Request) {
  const auth = await requireAuthOrDemo();
  if (!auth.allowed) {
    return NextResponse.json({ error: auth.error, code: "AUTH_REQUIRED" }, { status: 401 });
  }
  const tursoIdentity = requireTursoIdentity(auth);
  if (!tursoIdentity.ok) {
    // 双身份解析不可用（fail-closed）：Turso 面拒绝，不得降级写入
    return NextResponse.json(
      { error: "service_unavailable", reason: tursoIdentity.reason },
      { status: 503 },
    );
  }
  const userId = tursoIdentity.userId;
  const { searchParams } = new URL(req.url);

  // 详情模式
  const idRaw = searchParams.get("id");
  if (idRaw) {
    const id = Number(idRaw);
    if (!Number.isInteger(id) || id <= 0) {
      return NextResponse.json<SeoApiError>({ error: "id 参数无效", code: "BAD_REQUEST" }, { status: 400 });
    }
    const row = await getOpportunityById(userId, id);
    if (!row) return NextResponse.json({ error: "未找到该机会", code: "OPPORTUNITY_NOT_FOUND" }, { status: 404 });
    // 项目归属校验（防 opportunityId 越权）
    const projectRef = (searchParams.get("project_id") ?? "").trim();
    const projectId = projectRef ? await resolveSqliteProjectId(userId, projectRef, authUserIdFromAuth(auth)) : null;
    if (projectId !== null && projectId !== row.project_id) {
      return NextResponse.json({ error: "未找到该机会", code: "OPPORTUNITY_NOT_FOUND" }, { status: 404 });
    }
    const oppProject = await getProjectById(userId, row.project_id);
    const domain = oppProject?.domain ?? "";
    const [findings, actions] = domain
      ? await Promise.all([listFindings(userId, domain), listFindingActions(userId, { domain })])
      : [[], []];
    return NextResponse.json({ data: enrichLinked(parseOpportunity(row), findings, actions) });
  }

  // 列表模式
  const projectRef = (searchParams.get("project_id") ?? "").trim();
  if (!projectRef) {
    return NextResponse.json({ error: "project_id 参数无效", code: "INVALID_PROJECT_ID" }, { status: 400 });
  }
  const projectId = await resolveSqliteProjectId(userId, projectRef, authUserIdFromAuth(auth));
  if (projectId === null) {
    return NextResponse.json({ error: "未找到该项目", code: "PROJECT_NOT_FOUND" }, { status: 404 });
  }
  const project = await getProjectById(userId, projectId);
  if (!project) {
    return NextResponse.json({ error: "未找到该项目", code: "PROJECT_NOT_FOUND" }, { status: 404 });
  }
  const status = (searchParams.get("status") ?? "").trim() || undefined;
  const type = (searchParams.get("type") ?? "").trim() || undefined;
  const limitRaw = Number(searchParams.get("limit") ?? "50");
  if (!Number.isInteger(limitRaw) || limitRaw < 1 || limitRaw > 200) {
    return NextResponse.json<SeoApiError>({ error: "limit 必须是 1-200", code: "BAD_REQUEST" }, { status: 400 });
  }
  const rows = await listOpportunities(userId, { project_id: projectId, status, type, limit: limitRaw });
  const [findings, actions] = await Promise.all([
    listFindings(userId, project.domain),
    listFindingActions(userId, { domain: project.domain }),
  ]);
  return NextResponse.json({
    data: { opportunities: rows.map((row) => enrichLinked(parseOpportunity(row), findings, actions)) },
  });
}

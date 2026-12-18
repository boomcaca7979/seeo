// ===== /api/findings =====
// GET  ?domain=：该网站当前 Finding 列表 + 状态计数 + 跨审计验证历史/当前验证结果 + 关联行动
// POST { domain, findingId, operation: "dismiss" | "reopen", reason? }
// 权限：所有查询按当前 userId 过滤，跨 Workspace / 跨用户不可访问。

import { NextResponse } from "next/server";
import { requireTursoIdentity } from "@/lib/identity/require-turso";
import {
  getAuditHistory,
  getVerificationByAudit,
  listFindingActions,
  listFindingEventsForDomain,
  listFindings,
  listVerifications,
} from "@/lib/db";
import { requireAuthOrDemo } from "@/lib/auth";
import {
  parseNumberArray,
  serializeFinding,
  serializeFindingAction,
  setFindingUserStatus,
} from "@/lib/seo/findings";
import type { VerificationResult } from "@/lib/db/findings";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function parseVerification(row: Awaited<ReturnType<typeof listVerifications>>[number]) {
  let results: VerificationResult[] = [];
  let coverage: unknown = {};
  try {
    results = JSON.parse(row.results_json) as VerificationResult[];
  } catch {
    results = [];
  }
  try {
    coverage = JSON.parse(row.coverage_json);
  } catch {
    coverage = {};
  }
  return {
    id: row.id,
    auditId: row.audit_id,
    previousAuditId: row.previous_audit_id,
    comparedAt: row.compared_at,
    comparable: row.comparable,
    incomparableReason: row.incomparable_reason,
    counts: {
      resolved: row.resolved_count,
      stillPresent: row.still_present_count,
      regressed: row.regressed_count,
      newIssue: row.new_count,
      unableToVerify: row.unable_count,
    },
    coverage,
    results,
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
  const domain = (searchParams.get("domain") ?? "").trim().toLowerCase();
  if (!domain) {
    return NextResponse.json({ error: "缺少 domain 参数", code: "MISSING_DOMAIN" }, { status: 400 });
  }

  const requestedAuditRaw = searchParams.get("audit");
  const requestedAudit = requestedAuditRaw && /^\d+$/.test(requestedAuditRaw) ? Number(requestedAuditRaw) : null;

  const [findings, actions, verificationRows, events, historyRows] = await Promise.all([
    listFindings(userId, domain),
    listFindingActions(userId, { domain }),
    listVerifications(userId, domain, 20),
    listFindingEventsForDomain(userId, domain, 300),
    getAuditHistory(userId, domain, 1),
  ]);

  let currentVerification = null;
  if (requestedAudit !== null) {
    const v = await getVerificationByAudit(userId, requestedAudit);
    currentVerification = v ? parseVerification(v) : null;
  } else if (verificationRows.length > 0) {
    currentVerification = parseVerification(verificationRows[0]);
  }

  const counts = {
    total: findings.length,
    new: 0,
    persisting: 0,
    resolved: 0,
    regressed: 0,
    dismissed: 0,
    unverified: 0,
    bySeverity: { error: 0, warning: 0, notice: 0 },
  };
  for (const f of findings) {
    counts[f.status] = (counts[f.status] ?? 0) + 1;
    if (f.severity in counts.bySeverity) counts.bySeverity[f.severity]++;
  }

  const eventsByFinding = new Map<number, Array<{ event: string; detail: string | null; created_at: string; audit_id: number | null }>>();
  for (const ev of events) {
    const arr = eventsByFinding.get(ev.finding_id) ?? [];
    arr.push({ event: ev.event, detail: ev.detail, created_at: ev.created_at, audit_id: ev.audit_id });
    eventsByFinding.set(ev.finding_id, arr);
  }

  // 行动详情（含关联 Finding 的快照，避免前端二次请求）
  const findingById = new Map(findings.map((f) => [f.id, f]));
  const serializedActions = actions.map((a) => {
    const ids = parseNumberArray(a.finding_ids_json);
    return {
      ...serializeFindingAction(a),
      linkedFindings: ids
        .map((id) => findingById.get(id))
        .filter((x): x is NonNullable<typeof x> => !!x)
        .map(serializeFinding),
    };
  });

  return NextResponse.json({
    data: {
      domain,
      findings: findings.map((f) => ({
        ...serializeFinding(f),
        events: (eventsByFinding.get(f.id) ?? []).slice(0, 20),
      })),
      counts,
      verification: currentVerification,
      verificationHistory: verificationRows.map(parseVerification),
      actions: serializedActions,
      latestAuditId: verificationRows[0]?.audit_id ?? null,
      latestAudit: historyRows[0]
        ? {
            id: historyRows[0].id,
            depth: historyRows[0].depth,
            status: historyRows[0].status,
            finishedAt: historyRows[0].finished_at,
            pagesCrawled: historyRows[0].pages_crawled,
            pagesOk: historyRows[0].pages_ok ?? null,
            pagesFailed: historyRows[0].pages_failed ?? null,
            healthScore: historyRows[0].health_score,
          }
        : null,
    },
  });
}

export async function POST(req: Request) {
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

  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: "请求体格式错误，需要 JSON", code: "INVALID_JSON" }, { status: 400 });
  }

  const findingId = Number(body.findingId ?? body.id ?? 0);
  if (!Number.isInteger(findingId) || findingId <= 0) {
    return NextResponse.json({ error: "findingId 无效", code: "INVALID_ID" }, { status: 400 });
  }
  const operation = String(body.operation ?? "");
  if (operation !== "dismiss" && operation !== "reopen") {
    return NextResponse.json({ error: "operation 无效", code: "INVALID_JSON" }, { status: 400 });
  }

  const result = await setFindingUserStatus(
    userId,
    findingId,
    operation,
    typeof body.reason === "string" ? body.reason : null
  );
  if (!result.ok) {
    return NextResponse.json({ error: "问题不存在", code: "FINDING_NOT_FOUND" }, { status: 404 });
  }
  return NextResponse.json({ data: { finding: serializeFinding(result.finding) } });
}

// ===== /api/actions/finding =====
// GET  ?domain=&status=&project_id=：Finding 行动列表（含关联 Finding 快照与操作记录）
// POST 创建行动：从单个/多个 Finding 批量创建，或创建自定义行动；重复创建幂等返回已有行动

import { NextResponse } from "next/server";
import { requireTursoIdentity, authUserIdFromAuth } from "@/lib/identity/require-turso";
import { requireAuthOrDemo } from "@/lib/auth";
import {
  FindingActionError,
  createFindingAction,
  listFindingActionDetails,
  type CreateFindingActionInput,
} from "@/lib/seo/finding-actions";
import type { FindingActionStatus } from "@/lib/db/findings";
import { resolveOptionalProjectRef } from "@/lib/project-ref";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function errorResponse(e: unknown) {
  if (e instanceof FindingActionError) {
    return NextResponse.json({ error: e.message, code: e.code }, { status: e.status });
  }
  return NextResponse.json({ error: "行动操作失败", code: "ACTION_FAILED" }, { status: 500 });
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
  const domain = (searchParams.get("domain") ?? "").trim().toLowerCase() || undefined;
  const status = (searchParams.get("status") ?? "").trim() as FindingActionStatus | "";
  const projectRaw = (searchParams.get("project_id") ?? "").trim();
  let projectId: number | null = null;
  if (projectRaw) {
    const resolved = await resolveOptionalProjectRef(userId, projectRaw, authUserIdFromAuth(auth));
    if (resolved.status === "invalid") {
      return NextResponse.json({ error: "project_id 参数无效", code: "INVALID_PROJECT_ID" }, { status: 400 });
    }
    if (resolved.status === "not_found") {
      return NextResponse.json({ error: "未找到该项目", code: "PROJECT_NOT_FOUND" }, { status: 404 });
    }
    if (resolved.status === "owned") projectId = resolved.project.id;
  }

  const actions = await listFindingActionDetails(userId, {
    domain,
    status: status || undefined,
    projectId,
  });
  return NextResponse.json({ data: { actions } });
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

  const domain = String(body.domain ?? "").trim().toLowerCase();
  if (!domain) {
    return NextResponse.json({ error: "缺少 domain 参数", code: "MISSING_DOMAIN" }, { status: 400 });
  }

  const findingIdsRaw = Array.isArray(body.findingIds) ? body.findingIds : [];
  const parsedFindingIds = findingIdsRaw.map((n) => Number(n));
  // 批量关联：任一 findingId 非正整数即整体拒绝，不静默丢弃（避免部分写入）
  if (parsedFindingIds.some((n) => !Number.isInteger(n) || n <= 0)) {
    return NextResponse.json({ error: "findingIds 参数无效", code: "INVALID_ID" }, { status: 400 });
  }
  const findingIds = parsedFindingIds;

  // H-1：projectId 必须归属当前用户（支持数字 id / 数字字符串 / Supabase UUID）
  const resolvedProject = await resolveOptionalProjectRef(userId, body.projectId, authUserIdFromAuth(auth));
  if (resolvedProject.status === "invalid") {
    return NextResponse.json({ error: "projectId 参数无效", code: "INVALID_PROJECT_ID" }, { status: 400 });
  }
  if (resolvedProject.status === "not_found") {
    return NextResponse.json({ error: "未找到该项目", code: "PROJECT_NOT_FOUND" }, { status: 404 });
  }
  const projectId = resolvedProject.status === "owned" ? resolvedProject.project.id : null;

  const input: CreateFindingActionInput = {
    domain,
    projectId,
    findingIds,
    title: typeof body.title === "string" ? body.title : undefined,
    description: typeof body.description === "string" ? body.description : undefined,
    priority:
      body.priority === "low" || body.priority === "medium" || body.priority === "high"
        ? body.priority
        : undefined,
    owner: typeof body.owner === "string" ? body.owner : undefined,
    dueDate: typeof body.dueDate === "string" ? body.dueDate : undefined,
    note: typeof body.note === "string" ? body.note : undefined,
    executionNote: typeof body.executionNote === "string" ? body.executionNote : undefined,
    actionType: typeof body.actionType === "string" ? body.actionType : undefined,
  };

  try {
    const { duplicate, detail } = await createFindingAction(userId, input);
    return NextResponse.json(
      { data: detail, duplicate },
      { status: duplicate ? 200 : 201 }
    );
  } catch (e) {
    return errorResponse(e);
  }
}

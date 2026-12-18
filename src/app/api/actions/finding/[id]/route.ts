// ===== /api/actions/finding/[id] =====
// GET   ：行动详情（描述、关联问题、操作记录、当前状态、最近验证结果、下一步）
// PATCH ：更新状态/备注/负责人/截止日期等（服务端状态机校验；verified 只能由复验写入）

import { NextResponse } from "next/server";
import { requireTursoIdentity } from "@/lib/identity/require-turso";
import { requireAuthOrDemo } from "@/lib/auth";
import {
  FindingActionError,
  getFindingActionDetail,
  updateFindingActionForUser,
} from "@/lib/seo/finding-actions";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function errorResponse(e: unknown) {
  if (e instanceof FindingActionError) {
    return NextResponse.json({ error: e.message, code: e.code }, { status: e.status });
  }
  return NextResponse.json({ error: "行动操作失败", code: "ACTION_FAILED" }, { status: 500 });
}

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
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
  const { id: idStr } = await params;
  const id = Number(idStr);
  if (!Number.isInteger(id) || id <= 0) {
    return NextResponse.json({ error: "id 无效", code: "INVALID_ID" }, { status: 400 });
  }
  const detail = await getFindingActionDetail(userId, id);
  if (!detail) {
    return NextResponse.json({ error: "行动不存在", code: "ACTION_NOT_FOUND" }, { status: 404 });
  }
  return NextResponse.json({ data: detail });
}

export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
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
  const { id: idStr } = await params;
  const id = Number(idStr);
  if (!Number.isInteger(id) || id <= 0) {
    return NextResponse.json({ error: "id 无效", code: "INVALID_ID" }, { status: 400 });
  }

  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: "请求体格式错误，需要 JSON", code: "INVALID_JSON" }, { status: 400 });
  }

  // H-1：行动更新只允许状态/备注等白名单字段；任何关联字段变更一律显式拒绝
  const RELATION_FIELDS = [
    "findingIds",
    "finding_ids",
    "projectId",
    "project_id",
    "auditId",
    "audit_id",
    "lastVerifiedAuditId",
    "last_verified_audit_id",
    "domain",
  ];
  if (RELATION_FIELDS.some((key) => Object.prototype.hasOwnProperty.call(body, key))) {
    return NextResponse.json(
      { error: "行动更新不支持修改关联资源", code: "BAD_REQUEST" },
      { status: 400 }
    );
  }

  try {
    const detail = await updateFindingActionForUser(userId, id, {
      status: typeof body.status === "string" ? body.status : undefined,
      note: typeof body.note === "string" ? body.note : undefined,
      executionNote: typeof body.executionNote === "string" ? body.executionNote : undefined,
      owner: typeof body.owner === "string" ? body.owner : undefined,
      dueDate: typeof body.dueDate === "string" ? body.dueDate : undefined,
      priority: typeof body.priority === "string" ? body.priority : undefined,
      title: typeof body.title === "string" ? body.title : undefined,
      description: typeof body.description === "string" ? body.description : undefined,
      dismissedReason: typeof body.dismissedReason === "string" ? body.dismissedReason : undefined,
    });
    return NextResponse.json({ data: detail });
  } catch (e) {
    return errorResponse(e);
  }
}

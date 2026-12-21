// /api/reports — 报告列表与创建（不影响现有 /api/reports/stats 等子路由）
// H-1：project_id / data_json.auditId 必须归属当前用户，否则 404（不泄露他人资源是否存在）。

import { NextResponse } from "next/server";
import { requireTursoIdentity, authUserIdFromAuth } from "@/lib/identity/require-turso";
import {
  createReport,
  listReports,
  ReportOwnershipError,
  type ReportType,
} from "@/lib/db";
import { requireAuthOrDemo } from "@/lib/auth";
import { resolveOptionalProjectRef } from "@/lib/project-ref";
import { errorBody, reportProductError, resolveRequestId } from "@/lib/observability/errors";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const VALID_TYPES: ReportType[] = ["ranking", "audit", "content", "weekly"];

/** GET /api/reports?project_id=123 — 报告列表 */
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
  const projectIdRaw = searchParams.get("project_id");
  let projectId: number | undefined;
  if (projectIdRaw !== null && projectIdRaw.trim() !== "") {
    const resolved = await resolveOptionalProjectRef(userId, projectIdRaw, authUserIdFromAuth(auth));
    if (resolved.status === "invalid") {
      return NextResponse.json({ error: "project_id 参数无效", code: "INVALID_PROJECT_ID" }, { status: 400 });
    }
    if (resolved.status === "not_found") {
      return NextResponse.json({ error: "未找到该项目", code: "PROJECT_NOT_FOUND" }, { status: 404 });
    }
    if (resolved.status === "owned") projectId = resolved.project.id;
  }

  try {
    const reports = await listReports(userId, projectId);
    return NextResponse.json({ data: reports });
  } catch (e) {
    const requestId = await reportProductError({
      code: "REPORT_READ_FAILED",
      requestId: resolveRequestId(req),
      error: e,
      meta: { op: "list" },
    });
    return NextResponse.json(errorBody("报告读取失败，请稍后重试", "REPORT_READ_FAILED", requestId), { status: 500 });
  }
}

/** POST /api/reports — 创建报告记录 */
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
    return NextResponse.json({ error: "请求体格式错误", code: "INVALID_JSON" }, { status: 400 });
  }

  const type = String(body.type ?? "") as ReportType;
  const title = String(body.title ?? "").trim();
  const dataJson = String(body.data_json ?? "");

  if (!VALID_TYPES.includes(type)) {
    return NextResponse.json({ error: "type 必须是 ranking/audit/content/weekly", code: "REPORT_TYPE_INVALID" }, { status: 400 });
  }
  if (!title) {
    return NextResponse.json({ error: "title 不能为空", code: "TITLE_REQUIRED" }, { status: 400 });
  }
  if (!dataJson) {
    return NextResponse.json({ error: "data_json 不能为空", code: "DATA_JSON_REQUIRED" }, { status: 400 });
  }

  const resolved = await resolveOptionalProjectRef(userId, body.project_id, authUserIdFromAuth(auth));
  if (resolved.status === "invalid") {
    return NextResponse.json({ error: "project_id 参数无效", code: "INVALID_PROJECT_ID" }, { status: 400 });
  }
  if (resolved.status === "not_found") {
    return NextResponse.json({ error: "未找到该项目", code: "PROJECT_NOT_FOUND" }, { status: 404 });
  }
  const projectId = resolved.status === "owned" ? resolved.project.id : null;

  try {
    const id = await createReport(userId, projectId, type, title, dataJson);
    return NextResponse.json({ data: { id } }, { status: 201 });
  } catch (e) {
    if (e instanceof ReportOwnershipError) {
      return NextResponse.json({ error: e.message, code: e.code }, { status: e.status });
    }
    const requestId = await reportProductError({
      code: "REPORT_SAVE_FAILED",
      requestId: resolveRequestId(req),
      error: e,
      meta: { op: "create" },
    });
    return NextResponse.json(
      errorBody("创建报告失败", "REPORT_CREATE_FAILED", requestId),
      { status: 500 }
    );
  }
}

// /api/reports/[id] — 删除报告

import { NextResponse } from "next/server";
import { requireTursoIdentity } from "@/lib/identity/require-turso";
import { deleteReport, getReport } from "@/lib/db";
import { requireAuthOrDemo } from "@/lib/auth";
import { errorBody, reportProductError, resolveRequestId } from "@/lib/observability/errors";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function DELETE(
  _req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const auth = await requireAuthOrDemo();
  if (!auth.allowed) {
    return NextResponse.json({ error: auth.error, code: "AUTH_REQUIRED" }, { status: 401 });
  }
  const { id: idStr } = await params;
  const id = Number(idStr);
  if (!Number.isFinite(id)) {
    return NextResponse.json({ error: "id 无效", code: "INVALID_ID" }, { status: 400 });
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
  try {
    const existing = await getReport(userId, id);
    if (!existing) {
      return NextResponse.json({ error: "报告不存在", code: "REPORT_NOT_FOUND" }, { status: 404 });
    }

    await deleteReport(userId, id);
    return NextResponse.json({ data: { deleted: true, id } });
  } catch (e) {
    const requestId = await reportProductError({
      code: "REPORT_READ_FAILED",
      requestId: resolveRequestId(_req),
      error: e,
      meta: { op: "delete" },
    });
    return NextResponse.json(errorBody("报告操作失败，请稍后重试", "REPORT_DELETE_FAILED", requestId), { status: 500 });
  }
}

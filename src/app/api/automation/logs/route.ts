// ===== /api/automation/logs =====
// GET：返回最近 50 条自动化日志

import { NextResponse } from "next/server";
import { requireTursoIdentity } from "@/lib/identity/require-turso";
import { listAutomationLogs } from "@/lib/db";
import { requireAuthOrDemo } from "@/lib/auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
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
  const { searchParams } = new URL(request.url);
  const limitParam = searchParams.get("limit");
  const limit = limitParam ? Math.min(Math.max(parseInt(limitParam, 10) || 50, 1), 200) : 50;

  const logs = await listAutomationLogs(userId, limit);
  return NextResponse.json({ data: logs });
}

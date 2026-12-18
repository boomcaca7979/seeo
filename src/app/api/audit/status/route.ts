// ===== GET /api/audit/status?id=xx =====
// 轮询审计进度：返回当前状态、已爬页面数、健康分（完成时）

import { NextResponse } from "next/server";
import { getAuditById } from "@/lib/db";
import { requireAuthAllowGuest, guestUserId } from "@/lib/auth";
import { requireTursoIdentity } from "@/lib/identity/require-turso";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const auth = await requireAuthAllowGuest();
  if (!auth.allowed) {
    return NextResponse.json({ error: auth.error, code: "AUTH_REQUIRED" }, { status: 401 });
  }
  // 与 /api/audit/start 同源：登录按账号、访客按服务端签发的 HttpOnly Guest Session Cookie（guest:{token}，不再使用 IP）
  // 双身份（策略 B）：登录用户审计归属键 = tursoUserId；访客走 H-7 令牌
  let userId: string;
  if (auth.user) {
    const tursoIdentity = requireTursoIdentity(auth);
    if (!tursoIdentity.ok) {
      return NextResponse.json(
        { error: "service_unavailable", reason: tursoIdentity.reason },
        { status: 503 },
      );
    }
    userId = tursoIdentity.userId;
  } else {
    userId = guestUserId(req);
  }
  const { searchParams } = new URL(req.url);
  const idParam = searchParams.get("id");
  if (!idParam) {
    return NextResponse.json({ error: "缺少 id 参数", code: "MISSING_ID" }, { status: 400 });
  }
  const id = Number(idParam);
  if (!Number.isInteger(id) || id <= 0) {
    return NextResponse.json({ error: "id 参数无效", code: "INVALID_ID" }, { status: 400 });
  }

  const audit = await getAuditById(userId, id);
  if (!audit) {
    return NextResponse.json({ error: "审计记录不存在", code: "AUDIT_NOT_FOUND" }, { status: 404 });
  }

  return NextResponse.json({
    data: {
      id: audit.id,
      domain: audit.domain,
      status: audit.status,
      pagesCrawled: audit.pages_crawled,
      healthScore: audit.health_score,
      errors: audit.errors,
      warnings: audit.warnings,
      notices: audit.notices,
      startedAt: audit.started_at,
      finishedAt: audit.finished_at,
    },
  });
}

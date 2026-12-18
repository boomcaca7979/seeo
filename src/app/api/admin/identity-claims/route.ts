// ===== /api/admin/identity-claims =====
// Owner 审核历史身份认领申请（策略 B）。
//
// 安全边界：
//   - checkAdmin() fail-closed（ADMIN_USER_IDS 白名单 + Supabase 会话）；
//   - reviewed_by 一律取服务端解析的管理员身份，绝不信任客户端字段；
//   - 审批走 0017 RPC（原子：申请状态 + identity_map 写入同事务）；
//   - B 级必须 review note；旧身份必须是 UUID（拒绝 guest/demo/任意字符串）。

import { NextResponse } from "next/server";
import { checkAdmin } from "@/lib/admin/auth";
import {
  listClaimsForOwner,
  listActiveMappings,
  approveIdentityClaim,
  rejectIdentityClaim,
  revokeIdentityMapping,
  getClaimApplicantProfile,
} from "@/lib/identity/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const guard = await checkAdmin();
  if (!guard.ok) {
    return NextResponse.json({ error: guard.error, code: guard.code }, { status: guard.status });
  }
  const [claims, mappings] = await Promise.all([
    listClaimsForOwner(),
    listActiveMappings(),
  ]);
  if (claims === null || mappings === null) {
    return NextResponse.json(
      { error: "身份服务暂不可用（0017 迁移可能未应用）", code: "SERVICE_UNAVAILABLE" },
      { status: 503 }
    );
  }
  // 附加申请人资料（Owner 审核需要看到申请者邮箱与验证状态）
  const withProfiles = await Promise.all(
    claims.map(async (c) => {
      const profile = await getClaimApplicantProfile(c.authUserId);
      return { ...c, applicantEmail: profile?.email ?? null, emailConfirmed: profile?.emailConfirmed ?? false };
    })
  );
  return NextResponse.json({ data: { claims: withProfiles, mappings } });
}

export async function POST(req: Request) {
  const guard = await checkAdmin();
  if (!guard.ok) {
    return NextResponse.json({ error: guard.error, code: guard.code }, { status: guard.status });
  }
  // reviewed_by 必须来自服务端解析的管理员身份
  const reviewedBy = guard.identity.email;

  let body: {
    action?: unknown;
    requestId?: unknown;
    oldUserId?: unknown;
    confidence?: unknown;
    reviewNote?: unknown;
    reason?: unknown;
  };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: "请求体格式错误", code: "INVALID_JSON" }, { status: 400 });
  }

  const action = body.action;
  if (action === "approve") {
    if (
      typeof body.requestId !== "string" ||
      typeof body.oldUserId !== "string" ||
      typeof body.reviewNote !== "string" ||
      (body.confidence !== "A" && body.confidence !== "B")
    ) {
      return NextResponse.json({ error: "参数无效", code: "INVALID_INPUT" }, { status: 400 });
    }
    const result = await approveIdentityClaim(
      {
        requestId: body.requestId,
        oldUserId: body.oldUserId,
        confidence: body.confidence,
        reviewNote: body.reviewNote,
      },
      reviewedBy
    );
    if (!result.ok) {
      return NextResponse.json(
        { error: result.message, code: result.code },
        { status: result.code === "MIGRATION_MISSING" ? 503 : 409 }
      );
    }
    return NextResponse.json({ data: { ok: true, mappingId: result.mappingId } });
  }

  if (action === "reject") {
    if (typeof body.requestId !== "string" || typeof body.reviewNote !== "string") {
      return NextResponse.json({ error: "参数无效", code: "INVALID_INPUT" }, { status: 400 });
    }
    const result = await rejectIdentityClaim(body.requestId, reviewedBy, body.reviewNote);
    if (!result.ok) {
      return NextResponse.json({ error: result.message, code: result.code }, { status: 409 });
    }
    return NextResponse.json({ data: { ok: true } });
  }

  if (action === "revoke") {
    if (typeof body.oldUserId !== "string" || typeof body.reason !== "string") {
      return NextResponse.json({ error: "参数无效", code: "INVALID_INPUT" }, { status: 400 });
    }
    const result = await revokeIdentityMapping(body.oldUserId, reviewedBy, body.reason);
    if (!result.ok) {
      return NextResponse.json({ error: result.message, code: result.code }, { status: 409 });
    }
    return NextResponse.json({ data: { ok: true } });
  }

  return NextResponse.json({ error: "未知操作", code: "INVALID_ACTION" }, { status: 400 });
}

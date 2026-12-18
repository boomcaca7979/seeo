// ===== POST /api/audit/claim =====
// 注册/登录成功后调用：把**当前浏览器访客会话**（服务端签发的 HttpOnly 会话令牌，
// 归属键 guest:{token}）近 24h 内创建的审计记录转移到当前账号
// （Free SEO Audit 漏斗的「先审计 → 后注册」衔接步骤）。
//
// H-7 安全边界：
//   - 必须是真实登录用户（未登录 / demo 模式不迁移任何数据）；
//   - 访客来源只能是当前请求携带的 guest 会话 Cookie —— 不接受客户端传入的
//     guest 标识、IP 头归属或仅凭 domain 认领他人数据；
//   - 可选 domain 必须通过统一域名规范化（非法 → 400 INVALID_DOMAIN），
//     只认领该域名下的记录；
//   - 其余归属/项目一致性校验在 claimGuestAudits 内完成（服务端查询，不信任入参）。

import { NextResponse } from "next/server";
import { claimGuestAudits } from "@/lib/db";
import { requireAuthOrDemo, readGuestSessionToken, guestOwnerIdFromToken } from "@/lib/auth";
import { requireTursoIdentity } from "@/lib/identity/require-turso";
import { isAuthEnabled } from "@/lib/auth-config";
import { normalizeDomain } from "@/lib/seo/domain";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  const auth = await requireAuthOrDemo();
  if (!auth.allowed) {
    return NextResponse.json({ error: auth.error, code: "AUTH_REQUIRED" }, { status: 401 });
  }
  // 演示模式无账号体系，无需认领
  if (!isAuthEnabled || !auth.user) {
    return NextResponse.json({ data: { moved: 0 } });
  }

  let domain: string | undefined;
  try {
    const body = (await req.json()) as { domain?: unknown };
    if (body?.domain !== undefined && body.domain !== null && body.domain !== "") {
      if (typeof body.domain !== "string") {
        return NextResponse.json(
          { error: "domain 参数无效，如 example.com", code: "INVALID_DOMAIN" },
          { status: 400 }
        );
      }
      const raw = body.domain.trim();
      if (raw) {
        const normalized = normalizeDomain(raw);
        if (!normalized) {
          return NextResponse.json(
            { error: "domain 参数无效，如 example.com", code: "INVALID_DOMAIN" },
            { status: 400 }
          );
        }
        domain = normalized;
      }
    }
  } catch {
    // 无 body 时按全量认领处理（仍仅限当前访客会话 Cookie 名下记录）
  }

  // 只迁移当前浏览器访客会话名下的数据；无合法会话 Cookie 时不迁移任何内容
  const token = readGuestSessionToken(req);
  if (!token) {
    return NextResponse.json({ data: { moved: 0 } });
  }

  try {
    // 认领目标 = 解析后的 tursoUserId（策略 B）：guest 审计并入该账号在 Turso
    // 的实际归属键名下；已认领旧身份的用户归入旧 UUID 命名空间。
    // fail-closed：解析不可用时不迁移任何数据（保守，可重试）。
    const turso = requireTursoIdentity(auth);
    if (!turso.ok) {
      return NextResponse.json(
        { error: "service_unavailable", reason: turso.reason },
        { status: 503 }
      );
    }
    const moved = await claimGuestAudits(guestOwnerIdFromToken(token), turso.userId, domain);
    // 激活判定：认领后即拥有已完成的审计（激活定义：注册用户第一次拥有已完成的审计）
    if (moved > 0) {
      try {
        const { trackActivationIfFirst } = await import("@/lib/analytics/server");
        // analytics 属 Supabase 域，用 authUserId
        await trackActivationIfFirst(auth.user!.id);
      } catch {
        // analytics 失败不影响认领
      }
    }
    return NextResponse.json({ data: { moved } });
  } catch {
    return NextResponse.json({ error: "认领审计记录失败", code: "AUDIT_CLAIM_FAILED" }, { status: 500 });
  }
}

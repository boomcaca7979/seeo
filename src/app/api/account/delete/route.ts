// ===== POST /api/account/delete =====
// 用户侧账户删除（R22 新增，依赖 Staging 已验证的 0017/0018）。
//
// 安全边界：
//   - 目标 UUID 一律取自服务端认证会话（requireAuth），绝不信任客户端字段；
//   - 普通用户不直接接触 purge RPC：服务端先核对 identity_map 行，
//     仅当存在映射行时才以 service_role 调用 0018 的 purge_deleted_user_identity；
//   - 重新验证：要求当前密码，服务端用 Supabase signInWithPassword 复核；
//   - 删除顺序强制「先归档映射（purge）→ 再删 Auth 用户」，
//     purge 失败绝不进入 deleteUser（避免映射无法归档的半删除状态）；
//   - 审计：0018 归档表快照行带 purge_reason="user_self_deletion"。
//
// 数据边界（产品文案必须如实）：
//   - 本流程删除 Supabase Auth 账户 + profiles 级联，并归档身份映射；
//   - 不会擦除 Production Turso 历史业务数据（映射撤销后用户不再可访问，
//     但数据本体保留——这与 0018「归档而非擦除」的语义一致）；
//   - 不处理退款/取消 Creem 订阅；未到期权益随账户删除而失效，不予退款。

import { NextResponse } from "next/server";
import { requireAuth } from "@/lib/auth";
import { resolveIdentityContext } from "@/lib/identity/context";
import { getAdminClient } from "@/lib/supabase/admin";
import { createServer } from "@/lib/supabase/server";
import { purgeProductEventsForDeletedAccount } from "@/lib/analytics/product-events";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const CONFIRM_WORD = "DELETE";
const PURGE_REASON = "user_self_deletion";

function jsonError(code: string, status: number, message?: string | null) {
  return NextResponse.json({ error: code, message: message ?? null }, { status });
}

export async function POST(req: Request) {
  // 1. 请求体：二次确认词 + 当前密码
  let body: { confirmation?: unknown; password?: unknown };
  try {
    body = await req.json();
  } catch {
    return jsonError("invalid_body", 400);
  }
  if (body.confirmation !== CONFIRM_WORD) {
    return jsonError("invalid_confirmation", 400);
  }
  const password = typeof body.password === "string" ? body.password : "";
  if (!password) {
    return jsonError("password_required", 400);
  }

  // 2. 会话鉴权（demo 模式无真实账户可删）
  const auth = await requireAuth();
  if (!auth.allowed || !auth.user) {
    return jsonError("unauthorized", 401);
  }
  if (auth.skip) {
    return jsonError("demo_mode", 400);
  }
  const authUserId = auth.user.id;

  // 3. service_role 客户端（身份核对 / purge / 删除都必需）
  const admin = getAdminClient();
  if (!admin) {
    return jsonError("service_unavailable", 503, "admin client unavailable");
  }

  // 4. 重新验证当前密码（防会话被劫持后的静默删除）
  const { data: userData, error: userErr } = await admin.auth.admin.getUserById(authUserId);
  const email = userData?.user?.email ?? null;
  if (userErr || !email) {
    return jsonError("identity_lookup_failed", 503);
  }
  const server = await createServer();
  const { error: pwErr } = await server.auth.signInWithPassword({ email, password });
  if (pwErr) {
    return jsonError("invalid_credentials", 401);
  }

  // 5. 身份映射核对：fail-closed —— 查询失败时不删除
  const identity = await resolveIdentityContext(authUserId);
  if (!identity.tursoAvailable) {
    return jsonError("identity_unavailable", 503, identity.unavailableReason ?? null);
  }

  // 6. 存在 identity_map 行（active 或 revoked）→ 先 purge 归档，失败则终止
  let mappingArchived = 0;
  const { data: mapRows, error: mapErr } = await admin
    .from("identity_map")
    .select("id")
    .eq("new_auth_user_id", authUserId);
  if (mapErr) {
    return jsonError("identity_unavailable", 503, "identity_map query failed");
  }
  if (Array.isArray(mapRows) && mapRows.length > 0) {
    const { data: purged, error: purgeErr } = await admin.rpc(
      "purge_deleted_user_identity",
      { p_user_id: authUserId, p_reason: PURGE_REASON }
    );
    if (purgeErr || typeof purged !== "number") {
      return jsonError("purge_failed", 503);
    }
    mappingArchived = purged;
  }

  // 7. 映射已归档（或本就无映射）→ 删除 Auth 用户（profiles 级联）
  const { error: delErr } = await admin.auth.admin.deleteUser(authUserId);
  if (delErr) {
    return jsonError("delete_failed", 503);
  }

  // R29：账户删除后清理可关联到该用户的第一方产品行为事件（best-effort，绝不回滚已完成的删除）。
  // Supabase 侧 product_feedback 随 auth.users 外键 ON DELETE CASCADE 一并删除。
  // 说明：R22 既定边界不变——Turso 历史业务数据本体（项目/审计等）不在此流程擦除。
  if (identity.tursoAvailable && identity.tursoUserId) {
    await purgeProductEventsForDeletedAccount(identity.tursoUserId);
  }

  return NextResponse.json({ ok: true, mappingArchived });
}

// ===== Turso 身份取值 helper（API route 统一入口）=====
//
// 用法（替代旧的 `const userId = auth.user?.id ?? "demo-user"`）：
//
//   const turso = requireTursoIdentity(auth);
//   if (!turso.ok) {
//     return NextResponse.json(
//       { error: "service_unavailable", reason: turso.reason },
//       { status: 503 }
//     );
//   }
//   const userId = turso.userId; // → 仅可传给 Turso 面（db 层 / 服务层）
//
// Supabase 面（profiles / orders / plan / metadata）继续使用 auth.user.id。

import type { AuthResult } from "@/lib/auth";

export type TursoIdentityResult =
  | { ok: true; userId: string; mappingStatus: string }
  | { ok: false; reason: string };

/**
 * 从 AuthResult 提取 Turso 业务数据归属键。
 * fail-closed：解析不可用时返回 ok=false（调用方必须 503，不得降级）。
 */
export function requireTursoIdentity(auth: AuthResult): TursoIdentityResult {
  // 未通过鉴权：不允许任何数据访问
  if (!auth.allowed) return { ok: false, reason: "not_authenticated" };

  // 演示模式（skip）：沿用旧 route 语义 —— user.id 优先（兼容既有测试构造
  // 「skip + 自定义 user.id」），真实演示模式 user=null 时回退 demo-user
  if (auth.skip) {
    return { ok: true, userId: auth.user?.id ?? "demo-user", mappingStatus: "demo" };
  }

  const identity = auth.identity;
  if (!identity || !identity.tursoAvailable || !identity.tursoUserId) {
    return {
      ok: false,
      reason: identity?.unavailableReason ?? "identity_unavailable",
    };
  }
  return {
    ok: true,
    userId: identity.tursoUserId,
    mappingStatus: identity.mappingStatus,
  };
}

/**
 * 已登录用户的 Supabase 域身份（profiles / orders / plan / metadata）。
 * 未登录/演示模式返回 null（调用方按原逻辑处理）。
 */
export function authUserIdFromAuth(auth: AuthResult): string | null {
  return auth.user?.id ?? null;
}

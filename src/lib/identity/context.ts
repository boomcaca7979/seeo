// ===== 双身份解析层（策略 B）=====
//
// 身份域划分：
//   authUserId  —— Supabase Auth UUID。profiles / orders / RLS / Creem metadata /
//                  plan 判定 / 管理权限，一律使用此身份，永不覆盖。
//   legacyUserId —— 经 Owner 审核激活的旧 Turso user_id（identity_map.active）。
//   tursoUserId —— 当前请求访问 Turso 38 张业务表的实际归属键。
//
// 解析规则（fail-closed）：
//   - identity_map 无记录 / pending_review / revoked → unmapped：
//     tursoUserId = authUserId（新用户独立命名空间；revoked 后原始数据不动）。
//   - active 映射 → tursoUserId = old_user_id。
//   - Supabase 查询失败 / 超时 / identity_map 表不存在（迁移未应用）→
//     mapping_unavailable：**不假装没有映射、不静默降级写入新 UUID**，
//     tursoUserId 置空，Turso 业务请求必须返回可识别的 503。
//     完全不依赖 Turso 的认证/账户功能不受影响。
//
// 缓存纪律：不使用进程内缓存（撤销必须立即生效）；每次请求权威解析。
//
// 日志纪律：只记状态与失败类型；UUID 仅前 8 位，禁止输出邮箱/evidence。

import { getAdminClient } from "@/lib/supabase/admin";
import { isAuthEnabled } from "@/lib/auth-config";

export type MappingStatus =
  | "unmapped"
  | "active"
  | "revoked"
  | "guest"
  | "demo"
  | "unavailable";

export interface UserIdentityContext {
  /** Supabase Auth UUID（新身份，永不覆盖） */
  authUserId: string;
  /** 经审核激活的旧 Turso 身份；未认领为 null */
  legacyUserId: string | null;
  /** Turso 业务数据访问键；解析不可用时为 null（fail-closed） */
  tursoUserId: string | null;
  mappingStatus: MappingStatus;
  /** Turso 面是否可用（unavailable 时调用方必须返回 503，不得降级写入） */
  tursoAvailable: boolean;
  /** unavailable 时的失败类型（用于日志与响应码，不含敏感值） */
  unavailableReason?: string;
}

/** 解析失败的稳定错误类型（进入日志与 API 响应，不含敏感值） */
export const IDENTITY_UNAVAILABLE = "identity_mapping_unavailable" as const;

/** UUID v4 形态（旧 Turso 真实用户身份校验；guest:/demo/任意字符串不匹配） */
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isUuidLike(value: string): boolean {
  return UUID_RE.test(value);
}

/** 演示模式身份（isAuthEnabled=false 全站唯一身份） */
export function demoIdentity(): UserIdentityContext {
  return {
    authUserId: "demo-user",
    legacyUserId: null,
    tursoUserId: "demo-user",
    mappingStatus: "demo",
    tursoAvailable: true,
  };
}

/** 访客身份（H-7 会话令牌；不经过 identity_map，永不认领） */
export function guestIdentity(ownerId: string): UserIdentityContext {
  return {
    authUserId: ownerId,
    legacyUserId: null,
    tursoUserId: ownerId,
    mappingStatus: "guest",
    tursoAvailable: true,
  };
}

function unmapped(authUserId: string): UserIdentityContext {
  return {
    authUserId,
    legacyUserId: null,
    tursoUserId: authUserId,
    mappingStatus: "unmapped",
    tursoAvailable: true,
  };
}

function unavailable(
  authUserId: string,
  reason: string
): UserIdentityContext {
  return {
    authUserId,
    legacyUserId: null,
    tursoUserId: null,
    mappingStatus: "unavailable",
    tursoAvailable: false,
    unavailableReason: reason,
  };
}

/**
 * 判定 Postgres 错误是否为「表不存在」（迁移 0017 未应用）。
 * fail-closed：迁移未应用时 Turso 面不可用，绝不静默按 unmapped 继续。
 */
function isMissingRelationError(error: unknown): boolean {
  const code =
    (error as { code?: string; error?: { code?: string } } | null)?.code ??
    (error as { error?: { code?: string } } | null)?.error?.code;
  return code === "42P01" || code === "PGRST205";
}

/**
 * 权威解析当前登录用户的 Turso 身份。
 * 每次调用实时查询 identity_map（service_role），撤销立即生效，无进程内缓存。
 */
export async function resolveIdentityContext(
  authUserId: string
): Promise<UserIdentityContext> {
  // 演示模式关闭时不会有 identity_map 依赖；非 UUID 形态（防御）直接 unmapped
  if (!isAuthEnabled) return demoIdentity();
  if (!isUuidLike(authUserId)) {
    // 非 UUID 的 authUserId 不可能是旧 Turso 真实身份，也查不了映射表
    return unmapped(authUserId);
  }

  const admin = getAdminClient();
  if (!admin) {
    // service_role 不可用 = 无法判断是否存在 active 映射 → fail-closed
    return unavailable(authUserId, "admin_client_unavailable");
  }

  try {
    const { data, error } = await admin
      .from("identity_map")
      .select("old_user_id, mapping_status")
      .eq("new_auth_user_id", authUserId)
      .eq("mapping_status", "active")
      .limit(1);

    if (error) {
      if (isMissingRelationError(error)) {
        // identity_map 表不存在（0017 未应用）：fail-closed，禁止静默降级
        return unavailable(authUserId, "identity_map_missing");
      }
      return unavailable(authUserId, "mapping_query_failed");
    }

    const row = data?.[0];
    if (row?.mapping_status === "active" && typeof row.old_user_id === "string") {
      const legacy = row.old_user_id;
      if (!isUuidLike(legacy)) {
        // 数据异常（identity_map 被绕过写入）：fail-closed，交人工处理
        return unavailable(authUserId, "mapping_corrupt");
      }
      return {
        authUserId,
        legacyUserId: legacy,
        tursoUserId: legacy,
        mappingStatus: "active",
        tursoAvailable: true,
      };
    }
    return unmapped(authUserId);
  } catch {
    return unavailable(authUserId, "mapping_query_failed");
  }
}

/**
 * 反向解析：Turso 身份 → Supabase Auth 身份（automation cron 查 plan 用）。
 * 规则：
 *   - 存在 active 映射 → 返回对应 authUserId
 *   - 身份本身是 UUID（新账户自建数据）→ 原样返回
 *   - guest / demo / 非 UUID → 不可解析为付费身份（返回 null，绝不给付费套餐）
 *   - 查询失败 → 抛出（调用方记录后安全跳过该用户，不得降级放行付费能力）
 */
export async function resolveAuthUserIdFromTurso(
  tursoUserId: string
): Promise<string | null> {
  if (!isUuidLike(tursoUserId)) return null; // guest:*/demo-user 等
  const admin = getAdminClient();
  if (!admin) throw new Error(IDENTITY_UNAVAILABLE);
  try {
    const { data, error } = await admin
      .from("identity_map")
      .select("new_auth_user_id")
      .eq("old_user_id", tursoUserId)
      .eq("mapping_status", "active")
      .limit(1);
    if (error) {
      if (isMissingRelationError(error)) {
        // 表不存在 = 迁移未应用。Turso 内的 UUID 身份与新 Auth 同值（历史行为），
        // 直接原样返回；非 UUID 已在上方拦截。
        return tursoUserId;
      }
      throw new Error(IDENTITY_UNAVAILABLE);
    }
    return data?.[0]?.new_auth_user_id ?? tursoUserId;
  } catch (e) {
    if ((e as Error).message === IDENTITY_UNAVAILABLE) throw e;
    throw new Error(IDENTITY_UNAVAILABLE);
  }
}

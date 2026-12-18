// ===== 双身份解析层（策略 B）=====
//
// 身份域划分：
//   authUserId  —— Supabase Auth UUID。profiles / orders / RLS / Creem metadata /
//                  plan 判定 / 管理权限，一律使用此身份，永不覆盖。
//   legacyUserId —— 经 Owner 审核激活的旧 Turso user_id（identity_map.active）。
//   tursoUserId —— 当前请求访问 Turso 业务表的实际归属键。
//
// 解析规则（fail-closed）：
//   - identity_map 存在 active 映射 → tursoUserId = old_user_id（legacy，优先级最高）。
//   - 未映射（含 revoked / pending_review）→ 由服务端生成独立随机 UUID 作为
//     tursoUserId（native_turso_identity，0019）：与 authUserId 不同、与邮箱/IP 无关、
//     不可由客户端传入；首次创建与重复/并发解析幂等（RPC 原子完成）。
//   - 解析失败 / 超时 / 迁移未应用 / RPC 不可用 → mapping_unavailable：
//     绝不回退 tursoUserId = authUserId（fail-closed），Turso 业务请求返回 503。
//     完全不依赖 Turso 的认证/账户功能不受影响。
//
// 缓存纪律：不使用进程内缓存（撤销必须立即生效）；每次请求权威解析。
//
// 日志纪律：只记状态与失败类型；UUID 仅前 8 位，禁止输出邮箱/evidence。

import { randomUUID } from "node:crypto";
import { getAdminClient } from "@/lib/supabase/admin";
import { isAuthEnabled } from "@/lib/auth-config";

export type MappingStatus =
  | "unmapped"
  | "native"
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

function errorCode(error: unknown): string | undefined {
  return (
    (error as { code?: string; error?: { code?: string } } | null)?.code ??
    (error as { error?: { code?: string } } | null)?.error?.code
  );
}

/**
 * 判定 Postgres 错误是否为「表不存在」（迁移未应用）。
 * fail-closed：迁移未应用时 Turso 面不可用，绝不静默降级。
 */
function isMissingRelationError(error: unknown): boolean {
  const code = errorCode(error);
  return code === "42P01" || code === "PGRST205";
}

/**
 * 判定 PostgREST/Postgres 错误是否为「RPC 函数不存在」（0019 未应用）。
 * fail-closed：未应用 native 身份迁移时不得回退到 authUserId。
 */
function isMissingFunctionError(error: unknown): boolean {
  const code = errorCode(error);
  return code === "42883" || code === "PGRST202";
}

interface NativeResolveRow {
  turso_user_id?: unknown;
  mapping_status?: unknown;
}

/**
 * 权威解析当前登录用户的 Turso 身份。
 * 每次调用实时解析（service_role）：
 *   - active 历史映射优先；
 *   - 否则读取/创建 native_turso_identity（独立随机 UUID，幂等并发安全）。
 */
export async function resolveIdentityContext(
  authUserId: string
): Promise<UserIdentityContext> {
  // 演示模式关闭时不会有 identity_map / native 依赖
  if (!isAuthEnabled) return demoIdentity();
  if (!isUuidLike(authUserId)) {
    // 非 UUID 的 authUserId 不可能来自 Supabase Auth；fail-closed，不回退 authUserId
    return unavailable(authUserId, "invalid_auth_user_id");
  }

  const admin = getAdminClient();
  if (!admin) {
    // service_role 不可用 = 无法判断/创建身份 → fail-closed
    return unavailable(authUserId, "admin_client_unavailable");
  }

  try {
    // 候选 tursoUserId 由服务端密码学安全随机生成（UUID v4），绝不由客户端提供；
    // RPC 仅在首次创建且无冲突时采用，冲突时以数据库 gen_random_uuid() 兜底。
    const candidate = randomUUID();
    const { data, error } = await admin.rpc("resolve_turso_user_id", {
      p_auth_user_id: authUserId,
      p_candidate_turso_user_id: candidate,
    });

    if (error) {
      if (isMissingRelationError(error)) {
        return unavailable(authUserId, "identity_map_missing");
      }
      if (isMissingFunctionError(error)) {
        return unavailable(authUserId, "native_identity_missing");
      }
      return unavailable(authUserId, "mapping_query_failed");
    }

    const row: NativeResolveRow | undefined = Array.isArray(data)
      ? (data[0] as NativeResolveRow | undefined)
      : (data as NativeResolveRow | null) ?? undefined;

    const resolved =
      typeof row?.turso_user_id === "string" ? row.turso_user_id : null;
    const status = typeof row?.mapping_status === "string" ? row.mapping_status : null;

    if (!resolved || !isUuidLike(resolved) || !status) {
      return unavailable(authUserId, "mapping_corrupt");
    }

    if (status === "active") {
      return {
        authUserId,
        legacyUserId: resolved,
        tursoUserId: resolved,
        mappingStatus: "active",
        tursoAvailable: true,
      };
    }

    if (status === "native") {
      // 独立随机身份必须与 authUserId 不同（数据库 CHECK 兜底，这里二次校验）
      if (resolved.toLowerCase() === authUserId.toLowerCase()) {
        return unavailable(authUserId, "mapping_corrupt");
      }
      return {
        authUserId,
        legacyUserId: null,
        tursoUserId: resolved,
        mappingStatus: "native",
        tursoAvailable: true,
      };
    }

    return unavailable(authUserId, "mapping_corrupt");
  } catch {
    return unavailable(authUserId, "mapping_query_failed");
  }
}

/**
 * 反向解析：Turso 身份 → Supabase Auth 身份（automation cron / guards 查 plan 用）。
 * 规则：
 *   - identity_map 存在 active 映射 → 返回对应 authUserId
 *   - native_turso_identity 存在 native 映射 → 返回对应 authUserId
 *   - 查无映射 / guest / demo / 非 UUID → null（不可解析为付费身份，绝不给付费套餐）
 *   - 查询失败 / 表缺失 → 抛出（调用方安全降级，绝不回退 tursoUserId 当 authUserId）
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
    if (error) throw new Error(IDENTITY_UNAVAILABLE);
    const legacyAuthUserId = data?.[0]?.new_auth_user_id;
    if (typeof legacyAuthUserId === "string" && isUuidLike(legacyAuthUserId)) {
      return legacyAuthUserId;
    }
    if (legacyAuthUserId != null) throw new Error(IDENTITY_UNAVAILABLE);

    const { data: nativeRows, error: nativeError } = await admin
      .from("native_turso_identity")
      .select("auth_user_id")
      .eq("turso_user_id", tursoUserId)
      .limit(1);
    if (nativeError) throw new Error(IDENTITY_UNAVAILABLE);
    const nativeAuthUserId = nativeRows?.[0]?.auth_user_id;
    if (typeof nativeAuthUserId === "string" && isUuidLike(nativeAuthUserId)) {
      return nativeAuthUserId;
    }
    return null;
  } catch (e) {
    if ((e as Error).message === IDENTITY_UNAVAILABLE) throw e;
    throw new Error(IDENTITY_UNAVAILABLE);
  }
}

// ===== Owner Console 授权层（/admin）=====
//
// 设计原则（R27 安全收口）：
//   1. **身份绑定不可伪造的 Auth User ID**：管理员白名单是服务端环境变量
//      `ADMIN_USER_IDS`（逗号分隔的 Supabase Auth UUID）。邮箱字符串（即使
//      与 ADMIN_EMAILS 相同、即使邮箱已确认）一律不授予管理员权限——
//      mailer_autoconfirm=true 下邮箱可以被任意注册者占用，不能作为身份凭据。
//   2. 不信任 user_metadata / 客户端提交的邮箱、角色或 User ID；用户身份只
//      来自服务端校验过的 Supabase Auth 会话（`auth.getUser()`）。
//   3. **fail-closed**：未配置 ADMIN_USER_IDS、未登录、User ID 不在白名单、
//      或鉴权被关闭（演示模式）—— 一律拒绝。绝不出现"配置缺失即放开"。
//   4. 页面用 `checkAdmin()`；API 用 `checkAdmin()` 返回状态码。
//   5. 首次 Owner 初始化：Owner 注册普通账户后，在服务端配置
//      `ADMIN_USER_IDS=<该账户 Auth User ID>`（或由服务端管理员写入）；
//      不提供任何公开提权接口，也不需要（不允许）永久 bootstrap 入口。

import { createServer } from "@/lib/supabase/server";
import { isAuthEnabled } from "@/lib/auth-config";

/** 管理员用户 ID 白名单环境变量名（逗号分隔的 Supabase Auth UUID） */
export const ADMIN_USER_IDS_ENV = "ADMIN_USER_IDS";

export interface AdminIdentity {
  userId: string;
  email: string;
}

export type AdminGuardResult =
  | { ok: true; identity: AdminIdentity }
  | { ok: false; status: 401 | 403 | 503; code: AdminDenyCode; error: string };

export type AdminDenyCode =
  | "ADMIN_NOT_CONFIGURED"
  | "AUTH_REQUIRED"
  | "NOT_AN_ADMIN";

/** Supabase Auth User ID 形态（UUID）。非 UUID 条目（例如误填的邮箱）一律忽略。 */
const AUTH_USER_ID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** 解析 ADMIN_USER_IDS 白名单（去空、去重、统一小写；只保留 UUID 形态的 Auth User ID） */
export function getAdminUserIds(raw: string | undefined = process.env[ADMIN_USER_IDS_ENV]): string[] {
  return [
    ...new Set(
      (raw ?? "")
        .split(",")
        .map((id) => id.trim().toLowerCase())
        .filter((id) => AUTH_USER_ID_RE.test(id))
    ),
  ];
}

/** 白名单是否已配置（false 时 /admin 完全关闭） */
export function isAdminConfigured(raw?: string): boolean {
  return getAdminUserIds(raw).length > 0;
}

/** User ID 是否在管理员白名单内（空值 / 非 UUID 形态恒 false） */
export function isAdminUserId(
  userId: string | null | undefined,
  raw?: string
): boolean {
  if (!userId) return false;
  const normalized = userId.trim().toLowerCase();
  if (!AUTH_USER_ID_RE.test(normalized)) return false;
  return getAdminUserIds(raw).includes(normalized);
}

/** 读取当前会话身份（未登录 / 鉴权关闭返回 null） */
export async function getCurrentIdentity(): Promise<AdminIdentity | null> {
  if (!isAuthEnabled) return null;
  try {
    const supabase = await createServer();
    const {
      data: { user },
      error,
    } = await supabase.auth.getUser();
    if (error || !user?.id) return null;
    // 邮箱仅用于界面展示 / reviewed_by 审计标签；授权只看 userId，绝不看邮箱
    return { userId: user.id, email: user.email ?? user.id };
  } catch {
    return null;
  }
}

/**
 * 统一的 owner 校验（页面与 API 共用）。
 * 返回失败原因的稳定错误码，调用方各自决定如何呈现。
 */
export async function checkAdmin(): Promise<AdminGuardResult> {
  if (!isAdminConfigured()) {
    return {
      ok: false,
      status: 503,
      code: "ADMIN_NOT_CONFIGURED",
      error: `Owner Console 未启用：请配置 ${ADMIN_USER_IDS_ENV}（逗号分隔的 Auth User ID）。`,
    };
  }
  const identity = await getCurrentIdentity();
  if (!identity) {
    return {
      ok: false,
      status: 401,
      code: "AUTH_REQUIRED",
      error: "请先使用 owner 账号登录。",
    };
  }
  if (!isAdminUserId(identity.userId)) {
    return {
      ok: false,
      status: 403,
      code: "NOT_AN_ADMIN",
      error: "当前账号没有 Owner Console 访问权限。",
    };
  }
  return { ok: true, identity };
}

/** Cron / 运维脚本用的 Bearer 校验（fail-closed；与既有 /api/cron/* 同一防线） */
export function hasCronSecret(req: Request, secret = process.env.CRON_SECRET): boolean {
  if (!secret) return false;
  return req.headers.get("authorization") === `Bearer ${secret}`;
}

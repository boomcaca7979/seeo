// ===== 共享鉴权函数 =====
// 所有 /api/* 路由通过 requireAuthOrDemo 统一鉴权
// 演示模式（isAuthEnabled=false）跳过鉴权，方便本地预览
// P1 改造：返回结果包含 limits，避免 API 重复查询

import { randomBytes } from "node:crypto";
import { createServer } from "@/lib/supabase/server";
import { isAuthEnabled } from "@/lib/auth-config";
import { getPlanLimits, getUserPlan, type PlanLimits } from "@/lib/billing";
import {
  demoIdentity,
  guestIdentity,
  resolveIdentityContext,
  type UserIdentityContext,
} from "@/lib/identity/context";

/** 套餐等级 */
export type PlanTier = "free" | "lite" | "pro";

/** 订阅状态 */
export type SubscriptionStatus =
  | "active"
  | "trialing"
  | "past_due"
  | "canceled"
  | "expired"
  | "inactive";

export interface AuthResult {
  /** createdAt = Supabase Auth 用户创建时间（服务端可信，用于判断是否新注册） */
  user: { id: string; createdAt?: string | null } | null;
  plan: PlanTier;
  subscriptionStatus: SubscriptionStatus;
  /** P1：套餐限制，避免 API 重复查询 */
  limits: PlanLimits;
  allowed: boolean;
  error?: string;
  skip: boolean;
  /**
   * 双身份上下文（策略 B）：
   *   - user.id = authUserId（Supabase 域：profiles/orders/RLS/plan）
   *   - identity.tursoUserId = Turso 38 表业务数据的归属键
   * 解析不可用时 tursoAvailable=false，Turso 业务请求必须返回 503，
   * 不得降级用 authUserId 写入（避免旧用户静默产生第二套数据）。
   */
  identity: UserIdentityContext;
}

/**
 * 严格鉴权：必须登录，演示模式下跳过
 * 返回用户套餐信息（plan / subscriptionStatus / limits）
 */
export async function requireAuth(): Promise<AuthResult> {
  // 演示模式：跳过鉴权，默认 free
  if (!isAuthEnabled) {
    return {
      user: null,
      plan: "free",
      subscriptionStatus: "inactive",
      limits: await getPlanLimits("free"),
      allowed: true,
      skip: true,
      identity: demoIdentity(),
    };
  }

  try {
    const supabase = await createServer();
    const { data: { user }, error } = await supabase.auth.getUser();

    if (error || !user) {
      return {
        user: null,
        plan: "free",
        subscriptionStatus: "inactive",
        limits: await getPlanLimits("free"),
        allowed: false,
        skip: false,
        error: "Unauthorized",
        identity: unavailableIdentity(),
      };
    }

    // 查询 profiles 表获取套餐信息（使用 billing.ts 的 effectivePlan 逻辑）
    const userPlan = await getUserPlan(user.id);
    const plan = userPlan.effectivePlan;
    const subscriptionStatus = userPlan.subscriptionStatus;

    // P1：一次性查询套餐限制，使用 effectivePlan（已过期会降为 free）
    const limits = await getPlanLimits(plan);

    // 双身份解析（fail-closed；每次请求权威查询，撤销立即生效）
    const identity = await resolveIdentityContext(user.id);

    return {
      user: { id: user.id, createdAt: typeof user.created_at === "string" ? user.created_at : null },
      plan,
      subscriptionStatus,
      limits,
      allowed: true,
      skip: false,
      identity,
    };
  } catch {
    return {
      user: null,
      plan: "free",
      subscriptionStatus: "inactive",
      limits: await getPlanLimits("free"),
      allowed: false,
      skip: false,
      error: "Unauthorized",
      identity: unavailableIdentity(),
    };
  }
}

/**
 * 鉴权或演示：演示模式直接放行，否则必须登录
 */
export async function requireAuthOrDemo(): Promise<AuthResult> {
  return requireAuth();
}

/**
 * 访客会话身份（H-7）：
 * 此前访客审计以 `guest:{ip}` 归属，IP 来自可伪造的 X-Forwarded-For，
 * 同 NAT/同 IP 的不同访客也会共享同一作用域。现在改为服务端签发的
 * 不可猜测 HttpOnly 会话令牌（Cookie），数据归属 `guest:{token}`：
 *   - 身份在创建时由服务端生成，客户端无法指定/伪造他人的 guest id；
 *   - 两个独立访客会话（即使同 IP）互相隔离；
 *   - 认领（/api/audit/claim）只迁移当前浏览器会话令牌名下的记录。
 * 匿名限流仍按 IP（防滥用维度），与数据归属维度分离。
 */
export const GUEST_SESSION_COOKIE = "seeo_guest_session";
const GUEST_TOKEN_RE = /^[a-f0-9]{32,64}$/;
const GUEST_ANONYMOUS_ID = "guest:anonymous";

/** 未认证占位：identity 字段不可作为 Turso 键使用（防误用 fail-closed） */
function unavailableIdentity(): UserIdentityContext {
  return {
    authUserId: "",
    legacyUserId: null,
    tursoUserId: null,
    mappingStatus: "unavailable",
    tursoAvailable: false,
    unavailableReason: "not_authenticated",
  };
}

/** 读取并校验当前请求携带的访客会话令牌（无/非法返回 null） */
export function readGuestSessionToken(req: Request): string | null {
  const cookie = req.headers.get("cookie") ?? "";
  const match = cookie.match(new RegExp(`(?:^|;\\s*)${GUEST_SESSION_COOKIE}=([^;]+)`));
  if (!match) return null;
  let token = match[1];
  try {
    token = decodeURIComponent(token);
  } catch {
    return null;
  }
  token = token.trim().toLowerCase();
  return GUEST_TOKEN_RE.test(token) ? token : null;
}

/** 服务端生成新的访客会话令牌（不可预测，48 hex 字符） */
export function createGuestSessionToken(): string {
  return randomBytes(24).toString("hex");
}

export function guestOwnerIdFromToken(token: string): string {
  return `guest:${token}`;
}

/** 访客会话 Cookie（HttpOnly，24h，生产环境 Secure） */
export function guestSessionCookie(token: string): string {
  const parts = [
    `${GUEST_SESSION_COOKIE}=${token}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    "Max-Age=86400",
  ];
  if (process.env.NODE_ENV === "production") parts.push("Secure");
  return parts.join("; ");
}

/**
 * 为公开审计链路解析访客身份：已有合法 Cookie 则复用；
 * 否则由服务端签发新令牌（setCookie 需由调用方写回响应头）。
 */
export function resolveGuestOwner(req: Request): {
  ownerId: string;
  token: string;
  setCookie: string | null;
} {
  const existing = readGuestSessionToken(req);
  if (existing) {
    return { ownerId: guestOwnerIdFromToken(existing), token: existing, setCookie: null };
  }
  const token = createGuestSessionToken();
  return { ownerId: guestOwnerIdFromToken(token), token, setCookie: guestSessionCookie(token) };
}

/**
 * 访客身份：未登录访客的审计数据归属键。
 * 仅认服务端签发的访客会话 Cookie；无有效 Cookie 时返回匿名占位
 * （不会与任何已创建数据的归属键碰撞，读请求自然得到空结果）。
 * 仅限 /api/audit/* 使用，其余 API 仍要求登录。
 */
export function guestUserId(req: Request): string {
  const token = readGuestSessionToken(req);
  return token ? guestOwnerIdFromToken(token) : GUEST_ANONYMOUS_ID;
}

/**
 * 鉴权（允许访客）：供审计公开链路使用 —— 登录用户按账号归属，
 * 未登录访客放行为 free 套餐（user=null，由调用方用 guestUserId 归属数据）。
 * 其余非审计 API 不得使用此函数。
 */
export async function requireAuthAllowGuest(): Promise<AuthResult> {
  // 演示模式：与 requireAuthOrDemo 的路由级约定（`auth.user?.id ?? "demo-user"`）保持**同一身份**。
  // 此前返回 user:null 会让 /api/audit/* 回退到 guest:{ip}——同一个人在 Action Center
  // 认领问题（demo-user）但再审计落在 guest 名下，`reverifyClaimedIssues` /
  // `observeAfterAudit` 永远找不到对应记录，执行→验证闭环断裂。
  // 真实访客语义不受影响：仅当 auth 启用且未登录时才使用 guest:{ip}。
  if (!isAuthEnabled) {
    return {
      user: { id: "demo-user" },
      plan: "free",
      subscriptionStatus: "inactive",
      limits: await getPlanLimits("free"),
      allowed: true,
      skip: true,
      identity: demoIdentity(),
    };
  }

  try {
    const supabase = await createServer();
    const { data: { user }, error } = await supabase.auth.getUser();

    if (error || !user) {
      // 访客：放行为 free（真实限额由调用方的 IP rate limit + 每日用量兜底）
      return {
        user: null,
        plan: "free",
        subscriptionStatus: "inactive",
        limits: await getPlanLimits("free"),
        allowed: true,
        skip: false,
        identity: guestIdentity(GUEST_ANONYMOUS_ID),
      };
    }

    // P1：一次性查询套餐限制，使用 effectivePlan（已过期会降为 free）
    const userPlan = await getUserPlan(user.id);
    const plan = userPlan.effectivePlan;
    const subscriptionStatus = userPlan.subscriptionStatus;
    const limits = await getPlanLimits(plan);

    // 双身份解析（fail-closed；审计公开链路的登录用户同样走权威解析）
    const identity = await resolveIdentityContext(user.id);

    return {
      user: { id: user.id, createdAt: typeof user.created_at === "string" ? user.created_at : null },
      plan,
      subscriptionStatus,
      limits,
      allowed: true,
      skip: false,
      identity,
    };
  } catch {
    // Supabase 异常时按访客放行（审计为只读爬取能力，失败影响有限）
    return {
      user: null,
      plan: "free",
      subscriptionStatus: "inactive",
      limits: await getPlanLimits("free"),
      allowed: true,
      skip: false,
      identity: guestIdentity(GUEST_ANONYMOUS_ID),
    };
  }
}

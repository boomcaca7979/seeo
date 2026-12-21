// ===== R31 匿名访客第一方分析身份（仅服务端；与业务身份完全分离）=====
// 用途：记录匿名免费审计漏斗（首页访问 → 审计入口 → 提交 → 审计 → 报告 → 注册）。
//
// 身份设计（隐私友好、无侵入）：
//   - 令牌由服务端用 Node.js crypto 密码学随机源生成（32 字节 → base64url 43 字符）；
//   - Cookie `seeo_anon_id`：HttpOnly、SameSite=Lax、Path=/、30 天；仅 HTTPS 请求带 Secure；
//   - 不基于 IP、浏览器指纹、邮箱/手机号、用户网站域名、Supabase UUID 或 tursoUserId；
//   - 客户端不得指定匿名 ID：服务端只读 Cookie，请求体里的任何匿名标识一律忽略；
//   - 存储/关联键 = `anon:` + SHA-256(token)（数据库不保存原始 Cookie 令牌，无法重放）；
//   - 无效/伪造格式的 Cookie 视作缺失并重新签发；随机 256 位令牌不可猜测，篡改只能得到
//     一个全新的匿名身份，无法获得他人的匿名身份或任何业务数据；
//   - 清除 Cookie 即视为新的匿名访客（不做 IP/指纹重识别）。
//
// 与四类业务身份互不替代：
//   Supabase authUserId / Turso tursoUserId / Guest 业务身份 guest:{token} / 本模块匿名分析身份。

import { createHash, randomBytes } from "node:crypto";

export const ANONYMOUS_ANALYTICS_COOKIE = "seeo_anon_id";
export const ANONYMOUS_COOKIE_MAX_AGE_SECONDS = 30 * 24 * 60 * 60;
export const ANONYMOUS_ID_PREFIX = "anon:";

/** base64url(32 random bytes) = 43 字符 */
const ANON_TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;
/** `anon:` + SHA-256 hex(64) */
const ANON_ID_RE = /^anon:[a-f0-9]{64}$/;

export function createAnonymousToken(): string {
  return randomBytes(32).toString("base64url");
}

export function anonymousIdFromToken(token: string): string {
  const hash = createHash("sha256").update(token, "utf8").digest("hex");
  return `${ANONYMOUS_ID_PREFIX}${hash}`;
}

export function isValidAnonymousToken(value: string | null | undefined): value is string {
  return typeof value === "string" && ANON_TOKEN_RE.test(value);
}

export function isAnonymousAnalyticsId(value: string | null | undefined): value is string {
  return typeof value === "string" && ANON_ID_RE.test(value);
}

/** 读取当前请求携带的合法匿名令牌（缺失 / 非法格式一律 null） */
export function readAnonymousToken(req: Request): string | null {
  const cookie = req.headers.get("cookie") ?? "";
  const match = cookie.match(new RegExp(`(?:^|;\\s*)${ANONYMOUS_ANALYTICS_COOKIE}=([^;]+)`));
  if (!match) return null;
  let token = match[1];
  try {
    token = decodeURIComponent(token);
  } catch {
    return null;
  }
  token = token.trim();
  return isValidAnonymousToken(token) ? token : null;
}

/** 已存在合法匿名身份时返回其匿名分析 ID；否则 null（不生成、不写 Cookie） */
export function readExistingAnonymousId(req: Request): string | null {
  const token = readAnonymousToken(req);
  return token ? anonymousIdFromToken(token) : null;
}

/**
 * 仅当请求本身是 HTTPS 时才设置 Secure：
 *   - Vercel 生产/预览为 https（x-forwarded-proto: https）→ Secure；
 *   - 本地 / Staging 的 http://localhost 验收 → 不带 Secure，Cookie 才能被浏览器保存；
 * 不依赖 NODE_ENV，避免 `next start` 本地验收因 Secure 丢 Cookie。
 */
export function isHttpsRequest(req: Request): boolean {
  const forwarded = req.headers.get("x-forwarded-proto")?.split(",")[0]?.trim().toLowerCase();
  if (forwarded) return forwarded === "https";
  try {
    return new URL(req.url).protocol === "https:";
  } catch {
    return false;
  }
}

export function anonymousCookieHeader(token: string, secure: boolean): string {
  const parts = [
    `${ANONYMOUS_ANALYTICS_COOKIE}=${token}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${ANONYMOUS_COOKIE_MAX_AGE_SECONDS}`,
  ];
  if (secure) parts.push("Secure");
  return parts.join("; ");
}

export interface ResolvedAnonymousIdentity {
  anonId: string;
  token: string;
  /** 首次签发/替换无效 Cookie 时需要写回的 Set-Cookie；已有合法 Cookie 时为 null */
  setCookie: string | null;
}

/** 解析或签发匿名分析身份（同一浏览器正常访问复用同一个身份） */
export function resolveAnonymousIdentity(req: Request): ResolvedAnonymousIdentity {
  const existing = readAnonymousToken(req);
  if (existing) {
    return { anonId: anonymousIdFromToken(existing), token: existing, setCookie: null };
  }
  const token = createAnonymousToken();
  return {
    anonId: anonymousIdFromToken(token),
    token,
    setCookie: anonymousCookieHeader(token, isHttpsRequest(req)),
  };
}

export type CoarseDeviceClass = "mobile" | "tablet" | "desktop";

/** 粗粒度设备分类（只从 User-Agent 判定，不保存完整 UA、不做指纹） */
export function coarseDeviceClass(userAgent: string | null | undefined): CoarseDeviceClass {
  const ua = (userAgent ?? "").toLowerCase();
  if (!ua) return "desktop";
  if (/ipad|tablet|kindle|silk|android(?!.*mobile)/i.test(ua)) return "tablet";
  if (/mobi|iphone|ipod|android/i.test(ua)) return "mobile";
  return "desktop";
}

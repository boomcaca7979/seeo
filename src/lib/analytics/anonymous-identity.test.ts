// ===== R31 匿名访客第一方分析身份单元测试 =====
// 覆盖：随机令牌/哈希格式、Cookie 属性（HttpOnly/Secure/SameSite/Path/30 天）、
// 已有 Cookie 复用不换身份、伪造/篡改/非法格式不认、不同浏览器/清除 Cookie 得到新身份、
// 不依赖 IP/UA/业务身份、粗粒度设备分类。

import { describe, it, expect } from "vitest";
import {
  ANONYMOUS_ANALYTICS_COOKIE,
  ANONYMOUS_COOKIE_MAX_AGE_SECONDS,
  anonymousCookieHeader,
  anonymousIdFromToken,
  coarseDeviceClass,
  createAnonymousToken,
  isAnonymousAnalyticsId,
  isHttpsRequest,
  isValidAnonymousToken,
  readAnonymousToken,
  readExistingAnonymousId,
  resolveAnonymousIdentity,
} from "./anonymous-identity";

const TOKEN = "A".repeat(43);
const OTHER_TOKEN = "B".repeat(43);

function reqWith(cookie?: string, headers?: Record<string, string>, url = "http://localhost/api/x"): Request {
  const h: Record<string, string> = { ...(headers ?? {}) };
  if (cookie) h.cookie = cookie;
  return new Request(url, { headers: h });
}

describe("匿名令牌与匿名分析 ID", () => {
  it("随机令牌为 43 字符 base64url（32 字节随机），每次生成不同", () => {
    const a = createAnonymousToken();
    const b = createAnonymousToken();
    expect(a).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(b).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(a).not.toBe(b);
    expect(isValidAnonymousToken(a)).toBe(true);
  });

  it("匿名分析 ID = anon: + SHA-256(token) hex（不等同于令牌，也不含业务身份）", () => {
    const id = anonymousIdFromToken(TOKEN);
    expect(id).toMatch(/^anon:[a-f0-9]{64}$/);
    expect(isAnonymousAnalyticsId(id)).toBe(true);
    expect(id).not.toContain(TOKEN);
    expect(anonymousIdFromToken(TOKEN)).toBe(id);
    expect(anonymousIdFromToken(OTHER_TOKEN)).not.toBe(id);
  });

  it("非法令牌/匿名 ID 格式一律拒绝（长度、字符集、前缀）", () => {
    expect(isValidAnonymousToken("")).toBe(false);
    expect(isValidAnonymousToken("A".repeat(42))).toBe(false);
    expect(isValidAnonymousToken("A".repeat(44))).toBe(false);
    expect(isValidAnonymousToken("A".repeat(42) + "!")).toBe(false);
    expect(isAnonymousAnalyticsId("anon:short")).toBe(false);
    expect(isAnonymousAnalyticsId("guest:" + "a".repeat(64))).toBe(false);
    expect(isAnonymousAnalyticsId("anon:" + "A".repeat(64))).toBe(false);
    expect(isAnonymousAnalyticsId(null)).toBe(false);
  });
});

describe("Cookie 读取与签发", () => {
  it("从多个 Cookie 中读取合法匿名令牌；缺失/格式错误/篡改长度视为不存在", () => {
    expect(readAnonymousToken(reqWith(`foo=1; ${ANONYMOUS_ANALYTICS_COOKIE}=${TOKEN}; bar=2`))).toBe(TOKEN);
    expect(readAnonymousToken(reqWith("foo=1"))).toBeNull();
    expect(readAnonymousToken(reqWith(`${ANONYMOUS_ANALYTICS_COOKIE}=short`))).toBeNull();
    expect(readAnonymousToken(reqWith(`${ANONYMOUS_ANALYTICS_COOKIE}=${encodeURIComponent(TOKEN + "!")}`))).toBeNull();
  });

  it("已有合法 Cookie：复用同一匿名身份，不重新签发", () => {
    const r = reqWith(`${ANONYMOUS_ANALYTICS_COOKIE}=${TOKEN}`, {
      "x-forwarded-for": "203.0.113.9",
      "user-agent": "Mozilla/5.0",
    });
    const resolved = resolveAnonymousIdentity(r);
    expect(resolved.anonId).toBe(anonymousIdFromToken(TOKEN));
    expect(resolved.token).toBe(TOKEN);
    expect(resolved.setCookie).toBeNull();
    expect(readExistingAnonymousId(r)).toBe(resolved.anonId);
  });

  it("无 Cookie：首次签发新身份并返回 Set-Cookie（HttpOnly/SameSite=Lax/Path=/，30 天）；不同请求得到不同身份", () => {
    const a = resolveAnonymousIdentity(reqWith());
    const b = resolveAnonymousIdentity(reqWith());
    expect(a.anonId).not.toBe(b.anonId);
    expect(a.setCookie).not.toBeNull();
    const header = a.setCookie!;
    expect(header).toContain(`${ANONYMOUS_ANALYTICS_COOKIE}=${a.token}`);
    expect(header).toContain("Path=/");
    expect(header).toContain("HttpOnly");
    expect(header).toContain("SameSite=Lax");
    expect(header).toContain(`Max-Age=${ANONYMOUS_COOKIE_MAX_AGE_SECONDS}`);
    expect(ANONYMOUS_COOKIE_MAX_AGE_SECONDS).toBe(30 * 24 * 60 * 60);
    // http 本地/Staging 不带 Secure，浏览器才能保存
    expect(header).not.toContain("Secure");
  });

  it("仅 HTTPS 请求带 Secure；不依赖 NODE_ENV", () => {
    expect(anonymousCookieHeader(TOKEN, true)).toContain("; Secure");
    expect(anonymousCookieHeader(TOKEN, false)).not.toContain("Secure");
    expect(isHttpsRequest(reqWith(undefined, { "x-forwarded-proto": "https,http" }))).toBe(true);
    expect(isHttpsRequest(reqWith(undefined, { "x-forwarded-proto": "http" }))).toBe(false);
    expect(isHttpsRequest(reqWith(undefined, {}, "https://www.seeo.asia/api/x"))).toBe(true);
    expect(isHttpsRequest(reqWith(undefined, {}, "http://localhost:3000/api/x"))).toBe(false);
    const https = resolveAnonymousIdentity(reqWith(undefined, { "x-forwarded-proto": "https" }));
    expect(https.setCookie).toContain("; Secure");
  });

  it("匿名身份不由 IP / UA / 浏览器其他字段决定：同一 Cookie 换 IP/UA 仍是同一访客", () => {
    const cookie = `${ANONYMOUS_ANALYTICS_COOKIE}=${TOKEN}`;
    const a = resolveAnonymousIdentity(reqWith(cookie, { "x-forwarded-for": "198.51.100.1", "user-agent": "iPhone" }));
    const b = resolveAnonymousIdentity(reqWith(cookie, { "x-forwarded-for": "198.51.100.2", "user-agent": "Desktop Chrome" }));
    expect(a.anonId).toBe(b.anonId);
    expect(a.anonId).toBe(anonymousIdFromToken(TOKEN));
  });

  it("篡改 Cookie 值只能得到一个不同的新匿名身份（无法冒用原身份）", () => {
    const tampered = TOKEN.slice(0, -1) + "Z";
    const original = anonymousIdFromToken(TOKEN);
    const forged = resolveAnonymousIdentity(reqWith(`${ANONYMOUS_ANALYTICS_COOKIE}=${tampered}`));
    expect(forged.anonId).not.toBe(original);
    expect(forged.anonId).toBe(anonymousIdFromToken(tampered));
    // 格式非法（如塞入业务身份/IP）按缺失处理 → 全新随机身份
    const bogus = resolveAnonymousIdentity(reqWith(`${ANONYMOUS_ANALYTICS_COOKIE}=guest%3Aabcdef`));
    expect(bogus.anonId).not.toBe(original);
    expect(bogus.setCookie).not.toBeNull();
  });

  it("readExistingAnonymousId 不生成、不写 Cookie（无 Cookie → null）", () => {
    expect(readExistingAnonymousId(reqWith())).toBeNull();
    expect(readExistingAnonymousId(reqWith("other=1"))).toBeNull();
  });
});

describe("粗粒度设备分类（不保存完整 UA）", () => {
  it("只输出 desktop / tablet / mobile 三类", () => {
    expect(coarseDeviceClass("Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) Mobile")).toBe("mobile");
    expect(coarseDeviceClass("Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X)")).toBe("tablet");
    expect(coarseDeviceClass("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)")).toBe("desktop");
    expect(coarseDeviceClass(null)).toBe("desktop");
  });
});

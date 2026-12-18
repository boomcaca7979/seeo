// ===== SSRF 连接级防护（请求级，服务端专用） =====
//
// 与 validateUrlSafety（hostname 形态校验）互补：本模块保证「实际发起连接的 IP」
// 是公网地址，而不是只校验 hostname 字符串。覆盖三类真实缺口：
//   1. DNS rebinding / DNS 级 SSRF：攻击者域名解析到 127.0.0.1、169.254.169.254、
//      RFC1918 等地址——hostname 形态校验放行，连接级校验拒绝；
//   2. IP 字面量变体：`http://2130706433/`（=127.0.0.1 的十进制形态）、
//      `http://127.1/`（短形态）、`http://0x7f000001/`（十六进制）、
//      `http://[::ffff:127.0.0.1]/`（IPv4-mapped IPv6）——WHATWG URL 解析器会把
//      前三者归一化成点分 IPv4（net.connect 因此跳过 DNS 直连），所以点分字面量
//      必须在 URL 形态层拦截，域名形态由连接时 lookup 拦截；
//   3. 重定向逐跳校验：guardedFetch 在 follow 模式统一接管重定向（底层强制
//      redirect:"manual"），每一跳 URL 先过 assertUrlShapeSafety（拦截 IP 字面量
//      变体与内部主机名），再建连（域名跳转经 validatingLookup 拦截私网 DNS）——
//      重定向目标无法绕过初始 URL 的形态检查。
//
// 连接固定原理：undici Agent 的 connect.lookup 用本模块的 validatingLookup，
// 每次实际建连前对「将要连接的地址」执行私网判定，任何命中直接拒绝建连
//（resolve-then-connect 的 TOCTOU 窗口被关闭）。undici 是 Next.js 运行时的
// 既有依赖（node_modules/undici），未新增任何依赖。
//
// 注意：Node 22 全局 fetch 会忽略 RequestInit 的 dispatcher 选项，
// 因此 guardedFetch 使用 undici 包自身的 fetch（原生支持 dispatcher）。
//
// 与 content-gap/fetcher.ts 的 assertPublicHost（DNS 预检）分层并存：
// 预检快速失败 + 连接级固定兜底，两层语义一致（同一份 isBlockedIp 判定表）。

import * as dns from "node:dns";
import * as net from "node:net";

export class SsrfBlockedError extends Error {
  reason: "malformed" | "scheme" | "private_host";
  constructor(message: string, reason: SsrfBlockedError["reason"] = "private_host") {
    super(message);
    this.name = "SsrfBlockedError";
    this.reason = reason;
  }
}

// ---------- IPv4 判定 ----------

export function isBlockedIPv4(ip: string): boolean {
  const parts = ip.split(".").map(Number);
  if (parts.length !== 4 || parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)) return true;
  const [a, b] = parts;
  if (a === 0) return true; // 0.0.0.0/8 本机网络（"this network"）
  if (a === 10) return true; // RFC1918 A 类
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
  if (a === 127) return true; // 127.0.0.0/8 回环（含云本地 metadata）
  if (a === 169 && b === 254) return true; // 链路本地（含 AWS/GCP metadata 169.254.169.254）
  if (a === 172 && b >= 16 && b <= 31) return true; // RFC1918 B 类
  if (a === 192 && b === 0 && parts[2] === 0) return true; // 192.0.0.0/24 IETF 协议分配
  if (a === 192 && b === 0 && parts[2] === 2) return true; // TEST-NET-1
  if (a === 192 && b === 168) return true; // RFC1918 C 类
  if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15 基准测试
  if (a === 198 && b === 51 && parts[2] === 100) return true; // TEST-NET-2
  if (a === 203 && b === 0 && parts[2] === 113) return true; // TEST-NET-3
  if (a >= 224) return true; // 224.0.0.0/4 组播、240.0.0.0/4 保留、255.255.255.255
  return false;
}

// ---------- IPv6 判定（BigInt 范围比较，覆盖压缩形态） ----------

/** 展开并解析 IPv6 为 BigInt；无法解析返回 null */
function ipv6ToBigInt(input: string): bigint | null {
  let s = input.toLowerCase().replace(/^\[|\]$/g, "");
  // IPv4-mapped / IPv4-compatible 尾段（::ffff:192.168.0.1）
  const v4Tail = s.match(/^(.*:)(\d{1,3}(?:\.\d{1,3}){3})$/);
  if (v4Tail) {
    const v4 = v4Tail[2].split(".").map(Number);
    if (v4.some((n) => Number.isNaN(n) || n > 255)) return null;
    const hi = BigInt((v4[0] << 8) | v4[1]);
    const lo = BigInt((v4[2] << 8) | v4[3]);
    const tail = (hi << BigInt(8)) | lo;
    s = v4Tail[1] === "::" ? `0:0:0:0:0:${tail.toString(16)}` : `${v4Tail[1]}${tail.toString(16)}`;
  }
  const halves = s.split("::");
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(":").filter(Boolean) : [];
  const tailG = halves.length === 2 ? (halves[1] ? halves[1].split(":").filter(Boolean) : []) : [];
  const fill = 8 - head.length - tailG.length;
  if (halves.length === 2 && fill < 0) return null;
  if (halves.length === 1 && head.length !== 8) return null;
  const groups = halves.length === 2 ? [...head, ...Array(fill).fill("0"), ...tailG] : head;
  if (groups.length !== 8 || groups.some((g) => !/^[0-9a-f]{1,4}$/.test(g))) return null;
  return groups.reduce((acc, g) => (acc << BigInt(16)) | BigInt(parseInt(g, 16)), BigInt(0));
}

function inCidr6(v: bigint, net_: string, bits: number): boolean {
  const base = ipv6ToBigInt(net_);
  if (base === null) return false;
  const shift = BigInt(128 - bits);
  return v >> shift === base >> shift;
}

function mappedV4Suffix(v: bigint): string {
  const low = v & BigInt(0xffffffff);
  const B8 = BigInt(8), B16 = BigInt(16), B24 = BigInt(24), FF = BigInt(0xff);
  return [Number((low >> B24) & FF), Number((low >> B16) & FF), Number((low >> B8) & FF), Number(low & FF)].join(".");
}

export function isBlockedIPv6(ip: string): boolean {
  const v = ipv6ToBigInt(ip);
  if (v === null) return true; // 解析失败一律拒绝
  if (v === BigInt(0)) return true; // :: 未指定
  if (inCidr6(v, "::1", 128)) return true; // 回环
  if (inCidr6(v, "::ffff:0:0", 96)) return isBlockedIPv4(mappedV4Suffix(v)); // IPv4-mapped
  if (inCidr6(v, "64:ff9b::", 96)) return isBlockedIPv4(mappedV4Suffix(v)); // NAT64
  if (inCidr6(v, "fe80::", 10)) return true; // 链路本地
  if (inCidr6(v, "fec0::", 10)) return true; // 站点本地（已废弃，仍拒绝）
  if (inCidr6(v, "fc00::", 7)) return true; // ULA
  if (inCidr6(v, "2001:db8::", 32)) return true; // 文档专用
  if (inCidr6(v, "2002::", 16)) return true; // 6to4：内嵌 IPv4 可达内网
  return false;
}

/** 统一入口：该 IP 是否禁止连接 */
export function isBlockedIp(ip: string): boolean {
  const kind = net.isIP(ip);
  if (kind === 4) return isBlockedIPv4(ip);
  if (kind === 6) return isBlockedIPv6(ip);
  return true; // 非 IP 字符串一律禁止作为连接目标
}

// ---------- URL 形态断言（单一来源，validateUrlSafety 委托此处） ----------

/**
 * URL 形态层安全断言：协议白名单 + localhost/内部域名后缀 + IP 字面量私网判定。
 * 这里不解析 DNS——域名形态的解析结果校验在连接时（validatingLookup）执行。
 * WHATWG URL 解析器会把十进制/十六进制/短形态 IPv4 归一化为点分形式，
 * 因此点分字面量检查即覆盖全部字面量变体。
 */
export function assertUrlShapeSafety(rawUrl: string): URL {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new SsrfBlockedError(`URL 格式无效：${rawUrl}`, "malformed");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new SsrfBlockedError(`不允许的协议：${url.protocol}`, "scheme");
  }
  const hostname = url.hostname.toLowerCase();
  if (hostname === "localhost" || hostname === "::1" || hostname === "[::1]") {
    throw new SsrfBlockedError(`禁止访问本地地址：${hostname}`, "private_host");
  }
  const ipv4Match = hostname.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4Match) {
    if (isBlockedIp(hostname)) {
      throw new SsrfBlockedError(`禁止访问私有/保留 IP：${hostname}`, "private_host");
    }
  } else if (/^\[.*\]$/.test(hostname)) {
    if (isBlockedIp(hostname)) {
      throw new SsrfBlockedError(`禁止访问私有/保留 IP：${hostname}`, "private_host");
    }
  }
  if (hostname.endsWith(".local") || hostname.endsWith(".internal") || hostname.endsWith(".localhost")) {
    throw new SsrfBlockedError(`禁止访问本地域名：${hostname}`, "private_host");
  }
  return url;
}

// ---------- 连接级 lookup ----------

function blockedLookupError(hostname: string, address: string): NodeJS.ErrnoException {
  const err = new SsrfBlockedError(
    `拒绝连接到非公网地址：${hostname} → ${address}`
  ) as unknown as NodeJS.ErrnoException;
  err.code = "SSRF_BLOCKED";
  return err;
}

/**
 * 校验型 DNS lookup（undici Agent connect.lookup 契约，兼容 Node autoSelectFamily
 * 的 all:true 数组回调形态）：回调只会在「该地址通过私网判定」后返回，
 * 否则回调 SSRF_BLOCKED 错误 —— 建连被拒绝。
 * 每次实际建连都会执行，因此 resolve-then-connect 的 TOCTOU 窗口被关闭。
 */
export function validatingLookup(
  hostname: string,
  options: dns.LookupOptions,
  callback: (err: NodeJS.ErrnoException | null, address?: unknown, family?: number) => void
): void {
  dns.lookup(hostname, options, (err, address, family) => {
    if (err) return callback(err);
    if (Array.isArray(address)) {
      // autoSelectFamily 形态：全部解析结果逐一判定，任一命中即拒绝
      for (const rec of address) {
        if (isBlockedIp(rec.address)) return callback(blockedLookupError(hostname, rec.address));
      }
      callback(null, address, (address[0]?.family ?? 4) as number);
      return;
    }
    if (typeof address !== "string" || isBlockedIp(address)) {
      return callback(blockedLookupError(hostname, typeof address === "string" ? address : "(空)"));
    }
    callback(null, address, family);
  });
}

// ---------- dispatcher ----------

type UndiciModule = typeof import("undici");
let dispatcherPromise: Promise<import("undici").Agent> | null = null;

/** 惰性创建并缓存带连接级 SSRF 校验的 undici Agent */
async function getGuardedDispatcher(): Promise<import("undici").Agent> {
  if (!dispatcherPromise) {
    dispatcherPromise = import("undici").then((undici: UndiciModule) =>
      new undici.Agent({
        connect: { lookup: validatingLookup as unknown as net.LookupFunction },
      })
    );
  }
  return dispatcherPromise;
}

// ---------- 测试接缝 ----------

// 仅供单元测试：让 fetchPageWithRedirects 等的既有全局 fetch stub 生效
//（stub 路径仅覆盖重定向/状态码逻辑；连接级 SSRF 拦截由真实 undici 路径
// 的专门端到端测试覆盖）。生产代码不设置该接缝。
let fetchImplOverride: ((url: string, init?: Record<string, unknown>) => Promise<Response>) | null = null;
export function _setFetchImplForTests(fn: ((url: string, init?: Record<string, unknown>) => Promise<Response>) | null): void {
  fetchImplOverride = fn;
}

/**
 * 连接级 SSRF 拒绝判定：undici fetch 会把建连错误包装成 TypeError("fetch failed")，
 * 原始 SsrfBlockedError 挂在 cause 链上——沿链检测。
 */
export function isSsrfRejection(e: unknown): boolean {
  let cur: unknown = e;
  for (let depth = 0; cur instanceof Error && depth < 8; depth++, cur = (cur as { cause?: unknown }).cause) {
    if (cur instanceof SsrfBlockedError) return true;
    if (((cur as NodeJS.ErrnoException).code as string | undefined) === "SSRF_BLOCKED") return true;
  }
  return false;
}

// ---------- guardedFetch ----------

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
/** follow 模式最大重定向次数（与浏览器/undici 默认量级一致） */
export const MAX_FOLLOW_REDIRECTS = 20;

/** 释放重定向响应体（无价值，尽早取消以节省带宽；失败忽略） */
async function releaseBody(res: Response): Promise<void> {
  try {
    await res.body?.cancel();
  } catch {
    /* ignore */
  }
}

/**
 * 重定向方法语义（WHATWG fetch 规范）：
 * - 307/308：保留原方法与 body；
 * - 303：GET/HEAD 保留，其余方法改写为 GET 并丢弃 body；
 * - 301/302：POST 改写为 GET 并丢弃 body，其余方法保留。
 */
function nextMethodAndBody(
  method: string,
  status: number,
  init: Record<string, unknown>
): { method: string; init: Record<string, unknown> } {
  if (status === 307 || status === 308) return { method, init };
  const body = init.body;
  if (status === 303 && method !== "GET" && method !== "HEAD") {
    return { method: "GET", init: dropBodyHeaders({ ...init, body: undefined }) };
  }
  if ((status === 301 || status === 302) && method === "POST" && body !== undefined) {
    return { method: "GET", init: dropBodyHeaders({ ...init, body: undefined }) };
  }
  return { method, init };
}

/** 丢弃 body 后移除与请求体相关的头（Content-Length / Content-Type） */
function dropBodyHeaders(init: Record<string, unknown>): Record<string, unknown> {
  const headers = init.headers;
  if (headers instanceof Headers) {
    const h = new Headers(headers);
    h.delete("content-length");
    h.delete("content-type");
    return { ...init, headers: h };
  }
  if (headers && typeof headers === "object") {
    const h: Record<string, unknown> = { ...(headers as Record<string, unknown>) };
    delete h["Content-Length"];
    delete h["content-length"];
    delete h["Content-Type"];
    delete h["content-type"];
    return { ...init, headers: h };
  }
  return init;
}

/**
 * 底层单次请求：测试接缝或真实 undici fetch（dispatcher 携带连接级 DNS 校验）。
 * 统一强制 redirect:"manual"——重定向跟随权由 guardedFetch 掌控。
 */
async function rawGuardedFetch(url: string, init: Record<string, unknown>): Promise<Response> {
  if (fetchImplOverride) {
    return fetchImplOverride(url, init);
  }
  const dispatcher = await getGuardedDispatcher();
  const undici = (await import("undici")) as UndiciModule;
  const res = await undici.fetch(url, {
    ...(init as Parameters<typeof undici.fetch>[1]),
    redirect: "manual",
    dispatcher,
  });
  return res as unknown as Response;
}

/**
 * 连接级安全 fetch：URL 形态断言 + 每次建连经 validatingLookup 私网判定。
 * 使用 undici 包自身的 fetch（Node 全局 fetch 会忽略 dispatcher 选项）。
 *
 * 重定向策略（两层防护缺一不可）：
 * - redirect:"manual"（显式）：passthrough——调用方自行逐跳处理并校验
 *   （crawl/index.ts fetchPageWithRedirects、content-gap safeFetch 均已逐跳
 *   validateUrlSafety / assertSafeUrl）；
 * - 其余（默认 follow）：由 guardedFetch 统一接管——底层强制 manual，
 *   每一跳 URL 先过 assertUrlShapeSafety（协议白名单 + IP 字面量/内部主机名，
 *   覆盖 127.0.0.1、169.254.169.254、2130706433、127.1、[::ffff:127.0.0.1]、
 *   [fc00::1] 等全部字面量变体），再发起连接（域名跳转经 validatingLookup
 *   拦截 DNS 解析到私网）；支持相对 Location；处理循环、超限、缺失/非法
 *   Location、异常协议；正确释放重定向响应体；保留 301/302/303/307/308
 *   的方法语义与跨源 Authorization 剥离。
 */
export async function guardedFetch(input: string | URL, init: Record<string, unknown> = {}): Promise<Response> {
  const firstUrl = assertUrlShapeSafety(typeof input === "string" ? input : input.toString()).toString();
  const requestedRedirect = init.redirect ?? "follow";

  if (requestedRedirect === "manual") {
    // 调用方接管重定向（逐跳自行校验），本层只保证首跳形态与每次建连的 DNS 校验
    return rawGuardedFetch(firstUrl, init);
  }

  // follow 模式：统一逐跳受控跟随
  const maxHops =
    typeof init.maxRedirects === "number" && init.maxRedirects >= 0 ? init.maxRedirects : MAX_FOLLOW_REDIRECTS;
  const baseInit: Record<string, unknown> = { ...init };
  delete baseInit.maxRedirects; // 本模块自有选项，不透传底层
  let method = typeof init.method === "string" ? init.method.toUpperCase() : "GET";
  let hopInit: Record<string, unknown> = baseInit;
  let currentUrl = firstUrl;
  const visited = new Set<string>([currentUrl]);

  for (let hop = 0; ; hop++) {
    // 每一跳都独立执行 URL 形态安全校验（含首跳；防重定向目标绕过初始检查）
    const url = assertUrlShapeSafety(currentUrl);
    const res = await rawGuardedFetch(url.toString(), { ...hopInit, method, redirect: "manual" });

    if (!REDIRECT_STATUSES.has(res.status)) return res;

    const location = res.headers.get("location");

    // 缺失或无法解析的 Location：按 fetch 规范原样返回重定向响应本身（body 未动），不跟随
    if (!location) return res;
    let next: URL;
    try {
      next = new URL(location, url);
    } catch {
      return res;
    }
    const nextUrl = next.toString();

    // 已确定跟随：释放重定向响应体（无价值，尽早取消）
    await releaseBody(res);

    // 跨源重定向剥离 Authorization（fetch 规范）；同源保留
    if (next.host !== url.host) {
      hopInit = stripAuthorization(hopInit);
    }
    // 方法语义（301/302/303/307/308 差异化处理）
    ({ method, init: hopInit } = nextMethodAndBody(method, res.status, hopInit));

    if (visited.has(nextUrl)) {
      throw new Error(`重定向循环：${nextUrl}`);
    }
    if (hop >= maxHops) {
      throw new Error(`重定向次数超过上限（${maxHops}）：${nextUrl}`);
    }
    visited.add(nextUrl);
    currentUrl = nextUrl;
    // 下一跳由循环顶部的 assertUrlShapeSafety 做形态校验，
    // 建连由 rawGuardedFetch 的 dispatcher 做连接级 DNS 校验
  }
}

/** 从 init.headers 中移除 Authorization / Proxy-Authorization（兼容 Headers 与普通对象） */
function stripAuthorization(init: Record<string, unknown>): Record<string, unknown> {
  const headers = init.headers;
  if (headers instanceof Headers) {
    const h = new Headers(headers);
    h.delete("authorization");
    h.delete("proxy-authorization");
    return { ...init, headers: h };
  }
  if (headers && typeof headers === "object") {
    const h: Record<string, unknown> = { ...(headers as Record<string, unknown>) };
    delete h["Authorization"];
    delete h["authorization"];
    delete h["Proxy-Authorization"];
    delete h["proxy-authorization"];
    return { ...init, headers: h };
  }
  return init;
}

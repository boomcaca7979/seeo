// ===== net-guard 连接级 SSRF 防护测试 =====
//
// 覆盖任务要求的危险路径矩阵：环回、RFC1918 私网、链路本地（含云 metadata）、
// 保留段、IPv6 本地地址、IPv4-mapped IPv6、内部 hostname、DNS rebinding 模拟、
// DNS 解析异常、正常公网域名放行。
// 全部测试仅使用本机回环与 mock DNS，不访问任何真实内网/云元数据/外部网络目标。

import { describe, it, expect, afterEach, beforeAll, afterAll, vi } from "vitest";
import * as http from "node:http";
import * as dns from "node:dns";
import { isBlockedIp, isBlockedIPv4, isBlockedIPv6, validatingLookup, guardedFetch, SsrfBlockedError, _setFetchImplForTests, MAX_FOLLOW_REDIRECTS } from "@/lib/crawl/net-guard";
import { validateUrlSafety, fetchPageWithRedirects, CrawlError } from "@/lib/crawl";

// ESM builtin 命名空间不可直接赋值/重定义 —— 在模块注册表层 mock node:dns.lookup，
// 其余导出保留原实现。net-guard.validatingLookup 经 dns.lookup 唯一入口取数，
// mock 后无真实 DNS 请求；「真实解析 localhost」用例经 globalThis 恢复原实现
//（vi.mock 工厂在模块 const 初始化之前执行，holder 必须挂 globalThis）。
const holder = vi.hoisted(() => ({ realLookup: undefined as unknown }));
vi.mock("node:dns", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:dns")>();
  holder.realLookup = actual.lookup;
  return { ...actual, lookup: vi.fn() };
});
const mockedLookup = vi.mocked(dns.lookup);

function mockDnsLookup(impl: (hostname: string, options: dns.LookupOptions, cb: (err: NodeJS.ErrnoException | null, address?: string | Array<{ address: string; family: number }>, family?: number) => void) => void): void {
  mockedLookup.mockImplementation(impl as unknown as typeof dns.lookup);
}

// 一次性透传真实实现（供「真实解析 localhost」用例）
const realLookupOnce = ((h: string, o: dns.LookupOptions, cb: (err: NodeJS.ErrnoException | null, address?: string | dns.LookupAddress[], family?: number) => void) => (holder.realLookup as unknown as (hh: string, oo: dns.LookupOptions, c: unknown) => void)(h, o, cb)) as unknown as typeof dns.lookup;

afterEach(() => {
  mockedLookup.mockReset();
});

describe("isBlockedIPv4：危险地址段", () => {
  const blocked = [
    "127.0.0.1", // 回环
    "127.255.255.254",
    "10.1.2.3", // RFC1918 A
    "172.16.0.1", // RFC1918 B 下界
    "172.31.255.254", // RFC1918 B 上界
    "192.168.1.1", // RFC1918 C
    "169.254.169.254", // 云 metadata（AWS/GCP/Azure IMDS）
    "169.254.0.1",
    "0.0.0.0", // 未指定
    "0.1.2.3", // 0.0.0.0/8
    "100.64.0.1", // CGNAT
    "192.0.0.1", // IETF 协议分配
    "192.0.2.1", // TEST-NET-1
    "198.18.0.1", // 基准测试
    "198.51.100.7", // TEST-NET-2
    "203.0.113.9", // TEST-NET-3
    "224.0.0.1", // 组播
    "240.0.0.1", // 保留
    "255.255.255.255",
  ];
  it.each(blocked)("拒绝 %s", (ip) => expect(isBlockedIPv4(ip)).toBe(true));

  const allowed = ["8.8.8.8", "93.184.216.34", "1.1.1.1", "172.32.0.1", "192.169.0.1", "100.128.0.1"];
  it.each(allowed)("放行公网 %s", (ip) => expect(isBlockedIPv4(ip)).toBe(false));

  it("格式非法一律拒绝", () => {
    expect(isBlockedIPv4("1.2.3")).toBe(true);
    expect(isBlockedIPv4("999.1.1.1")).toBe(true);
    expect(isBlockedIPv4("not-an-ip")).toBe(true);
  });
});

describe("isBlockedIPv6：危险地址段与映射形态", () => {
  const blocked = [
    "::1", // 回环
    "::", // 未指定
    "fe80::1", // 链路本地
    "febf::1",
    "fc00::1", // ULA
    "fd12:3456:789a::1", // ULA
    "fec0::1", // 站点本地（废弃）
    "2001:db8::1", // 文档专用
    "::ffff:127.0.0.1", // IPv4-mapped 回环
    "::ffff:10.0.0.1", // IPv4-mapped RFC1918
    "::ffff:169.254.169.254", // IPv4-mapped metadata
    "64:ff9b::7f00:1", // NAT64 → 127.0.0.1
    "2002:7f00:1::", // 6to4 → 127.0.0.1
    "[::1]",
  ];
  it.each(blocked)("拒绝 %s", (ip) => expect(isBlockedIPv6(ip)).toBe(true));

  const allowed = ["2606:4700::1111", "2001:4860:4860::8888", "2607:f8b0:4005::1"];
  it.each(allowed)("放行公网 %s", (ip) => expect(isBlockedIPv6(ip)).toBe(false));

  it("无法解析的字符串一律拒绝", () => {
    expect(isBlockedIPv6("not-an-ip")).toBe(true);
    expect(isBlockedIPv6("1:2:3:4:5:6:7:8:9")).toBe(true);
  });
});

describe("isBlockedIp 统一入口", () => {
  it("IPv4/IPv6 分派正确", () => {
    expect(isBlockedIp("127.0.0.1")).toBe(true);
    expect(isBlockedIp("::ffff:127.0.0.1")).toBe(true);
    expect(isBlockedIp("8.8.8.8")).toBe(false);
    expect(isBlockedIp("bogus")).toBe(true);
  });
});

describe("validateUrlSafety：形态校验（快速失败）", () => {
  it("IPv4-mapped IPv6 字面量被拒绝（修复前可过）", () => {
    expect(() => validateUrlSafety("http://[::ffff:127.0.0.1]/x")).toThrow(CrawlError);
    expect(() => validateUrlSafety("http://[fc00::1]/")).toThrow(CrawlError);
  });
  it("既有防护保持：协议/localhost/IPv4 私网/内部域名", () => {
    expect(() => validateUrlSafety("file:///etc/passwd")).toThrow(CrawlError);
    expect(() => validateUrlSafety("http://localhost/")).toThrow(CrawlError);
    expect(() => validateUrlSafety("http://127.0.0.1/")).toThrow(CrawlError);
    expect(() => validateUrlSafety("http://10.0.0.1/")).toThrow(CrawlError);
    expect(() => validateUrlSafety("http://169.254.169.254/latest/meta-data/")).toThrow(CrawlError);
    expect(() => validateUrlSafety("http://metadata.google.internal/")).toThrow(CrawlError);
    expect(() => validateUrlSafety("http://nas.local/")).toThrow(CrawlError);
    expect(() => validateUrlSafety("http://svc.localhost/")).toThrow(CrawlError);
  });
  it("正常公网 hostname 放行（形态层）", () => {
    expect(validateUrlSafety("https://example.com/").hostname).toBe("example.com");
    expect(validateUrlSafety("https://web2.example.com/").hostname).toBe("web2.example.com");
  });
});

describe("validatingLookup：连接前地址校验（mock DNS，不访问网络）", () => {
  it("解析出私网地址 → 回调错误 SSRF_BLOCKED（DNS rebinding 模拟）", () => {
    mockDnsLookup((_h, _o, cb) => cb(null, "169.254.169.254", 4));
    validatingLookup("rebind.attacker.example", {}, (err) => {
      expect(err).toBeTruthy();
      expect(err!.code).toBe("SSRF_BLOCKED");
    });
  });

  it("解析出 IPv4-mapped 回环 → 拒绝", () => {
    mockDnsLookup((_h, _o, cb) => cb(null, "::ffff:127.0.0.1", 6));
    validatingLookup("mapped.attacker.example", {}, (err) => {
      expect(err).toBeTruthy();
      expect(err!.code).toBe("SSRF_BLOCKED");
    });
  });

  it("autoSelectFamily 形态（all:true 数组）：数组含私网记录 → 整体拒绝", () => {
    mockDnsLookup((_h, o, cb) => {
      expect((o as { all?: boolean }).all).toBe(true);
      cb(null, [
        { address: "93.184.216.34", family: 4 },
        { address: "10.0.0.1", family: 4 },
      ]);
    });
    validatingLookup("mixed.attacker.example", { all: true }, (err) => {
      expect(err).toBeTruthy();
      expect(err!.code).toBe("SSRF_BLOCKED");
    });
  });

  it("解析出公网地址 → 放行（不发起任何连接）", () => {
    mockDnsLookup((_h, _o, cb) => cb(null, "93.184.216.34", 4));
    validatingLookup("public.example.com", {}, (err, address, family) => {
      expect(err).toBeNull();
      expect(address).toBe("93.184.216.34");
      expect(family).toBe(4);
    });
  });

  it("DNS 解析失败 → 回调错误（不放行）", () => {
    mockDnsLookup((_h, _o, cb) => {
      const e = new Error("ENOTFOUND") as NodeJS.ErrnoException;
      e.code = "ENOTFOUND";
      cb(e);
    });
    validatingLookup("nonexistent.example", {}, (err) => {
      expect(err).toBeTruthy();
      expect(err!.code).toBe("ENOTFOUND");
    });
  });

  it("真实解析 localhost → 拒绝（本机回环，拒绝即安全目标达成）", () => {
    mockedLookup.mockImplementation(realLookupOnce);
    validatingLookup("localhost", {}, (err) => {
      expect(err).toBeTruthy();
      expect(err!.code).toBe("SSRF_BLOCKED");
    });
  });
});

describe("guardedFetch：连接级防护端到端（仅本机回环，验证拦截）", () => {
  let server: http.Server;
  let port: number;
  beforeAll(async () => {
    server = http.createServer((_req, res) => {
      // 若防护失效，这个响应会被读到——测试断言它永远不可达
      res.writeHead(200, { "Content-Type": "text/plain" });
      res.end("SHOULD-NEVER-BE-READ");
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    port = (server.address() as { port: number }).port;
  });
  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it("连接级拒绝：127.0.0.1 上的存活服务不可达（IP 字面量）", async () => {
    let got: unknown = null;
    try {
      const res = await guardedFetch(`http://127.0.0.1:${port}/`);
      const body = await res.text().catch(() => "");
      got = `HTTP ${res.status} body=${body.slice(0, 40)}`;
    } catch (e) {
      got = e;
    }
    expect(got).toBeInstanceOf(Error);
    // 不得读到受保护响应
    expect((got as Error).message).not.toContain("SHOULD-NEVER-BE-READ");
  });

  it("连接级拒绝：localhost hostname", async () => {
    let rejected = false;
    try {
      const res = await guardedFetch(`http://localhost:${port}/`);
      await res.text().catch(() => "");
      // 未拒绝 = 防护失效
    } catch {
      rejected = true;
    }
    expect(rejected).toBe(true);
  });

  it("非 http/https 协议直接拒绝", async () => {
    await expect(guardedFetch("ftp://example.com/")).rejects.toThrow(SsrfBlockedError);
  });
});

describe("fetchPageWithRedirects：抓取层集成（本机回环，验证拒绝归类）", () => {
  it("回环 URL 归类为 INVALID_URL / private_host", async () => {
    await expect(fetchPageWithRedirects("http://127.0.0.1:1/")).rejects.toMatchObject({
      code: "INVALID_URL",
      reason: "private_host",
    });
  });
});

// ===== 逐跳重定向安全校验（follow 模式由 guardedFetch 统一接管） =====
//
// 修复前：follow 模式调用点（robots.txt/sitemap/llms.txt）由 undici 自动跟随重定向，
// 重定向目标不经过任何 URL 形态校验——IP 字面量目标（127.0.0.1、169.254.169.254、
// 2130706433、127.1、[::ffff:127.0.0.1]、[fc00::1]）经 net.connect 直连、跳过 DNS
// lookup，连接级防护对它们不生效，存在逐跳绕过。
// 修复后：底层强制 redirect:"manual"，每一跳 URL 先过 assertUrlShapeSafety 再建连。
//
// 证明标准：对每个危险目标，断言 stub 只收到来源请求（requests.length === 1）——
// 目标请求从未发出；不是只断言「最终返回错误」。全部测试仅用 mock/测试接缝，
// 不访问任何真实内网、云元数据或未经授权的网络目标。

describe("guardedFetch 逐跳重定向：危险目标拦截矩阵（stub 层，证明目标请求未发出）", () => {
  const SOURCE = "https://public-source.example/start";

  interface RecordedRequest {
    url: string;
    method: string;
    init: Record<string, unknown> | undefined;
  }

  /** 记录每次请求（url + method）并按 URL 路由返回响应的测试接缝 */
  function setupRedirectStub(routes: Record<string, (init?: Record<string, unknown>) => Response>) {
    const requests: RecordedRequest[] = [];
    const stub = vi.fn(async (input: string | URL | Request, init?: Record<string, unknown>) => {
      const url = String(input);
      const method = String((init as { method?: string } | undefined)?.method ?? "GET").toUpperCase();
      requests.push({ url, method, init });
      for (const [key, handler] of Object.entries(routes)) {
        if (url.includes(key)) return handler(init);
      }
      return new Response("<html>final-ok</html>", { status: 200 });
    });
    _setFetchImplForTests((url, init) => stub(url, init) as unknown as Promise<Response>);
    return requests;
  }

  const redirect = (location: string, status = 302) => () =>
    new Response(null, { status, headers: { location } });

  afterEach(() => {
    _setFetchImplForTests(null);
  });

  it.each([
    ["127.0.0.1（回环）", "http://127.0.0.1:6379/keys"],
    ["169.254.169.254（云 metadata）", "http://169.254.169.254/latest/meta-data/"],
    ["2130706433（十进制 IPv4 字面量 → 127.0.0.1）", "http://2130706433/"],
    ["127.1（短形态 IPv4 → 127.0.0.1）", "http://127.1/"],
    ["[::ffff:127.0.0.1]（IPv4-mapped 回环）", "http://[::ffff:127.0.0.1]/"],
    ["[fc00::1]（IPv6 ULA）", "http://[fc00::1]/"],
    [".internal hostname（含 metadata.google.internal）", "http://metadata.google.internal/computeMetadata/v1/"],
  ])("重定向到危险目标 %s → 逐跳拒绝，目标请求从未发出", async (_label, target) => {
    const requests = setupRedirectStub({ "/start": redirect(target) });
    await expect(guardedFetch(SOURCE)).rejects.toBeInstanceOf(SsrfBlockedError);
    // 证明：只有来源请求被发出，危险目标请求从未发出
    expect(requests).toHaveLength(1);
    expect(requests[0]!.url).toBe(SOURCE);
    expect(requests.every((r) => !r.url.includes(new URL(target).host))).toBe(true);
  });

  it("非法协议重定向（ftp:）→ 逐跳拒绝（scheme），目标请求从未发出", async () => {
    const requests = setupRedirectStub({ "/start": redirect("ftp://public-dest.example/x") });
    await expect(guardedFetch(SOURCE)).rejects.toMatchObject({ reason: "scheme" });
    expect(requests).toHaveLength(1);
    expect(requests[0]!.url).toBe(SOURCE);
  });

  it("重定向循环（A → A）→ 报错终止，仅发出 1 次请求", async () => {
    const requests = setupRedirectStub({ "/start": redirect(SOURCE) });
    await expect(guardedFetch(SOURCE)).rejects.toThrow(/重定向循环/);
    expect(requests).toHaveLength(1);
    expect(requests[0]!.url).toBe(SOURCE);
  });

  it("超过最大重定向次数 → 报错终止，请求数不超过上限 +1", async () => {
    // 构造 6 跳链，maxRedirects=3：h1→h2→h3 合法跟随，第 4 次跟随前终止
    const routes: Record<string, (init?: Record<string, unknown>) => Response> = {};
    for (let i = 1; i <= 6; i++) {
      routes[`/h${i}`] = redirect(`https://public-source.example/h${i + 1}`);
    }
    const requests = setupRedirectStub(routes);
    await expect(guardedFetch("https://public-source.example/h1", { maxRedirects: 3 })).rejects.toThrow(
      /重定向次数超过上限（3）/
    );
    expect(requests.length).toBe(4); // h1 + 3 次合法跟随，第 5 个请求（h5/h6）从未发出
  });

  it("无 Location 的重定向响应 → 按 fetch 规范原样返回，不发起任何后续请求", async () => {
    const requests = setupRedirectStub({
      "/start": () => new Response(null, { status: 302 }), // 302 但无 Location
    });
    const res = await guardedFetch(SOURCE);
    expect(res.status).toBe(302);
    expect(requests).toHaveLength(1);
    expect(requests[0]!.url).toBe(SOURCE);
  });

  it("非法（无法解析）的 Location → 原样返回重定向响应，不发起任何后续请求", async () => {
    const requests = setupRedirectStub({ "/start": redirect("http://[invalid-bracket") });
    const res = await guardedFetch(SOURCE);
    expect(res.status).toBe(302);
    expect(requests).toHaveLength(1);
    expect(requests[0]!.url).toBe(SOURCE);
  });
});

describe("guardedFetch 逐跳重定向：合法跟随与方法语义（stub 层，行为回归）", () => {
  afterEach(() => {
    _setFetchImplForTests(null);
  });

  function setupRedirectStub(routes: Record<string, (init?: Record<string, unknown>) => Response>) {
    const requests: { url: string; method: string; init: Record<string, unknown> | undefined }[] = [];
    const stub = vi.fn(async (input: string | URL | Request, init?: Record<string, unknown>) => {
      const url = String(input);
      const method = String((init as { method?: string } | undefined)?.method ?? "GET").toUpperCase();
      requests.push({ url, method, init });
      for (const [key, handler] of Object.entries(routes)) {
        if (url.includes(key)) return handler(init);
      }
      return new Response("<html>final-ok</html>", { status: 200 });
    });
    _setFetchImplForTests((url, init) => stub(url, init) as unknown as Promise<Response>);
    return requests;
  }

  const redirect = (location: string, status = 302) => () =>
    new Response(null, { status, headers: { location } });

  it("合法公网 hostname 重定向 → 正常跟随到终态", async () => {
    const requests = setupRedirectStub({ "/start": redirect("https://public-dest.example/ok") });
    const res = await guardedFetch("https://public-source.example/start");
    expect(res.status).toBe(200);
    expect(await res.text()).toContain("final-ok");
    expect(requests.map((r) => r.url)).toEqual([
      "https://public-source.example/start",
      "https://public-dest.example/ok",
    ]);
  });

  it("相对路径重定向 → 按当前跳 URL 解析后跟随", async () => {
    const requests = setupRedirectStub({ "/start": redirect("/relative-dest?q=1") });
    const res = await guardedFetch("https://public-source.example/start");
    expect(res.status).toBe(200);
    expect(requests[1]!.url).toBe("https://public-source.example/relative-dest?q=1");
  });

  it("多次合法重定向（3 跳）→ 逐跳跟随到终态", async () => {
    const requests = setupRedirectStub({
      "/start": redirect("https://hop1.example/a"),
      "/a": redirect("https://hop2.example/b", 301),
      "/b": redirect("https://hop2.example/c", 308),
    });
    const res = await guardedFetch("https://public-source.example/start");
    expect(res.status).toBe(200);
    expect(requests.map((r) => r.url)).toEqual([
      "https://public-source.example/start",
      "https://hop1.example/a",
      "https://hop2.example/b",
      "https://hop2.example/c",
    ]);
  });

  it("方法语义：POST + 302 → GET 且丢弃 body（form 提交被重定向的经典路径）", async () => {
    const requests = setupRedirectStub({ "/start": redirect("https://public-dest.example/after-post") });
    const res = await guardedFetch("https://public-source.example/start", {
      method: "POST",
      body: "a=1",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
    });
    expect(res.status).toBe(200);
    expect(requests[1]!.method).toBe("GET");
    expect((requests[1]!.init as { body?: unknown }).body).toBeUndefined();
  });

  it("方法语义：POST + 307 → 保留 POST 与 body", async () => {
    const requests = setupRedirectStub({ "/start": redirect("https://public-dest.example/after-post", 307) });
    await guardedFetch("https://public-source.example/start", { method: "POST", body: "a=1" });
    expect(requests[1]!.method).toBe("POST");
    expect((requests[1]!.init as { body?: unknown }).body).toBe("a=1");
  });

  it("方法语义：POST + 303 → GET", async () => {
    const requests = setupRedirectStub({ "/start": redirect("https://public-dest.example/after-post", 303) });
    await guardedFetch("https://public-source.example/start", { method: "POST", body: "a=1" });
    expect(requests[1]!.method).toBe("GET");
  });

  it("跨源重定向剥离 Authorization；同源重定向保留", async () => {
    const requests = setupRedirectStub({
      "/start": redirect("https://public-dest.example/x"),
      "/same": redirect("https://public-source.example/y"),
    });
    await guardedFetch("https://public-source.example/start", { headers: { Authorization: "Bearer secret" } });
    expect((requests[1]!.init?.headers as Record<string, unknown>)["Authorization"]).toBeUndefined();
    await guardedFetch("https://public-source.example/same", { headers: { Authorization: "Bearer secret" } });
    expect((requests[3]!.init?.headers as Record<string, unknown>)["Authorization"]).toBe("Bearer secret");
  });

  it("redirect:\"manual\" 保持 passthrough——调用方自行逐跳处理（crawl/content-gap 现有行为不变）", async () => {
    const requests = setupRedirectStub({ "/start": redirect("https://public-dest.example/x") });
    const res = await guardedFetch("https://public-source.example/start", { redirect: "manual" });
    // manual 模式：3xx 原样返回给调用方，不由 guardedFetch 跟随
    expect(res.status).toBe(302);
    expect(requests).toHaveLength(1);
  });

  it(`默认上限为 ${MAX_FOLLOW_REDIRECTS}`, () => {
    expect(MAX_FOLLOW_REDIRECTS).toBe(20);
  });
});

describe("guardedFetch 逐跳重定向：连接级 DNS 校验接线（真实 dispatcher，不访问网络）", () => {
  // 对「DNS 解析为 RFC1918 的 hostname」目标，URL 形态层放行（公网形态 hostname），
  // 由每次实际建连的 validatingLookup 拦截。真实连接级拦截已在既有 rebinding 用例
  // 与回环端到端用例证明；本组用例证明 guardedFetch follow 路径的**每一跳**底层
  // 请求都接入了同一个受控 dispatcher（connect.lookup === validatingLookup），
  // 因此重定向 hostname 跳转与首跳享受同等连接级防护。

  afterEach(() => {
    vi.doUnmock("undici");
    vi.resetModules();
    mockDnsLookup(() => {});
  });

  it("follow 模式下每一跳都通过带 validatingLookup 的受控 dispatcher 发起（捕获 undici 接线）", async () => {
    const captured: { url: string; hasDispatcher: boolean; redirect: unknown }[] = [];
    let agentOptions: { connect?: { lookup?: unknown } } | null = null;
    vi.doMock("undici", async (importOriginal) => {
      const actual = await importOriginal<typeof import("undici")>();
      return {
        ...actual,
        fetch: vi.fn(async (input: unknown, init?: { dispatcher?: unknown; redirect?: unknown }) => {
          captured.push({
            url: String(input),
            hasDispatcher: !!init?.dispatcher,
            redirect: init?.redirect,
          });
          // 不发起真实连接：来源跳返回 302，目标跳返回终态 200
          const url = String(input);
          if (url.includes("/start")) {
            return new Response(null, { status: 302, headers: { location: "https://public-dest.example/hop" } }) as unknown as import("undici").Response;
          }
          return new Response("<html>wired</html>", { status: 200 }) as unknown as import("undici").Response;
        }),
        Agent: (class CapturingAgent extends actual.Agent {
          constructor(opts: never) {
            agentOptions = opts as unknown as { connect?: { lookup?: unknown } } | null;
            super(opts);
          }
        }) as unknown as typeof actual.Agent,
      };
    });
    vi.resetModules();
    const { guardedFetch: freshGuardedFetch, validatingLookup: freshValidatingLookup } = await import(
      "@/lib/crawl/net-guard"
    );

    const res = await freshGuardedFetch("https://public-source.example/start");
    expect(res.status).toBe(200);
    // 首跳 + 重定向跳：每次底层 fetch 都带受控 dispatcher，且 redirect 被强制为 manual
    expect(captured.map((c) => c.url)).toEqual([
      "https://public-source.example/start",
      "https://public-dest.example/hop",
    ]);
    for (const c of captured) {
      expect(c.hasDispatcher).toBe(true);
      expect(c.redirect).toBe("manual");
    }
    // 受控 Agent 的 connect.lookup 就是 validatingLookup（同一函数引用）
    expect(agentOptions).toBeTruthy();
    expect(agentOptions!.connect?.lookup).toBe(freshValidatingLookup);
    // 该 lookup（经 mock DNS 解析到 RFC1918）拒绝建连——重定向 hostname 跳转的连接级防护
    mockDnsLookup((_h, _o, cb) => cb(null, "10.0.0.5", 4));
    const lookup = agentOptions!.connect!.lookup as typeof validatingLookup;
    await new Promise<void>((resolve) => {
      lookup("rebind-target.example", {}, (err) => {
        expect(err).toBeTruthy();
        expect((err as NodeJS.ErrnoException).code).toBe("SSRF_BLOCKED");
        resolve();
      });
    });
  });
});

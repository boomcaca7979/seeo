// ===== P3-2 回归契约：/api/projects 域名校验与抓取层同源 =====
//
// 事故：projects 路由曾用 inline 正则 `^[a-zA-Z0-9][a-zA-Z0-9-]{0,61}[a-zA-Z0-9](?:\.[a-zA-Z]{2,})+$`，
// 其 `(?:\.[a-zA-Z]{2,})+` 要求非首标签只允许纯字母 → 错误拒绝合法主机名
// guest2.e2e-seo.test / a.example.com（run-05 attempt-7 实测 400 INVALID_DOMAIN）。
// 而 /api/audit/start、reaudit 用 seo/domain.ts 的 DOMAIN_REGEX 接受它们——
// 同一域名「能审计却不能建项目」的口径漂移。
//
// 修复：/api/projects 改用 isValidDomainHostname（与抓取层同一 DOMAIN_REGEX 单一来源）。
// 本测试钉住：合法标签规则放宽到 RFC 语义，同时保持既有输入契约
//（拒绝协议/路径/端口/用户信息/localhost/内网 IP 形态的主机名）。

import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { isValidDomainHostname } from "@/lib/seo/domain";

const ROUTE_SRC = readFileSync(
  fileURLToPath(new URL("route.ts", import.meta.url)),
  "utf-8"
);

describe("P3-2 isValidDomainHostname：合法主机名（此前被错误拒绝的必须接受）", () => {
  it("example.com", () => expect(isValidDomainHostname("example.com")).toBe(true));
  it("web2.example.com（含数字子域标签）", () => expect(isValidDomainHostname("web2.example.com")).toBe(true));
  it("guest2.e2e-seo.test（含数字+连字符子域标签，run-05 实测被旧正则拒绝）", () =>
    expect(isValidDomainHostname("guest2.e2e-seo.test")).toBe(true));
  it("sub-domain.example.com（含连字符子域标签）", () => expect(isValidDomainHostname("sub-domain.example.com")).toBe(true));
  it("a.example.com（单字符首标签，旧正则要求首标签 ≥2 字符）", () => expect(isValidDomainHostname("a.example.com")).toBe(true));
  it("大小写不敏感（与抓取层 /i 口径一致）", () => expect(isValidDomainHostname("Example.COM")).toBe(true));
});

describe("P3-2 isValidDomainHostname：非法标签形态继续拒绝", () => {
  it("标签以连字符开头 -web.example.com", () => expect(isValidDomainHostname("-web.example.com")).toBe(false));
  it("标签以连字符结尾 web-.example.com", () => expect(isValidDomainHostname("web-.example.com")).toBe(false));
  it("连续点 web2..example.com", () => expect(isValidDomainHostname("web2..example.com")).toBe(false));
  it("空标签与空串", () => {
    expect(isValidDomainHostname(".example.com")).toBe(false);
    expect(isValidDomainHostname("")).toBe(false);
    expect(isValidDomainHostname("   ")).toBe(false);
  });
  it("单标签无 TLD localhost", () => expect(isValidDomainHostname("localhost")).toBe(false));
  it("TLD 为数字段 127.0.0.1", () => expect(isValidDomainHostname("127.0.0.1")).toBe(false));
});

describe("P3-2 isValidDomainHostname：既有输入契约保持（协议/路径/端口/用户信息/内网地址形态拒绝）", () => {
  it("非法 URL http://evil.com", () => expect(isValidDomainHostname("http://evil.com")).toBe(false));
  it("带路径 example.com/path", () => expect(isValidDomainHostname("example.com/path")).toBe(false));
  it("带端口 example.com:8080", () => expect(isValidDomainHostname("example.com:8080")).toBe(false));
  it("用户信息 user@evil.com", () => expect(isValidDomainHostname("user@evil.com")).toBe(false));
  it("内网 IP 10.0.0.1 / 192.168.1.1 / 169.254.169.254 / 0.0.0.0 / [::1]", () => {
    expect(isValidDomainHostname("10.0.0.1")).toBe(false);
    expect(isValidDomainHostname("192.168.1.1")).toBe(false);
    expect(isValidDomainHostname("169.254.169.254")).toBe(false);
    expect(isValidDomainHostname("0.0.0.0")).toBe(false);
    expect(isValidDomainHostname("[::1]")).toBe(false);
  });
});

describe("P3-2 路由契约：/api/projects 必须使用单一来源校验", () => {
  it("route.ts 引用 isValidDomainHostname（seo/domain.ts 单一来源）", () => {
    expect(ROUTE_SRC).toContain("isValidDomainHostname");
  });
  it("旧 inline 正则已移除（防止口径再次漂移）", () => {
    expect(ROUTE_SRC).not.toContain('[a-zA-Z]{2,}');
    expect(ROUTE_SRC).not.toContain("domainRegex");
  });
  it("校验通过 400 分支仍返回 INVALID_DOMAIN code（错误契约不变）", () => {
    expect(ROUTE_SRC).toContain('code: "INVALID_DOMAIN"');
    expect(ROUTE_SRC).toContain("status: 400");
  });
});

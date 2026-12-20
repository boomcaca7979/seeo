import { describe, it, expect } from "vitest";
import { normalizeCompetitorDomain } from "./competitor-domain";

describe("normalizeCompetitorDomain", () => {
  it("去协议、路径、尾斜线并转小写", () => {
    expect(normalizeCompetitorDomain("  HTTPS://Example.COM/Path/?q=1  ")).toBe("example.com");
    expect(normalizeCompetitorDomain("http://sub.example.co.uk/")).toBe("sub.example.co.uk");
    expect(normalizeCompetitorDomain("example.com/")).toBe("example.com");
    expect(normalizeCompetitorDomain("Example.COM")).toBe("example.com");
  });

  it("去掉前导 www.（只去一层）", () => {
    expect(normalizeCompetitorDomain("https://www.example.com/")).toBe("example.com");
    expect(normalizeCompetitorDomain("www.example.com")).toBe("example.com");
    expect(normalizeCompetitorDomain("www.www.example.com")).toBe("www.example.com");
  });

  it("非法输入返回 null", () => {
    for (const bad of [
      "",
      "   ",
      "not a domain",
      "localhost",
      "example",
      "http://user:pass@example.com",
      "example.com:8080",
      "javascript:alert(1)",
      "ftp://example.com",
      "-bad.example.com",
      "bad-.example.com",
      "www.com",
      "exa_mple.com",
    ]) {
      expect(normalizeCompetitorDomain(bad), bad).toBeNull();
    }
  });

});

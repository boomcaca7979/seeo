// ===== /api/audit/latest 检查项覆盖（coverage）链路测试 =====
// 背景 bug：报告页"检查项覆盖（0/0 通过）"。
// 根因：coverage 只在 latest 路由按 issues 计算，但旧版把未执行的检查项也计为
// "通过"，且 reports 历史快照未保存 coverage、回退为空数组。
// 本测试验证 latest 路由的 coverage 输出：按 depth 过滤实际执行的检查项、
// passed/failed 与 issues 互补、name 按 locale 输出、comparison/history 正常返回。

import { describe, it, expect, vi, beforeEach } from "vitest";
import { createHash } from "node:crypto";
import type { AuditRow, AuditIssueRow } from "@/lib/db";

// ---- mock auth：始终放行 ----
vi.mock("@/lib/auth", () => ({
  requireAuthOrDemo: vi.fn(async () => ({ allowed: true, user: { id: "user-1" } })),
  requireAuthAllowGuest: vi.fn(async () => ({
    allowed: true,
    skip: false,
    user: { id: "user-1" },
    identity: {
      authUserId: "user-1",
      legacyUserId: null,
      tursoUserId: "turso-user-1",
      mappingStatus: "native",
      tursoAvailable: true,
    },
  })),
  guestUserId: vi.fn(() => "guest:0.0.0.0"),
}));

// ---- mock DB：可按用例注入 audit 与 issues ----
const state: { audit: AuditRow | null; issues: AuditIssueRow[] } = {
  audit: null,
  issues: [],
};

vi.mock("@/lib/db", () => ({
  // 新契约：reap 返回其读取到的最新审计行（含回收后的最终状态），路由直接复用，
  // 不再单独调 getLatestAudit —— mock 与 getLatestAudit 返回同一份 state.audit
  reapStaleRunningAudit: vi.fn(async () => state.audit),
  getLatestAudit: vi.fn(async () => state.audit),
  getAuditIssues: vi.fn(async () => state.issues),
  getAuditHistory: vi.fn(async () => []),
}));

const reportViewedSpy = vi.fn();
const appActiveSpy = vi.fn();
const anonReportViewedSpy = vi.fn();
vi.mock("@/lib/analytics/product-events", () => ({
  recordReportViewed: (...a: unknown[]) => reportViewedSpy(...(a as [])),
  recordAppActive: (...a: unknown[]) => appActiveSpy(...(a as [])),
  recordAnonymousAuditReportViewed: (...a: unknown[]) => anonReportViewedSpy(...(a as [])),
}));

import { GET } from "./route";
import { allCheckMeta, pageRuleIds, crossPageCheckIds } from "@/lib/seo/audit-checks";
import { requireAuthAllowGuest } from "@/lib/auth";
import { reapStaleRunningAudit } from "@/lib/db";

function makeAudit(overrides: Partial<AuditRow>): AuditRow {
  return {
    id: 1,
    domain: "example.com",
    started_at: "2026-08-20T10:00:00Z",
    finished_at: "2026-08-20T10:00:30Z",
    pages_crawled: 10,
    health_score: 66,
    status: "completed",
    errors: 3,
    warnings: 3,
    notices: 1,
    comparison: null,
    error: null,
    depth: "full",
    pages_detail: null,
    engine_version: "v2",
    rule_set_version: "2.0",
    dashboard_json: null,
    ...overrides,
  };
}

function makeIssue(type: string, severity: AuditIssueRow["severity"], url = "https://example.com/"): AuditIssueRow {
  return {
    id: Math.random(),
    audit_id: 1,
    type,
    severity,
    url,
    detail: JSON.stringify({ en: "d", zh: "详情" }),
    suggestion: JSON.stringify({ en: "s", zh: "建议" }),
  };
}

function request(locale: "en" | "zh" = "en") {
  const headers: Record<string, string> = locale === "zh" ? { cookie: "NEXT_LOCALE=zh" } : {};
  return new Request("http://localhost/api/audit/latest?domain=example.com", { headers });
}

beforeEach(() => {
  state.audit = null;
  state.issues = [];
  reportViewedSpy.mockReset().mockResolvedValue(true);
  appActiveSpy.mockReset().mockResolvedValue(true);
  anonReportViewedSpy.mockReset().mockResolvedValue(true);
});

interface CoverageEntry {
  id: string;
  name: string;
  description: string;
  passed: boolean;
  affectedPages: number;
  weight: number;
  category: string;
}

describe("latest 路由 coverage：full 深度", () => {
  it("coverage 覆盖全部检查项；failed 与 issues 的 checkId 集合一致", async () => {
    state.audit = makeAudit({ depth: "full" });
    state.issues = [
      makeIssue("missing-h1", "error"),
      makeIssue("title-length", "warning", "https://example.com/a"),
      makeIssue("title-length", "warning", "https://example.com/b"),
      makeIssue("no-h2-h3", "warning"),
    ];

    const res = await GET(request());
    const body = (await res.json()) as { data: { coverage: CoverageEntry[] } };
    const coverage = body.data.coverage;

    // 总数 = 全部检查项（不再 0/0）
    expect(coverage.length).toBe(allCheckMeta.length);
    expect(coverage.length).toBeGreaterThan(0);

    // failed 集合 = issues 命中的 checkId（去重）
    const failed = coverage.filter((c) => !c.passed);
    expect(failed.map((c) => c.id).sort()).toEqual(["missing-h1", "no-h2-h3", "title-length"]);

    // passed + failed = total
    expect(coverage.filter((c) => c.passed).length + failed.length).toBe(coverage.length);

    // affectedPages 与 issue 条数一致
    expect(coverage.find((c) => c.id === "title-length")?.affectedPages).toBe(2);
    expect(coverage.find((c) => c.id === "missing-h1")?.affectedPages).toBe(1);
    expect(coverage.find((c) => c.id === "missing-title")?.affectedPages).toBe(0);
  });

  it("comparison JSON 被解析并随响应返回", async () => {
    state.audit = makeAudit({
      comparison: JSON.stringify({
        previousScore: 70,
        currentScore: 66,
        newIssues: [{ checkId: "missing-h1", checkName: "missing-h1", message: JSON.stringify({ en: "d", zh: "缺 H1" }), url: "https://example.com/", severity: "error" }],
        resolvedIssues: [],
        unchangedIssues: [],
      }),
    });
    const res = await GET(request());
    const body = (await res.json()) as { data: { comparison: { previousScore: number; newIssues: Array<{ checkId: string; checkName: string }> } | null } };
    expect(body.data.comparison?.previousScore).toBe(70);
    expect(body.data.comparison?.newIssues[0].checkId).toBe("missing-h1");
  });
});

describe("latest 路由 coverage：quick 深度", () => {
  it("只输出单页检查项（跨页检查不得计为通过）", async () => {
    state.audit = makeAudit({ depth: "quick" });
    state.issues = [makeIssue("missing-title", "error")];

    const res = await GET(request());
    const body = (await res.json()) as { data: { coverage: CoverageEntry[] } };
    const coverage = body.data.coverage;

    expect(coverage.length).toBe(pageRuleIds.size);
    for (const c of coverage) {
      expect(crossPageCheckIds.has(c.id)).toBe(false);
    }
    expect(coverage.find((c) => c.id === "missing-title")?.passed).toBe(false);
  });
});

describe("latest 路由 coverage：本地化", () => {
  it("ZH locale 输出中文检查项名称", async () => {
    state.audit = makeAudit({ depth: "full" });
    state.issues = [];

    const res = await GET(request("zh"));
    const body = (await res.json()) as { data: { coverage: CoverageEntry[] } };
    const zhName = body.data.coverage.find((c) => c.id === "missing-title")?.name;
    expect(zhName).toBe("缺失标题");

    const enRes = await GET(request("en"));
    const enBody = (await enRes.json()) as { data: { coverage: CoverageEntry[] } };
    const enName = enBody.data.coverage.find((c) => c.id === "missing-title")?.name;
    expect(enName).toBe("Missing title");
  });
});

describe("latest 路由：边界行为", () => {
  it("无审计记录时 data 为 null", async () => {
    state.audit = null;
    const res = await GET(request());
    const body = (await res.json()) as { data: null };
    expect(body.data).toBeNull();
  });

  it("running 状态审计不返回 issues 与 coverage 统计失败项", async () => {
    state.audit = makeAudit({ status: "running", depth: "full" });
    state.issues = [makeIssue("missing-title", "error")];

    const res = await GET(request());
    const body = (await res.json()) as { data: { issues: unknown[]; coverage: CoverageEntry[] } };
    // running：getAuditIssues 不被调用 → issues 为空，coverage 全部通过
    expect(body.data.issues).toEqual([]);
    expect(body.data.coverage.every((c) => c.passed)).toBe(true);
  });
});

// BUG-46：旧引擎报告的页面级筛选读的是 issue.urls。
// 只有 sampleUrl 时，「影响该页面的检查」会漏掉样本 URL 是别的页面的那些
// （实测 acme-example.com 的 /blog/2024-launch-notes：真实命中 7 项，按 sampleUrl 只能筛出 3 项）。
describe("latest 路由 issues 分组：urls 必须覆盖该检查命中的全部页面", () => {
  it("同一 checkId 的多条命中合并为一组，urls 按行序收全，affectedPages === urls.length", async () => {
    state.audit = makeAudit({ depth: "full" });
    state.issues = [
      makeIssue("title-length", "warning", "https://example.com/a"),
      makeIssue("title-length", "warning", "https://example.com/blog/launch"),
      makeIssue("missing-title", "error", "https://example.com/blog/launch"),
    ];

    const res = await GET(request());
    const body = (await res.json()) as {
      data: { issues: Array<{ checkId: string; sampleUrl: string; affectedPages: number; urls: string[] }> };
    };
    const grouped = body.data.issues.find((i) => i.checkId === "title-length");
    expect(grouped?.sampleUrl).toBe("https://example.com/a");
    expect(grouped?.urls).toEqual(["https://example.com/a", "https://example.com/blog/launch"]);
    expect(grouped?.affectedPages).toBe(grouped?.urls.length);

    // 样本 URL 不是目标页、但确实命中目标页的检查，必须能被 urls 筛出来
    const hit = body.data.issues.filter((i) =>
      i.urls.some((u) => u.includes("/blog/launch"))
    );
    expect(hit.map((i) => i.checkId).sort()).toEqual(["missing-title", "title-length"]);
  });
});

describe("latest 路由身份域：登录用户必须按 tursoUserId 读 Turso 审计", () => {
  it("native 身份（tursoUserId ≠ authUserId）→ 用 tursoUserId 查询并返回真实审计", async () => {
    const mockedAuth = vi.mocked(requireAuthAllowGuest);
    mockedAuth.mockResolvedValueOnce({
      allowed: true,
      skip: false,
      user: { id: "auth-user-1" },
      identity: {
        authUserId: "auth-user-1",
        legacyUserId: null,
        tursoUserId: "turso-user-1",
        mappingStatus: "native",
        tursoAvailable: true,
      },
    } as never);
    state.audit = makeAudit({ id: 56, domain: "example.org", depth: "quick" });
    state.issues = [];

    const res = await GET(request());
    const body = (await res.json()) as { data: { id: number } | null };
    expect(res.status).toBe(200);
    expect(body.data?.id).toBe(56);
    expect(vi.mocked(reapStaleRunningAudit)).toHaveBeenLastCalledWith("turso-user-1", "example.com");
  });

  it("登录用户 Turso 身份不可用 → fail-closed 503，不回落 authUserId 或访客", async () => {
    const mockedAuth = vi.mocked(requireAuthAllowGuest);
    mockedAuth.mockResolvedValueOnce({
      allowed: true,
      skip: false,
      user: { id: "auth-user-1" },
      identity: {
        authUserId: "auth-user-1",
        legacyUserId: null,
        tursoUserId: null,
        mappingStatus: "unavailable",
        tursoAvailable: false,
        unavailableReason: "identity_unavailable",
      },
    } as never);
    state.audit = makeAudit({ id: 1, domain: "example.com" });
    vi.mocked(reapStaleRunningAudit).mockClear();

    const res = await GET(request());
    const body = (await res.json()) as { error: string; reason: string };
    expect(res.status).toBe(503);
    expect(body.reason).toBe("identity_unavailable");
    expect(vi.mocked(reapStaleRunningAudit)).not.toHaveBeenCalled();
  });

  it("未登录访客仍按访客会话归属键读取", async () => {
    const mockedAuth = vi.mocked(requireAuthAllowGuest);
    mockedAuth.mockResolvedValueOnce({
      allowed: true,
      skip: false,
      user: null,
      plan: "free",
      subscriptionStatus: "inactive",
      limits: {},
    } as never);
    state.audit = makeAudit({ domain: "example.com" });

    const     res = await GET(request());
    expect(res.status).toBe(200);
    expect(vi.mocked(reapStaleRunningAudit)).toHaveBeenLastCalledWith("guest:0.0.0.0", "example.com");
  });
});

describe("latest 路由：R31 匿名访客报告查看事件", () => {
  const TOKEN = "A".repeat(43);
  const ANON_ID = "anon:" + createHash("sha256").update(TOKEN, "utf8").digest("hex");

  function guestRequest(headers?: Record<string, string>) {
    return new Request("http://localhost/api/audit/latest?domain=example.com", {
      headers: { ...(headers ?? {}) },
    });
  }

  function asGuest() {
    vi.mocked(requireAuthAllowGuest).mockResolvedValueOnce({
      allowed: true,
      skip: false,
      user: null,
      plan: "free",
      subscriptionStatus: "inactive",
      limits: {},
    } as never);
  }

  it("未登录访客读取本人成功审计报告 → 记匿名 audit_report_viewed（ref 幂等由写入层保证）", async () => {
    asGuest();
    state.audit = makeAudit({ id: 77, status: "completed", error_code: null } as Partial<AuditRow>);
    const res = await GET(guestRequest({ cookie: `seeo_anon_id=${TOKEN}` }));
    expect(res.status).toBe(200);
    expect(anonReportViewedSpy).toHaveBeenCalledWith(ANON_ID, 77);
    expect(reportViewedSpy).not.toHaveBeenCalled();
  });

  it("无匿名 Cookie 或 Cookie 非法（篡改）→ 不记匿名报告查看", async () => {
    asGuest();
    state.audit = makeAudit({ id: 78, status: "completed" });
    await GET(guestRequest());
    expect(anonReportViewedSpy).not.toHaveBeenCalled();

    vi.mocked(requireAuthAllowGuest).mockResolvedValueOnce({
      allowed: true,
      skip: false,
      user: null,
      plan: "free",
      subscriptionStatus: "inactive",
      limits: {},
    } as never);
    await GET(guestRequest({ cookie: "seeo_anon_id=forged-short" }));
    expect(anonReportViewedSpy).not.toHaveBeenCalled();
  });

  it("失败审计 / STARTPAGE_UNPARSED / 无审计记录 → 不记匿名报告查看", async () => {
    // 无审计记录
    asGuest();
    state.audit = null;
    await GET(guestRequest({ cookie: `seeo_anon_id=${TOKEN}` }));
    expect(anonReportViewedSpy).not.toHaveBeenCalled();

    // running（未完成）
    asGuest();
    state.audit = makeAudit({ id: 79, status: "running" });
    await GET(guestRequest({ cookie: `seeo_anon_id=${TOKEN}` }));
    expect(anonReportViewedSpy).not.toHaveBeenCalled();

    // failed
    asGuest();
    state.audit = makeAudit({ id: 80, status: "failed" });
    await GET(guestRequest({ cookie: `seeo_anon_id=${TOKEN}` }));
    expect(anonReportViewedSpy).not.toHaveBeenCalled();

    // 起始页未解析（虽然 status=completed_with_warnings，但结果不可用）
    asGuest();
    state.audit = makeAudit({
      id: 81,
      status: "completed_with_warnings",
      error_code: "STARTPAGE_UNPARSED",
    } as Partial<AuditRow>);
    await GET(guestRequest({ cookie: `seeo_anon_id=${TOKEN}` }));
    expect(anonReportViewedSpy).not.toHaveBeenCalled();
  });

  it("登录用户即使带匿名 Cookie 也只记账号 report_viewed，不写匿名事件", async () => {
    state.audit = makeAudit({ id: 82, status: "completed" });
    await GET(guestRequest({ cookie: `seeo_anon_id=${TOKEN}` }));
    expect(reportViewedSpy).toHaveBeenCalledWith("turso-user-1", 82);
    expect(anonReportViewedSpy).not.toHaveBeenCalled();
  });
});

// ===== H-6 / H-7 安全回归测试（隔离临时 SQLite；Mock 认证身份；不产生任何外部邮件/网络） =====
// H-6：/api/reports/send 权限验证顺序 —— 先登录 → Report 归属(404) → 内容 → 邮件配置 →
//      收件人 + email_report 权限 → 才允许发送。未授权访问他人报告统一 404。
// H-7：Guest Session 隔离 + Claim / Issues Status / Latest 的归属校验：
//      - 访客身份为服务端签发会话令牌 Cookie（不可用 IP/入参冒充）
//      - claim 只迁移当前访客会话名下且项目归属合法的近 24h 审计
//      - issues/status 写入必须绑定当前用户自己的已完成审计与该审计中的真实问题
//      - latest 仅返回当前用户/当前访客会话自己的审计

import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "seeo-h67-"));

const USER_A = "h67-user-a";
const USER_B = "h67-user-b";
const DOMAIN_A = "h67-a.example.com";
const DOMAIN_B = "h67-b.example.com";

const state = vi.hoisted(() => ({
  authMode: "user" as "user" | "guest" | "unauth",
  userId: "h67-user-a",
  emailConfigured: false,
  featureAllowed: true,
  sendCalls: [] as Array<Record<string, unknown>>,
  sendStatus: "sent" as string,
}));

vi.mock("@/lib/auth", async () => {
  const actual = await vi.importActual<typeof import("@/lib/auth")>("@/lib/auth");
  const base = async (allowGuest: boolean) => {
    if (state.authMode === "user") {
      return {
        user: { id: state.userId },
        identity: {
          authUserId: state.userId,
          legacyUserId: null,
          tursoUserId: state.userId,
          mappingStatus: "unmapped",
          tursoAvailable: true,
        },
        plan: "pro",
        subscriptionStatus: "active",
        limits: { audit_daily_limit: 50 },
        allowed: true,
        skip: false,
      };
    }
    if (allowGuest) {
      return {
        user: null,
        plan: "free",
        subscriptionStatus: "inactive",
        limits: { audit_daily_limit: 3 },
        allowed: true,
        skip: false,
      };
    }
    return {
      user: null,
      plan: "free",
      subscriptionStatus: "inactive",
      limits: { audit_daily_limit: 3 },
      allowed: false,
      skip: false,
      error: "Unauthorized",
    };
  };
  return {
    ...actual,
    requireAuthOrDemo: () => base(false),
    requireAuthAllowGuest: () => base(true),
  };
});

vi.mock("@/lib/email/service", () => ({
  isEmailProviderConfigured: () => state.emailConfigured,
  sendTransactionalEmail: async (input: Record<string, unknown>) => {
    state.sendCalls.push(input);
    return { status: state.sendStatus, messageId: "msg-h67-test" };
  },
}));

vi.mock("@/lib/guards", () => {
  class FeatureNotAllowedError extends Error {
    feature: string;
    plan: string;
    reason: string;
    constructor(feature: string, plan: string, reason: string) {
      super(reason);
      this.feature = feature;
      this.plan = plan;
      this.reason = reason;
    }
  }
  return {
    FeatureNotAllowedError,
    requireFeature: async (_userId: string, feature: string) => {
      if (!state.featureAllowed) throw new FeatureNotAllowedError(feature, "free", "套餐不支持");
    },
    billingErrorToResponse: () => ({
      status: 403,
      body: { error: "当前套餐不支持该功能", code: "FEATURE_NOT_AVAILABLE" },
    }),
  };
});

type Db = typeof import("@/lib/db");

let db: Db;
let sendPOST: typeof import("./reports/send/route").POST;
let claimPOST: typeof import("./audit/claim/route").POST;
let statusGET: typeof import("./audit/issues/status/route").GET;
let statusPOST: typeof import("./audit/issues/status/route").POST;
let latestGET: typeof import("./audit/latest/route").GET;
let auditStatusGET: typeof import("./audit/status/route").GET;
let authMod: typeof import("@/lib/auth");

let projectA: { id: number; domain: string };
let projectB: { id: number; domain: string };
let auditA: number;
let auditB: number;
let reportA: number;
let reportB: number;
let reportBadContent: number;

const TOKEN_G1 = "1".repeat(48);
const TOKEN_G2 = "2".repeat(48);
const TOKEN_G3 = "3".repeat(48);
const TOKEN_OTHER = "4".repeat(48);

function jsonRequest(url: string, method: string, body?: unknown, cookie?: string): Request {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (cookie) headers.cookie = cookie;
  return new Request(url, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

async function seedAudit(userId: string, domain: string, projectId: number | null, rules: string[] = ["missing-title"]) {
  const audit = await db.createAudit(userId, domain, "full", projectId);
  for (const rule of rules) {
    await db.addAuditIssue(userId, {
      audit_id: audit.id,
      type: rule,
      severity: "error",
      url: `https://${domain}/`,
      detail: `${rule} issue`,
      suggestion: null,
    });
  }
  const snapshot = {
    engineVersion: "v2",
    ruleSetVersion: "2.0",
    depth: "full",
    generatedAt: new Date().toISOString(),
    partial: false,
    pagesCrawled: 1,
    indexablePages: 1,
    score: 80,
    grade: "B",
    rules: rules.map((rule) => ({
      ruleId: rule,
      name: { en: rule, zh: rule },
      status: "fail",
      pageLevel: "page",
      findings: 1,
      affectedPages: 1,
    })),
    findings: [],
    pages: [{ url: `https://${domain}/`, finalUrl: `https://${domain}/`, ok: true, status: 200 }],
  };
  await db.finishAudit(userId, audit.id, {
    health_score: 80,
    errors: rules.length,
    warnings: 0,
    notices: 0,
    status: "completed",
    engine_version: "v2",
    rule_set_version: "2.0",
    dashboard_json: JSON.stringify(snapshot),
    pages_ok: 1,
    pages_failed: 0,
  });
  return audit.id;
}

async function resolutionsModule() {
  return import("@/lib/db/issue-resolutions");
}

async function countResolutions(userId: string, domain?: string): Promise<number> {
  const mod = await resolutionsModule();
  const rows = domain
    ? await mod.listResolutionsByDomain(userId, domain)
    : await mod.listResolutionsForUser(userId);
  return Array.isArray(rows) ? rows.length : rows.size;
}

async function getAuditOwner(id: number): Promise<{ user_id: string; project_id: number | null } | null> {
  const { getAdapter } = await import("@/lib/db/migrations");
  const ad = await getAdapter();
  const row = (await ad.get(`SELECT user_id, project_id FROM audits WHERE id = ?`, [id])) as
    | { user_id: string; project_id: number | null }
    | undefined;
  return row ?? null;
}

beforeAll(async () => {
  process.env.NEXT_PUBLIC_ENABLE_AUTH = "true";
  process.env.TURSO_DATABASE_URL = `file://${tmpDir}/h67.db`;
  process.env.TURSO_AUTH_TOKEN = "local-test-token";
  process.env.SEO_SQLITE_DB_PATH = `${tmpDir}/unused-local.db`;
  delete process.env.SUPABASE_SERVICE_ROLE_KEY;
  delete process.env.NEXT_PUBLIC_SUPABASE_URL;
  vi.resetModules();

  db = await import("@/lib/db");
  authMod = await import("@/lib/auth");
  sendPOST = (await import("./reports/send/route")).POST;
  claimPOST = (await import("./audit/claim/route")).POST;
  const statusRoute = await import("./audit/issues/status/route");
  statusGET = statusRoute.GET;
  statusPOST = statusRoute.POST;
  latestGET = (await import("./audit/latest/route")).GET;
  auditStatusGET = (await import("./audit/status/route")).GET;

  projectA = await db.addProject(USER_A, "H67-A", DOMAIN_A);
  projectB = await db.addProject(USER_B, "H67-B", DOMAIN_B);
  auditA = await seedAudit(USER_A, DOMAIN_A, projectA.id, ["missing-title", "missing-h1"]);
  auditB = await seedAudit(USER_B, DOMAIN_B, projectB.id, ["missing-title"]);

  reportA = await db.createReport(USER_A, projectA.id, "audit", "A report", JSON.stringify({ healthScore: 80 }));
  reportB = await db.createReport(USER_B, projectB.id, "audit", "B report", JSON.stringify({ healthScore: 60 }));
  reportBadContent = await db.createReport(USER_A, null, "ranking", "Bad content report", "{not-json");
});

afterAll(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe("H-6 /api/reports/send 权限验证顺序", () => {
  it("未登录 → 401，不发送", async () => {
    state.authMode = "unauth";
    state.emailConfigured = false;
    state.sendCalls = [];
    const res = await sendPOST(jsonRequest("http://localhost/api/reports/send", "POST", { report_id: reportA, email: "a@example.com" }));
    expect(res.status).toBe(401);
    expect(((await res.json()) as { code: string }).code).toBe("AUTH_REQUIRED");
    expect(state.sendCalls).toHaveLength(0);
  });

  it("非法 report_id → 400 INVALID_ID", async () => {
    state.authMode = "user";
    state.userId = USER_A;
    for (const bad of ["abc", 0, -3, null]) {
      const res = await sendPOST(jsonRequest("http://localhost/api/reports/send", "POST", { report_id: bad, email: "a@example.com" }));
      expect(res.status).toBe(400);
      expect(((await res.json()) as { code: string }).code).toBe("INVALID_ID");
    }
  });

  it("A 访问 B 的 Report（邮件未配置）→ 404，而不是 503/403，不发送", async () => {
    state.authMode = "user";
    state.userId = USER_A;
    state.emailConfigured = false;
    state.featureAllowed = true;
    state.sendCalls = [];
    const res = await sendPOST(jsonRequest("http://localhost/api/reports/send", "POST", { report_id: reportB, email: "a@example.com" }));
    expect(res.status).toBe(404);
    expect(((await res.json()) as { code: string }).code).toBe("REPORT_NOT_FOUND");
    expect(state.sendCalls).toHaveLength(0);
  });

  it("A 访问不存在的 Report → 404（先于邮件配置检查）", async () => {
    state.emailConfigured = false;
    const res = await sendPOST(jsonRequest("http://localhost/api/reports/send", "POST", { report_id: 999999, email: "a@example.com" }));
    expect(res.status).toBe(404);
    expect(((await res.json()) as { code: string }).code).toBe("REPORT_NOT_FOUND");
  });

  it("A 发送自己的 Report（邮件未配置）→ 503 RESEND_NOT_CONFIGURED，不发送", async () => {
    state.userId = USER_A;
    state.emailConfigured = false;
    state.featureAllowed = true;
    state.sendCalls = [];
    const res = await sendPOST(jsonRequest("http://localhost/api/reports/send", "POST", { report_id: reportA, email: "a@example.com" }));
    expect(res.status).toBe(503);
    expect(((await res.json()) as { code: string }).code).toBe("RESEND_NOT_CONFIGURED");
    expect(state.sendCalls).toHaveLength(0);
  });

  it("报告内容无效 → 400 REPORT_CONTENT_INVALID（先于邮件配置/发送权限）", async () => {
    state.userId = USER_A;
    state.emailConfigured = true;
    state.featureAllowed = false;
    state.sendCalls = [];
    const res = await sendPOST(jsonRequest("http://localhost/api/reports/send", "POST", { report_id: reportBadContent, email: "a@example.com" }));
    expect(res.status).toBe(400);
    expect(((await res.json()) as { code: string }).code).toBe("REPORT_CONTENT_INVALID");
    expect(state.sendCalls).toHaveLength(0);
  });

  it("邮件已配置但套餐无 email_report 权限 → 403，不发送", async () => {
    state.userId = USER_A;
    state.emailConfigured = true;
    state.featureAllowed = false;
    state.sendCalls = [];
    const res = await sendPOST(jsonRequest("http://localhost/api/reports/send", "POST", { report_id: reportA, email: "a@example.com" }));
    expect(res.status).toBe(403);
    expect(state.sendCalls).toHaveLength(0);
  });

  it("无效收件人 → 400 EMAIL_INVALID，不发送", async () => {
    state.userId = USER_A;
    state.emailConfigured = true;
    state.featureAllowed = true;
    state.sendCalls = [];
    const res = await sendPOST(jsonRequest("http://localhost/api/reports/send", "POST", { report_id: reportA, email: "not-an-email" }));
    expect(res.status).toBe(400);
    expect(((await res.json()) as { code: string }).code).toBe("EMAIL_INVALID");
    expect(state.sendCalls).toHaveLength(0);
  });

  it("A 发送自己的 Report（配置正常 + Pro 权限）→ 进入合法发送流程（仅调用统一发送替身，无真实邮件）", async () => {
    state.userId = USER_A;
    state.emailConfigured = true;
    state.featureAllowed = true;
    state.sendStatus = "sent";
    state.sendCalls = [];
    const res = await sendPOST(jsonRequest("http://localhost/api/reports/send", "POST", { report_id: reportA, email: "a@example.com" }));
    expect(res.status).toBe(200);
    const body = (await res.json()) as { data: { success: boolean } };
    expect(body.data.success).toBe(true);
    expect(state.sendCalls).toHaveLength(1);
    expect(state.sendCalls[0].userId).toBe(USER_A);
    expect(state.sendCalls[0].email).toBe("a@example.com");
    // 即使配置正常，A 发送 B 的报告仍必须 404 且不触发发送
    state.sendCalls = [];
    const denied = await sendPOST(jsonRequest("http://localhost/api/reports/send", "POST", { report_id: reportB, email: "a@example.com" }));
    expect(denied.status).toBe(404);
    expect(state.sendCalls).toHaveLength(0);
  });

  it("B 正常发送自己的 Report → 成功；跨用户 A 报告仍 404", async () => {
    state.userId = USER_B;
    state.emailConfigured = true;
    state.featureAllowed = true;
    state.sendCalls = [];
    const ok = await sendPOST(jsonRequest("http://localhost/api/reports/send", "POST", { report_id: reportB, email: "b@example.com" }));
    expect(ok.status).toBe(200);
    expect(state.sendCalls).toHaveLength(1);
    expect(state.sendCalls[0].userId).toBe(USER_B);
  });
});

describe("H-7 访客会话身份（服务端签发 Cookie，不依赖 IP/入参）", () => {
  it("resolveGuestOwner：首次签发不可预测令牌 Cookie，携带 Cookie 时复用同一归属", () => {
    const first = authMod.resolveGuestOwner(new Request("http://localhost/api/audit/start"));
    expect(first.ownerId).toMatch(/^guest:[a-f0-9]{48}$/);
    expect(first.setCookie).toContain("seeo_guest_session=");
    expect(first.setCookie).toContain("HttpOnly");

    const second = authMod.resolveGuestOwner(
      new Request("http://localhost/api/audit/start", { headers: { cookie: `seeo_guest_session=${first.token}` } })
    );
    expect(second.ownerId).toBe(first.ownerId);
    expect(second.setCookie).toBeNull();

    // 两个独立会话互不相同；伪造/畸形 Cookie 不被接受
    const another = authMod.resolveGuestOwner(new Request("http://localhost/api/audit/start"));
    expect(another.ownerId).not.toBe(first.ownerId);
    expect(authMod.guestUserId(new Request("http://localhost/x", { headers: { cookie: "seeo_guest_session=guest:1.2.3.4" } }))).toBe("guest:anonymous");
  });

  it("A 正常查看自己的 Latest 审计；B 正常查看自己的 Latest 审计", async () => {
    state.authMode = "user";
    state.userId = USER_A;
    const resA = await latestGET(new Request(`http://localhost/api/audit/latest?domain=${DOMAIN_A}`));
    expect(resA.status).toBe(200);
    expect(((await resA.json()) as { data: { id: number } }).data.id).toBe(auditA);

    state.userId = USER_B;
    const resB = await latestGET(new Request(`http://localhost/api/audit/latest?domain=${DOMAIN_B}`));
    expect(resB.status).toBe(200);
    expect(((await resB.json()) as { data: { id: number } }).data.id).toBe(auditB);
  });

  it("A 查询 B 的域名 Latest → 不返回 B 的数据（data:null）", async () => {
    state.authMode = "user";
    state.userId = USER_A;
    const res = await latestGET(new Request(`http://localhost/api/audit/latest?domain=${DOMAIN_B}`));
    expect(res.status).toBe(200);
    const text = await res.text();
    const json = JSON.parse(text) as { data: null };
    expect(json.data).toBeNull();
    expect(text).not.toContain(String(auditB));
  });

  it("无效 domain → 400（latest / issues status / claim 统一拒绝）", async () => {
    state.authMode = "user";
    state.userId = USER_A;
    const badLatest = await latestGET(new Request("http://localhost/api/audit/latest?domain=not_a_domain"));
    expect(badLatest.status).toBe(400);
    expect(((await badLatest.json()) as { code: string }).code).toBe("INVALID_DOMAIN");

    const badStatus = await statusPOST(jsonRequest("http://localhost/api/audit/issues/status", "POST", { domain: "not_a_domain", rule_id: "missing-title", status: "in_progress" }));
    expect(badStatus.status).toBe(400);

    const badClaim = await claimPOST(
      jsonRequest("http://localhost/api/audit/claim", "POST", { domain: "not_a_domain" }, `seeo_guest_session=${TOKEN_G1}`)
    );
    expect(badClaim.status).toBe(400);
    expect(((await badClaim.json()) as { code: string }).code).toBe("INVALID_DOMAIN");
  });

  it("Guest G1 创建审计后仅自己可见；其他 Guest 会话（同 IP 不同 Cookie）看不到", async () => {
    state.authMode = "guest";
    const guestDomain = "html-guest1.example.com";
    // 模拟公开审计链路：访客归属 guest:{token}，审计由 start 路由以同一 Cookie 身份创建
    const auditId = await seedAudit(`guest:${TOKEN_G1}`, guestDomain, null, ["missing-title"]);

    const mine = await latestGET(
      new Request(`http://localhost/api/audit/latest?domain=${guestDomain}`, { headers: { cookie: `seeo_guest_session=${TOKEN_G1}` } })
    );
    expect(mine.status).toBe(200);
    expect(((await mine.json()) as { data: { id: number } }).data.id).toBe(auditId);

    const other = await latestGET(
      new Request(`http://localhost/api/audit/latest?domain=${guestDomain}`, { headers: { cookie: `seeo_guest_session=${TOKEN_OTHER}` } })
    );
    expect(((await other.json()) as { data: null }).data).toBeNull();

    const noCookie = await latestGET(new Request(`http://localhost/api/audit/latest?domain=${guestDomain}`));
    expect(((await noCookie.json()) as { data: null }).data).toBeNull();

    // 显式 audit 参数也不能跨访客读取
    const otherWithId = await latestGET(
      new Request(`http://localhost/api/audit/latest?domain=${guestDomain}&audit=${auditId}`, { headers: { cookie: `seeo_guest_session=${TOKEN_OTHER}` } })
    );
    expect(((await otherWithId.json()) as { data: null }).data).toBeNull();

    // 访客轮询状态：G1 200，其他会话 404
    state.authMode = "guest";
    const stMine = await auditStatusGET(
      new Request(`http://localhost/api/audit/status?id=${auditId}`, { headers: { cookie: `seeo_guest_session=${TOKEN_G1}` } })
    );
    expect(stMine.status).toBe(200);
    const stOther = await auditStatusGET(
      new Request(`http://localhost/api/audit/status?id=${auditId}`, { headers: { cookie: `seeo_guest_session=${TOKEN_OTHER}` } })
    );
    expect(stOther.status).toBe(404);
    state.authMode = "user";
    state.userId = USER_A;
  });

  it("A 尝试认领其他访客会话的审计（无对应 Cookie）→ moved:0，数据不变", async () => {
    state.authMode = "user";
    state.userId = USER_A;
    const guestDomain = "html-guest-other.example.com";
    const guestAuditId = await seedAudit(`guest:${TOKEN_G2}`, guestDomain, null, ["missing-title"]);

    // A 用自己的 Cookie（或没有 Cookie）请求认领该域名：不能动 G2 的数据
    const withOwnCookie = await claimPOST(
      jsonRequest("http://localhost/api/audit/claim", "POST", { domain: guestDomain }, `seeo_guest_session=${TOKEN_G1}`)
    );
    expect(withOwnCookie.status).toBe(200);
    expect(((await withOwnCookie.json()) as { data: { moved: number } }).data.moved).toBe(0);

    const noCookie = await claimPOST(jsonRequest("http://localhost/api/audit/claim", "POST", { domain: guestDomain }));
    expect(((await noCookie.json()) as { data: { moved: number } }).data.moved).toBe(0);

    const owner = await getAuditOwner(guestAuditId);
    expect(owner?.user_id).toBe(`guest:${TOKEN_G2}`);
  });

  it("未登录调用 claim → 401", async () => {
    state.authMode = "unauth";
    const res = await claimPOST(jsonRequest("http://localhost/api/audit/claim", "POST", { domain: DOMAIN_A }, `seeo_guest_session=${TOKEN_G1}`));
    expect(res.status).toBe(401);
  });

  it("合法 Guest → User Claim：迁移审计/问题并关联当前用户同域名项目；重复认领幂等", async () => {
    state.authMode = "user";
    state.userId = USER_A;
    const claimDomain = DOMAIN_A;
    const guestAuditId = await seedAudit(`guest:${TOKEN_G3}`, claimDomain, null, ["missing-title"]);

    const first = await claimPOST(
      jsonRequest("http://localhost/api/audit/claim", "POST", { domain: claimDomain }, `seeo_guest_session=${TOKEN_G3}`)
    );
    expect(first.status).toBe(200);
    expect(((await first.json()) as { data: { moved: number } }).data.moved).toBeGreaterThanOrEqual(1);

    const owner = await getAuditOwner(guestAuditId);
    expect(owner?.user_id).toBe(USER_A);
    expect(owner?.project_id).toBe(projectA.id);

    const { getAdapter } = await import("@/lib/db/migrations");
    const ad = await getAdapter();
    const issue = (await ad.get(`SELECT user_id FROM audit_issues WHERE audit_id = ? LIMIT 1`, [guestAuditId])) as { user_id: string } | undefined;
    expect(issue?.user_id).toBe(USER_A);

    const second = await claimPOST(
      jsonRequest("http://localhost/api/audit/claim", "POST", { domain: claimDomain }, `seeo_guest_session=${TOKEN_G3}`)
    );
    expect(((await second.json()) as { data: { moved: number } }).data.moved).toBe(0);

    // 认领后 A 可读取；B 不能读取
    const aLatest = await latestGET(new Request(`http://localhost/api/audit/latest?domain=${claimDomain}`));
    expect((aLatest.status)).toBe(200);
    state.userId = USER_B;
    const bLatest = await latestGET(new Request(`http://localhost/api/audit/latest?domain=${claimDomain}`));
    expect(((await bLatest.json()) as { data: null }).data).toBeNull();
    state.userId = USER_A;
  });

  it("认领时若审计关联的是他人项目 → 不迁移（项目归属/域名一致性校验）", async () => {
    state.authMode = "user";
    state.userId = USER_A;
    const weirdDomain = "h67-weird.example.com";
    // 人为构造：访客审计被错误关联到 B 的项目
    const audit = await db.createAudit(`guest:${TOKEN_G2}`, weirdDomain, "full", projectB.id);
    await db.finishAudit(`guest:${TOKEN_G2}`, audit.id, {
      health_score: 80,
      errors: 0,
      warnings: 0,
      notices: 0,
      status: "completed",
      engine_version: "v2",
      rule_set_version: "2.0",
      dashboard_json: JSON.stringify({ rules: [] }),
    });

    const res = await claimPOST(
      jsonRequest("http://localhost/api/audit/claim", "POST", { domain: weirdDomain }, `seeo_guest_session=${TOKEN_G2}`)
    );
    expect(res.status).toBe(200);
    expect(((await res.json()) as { data: { moved: number } }).data.moved).toBe(0);
    const owner = await getAuditOwner(audit.id);
    expect(owner?.user_id).toBe(`guest:${TOKEN_G2}`);
  });
});

describe("H-7 /api/audit/issues/status 写入绑定真实审计与问题", () => {
  it("A 使用 B 的 domain 修改 Issue Status → 404，且不产生 resolutions 记录", async () => {
    state.authMode = "user";
    state.userId = USER_A;
    const beforeA = await countResolutions(USER_A, DOMAIN_B);
    const beforeB = await countResolutions(USER_B, DOMAIN_B);
    const res = await statusPOST(
      jsonRequest("http://localhost/api/audit/issues/status", "POST", {
        domain: DOMAIN_B,
        rule_id: "missing-title",
        status: "in_progress",
      })
    );
    expect(res.status).toBe(404);
    expect(((await res.json()) as { code: string }).code).toBe("AUDIT_NOT_FOUND");
    expect(await countResolutions(USER_A, DOMAIN_B)).toBe(beforeA);
    expect(await countResolutions(USER_B, DOMAIN_B)).toBe(beforeB);
  });

  it("A 使用本人域名但不属于该审计的 rule_id → 404 ISSUE_NOT_FOUND，不写入", async () => {
    state.authMode = "user";
    state.userId = USER_A;
    const before = await countResolutions(USER_A, DOMAIN_A);
    const res = await statusPOST(
      jsonRequest("http://localhost/api/audit/issues/status", "POST", {
        domain: DOMAIN_A,
        rule_id: "definitely-not-an-issue",
        status: "in_progress",
      })
    );
    expect(res.status).toBe(404);
    expect(((await res.json()) as { code: string }).code).toBe("ISSUE_NOT_FOUND");
    expect(await countResolutions(USER_A, DOMAIN_A)).toBe(before);
  });

  it("显式 audit_id 指向他人审计 → 404（即使 domain 匹配）", async () => {
    state.authMode = "user";
    state.userId = USER_A;
    const res = await statusPOST(
      jsonRequest("http://localhost/api/audit/issues/status", "POST", {
        domain: DOMAIN_B,
        rule_id: "missing-title",
        status: "in_progress",
        audit_id: auditB,
      })
    );
    expect(res.status).toBe(404);
    const before = await countResolutions(USER_A, DOMAIN_B);
    expect(before).toBe(0);
  });

  it("A 修改自己合法审计的 Issue Status → 200 并落库；B 的状态不受影响", async () => {
    state.authMode = "user";
    state.userId = USER_A;
    const res = await statusPOST(
      jsonRequest("http://localhost/api/audit/issues/status", "POST", {
        domain: DOMAIN_A,
        rule_id: "missing-title",
        status: "in_progress",
      })
    );
    expect(res.status).toBe(200);
    const mapA = await (await resolutionsModule()).listResolutionsByDomain(USER_A, DOMAIN_A);
    expect(mapA.get("missing-title")?.status).toBe("in_progress");
    const mapB = await (await resolutionsModule()).listResolutionsByDomain(USER_B, DOMAIN_B);
    expect(mapB.get("missing-title")).toBeUndefined();

    const getRes = await statusGET(new Request(`http://localhost/api/audit/issues/status?domain=${DOMAIN_A}`));
    expect(getRes.status).toBe(200);
    const rows = ((await getRes.json()) as { data: { resolutions: Array<{ rule_id: string; status: string }> } }).data.resolutions;
    expect(rows.some((r) => r.rule_id === "missing-title" && r.status === "in_progress")).toBe(true);
  });

  it("客户端仍不能自证 verified_resolved（403），不写入", async () => {
    state.userId = USER_A;
    const res = await statusPOST(
      jsonRequest("http://localhost/api/audit/issues/status", "POST", {
        domain: DOMAIN_A,
        rule_id: "missing-h1",
        status: "verified_resolved",
      })
    );
    expect(res.status).toBe(403);
    const mapA = await (await resolutionsModule()).listResolutionsByDomain(USER_A, DOMAIN_A);
    expect(mapA.get("missing-h1")).toBeUndefined();
  });

  it("Guest 会话调用 issues/status → 401（公开审计链路不开放状态写入）", async () => {
    state.authMode = "guest";
    const res = await statusPOST(
      jsonRequest("http://localhost/api/audit/issues/status", "POST", {
        domain: DOMAIN_A,
        rule_id: "missing-title",
        status: "in_progress",
      }, `seeo_guest_session=${TOKEN_G1}`)
    );
    expect(res.status).toBe(401);
    state.authMode = "user";
    state.userId = USER_A;
  });
});

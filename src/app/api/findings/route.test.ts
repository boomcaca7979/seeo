// ===== API 层集成测试（真实隔离 SQLite 库）：跨 Workspace 越权 + 权限/配额守卫 =====
// 覆盖：/api/findings、/api/actions/finding、/api/actions/finding/[id]、/api/audit/reaudit
// 不触发真实网络抓取 / 付费 Provider：复验只验证前置守卫（NOTHING_TO_VERIFY / 配额）。

import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "seeo-api-"));
const DOMAIN_A = "ws-a.example.com";
const DOMAIN_B = "ws-b.example.com";
const USER_A = "api-user-a";
const USER_B = "api-user-b";

let currentUserId = USER_A;
let currentLimits: Record<string, number> = { audit_daily_limit: 5 };

vi.mock("@/lib/auth", () => ({
  requireAuthOrDemo: async () => ({
    allowed: true,
    user: { id: currentUserId },
    identity: {
      authUserId: currentUserId,
      legacyUserId: null,
      tursoUserId: currentUserId,
      mappingStatus: "unmapped",
      tursoAvailable: true,
    },
    plan: "free",
    subscriptionStatus: "inactive",
    limits: currentLimits,
    skip: true,
  }),
  requireAuthAllowGuest: async () => ({
    allowed: true,
    user: { id: currentUserId },
    identity: {
      authUserId: currentUserId,
      legacyUserId: null,
      tursoUserId: currentUserId,
      mappingStatus: "unmapped",
      tursoAvailable: true,
    },
    plan: "free",
    subscriptionStatus: "inactive",
    limits: currentLimits,
    skip: true,
  }),
  guestUserId: () => "guest:test",
}));

vi.mock("@/lib/seo/audit-opportunity-trigger", () => ({
  autoScanOpportunitiesAfterAudit: vi.fn(async () => undefined),
}));

type Db = typeof import("@/lib/db");
let db: Db;

async function seedAudit(userId: string, domain: string) {
  const audit = await db.createAudit(userId, domain, "full");
  const url = `https://${domain}/`;
  await db.addAuditIssue(userId, {
    audit_id: audit.id,
    type: "missing-title",
    severity: "error",
    url,
    detail: "Missing title",
    suggestion: null,
  });
  const snapshot = {
    engineVersion: "v2",
    ruleSetVersion: "2.0",
    depth: "full",
    generatedAt: new Date().toISOString(),
    partial: false,
    pagesCrawled: 1,
    indexablePages: 1,
    score: 90,
    grade: "A",
    rules: [{ ruleId: "missing-title", name: { en: "Missing title", zh: "缺少标题" }, status: "fail", pageLevel: "page", findings: 1 }],
    findings: [],
    pages: [{ url, finalUrl: url, ok: true, status: 200 }],
  };
  await db.finishAudit(userId, audit.id, {
    health_score: 90,
    errors: 1,
    warnings: 0,
    notices: 0,
    status: "completed",
    engine_version: "v2",
    rule_set_version: "2.0",
    dashboard_json: JSON.stringify(snapshot),
    pages_ok: 1,
    pages_failed: 0,
  });
  const findingsMod = await import("@/lib/seo/findings");
  await findingsMod.syncFindingsAfterAudit(userId, domain, audit.id);
  return audit.id;
}

beforeAll(async () => {
  process.env.NEXT_PUBLIC_ENABLE_AUTH = "false";
  process.env.TURSO_DATABASE_URL = `file://${tmpDir}/api.db`;
  process.env.TURSO_AUTH_TOKEN = "local-test-token";
  process.env.SEO_SQLITE_DB_PATH = `${tmpDir}/unused-local.db`;
  vi.resetModules();
  db = await import("@/lib/db");
  await seedAudit(USER_A, DOMAIN_A);
  await seedAudit(USER_B, DOMAIN_B);
});

afterAll(async () => {
  try {
    db?.closeDb();
  } catch {
    // ignore
  }
  try {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  } catch {
    // ignore
  }
});

function jsonRequest(url: string, method: string, body?: unknown): Request {
  return new Request(url, {
    method,
    headers: { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

describe("场景 E：跨 Workspace / 跨用户越权不可绕过（直接调用 API handler）", () => {
  it("/api/findings：A 只能看到自己的 findings/actions；对 B 的 findingId 操作返回 404", async () => {
    const route = await import("./route");

    currentUserId = USER_A;
    const resA = await route.GET(new Request(`http://localhost/api/findings?domain=${DOMAIN_A}`));
    expect(resA.status).toBe(200);
    const jsonA = await resA.json();
    expect(jsonA.data.findings.length).toBeGreaterThan(0);
    expect(jsonA.data.actions).toEqual([]);

    // A 请求 B 的域名 → 空列表（不泄漏 B 的数据）
    const resCross = await route.GET(new Request(`http://localhost/api/findings?domain=${DOMAIN_B}`));
    expect(resCross.status).toBe(200);
    const jsonCross = await resCross.json();
    expect(jsonCross.data.findings).toEqual([]);
    expect(jsonCross.data.actions).toEqual([]);

    const bFindings = await db.listFindings(USER_B, DOMAIN_B);
    expect(bFindings.length).toBeGreaterThan(0);

    // A 尝试 dismiss B 的 finding → 404
    const resPost = await route.POST(
      jsonRequest("http://localhost/api/findings", "POST", {
        domain: DOMAIN_B,
        findingId: bFindings[0].id,
        operation: "dismiss",
        reason: "cross workspace attempt",
      })
    );
    expect(resPost.status).toBe(404);
    const bodyPost = await resPost.json();
    expect(bodyPost.code).toBe("FINDING_NOT_FOUND");
    // B 的 finding 状态未被修改
    const after = await db.getFindingById(USER_B, bFindings[0].id);
    expect(after?.status).toBe("new");
  });

  it("/api/actions/finding：跨 Workspace 引用 finding / 读写 action 全部被拒绝", async () => {
    const route = await import("../actions/finding/route");
    const itemRoute = await import("../actions/finding/[id]/route");

    currentUserId = USER_A;
    const aFindings = await db.listFindings(USER_A, DOMAIN_A);
    const bFindings = await db.listFindings(USER_B, DOMAIN_B);

    // A 用 B 的 finding 建行动 → 404
    const resCrossCreate = await route.POST(
      jsonRequest("http://localhost/api/actions/finding", "POST", {
        domain: DOMAIN_A,
        findingIds: [bFindings[0].id],
        title: "cross workspace action",
      })
    );
    expect(resCrossCreate.status).toBe(404);
    expect((await resCrossCreate.json()).code).toBe("FINDING_NOT_FOUND");

    // A 用自己的 finding 建行动 → 201；重复创建 → 200 duplicate
    const payload = {
      domain: DOMAIN_A,
      findingIds: [aFindings[0].id],
      title: "Fix missing title",
      priority: "high",
    };
    const resCreate = await route.POST(jsonRequest("http://localhost/api/actions/finding", "POST", payload));
    expect(resCreate.status).toBe(201);
    const created = await resCreate.json();
    const actionId = created.data.action.id as number;
    expect(created.duplicate).toBe(false);

    const resDup = await route.POST(jsonRequest("http://localhost/api/actions/finding", "POST", payload));
    expect(resDup.status).toBe(200);
    expect((await resDup.json()).duplicate).toBe(true);

    // B 读取/修改 A 的行动 → 404 ACTION_NOT_FOUND
    currentUserId = USER_B;
    const ctx = { params: Promise.resolve({ id: String(actionId) }) };
    const resGetCross = await itemRoute.GET(new Request(`http://localhost/api/actions/finding/${actionId}`), ctx);
    expect(resGetCross.status).toBe(404);
    expect((await resGetCross.json()).code).toBe("ACTION_NOT_FOUND");

    const resPatchCross = await itemRoute.PATCH(
      jsonRequest(`http://localhost/api/actions/finding/${actionId}`, "PATCH", { status: "in_progress" }),
      ctx
    );
    expect(resPatchCross.status).toBe(404);

    const resListB = await route.GET(new Request("http://localhost/api/actions/finding?domain=" + DOMAIN_B));
    const listB = await resListB.json();
    expect((listB.data.actions as Array<{ id: number }>).some((a) => a.id === actionId)).toBe(false);

    // B 不能通过 API 把 A 的行动置为 verified
    const resVerifyCross = await itemRoute.PATCH(
      jsonRequest(`http://localhost/api/actions/finding/${actionId}`, "PATCH", { status: "verified" }),
      ctx
    );
    expect(resVerifyCross.status).toBe(404);

    // A 自己也不能手动把行动置为 verified（必须经由重新审计证据）→ 409 VERIFICATION_REQUIRED
    currentUserId = USER_A;
    const resSelfVerify = await itemRoute.PATCH(
      jsonRequest(`http://localhost/api/actions/finding/${actionId}`, "PATCH", { status: "verified" }),
      ctx
    );
    expect(resSelfVerify.status).toBe(409);
  });

  it("/api/audit/reaudit：无待验证对象时拒绝复验（不消耗配额）；配额不足时服务端拦截", async () => {
    const route = await import("../audit/reaudit/route");

    // B 的域名有未解决 finding（seed 产生），但把配额设为 0 模拟免费额度用尽
    currentUserId = USER_B;
    currentLimits = { ...currentLimits, audit_daily_limit: 0 };
    const resQuota = await route.POST(
      jsonRequest("http://localhost/api/audit/reaudit", "POST", { domain: DOMAIN_B, depth: "quick" })
    );
    expect(resQuota.ok).toBe(false);
    expect(resQuota.status).not.toBe(200);
    const quotaBody = await resQuota.json();
    expect(quotaBody.code).toBe("AUDIT_DAILY_LIMIT_REACHED");

    // 恢复配额；A 的所有 findings 均已纳入行动但未开始处理 / 仍为 open，因此允许复验前提存在；
    // 这里只验证：对不存在任何待验证对象的域名返回 NOTHING_TO_VERIFY，不创建审计、不消耗配额
    currentLimits = { ...currentLimits, audit_daily_limit: 5 };
    currentUserId = USER_A;
    const resNothing = await route.POST(
      jsonRequest("http://localhost/api/audit/reaudit", "POST", { domain: "nothing.example.com", depth: "quick" })
    );
    expect(resNothing.status).toBe(409);
    expect((await resNothing.json()).code).toBe("NOTHING_TO_VERIFY");
  });
});

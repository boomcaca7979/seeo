// ===== H-1 跨 Workspace 关联资源注入回归测试（真实隔离 SQLite 库，不触碰任何生产库）=====
// 覆盖：Action→Finding、Action→Project、Report→Project、Report→Audit 的创建/更新/批量/上下文伪造，
//      以及合法同 Workspace 关联与 User B 反向正常流程。
// 断言：HTTP 结果 + 数据库操作前后关系（主对象、关联对象、是否部分写入）。

import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "seeo-h1-"));
const DOMAIN_A = "h1-a.example.com";
const DOMAIN_B = "h1-b.example.com";
const USER_A = "h1-user-a";
const USER_B = "h1-user-b";

let currentUserId = USER_A;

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
    plan: "pro",
    subscriptionStatus: "active",
    limits: { audit_daily_limit: 10, max_tracked_keywords: 100, max_competitors: 10, max_projects: 10 },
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
    plan: "pro",
    subscriptionStatus: "active",
    limits: { audit_daily_limit: 10, max_tracked_keywords: 100, max_competitors: 10, max_projects: 10 },
    skip: true,
  }),
  guestUserId: () => "guest:test",
}));

type Db = typeof import("@/lib/db");
type ActionsMod = typeof import("@/lib/seo/finding-actions");

let db: Db;
let actionsMod: ActionsMod;
let actionsRoute: typeof import("./actions/finding/route");
let actionItemRoute: typeof import("./actions/finding/[id]/route");
let reportsRoute: typeof import("./reports/route");
let findingsMod: typeof import("@/lib/seo/findings");

let projectA: { id: number; domain: string };
let projectB: { id: number; domain: string };
let auditA: number;
let auditB: number;
let findingA: number;
let findingB: number;
let aActionId: number;
let bActionId: number;

function jsonRequest(url: string, method: string, body?: unknown): Request {
  return new Request(url, {
    method,
    headers: { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

async function seedAudit(userId: string, domain: string, projectId: number) {
  const audit = await db.createAudit(userId, domain, "full", projectId);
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
  await findingsMod.syncFindingsAfterAudit(userId, domain, audit.id, { projectId });
  const findings = await db.listFindings(userId, domain);
  return { auditId: audit.id, finding: findings[0] };
}

async function countActions(userId: string) {
  return (await db.listFindingActions(userId)).length;
}

async function countReports(userId: string) {
  return (await db.listReports(userId)).length;
}

beforeAll(async () => {
  process.env.NEXT_PUBLIC_ENABLE_AUTH = "false";
  process.env.TURSO_DATABASE_URL = `file://${tmpDir}/h1.db`;
  process.env.TURSO_AUTH_TOKEN = "local-test-token";
  process.env.SEO_SQLITE_DB_PATH = `${tmpDir}/unused-local.db`;
  vi.resetModules();

  db = await import("@/lib/db");
  actionsMod = await import("@/lib/seo/finding-actions");
  findingsMod = await import("@/lib/seo/findings");
  actionsRoute = await import("./actions/finding/route");
  actionItemRoute = await import("./actions/finding/[id]/route");
  reportsRoute = await import("./reports/route");

  projectA = await db.addProject(USER_A, "H1-A", DOMAIN_A);
  projectB = await db.addProject(USER_B, "H1-B", DOMAIN_B);

  const seededA = await seedAudit(USER_A, DOMAIN_A, projectA.id);
  const seededB = await seedAudit(USER_B, DOMAIN_B, projectB.id);
  auditA = seededA.auditId;
  auditB = seededB.auditId;
  findingA = seededA.finding.id;
  findingB = seededB.finding.id;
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

describe("H-1 关联资源归属回归", () => {
  it("A. 同 Workspace 合法关联：A 创建 Action 关联 A-Finding + A-Project 成功且数据正确", async () => {
    currentUserId = USER_A;
    const res = await actionsRoute.POST(
      jsonRequest("http://localhost/api/actions/finding", "POST", {
        domain: DOMAIN_A,
        projectId: projectA.id,
        findingIds: [findingA],
        title: "H1-A-Action",
      })
    );
    expect(res.status).toBe(201);
    const json = await res.json();
    expect(json.duplicate).toBe(false);
    aActionId = json.data.action.id;
    expect(json.data.action.projectId).toBe(projectA.id);
    expect(json.data.action.findingIds).toEqual([findingA]);
    expect(json.data.findings.map((f: { id: number }) => f.id)).toEqual([findingA]);

    const row = await db.getFindingActionById(USER_A, aActionId);
    expect(row).not.toBeNull();
    expect(row!.project_id).toBe(projectA.id);
    expect(JSON.parse(row!.finding_ids_json)).toEqual([findingA]);
    expect(row!.user_id).toBe(USER_A);
    // 没有写入任何 B 的数据
    expect(await countActions(USER_B)).toBe(0);

    // 合法列表筛选：按自己的项目读取仍 200
    const listRes = await actionsRoute.GET(
      new Request(`http://localhost/api/actions/finding?domain=${DOMAIN_A}&project_id=${projectA.id}`)
    );
    expect(listRes.status).toBe(200);
    const listJson = await listRes.json();
    expect(
      listJson.data.actions.some((item: { action: { id: number } }) => item.action.id === aActionId)
    ).toBe(true);
  });

  it("B. 跨 Workspace 创建注入：A 提交 B-Finding 被拒绝，不产生任何 Action 行", async () => {
    currentUserId = USER_A;
    const beforeA = await countActions(USER_A);
    const beforeB = await countActions(USER_B);

    const resWithProject = await actionsRoute.POST(
      jsonRequest("http://localhost/api/actions/finding", "POST", {
        domain: DOMAIN_A,
        projectId: projectA.id,
        findingIds: [findingB],
        title: "inject-B-finding",
      })
    );
    expect(resWithProject.status).toBe(404);
    expect((await resWithProject.json()).code).toBe("FINDING_NOT_FOUND");

    const resNoProject = await actionsRoute.POST(
      jsonRequest("http://localhost/api/actions/finding", "POST", {
        domain: DOMAIN_A,
        findingIds: [findingB],
        title: "inject-B-finding-no-project",
      })
    );
    expect(resNoProject.status).toBe(404);
    expect((await resNoProject.json()).code).toBe("FINDING_NOT_FOUND");

    // B 的域名 + B 的 finding，但以 A 的身份创建 → 仍然拒绝
    const resDomainB = await actionsRoute.POST(
      jsonRequest("http://localhost/api/actions/finding", "POST", {
        domain: DOMAIN_B,
        findingIds: [findingB],
        title: "inject-B-domain-finding",
      })
    );
    expect(resDomainB.status).toBe(404);
    expect((await resDomainB.json()).code).toBe("FINDING_NOT_FOUND");

    expect(await countActions(USER_A)).toBe(beforeA);
    expect(await countActions(USER_B)).toBe(beforeB);
    const rowsA = await db.listFindingActions(USER_A);
    expect(rowsA.some((r) => JSON.parse(r.finding_ids_json).includes(findingB))).toBe(false);

    // 核心业务服务层同样拒绝（即使绕过 HTTP Route 直接调用）
    await expect(
      actionsMod.createFindingAction(USER_A, { domain: DOMAIN_A, findingIds: [findingB], title: "svc-inject" })
    ).rejects.toMatchObject({ code: "FINDING_NOT_FOUND" });
    expect(await countActions(USER_A)).toBe(beforeA);
  });

  it("C. 跨 Workspace 更新注入：A 更新 Action 关联字段被拒绝；A 不能修改 B-Action", async () => {
    currentUserId = USER_B;
    const bCreated = await actionsMod.createFindingAction(USER_B, {
      domain: DOMAIN_B,
      projectId: projectB.id,
      findingIds: [findingB],
      title: "H1-B-Action",
    });
    bActionId = bCreated.detail.action.id;

    currentUserId = USER_A;
    const aBefore = await db.getFindingActionById(USER_A, aActionId);
    const bBefore = await db.getFindingActionById(USER_B, bActionId);
    const countABefore = await countActions(USER_A);

    const ctx = { params: Promise.resolve({ id: String(aActionId) }) };
    // 仅尝试改 findingIds
    const res1 = await actionItemRoute.PATCH(
      jsonRequest(`http://localhost/api/actions/finding/${aActionId}`, "PATCH", { findingIds: [findingB] }),
      ctx
    );
    expect(res1.status).toBe(400);
    expect((await res1.json()).code).toBe("BAD_REQUEST");

    // 仅尝试改 projectId
    const res2 = await actionItemRoute.PATCH(
      jsonRequest(`http://localhost/api/actions/finding/${aActionId}`, "PATCH", { projectId: projectB.id }),
      ctx
    );
    expect(res2.status).toBe(400);

    // 合法状态字段 + 非法关联字段混在同一个 PATCH → 整体拒绝
    const res3 = await actionItemRoute.PATCH(
      jsonRequest(`http://localhost/api/actions/finding/${aActionId}`, "PATCH", {
        status: "in_progress",
        findingIds: [findingB],
        projectId: projectB.id,
      }),
      ctx
    );
    expect(res3.status).toBe(400);

    const aAfter = await db.getFindingActionById(USER_A, aActionId);
    expect(aAfter!.finding_ids_json).toBe(aBefore!.finding_ids_json);
    expect(aAfter!.project_id).toBe(aBefore!.project_id);
    expect(aAfter!.status).toBe(aBefore!.status);
    expect(aAfter!.finding_ids_json).toBe(`[${findingA}]`);
    expect(await countActions(USER_A)).toBe(countABefore);

    // A 修改 B 的 Action → 404，B 的 Action 完全不变
    const ctxB = { params: Promise.resolve({ id: String(bActionId) }) };
    const resCross = await actionItemRoute.PATCH(
      jsonRequest(`http://localhost/api/actions/finding/${bActionId}`, "PATCH", {
        title: "hijacked",
        status: "in_progress",
      }),
      ctxB
    );
    expect(resCross.status).toBe(404);
    const bAfter = await db.getFindingActionById(USER_B, bActionId);
    expect(bAfter).toEqual(bBefore);
  });

  it("D. 跨 Workspace Audit 注入：A 提交 B-Audit ID（创建 Report）被拒绝；A 自己 Audit 正常", async () => {
    currentUserId = USER_A;
    const before = await countReports(USER_A);

    const injectAttempts = [
      { auditId: auditB, domain: DOMAIN_B },
      { auditId: auditB, domain: DOMAIN_A },
      { auditId: auditB },
      { auditId: String(auditB), domain: DOMAIN_B },
    ];
    for (const data of injectAttempts) {
      const res = await reportsRoute.POST(
        jsonRequest("http://localhost/api/reports", "POST", {
          type: "audit",
          title: "A-Inject-B-Audit",
          data_json: JSON.stringify(data),
          project_id: projectA.id,
        })
      );
      expect(res.status).toBe(404);
      expect((await res.json()).code).toBe("AUDIT_NOT_FOUND");
    }
    // 不带 project_id 也必须被拒绝
    const resNoProject = await reportsRoute.POST(
      jsonRequest("http://localhost/api/reports", "POST", {
        type: "audit",
        title: "A-Inject-B-Audit-2",
        data_json: JSON.stringify({ auditId: auditB, domain: DOMAIN_B }),
      })
    );
    expect(resNoProject.status).toBe(404);
    expect(await countReports(USER_A)).toBe(before);

    // 核心业务服务层同样拒绝
    await expect(
      db.createReport(USER_A, null, "audit", "svc-audit-inject", JSON.stringify({ auditId: auditB }))
    ).rejects.toMatchObject({ code: "AUDIT_NOT_FOUND" });
    expect(await countReports(USER_A)).toBe(before);

    // 非法 auditId 格式 → 400，不写入
    const resInvalid = await reportsRoute.POST(
      jsonRequest("http://localhost/api/reports", "POST", {
        type: "audit",
        title: "A-Invalid-Audit",
        data_json: JSON.stringify({ auditId: "not-a-number" }),
      })
    );
    expect(resInvalid.status).toBe(400);
    expect((await resInvalid.json()).code).toBe("INVALID_ID");
    expect(await countReports(USER_A)).toBe(before);

    // 合法：A 报告关联自己的 Audit + 自己的 Project
    const okRes = await reportsRoute.POST(
      jsonRequest("http://localhost/api/reports", "POST", {
        type: "audit",
        title: "H1-A-Audit-Report",
        data_json: JSON.stringify({ auditId: auditA, domain: DOMAIN_A, marker: "A-OK" }),
        project_id: projectA.id,
      })
    );
    expect(okRes.status).toBe(201);
    const okJson = await okRes.json();
    const reportId = okJson.data.id;
    const saved = await db.getReport(USER_A, reportId);
    expect(saved).not.toBeNull();
    expect(saved!.project_id).toBe(projectA.id);
    expect(saved!.type).toBe("audit");
    expect(JSON.parse(saved!.data_json).auditId).toBe(auditA);
    expect(await db.getReport(USER_B, reportId)).toBeNull();
    expect(await countReports(USER_A)).toBe(before + 1);

    // 合法：不关联项目（UI 现有行为 project_id: null）+ 自己的 Audit → 仍然 201
    const nullProjectRes = await reportsRoute.POST(
      jsonRequest("http://localhost/api/reports", "POST", {
        type: "audit",
        title: "H1-A-Audit-Report-NoProject",
        data_json: JSON.stringify({ auditId: auditA, domain: DOMAIN_A }),
        project_id: null,
      })
    );
    expect(nullProjectRes.status).toBe(201);
    const nullProjectId = (await nullProjectRes.json()).data.id;
    const savedNullProject = await db.getReport(USER_A, nullProjectId);
    expect(savedNullProject).not.toBeNull();
    expect(savedNullProject!.project_id).toBeNull();
  });

  it("E. 跨 Workspace Website/Project 注入：Report/Action 关联 B-Project 全部被拒绝", async () => {
    currentUserId = USER_A;
    const actionsBeforeA = await countActions(USER_A);
    const reportsBeforeA = await countReports(USER_A);
    const actionsBeforeB = await countActions(USER_B);
    const reportsBeforeB = await countReports(USER_B);

    // Report → B project（数字 / 数字字符串）
    for (const pid of [projectB.id, String(projectB.id)]) {
      const res = await reportsRoute.POST(
        jsonRequest("http://localhost/api/reports", "POST", {
          type: "weekly",
          title: "A-Inject-B-Project",
          data_json: "{}",
          project_id: pid,
        })
      );
      expect(res.status).toBe(404);
      expect((await res.json()).code).toBe("PROJECT_NOT_FOUND");
    }

    // Action → B project（无 finding 的自定义行动也拒绝）
    for (const pid of [projectB.id, String(projectB.id)]) {
      const res = await actionsRoute.POST(
        jsonRequest("http://localhost/api/actions/finding", "POST", {
          domain: DOMAIN_A,
          title: "A-Inject-B-Project",
          projectId: pid,
        })
      );
      expect(res.status).toBe(404);
      expect((await res.json()).code).toBe("PROJECT_NOT_FOUND");
    }

    // 项目归属正确但 domain 不一致 → 同样拒绝（防止 A 项目挂 B 域名）
    const mismatch = await actionsRoute.POST(
      jsonRequest("http://localhost/api/actions/finding", "POST", {
        domain: DOMAIN_B,
        title: "domain-mismatch",
        projectId: projectA.id,
      })
    );
    expect(mismatch.status).toBe(404);
    expect((await mismatch.json()).code).toBe("PROJECT_NOT_FOUND");

    // 列表筛选同样校验项目归属
    const listReportsRes = await reportsRoute.GET(
      new Request(`http://localhost/api/reports?project_id=${projectB.id}`)
    );
    expect(listReportsRes.status).toBe(404);
    const listActionsRes = await actionsRoute.GET(
      new Request(`http://localhost/api/actions/finding?project_id=${projectB.id}`)
    );
    expect(listActionsRes.status).toBe(404);

    // 非法参数格式 → 400，不写入
    const badFormat = await reportsRoute.POST(
      jsonRequest("http://localhost/api/reports", "POST", {
        type: "weekly",
        title: "bad-project",
        data_json: "{}",
        project_id: 0,
      })
    );
    expect(badFormat.status).toBe(400);
    expect((await badFormat.json()).code).toBe("INVALID_PROJECT_ID");

    expect(await countActions(USER_A)).toBe(actionsBeforeA);
    expect(await countReports(USER_A)).toBe(reportsBeforeA);
    expect(await countActions(USER_B)).toBe(actionsBeforeB);
    expect(await countReports(USER_B)).toBe(reportsBeforeB);

    // 核心业务服务层同样拒绝
    await expect(
      actionsMod.createFindingAction(USER_A, { domain: DOMAIN_A, title: "svc-project-inject", projectId: projectB.id })
    ).rejects.toMatchObject({ code: "PROJECT_NOT_FOUND" });
    await expect(
      db.createReport(USER_A, projectB.id, "weekly", "svc-report-inject", "{}")
    ).rejects.toMatchObject({ code: "PROJECT_NOT_FOUND" });
  });

  it("F. 混合批量请求：合法 A-Finding + 非法 B-Finding（或非法 id）整体拒绝，零部分写入", async () => {
    currentUserId = USER_A;
    const beforeA = await countActions(USER_A);
    const countABefore = await countActions(USER_A);

    const mixed = await actionsRoute.POST(
      jsonRequest("http://localhost/api/actions/finding", "POST", {
        domain: DOMAIN_A,
        projectId: projectA.id,
        findingIds: [findingA, findingB],
        title: "batch-mixed",
      })
    );
    expect(mixed.status).toBe(404);
    expect((await mixed.json()).code).toBe("FINDING_NOT_FOUND");
    expect(await countActions(USER_A)).toBe(countABefore);

    const mixedReversed = await actionsRoute.POST(
      jsonRequest("http://localhost/api/actions/finding", "POST", {
        domain: DOMAIN_A,
        findingIds: [findingB, findingA],
        title: "batch-mixed-reversed",
      })
    );
    expect(mixedReversed.status).toBe(404);
    expect(await countActions(USER_A)).toBe(countABefore);

    // 含非正整数项 → 400，不静默丢弃后部分创建
    for (const bad of [[findingA, -1], [findingA, "x"], [findingA, 0]]) {
      const res = await actionsRoute.POST(
        jsonRequest("http://localhost/api/actions/finding", "POST", {
          domain: DOMAIN_A,
          findingIds: bad,
          title: "batch-invalid",
        })
      );
      expect(res.status).toBe(400);
      expect((await res.json()).code).toBe("INVALID_ID");
    }
    expect(await countActions(USER_A)).toBe(beforeA);

    // 所有 A 的 Action 都不含 B 的 Finding
    const rowsA = await db.listFindingActions(USER_A);
    expect(rowsA.some((r) => JSON.parse(r.finding_ids_json).includes(findingB))).toBe(false);
    // B 的 Finding 本身未发生变化
    const bFinding = await db.getFindingById(USER_B, findingB);
    expect(bFinding).not.toBeNull();
    expect(bFinding!.domain).toBe(DOMAIN_B);
  });

  it("G. 修改 Workspace 上下文：客户端伪造 userId/workspaceId 不能改变写入归属", async () => {
    currentUserId = USER_A;
    const actionsBeforeB = await countActions(USER_B);
    const reportsBeforeB = await countReports(USER_B);

    // 伪造身份参数但项目/资源都是自己的 → 只在 A 名下创建，不能写到 B
    const own = await actionsRoute.POST(
      jsonRequest("http://localhost/api/actions/finding", "POST", {
        domain: DOMAIN_A,
        projectId: projectA.id,
        title: "spoof-context-own",
        userId: USER_B,
        workspaceId: USER_B,
        workspace_id: USER_B,
        ownerId: USER_B,
      })
    );
    expect(own.status).toBe(201);
    const ownJson = await own.json();
    const ownId = ownJson.data.action.id;
    expect(await db.getFindingActionById(USER_A, ownId)).not.toBeNull();
    expect(await db.getFindingActionById(USER_B, ownId)).toBeNull();
    expect((await db.getFindingActionById(USER_A, ownId))!.user_id).toBe(USER_A);
    expect(await countActions(USER_B)).toBe(actionsBeforeB);

    // 伪造身份 + B 的 projectId → 仍然拒绝，B 的计数不变
    const targeted = await actionsRoute.POST(
      jsonRequest("http://localhost/api/actions/finding", "POST", {
        domain: DOMAIN_A,
        projectId: projectB.id,
        title: "spoof-context-target",
        userId: USER_B,
        workspaceId: USER_B,
      })
    );
    expect(targeted.status).toBe(404);

    const reportTargeted = await reportsRoute.POST(
      jsonRequest("http://localhost/api/reports", "POST", {
        type: "weekly",
        title: "spoof-report-target",
        data_json: "{}",
        project_id: projectB.id,
        user_id: USER_B,
        workspace_id: USER_B,
      })
    );
    expect(reportTargeted.status).toBe(404);

    const reportOwn = await reportsRoute.POST(
      jsonRequest("http://localhost/api/reports", "POST", {
        type: "weekly",
        title: "spoof-report-own",
        data_json: "{}",
        project_id: projectA.id,
        user_id: USER_B,
        workspace_id: USER_B,
      })
    );
    expect(reportOwn.status).toBe(201);
    const reportOwnId = (await reportOwn.json()).data.id;
    expect(await db.getReport(USER_A, reportOwnId)).not.toBeNull();
    expect(await db.getReport(USER_B, reportOwnId)).toBeNull();
    expect(await countReports(USER_B)).toBe(reportsBeforeB);
    expect(await countActions(USER_B)).toBe(actionsBeforeB);

    // B 的列表不包含任何 A 伪造写入的记录
    const bReports = await db.listReports(USER_B);
    expect(bReports.some((r) => r.id === reportOwnId)).toBe(false);
    const bActions = await db.listFindingActions(USER_B);
    expect(bActions.some((a) => a.id === ownId)).toBe(false);
  });

  it("H. 反向正常访问：B 合法创建/更新自己的 Action 与 Report 仍然成功", async () => {
    currentUserId = USER_B;

    const createRes = await actionsRoute.POST(
      jsonRequest("http://localhost/api/actions/finding", "POST", {
        domain: DOMAIN_B,
        projectId: projectB.id,
        findingIds: [findingB],
        title: "H1-B-Action",
      })
    );
    // 已有同 finding 的 B-Action → 幂等返回已有记录（duplicate 200）
    expect([200, 201]).toContain(createRes.status);
    const createJson = await createRes.json();
    expect(createJson.data.action.projectId).toBe(projectB.id);
    expect(createJson.data.action.findingIds).toEqual([findingB]);
    expect(await db.getFindingActionById(USER_B, createJson.data.action.id)).not.toBeNull();

    // B 更新自己的 Action 状态 → 200 且落库
    const ctxB = { params: Promise.resolve({ id: String(bActionId) }) };
    const patchRes = await actionItemRoute.PATCH(
      jsonRequest(`http://localhost/api/actions/finding/${bActionId}`, "PATCH", { status: "in_progress" }),
      ctxB
    );
    expect(patchRes.status).toBe(200);
    expect((await db.getFindingActionById(USER_B, bActionId))!.status).toBe("in_progress");

    // B 合法创建 Report（自己的 Audit + 自己的 Project）
    const reportRes = await reportsRoute.POST(
      jsonRequest("http://localhost/api/reports", "POST", {
        type: "audit",
        title: "H1-B-Report",
        data_json: JSON.stringify({ auditId: auditB, domain: DOMAIN_B }),
        project_id: projectB.id,
      })
    );
    expect(reportRes.status).toBe(201);
    const bReportId = (await reportRes.json()).data.id;
    const savedB = await db.getReport(USER_B, bReportId);
    expect(savedB).not.toBeNull();
    expect(savedB!.project_id).toBe(projectB.id);
    expect(await db.getReport(USER_A, bReportId)).toBeNull();

    // B 不能使用 A 的项目 id
    const crossAction = await actionsRoute.POST(
      jsonRequest("http://localhost/api/actions/finding", "POST", {
        domain: DOMAIN_B,
        title: "B-cross-project",
        projectId: projectA.id,
      })
    );
    expect(crossAction.status).toBe(404);
    const crossReport = await reportsRoute.POST(
      jsonRequest("http://localhost/api/reports", "POST", {
        type: "weekly",
        title: "B-cross-project",
        data_json: "{}",
        project_id: projectA.id,
      })
    );
    expect(crossReport.status).toBe(404);
  });
});

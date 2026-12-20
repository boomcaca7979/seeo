// ===== /api/competitors 测试（UUID 项目引用，lightweight mocks）=====
// P1-3：鉴权模式前端传 Supabase UUID，API 经 resolveSqliteProjectId 转换为 SQLite 整数 id。
// 覆盖：GET/POST 的 UUID 解析、未知 UUID 404、演示模式整数直传。

import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@/lib/auth-config", () => ({ isAuthEnabled: true }));

vi.mock("@/lib/auth", () => ({
  requireAuthOrDemo: vi.fn(async () => ({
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
    plan: "lite",
    subscriptionStatus: "active",
    limits: { max_competitors: 5 },
    error: undefined,
  })),
}));

const state = {
  sqliteProjectId: 2 as number | null,
  projectRow: { id: 2, domain: "toolstep.xyz", name: "toolstep", user_id: "user-1" } as Record<string, unknown> | null,
  competitors: [{ id: 11, project_id: 2, domain: "example.com", name: null, created_at: "2026-08-01" }],
  competitorRow: { id: 11, project_id: 2, domain: "old.example", name: "Old", created_at: "2026-08-01" } as Record<string, unknown> | null,
};

vi.mock("@/lib/project-ref", () => ({
  resolveSqliteProjectId: vi.fn(async (_userId: string, ref: string) => state.sqliteProjectId && !/^\d+$/.test(ref) ? state.sqliteProjectId : (/^\d+$/.test(ref) ? Number(ref) : null)),
}));

vi.mock("@/lib/db", () => ({
  listCompetitors: vi.fn(async () => state.competitors),
  countCompetitors: vi.fn(async () => 0),
  createCompetitor: vi.fn(async () => ({ id: 12, project_id: 2, domain: "new.com", name: null, created_at: "2026-08-17" })),
  updateCompetitor: vi.fn(),
  deleteCompetitor: vi.fn(async () => true),
  getCompetitorById: vi.fn(async () => state.competitorRow),
  getProjectById: vi.fn(async () => state.projectRow),
}));

vi.mock("@/lib/seo/cache", () => ({
  peekUsage: vi.fn(async () => ({ used: 1, limit: 100 })),
}));

import { GET, POST, PATCH } from "./route";
import { resolveSqliteProjectId } from "@/lib/project-ref";
import { listCompetitors, createCompetitor, updateCompetitor } from "@/lib/db";

const UUID = "7f9c24e8-3b21-4c5a-9d0e-6a8b1c2d3e4f";

beforeEach(() => {
  vi.clearAllMocks();
  state.sqliteProjectId = 2;
  state.projectRow = { id: 2, domain: "toolstep.xyz", name: "toolstep", user_id: "user-1" };
  state.competitors = [{ id: 11, project_id: 2, domain: "example.com", name: null, created_at: "2026-08-01" }];
  state.competitorRow = { id: 11, project_id: 2, domain: "old.example", name: "Old", created_at: "2026-08-01" };
  vi.mocked(updateCompetitor).mockReset();
  vi.mocked(updateCompetitor).mockImplementation(async (_userId: string, id: number, patch: Record<string, unknown>) => ({
    ...(state.competitorRow as Record<string, unknown>),
    id,
    ...patch,
  }) as never);
});

describe("GET /api/competitors?project_id=<UUID>", () => {
  it("UUID → 解析为 SQLite 整数 id 后查询列表（200）", async () => {
    const res = await GET(new Request(`https://www.seeo.asia/api/competitors?project_id=${UUID}`));
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.data).toHaveLength(1);
    expect(resolveSqliteProjectId).toHaveBeenCalledWith("turso-user-1", UUID, "auth-user-1");
    expect(listCompetitors).toHaveBeenCalledWith("turso-user-1", 2);
  });

  it("演示模式整数 id 直传（'5' → 5）", async () => {
    const res = await GET(new Request("https://www.seeo.asia/api/competitors?project_id=5"));
    expect(res.status).toBe(200);
    expect(listCompetitors).toHaveBeenCalledWith("turso-user-1", 5);
  });

  it("未知 UUID → 404", async () => {
    state.sqliteProjectId = null;
    const res = await GET(new Request(`https://www.seeo.asia/api/competitors?project_id=${UUID}`));
    expect(res.status).toBe(404);
    expect(listCompetitors).not.toHaveBeenCalled();
  });

  it("空 project_id → 400", async () => {
    const res = await GET(new Request("https://www.seeo.asia/api/competitors?project_id="));
    expect(res.status).toBe(400);
  });
});

describe("POST /api/competitors（body.project_id 接受 UUID string）", () => {
  function makeBody(projectId: string | number) {
    return new Request("https://www.seeo.asia/api/competitors", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ project_id: projectId, domain: "competitor.com" }),
    });
  }

  it("UUID string → 解析后创建（201）", async () => {
    const res = await POST(makeBody(UUID));
    expect(res.status).toBe(201);
    expect(createCompetitor).toHaveBeenCalledWith("turso-user-1", { project_id: 2, domain: "competitor.com", name: null });
  });

  it("数字类型 project_id（旧客户端）→ String 化后同样接受", async () => {
    const res = await POST(makeBody(2));
    expect(res.status).toBe(201);
    expect(resolveSqliteProjectId).toHaveBeenCalledWith("turso-user-1", "2", "auth-user-1");
  });

  it("未知 UUID → 404，不创建", async () => {
    state.sqliteProjectId = null;
    const res = await POST(makeBody(UUID));
    expect(res.status).toBe(404);
    expect(createCompetitor).not.toHaveBeenCalled();
  });
});


// ===== PATCH /api/competitors：竞品编辑 =====
function patchReq(qs: string, body: unknown) {
  return PATCH(
    new Request(`https://www.seeo.asia/api/competitors${qs}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    })
  );
}

describe("PATCH /api/competitors 编辑竞品", () => {
  it("修改名称与域名：规范化域名并只传白名单字段（忽略伪造身份字段）", async () => {
    const res = await patchReq("?id=11", {
      domain: "  HTTPS://WWW.New-Comp.COM/path/?q=1  ",
      name: "  New Name  ",
      user_id: "victim-auth-id",
      tursoUserId: "victim-turso-id",
    });
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.data).toMatchObject({ id: 11, domain: "new-comp.com", name: "New Name" });
    expect(updateCompetitor).toHaveBeenCalledWith("turso-user-1", 11, { domain: "new-comp.com", name: "New Name" });
  });

  it("只改域名：尾斜线/协议/大小写规范化，名称为空串时转 null", async () => {
    const res = await patchReq("?id=11", { domain: "http://Example.COM/", name: "   " });
    expect(res.status).toBe(200);
    expect(updateCompetitor).toHaveBeenCalledWith("turso-user-1", 11, { domain: "example.com", name: null });
  });

  it("非法域名（空格/无 TLD/协议非 http/用户信息）→ 400 INVALID_DOMAIN，不触库", async () => {
    for (const domain of ["not a domain", "localhost", "javascript:alert(1)", "http://user:pass@example.com", "example.com:8080", ""]) {
      const res = await patchReq("?id=11", { domain });
      expect(res.status).toBe(400);
      expect((await res.json()).code).toBe("INVALID_DOMAIN");
    }
    expect(updateCompetitor).not.toHaveBeenCalled();
  });

  it("重复域名（UNIQUE 冲突）→ 400 COMPETITOR_EXISTS", async () => {
    vi.mocked(updateCompetitor).mockRejectedValueOnce(new Error("SQLITE_CONSTRAINT: UNIQUE constraint failed: competitors.project_id, competitors.domain"));
    const res = await patchReq("?id=11", { domain: "taken.example" });
    expect(res.status).toBe(400);
    expect((await res.json()).code).toBe("COMPETITOR_EXISTS");
  });

  it("改为项目自身域名 → 400 SELF_COMPETITOR", async () => {
    const res = await patchReq("?id=11", { domain: "https://www.toolstep.xyz/" });
    expect(res.status).toBe(400);
    expect((await res.json()).code).toBe("SELF_COMPETITOR");
    expect(updateCompetitor).not.toHaveBeenCalled();
  });

  it("竞品不存在或不属于当前用户 → 404，不更新", async () => {
    state.competitorRow = null;
    const res = await patchReq("?id=11", { name: "Hacked" });
    expect(res.status).toBe(404);
    expect((await res.json()).code).toBe("COMPETITOR_NOT_FOUND");
    expect(updateCompetitor).not.toHaveBeenCalled();
  });

  it("竞品所属项目不属于当前用户（脏数据防御）→ 404", async () => {
    state.projectRow = null;
    const res = await patchReq("?id=11", { name: "X" });
    expect(res.status).toBe(404);
    expect(updateCompetitor).not.toHaveBeenCalled();
  });

  it("试图替换成另一个项目 ID → 400 PROJECT_IMMUTABLE", async () => {
    state.sqliteProjectId = 3;
    const res = await patchReq("?id=11", { name: "X", project_id: UUID });
    expect(res.status).toBe(400);
    expect((await res.json()).code).toBe("PROJECT_IMMUTABLE");
    expect(updateCompetitor).not.toHaveBeenCalled();
  });

  it("附带与当前竞品相同的项目引用允许通过（UUID 用 authUserId 解析）", async () => {
    state.sqliteProjectId = 2;
    const res = await patchReq("?id=11", { name: "Allowed", project_id: UUID });
    expect(res.status).toBe(200);
    expect(resolveSqliteProjectId).toHaveBeenCalledWith("turso-user-1", UUID, "auth-user-1");
    expect(updateCompetitor).toHaveBeenCalledWith("turso-user-1", 11, { name: "Allowed" });
  });

  it("非法输入：无字段 / 仅伪造字段 / 超长名称 / 非法 id / 非法 JSON → 400", async () => {
    const noChanges = await patchReq("?id=11", { user_id: "other", tursoUserId: "other" });
    expect(noChanges.status).toBe(400);
    expect((await noChanges.json()).code).toBe("NO_CHANGES");
    const longName = await patchReq("?id=11", { name: "n".repeat(101) });
    expect(longName.status).toBe(400);
    expect((await longName.json()).code).toBe("NAME_TOO_LONG");
    const badId = await patchReq("?id=abc", { name: "x" });
    expect(badId.status).toBe(400);
    expect((await badId.json()).code).toBe("INVALID_ID");
    const badJson = await PATCH(new Request("https://www.seeo.asia/api/competitors?id=11", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: "{oops" }));
    expect(badJson.status).toBe(400);
    expect((await badJson.json()).code).toBe("INVALID_JSON");
    expect(updateCompetitor).not.toHaveBeenCalled();
  });

  it("并发竞争更新返回 null → 404", async () => {
    vi.mocked(updateCompetitor).mockResolvedValueOnce(null);
    const res = await patchReq("?id=11", { name: "Race" });
    expect(res.status).toBe(404);
  });
});

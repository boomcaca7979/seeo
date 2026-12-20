// ===== MCP 项目鉴权双身份域回归测试 =====
// 新身份系统：Supabase projects.user_id = authUserId；Turso 业务表 user_id = tursoUserId。
// ctx.authUserId 仅用于 Supabase 查询，ctx.userId（tursoUserId）用于 Turso 反查。

import { describe, it, expect, vi, beforeEach } from "vitest";
import type { ToolAuthContext } from "./context";

vi.mock("@/lib/auth-config", () => ({ isAuthEnabled: true }));

const dbState = vi.hoisted(() => ({
  project: { id: 3, name: "Site", domain: "example.org", created_at: "2026-01-01" } as {
    id: number;
    name: string;
    domain: string;
    created_at: string;
  } | null,
  byDomainCalls: [] as Array<[string, string]>,
}));

vi.mock("@/lib/db", () => ({
  getProjectByDomain: vi.fn(async (userId: string, domain: string) => {
    dbState.byDomainCalls.push([userId, domain]);
    return dbState.project;
  }),
  getProjectById: vi.fn(async () => null),
  listProjects: vi.fn(async () => []),
  listCompetitors: vi.fn(async () => []),
  countTrackedKeywordsByDomain: vi.fn(async () => 0),
}));

const supaState = vi.hoisted(() => ({
  rows: [] as Array<{ id: string; name: string; domain: string; created_at: string }>,
  lastEqs: [] as Array<[string, unknown]>,
}));

vi.mock("@/lib/supabase/server", () => ({
  createServer: vi.fn(async () => {
    const eqs: Array<[string, unknown]> = [];
    supaState.lastEqs = eqs;
    const matches = () => {
      const userEq = eqs.find(([c]) => c === "user_id")?.[1];
      const idEq = eqs.find(([c]) => c === "id")?.[1];
      return supaState.rows.filter(
        (r) => (idEq === undefined || r.id === idEq) && userEq === "auth-user-1"
      );
    };
    const chain = {
      eq: (col: string, val: unknown) => {
        eqs.push([col, val]);
        return chain;
      },
      order: async () => ({ data: matches(), error: null }),
      single: async () => {
        const found = matches()[0];
        return { data: found ?? null, error: found ? null : { message: "not found" } };
      },
    };
    return { from: () => ({ select: () => chain }) };
  }),
}));

import { authorizeProject, listAuthorizedProjects, projectContext } from "./project-auth";

const UUID = "7f9c24e8-3b21-4c5a-9d0e-6a8b1c2d3e4f";
const ctx: ToolAuthContext = {
  userId: "turso-user-1",
  authUserId: "auth-user-1",
  plan: "free",
  scopes: ["mcp:read"],
  baseUrl: "https://www.seeo.asia",
  authMode: "session",
};

beforeEach(() => {
  vi.clearAllMocks();
  dbState.project = { id: 3, name: "Site", domain: "example.org", created_at: "2026-01-01" };
  dbState.byDomainCalls = [];
  supaState.rows = [{ id: UUID, name: "Site", domain: "example.org", created_at: "2026-01-01" }];
  supaState.lastEqs = [];
});

describe("MCP 项目授权：authUserId 与 tursoUserId 分离", () => {
  it("UUID 引用按 authUserId 查 Supabase，按 tursoUserId 反查 Turso", async () => {
    const project = await authorizeProject(ctx, UUID);
    expect(project).toMatchObject({ id: UUID, sqliteId: 3, domain: "example.org" });
    expect(supaState.lastEqs).toContainEqual(["user_id", "auth-user-1"]);
    expect(dbState.byDomainCalls).toEqual([["turso-user-1", "example.org"]]);
  });

  it("他人项目 → PROJECT_ACCESS_DENIED，不读 Turso", async () => {
    await expect(
      authorizeProject({ ...ctx, authUserId: "auth-user-2" }, UUID)
    ).rejects.toMatchObject({ code: "PROJECT_ACCESS_DENIED" });
    expect(dbState.byDomainCalls).toEqual([]);
  });

  it("缺 authUserId → fail-closed 拒绝，不回落 userId", async () => {
    await expect(
      authorizeProject({ ...ctx, authUserId: null }, UUID)
    ).rejects.toMatchObject({ code: "PROJECT_ACCESS_DENIED" });
  });

  it("项目列表按 authUserId 过滤；projectContext 用 tursoUserId 读业务指标", async () => {
    const list = await listAuthorizedProjects(ctx);
    expect(list).toHaveLength(1);
    expect(supaState.lastEqs).toContainEqual(["user_id", "auth-user-1"]);
    expect(await listAuthorizedProjects({ ...ctx, authUserId: null })).toEqual([]);

    const detail = await projectContext(ctx, UUID);
    expect(detail).toMatchObject({ projectId: UUID, domain: "example.org", trackedKeywordsCount: 0 });
  });
});

// ===== 项目引用解析测试（server-only：UUID → SQLite 整数 id；数字引用必须校验归属）=====

import { describe, it, expect, vi, beforeEach } from "vitest";

const UUID_A = "7f9c24e8-3b21-4c5a-9d0e-6a8b1c2d3e4f";

interface FakeProject {
  id: number;
  name: string;
  domain: string;
  created_at: string;
}

const ownedProjects = new Map<string, FakeProject>();

function own(userId: string, id: number, domain: string) {
  ownedProjects.set(`${userId}:${id}`, { id, name: domain, domain, created_at: "2026-01-01" });
}

vi.mock("@/lib/auth-config", () => ({ isAuthEnabled: true }));

vi.mock("@/lib/db", () => ({
  getProjectByDomain: vi.fn(async (_userId: string, domain: string) => {
    if (domain === "www.toolstep.top") return { id: 1, name: "toolstep", domain };
    if (domain === "toolstep.xyz") return { id: 2, name: "toolstep", domain };
    return null;
  }),
  getProjectById: vi.fn(async (userId: string, id: number) => {
    return ownedProjects.get(`${userId}:${id}`) ?? null;
  }),
}));

const supabaseState = {
  domain: null as string | null,
  // Supabase projects.user_id 是 authUserId 域；与 Turso 的 tursoUserId 区分
  owner: "auth-user-1",
  lastEqs: [] as Array<[string, unknown]>,
};

vi.mock("@/lib/supabase/server", () => ({
  createServer: vi.fn(async () => ({
    from: vi.fn(() => ({
      select: () => {
        const eqs: Array<[string, unknown]> = [];
        supabaseState.lastEqs = eqs;
        const chain = {
          eq: (col: string, val: unknown) => {
            eqs.push([col, val]);
            return chain;
          },
          single: async () => {
            const userEq = eqs.find(([col]) => col === "user_id")?.[1];
            return {
              data:
                supabaseState.domain && userEq === supabaseState.owner
                  ? { domain: supabaseState.domain }
                  : null,
              error: null,
            };
          },
        };
        return chain;
      },
    })),
  })),
}));

import { resolveOptionalProjectRef, resolveSqliteProjectId } from "@/lib/project-ref";

beforeEach(() => {
  supabaseState.domain = null;
  supabaseState.owner = "auth-user-1";
  supabaseState.lastEqs = [];
  ownedProjects.clear();
  own("demo-user", 5, "demo.example.com");
  own("user-1", 2, "toolstep.xyz");
  own("user-1", 7, "mine.example.com");
  own("user-2", 8, "other.example.com");
});

describe("resolveSqliteProjectId（前端引用 → SQLite 内部整数 id）", () => {
  it("UUID 解析：Supabase 查 domain → SQLite 反查整数 id", async () => {
    supabaseState.domain = "toolstep.xyz";
    expect(await resolveSqliteProjectId("user-1", UUID_A, "auth-user-1")).toBe(2);
  });

  it("双身份域：Supabase 按 authUserId 过滤，Turso 仍按 tursoUserId 反查", async () => {
    supabaseState.domain = "toolstep.xyz";
    supabaseState.owner = "auth-user-1";
    expect(await resolveSqliteProjectId("user-1", UUID_A, "auth-user-1")).toBe(2);
    expect(supabaseState.lastEqs).toContainEqual(["id", UUID_A]);
    expect(supabaseState.lastEqs).toContainEqual(["user_id", "auth-user-1"]);
    // tursoUserId 不能冒充 authUserId 查 Supabase
    supabaseState.lastEqs = [];
    expect(await resolveSqliteProjectId("user-1", UUID_A, "user-1")).toBeNull();
    // 鉴权模式下缺 authUserId → fail-closed，不回落 userId
    expect(await resolveSqliteProjectId("user-1", UUID_A)).toBeNull();
  });

  it("纯数字引用：只返回当前用户拥有的项目 id（不查 Supabase）", async () => {
    expect(await resolveSqliteProjectId("demo-user", "5")).toBe(5);
    expect(await resolveSqliteProjectId("user-1", "7")).toBe(7);
  });

  it("H-1：纯数字引用指向其他用户的项目 → null（不再直通）", async () => {
    expect(await resolveSqliteProjectId("user-1", "8")).toBeNull();
    expect(await resolveSqliteProjectId("user-2", "2")).toBeNull();
    expect(await resolveSqliteProjectId("demo-user", "2")).toBeNull();
  });

  it("H-1：不存在的数字 id / 0 / 负数 → null", async () => {
    expect(await resolveSqliteProjectId("user-1", "999")).toBeNull();
    expect(await resolveSqliteProjectId("user-1", "0")).toBeNull();
    expect(await resolveSqliteProjectId("user-1", "-3")).toBeNull();
  });

  it("UUID 不存在（Supabase 查不到）→ null", async () => {
    supabaseState.domain = null;
    expect(await resolveSqliteProjectId("user-1", UUID_A, "auth-user-1")).toBeNull();
  });

  it("Supabase 有项目但 SQLite 无对应记录 → null", async () => {
    supabaseState.domain = "unknown.com";
    expect(await resolveSqliteProjectId("user-1", UUID_A, "auth-user-1")).toBeNull();
  });

  it("空引用 → null", async () => {
    expect(await resolveSqliteProjectId("user-1", "")).toBeNull();
    expect(await resolveSqliteProjectId("user-1", "   ")).toBeNull();
  });
});

describe("resolveOptionalProjectRef（请求体/查询参数中的可选项目引用）", () => {
  it("undefined / null → none（不关联项目）", async () => {
    expect(await resolveOptionalProjectRef("user-1", undefined)).toEqual({ status: "none" });
    expect(await resolveOptionalProjectRef("user-1", null)).toEqual({ status: "none" });
  });

  it("数字 / 数字字符串 → 归属成立时返回项目行", async () => {
    const byNumber = await resolveOptionalProjectRef("user-1", 7);
    expect(byNumber.status).toBe("owned");
    if (byNumber.status === "owned") expect(byNumber.project.id).toBe(7);

    const byString = await resolveOptionalProjectRef("user-1", "7");
    expect(byString.status).toBe("owned");
    if (byString.status === "owned") expect(byString.project.domain).toBe("mine.example.com");
  });

  it("H-1：其他用户的项目 id → not_found（调用方返回 404）", async () => {
    expect(await resolveOptionalProjectRef("user-1", 8)).toEqual({ status: "not_found" });
    expect(await resolveOptionalProjectRef("user-1", "8")).toEqual({ status: "not_found" });
  });

  it("非法格式（0 / 负数 / 小数 / 空串 / 布尔 / 对象）→ invalid（调用方返回 400）", async () => {
    expect(await resolveOptionalProjectRef("user-1", 0)).toEqual({ status: "invalid" });
    expect(await resolveOptionalProjectRef("user-1", -1)).toEqual({ status: "invalid" });
    expect(await resolveOptionalProjectRef("user-1", 1.5)).toEqual({ status: "invalid" });
    expect(await resolveOptionalProjectRef("user-1", "  ")).toEqual({ status: "invalid" });
    expect(await resolveOptionalProjectRef("user-1", true)).toEqual({ status: "invalid" });
    expect(await resolveOptionalProjectRef("user-1", { id: 7 })).toEqual({ status: "invalid" });
  });

  it("UUID 引用 → 经 Supabase 归属过滤后解析", async () => {
    supabaseState.domain = "toolstep.xyz";
    const resolved = await resolveOptionalProjectRef("user-1", UUID_A, "auth-user-1");
    expect(resolved.status).toBe("owned");
    if (resolved.status === "owned") expect(resolved.project.id).toBe(2);

    supabaseState.domain = null;
    expect(await resolveOptionalProjectRef("user-1", UUID_A, "auth-user-1")).toEqual({ status: "not_found" });
  });
});

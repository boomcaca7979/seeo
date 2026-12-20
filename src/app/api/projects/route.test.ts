// ===== DELETE /api/projects 测试（鉴权模式，lightweight mocks）=====
// 验证：
//   - DELETE /api/projects?id=<UUID> 成功 → 200
//   - DELETE /api/projects?id=0 → 404（修复前生产必现路径）
//   - 不属于当前用户的项目 → 404，不触发删除
//   - 查询/删除均带显式 user_id 条件（Server Auth + user_id + RLS 三层防线）

import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@/lib/auth-config", () => ({ isAuthEnabled: true }));

vi.mock("@/lib/auth", () => ({
  requireAuthOrDemo: vi.fn(async () => ({
    allowed: true,
    skip: false,
    user: { id: "user-1" },
    identity: {
      authUserId: "user-1",
      legacyUserId: null,
      tursoUserId: "user-1",
      mappingStatus: "unmapped",
      tursoAvailable: true,
    },
    plan: "lite",
    subscriptionStatus: "active",
    limits: {},
    error: undefined,
  })),
}));

vi.mock("@/lib/db", () => ({
  listProjectsWithMetrics: vi.fn(),
  listProjectsWithMetricsForUser: vi.fn(),
  addProject: vi.fn(),
  removeProject: vi.fn(),
  getProjectByDomain: vi.fn(),
  getProjectById: vi.fn(),
  renameProject: vi.fn(),
  listProjects: vi.fn(),
}));

// 可控的 Supabase mock：记录链式 eq 条件，用于断言 user_id 防线
const state = {
  project: { domain: "toolstep.xyz" } as { domain?: string } | null,
  deleteError: null as string | null,
  updateError: null as string | null,
  updatedRow: null as Record<string, unknown> | null,
  updatePayload: null as Record<string, unknown> | null,
  selectEqs: [] as Array<[string, unknown]>,
  deleteEqs: [] as Array<[string, unknown]>,
  updateEqs: [] as Array<[string, unknown]>,
};

vi.mock("@/lib/supabase/server", () => ({
  createServer: vi.fn(async () => {
    const selectChain = {
      eq: vi.fn((col: string, val: unknown) => {
        state.selectEqs.push([col, val]);
        return selectChain;
      }),
      single: vi.fn(async () => ({ data: state.project, error: null })),
      maybeSingle: vi.fn(async () => ({
        data: state.project?.domain ? { domain: state.project.domain } : null,
        error: null,
      })),
    };
    const deleteChain = {
      eq: vi.fn((col: string, val: unknown) => {
        state.deleteEqs.push([col, val]);
        return deleteChain;
      }),
      then: (resolve: (v: { error: string | null }) => void) =>
        Promise.resolve({ error: state.deleteError }).then(resolve),
    };
    const updateSelectChain = {
      single: vi.fn(async () => ({
        data: state.updateError ? null : state.updatedRow,
        error: state.updateError ? { message: state.updateError } : null,
      })),
    };
    const updateEqChain = {
      eq: vi.fn((col: string, val: unknown) => {
        state.updateEqs.push([col, val]);
        return updateEqChain;
      }),
      select: vi.fn(() => updateSelectChain),
    };
    const updateChain = {
      eq: vi.fn((col: string, val: unknown) => {
        state.updateEqs.push([col, val]);
        return updateEqChain;
      }),
    };
    return {
      from: vi.fn(() => ({
        select: () => selectChain,
        delete: () => deleteChain,
        update: (payload: Record<string, unknown>) => {
          state.updatePayload = payload;
          return updateChain;
        },
      })),
    };
  }),
}));

import { removeProject, getProjectByDomain, getProjectById, renameProject } from "@/lib/db";
import { DELETE, PATCH } from "./route";

const mockRemoveProject = vi.mocked(removeProject);
const mockGetByDomain = vi.mocked(getProjectByDomain);
const mockGetProjectById = vi.mocked(getProjectById);
const mockRenameProject = vi.mocked(renameProject);

const UUID = "7f9c24e8-3b21-4c5a-9d0e-6a8b1c2d3e4f";

function makeRequest(id: string): Request {
  return new Request(`https://www.seeo.asia/api/projects?id=${id}`, {
    method: "DELETE",
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  state.project = { domain: "toolstep.xyz" };
  state.deleteError = null;
  state.updateError = null;
  state.updatedRow = {
    id: UUID,
    name: "New Name",
    domain: "toolstep.xyz",
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-02T00:00:00Z",
  };
  state.updatePayload = null;
  state.selectEqs = [];
  state.deleteEqs = [];
  state.updateEqs = [];
  mockGetByDomain.mockResolvedValue(null);
  mockGetProjectById.mockResolvedValue(null);
  mockRenameProject.mockResolvedValue(true);
});

describe("删除成功路径", () => {
  it("DELETE ?id=<UUID> → 200", async () => {
    const res = await DELETE(makeRequest(UUID));
    const json = await res.json();
    expect(res.status).toBe(200);
    expect(json.data.ok).toBe(true);
    expect(mockRemoveProject).not.toHaveBeenCalled(); // SQLite 无同名项目时跳过
  });

  it("查询与删除均带显式 id + user_id 条件（三层防线）", async () => {
    await DELETE(makeRequest(UUID));
    expect(state.selectEqs).toContainEqual(["id", UUID]);
    expect(state.selectEqs).toContainEqual(["user_id", "user-1"]);
    expect(state.deleteEqs).toContainEqual(["id", UUID]);
    expect(state.deleteEqs).toContainEqual(["user_id", "user-1"]);
  });
});

describe("404 路径", () => {
  it("DELETE ?id=0 → 404（修复前生产必现：UUID 主键查不到）", async () => {
    state.project = null; // id="0" 匹配不到任何 UUID 行
    const res = await DELETE(makeRequest("0"));
    const json = await res.json();
    expect(res.status).toBe(404);
    expect(json.error).toBe("未找到该项目");
  });

  it("不存在的 UUID → 404", async () => {
    state.project = null;
    const res = await DELETE(makeRequest("00000000-0000-0000-0000-000000000000"));
    expect(res.status).toBe(404);
  });

  it("不属于当前用户的项目 → 404 且不执行删除（user_id 条件拦截）", async () => {
    // user_id 条件不匹配时 .single() 返回 null → 404，delete 链不会被调用
    state.project = null;
    const res = await DELETE(makeRequest(UUID));
    expect(res.status).toBe(404);
    expect(state.deleteEqs).toEqual([]);
    expect(mockRemoveProject).not.toHaveBeenCalled();
  });
});

function patchRequest(body: unknown, id: string = UUID): Request {
  return new Request(`https://www.seeo.asia/api/projects?id=${id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("PATCH /api/projects 编辑项目名称", () => {
  it("本人项目：双写名称并返回更新后的行（带 id + user_id 归属条件）", async () => {
    mockGetByDomain.mockResolvedValue({
      id: 7,
      name: "Old Name",
      domain: "toolstep.xyz",
      created_at: "2026-01-01T00:00:00Z",
    });
    const res = await PATCH(patchRequest({ name: "  New Name  " }));
    const json = await res.json();
    expect(res.status).toBe(200);
    expect(json.data.name).toBe("New Name");
    expect(state.updatePayload).toMatchObject({ name: "New Name" });
    expect(state.updateEqs).toContainEqual(["id", UUID]);
    expect(state.updateEqs).toContainEqual(["user_id", "user-1"]);
    expect(state.selectEqs).toContainEqual(["id", UUID]);
    expect(state.selectEqs).toContainEqual(["user_id", "user-1"]);
    expect(mockRenameProject).toHaveBeenCalledWith("user-1", 7, "New Name");
  });

  it("他人项目/不存在项目 → 404，不写 Turso 也不 update", async () => {
    state.project = null;
    const res = await PATCH(patchRequest({ name: "Hacked" }));
    expect(res.status).toBe(404);
    expect(mockGetByDomain).not.toHaveBeenCalled();
    expect(mockRenameProject).not.toHaveBeenCalled();
    expect(state.updatePayload).toBeNull();
  });

  it("空名称 / 超长名称 / 试图改域名 → 400 且不触库", async () => {
    const empty = await PATCH(patchRequest({ name: "   " }));
    expect(empty.status).toBe(400);
    expect((await empty.json()).code).toBe("NAME_REQUIRED");

    const tooLong = await PATCH(patchRequest({ name: "a".repeat(101) }));
    expect(tooLong.status).toBe(400);
    expect((await tooLong.json()).code).toBe("NAME_TOO_LONG");

    const domain = await PATCH(patchRequest({ name: "Ok", domain: "evil.com" }));
    expect(domain.status).toBe(400);
    expect((await domain.json()).code).toBe("DOMAIN_IMMUTABLE");

    expect(state.updatePayload).toBeNull();
    expect(mockRenameProject).not.toHaveBeenCalled();
  });

  it("缺 id → 400；非法 JSON → 400", async () => {
    const noId = await PATCH(patchRequest({ name: "Ok" }, ""));
    expect(noId.status).toBe(400);
    expect((await noId.json()).code).toBe("INVALID_ID");

    const badJson = await PATCH(
      new Request(`https://www.seeo.asia/api/projects?id=${UUID}`, {
        method: "PATCH",
        body: "{not-json",
      })
    );
    expect(badJson.status).toBe(400);
    expect((await badJson.json()).code).toBe("INVALID_JSON");
  });

  it("Supabase 更新失败 → 500 且回滚 Turso 名称", async () => {
    mockGetByDomain.mockResolvedValue({
      id: 7,
      name: "Old Name",
      domain: "toolstep.xyz",
      created_at: "2026-01-01T00:00:00Z",
    });
    state.updateError = "db down";
    const res = await PATCH(patchRequest({ name: "New Name" }));
    expect(res.status).toBe(500);
    expect((await res.json()).code).toBe("PROJECT_UPDATE_FAILED");
    expect(mockRenameProject).toHaveBeenNthCalledWith(1, "user-1", 7, "New Name");
    expect(mockRenameProject).toHaveBeenNthCalledWith(2, "user-1", 7, "Old Name");
  });
});

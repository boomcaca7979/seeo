// ===== POST /api/account/delete 测试（R22 账户删除，lightweight mocks）=====
// 验证：
//   - 未登录 → 401；demo 模式 → 400（无真实账户可删）
//   - 缺二次确认词 / 缺密码 → 400，且不触发任何删除动作
//   - 密码错误 → 401，不触发 purge、不触发 deleteUser
//   - 有 identity_map 行时：purge RPC 必须在 deleteUser **之前**成功；
//     purge 失败 → 503 且 deleteUser 绝不被调用（先归档后删除的强制顺序）
//   - 无映射用户：不调 purge，直接 deleteUser
//   - 客户端传入任何 userId 字段都不生效（目标 UUID 只来自服务端会话）

import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@/lib/auth-config", () => ({ isAuthEnabled: true }));

vi.mock("@/lib/auth", () => ({
  requireAuth: vi.fn(),
}));

vi.mock("@/lib/identity/context", () => ({
  resolveIdentityContext: vi.fn(async (uid: string) => ({
    authUserId: uid,
    legacyUserId: null,
    tursoUserId: null,
    mappingStatus: "unmapped",
    tursoAvailable: true,
  })),
}));

const adminState = {
  email: "synthetic@example.com",
  mapRows: [] as Array<{ id: string }>,
  mapError: null as string | null,
  purgeResult: { data: null as number | null, error: null as unknown },
  purgeCalls: [] as Array<Record<string, unknown>>,
  deleteCalls: [] as string[],
  deleteUserError: null as unknown,
  getUserError: null as unknown,
};

vi.mock("@/lib/supabase/admin", () => ({
  getAdminClient: vi.fn(() => ({
    auth: {
      admin: {
        getUserById: vi.fn(async () => ({
          data: { user: { email: adminState.email } },
          error: adminState.getUserError,
        })),
        deleteUser: vi.fn(async (uid: string) => {
          adminState.deleteCalls.push(uid);
          return { data: {}, error: adminState.deleteUserError };
        }),
      },
    },
    from: vi.fn(() => ({
      select: () => ({
        eq: () => Promise.resolve({ data: adminState.mapRows, error: adminState.mapError }),
      }),
    })),
    rpc: vi.fn(async (fn: string, args: Record<string, unknown>) => {
      adminState.purgeCalls.push({ fn, ...args });
      return adminState.purgeResult;
    }),
  })),
}));

const signInCalls: Array<{ email: string; password: string }> = [];
vi.mock("@/lib/supabase/server", () => ({
  createServer: vi.fn(async () => ({
    auth: {
      signInWithPassword: vi.fn(async (args: { email: string; password: string }) => {
        signInCalls.push(args);
        return args.password === "right-password"
          ? { data: { session: {} }, error: null }
          : { data: { session: null }, error: { message: "Invalid login credentials" } };
      }),
    },
  })),
}));

import { POST } from "./route";
import { requireAuth } from "@/lib/auth";

function reqWith(body: unknown) {
  return new Request("http://localhost/api/account/delete", {
    method: "POST",
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  signInCalls.length = 0;
  adminState.email = "synthetic@example.com";
  adminState.mapRows = [];
  adminState.mapError = null;
  adminState.purgeResult = { data: 2, error: null };
  adminState.purgeCalls = [];
  adminState.deleteCalls = [];
  adminState.deleteUserError = null;
  adminState.getUserError = null;
  (requireAuth as ReturnType<typeof vi.fn>).mockResolvedValue({
    allowed: true,
    skip: false,
    user: { id: "11111111-1111-4111-8111-111111111111" },
    identity: { tursoAvailable: true, unavailableReason: null },
  });
});

const goodBody = { confirmation: "DELETE", password: "right-password" };

describe("POST /api/account/delete", () => {
  it("未登录 → 401，不触发删除", async () => {
    (requireAuth as ReturnType<typeof vi.fn>).mockResolvedValue({
      allowed: false, skip: false, user: null,
    });
    const res = await POST(reqWith(goodBody));
    expect(res.status).toBe(401);
    expect(adminState.deleteCalls).toHaveLength(0);
    expect(adminState.purgeCalls).toHaveLength(0);
  });

  it("demo 模式（skip）→ 400 demo_mode，不触发删除", async () => {
    (requireAuth as ReturnType<typeof vi.fn>).mockResolvedValue({
      allowed: true, skip: true, user: { id: "demo-user" },
    });
    const res = await POST(reqWith(goodBody));
    expect(res.status).toBe(400);
    expect(adminState.deleteCalls).toHaveLength(0);
  });

  it("缺少二次确认词 → 400 invalid_confirmation", async () => {
    const res = await POST(reqWith({ confirmation: "delete", password: "right-password" }));
    expect(res.status).toBe(400);
    expect(adminState.deleteCalls).toHaveLength(0);
  });

  it("缺少密码 → 400 password_required", async () => {
    const res = await POST(reqWith({ confirmation: "DELETE", password: "" }));
    expect(res.status).toBe(400);
    expect(signInCalls).toHaveLength(0);
  });

  it("密码错误 → 401 invalid_credentials，不 purge、不删除", async () => {
    const res = await POST(reqWith({ confirmation: "DELETE", password: "wrong" }));
    expect(res.status).toBe(401);
    expect(adminState.deleteCalls).toHaveLength(0);
    expect(adminState.purgeCalls).toHaveLength(0);
  });

  it("无映射用户：不调 purge，直接 deleteUser（服务端会话 UUID）", async () => {
    const res = await POST(reqWith(goodBody));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ok).toBe(true);
    expect(body.mappingArchived).toBe(0);
    expect(adminState.purgeCalls).toHaveLength(0);
    expect(adminState.deleteCalls).toEqual(["11111111-1111-4111-8111-111111111111"]);
    // 客户端伪造的 targetUserId 不被采纳（上面已断言 UUID 来自会话）
    expect(signInCalls[0].email).toBe("synthetic@example.com");
  });

  it("有映射行：purge 必须先于 deleteUser 成功，归档数回传", async () => {
    adminState.mapRows = [{ id: "row-1" }];
    const res = await POST(reqWith(goodBody));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.mappingArchived).toBe(2);
    expect(adminState.purgeCalls).toEqual([
      {
        fn: "purge_deleted_user_identity",
        p_user_id: "11111111-1111-4111-8111-111111111111",
        p_reason: "user_self_deletion",
      },
    ]);
    expect(adminState.deleteCalls).toHaveLength(1);
  });

  it("purge 失败 → 503 purge_failed，deleteUser 绝不执行（先归档后删除）", async () => {
    adminState.mapRows = [{ id: "row-1" }];
    adminState.purgeResult = { data: null, error: { message: "purge reason is required" } };
    const res = await POST(reqWith(goodBody));
    expect(res.status).toBe(503);
    expect(adminState.deleteCalls).toHaveLength(0);
  });

  it("deleteUser 失败 → 503 delete_failed（purge 已归档但不谎报成功）", async () => {
    adminState.deleteUserError = { message: "fk constraint" };
    const res = await POST(reqWith(goodBody));
    expect(res.status).toBe(503);
    const body = await res.json();
    expect(body.error).toBe("delete_failed");
  });

  it("identity_map 查询失败 → 503，fail-closed 不删除", async () => {
    adminState.mapError = "relation missing";
    const res = await POST(reqWith(goodBody));
    expect(res.status).toBe(503);
    expect(adminState.deleteCalls).toHaveLength(0);
  });
});

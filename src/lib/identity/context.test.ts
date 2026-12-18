// ===== 双身份解析层测试矩阵（R27）=====
// 覆盖：
//   - 未映射新用户：服务端随机独立 tursoUserId（≠ authUserId），持久化幂等、并发唯一
//   - active 历史映射优先（legacy 不被覆盖）；native 与 active 共存时 active 胜出
//   - 查询失败 / 表缺失 / RPC 缺失 / 数据损坏 → fail-closed（不回退 authUserId）
//   - 反向解析：legacy active / native → authUserId；无映射 → null（不回退）
//   - demo / guest / 非 UUID 防御

import { describe, expect, it, vi, beforeEach } from "vitest";

const h = vi.hoisted(() => ({
  rpc: vi.fn(),
  from: vi.fn(),
  adminAvailable: true,
  authEnabled: true,
}));

vi.mock("@/lib/supabase/admin", () => ({
  getAdminClient: () =>
    h.adminAvailable
      ? {
          rpc: h.rpc,
          from: h.from,
        }
      : null,
}));

vi.mock("@/lib/auth-config", () => ({
  get isAuthEnabled() {
    return h.authEnabled;
  },
}));

import {
  resolveIdentityContext,
  resolveAuthUserIdFromTurso,
  demoIdentity,
  guestIdentity,
  isUuidLike,
} from "@/lib/identity/context";

const AUTH_ID = "11111111-2222-4333-8444-555555555555";
const AUTH_ID_2 = "22222222-3333-4444-8555-666666666666";
const OLD_ID = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
const NATIVE_ID = "99999999-8888-4777-8666-555555555555";
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** 反向解析用的链式 from 查询 mock：按表名 + 过滤条件返回 */
function mockFrom(handler: (table: string, filters: Record<string, unknown>) => unknown) {
  h.from.mockImplementation((table: string) => {
    const filters: Record<string, unknown> = {};
    const chain = {
      select: () => chain,
      eq: (col: string, val: unknown) => {
        filters[col] = val;
        return chain;
      },
      limit: () => Promise.resolve(handler(table, filters)),
    };
    return chain;
  });
}

beforeEach(() => {
  h.rpc.mockReset();
  h.from.mockReset();
  h.adminAvailable = true;
  h.authEnabled = true;
});

describe("isUuidLike", () => {
  it("接受标准 UUID，拒绝 guest:/demo-user/任意字符串", () => {
    expect(isUuidLike(AUTH_ID)).toBe(true);
    expect(isUuidLike("guest:abc123")).toBe(false);
    expect(isUuidLike("demo-user")).toBe(false);
    expect(isUuidLike("randomtoken1234567890ab")).toBe(false);
  });
});

describe("resolveIdentityContext：主动解析与独立随机身份", () => {
  it("情况 A：未映射新用户 → native 独立 UUID，与 authUserId 不同", async () => {
    h.rpc.mockResolvedValue({
      data: [{ turso_user_id: NATIVE_ID, mapping_status: "native" }],
      error: null,
    });
    const ctx = await resolveIdentityContext(AUTH_ID);
    expect(ctx).toEqual({
      authUserId: AUTH_ID,
      legacyUserId: null,
      tursoUserId: NATIVE_ID,
      mappingStatus: "native",
      tursoAvailable: true,
    });
    expect(ctx.tursoUserId).not.toBe(ctx.authUserId);
    // 调用 RPC 时携带服务端生成的 UUID v4 候选（不是 authUserId）
    expect(h.rpc).toHaveBeenCalledTimes(1);
    const [fn, args] = h.rpc.mock.calls[0];
    expect(fn).toBe("resolve_turso_user_id");
    expect(args.p_auth_user_id).toBe(AUTH_ID);
    expect(args.p_candidate_turso_user_id).toMatch(UUID_RE);
    expect(args.p_candidate_turso_user_id.toLowerCase()).not.toBe(AUTH_ID.toLowerCase());
  });

  it("候选由服务端 crypto.randomUUID 每次生成，客户端无法传入", async () => {
    h.rpc.mockImplementation(async (_fn: string, args: { p_candidate_turso_user_id: string }) => ({
      data: [{ turso_user_id: args.p_candidate_turso_user_id, mapping_status: "native" }],
      error: null,
    }));
    const a = await resolveIdentityContext(AUTH_ID);
    const b = await resolveIdentityContext(AUTH_ID);
    expect(a.tursoUserId).toMatch(UUID_RE);
    expect(b.tursoUserId).toMatch(UUID_RE);
    expect(a.tursoUserId).not.toBe(AUTH_ID);
    expect(a.tursoUserId).not.toBe(b.tursoUserId);
  });

  it("重复解析幂等：同一 auth 用户始终得到同一个 tursoUserId", async () => {
    let stored: string | null = null;
    h.rpc.mockImplementation(async (_fn: string, args: { p_auth_user_id: string; p_candidate_turso_user_id: string }) => {
      if (!stored) stored = args.p_candidate_turso_user_id;
      return { data: [{ turso_user_id: stored, mapping_status: "native" }], error: null };
    });
    const ctxs = await Promise.all([
      resolveIdentityContext(AUTH_ID),
      resolveIdentityContext(AUTH_ID),
      resolveIdentityContext(AUTH_ID),
    ]);
    for (const ctx of ctxs) {
      expect(ctx.mappingStatus).toBe("native");
      expect(ctx.tursoUserId).toBe(stored);
    }
    expect(new Set(ctxs.map((c) => c.tursoUserId)).size).toBe(1);
  });

  it("并发首请求：RPC 串行化后只持久化一行（模拟数据库 ON CONFLICT）", async () => {
    const table = new Map<string, string>([["__lock", "0"]]);
    h.rpc.mockImplementation(async (_fn: string, args: { p_auth_user_id: string; p_candidate_turso_user_id: string }) => {
      // 单线程 JS 队列模拟并发下 DB 主键冲突：只有第一个候选被持久化
      await Promise.resolve();
      const existing = table.get(args.p_auth_user_id);
      if (!existing) table.set(args.p_auth_user_id, args.p_candidate_turso_user_id);
      return {
        data: [{ turso_user_id: table.get(args.p_auth_user_id), mapping_status: "native" }],
        error: null,
      };
    });
    const results = await Promise.all(
      Array.from({ length: 8 }, () => resolveIdentityContext(AUTH_ID))
    );
    const ids = new Set(results.map((r) => r.tursoUserId));
    expect(ids.size).toBe(1);
    expect(table.size).toBe(2); // __lock + 一个用户
    expect(results.every((r) => r.tursoUserId !== AUTH_ID)).toBe(true);
  });

  it("两个新用户各自唯一：tursoUserId 不重复", async () => {
    const ids = new Map<string, string>();
    h.rpc.mockImplementation(async (_fn: string, args: { p_auth_user_id: string; p_candidate_turso_user_id: string }) => {
      if (!ids.has(args.p_auth_user_id)) ids.set(args.p_auth_user_id, args.p_candidate_turso_user_id);
      return { data: [{ turso_user_id: ids.get(args.p_auth_user_id), mapping_status: "native" }], error: null };
    });
    const [u1, u2] = await Promise.all([
      resolveIdentityContext(AUTH_ID),
      resolveIdentityContext(AUTH_ID_2),
    ]);
    expect(u1.tursoUserId).toMatch(UUID_RE);
    expect(u2.tursoUserId).toMatch(UUID_RE);
    expect(u1.tursoUserId).not.toBe(u2.tursoUserId);
    expect(u1.tursoUserId).not.toBe(AUTH_ID);
    expect(u2.tursoUserId).not.toBe(AUTH_ID_2);
  });

  it("active 映射优先：返回旧 Turso 身份，legacyUserId 有值", async () => {
    h.rpc.mockResolvedValue({
      data: [{ turso_user_id: OLD_ID, mapping_status: "active" }],
      error: null,
    });
    const ctx = await resolveIdentityContext(AUTH_ID);
    expect(ctx).toEqual({
      authUserId: AUTH_ID,
      legacyUserId: OLD_ID,
      tursoUserId: OLD_ID,
      mappingStatus: "active",
      tursoAvailable: true,
    });
  });

  it("数据损坏：native 身份等于 authUserId → unavailable（拒绝回退）", async () => {
    h.rpc.mockResolvedValue({
      data: [{ turso_user_id: AUTH_ID, mapping_status: "native" }],
      error: null,
    });
    const ctx = await resolveIdentityContext(AUTH_ID);
    expect(ctx.tursoAvailable).toBe(false);
    expect(ctx.tursoUserId).toBeNull();
    expect(ctx.unavailableReason).toBe("mapping_corrupt");
  });

  it("数据损坏：未知状态 / 非法 UUID / 空结果 → unavailable", async () => {
    for (const data of [
      [],
      null,
      [{ turso_user_id: "not-a-uuid", mapping_status: "native" }],
      [{ turso_user_id: NATIVE_ID, mapping_status: "weird" }],
    ]) {
      h.rpc.mockResolvedValue({ data, error: null });
      const ctx = await resolveIdentityContext(AUTH_ID);
      expect(ctx.tursoAvailable).toBe(false);
      expect(ctx.tursoUserId).toBeNull();
      expect(ctx.unavailableReason).toBe("mapping_corrupt");
    }
  });

  it("fail-closed：Supabase RPC 查询失败 → unavailable，tursoUserId 为 null（不回退 authUserId）", async () => {
    h.rpc.mockResolvedValue({ data: null, error: { message: "connection error", code: "XX000" } });
    const ctx = await resolveIdentityContext(AUTH_ID);
    expect(ctx).toMatchObject({
      tursoAvailable: false,
      tursoUserId: null,
      mappingStatus: "unavailable",
      unavailableReason: "mapping_query_failed",
    });
    expect(ctx.tursoUserId).not.toBe(AUTH_ID);
  });

  it("fail-closed：identity_map 表不存在（42P01）→ unavailable", async () => {
    h.rpc.mockResolvedValue({ data: null, error: { message: "relation does not exist", code: "42P01" } });
    const ctx = await resolveIdentityContext(AUTH_ID);
    expect(ctx.tursoAvailable).toBe(false);
    expect(ctx.unavailableReason).toBe("identity_map_missing");
  });

  it("fail-closed：0019 RPC 未应用（PGRST202 / 42883）→ unavailable，绝不出 authUserId", async () => {
    for (const code of ["PGRST202", "42883"]) {
      h.rpc.mockResolvedValue({ data: null, error: { message: "function not found", code } });
      const ctx = await resolveIdentityContext(AUTH_ID);
      expect(ctx.tursoAvailable).toBe(false);
      expect(ctx.tursoUserId).toBeNull();
      expect(ctx.unavailableReason).toBe("native_identity_missing");
    }
  });

  it("fail-closed：RPC 抛异常 → unavailable", async () => {
    h.rpc.mockRejectedValue(new Error("network down"));
    const ctx = await resolveIdentityContext(AUTH_ID);
    expect(ctx.tursoAvailable).toBe(false);
    expect(ctx.unavailableReason).toBe("mapping_query_failed");
  });

  it("fail-closed：admin client 不可用 → unavailable", async () => {
    h.adminAvailable = false;
    const ctx = await resolveIdentityContext(AUTH_ID);
    expect(ctx.tursoAvailable).toBe(false);
    expect(ctx.unavailableReason).toBe("admin_client_unavailable");
    expect(h.rpc).not.toHaveBeenCalled();
  });

  it("非 UUID 的 authUserId（防御）→ unavailable，不打数据库", async () => {
    for (const bad of ["demo-user", "guest:abc", "not-a-uuid"]) {
      const ctx = await resolveIdentityContext(bad);
      expect(ctx.tursoAvailable).toBe(false);
      expect(ctx.tursoUserId).toBeNull();
      expect(ctx.unavailableReason).toBe("invalid_auth_user_id");
    }
    expect(h.rpc).not.toHaveBeenCalled();
  });

  it("演示模式关闭鉴权 → demoIdentity，不打数据库", async () => {
    h.authEnabled = false;
    const ctx = await resolveIdentityContext(AUTH_ID);
    expect(ctx).toEqual(demoIdentity());
    expect(h.rpc).not.toHaveBeenCalled();
  });
});

describe("demo / guest 身份", () => {
  it("demoIdentity：tursoUserId = demo-user，不经映射", () => {
    expect(demoIdentity()).toMatchObject({
      tursoUserId: "demo-user",
      mappingStatus: "demo",
      tursoAvailable: true,
    });
  });

  it("guestIdentity：owner 原样透传，不经映射", () => {
    const ctx = guestIdentity("guest:abc123def456");
    expect(ctx.tursoUserId).toBe("guest:abc123def456");
    expect(ctx.mappingStatus).toBe("guest");
  });
});

describe("resolveAuthUserIdFromTurso（反向解析）", () => {
  it("有 active legacy 映射 → 返回对应 authUserId，不查 native 表", async () => {
    mockFrom((table) => {
      if (table === "identity_map") return { data: [{ new_auth_user_id: AUTH_ID }], error: null };
      throw new Error("should not query native when legacy active");
    });
    const r = await resolveAuthUserIdFromTurso(OLD_ID);
    expect(r).toBe(AUTH_ID);
  });

  it("无 legacy 映射但存在 native 行 → 返回对应 authUserId（新用户）", async () => {
    mockFrom((table) => {
      if (table === "identity_map") return { data: [], error: null };
      if (table === "native_turso_identity") return { data: [{ auth_user_id: AUTH_ID }], error: null };
      return { data: [], error: null };
    });
    const r = await resolveAuthUserIdFromTurso(NATIVE_ID);
    expect(r).toBe(AUTH_ID);
  });

  it("查无映射 → null（不再把 random UUID 原样当 authUserId）", async () => {
    mockFrom(() => ({ data: [], error: null }));
    expect(await resolveAuthUserIdFromTurso(NATIVE_ID)).toBeNull();
  });

  it("guest:/demo-user → null（绝不解析为付费身份）", async () => {
    expect(await resolveAuthUserIdFromTurso("guest:abc123")).toBeNull();
    expect(await resolveAuthUserIdFromTurso("demo-user")).toBeNull();
    expect(h.from).not.toHaveBeenCalled();
  });

  it("legacy 查询失败 → 抛错（调用方安全降级，不回退）", async () => {
    mockFrom(() => ({ data: null, error: { message: "boom", code: "XX000" } }));
    await expect(resolveAuthUserIdFromTurso(OLD_ID)).rejects.toThrow();
  });

  it("native 查询失败 → 抛错（不回退为 tursoUserId）", async () => {
    mockFrom((table) => {
      if (table === "identity_map") return { data: [], error: null };
      return { data: null, error: { message: "boom", code: "XX000" } };
    });
    await expect(resolveAuthUserIdFromTurso(NATIVE_ID)).rejects.toThrow();
  });

  it("迁移表缺失（42P01）→ 抛错（fail-closed，不再兼容返回原值）", async () => {
    mockFrom(() => ({ data: null, error: { message: "relation does not exist", code: "42P01" } }));
    await expect(resolveAuthUserIdFromTurso(NATIVE_ID)).rejects.toThrow();
  });

  it("admin client 不可用 → 抛错", async () => {
    h.adminAvailable = false;
    await expect(resolveAuthUserIdFromTurso(NATIVE_ID)).rejects.toThrow();
  });
});

// ===== 双身份解析层测试矩阵 =====
// 覆盖：新用户无映射 / active / revoked→unmapped / 查询失败 fail-closed /
// identity_map 表不存在 fail-closed / 非 UUID 身份 / guest / demo / 反向解析。

import { describe, expect, it, vi, beforeEach } from "vitest";

// mock admin client（service_role）
const fromMock = vi.fn();
const rpcMock = vi.fn();
vi.mock("@/lib/supabase/admin", () => ({
  getAdminClient: () => ({
    from: fromMock,
    rpc: rpcMock,
  }),
}));

vi.mock("@/lib/auth-config", () => ({
  isAuthEnabled: true,
}));

import {
  resolveIdentityContext,
  resolveAuthUserIdFromTurso,
  demoIdentity,
  guestIdentity,
  isUuidLike,
} from "@/lib/identity/context";

function mockQuery(rows: unknown[] | null, error: unknown = null) {
  fromMock.mockReturnValue({
    select: () => ({
      eq: () => ({
        eq: () => ({
          limit: () => Promise.resolve({ data: rows, error }),
        }),
      }),
    }),
  });
}

const AUTH_ID = "11111111-2222-4333-8444-555555555555";
const OLD_ID = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";

beforeEach(() => {
  fromMock.mockReset();
  rpcMock.mockReset();
});

describe("isUuidLike", () => {
  it("接受标准 UUID，拒绝 guest:/demo-user/任意字符串", () => {
    expect(isUuidLike(AUTH_ID)).toBe(true);
    expect(isUuidLike("guest:abc123")).toBe(false);
    expect(isUuidLike("demo-user")).toBe(false);
    expect(isUuidLike("randomtoken1234567890ab")).toBe(false);
  });
});

describe("resolveIdentityContext", () => {
  it("情况 A：无映射 → unmapped，tursoUserId = authUserId", async () => {
    mockQuery([]);
    const ctx = await resolveIdentityContext(AUTH_ID);
    expect(ctx).toMatchObject({
      authUserId: AUTH_ID,
      legacyUserId: null,
      tursoUserId: AUTH_ID,
      mappingStatus: "unmapped",
      tursoAvailable: true,
    });
  });

  it("情况 B：active 映射 → tursoUserId = 旧 UUID，authUserId 保持新 UUID", async () => {
    mockQuery([{ old_user_id: OLD_ID, mapping_status: "active" }]);
    const ctx = await resolveIdentityContext(AUTH_ID);
    expect(ctx).toEqual({
      authUserId: AUTH_ID,
      legacyUserId: OLD_ID,
      tursoUserId: OLD_ID,
      mappingStatus: "active",
      tursoAvailable: true,
    });
  });

  it("情况 D：revoked 记录不算 active → unmapped（回到独立命名空间）", async () => {
    // 查询只取 active 行：revoked 行不返回
    mockQuery([]);
    const ctx = await resolveIdentityContext(AUTH_ID);
    expect(ctx.mappingStatus).toBe("unmapped");
    expect(ctx.tursoUserId).toBe(AUTH_ID);
  });

  it("fail-closed：Supabase 查询失败 → unavailable，tursoUserId 为 null", async () => {
    mockQuery(null, { message: "connection error", code: "XX000" });
    const ctx = await resolveIdentityContext(AUTH_ID);
    expect(ctx.tursoAvailable).toBe(false);
    expect(ctx.tursoUserId).toBeNull();
    expect(ctx.mappingStatus).toBe("unavailable");
    expect(ctx.unavailableReason).toBe("mapping_query_failed");
  });

  it("fail-closed：identity_map 表不存在（迁移未应用）→ unavailable", async () => {
    mockQuery(null, { message: "relation does not exist", code: "42P01" });
    const ctx = await resolveIdentityContext(AUTH_ID);
    expect(ctx.tursoAvailable).toBe(false);
    expect(ctx.unavailableReason).toBe("identity_map_missing");
  });

  it("fail-closed：映射数据损坏（old_user_id 非 UUID）→ unavailable", async () => {
    mockQuery([{ old_user_id: "guest:not-a-uuid", mapping_status: "active" }]);
    const ctx = await resolveIdentityContext(AUTH_ID);
    expect(ctx.tursoAvailable).toBe(false);
    expect(ctx.unavailableReason).toBe("mapping_corrupt");
  });

  it("非 UUID 的 authUserId（防御）→ unmapped，不打数据库", async () => {
    const ctx = await resolveIdentityContext("demo-user");
    expect(ctx.mappingStatus).toBe("unmapped");
    expect(fromMock).not.toHaveBeenCalled();
  });

  it("抛异常（网络）→ unavailable", async () => {
    fromMock.mockImplementation(() => {
      throw new Error("network down");
    });
    const ctx = await resolveIdentityContext(AUTH_ID);
    expect(ctx.tursoAvailable).toBe(false);
    expect(ctx.unavailableReason).toBe("mapping_query_failed");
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

describe("resolveAuthUserIdFromTurso（反向解析，cron/plan 用）", () => {
  it("有 active 映射 → 返回对应 authUserId", async () => {
    mockQuery([{ new_auth_user_id: AUTH_ID }]);
    const r = await resolveAuthUserIdFromTurso(OLD_ID);
    expect(r).toBe(AUTH_ID);
  });

  it("无映射的 UUID → 原样返回（新账户自建数据）", async () => {
    mockQuery([]);
    const r = await resolveAuthUserIdFromTurso(AUTH_ID);
    expect(r).toBe(AUTH_ID);
  });

  it("guest:/demo-user → null（绝不解析为付费身份）", async () => {
    expect(await resolveAuthUserIdFromTurso("guest:abc123")).toBeNull();
    expect(await resolveAuthUserIdFromTurso("demo-user")).toBeNull();
    expect(fromMock).not.toHaveBeenCalled();
  });

  it("映射表存在但查询失败 → 抛错（调用方安全停止，不得静默降级）", async () => {
    mockQuery(null, { message: "boom", code: "XX000" });
    await expect(resolveAuthUserIdFromTurso(AUTH_ID)).rejects.toThrow();
  });

  it("映射表不存在（迁移未应用）→ UUID 原样返回（历史行为兼容）", async () => {
    mockQuery(null, { message: "relation does not exist", code: "42P01" });
    const r = await resolveAuthUserIdFromTurso(AUTH_ID);
    expect(r).toBe(AUTH_ID);
  });
});

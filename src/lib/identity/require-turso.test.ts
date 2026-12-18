// ===== requireTursoIdentity（API route 统一取值 helper）测试 =====

import { describe, expect, it } from "vitest";
import { requireTursoIdentity, authUserIdFromAuth } from "@/lib/identity/require-turso";
import type { AuthResult } from "@/lib/auth";
import type { UserIdentityContext } from "@/lib/identity/context";

function makeAuth(overrides: Partial<AuthResult> & { identity?: UserIdentityContext }): AuthResult {
  return {
    user: { id: "11111111-2222-4333-8444-555555555555" },
    plan: "free",
    subscriptionStatus: "inactive",
    limits: {} as AuthResult["limits"],
    allowed: true,
    skip: false,
    identity: {
      authUserId: "11111111-2222-4333-8444-555555555555",
      legacyUserId: null,
      tursoUserId: "99999999-8888-4777-8666-555555555555",
      mappingStatus: "native",
      tursoAvailable: true,
    },
    ...overrides,
  } as AuthResult;
}

describe("requireTursoIdentity", () => {
  it("native 新用户 → ok，userId = 独立随机 tursoUserId（≠ authUserId）", () => {
    const r = requireTursoIdentity(makeAuth({}));
    expect(r).toEqual({
      ok: true,
      userId: "99999999-8888-4777-8666-555555555555",
      mappingStatus: "native",
    });
    expect(r.ok && r.userId).not.toBe("11111111-2222-4333-8444-555555555555");
  });

  it("active 映射用户 → ok，userId = 旧 UUID", () => {
    const auth = makeAuth({
      identity: {
        authUserId: "11111111-2222-4333-8444-555555555555",
        legacyUserId: "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee",
        tursoUserId: "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee",
        mappingStatus: "active",
        tursoAvailable: true,
      },
    });
    const r = requireTursoIdentity(auth);
    expect(r.ok && r.userId).toBe("aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee");
  });

  it("解析不可用 → ok=false（调用方必须 503，不得降级）", () => {
    const auth = makeAuth({
      identity: {
        authUserId: "11111111-2222-4333-8444-555555555555",
        legacyUserId: null,
        tursoUserId: null,
        mappingStatus: "unavailable",
        tursoAvailable: false,
        unavailableReason: "mapping_query_failed",
      },
    });
    const r = requireTursoIdentity(auth);
    expect(r).toEqual({ ok: false, reason: "mapping_query_failed" });
  });

  it("未通过鉴权 → ok=false", () => {
    const auth = makeAuth({ allowed: false, identity: undefined } as Partial<AuthResult>);
    const r = requireTursoIdentity(auth);
    expect(r.ok).toBe(false);
  });

  it("演示模式（skip）→ ok，userId = demo-user", () => {
    const auth = makeAuth({
      skip: true,
      user: null,
      identity: {
        authUserId: "demo-user",
        legacyUserId: null,
        tursoUserId: "demo-user",
        mappingStatus: "demo",
        tursoAvailable: true,
      },
    });
    const r = requireTursoIdentity(auth);
    expect(r.ok && r.userId).toBe("demo-user");
  });
});

describe("authUserIdFromAuth", () => {
  it("登录用户返回 authUserId；未登录返回 null", () => {
    expect(authUserIdFromAuth(makeAuth({}))).toBe("11111111-2222-4333-8444-555555555555");
    expect(authUserIdFromAuth(makeAuth({ user: null }))).toBeNull();
  });
});

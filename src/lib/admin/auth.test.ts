// ===== Owner Console 授权层测试（/admin）=====
// 核心不变量：**管理员身份 = Supabase Auth 的不可伪造 User ID**，不是邮箱。
//   - mailer_autoconfirm=true 下邮箱可被任意注册者占用，邮箱匹配绝不能授权。
//   - 不信任 user_metadata / 客户端参数 / 请求里的邮箱或角色。
//   - fail-closed：未配置 ADMIN_USER_IDS / 未登录 / 不在白名单 / 读取会话失败 / 鉴权关闭 —— 一律拒绝。

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

type MockUser = {
  id: string;
  email?: string | null;
  user_metadata?: Record<string, unknown>;
  app_metadata?: Record<string, unknown>;
};

const h = vi.hoisted(() => ({
  /** 当前会话用户（null = 未登录） */
  user: null as MockUser | null,
  /** getUser 返回的错误（会话失效 / 用户已删除） */
  userError: null as { message: string } | null,
  /** getUser 抛异常（鉴权服务不可用） */
  throwOnGetUser: false,
  /** createServer 抛异常 */
  throwOnClient: false,
  /** 账号系统是否启用（演示模式为 false） */
  authEnabled: true,
  /** createServer 调用次数（用于断言"未配置时根本不读会话"） */
  serverCalls: 0,
}));

vi.mock("@/lib/auth-config", () => ({
  get isAuthEnabled() {
    return h.authEnabled;
  },
}));

vi.mock("@/lib/supabase/server", () => ({
  createServer: async () => {
    if (h.throwOnClient) throw new Error("supabase client unavailable");
    h.serverCalls++;
    return {
      auth: {
        getUser: async () => {
          if (h.throwOnGetUser) throw new Error("auth service unreachable");
          return { data: { user: h.userError ? null : h.user }, error: h.userError };
        },
      },
    };
  },
}));

import {
  ADMIN_USER_IDS_ENV,
  checkAdmin,
  getAdminUserIds,
  getCurrentIdentity,
  hasCronSecret,
  isAdminConfigured,
  isAdminUserId,
} from "./auth";

const ORIG_ENV = { ...process.env };

const ADMIN_ID = "11111111-1111-4111-8111-111111111111";
const OTHER_ADMIN_ID = "22222222-2222-4222-8222-222222222222";
const NORMAL_ID = "33333333-3333-4333-8333-333333333333";

beforeEach(() => {
  h.user = null;
  h.userError = null;
  h.throwOnGetUser = false;
  h.throwOnClient = false;
  h.authEnabled = true;
  h.serverCalls = 0;
  delete process.env[ADMIN_USER_IDS_ENV];
  delete process.env.ADMIN_EMAILS;
  delete process.env.CRON_SECRET;
});

afterEach(() => {
  process.env = { ...ORIG_ENV };
});

describe("getAdminUserIds：解析 Auth User ID 白名单", () => {
  it("去空白、转小写、去重、丢空项", () => {
    expect(
      getAdminUserIds(` ${ADMIN_ID} , ${OTHER_ADMIN_ID} ,, ${ADMIN_ID.toUpperCase()} `)
    ).toEqual([ADMIN_ID, OTHER_ADMIN_ID]);
  });

  it("未配置 / 空串 / 只有分隔符 → 空数组", () => {
    expect(getAdminUserIds(undefined)).toEqual([]);
    expect(getAdminUserIds("")).toEqual([]);
    expect(getAdminUserIds(" , , ")).toEqual([]);
  });

  it("只接受 UUID 形态条目：误填的邮箱 / 片段被忽略（不会变成白名单）", () => {
    expect(getAdminUserIds("boss@seeo.asia")).toEqual([]);
    expect(getAdminUserIds(`boss@seeo.asia, ${ADMIN_ID}, ops, ${OTHER_ADMIN_ID}###`)).toEqual([
      ADMIN_ID,
    ]);
    expect(isAdminConfigured("boss@seeo.asia")).toBe(false);
    expect(isAdminUserId("boss@seeo.asia", "boss@seeo.asia")).toBe(false);
  });
});

describe("isAdminConfigured：白名单是否生效", () => {
  it("空 → false（/admin 完全关闭）", () => {
    expect(isAdminConfigured("")).toBe(false);
    expect(isAdminConfigured("   ,  ")).toBe(false);
    expect(isAdminConfigured(undefined)).toBe(false);
  });

  it("有值 → true", () => {
    expect(isAdminConfigured(ADMIN_ID)).toBe(true);
  });

  it("默认读取 process.env.ADMIN_USER_IDS（不读 ADMIN_EMAILS）", () => {
    process.env.ADMIN_EMAILS = "boss@seeo.asia";
    expect(isAdminConfigured()).toBe(false);
    process.env[ADMIN_USER_IDS_ENV] = ADMIN_ID;
    expect(isAdminConfigured()).toBe(true);
  });
});

describe("isAdminUserId：大小写不敏感的成员判断", () => {
  const LIST = `${ADMIN_ID}, ${OTHER_ADMIN_ID}`;

  it("命中（含大小写/空白差异）", () => {
    expect(isAdminUserId(ADMIN_ID, LIST)).toBe(true);
    expect(isAdminUserId(ADMIN_ID.toUpperCase(), LIST)).toBe(true);
    expect(isAdminUserId(`  ${OTHER_ADMIN_ID}  `, LIST)).toBe(true);
  });

  it("未命中 / 空值 / 白名单为空 → false", () => {
    expect(isAdminUserId(NORMAL_ID, LIST)).toBe(false);
    expect(isAdminUserId("", LIST)).toBe(false);
    expect(isAdminUserId(null, LIST)).toBe(false);
    expect(isAdminUserId(undefined, LIST)).toBe(false);
    expect(isAdminUserId(ADMIN_ID, "")).toBe(false);
  });

  it("不做子串/前缀/后缀匹配（防 ID 片段绕过）", () => {
    expect(isAdminUserId(ADMIN_ID.slice(0, 8), LIST)).toBe(false);
    expect(isAdminUserId(`${ADMIN_ID}x`, LIST)).toBe(false);
    expect(isAdminUserId(`x${ADMIN_ID}`, LIST)).toBe(false);
  });

  it("邮箱字符串即使与白名单值相同也不被接受（必须是 UUID 形态的 Auth User ID）", () => {
    expect(isAdminUserId("boss@seeo.asia", "boss@seeo.asia")).toBe(false);
    expect(isAdminUserId("boss@seeo.asia", ADMIN_ID)).toBe(false);
  });
});

describe("getCurrentIdentity：服务端 Auth 会话读取", () => {
  it("已登录 → 返回 userId + email", async () => {
    h.user = { id: ADMIN_ID, email: "owner@seeo.asia" };
    expect(await getCurrentIdentity()).toEqual({ userId: ADMIN_ID, email: "owner@seeo.asia" });
  });

  it("用户没有 email 但 Auth User ID 在白名单 → 仍可返回身份（授权只看 userId）", async () => {
    h.user = { id: ADMIN_ID, email: null };
    expect(await getCurrentIdentity()).toEqual({ userId: ADMIN_ID, email: ADMIN_ID });
  });

  it("未登录 → null", async () => {
    expect(await getCurrentIdentity()).toBeNull();
  });

  it("getUser 返回错误（会话失效）→ null", async () => {
    h.userError = { message: "invalid JWT" };
    h.user = { id: ADMIN_ID, email: "owner@seeo.asia" };
    expect(await getCurrentIdentity()).toBeNull();
  });

  it("getUser 抛异常（鉴权服务不可用）→ null，不抛给调用方", async () => {
    h.throwOnGetUser = true;
    expect(await getCurrentIdentity()).toBeNull();
  });

  it("createServer 抛异常 → null", async () => {
    h.throwOnClient = true;
    expect(await getCurrentIdentity()).toBeNull();
  });

  it("账号系统关闭（演示模式）→ null，且不读会话", async () => {
    h.authEnabled = false;
    h.user = { id: ADMIN_ID, email: "owner@seeo.asia" };
    expect(await getCurrentIdentity()).toBeNull();
    expect(h.serverCalls).toBe(0);
  });
});

describe("checkAdmin：统一的 owner 校验（fail-closed）", () => {
  it("ADMIN_USER_IDS 未配置 → 503，且不读会话", async () => {
    const res = await checkAdmin();
    expect(res.ok).toBe(false);
    if (res.ok) throw new Error("unreachable");
    expect(res.status).toBe(503);
    expect(res.code).toBe("ADMIN_NOT_CONFIGURED");
    expect(res.error).toContain("ADMIN_USER_IDS");
    expect(h.serverCalls).toBe(0);
  });

  it("只配置旧的 ADMIN_EMAILS（无 ADMIN_USER_IDS）→ 503，不能启用后台", async () => {
    process.env.ADMIN_EMAILS = "owner@seeo.asia";
    h.user = { id: ADMIN_ID, email: "owner@seeo.asia" };
    const res = await checkAdmin();
    expect(res.ok).toBe(false);
    if (res.ok) throw new Error("unreachable");
    expect(res.status).toBe(503);
    expect(res.code).toBe("ADMIN_NOT_CONFIGURED");
    expect(h.serverCalls).toBe(0);
  });

  it("已配置但未登录 → 401 AUTH_REQUIRED", async () => {
    process.env[ADMIN_USER_IDS_ENV] = ADMIN_ID;
    const res = await checkAdmin();
    expect(res.ok).toBe(false);
    if (res.ok) throw new Error("unreachable");
    expect(res.status).toBe(401);
    expect(res.code).toBe("AUTH_REQUIRED");
  });

  it("已登录普通用户（User ID 不在白名单）→ 403 NOT_AN_ADMIN", async () => {
    process.env[ADMIN_USER_IDS_ENV] = ADMIN_ID;
    h.user = { id: NORMAL_ID, email: "customer@example.com" };
    const res = await checkAdmin();
    expect(res.ok).toBe(false);
    if (res.ok) throw new Error("unreachable");
    expect(res.status).toBe(403);
    expect(res.code).toBe("NOT_AN_ADMIN");
  });

  it("伪造管理员邮箱（注册成旧 ADMIN_EMAILS 的邮箱）→ 仍 403，绝不按邮箱放行", async () => {
    process.env[ADMIN_USER_IDS_ENV] = ADMIN_ID;
    process.env.ADMIN_EMAILS = "boss@seeo.asia";
    h.user = { id: NORMAL_ID, email: "boss@seeo.asia" };
    const res = await checkAdmin();
    expect(res.ok).toBe(false);
    if (res.ok) throw new Error("unreachable");
    expect(res.status).toBe(403);
    expect(res.code).toBe("NOT_AN_ADMIN");
  });

  it("伪造 user_metadata.role=admin / app_metadata 自声明 → 仍 403", async () => {
    process.env[ADMIN_USER_IDS_ENV] = ADMIN_ID;
    h.user = {
      id: NORMAL_ID,
      email: "attacker@example.com",
      user_metadata: { role: "admin", is_admin: true, sub: ADMIN_ID },
      app_metadata: { role: "owner", admin: true },
    };
    const res = await checkAdmin();
    expect(res.ok).toBe(false);
    if (res.ok) throw new Error("unreachable");
    expect(res.status).toBe(403);
    expect(res.code).toBe("NOT_AN_ADMIN");
  });

  it("请求参数/外层参数无法影响授权（checkAdmin 不接收任何输入）", async () => {
    process.env[ADMIN_USER_IDS_ENV] = ADMIN_ID;
    h.user = { id: NORMAL_ID, email: "customer@example.com" };
    const res = await checkAdmin();
    expect(res.ok).toBe(false);
    expect(h.serverCalls).toBe(1);
  });

  it("白名单成员 → ok:true 且带上身份", async () => {
    process.env[ADMIN_USER_IDS_ENV] = `${ADMIN_ID},${OTHER_ADMIN_ID}`;
    h.user = { id: ADMIN_ID, email: "Owner@SeeO.Asia" };
    const res = await checkAdmin();
    expect(res).toEqual({
      ok: true,
      identity: { userId: ADMIN_ID, email: "Owner@SeeO.Asia" },
    });
  });

  it("白名单大小写差异仍命中（UUID 归一化）", async () => {
    process.env[ADMIN_USER_IDS_ENV] = ADMIN_ID.toUpperCase();
    h.user = { id: ADMIN_ID, email: "owner@seeo.asia" };
    const res = await checkAdmin();
    expect(res.ok).toBe(true);
  });

  it("管理员身份查询失败（getUser 报错）→ 401，不降级", async () => {
    process.env[ADMIN_USER_IDS_ENV] = ADMIN_ID;
    h.user = { id: ADMIN_ID, email: "owner@seeo.asia" };
    h.userError = { message: "session expired" };
    const res = await checkAdmin();
    expect(res.ok).toBe(false);
    if (res.ok) throw new Error("unreachable");
    expect(res.status).toBe(401);
    expect(res.code).toBe("AUTH_REQUIRED");
  });

  it("管理员身份查询抛异常 → 401，不降级", async () => {
    process.env[ADMIN_USER_IDS_ENV] = ADMIN_ID;
    h.throwOnGetUser = true;
    const res = await checkAdmin();
    expect(res.ok).toBe(false);
    if (res.ok) throw new Error("unreachable");
    expect(res.status).toBe(401);
  });

  it("Session 失效（getUser 返回 null + error）→ 401", async () => {
    process.env[ADMIN_USER_IDS_ENV] = ADMIN_ID;
    h.user = null;
    h.userError = { message: "user not found" };
    const res = await checkAdmin();
    expect(res.ok).toBe(false);
    if (res.ok) throw new Error("unreachable");
    expect(res.status).toBe(401);
    expect(res.code).toBe("AUTH_REQUIRED");
  });

  it("用户被删除后权限失效（会话仍指向旧 ID 但 getUser 返回 null）→ 401", async () => {
    process.env[ADMIN_USER_IDS_ENV] = ADMIN_ID;
    h.user = null;
    const res = await checkAdmin();
    expect(res.ok).toBe(false);
    if (res.ok) throw new Error("unreachable");
    expect(res.status).toBe(401);
  });

  it("账户切换后的权限隔离：管理员退出后普通用户登录 → 403；原管理员 ID 不再复用", async () => {
    process.env[ADMIN_USER_IDS_ENV] = ADMIN_ID;
    h.user = { id: ADMIN_ID, email: "owner@seeo.asia" };
    expect((await checkAdmin()).ok).toBe(true);
    // 同一浏览器切换为普通用户
    h.user = { id: NORMAL_ID, email: "customer@example.com" };
    const res = await checkAdmin();
    expect(res.ok).toBe(false);
    if (res.ok) throw new Error("unreachable");
    expect(res.status).toBe(403);
  });

  it("账号系统关闭 + 已配置白名单 → 仍然拒绝（演示模式不得放开 admin）", async () => {
    process.env[ADMIN_USER_IDS_ENV] = ADMIN_ID;
    h.authEnabled = false;
    h.user = { id: ADMIN_ID, email: "owner@seeo.asia" };
    const res = await checkAdmin();
    expect(res.ok).toBe(false);
    if (res.ok) throw new Error("unreachable");
    expect(res.status).toBe(401);
    expect(h.serverCalls).toBe(0);
  });
});

describe("hasCronSecret：运维/Cron 用的 Bearer 校验", () => {
  const req = (auth?: string) =>
    new Request("https://www.seeo.asia/api/admin/sync/gsc", {
      method: "POST",
      headers: auth ? { authorization: auth } : {},
    });

  it("未配置 CRON_SECRET → 恒 false（不能拿空值当通行证）", () => {
    expect(hasCronSecret(req("Bearer "), undefined)).toBe(false);
    expect(hasCronSecret(req("Bearer anything"), "")).toBe(false);
  });

  it("匹配的 Bearer → true", () => {
    expect(hasCronSecret(req("Bearer s3cr3t"), "s3cr3t")).toBe(true);
  });

  it("错误 scheme / 大小写不匹配 / 缺头 → false", () => {
    expect(hasCronSecret(req("s3cr3t"), "s3cr3t")).toBe(false);
    expect(hasCronSecret(req("bearer s3cr3t"), "s3cr3t")).toBe(false);
    expect(hasCronSecret(req("Bearer S3CR3T"), "s3cr3t")).toBe(false);
    expect(hasCronSecret(req(), "s3cr3t")).toBe(false);
  });

  it("默认读 process.env.CRON_SECRET", () => {
    process.env.CRON_SECRET = "env-secret";
    expect(hasCronSecret(req("Bearer env-secret"))).toBe(true);
  });
});

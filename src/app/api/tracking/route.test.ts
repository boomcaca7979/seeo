// ===== /api/tracking GET 的域名范围（报表中心按项目生成周报/排名报告）=====
// 该 GET 原先完全忽略查询参数，只能返回账号级全量列表；
// 报表生成因此会把别的项目的关键词算进当前项目。
// 现在：?domain=<域名> → 走 listTrackedKeywords(userId, domain)（SQL 层按 (user_id, domain) 过滤）；
// 不带或为空 → 保持账号级全量，老调用方行为不变。usage / limit 字段语义不受影响。

import { describe, it, expect, vi, beforeEach } from "vitest";

const K = (id: number, keyword: string, domain: string) => ({
  id,
  keyword,
  location: "美国",
  device: "PC" as const,
  domain,
  created_at: "2026-10-01 09:00:00",
  last_refreshed_at: null,
  todayPosition: null,
  yesterdayPosition: null,
  change: null,
  matchedUrl: null,
  groups: [],
});

const ALL = [K(1, "a one", "acme.test"), K(2, "a two", "acme.test"), K(3, "b one", "other.test")];

const listTrackedKeywords = vi.fn();
const getTrackedKeywordById = vi.fn();
const updateTrackedKeyword = vi.fn();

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
    plan: "pro",
    subscriptionStatus: "active",
    limits: { max_tracked_keywords: 50 },
    error: undefined,
  })),
}));

vi.mock("@/lib/db", () => ({
  listTrackedKeywords: (...args: unknown[]) => listTrackedKeywords(...args),
  getTrackedKeywordById: (...args: unknown[]) => getTrackedKeywordById(...args),
  updateTrackedKeyword: (...args: unknown[]) => updateTrackedKeyword(...args),
}));

vi.mock("@/lib/seo/cache", () => ({
  peekUsage: vi.fn(async () => ({ used: 3, limit: 100, month: "2026-10" })),
}));

import { GET, PATCH } from "./route";

function mockRowsByDomain() {
  listTrackedKeywords.mockImplementation(async (_userId: string, domain?: string) =>
    domain ? ALL.filter((k) => k.domain === domain) : ALL
  );
}

const get = (qs: string) => GET(new Request(`https://seeo.test/api/tracking${qs}`));

beforeEach(() => {
  listTrackedKeywords.mockReset();
  getTrackedKeywordById.mockReset();
  updateTrackedKeyword.mockReset();
  mockRowsByDomain();
});

describe("GET /api/tracking 的域名过滤", () => {
  it("带 domain 时按 (user_id, domain) 过滤，只返回该项目关键词", async () => {
    const res = await get("?domain=acme.test");
    const json = await res.json();
    expect(listTrackedKeywords).toHaveBeenCalledWith("turso-user-1", "acme.test");
    expect(json.data.map((k: { keyword: string }) => k.keyword)).toEqual(["a one", "a two"]);
  });

  it("URL 编码的域名照常命中", async () => {
    const res = await get(`?domain=${encodeURIComponent("www.toolstep.top")}`);
    await res.json();
    expect(listTrackedKeywords).toHaveBeenCalledWith("turso-user-1", "www.toolstep.top");
  });

  it("不带 domain 仍是账号级全量（老调用方行为不变）", async () => {
    const res = await get("");
    const json = await res.json();
    expect(listTrackedKeywords).toHaveBeenCalledWith("turso-user-1", undefined);
    expect(json.data).toHaveLength(3);
  });

  it("空串与纯空白域名等同于不过滤，不会查出一个空项目", async () => {
    await get("?domain=");
    expect(listTrackedKeywords).toHaveBeenLastCalledWith("turso-user-1", undefined);
    await get("?domain=%20%20");
    expect(listTrackedKeywords).toHaveBeenLastCalledWith("turso-user-1", undefined);
  });

  it("响应仍带 usage 与 limit 字段，分页额度语义未被改动", async () => {
    const json = await (await get("?domain=acme.test")).json();
    expect(json.usage).toEqual({ used: 3, limit: 100, month: "2026-10" });
    expect(json.limit).toBe(50);
  });

  it("该项目没有关键词时返回空数组，而不是回落到全量", async () => {
    const json = await (await get("?domain=nothing.test")).json();
    expect(json.data).toEqual([]);
  });
});


// ===== PATCH /api/tracking：关键词编辑 =====
const ROW = {
  id: 5,
  keyword: "old keyword",
  location: "中国",
  device: "PC" as const,
  domain: "acme.test",
  created_at: "2026-10-01 09:00:00",
  last_refreshed_at: null,
};

function patchReq(qs: string, body: unknown) {
  return PATCH(
    new Request(`https://seeo.test/api/tracking${qs}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    })
  );
}

describe("PATCH /api/tracking 关键词编辑", () => {
  beforeEach(() => {
    getTrackedKeywordById.mockImplementation(async (userId: string, id: number) =>
      userId === "turso-user-1" && id === 5 ? { ...ROW } : null
    );
    updateTrackedKeyword.mockImplementation(async (_userId: string, _id: number, patch: Record<string, unknown>) => ({
      ...ROW,
      ...patch,
    }));
  });

  it("正常修改 keyword/location/device：使用 tursoUserId 且忽略伪造 user_id/tursoUserId", async () => {
    const res = await patchReq("?id=5", {
      keyword: "  new keyword  ",
      location: "美国",
      device: "移动端",
      user_id: "victim-auth-id",
      tursoUserId: "victim-turso-id",
    });
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.data).toMatchObject({ id: 5, keyword: "new keyword", location: "美国", device: "移动端" });
    expect(updateTrackedKeyword).toHaveBeenCalledWith("turso-user-1", 5, {
      keyword: "new keyword",
      location: "美国",
      device: "移动端",
    });
    expect(getTrackedKeywordById).toHaveBeenCalledWith("turso-user-1", 5);
  });

  it("非法 id / 非法 JSON / 非对象 body → 400", async () => {
    expect((await patchReq("?id=abc", { keyword: "x" })).status).toBe(400);
    expect((await patchReq("?id=0", { keyword: "x" })).status).toBe(400);
    expect((await patchReq("", { keyword: "x" })).status).toBe(400);
    const badJson = await PATCH(new Request("https://seeo.test/api/tracking?id=5", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: "{bad" }));
    expect(badJson.status).toBe(400);
    const arr = await PATCH(new Request("https://seeo.test/api/tracking?id=5", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: "[]" }));
    expect(arr.status).toBe(400);
    expect(updateTrackedKeyword).not.toHaveBeenCalled();
  });

  it("空关键词 / 超长关键词 → 400，不触库", async () => {
    const empty = await patchReq("?id=5", { keyword: "   " });
    expect(empty.status).toBe(400);
    expect((await empty.json()).code).toBe("KEYWORD_REQUIRED");
    const tooLong = await patchReq("?id=5", { keyword: "k".repeat(201) });
    expect(tooLong.status).toBe(400);
    expect((await tooLong.json()).code).toBe("KEYWORD_TOO_LONG");
    expect(updateTrackedKeyword).not.toHaveBeenCalled();
  });

  it("非法 device / 空 location → 400", async () => {
    const dev = await patchReq("?id=5", { device: "Tablet" });
    expect(dev.status).toBe(400);
    expect((await dev.json()).code).toBe("INVALID_DEVICE");
    const loc = await patchReq("?id=5", { location: " " });
    expect(loc.status).toBe(400);
    expect((await loc.json()).code).toBe("INVALID_LOCATION");
    expect(updateTrackedKeyword).not.toHaveBeenCalled();
  });

  it("修改所属域名 → 400 DOMAIN_IMMUTABLE；相同域名允许", async () => {
    const diff = await patchReq("?id=5", { keyword: "x", domain: "other.test" });
    expect(diff.status).toBe(400);
    expect((await diff.json()).code).toBe("DOMAIN_IMMUTABLE");
    expect(updateTrackedKeyword).not.toHaveBeenCalled();
    const same = await patchReq("?id=5", { keyword: "x", domain: "acme.test" });
    expect(same.status).toBe(200);
  });

  it("没有任何可编辑字段（仅伪造身份字段）→ 400 NO_CHANGES", async () => {
    const res = await patchReq("?id=5", { user_id: "other", tursoUserId: "other" });
    expect(res.status).toBe(400);
    expect((await res.json()).code).toBe("NO_CHANGES");
    expect(updateTrackedKeyword).not.toHaveBeenCalled();
  });

  it("关键词不存在或不属于当前用户（含跨用户）→ 404，不更新", async () => {
    getTrackedKeywordById.mockResolvedValue(null);
    const res = await patchReq("?id=5", { keyword: "hacked" });
    expect(res.status).toBe(404);
    expect((await res.json()).code).toBe("KEYWORD_NOT_FOUND");
    expect(updateTrackedKeyword).not.toHaveBeenCalled();
  });

  it("并发竞争更新返回 null → 404", async () => {
    updateTrackedKeyword.mockResolvedValue(null);
    const res = await patchReq("?id=5", { keyword: "x" });
    expect(res.status).toBe(404);
  });

  it("唯一约束冲突（重复关键词）→ 400 KEYWORD_DUPLICATE", async () => {
    updateTrackedKeyword.mockRejectedValue(new Error("SQLITE_CONSTRAINT: UNIQUE constraint failed: tracked_keywords.user_id"));
    const res = await patchReq("?id=5", { keyword: "dup" });
    expect(res.status).toBe(400);
    expect((await res.json()).code).toBe("KEYWORD_DUPLICATE");
  });
});

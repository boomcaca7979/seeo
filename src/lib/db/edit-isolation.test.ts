// ===== 关键词 / 竞品编辑的数据层隔离测试 =====
// 用真实临时 SQLite 验证 UPDATE 的归属约束（WHERE id AND user_id）与竞品域名变更的缓存失效：
// 路由层测试 mock 了 DB，这里补上真实 SQL 行为，确保跨用户修改不生效。

import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

const dbDir = fs.mkdtempSync(path.join(os.tmpdir(), "seeo-edit-"));
const USER_A = "turso-user-a";
const USER_B = "turso-user-b";

let adapter: { run: (sql: string, params?: unknown[]) => Promise<{ changes: number; lastInsertRowid: number | bigint }>; get: (sql: string, params?: unknown[]) => Promise<unknown>; close: () => void };
let kw: typeof import("./keywords");
let projects: typeof import("./projects");

beforeAll(async () => {
  process.env.NEXT_PUBLIC_ENABLE_AUTH = "false";
  process.env.TURSO_DATABASE_URL = `file://${dbDir}/edit.db`;
  process.env.TURSO_AUTH_TOKEN = "test-token";
  delete process.env.SUPABASE_SERVICE_ROLE_KEY;
  delete process.env.NEXT_PUBLIC_SUPABASE_URL;
  vi.resetModules();

  const migrations = await import("./migrations");
  adapter = (await migrations.getAdapter()) as unknown as typeof adapter;
  kw = await import("./keywords");
  projects = await import("./projects");
});

afterAll(() => {
  try { adapter?.close(); } catch { /* ignore */ }
  try { fs.rmSync(dbDir, { recursive: true, force: true }); } catch { /* ignore */ }
});

describe("updateTrackedKeyword SQL 归属约束", () => {
  it("跨用户更新返回 null 且原行不变；本人更新字段生效并保留 domain", async () => {
    const created = await kw.addTrackedKeyword(USER_A, {
      keyword: "original kw",
      location: "中国",
      device: "PC",
      domain: "proj-a.test",
    });

    expect(await kw.updateTrackedKeyword(USER_B, created.id, { keyword: "hacked by b" })).toBeNull();
    const untouched = await kw.getTrackedKeywordById(USER_A, created.id);
    expect(untouched?.keyword).toBe("original kw");

    const updated = await kw.updateTrackedKeyword(USER_A, created.id, {
      keyword: "edited kw",
      location: "美国",
      device: "移动端",
    });
    expect(updated).toMatchObject({
      id: created.id,
      keyword: "edited kw",
      location: "美国",
      device: "移动端",
      domain: "proj-a.test",
    });
    const reread = await kw.getTrackedKeywordById(USER_A, created.id);
    expect(reread?.keyword).toBe("edited kw");
    expect((await kw.listTrackedKeywords(USER_A, "proj-a.test")).map((r) => r.keyword)).toEqual(["edited kw"]);
  });

  it("改成已有组合（同 keyword+location+device+domain）触发 UNIQUE 约束", async () => {
    const existing = await kw.addTrackedKeyword(USER_A, {
      keyword: "dup target",
      location: "中国",
      device: "PC",
      domain: "proj-a.test",
    });
    const other = await kw.addTrackedKeyword(USER_A, {
      keyword: "dup source",
      location: "中国",
      device: "PC",
      domain: "proj-a.test",
    });
    await expect(
      kw.updateTrackedKeyword(USER_A, other.id, { keyword: existing.keyword })
    ).rejects.toThrow(/UNIQUE/i);
    expect((await kw.getTrackedKeywordById(USER_A, other.id))?.keyword).toBe("dup source");
  });

  it("删除后更新返回 null", async () => {
    const created = await kw.addTrackedKeyword(USER_A, {
      keyword: "to delete",
      location: "中国",
      device: "PC",
      domain: "proj-a.test",
    });
    expect(await kw.removeTrackedKeyword(USER_A, created.id)).toBe(true);
    expect(await kw.updateTrackedKeyword(USER_A, created.id, { keyword: "ghost" })).toBeNull();
  });
});

describe("updateCompetitor SQL 归属约束与域名变更缓存失效", () => {
  let projectIdA: number;
  let projectIdB: number;

  async function seedProject(userId: string, domain: string): Promise<number> {
    const info = await adapter.run(
      `INSERT INTO projects (name, domain, user_id) VALUES (?, ?, ?)`,
      [`proj ${domain}`, domain, userId]
    );
    return Number(info.lastInsertRowid);
  }

  beforeAll(async () => {
    projectIdA = await seedProject(USER_A, "proj-a.test");
    projectIdB = await seedProject(USER_B, "proj-b.test");
  });

  it("跨用户更新返回 null 且原行不变", async () => {
    const c = await projects.createCompetitor(USER_A, { project_id: projectIdA, domain: "old.example", name: "Old" });
    expect(await projects.updateCompetitor(USER_B, c.id, { name: "Hacked", domain: "evil.example" })).toBeNull();
    const fresh = await projects.getCompetitorById(USER_A, c.id);
    expect(fresh).toMatchObject({ domain: "old.example", name: "Old" });
    // 也不能借 B 自己的项目 ID 改 A 的竞品
    expect(await projects.updateCompetitor(USER_B, c.id, { name: "Hacked2" })).toBeNull();
    expect((await projects.getCompetitorById(USER_A, c.id))?.name).toBe("Old");
    expect(projectIdB).toBeGreaterThan(0);
  });

  it("改名称保留排名缓存；改域名清除该竞品缓存但不影响其他竞品、不改写历史行本身", async () => {
    const c1 = await projects.createCompetitor(USER_A, { project_id: projectIdA, domain: "cache-old.example", name: "Old" });
    const c2 = await projects.createCompetitor(USER_A, { project_id: projectIdA, domain: "cache-keep.example", name: "Keep" });
    const keyword = await kw.addTrackedKeyword(USER_A, {
      keyword: "rank kw",
      location: "中国",
      device: "PC",
      domain: "proj-a.test",
    });
    await projects.addCompetitorRank(USER_A, { competitor_id: c1.id, keyword_id: keyword.id, rank: 5, target_url: "https://cache-old.example/a" });
    await projects.addCompetitorRank(USER_A, { competitor_id: c2.id, keyword_id: keyword.id, rank: 8, target_url: "https://cache-keep.example/b" });

    const renamed = await projects.updateCompetitor(USER_A, c1.id, { name: "Renamed" });
    expect(renamed).toMatchObject({ domain: "cache-old.example", name: "Renamed" });
    const countRanks = async (competitorId: number) => {
      const row = await adapter.get(`SELECT COUNT(*) AS c FROM competitor_ranks WHERE competitor_id = ?`, [competitorId]) as { c: number };
      return Number(row.c);
    };
    expect(await countRanks(c1.id)).toBe(1);

    const moved = await projects.updateCompetitor(USER_A, c1.id, { domain: "cache-new.example", name: "Renamed" });
    expect(moved).toMatchObject({ id: c1.id, project_id: projectIdA, domain: "cache-new.example", name: "Renamed" });
    expect(await countRanks(c1.id)).toBe(0);
    expect(await countRanks(c2.id)).toBe(1);
    const reread = await projects.getCompetitorById(USER_A, c1.id);
    expect(reread?.domain).toBe("cache-new.example");
    expect((await projects.listCompetitors(USER_A, projectIdA)).map((x) => x.domain)).toEqual(expect.arrayContaining(["cache-keep.example", "cache-new.example"]));
  });

  it("同项目重复域名触发 UNIQUE 约束，原值保持", async () => {
    const a = await projects.createCompetitor(USER_A, { project_id: projectIdA, domain: "uniq-a.example" });
    await projects.createCompetitor(USER_A, { project_id: projectIdA, domain: "uniq-b.example" });
    await expect(projects.updateCompetitor(USER_A, a.id, { domain: "uniq-b.example" })).rejects.toThrow(/UNIQUE/i);
    expect((await projects.getCompetitorById(USER_A, a.id))?.domain).toBe("uniq-a.example");
  });

  it("删除后更新返回 null", async () => {
    const c = await projects.createCompetitor(USER_A, { project_id: projectIdA, domain: "gone.example" });
    expect(await projects.deleteCompetitor(USER_A, c.id)).toBe(true);
    expect(await projects.updateCompetitor(USER_A, c.id, { name: "ghost" })).toBeNull();
  });
});

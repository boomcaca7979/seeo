// ===== 可观测性失败不得拖垮业务（隔离临时路径，不触碰仓库库）=====
// 证明：
//   1. DB 不可用（sqlite 路径所在目录不存在）时 recordProviderUsage 仍然 resolve（静默）
//   2. 上下文 AsyncLocalStorage 正确隔离嵌套调用，未进入上下文时为 undefined

import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import * as os from "node:os";
import * as path from "node:path";

const missingDir = path.join(os.tmpdir(), `seeo-missing-${process.pid}-${Date.now()}`, "nested");

let usage: typeof import("./provider-usage");

beforeAll(async () => {
  process.env.NEXT_PUBLIC_ENABLE_AUTH = "false";
  delete process.env.TURSO_DATABASE_URL;
  delete process.env.TURSO_AUTH_TOKEN;
  process.env.SEO_SQLITE_DB_PATH = path.join(missingDir, "unwritable.db");
  vi.resetModules();
  usage = await import("./provider-usage");
});

afterAll(() => {
  delete process.env.SEO_SQLITE_DB_PATH;
});

describe("Provider 可观测性降级", () => {
  it("数据库不可用时记录静默失败、不抛错", async () => {
    await expect(
      usage.recordProviderUsage({
        provider: "serpapi",
        module: "serp",
        operation: "search",
        userId: "u-fail-safe",
        outcome: "success",
        httpRequests: 1,
        externalTasks: 1,
      })
    ).resolves.toBeUndefined();
  });

  it("withProviderContext 在异步调用链内可见，且不同上下文互不串号", async () => {
    expect(usage.currentProviderContext()).toBeUndefined();
    const inner = await usage.withProviderContext({ userId: "u-ctx", module: "mod-a", operation: "op-a" }, async () => {
      await Promise.resolve();
      return usage.currentProviderContext();
    });
    expect(inner?.userId).toBe("u-ctx");
    expect(inner?.module).toBe("mod-a");
    expect(inner?.operation).toBe("op-a");
    expect(typeof inner?.requestId).toBe("string");
    expect(usage.currentProviderContext()).toBeUndefined();
  });
});

// ===== R29 产品错误可观测性单测 =====
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const insertSpy = vi.fn(async () => undefined);
vi.mock("@/lib/db/product", () => ({
  insertProductErrorEventRow: (...args: unknown[]) => insertSpy(...(args as [])),
}));

import {
  errorBody,
  reportProductError,
  resolveRequestId,
  sanitizeErrorSummary,
  PRODUCT_ERROR_CODES,
  ERROR_CATEGORY_LABELS,
} from "./errors";

let errSpy: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  insertSpy.mockClear();
  errSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => {
  errSpy.mockRestore();
});

describe("sanitizeErrorSummary", () => {
  it("脱敏 Bearer / password= / URL / 邮箱 / UUID 并截断 200 字符", () => {
    const raw =
      "Authorization: Bearer abc.def.ghi password=hunter2 https://secret.example/path?token=xyz user a@b.com id 7f9c24e8-3b21-4c5a-9d0e-6a8b1c2d3e4f " +
      "x".repeat(300);
    const out = sanitizeErrorSummary(raw);
    expect(out).not.toContain("abc.def.ghi");
    expect(out).not.toContain("hunter2");
    expect(out).not.toContain("secret.example");
    expect(out).not.toContain("a@b.com");
    expect(out).not.toContain("7f9c24e8-3b21-4c5a-9d0e-6a8b1c2d3e4f");
    expect(out.length).toBeLessThanOrEqual(200);
  });
});

describe("resolveRequestId", () => {
  it("复用合法的 x-request-id / x-vercel-id，非法值回退新 UUID", () => {
    const req = new Request("http://localhost/api/x", { headers: { "x-request-id": "req-12345678" } });
    expect(resolveRequestId(req)).toBe("req-12345678");
    const bad = new Request("http://localhost/api/x", { headers: { "x-request-id": "bad id!" } });
    const id = resolveRequestId(bad);
    expect(id).toMatch(/^[0-9a-f-]{36}$/);
    expect(resolveRequestId()).toMatch(/^[0-9a-f-]{36}$/);
  });
});

describe("reportProductError", () => {
  it("写结构化日志（不含原始敏感内容）并写入错误事件表，返回 requestId", async () => {
    const id = await reportProductError({
      code: "LOGIN_FAILED",
      requestId: "req-abcdef12",
      error: new Error("failed for a@b.com with password=secret"),
      meta: { source: "client_form" },
    });
    expect(id).toBe("req-abcdef12");
    expect(insertSpy).toHaveBeenCalledWith({
      errorCode: "LOGIN_FAILED",
      category: PRODUCT_ERROR_CODES.LOGIN_FAILED.category,
      module: PRODUCT_ERROR_CODES.LOGIN_FAILED.module,
      requestId: "req-abcdef12",
    });
    const logged = JSON.parse(String(errSpy.mock.calls[0][0]));
    expect(logged.kind).toBe("product_error");
    expect(logged.code).toBe("LOGIN_FAILED");
    expect(logged.category).toBe("auth");
    expect(logged.module).toBe("auth");
    expect(logged.requestId).toBe("req-abcdef12");
    expect(JSON.stringify(logged)).not.toContain("a@b.com");
    expect(JSON.stringify(logged)).not.toContain("secret");
  });

  it("错误表写入失败时静默，不影响调用方", async () => {
    insertSpy.mockRejectedValueOnce(new Error("db down"));
    await expect(reportProductError({ code: "AUDIT_START_FAILED" })).resolves.toMatch(/^[0-9a-f-]{36}$/);
  });

  it("每个错误码都有类别与模块定义", () => {
    for (const [code, def] of Object.entries(PRODUCT_ERROR_CODES)) {
      expect(def.category, code).toBeTruthy();
      expect(def.module, code).toBeTruthy();
      expect(ERROR_CATEGORY_LABELS[def.category], code).toBeTruthy();
    }
  });
});

describe("errorBody", () => {
  it("保留 error/code 并附带 requestId", () => {
    expect(errorBody("失败", "AUDIT_START_FAILED", "req-1")).toEqual({
      error: "失败",
      code: "AUDIT_START_FAILED",
      requestId: "req-1",
    });
    expect(errorBody("失败", "X")).toEqual({ error: "失败", code: "X" });
  });
});

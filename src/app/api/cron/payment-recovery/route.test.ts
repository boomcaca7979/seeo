// ===== GET /api/cron/payment-recovery 路由测试 =====
// 安全：Bearer CRON_SECRET fail-closed；只由可信 cron 触发补偿任务

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const h = vi.hoisted(() => ({ recoverMock: vi.fn() }));
vi.mock("@/lib/orders/recovery", () => ({ recoverPayments: h.recoverMock }));

import { GET } from "./route";
import * as route from "./route";

const originalSecret = process.env.CRON_SECRET;

beforeEach(() => {
  vi.clearAllMocks();
  process.env.CRON_SECRET = "cron_secret_test";
});

afterEach(() => {
  process.env.CRON_SECRET = originalSecret;
});

describe("GET /api/cron/payment-recovery", () => {
  it("缺少/错误 Bearer → 401，不执行恢复", async () => {
    const res = await GET(new Request("https://www.seeo.asia/api/cron/payment-recovery"));
    expect(res.status).toBe(401);
    const wrong = await GET(
      new Request("https://www.seeo.asia/api/cron/payment-recovery", {
        headers: { authorization: "Bearer wrong" },
      })
    );
    expect(wrong.status).toBe(401);
    expect(h.recoverMock).not.toHaveBeenCalled();
  });

  it("CRON_SECRET 未配置 → 拒绝（fail-closed）", async () => {
    delete process.env.CRON_SECRET;
    const res = await GET(
      new Request("https://www.seeo.asia/api/cron/payment-recovery", {
        headers: { authorization: "Bearer " },
      })
    );
    expect(res.status).toBe(401);
    expect(h.recoverMock).not.toHaveBeenCalled();
  });

  it("正确 Bearer → 200 并返回恢复摘要", async () => {
    const summary = {
      membership: { scanned: 1, retried: 1, recovered: 1, failed: 0, skippedExhausted: 0, locked: 0 },
      refunds: { scanned: 0, retried: 0, recovered: 0, failed: 0, skippedExhausted: 0, locked: 0 },
      pendingExpiry: {
        scanned: 0,
        expired: 0,
        skippedUnverified: 0,
        flaggedPaid: 0,
        reconciled: 0,
        needsReview: 0,
        locked: 0,
      },
    };
    h.recoverMock.mockResolvedValue(summary);
    const res = await GET(
      new Request("https://www.seeo.asia/api/cron/payment-recovery", {
        headers: { authorization: "Bearer cron_secret_test" },
      })
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as { data: typeof summary };
    expect(body.data.membership.recovered).toBe(1);
  });

  it("只导出 GET（不存在可被普通用户触发的写方法），且强制动态渲染（不被静态缓存）", () => {
    expect(Object.keys(route).sort()).toEqual(["GET", "dynamic", "runtime"]);
    expect(route.dynamic).toBe("force-dynamic");
    expect(route.runtime).toBe("nodejs");
  });

  it("Bearer 前缀匹配但 secret 不同 / 多空格 / 大小写差异 → 一律 401", async () => {
    for (const auth of [
      "Bearer cron_secret_test_extra",
      "bearer cron_secret_test",
      "Bearer  cron_secret_test",
      "Basic cron_secret_test",
    ]) {
      const res = await GET(
        new Request("https://www.seeo.asia/api/cron/payment-recovery", {
          headers: { authorization: auth },
        })
      );
      expect(res.status, auth).toBe(401);
    }
    expect(h.recoverMock).not.toHaveBeenCalled();
  });

  it("恢复任务抛异常 → 500（不伪装 200 成功）", async () => {
    h.recoverMock.mockRejectedValue(new Error("db down"));
    const res = await GET(
      new Request("https://www.seeo.asia/api/cron/payment-recovery", {
        headers: { authorization: "Bearer cron_secret_test" },
      })
    );
    expect(res.status).toBe(500);
  });
});

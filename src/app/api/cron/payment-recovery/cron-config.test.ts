// ===== vercel.json Cron 配置校验（Vercel Hobby 套餐兼容）=====
// 事实：SeeO 所在 Vercel 账号与 Team 均为 Hobby，Hobby 的 Cron 只允许「每天一次」；
// 每小时表达式（如 "15 * * * *"）会让部署直接失败。
// 因此 payment-recovery 改为每日兜底扫描（"30 0 * * *"），恢复机制不依赖每小时 Cron：
//   a) 支付结果页轮询时主动对账（/api/payment/creem/status → maybeReconcileOwnPendingOrder）
//   b) 管理员 /admin/payments 手动补开/对账
//   c) 每日 Cron 兜底

import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, it, expect } from "vitest";

interface VercelConfig {
  crons?: Array<{ path: string; schedule: string }>;
}

const config = JSON.parse(
  readFileSync(path.join(process.cwd(), "vercel.json"), "utf8")
) as VercelConfig;

/** 每日一次表达式：分 时 * * *（不允许 * 、逗号、斜杠步长） */
const DAILY_ONCE_RE = /^\d{1,2} \d{1,2} \* \* \*$/;

describe("vercel.json Cron（Hobby 兼容）", () => {
  it("payment-recovery 为每日兜底（30 0 * * *），不是每小时表达式", () => {
    const cron = (config.crons ?? []).find((c) => c.path === "/api/cron/payment-recovery");
    expect(cron).toBeTruthy();
    expect(cron!.schedule).toBe("30 0 * * *");
    expect(cron!.schedule).not.toMatch(/^\S+ \* \* \* \*$/);
  });

  it("所有 cron 表达式均为每日最多一次（Hobby 计划限制，部署不失败）", () => {
    expect(config.crons?.length).toBeGreaterThan(0);
    for (const cron of config.crons ?? []) {
      expect(cron.schedule, cron.path).toMatch(DAILY_ONCE_RE);
    }
  });

  it("cron 路径唯一且均以 /api/ 开头", () => {
    const paths = (config.crons ?? []).map((c) => c.path);
    expect(new Set(paths).size).toBe(paths.length);
    for (const p of paths) expect(p.startsWith("/api/")).toBe(true);
  });
});

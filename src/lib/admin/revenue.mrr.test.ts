import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  profiles: [] as Array<Record<string, unknown>>,
  orders: [] as Array<Record<string, unknown>>,
  available: true,
}));

vi.mock("./snapshot", () => ({
  getProfilesSnapshot: async () => ({
    available: h.available,
    rows: h.profiles,
    truncated: false,
  }),
  getOrdersSnapshot: async () => ({
    available: true,
    rows: h.orders,
    truncated: false,
  }),
}));

import { getMrr } from "./revenue";

function profile(overrides: Record<string, unknown>) {
  return {
    id: "u-generic",
    email: "u@example.invalid",
    display_name: null,
    created_at: "2026-01-01T00:00:00Z",
    plan: "free",
    subscription_status: "inactive",
    current_period_end: null,
    ...overrides,
  };
}

beforeEach(() => {
  h.available = true;
  h.profiles = [];
  h.orders = [];
});

describe("getMrr：真实付款订阅口径（R36 Owner 隔离）", () => {
  it("active pro + current_period_end IS NULL（Owner 永久授权）不计入付费用户/MRR", async () => {
    h.profiles = [
      profile({
        id: "owner-id",
        email: "boomcaca666@gmail.com",
        plan: "pro",
        subscription_status: "active",
        current_period_end: null,
      }),
    ];

    const mrr = await getMrr();

    expect(mrr.available).toBe(true);
    expect(mrr.payingUsers).toBe(0);
    expect(mrr.mrrCents).toBe(0);
    expect(mrr.byPlan.find((p) => p.plan === "pro")?.users).toBe(0);
    expect(mrr.basis).toContain("无到期日");
  });

  it("只有有到期日且未过期的 lite/pro 订阅计入；永久授权与已过期订阅均排除", async () => {
    const future = new Date(Date.now() + 15 * 86_400_000).toISOString();
    const past = new Date(Date.now() - 86_400_000).toISOString();
    h.profiles = [
      profile({ id: "owner", plan: "pro", subscription_status: "active", current_period_end: null }),
      profile({ id: "paid-lite", plan: "lite", subscription_status: "active", current_period_end: future }),
      profile({ id: "expired-pro", plan: "pro", subscription_status: "active", current_period_end: past }),
    ];

    const mrr = await getMrr();

    expect(mrr.payingUsers).toBe(1);
    expect(mrr.mrrCents).toBe(149);
    expect(mrr.byPlan).toEqual([
      { plan: "lite", users: 1, unitCents: 149, mrrCents: 149 },
      { plan: "pro", users: 0, unitCents: 449, mrrCents: 0 },
    ]);
  });
});

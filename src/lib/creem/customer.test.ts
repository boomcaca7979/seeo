// ===== Creem Customer ID 解析测试 =====
// 保证账单门户只按登录用户的 user_id 解析客户映射，且区分「确认无账户」与「查询故障」。

import { describe, it, expect, vi, beforeEach } from "vitest";

const h = vi.hoisted(() => ({
  dbGetMock: vi.fn(),
  adminSelectMock: vi.fn(),
}));

vi.mock("@/lib/db/migrations", () => ({
  getAdapter: async () => ({ get: h.dbGetMock }),
}));

vi.mock("@/lib/supabase/admin", () => ({
  getAdminClient: () => ({
    from(table: string) {
      if (table !== "orders") throw new Error(`unexpected ${table}`);
      return {
        select() {
          return {
            eq: (col: string, val: unknown) => {
              h.adminSelectMock("eq1", col, val);
              return {
                eq: (col2: string, val2: unknown) => {
                  h.adminSelectMock("eq2", col2, val2);
                  return {
                    order: () => ({
                      limit: async () => h.adminSelectMock("limit"),
                    }),
                  };
                },
              };
            },
          };
        },
      };
    },
  }),
}));

import { resolveCreemCustomerIdForUser } from "./customer";

beforeEach(() => {
  vi.clearAllMocks();
  h.adminSelectMock.mockImplementation(async (kind: string) => {
    if (kind === "limit") return { data: [], error: null };
    return undefined;
  });
});

describe("resolveCreemCustomerIdForUser", () => {
  it("优先使用本地客户快照（creem_customers.user_id）", async () => {
    h.dbGetMock.mockResolvedValue({ creem_customer_id: "cust_snapshot_1" });
    const r = await resolveCreemCustomerIdForUser("user-1");
    expect(r).toEqual({ kind: "found", customerId: "cust_snapshot_1", source: "snapshot" });
    expect(h.adminSelectMock).not.toHaveBeenCalled();
  });

  it("快照未命中 → 回退到该用户自己的 Creem 订单 param，且带 user_id 过滤", async () => {
    h.dbGetMock.mockResolvedValue(undefined);
    h.adminSelectMock.mockImplementation(async (kind: string) => {
      if (kind === "limit") {
        return {
          data: [{ param: JSON.stringify({ creem: { customerId: "cust_from_order_2" } }) }],
          error: null,
        };
      }
      return undefined;
    });

    const r = await resolveCreemCustomerIdForUser("user-42");
    expect(r).toEqual({ kind: "found", customerId: "cust_from_order_2", source: "order" });
    expect(h.adminSelectMock).toHaveBeenCalledWith("eq1", "user_id", "user-42");
    expect(h.adminSelectMock).toHaveBeenCalledWith("eq2", "payment_channel", "creem");
  });

  it("快照与订单都确认没有客户映射 → none（404，绝不按邮箱查询）", async () => {
    h.dbGetMock.mockResolvedValue(undefined);
    const r = await resolveCreemCustomerIdForUser("user-3");
    expect(r).toEqual({ kind: "none" });
  });

  it("快照查询故障且订单侧也无映射 → failure（503），不能误报为无账户", async () => {
    h.dbGetMock.mockRejectedValue(new Error("turso down"));
    const r = await resolveCreemCustomerIdForUser("user-4");
    expect(r.kind).toBe("failure");
  });

  it("非法 customer id 格式被丢弃", async () => {
    h.dbGetMock.mockResolvedValue({ creem_customer_id: "bad id<script>" });
    const r = await resolveCreemCustomerIdForUser("user-5");
    expect(r).toEqual({ kind: "none" });
  });
});

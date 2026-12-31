// ===== /api/admin/payments/exceptions 路由测试（checkAdmin fail-closed + 人工操作）=====
import { describe, it, expect, vi, beforeEach } from "vitest";

const h = vi.hoisted(() => ({
  guard: { ok: true, status: 200, code: "", error: "", email: "owner@example.com" } as {
    ok: boolean;
    status: number;
    code: string;
    error: string;
    email: string;
  },
  snapshot: vi.fn(),
  lookup: vi.fn(),
  cas: vi.fn(),
  adminAvailable: true,
  recoverMembership: vi.fn(),
  recoverPending: vi.fn(),
  recoverRefund: vi.fn(),
}));

vi.mock("@/lib/admin/auth", () => ({
  checkAdmin: vi.fn(async () =>
    h.guard.ok
      ? { ok: true, identity: { userId: "owner-uuid", email: h.guard.email } }
      : { ok: false, status: h.guard.status, code: h.guard.code, error: h.guard.error }
  ),
}));

vi.mock("@/lib/admin/snapshot", () => ({
  getOrdersSnapshot: (...a: unknown[]) => h.snapshot(...a),
}));

vi.mock("@/lib/orders/service", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/orders/service")>();
  return {
    ...actual,
    getOrderByOutTradeNo: (...a: unknown[]) => h.lookup(...a),
  };
});

vi.mock("@/lib/orders/param-cas", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/orders/param-cas")>();
  return {
    ...actual,
    casUpdateOrderParam: (...a: unknown[]) => h.cas(...a),
  };
});

vi.mock("@/lib/orders/recovery", () => ({
  recoverMembershipOrder: (...a: unknown[]) => h.recoverMembership(...a),
  recoverPendingOrder: (...a: unknown[]) => h.recoverPending(...a),
  recoverRefundOrder: (...a: unknown[]) => h.recoverRefund(...a),
}));

vi.mock("@/lib/supabase/admin", () => ({
  getAdminClient: () => (h.adminAvailable ? {} : null),
}));

import { GET, POST } from "./route";

function postReq(body: unknown): Request {
  return new Request("http://localhost/api/admin/payments/exceptions", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

const ORDER_NO = "S20261201120000ADMIN1";

function manualOrder(param: Record<string, unknown>) {
  return {
    kind: "found",
    order: {
      out_trade_no: ORDER_NO,
      payment_status: "paid",
      param: JSON.stringify(param),
    },
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  h.guard = { ok: true, status: 200, code: "", error: "", email: "owner@example.com" };
  h.adminAvailable = true;
  h.cas.mockResolvedValue(true);
  h.snapshot.mockResolvedValue({
    available: true,
    truncated: false,
    rows: [
      {
        id: "o1",
        user_id: "u1",
        out_trade_no: ORDER_NO,
        plan: "pro",
        amount: 4.49,
        currency: "USD",
        payment_channel: "creem",
        payment_status: "paid",
        paid_at: "2026-12-01T00:05:00Z",
        refund_status: null,
        refund_amount: null,
        refunded_at: null,
        created_at: "2026-12-01T00:00:00Z",
        period_end: "2027-01-01T00:00:00Z",
        param: JSON.stringify({
          lifecycle: {
            needsReview: true,
            reviewReason: "payment_rejected",
            paymentReview: {
              status: "manual_action_required",
              reasonCode: "MEMBERSHIP_PERMANENT_IMMUTABLE",
              reason: "permanent",
              detectedAt: "2026-12-01T00:06:00Z",
              orderNo: ORDER_NO,
              paidAmount: 4.49,
              currency: "USD",
            },
          },
        }),
      },
    ],
  });
  h.recoverMembership.mockResolvedValue({
    ok: true,
    action: "membership",
    status: "recovered",
    attempted: true,
  });
  h.recoverPending.mockResolvedValue({
    ok: true,
    action: "pending_reconcile",
    status: "recovered",
    attempted: true,
  });
  h.recoverRefund.mockResolvedValue({
    ok: true,
    action: "refund_recompute",
    status: "recovered",
    attempted: true,
  });
});

describe("管理员守卫（fail-closed）", () => {
  it.each([
    [503, "ADMIN_NOT_CONFIGURED"],
    [401, "AUTH_REQUIRED"],
    [403, "NOT_AN_ADMIN"],
  ])("GET/POST 均按 %i %s 拒绝，且不触碰快照/恢复逻辑", async (status, code) => {
    h.guard = { ok: false, status, code, error: "denied", email: "" };
    const g = await GET();
    expect(g.status).toBe(status);
    expect((await g.json()).code).toBe(code);
    const p = await POST(postReq({ action: "retry_membership", outTradeNo: ORDER_NO }));
    expect(p.status).toBe(status);
    expect((await p.json()).code).toBe(code);
    expect(h.snapshot).not.toHaveBeenCalled();
    expect(h.recoverMembership).not.toHaveBeenCalled();
    expect(h.cas).not.toHaveBeenCalled();
  });
});

describe("GET 待处理列表", () => {
  it("返回异常订单报告（含人工处理字段）", async () => {
    const res = await GET();
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.data.total).toBe(1);
    expect(json.data.critical).toBe(1);
    expect(json.data.rows[0].kinds).toContain("payment_rejected");
    expect(json.data.rows[0].reviewStatus).toBe("manual_action_required");
    expect(json.data.rows[0].paidAmount).toBe(4.49);
    expect(json.data.rows[0].reasonCode).toBe("MEMBERSHIP_PERMANENT_IMMUTABLE");
    expect(json.data.truncated).toBe(false);
  });

  it("订单快照不可用 → 503 SNAPSHOT_UNAVAILABLE（绝不显示 0 冒充）", async () => {
    h.snapshot.mockResolvedValue({ available: false, truncated: false, rows: [], error: "db down" });
    const res = await GET();
    expect(res.status).toBe(503);
    const json = await res.json();
    expect(json.code).toBe("SNAPSHOT_UNAVAILABLE");
    expect(json.error).toContain("db down");
  });
});

describe("POST 参数校验与手动补偿", () => {
  it("非法 JSON → 400 INVALID_JSON；非法订单号 → 400 INVALID_OUT_TRADE_NO；未知操作 → 400 INVALID_ACTION", async () => {
    let res = await POST(postReq("{bad"));
    expect(res.status).toBe(400);
    expect((await res.json()).code).toBe("INVALID_JSON");

    for (const bad of ["", "a", "has space", "../x", 123, null]) {
      res = await POST(postReq({ action: "reconcile", outTradeNo: bad }));
      expect(res.status).toBe(400);
      expect((await res.json()).code).toBe("INVALID_OUT_TRADE_NO");
    }

    res = await POST(postReq({ action: "refund_everything", outTradeNo: ORDER_NO }));
    expect(res.status).toBe(400);
    expect((await res.json()).code).toBe("INVALID_ACTION");
    expect(h.recoverMembership).not.toHaveBeenCalled();
    expect(h.recoverPending).not.toHaveBeenCalled();
  });

  it("retry_membership → recoverMembershipOrder(ignoreGrace: true)", async () => {
    const res = await POST(postReq({ action: "retry_membership", outTradeNo: ORDER_NO }));
    expect(res.status).toBe(200);
    expect(h.recoverMembership).toHaveBeenCalledWith(ORDER_NO, { ignoreGrace: true });
    expect((await res.json()).data.status).toBe("recovered");
  });

  it("reconcile → recoverPendingOrder(source: admin)", async () => {
    const res = await POST(postReq({ action: "reconcile", outTradeNo: ORDER_NO }));
    expect(res.status).toBe(200);
    expect(h.recoverPending).toHaveBeenCalledWith(ORDER_NO, { source: "admin" });
  });

  it("retry_refund_recompute → recoverRefundOrder", async () => {
    const res = await POST(postReq({ action: "retry_refund_recompute", outTradeNo: ORDER_NO }));
    expect(res.status).toBe(200);
    expect(h.recoverRefund).toHaveBeenCalledWith(ORDER_NO);
  });

  it("订单不存在 → 404；admin 客户端不可用 → 503；部分成功结果（needs_review）→ 200 并带 code/detail", async () => {
    h.recoverMembership.mockResolvedValueOnce({
      ok: false,
      action: "membership",
      status: "skipped",
      attempted: false,
      code: "ORDER_NOT_FOUND",
    });
    let res = await POST(postReq({ action: "retry_membership", outTradeNo: ORDER_NO }));
    expect(res.status).toBe(404);

    h.recoverMembership.mockResolvedValueOnce({
      ok: false,
      action: "membership",
      status: "failed",
      attempted: false,
      code: "ADMIN_CLIENT_UNAVAILABLE",
    });
    res = await POST(postReq({ action: "retry_membership", outTradeNo: ORDER_NO }));
    expect(res.status).toBe(503);

    h.recoverPending.mockResolvedValueOnce({
      ok: false,
      action: "pending_reconcile",
      status: "needs_review",
      attempted: false,
      code: "RECONCILE_VERIFICATION_FAILED",
      detail: "amount_mismatch",
    });
    res = await POST(postReq({ action: "reconcile", outTradeNo: ORDER_NO }));
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.data.status).toBe("needs_review");
    expect(json.data.detail).toBe("amount_mismatch");
  });
});

describe("POST acknowledge（人工确认已阅，CAS 保留其余字段）", () => {
  const baseParam = {
    creem: { checkout_id: "ch_1" },
    lifecycle: {
      needsReview: true,
      reviewReason: "payment_rejected",
      paymentReview: {
        status: "manual_action_required",
        reasonCode: "MEMBERSHIP_PERMANENT_IMMUTABLE",
        reason: "permanent",
        detectedAt: "2026-12-01T00:06:00Z",
        orderNo: ORDER_NO,
        paidAmount: 4.49,
        currency: "USD",
      },
    },
  };

  it("admin 不可用 → 503；订单不存在 → 404", async () => {
    h.adminAvailable = false;
    let res = await POST(postReq({ action: "acknowledge", outTradeNo: ORDER_NO }));
    expect(res.status).toBe(503);
    expect((await res.json()).code).toBe("ADMIN_CLIENT_UNAVAILABLE");

    h.adminAvailable = true;
    h.lookup.mockResolvedValueOnce({ kind: "absent" });
    res = await POST(postReq({ action: "acknowledge", outTradeNo: ORDER_NO }));
    expect(res.status).toBe(404);
  });

  it("没有 paymentReview → 409 NO_PAYMENT_REVIEW；已 resolved → 409 ALREADY_RESOLVED；已 acknowledged → 200 幂等不写库", async () => {
    h.lookup.mockResolvedValueOnce({ kind: "found", order: { param: null } });
    let res = await POST(postReq({ action: "acknowledge", outTradeNo: ORDER_NO }));
    expect(res.status).toBe(409);
    expect((await res.json()).code).toBe("NO_PAYMENT_REVIEW");

    h.lookup.mockResolvedValueOnce(
      manualOrder({
        lifecycle: { paymentReview: { status: "resolved", resolvedAt: "2026-12-02T00:00:00Z" } },
      })
    );
    res = await POST(postReq({ action: "acknowledge", outTradeNo: ORDER_NO }));
    expect(res.status).toBe(409);
    expect((await res.json()).code).toBe("ALREADY_RESOLVED");

    h.lookup.mockResolvedValueOnce(
      manualOrder({
        lifecycle: { paymentReview: { status: "acknowledged", acknowledgedAt: "2026-12-01T01:00:00Z" } },
      })
    );
    res = await POST(postReq({ action: "acknowledge", outTradeNo: ORDER_NO }));
    expect(res.status).toBe(200);
    expect(h.cas).not.toHaveBeenCalled();
  });

  it("manual_action_required → CAS 写入 acknowledged + acknowledgedBy（服务端身份）+ 保留其余字段", async () => {
    h.lookup.mockResolvedValueOnce({
      kind: "found",
      order: { param: JSON.stringify(baseParam) },
    });
    const res = await POST(postReq({ action: "acknowledge", outTradeNo: ORDER_NO }));
    expect(res.status).toBe(200);
    expect(h.cas).toHaveBeenCalledTimes(1);
    const [, outTradeNo, baseRaw, nextRaw] = h.cas.mock.calls[0];
    expect(outTradeNo).toBe(ORDER_NO);
    expect(baseRaw).toBe(JSON.stringify(baseParam));
    const next = JSON.parse(nextRaw as string);
    expect(next.creem).toEqual({ checkout_id: "ch_1" });
    expect(next.lifecycle.needsReview).toBe(true);
    expect(next.lifecycle.paymentReview.status).toBe("acknowledged");
    expect(next.lifecycle.paymentReview.acknowledgedBy).toBe("owner-uuid");
    expect(typeof next.lifecycle.paymentReview.acknowledgedAt).toBe("string");
    expect(next.lifecycle.paymentReview.reasonCode).toBe("MEMBERSHIP_PERMANENT_IMMUTABLE");
    expect(next.lifecycle.paymentReview.paidAmount).toBe(4.49);
  });

  it("CAS 连续冲突 → 409 CAS_CONFLICT（不谎报成功）", async () => {
    h.lookup.mockResolvedValue({
      kind: "found",
      order: { param: JSON.stringify(baseParam) },
    });
    h.cas.mockResolvedValue(false);
    const res = await POST(postReq({ action: "acknowledge", outTradeNo: ORDER_NO }));
    expect(res.status).toBe(409);
    expect((await res.json()).code).toBe("CAS_CONFLICT");
    expect(h.cas).toHaveBeenCalledTimes(3);
  });
});

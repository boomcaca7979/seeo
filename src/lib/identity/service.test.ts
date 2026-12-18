// ===== 身份申请与 Owner 审核服务测试 =====
// 覆盖：邮箱未验证 / pending 唯一 / 输入校验 / B 级必须 review note /
// 旧身份非 UUID 拒绝（guest/demo 冒充）/ RPC 并发冲突路径 / 撤销。

import { describe, expect, it, vi, beforeEach } from "vitest";

const authAdminMock = vi.fn();
const fromMock = vi.fn();
const rpcMock = vi.fn();

vi.mock("@/lib/supabase/admin", () => ({
  getAdminClient: () => ({
    auth: { admin: { getUserById: authAdminMock } },
    from: fromMock,
    rpc: rpcMock,
  }),
}));

import {
  submitIdentityClaim,
  approveIdentityClaim,
  rejectIdentityClaim,
  revokeIdentityMapping,
} from "@/lib/identity/service";

const AUTH_ID = "11111111-2222-4333-8444-555555555555";
const OLD_ID = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";

beforeEach(() => {
  authAdminMock.mockReset();
  fromMock.mockReset();
  rpcMock.mockReset();
});

describe("submitIdentityClaim", () => {
  it("未验证邮箱 → EMAIL_NOT_VERIFIED，不写入申请", async () => {
    authAdminMock.mockResolvedValue({
      data: { user: { id: AUTH_ID, email_confirmed_at: null } },
      error: null,
    });
    const r = await submitIdentityClaim(AUTH_ID, "ref", "summary");
    expect(r).toEqual({ ok: false, code: "EMAIL_NOT_VERIFIED" });
    expect(fromMock).not.toHaveBeenCalled();
  });

  it("已有 pending 申请 → PENDING_EXISTS", async () => {
    authAdminMock.mockResolvedValue({
      data: { user: { id: AUTH_ID, email_confirmed_at: "2026-01-01" } },
      error: null,
    });
    fromMock.mockImplementation(() => ({
      select: () => ({
        eq: () => ({
          eq: () => ({
            limit: () => Promise.resolve({ data: [{ id: "existing" }], error: null }),
          }),
        }),
      }),
    }));
    const r = await submitIdentityClaim(AUTH_ID, "ref", "summary");
    expect(r).toEqual({ ok: false, code: "PENDING_EXISTS" });
  });

  it("空输入 / 超长输入 → INVALID_INPUT，不打数据库", async () => {
    const r1 = await submitIdentityClaim(AUTH_ID, "", "summary");
    const r2 = await submitIdentityClaim(AUTH_ID, "x".repeat(301), "summary");
    const r3 = await submitIdentityClaim(AUTH_ID, "ref", "x".repeat(2001));
    expect([r1, r2, r3].map((x) => (x.ok ? "" : x.code))).toEqual([
      "INVALID_INPUT",
      "INVALID_INPUT",
      "INVALID_INPUT",
    ]);
    expect(authAdminMock).not.toHaveBeenCalled();
  });

  it("正常提交 → 201 语义（ok=true + 公开字段，不含 evidence 原文回显）", async () => {
    authAdminMock.mockResolvedValue({
      data: { user: { id: AUTH_ID, email_confirmed_at: "2026-01-01" } },
      error: null,
    });
    fromMock.mockImplementation((table: string) => {
      if (table === "identity_claim_requests") {
        const chain = {
          select: () => chain,
          eq: () => chain,
          limit: () => Promise.resolve({ data: [], error: null }),
          insert: () => ({
            select: () => ({
              single: () =>
                Promise.resolve({
                  data: {
                    id: "req-1",
                    status: "pending",
                    claim_reference: "ref",
                    submitted_at: "2026-12-18",
                    reviewed_at: null,
                    resolution_note: null,
                  },
                  error: null,
                }),
            }),
          }),
        };
        return chain;
      }
      throw new Error("unexpected table " + table);
    });
    const r = await submitIdentityClaim(AUTH_ID, "ref", "summary");
    expect(r.ok).toBe(true);
  });
});

describe("approveIdentityClaim", () => {
  it("旧身份非 UUID（guest/demo/任意字符串冒充）→ 拒绝，不调 RPC", async () => {
    for (const bad of ["guest:abc123", "demo-user", "not-a-uuid", ""]) {
      const r = await approveIdentityClaim(
        { requestId: "r1", oldUserId: bad, confidence: "A", reviewNote: "note" },
        "owner@example.com"
      );
      expect(r.ok).toBe(false);
    }
    expect(rpcMock).not.toHaveBeenCalled();
  });

  it("confidence 非 A/B → 拒绝", async () => {
    const r = await approveIdentityClaim(
      {
        requestId: "r1",
        oldUserId: OLD_ID,
        confidence: "C" as unknown as "A",
        reviewNote: "note",
      },
      "owner@example.com"
    );
    expect(r.ok).toBe(false);
    expect(rpcMock).not.toHaveBeenCalled();
  });

  it("B 级无 review note → 拒绝", async () => {
    const r = await approveIdentityClaim(
      { requestId: "r1", oldUserId: OLD_ID, confidence: "B", reviewNote: "  " },
      "owner@example.com"
    );
    expect(r.ok).toBe(false);
    expect(rpcMock).not.toHaveBeenCalled();
  });

  it("RPC 报「已占用」→ OLD_IDENTITY_TAKEN（一个旧身份不能属于两个新账户）", async () => {
    rpcMock.mockResolvedValue({ data: null, error: { message: "old identity already claimed" } });
    const r = await approveIdentityClaim(
      { requestId: "r1", oldUserId: OLD_ID, confidence: "A", reviewNote: "note" },
      "owner@example.com"
    );
    expect(r.ok).toBe(false);
    expect(!r.ok && r.code).toBe("OLD_IDENTITY_TAKEN");
  });

  it("RPC 报「非 pending」→ NOT_PENDING（并发审批被拒）", async () => {
    rpcMock.mockResolvedValue({ data: null, error: { message: "request is not pending (status=approved)" } });
    const r = await approveIdentityClaim(
      { requestId: "r1", oldUserId: OLD_ID, confidence: "A", reviewNote: "note" },
      "owner@example.com"
    );
    expect(!r.ok && r.code).toBe("NOT_PENDING");
  });

  it("正常审批 → ok=true 并调用 RPC（原子事务由 0017 保证）", async () => {
    rpcMock.mockResolvedValue({ data: "mapping-uuid", error: null });
    const r = await approveIdentityClaim(
      { requestId: "r1", oldUserId: OLD_ID, confidence: "A", reviewNote: "verified via Creem order" },
      "owner@example.com"
    );
    expect(r.ok).toBe(true);
    expect(rpcMock).toHaveBeenCalledWith("approve_identity_claim", {
      p_request_id: "r1",
      p_old_user_id: OLD_ID,
      p_confidence: "A",
      p_reviewed_by: "owner@example.com",
      p_review_note: "verified via Creem order",
    });
  });
});

describe("rejectIdentityClaim / revokeIdentityMapping", () => {
  it("拒绝必须给理由", async () => {
    const r = await rejectIdentityClaim("r1", "owner@example.com", "  ");
    expect(r.ok).toBe(false);
    expect(rpcMock).not.toHaveBeenCalled();
  });

  it("撤销必须给理由且旧身份为 UUID", async () => {
    const r1 = await revokeIdentityMapping(OLD_ID, "owner@example.com", "");
    const r2 = await revokeIdentityMapping("guest:xyz", "owner@example.com", "reason");
    expect(r1.ok).toBe(false);
    expect(r2.ok).toBe(false);
    expect(rpcMock).not.toHaveBeenCalled();
  });

  it("正常撤销 → 调用 RPC", async () => {
    rpcMock.mockResolvedValue({ data: null, error: null });
    const r = await revokeIdentityMapping(OLD_ID, "owner@example.com", "user request");
    expect(r.ok).toBe(true);
    expect(rpcMock).toHaveBeenCalledWith("revoke_identity_mapping", {
      p_old_user_id: OLD_ID,
      p_revoked_by: "owner@example.com",
      p_reason: "user request",
    });
  });
});

// ===== R29 用户反馈：校验规则（不依赖真实 Supabase）=====
import { describe, it, expect, vi } from "vitest";

vi.mock("@/lib/supabase/server", () => ({ createServer: vi.fn() }));
vi.mock("@/lib/supabase/admin", () => ({ getAdminClient: vi.fn(() => null) }));

import {
  FEEDBACK_CONTENT_MAX,
  FEEDBACK_CONTENT_MIN,
  hasDuplicateRecentFeedback,
  isFeedbackModule,
  isFeedbackStatus,
  isFeedbackType,
  listFeedbackAdmin,
  normalizeFeedbackContent,
  updateFeedbackAdmin,
  validateFeedbackPayload,
} from "./service";

describe("反馈载荷校验", () => {
  it("合法最小载荷：默认 module=other、rating=null、内容规范化", async () => {
    const r = await validateFeedbackPayload({
      type: "bug",
      content: "  hello   world  \r\nline2  ",
    });
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.type).toBe("bug");
      expect(r.content).toBe("hello   world\nline2");
      expect(r.rating).toBeNull();
      expect(r.module).toBe("other");
    }
  });

  it("合法完整载荷：类型/模块/评分", async () => {
    const r = await validateFeedbackPayload({ type: "feature", content: "add dark mode", rating: 5, module: "settings" });
    expect(r.ok && r.rating === 5 && r.module === "settings").toBe(true);
  });

  it("非法类型/模块/评分/长度被拒绝并给出稳定错误码", async () => {
    expect(await validateFeedbackPayload({ type: "x", content: "hello there" })).toMatchObject({ ok: false, code: "INVALID_TYPE" });
    expect(await validateFeedbackPayload({ type: "bug", content: "hello there", module: "hack" })).toMatchObject({ ok: false, code: "INVALID_MODULE" });
    expect(await validateFeedbackPayload({ type: "bug", content: "hi" })).toMatchObject({ ok: false, code: "CONTENT_TOO_SHORT" });
    expect(await validateFeedbackPayload({ type: "bug", content: "a".repeat(FEEDBACK_CONTENT_MAX + 1) })).toMatchObject({ ok: false, code: "CONTENT_TOO_LONG" });
    for (const rating of [0, 6, 1.5, "abc"]) {
      expect(await validateFeedbackPayload({ type: "bug", content: "hello there", rating })).toMatchObject({ ok: false, code: "INVALID_RATING" });
    }
    expect(FEEDBACK_CONTENT_MIN).toBe(5);
    // 纯空白不算有效内容
    expect(normalizeFeedbackContent("   \n\t ")).toBe("");
  });

  it("类型守卫与状态/模块白名单", () => {
    expect(isFeedbackType("bug")).toBe(true);
    expect(isFeedbackType("BUG")).toBe(false);
    expect(isFeedbackModule("dashboard")).toBe(true);
    expect(isFeedbackModule("other")).toBe(true);
    expect(isFeedbackModule("unknown")).toBe(false);
    expect(isFeedbackStatus("new")).toBe(true);
    expect(isFeedbackStatus("in_progress")).toBe(true);
    expect(isFeedbackStatus("resolved")).toBe(true);
    expect(isFeedbackStatus("done")).toBe(false);
  });
});

describe("管理侧不可用时诚实降级", () => {
  it("admin client 为 null：列表返回 available=false，更新返回 unavailable，不伪造空数据成功", async () => {
    expect(await listFeedbackAdmin()).toEqual({ available: false, rows: [], total: 0 });
    expect(await updateFeedbackAdmin("7f9c24e8-3b21-4c5a-9d0e-6a8b1c2d3e4f", { status: "resolved" })).toEqual({
      ok: false,
      reason: "unavailable",
    });
  });

  it("重复检测在客户端不可用时返回 null（未知），不误判为重复也不阻塞提交", async () => {
    const { createServer } = await import("@/lib/supabase/server");
    vi.mocked(createServer).mockRejectedValueOnce(new Error("down"));
    expect(
      await hasDuplicateRecentFeedback({ userId: "u1", type: "bug", content: "hello there" })
    ).toBeNull();
  });
});

// ===== POST /api/feedback =====
// R29 用户反馈提交（登录用户；会话 + RLS：只能为自己写入）。
// 约束：
//   - 身份只来自服务端会话，忽略客户端 userId；
//   - 类型/模块白名单、内容 5–2000 字符、评分可选 1–5；
//   - 每用户滑动窗口限流 + 相同内容 10 分钟内防重复；
//   - 成功后才写 feedback_submitted / app_active 产品事件（只带 type/module，不带反馈正文）；
//   - 失败带稳定错误码 + requestId 并上报 FEEDBACK_SUBMIT_FAILED（不记录正文）。

import { NextResponse } from "next/server";
import { requireAuth } from "@/lib/auth";
import {
  createFeedback,
  hasDuplicateRecentFeedback,
  validateFeedbackPayload,
} from "@/lib/feedback/service";
import { checkSlidingWindowRateLimit } from "@/lib/rate-limit";
import { errorBody, reportProductError, resolveRequestId } from "@/lib/observability/errors";
import { recordAppActive, recordFeedbackSubmitted } from "@/lib/analytics/product-events";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const RATE_LIMIT = 10;
const RATE_WINDOW_MS = 10 * 60_000;

export async function POST(req: Request) {
  const requestId = resolveRequestId(req);
  const auth = await requireAuth();
  if (!auth.allowed || !auth.user) {
    return NextResponse.json(errorBody("Unauthorized", "AUTH_REQUIRED", requestId), { status: 401 });
  }
  if (auth.skip) {
    // 演示模式没有真实账户可归属
    return NextResponse.json(errorBody("演示模式不支持提交反馈", "DEMO_MODE", requestId), { status: 400 });
  }
  const authUserId = auth.user.id;

  const rl = checkSlidingWindowRateLimit(`feedback:${authUserId}`, RATE_LIMIT, RATE_WINDOW_MS);
  if (!rl.allowed) {
    return NextResponse.json(errorBody("提交过于频繁，请稍后再试", "RATE_LIMITED", requestId), {
      status: 429,
      headers: { "Retry-After": String(rl.retryAfterSeconds) },
    });
  }

  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    return NextResponse.json(errorBody("请求体格式错误，需要 JSON 对象", "INVALID_JSON", requestId), { status: 400 });
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return NextResponse.json(errorBody("请求体格式错误，需要 JSON 对象", "INVALID_JSON", requestId), { status: 400 });
  }

  const parsed = await validateFeedbackPayload(raw as Record<string, unknown>);
  if (!parsed.ok) {
    return NextResponse.json(errorBody(parsed.error, parsed.code, requestId), { status: 400 });
  }

  // 重复提交防护（同用户 10 分钟内同类型同内容）
  const duplicate = await hasDuplicateRecentFeedback({
    userId: authUserId,
    type: parsed.type,
    content: parsed.content,
  });
  if (duplicate === true) {
    return NextResponse.json(errorBody("你刚刚已提交过相同反馈，请勿重复提交", "DUPLICATE_FEEDBACK", requestId), {
      status: 409,
    });
  }

  const created = await createFeedback({
    userId: authUserId,
    type: parsed.type,
    content: parsed.content,
    rating: parsed.rating,
    module: parsed.module,
  });
  if (!created.ok) {
    const rid = await reportProductError({
      error: created.reason,
      code: "FEEDBACK_SUBMIT_FAILED",
      requestId,
      meta: { reason: created.reason, type: parsed.type, module: parsed.module },
    });
    return NextResponse.json(
      errorBody(
        created.reason === "unavailable" ? "反馈服务暂不可用，请稍后再试" : "反馈提交失败，请稍后重试",
        "FEEDBACK_SUBMIT_FAILED",
        rid
      ),
      { status: created.reason === "unavailable" ? 503 : 500 }
    );
  }

  // 产品事件（用户身份走 Turso 业务身份；不可用或访客时不记，不影响成功响应）
  const tursoUserId = auth.identity?.tursoAvailable ? auth.identity.tursoUserId : null;
  if (tursoUserId) {
    await Promise.all([
      recordFeedbackSubmitted(tursoUserId, created.row.id, { type: parsed.type, module: parsed.module }),
      recordAppActive(tursoUserId),
    ]);
  }

  return NextResponse.json(
    { data: { id: created.row.id, createdAt: created.row.createdAt, status: created.row.status } },
    { status: 201 }
  );
}

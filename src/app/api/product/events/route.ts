// ===== POST /api/product/events =====
// R29 第一方产品数据的最小客户端入口：
//   - 仅允许两类请求：
//       { type: "event", event: "signup_completed" | "login_completed" }
//       { type: "error", code: SIGNUP_FAILED 或 LOGIN_FAILED }
//   - 业务事件身份只来自已验证 Session（Auth UUID → Turso 业务身份），忽略客户端任何 user 字段；
//   - signup_completed 发生时间取服务端 profiles.created_at（缺失时退回服务端当前时间），
//     login_completed 每用户每 UTC 日幂等（ref=login:<day>）；
//   - 其他 10 类产品事件不接受客户端上报（由对应业务服务端成功后写入）；
//   - 限流 + 白名单 + 长度约束；写入失败静默 200，不把遥测故障变成业务故障。

import { NextResponse } from "next/server";
import { requireAuth } from "@/lib/auth";
import { requireTursoIdentity } from "@/lib/identity/require-turso";
import {
  isClientProductEvent,
  recordLoginCompleted,
  recordSignupCompleted,
} from "@/lib/analytics/product-events";
import { createServer } from "@/lib/supabase/server";
import { checkSlidingWindowRateLimit } from "@/lib/rate-limit";
import { errorBody, reportProductError, resolveRequestId } from "@/lib/observability/errors";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const CLIENT_ERROR_CODES = new Set(["SIGNUP_FAILED", "LOGIN_FAILED"]);

function clientIp(req: Request): string {
  return req.headers.get("x-forwarded-for")?.split(",")[0].trim() || "unknown";
}

/** 服务端权威的注册发生时间：profiles.created_at（不可用则 null → 写入时用当前时间） */
async function readProfileCreatedAt(authUserId: string): Promise<Date | null> {
  try {
    const supabase = await createServer();
    const { data } = await supabase
      .from("profiles")
      .select("created_at")
      .eq("id", authUserId)
      .maybeSingle();
    const raw = (data as { created_at?: unknown } | null)?.created_at;
    if (typeof raw !== "string" || !raw) return null;
    const parsed = new Date(raw);
    if (Number.isNaN(parsed.getTime())) return null;
    // 不接受未来时间（时钟漂移上限 5 分钟）
    if (parsed.getTime() > Date.now() + 5 * 60_000) return null;
    return parsed;
  } catch {
    return null;
  }
}

export async function POST(req: Request) {
  const requestId = resolveRequestId(req);
  const ip = clientIp(req);
  const rl = checkSlidingWindowRateLimit(`product-events:${ip}`, 60, 60_000);
  if (!rl.allowed) {
    return NextResponse.json(errorBody("请求过于频繁", "RATE_LIMITED", requestId), {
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
  const body = raw as Record<string, unknown>;
  const type = String(body.type ?? "event");

  // ---- 认证失败上报（客户端白名单两类；不携带任何用户输入）----
  if (type === "error") {
    const code = String(body.code ?? "");
    if (!CLIENT_ERROR_CODES.has(code)) {
      return NextResponse.json(errorBody("不支持的错误码", "INVALID_ERROR_CODE", requestId), { status: 400 });
    }
    const errRl = checkSlidingWindowRateLimit(`product-errors:${ip}`, 30, 60_000);
    if (!errRl.allowed) {
      return NextResponse.json(errorBody("请求过于频繁", "RATE_LIMITED", requestId), { status: 429 });
    }
    await reportProductError({
      code: code as "SIGNUP_FAILED" | "LOGIN_FAILED",
      requestId: resolveRequestId(req),
      meta: { source: "client_form" },
    });
    return NextResponse.json({ ok: true, requestId });
  }

  // ---- 会话类产品事件 ----
  if (type !== "event") {
    return NextResponse.json(errorBody("不支持的请求类型", "INVALID_TYPE", requestId), { status: 400 });
  }
  const eventName = String(body.event ?? "").trim();
  if (!isClientProductEvent(eventName)) {
    await reportProductError({
      error: "EVENT_NOT_ALLOWED",
      code: "PRODUCT_EVENT_INGEST_FAILED",
      requestId,
      meta: { reason: "event_not_allowed", eventLength: eventName.length },
    });
    return NextResponse.json(errorBody("不支持的事件", "EVENT_NOT_ALLOWED", requestId), { status: 400 });
  }

  const auth = await requireAuth();
  if (auth.skip) {
    // 演示模式无真实账号：不记录产品事件，也不报错
    return NextResponse.json({ ok: true, recorded: false, reason: "auth_disabled" });
  }
  if (!auth.allowed || !auth.user) {
    return NextResponse.json(errorBody("Unauthorized", "AUTH_REQUIRED", requestId), { status: 401 });
  }
  const tursoIdentity = requireTursoIdentity(auth);
  if (!tursoIdentity.ok) {
    return NextResponse.json(
      errorBody("service_unavailable", "IDENTITY_UNAVAILABLE", requestId, { reason: tursoIdentity.reason }),
      { status: 503 }
    );
  }
  const userId = tursoIdentity.userId;

  try {
    let recorded: boolean;
    if (eventName === "signup_completed") {
      const occurredAt = await readProfileCreatedAt(auth.user.id);
      recorded = await recordSignupCompleted(userId, occurredAt);
    } else {
      recorded = await recordLoginCompleted(userId);
    }
    return NextResponse.json({ ok: true, recorded });
  } catch (err) {
    // 写入失败与业务无关：上报错误事件后仍返回 200（客户端 fire-and-forget）
    await reportProductError({
      code: "PRODUCT_EVENT_INGEST_FAILED",
      requestId,
      error: err,
      meta: { event: eventName },
    });
    return NextResponse.json({ ok: false, recorded: false, requestId });
  }
}

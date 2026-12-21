// ===== /api/tracking =====
// 排名追踪词的 CRUD，数据持久化到 SQLite
// P1 改造：TRACKING_LIMIT 硬编码改为 getPlanLimits() 动态获取

import { NextResponse } from "next/server";
import { requireTursoIdentity } from "@/lib/identity/require-turso";
import {
  listTrackedKeywords,
  addTrackedKeyword,
  updateTrackedKeyword,
  removeTrackedKeyword,
  countTrackedKeywords,
  getTrackedKeywordById,
} from "@/lib/db";
import { peekUsage } from "@/lib/seo/cache";
import type { SeoApiError } from "@/lib/seo/types";
import { requireAuthOrDemo } from "@/lib/auth";
import { PlanLimitError, billingErrorToResponse } from "@/lib/guards";
import { recordAppActive, recordKeywordCreated } from "@/lib/analytics/product-events";
import { errorBody, reportProductError, resolveRequestId } from "@/lib/observability/errors";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function todayStr(): string {
  // 本地时区 YYYY-MM-DD
  const d = new Date();
  const off = d.getTimezoneOffset();
  const local = new Date(d.getTime() - off * 60_000);
  return local.toISOString().slice(0, 10);
}

async function withUsage<T>(payload: T, userId: string, plan: import("@/lib/auth").PlanTier) {
  const usage = await peekUsage(userId, "serpapi", plan);
  return NextResponse.json({ data: payload, usage });
}

export async function GET(req: Request) {
  const auth = await requireAuthOrDemo();
  if (!auth.allowed) {
    return NextResponse.json({ error: auth.error, code: "AUTH_REQUIRED" }, { status: 401 });
  }
  const tursoIdentity = requireTursoIdentity(auth);
  if (!tursoIdentity.ok) {
    // 双身份解析不可用（fail-closed）：Turso 面拒绝，不得降级写入
    return NextResponse.json(
      { error: "service_unavailable", reason: tursoIdentity.reason },
      { status: 503 },
    );
  }
  const userId = tursoIdentity.userId;
  const plan = auth.plan;
  // ?domain= 时按单个项目取数（listTrackedKeywords 在 SQL 层按 (user_id, domain) 过滤）；
  // 不传或空串仍是账号级全量，老调用方行为不变。
  const scopeDomain = new URL(req.url).searchParams.get("domain")?.trim() ?? "";
  const list = await listTrackedKeywords(userId, scopeDomain || undefined);
  const usage = await peekUsage(userId, "serpapi", plan);
  return NextResponse.json({
    data: list,
    usage,
    limit: auth.limits.max_tracked_keywords,
  });
}

export async function POST(req: Request) {
  const auth = await requireAuthOrDemo();
  if (!auth.allowed) {
    return NextResponse.json({ error: auth.error, code: "AUTH_REQUIRED" }, { status: 401 });
  }
  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json<SeoApiError>(
      { error: "请求体格式错误，需要 JSON", code: "BAD_REQUEST" },
      { status: 400 }
    );
  }

  const keyword = String(body.keyword ?? "").trim();
  const location = String(body.location ?? "中国").trim();
  const device = String(body.device ?? "PC").trim() as "PC" | "移动端";
  const domain = String(body.domain ?? "").trim();

  if (!keyword) {
    return NextResponse.json<SeoApiError>(
      { error: "keyword 不能为空", code: "BAD_REQUEST" },
      { status: 400 }
    );
  }
  if (!domain) {
    return NextResponse.json<SeoApiError>(
      { error: "domain 不能为空", code: "BAD_REQUEST" },
      { status: 400 }
    );
  }
  if (device !== "PC" && device !== "移动端") {
    return NextResponse.json<SeoApiError>(
      { error: "device 必须是 PC 或 移动端", code: "BAD_REQUEST" },
      { status: 400 }
    );
  }

  // 上限检查（P1：从套餐限制动态获取，P3：统一为 PlanLimitError）
  const tursoIdentity = requireTursoIdentity(auth);
  if (!tursoIdentity.ok) {
    // 双身份解析不可用（fail-closed）：Turso 面拒绝，不得降级写入
    return NextResponse.json(
      { error: "service_unavailable", reason: tursoIdentity.reason },
      { status: 503 },
    );
  }
  const userId = tursoIdentity.userId;
  const plan = auth.plan;
  const trackingLimit = auth.limits.max_tracked_keywords;
  const count = await countTrackedKeywords(userId);
  if (count >= trackingLimit) {
    // 带上账号真实关键词总数：前端弹窗据此把「账号总数 / 套餐上限」分列显示，而不是猜一个数字
    const err = new PlanLimitError("追踪关键词", auth.plan, trackingLimit, "KEYWORD_LIMIT_REACHED", count);
    const { status, body } = billingErrorToResponse(err);
    return NextResponse.json(body, { status });
  }

  // 重复检查
  try {
    const created = await addTrackedKeyword(userId, { keyword, location, device, domain });
    const newCount = await countTrackedKeywords(userId);
    // R29：创建成功后才记（不记关键词原文，仅 ref=keyword:<id>）；事件失败不影响响应
    await Promise.all([recordKeywordCreated(userId, created.id), recordAppActive(userId)]);
    return await withUsage({ created, limit: trackingLimit, remaining: trackingLimit - newCount }, userId, plan);
  } catch (e) {
    const msg = (e as Error).message;
    if (msg.includes("UNIQUE")) {
      return NextResponse.json<SeoApiError>(
        { error: "该关键词已在追踪中（同关键词+地区+设备+域名视为重复）", code: "BAD_REQUEST" },
        { status: 400 }
      );
    }
    const requestId = await reportProductError({
      code: "KEYWORD_OP_FAILED",
      requestId: resolveRequestId(req),
      error: e,
      meta: { op: "create" },
    });
    return NextResponse.json(errorBody("关键词操作失败，请稍后重试", "KEYWORD_OP_FAILED", requestId), { status: 500 });
  }
}

// ===== PATCH：修改追踪关键词（keyword / location / device）=====
// 归属键只来自服务端身份解析（tursoUserId），忽略 body 中任何 user_id/tursoUserId；
// domain 是项目关联键，不允许通过编辑改变；不触发 SerpApi，仅返回本地额度快照。
const KEYWORD_MAX_LEN = 200;
const LOCATION_MAX_LEN = 80;

export async function PATCH(req: Request) {
  const auth = await requireAuthOrDemo();
  if (!auth.allowed) {
    return NextResponse.json({ error: auth.error, code: "AUTH_REQUIRED" }, { status: 401 });
  }
  const tursoIdentity = requireTursoIdentity(auth);
  if (!tursoIdentity.ok) {
    // 双身份解析不可用（fail-closed）：Turso 面拒绝，不得降级写入
    return NextResponse.json(
      { error: "service_unavailable", reason: tursoIdentity.reason },
      { status: 503 },
    );
  }
  const userId = tursoIdentity.userId;
  const plan = auth.plan;

  const { searchParams } = new URL(req.url);
  const id = Number(searchParams.get("id") ?? "");
  if (!Number.isInteger(id) || id <= 0) {
    return NextResponse.json(
      { error: "id 参数无效", code: "INVALID_ID" },
      { status: 400 }
    );
  }

  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    return NextResponse.json(
      { error: "请求体格式错误，需要 JSON", code: "INVALID_JSON" },
      { status: 400 }
    );
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return NextResponse.json(
      { error: "请求体格式错误，需要 JSON 对象", code: "INVALID_JSON" },
      { status: 400 }
    );
  }
  const body = raw as Record<string, unknown>;
  const has = (key: string) => Object.prototype.hasOwnProperty.call(body, key) && body[key] !== undefined;

  const patch: { keyword?: string; location?: string; device?: "PC" | "移动端" } = {};
  if (has("keyword")) {
    const kw = String(body.keyword ?? "").trim();
    if (!kw) {
      return NextResponse.json(
        { error: "keyword 不能为空", code: "KEYWORD_REQUIRED" },
        { status: 400 }
      );
    }
    if (kw.length > KEYWORD_MAX_LEN) {
      return NextResponse.json(
        { error: `keyword 不能超过 ${KEYWORD_MAX_LEN} 个字符`, code: "KEYWORD_TOO_LONG" },
        { status: 400 }
      );
    }
    patch.keyword = kw;
  }
  if (has("location")) {
    const loc = String(body.location ?? "").trim();
    if (!loc || loc.length > LOCATION_MAX_LEN) {
      return NextResponse.json(
        { error: "location 无效", code: "INVALID_LOCATION" },
        { status: 400 }
      );
    }
    patch.location = loc;
  }
  if (has("device")) {
    const dev = String(body.device ?? "").trim();
    if (dev !== "PC" && dev !== "移动端") {
      return NextResponse.json(
        { error: "device 必须是 PC 或 移动端", code: "INVALID_DEVICE" },
        { status: 400 }
      );
    }
    patch.device = dev;
  }

  // 先按 (id, tursoUserId) 取现有行：不存在与不属于当前用户统一 404，不泄漏存在性
  const existing = await getTrackedKeywordById(userId, id);
  if (!existing) {
    return NextResponse.json(
      { error: "未找到该追踪词", code: "KEYWORD_NOT_FOUND" },
      { status: 404 }
    );
  }
  if (has("domain") && String(body.domain ?? "").trim() !== existing.domain) {
    return NextResponse.json(
      { error: "追踪词所属域名不可修改", code: "DOMAIN_IMMUTABLE" },
      { status: 400 }
    );
  }
  if (patch.keyword === undefined && patch.location === undefined && patch.device === undefined) {
    return NextResponse.json(
      { error: "没有可更新的字段", code: "NO_CHANGES" },
      { status: 400 }
    );
  }

  try {
    const updated = await updateTrackedKeyword(userId, id, patch);
    if (!updated) {
      return NextResponse.json(
        { error: "未找到该追踪词", code: "KEYWORD_NOT_FOUND" },
        { status: 404 }
      );
    }
    const usage = await peekUsage(userId, "serpapi", plan);
    return NextResponse.json({ data: updated, usage });
  } catch (e) {
    const msg = (e as Error).message ?? "";
    if (msg.includes("UNIQUE")) {
      return NextResponse.json(
        { error: "该关键词已在追踪中（同关键词+地区+设备+域名视为重复）", code: "KEYWORD_DUPLICATE" },
        { status: 400 }
      );
    }
    const requestId = await reportProductError({
      code: "KEYWORD_OP_FAILED",
      requestId: resolveRequestId(req),
      error: e,
      meta: { op: "update" },
    });
    return NextResponse.json(errorBody("关键词操作失败，请稍后重试", "KEYWORD_OP_FAILED", requestId), { status: 500 });
  }
}

export async function DELETE(req: Request) {
  const auth = await requireAuthOrDemo();
  if (!auth.allowed) {
    return NextResponse.json({ error: auth.error, code: "AUTH_REQUIRED" }, { status: 401 });
  }
  const { searchParams } = new URL(req.url);
  const id = Number(searchParams.get("id") ?? "");
  if (!Number.isInteger(id) || id <= 0) {
    return NextResponse.json<SeoApiError>(
      { error: "id 参数无效", code: "BAD_REQUEST" },
      { status: 400 }
    );
  }
  const tursoIdentity = requireTursoIdentity(auth);
  if (!tursoIdentity.ok) {
    // 双身份解析不可用（fail-closed）：Turso 面拒绝，不得降级写入
    return NextResponse.json(
      { error: "service_unavailable", reason: tursoIdentity.reason },
      { status: 503 },
    );
  }
  const userId = tursoIdentity.userId;
  const plan = auth.plan;
  const trackingLimit = auth.limits.max_tracked_keywords;
  let ok: boolean;
  try {
    ok = await removeTrackedKeyword(userId, id);
  } catch (e) {
    const requestId = await reportProductError({
      code: "KEYWORD_OP_FAILED",
      requestId: resolveRequestId(req),
      error: e,
      meta: { op: "delete" },
    });
    return NextResponse.json(errorBody("关键词操作失败，请稍后重试", "KEYWORD_OP_FAILED", requestId), { status: 500 });
  }
  if (!ok) {
    return NextResponse.json<SeoApiError>(
      { error: "未找到该追踪词", code: "BAD_REQUEST" },
      { status: 404 }
    );
  }
  const usage = await peekUsage(userId, "serpapi", plan);
  const currentCount = await countTrackedKeywords(userId);
  const remaining = trackingLimit - currentCount;
  return NextResponse.json({ data: { ok: true, remaining }, usage, limit: trackingLimit });
}

// 导出供其他模块使用（TRACKING_LIMIT 已移除，改用 getPlanLimits 动态获取）
export { todayStr, getTrackedKeywordById };

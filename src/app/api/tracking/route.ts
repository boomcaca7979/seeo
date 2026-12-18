// ===== /api/tracking =====
// 排名追踪词的 CRUD，数据持久化到 SQLite
// P1 改造：TRACKING_LIMIT 硬编码改为 getPlanLimits() 动态获取

import { NextResponse } from "next/server";
import { requireTursoIdentity } from "@/lib/identity/require-turso";
import {
  listTrackedKeywords,
  addTrackedKeyword,
  removeTrackedKeyword,
  countTrackedKeywords,
  getTrackedKeywordById,
} from "@/lib/db";
import { peekUsage } from "@/lib/seo/cache";
import type { SeoApiError } from "@/lib/seo/types";
import { requireAuthOrDemo } from "@/lib/auth";
import { PlanLimitError, billingErrorToResponse } from "@/lib/guards";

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
    return await withUsage({ created, limit: trackingLimit, remaining: trackingLimit - newCount }, userId, plan);
  } catch (e) {
    const msg = (e as Error).message;
    if (msg.includes("UNIQUE")) {
      return NextResponse.json<SeoApiError>(
        { error: "该关键词已在追踪中（同关键词+地区+设备+域名视为重复）", code: "BAD_REQUEST" },
        { status: 400 }
      );
    }
    throw e;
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
  const ok = await removeTrackedKeyword(userId, id);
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

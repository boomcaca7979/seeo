// ===== /api/opportunities/verify =====
// POST：机会验证（rank 即时复检 = 真实 provider 调用消耗 serpapi 配额；GSC/AI 因数据滞后 → PENDING）
//   - body: { id }
//   - 仅 approved / in_progress 状态可验证（未批准不产生验证成本）
//   - rank 复检：searchRank（Top-100，缓存优先），不伪造"立即见效"

import { NextResponse } from "next/server";
import { requireTursoIdentity } from "@/lib/identity/require-turso";
import { getOpportunityById, saveOpportunityVerification, type OpportunityStatus } from "@/lib/db/opportunities";
import { verifyOpportunity } from "@/lib/seo/opportunity-service";
import { serpApiErrorResponse } from "@/lib/seo/serp-route-errors";
import { requireAuthOrDemo } from "@/lib/auth";
import type { SeoApiError } from "@/lib/seo/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 120;

const VERIFIABLE: OpportunityStatus[] = ["approved", "in_progress"];

// 防重复消耗：同一用户同一机会的并发验证请求共享同一次执行；
// 60 秒内已完成的验证结果直接复用（不重复调用付费 provider，也不重复扣配额）。
const VERIFY_FRESH_MS = 60_000;
const inFlightVerify = new Map<string, Promise<Array<{ check: string; status: string; detail: string | null; checkedAt: string | null }>>>();

function parseVerification(raw: string | null): Array<{ check: string; status: string; detail: string | null; checkedAt: string | null }> {
  if (!raw) return [];
  try {
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? arr : [];
  } catch {
    return [];
  }
}

function isFreshVerification(checks: Array<{ checkedAt?: string | null }>): boolean {
  if (checks.length === 0) return false;
  const timestamps = checks
    .map((c) => (c.checkedAt ? Date.parse(c.checkedAt) : NaN))
    .filter((t) => Number.isFinite(t));
  if (timestamps.length === 0) return false;
  return Date.now() - Math.max(...timestamps) < VERIFY_FRESH_MS;
}

export async function POST(req: Request) {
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
  let body: { id?: number };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json<SeoApiError>({ error: "请求体格式错误，需要 JSON", code: "BAD_REQUEST" }, { status: 400 });
  }
  const id = Number(body.id);
  if (!Number.isInteger(id) || id <= 0) {
    return NextResponse.json<SeoApiError>({ error: "id 参数无效", code: "BAD_REQUEST" }, { status: 400 });
  }
  const row = await getOpportunityById(userId, id);
  if (!row) {
    return NextResponse.json({ error: "未找到该机会", code: "OPPORTUNITY_NOT_FOUND" }, { status: 404 });
  }
  if (!VERIFIABLE.includes(row.status)) {
    return NextResponse.json({ error: `仅 approved/in_progress 状态可验证（当前 ${row.status}）`, code: "INVALID_TRANSITION" }, { status: 409 });
  }

  // 60 秒内已有验证结果 → 直接复用，避免重复点击/刷新重复消耗 provider 配额
  const existingChecks = parseVerification(row.verification_json);
  if (isFreshVerification(existingChecks)) {
    return NextResponse.json({ data: { id, verification: existingChecks, reused: true } });
  }

  let signals: Record<string, unknown> = {};
  try {
    signals = JSON.parse(row.signals_json) as Record<string, unknown>;
  } catch { /* 损坏数据按空处理 */ }

  const lockKey = `${userId}:${id}`;
  try {
    let promise = inFlightVerify.get(lockKey);
    if (!promise) {
      promise = (async () => {
        const { checks } = await verifyOpportunity(userId, auth.plan, {
          projectId: row.project_id,
          type: row.type,
          targetType: row.target_type,
          targetValue: row.target_value,
          signals,
        });
        await saveOpportunityVerification(userId, id, checks);
        return checks;
      })();
      inFlightVerify.set(lockKey, promise);
      promise.finally(() => {
        if (inFlightVerify.get(lockKey) === promise) inFlightVerify.delete(lockKey);
      });
    }
    const checks = await promise;
    return NextResponse.json({ data: { id, verification: checks } });
  } catch (e) {
    // rank 复检经 searchRank → 用户套餐配额（QUOTA_EXCEEDED + used/limit/scope）、
    // 上游 SerpApi 额度（UPSTREAM_QUOTA）、超时等统一按 SerpApi 契约映射
    return serpApiErrorResponse(e);
  }
}

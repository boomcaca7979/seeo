// ===== /api/admin/payments/exceptions =====
// Owner Console：支付 / 权益异常订单列表与人工操作（仅 checkAdmin 可访问）
//
// GET  : 读取 orders 快照并筛选异常订单（永久拒绝已付款、会员未开通、补偿耗尽、
//        退款重算未完成、长期 pending、自动对账核验失败等）
// POST : 手动操作
//   - retry_membership      补开会员（recoverMembershipOrder，忽略 10min 冷却）
//   - reconcile             Creem 只读核验并安全对账（recoverPendingOrder）
//   - retry_refund_recompute 退款后会员重算（recoverRefundOrder）
//   - acknowledge           标记 lifecycle.paymentReview.status=acknowledged
//
// 所有操作都复用与 Cron 相同的单订单入口（租约 + 幂等 + 审计字段）。

import { NextResponse } from "next/server";
import { checkAdmin } from "@/lib/admin/auth";
import { getOrdersSnapshot } from "@/lib/admin/snapshot";
import { buildPaymentExceptionReport } from "@/lib/admin/payment-exceptions";
import { getAdminClient } from "@/lib/supabase/admin";
import { getOrderByOutTradeNo, parseOrderParam } from "@/lib/orders/service";
import { casUpdateOrderParam } from "@/lib/orders/param-cas";
import {
  recoverMembershipOrder,
  recoverPendingOrder,
  recoverRefundOrder,
  type RecoveryOutcome,
} from "@/lib/orders/recovery";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const OUT_TRADE_NO_RE = /^[A-Za-z0-9._-]{4,128}$/;

function asRecord(v: unknown): Record<string, unknown> | null {
  return typeof v === "object" && v !== null && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : null;
}

export async function GET() {
  const guard = await checkAdmin();
  if (!guard.ok) {
    return NextResponse.json({ error: guard.error, code: guard.code }, { status: guard.status });
  }
  const snapshot = await getOrdersSnapshot();
  if (!snapshot.available) {
    return NextResponse.json(
      {
        error: snapshot.error ?? "订单快照不可用",
        code: "SNAPSHOT_UNAVAILABLE",
      },
      { status: 503 }
    );
  }
  const report = buildPaymentExceptionReport(snapshot.rows, new Date());
  return NextResponse.json({
    data: {
      ...report,
      truncated: snapshot.truncated,
    },
  });
}

async function acknowledgePaymentReview(
  outTradeNo: string,
  actor: string
): Promise<
  | { ok: true }
  | { ok: false; status: number; code: string; error: string }
> {
  const admin = getAdminClient();
  if (!admin) {
    return {
      ok: false,
      status: 503,
      code: "ADMIN_CLIENT_UNAVAILABLE",
      error: "admin client 不可用",
    };
  }
  for (let attempt = 0; attempt < 3; attempt++) {
    const lookup = await getOrderByOutTradeNo(outTradeNo);
    if (lookup.kind === "failure") {
      return { ok: false, status: 503, code: "ORDER_QUERY_FAILED", error: lookup.reason };
    }
    if (lookup.kind !== "found") {
      return { ok: false, status: 404, code: "ORDER_NOT_FOUND", error: "订单不存在" };
    }
    const order = lookup.order;
    const param = parseOrderParam(order);
    const lifecycle = asRecord(param.lifecycle) ?? {};
    const review = asRecord(lifecycle.paymentReview);
    if (!review) {
      return {
        ok: false,
        status: 409,
        code: "NO_PAYMENT_REVIEW",
        error: "该订单没有待确认的人工处理记录",
      };
    }
    if (review.status === "resolved") {
      return { ok: false, status: 409, code: "ALREADY_RESOLVED", error: "该人工处理已解决" };
    }
    if (review.status === "acknowledged") return { ok: true };
    const nextParam = JSON.stringify({
      ...param,
      lifecycle: {
        ...lifecycle,
        paymentReview: {
          ...review,
          status: "acknowledged",
          acknowledgedAt: new Date().toISOString(),
          acknowledgedBy: actor,
        },
      },
    });
    const updated = await casUpdateOrderParam(admin, outTradeNo, order.param, nextParam);
    if (updated) return { ok: true };
  }
  return {
    ok: false,
    status: 409,
    code: "CAS_CONFLICT",
    error: "并发更新冲突，请刷新后重试",
  };
}

function outcomeHttpStatus(outcome: RecoveryOutcome): number {
  if (outcome.code === "ORDER_NOT_FOUND") return 404;
  if (outcome.code === "ADMIN_CLIENT_UNAVAILABLE" || outcome.code === "ORDER_QUERY_FAILED") {
    return 503;
  }
  return 200;
}

export async function POST(req: Request) {
  const guard = await checkAdmin();
  if (!guard.ok) {
    return NextResponse.json({ error: guard.error, code: guard.code }, { status: guard.status });
  }
  let body: { action?: unknown; outTradeNo?: unknown };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: "请求体格式错误", code: "INVALID_JSON" }, { status: 400 });
  }
  if (typeof body.outTradeNo !== "string" || !OUT_TRADE_NO_RE.test(body.outTradeNo)) {
    return NextResponse.json({ error: "订单号无效", code: "INVALID_OUT_TRADE_NO" }, { status: 400 });
  }
  const outTradeNo = body.outTradeNo;

  if (body.action === "acknowledge") {
    const result = await acknowledgePaymentReview(outTradeNo, guard.identity.userId);
    if (!result.ok) {
      return NextResponse.json(
        { error: result.error, code: result.code },
        { status: result.status }
      );
    }
    return NextResponse.json({ data: { acknowledged: true, outTradeNo } });
  }

  let outcome: RecoveryOutcome;
  if (body.action === "retry_membership") {
    outcome = await recoverMembershipOrder(outTradeNo, { ignoreGrace: true });
  } else if (body.action === "reconcile") {
    outcome = await recoverPendingOrder(outTradeNo, { source: "admin" });
  } else if (body.action === "retry_refund_recompute") {
    outcome = await recoverRefundOrder(outTradeNo);
  } else {
    return NextResponse.json({ error: "未知操作", code: "INVALID_ACTION" }, { status: 400 });
  }

  return NextResponse.json({ data: outcome }, { status: outcomeHttpStatus(outcome) });
}

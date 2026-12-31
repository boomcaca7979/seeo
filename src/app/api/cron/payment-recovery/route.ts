// ===== GET /api/cron/payment-recovery =====
// 支付补偿恢复任务（Bearer CRON_SECRET，fail-closed）：
//   1. 已支付但会员未开通（含 Creem 重试期结束后的订单）→ 幂等补开
//   2. 已退款但会员重算失败/未完成 → 幂等重算
//   3. 超期未付款 pending 订单 → 经 Creem 只读核验 Checkout 为 expired 后才标记失败（不删除订单）
// 不产生真实扣款/退款，不修改任何渠道配置。

import { NextResponse } from "next/server";
import { recoverPayments } from "@/lib/orders/recovery";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const authHeader = req.headers.get("authorization");
  const secret = process.env.CRON_SECRET;
  if (!secret || authHeader !== `Bearer ${secret}`) {
    return NextResponse.json({ error: "Unauthorized", code: "AUTH_REQUIRED" }, { status: 401 });
  }
  try {
    const data = await recoverPayments();
    return NextResponse.json({ data });
  } catch (err) {
    console.error("[PaymentRecoveryCron] 执行失败:", err);
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "recovery failed" },
      { status: 500 }
    );
  }
}

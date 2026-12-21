// ===== GET /api/admin/product-metrics?days=7|30|90 =====
// Owner Console 产品运营指标 JSON（checkAdmin fail-closed）。
// 仅返回聚合指标，不返回任何具体用户明细/邮箱/反馈正文。

import { NextResponse } from "next/server";
import { checkAdmin } from "@/lib/admin/auth";
import { getProductOpsMetrics, normalizeProductWindow } from "@/lib/analytics/product-metrics";
import { getFeedbackStats } from "@/lib/feedback/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const guard = await checkAdmin();
  if (!guard.ok) {
    return NextResponse.json({ error: guard.error, code: guard.code }, { status: guard.status });
  }
  const { searchParams } = new URL(req.url);
  const days = normalizeProductWindow(searchParams.get("days"));
  const metrics = await getProductOpsMetrics(days);
  const sinceIso = `${metrics.fromDay}T00:00:00.000Z`;
  const feedback = await getFeedbackStats(sinceIso);
  return NextResponse.json({
    data: {
      windowDays: metrics.windowDays,
      fromDay: metrics.fromDay,
      toDay: metrics.toDay,
      generatedAt: metrics.generatedAt,
      hasEvents: metrics.hasEvents,
      metrics,
      feedback,
    },
  });
}

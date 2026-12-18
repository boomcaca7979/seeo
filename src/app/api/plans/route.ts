// ===== GET /api/plans =====
// 返回所有套餐的完整信息（limits + display），供 Pricing / Settings 页面展示
// 公开接口，无需鉴权（套餐信息不属敏感数据）
// 数据来源：billing 层 getAllPlanInfo()，统一来源，前端不再硬编码

import { NextResponse } from "next/server";
import { getAllPlanInfo } from "@/lib/billing";
import { isPaymentCheckoutEnabled } from "@/lib/creem/config";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const plans = await getAllPlanInfo();
    // checkoutEnabled：收费总闸（默认关闭，fail-closed）的真实状态；前端仅据此决定 CTA 展示，
    // 服务端 create 路由仍会独立校验，前端无法绕过。
    return NextResponse.json({ data: plans, checkoutEnabled: isPaymentCheckoutEnabled() });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "获取套餐信息失败", code: "UPSTREAM_ERROR" },
      { status: 500 }
    );
  }
}

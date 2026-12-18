// ===== GET /api/account/usage =====
// 返回当前用户的套餐、订阅状态、用量、限制、Feature 开关
// 供 Settings 页面展示用量统计、套餐对比等
// 演示模式下返回 free 套餐的示例数据

import { NextResponse } from "next/server";
import { requireTursoIdentity } from "@/lib/identity/require-turso";
import { requireAuthOrDemo } from "@/lib/auth";
import { getCurrentUsage } from "@/lib/usage-service";
import { getFeaturesForPlan } from "@/lib/billing";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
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

  try {
    const [usage, features] = await Promise.all([
      getCurrentUsage(userId),
      getFeaturesForPlan(auth.plan),
    ]);
    return NextResponse.json({
      data: {
        plan: auth.plan,
        subscriptionStatus: auth.subscriptionStatus,
        usage,
        limits: auth.limits,
        features,
      },
    });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "查询用量失败", code: "UPSTREAM_ERROR" },
      { status: 500 }
    );
  }
}

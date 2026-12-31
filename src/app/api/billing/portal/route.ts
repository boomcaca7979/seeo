// ===== POST /api/billing/portal =====
// 会员订阅管理：为当前登录用户生成 Creem Customer Portal 链接（服务端调用 Creem API）。
//
// 安全约束：
//   - 必须登录（requireAuth）；未登录/演示模式一律 401
//   - customer_id 只能来自服务端可信数据库（resolveCreemCustomerIdForUser），
//     请求体/查询参数中携带的任何 customer_id / email 一律忽略
//   - API Key 只在服务端使用，绝不下发浏览器
//   - 返回的 Portal 链接是短期登录链接，不缓存、不持久化、不写日志
//   - 没有 Creem Customer ID 时返回 404 NO_BILLING_ACCOUNT（不用邮箱查询他人账单）
//
// 注意：不依赖 PAYMENTS_ENABLED —— 已有订阅的用户即使关闭新购，也应能管理/取消订阅。

import { NextResponse } from "next/server";
import { requireAuth } from "@/lib/auth";
import { getCreemConfig } from "@/lib/creem/config";
import { generateCreemCustomerPortalLink, CreemApiError } from "@/lib/creem/client";
import { resolveCreemCustomerIdForUser } from "@/lib/creem/customer";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE_HEADERS = { "Cache-Control": "no-store, private" } as const;

export async function POST(_req: Request) {
  // 注意：请求体/查询参数中的任何 customer_id / email 均被忽略，只使用登录态对应的数据库映射
  void _req;
  // 1. 登录校验（演示模式无真实用户，同样拒绝）
  const auth = await requireAuth();
  if (!auth.allowed || !auth.user?.id) {
    return NextResponse.json(
      { error: "请先登录后管理订阅", code: "AUTH_REQUIRED" },
      { status: 401, headers: NO_STORE_HEADERS }
    );
  }
  const userId = auth.user.id;

  // 2. 服务端解析当前用户绑定的 Creem Customer ID（忽略任何客户端传入的 customer_id）
  const resolved = await resolveCreemCustomerIdForUser(userId);
  if (resolved.kind === "failure") {
    console.error("[BillingPortal] 客户映射查询失败:", resolved.reason);
    return NextResponse.json(
      { error: "暂时无法查询账单账户，请稍后重试", code: "CUSTOMER_LOOKUP_FAILED" },
      { status: 503, headers: NO_STORE_HEADERS }
    );
  }
  if (resolved.kind === "none") {
    return NextResponse.json(
      {
        error: "当前账号没有关联的 Creem 订阅账户",
        code: "NO_BILLING_ACCOUNT",
      },
      { status: 404, headers: NO_STORE_HEADERS }
    );
  }

  // 3. Creem 配置（server-only API key）
  const config = getCreemConfig();
  if (!config) {
    return NextResponse.json(
      { error: "支付通道未配置", code: "PAYMENT_NOT_CONFIGURED" },
      { status: 503, headers: NO_STORE_HEADERS }
    );
  }

  // 4. 生成短期 Portal 登录链接
  try {
    const url = await generateCreemCustomerPortalLink(config, resolved.customerId);
    return NextResponse.json({ data: { url } }, { headers: NO_STORE_HEADERS });
  } catch (err) {
    const status = err instanceof CreemApiError ? err.status : 0;
    console.error("[BillingPortal] 生成 Portal 链接失败:", {
      userId,
      upstreamStatus: status,
    });
    return NextResponse.json(
      { error: "暂时无法打开订阅管理，请稍后重试", code: "PORTAL_LINK_FAILED" },
      { status: 502, headers: NO_STORE_HEADERS }
    );
  }
}

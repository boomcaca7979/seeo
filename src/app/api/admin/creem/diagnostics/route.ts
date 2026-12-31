// ===== R40 临时只读诊断路由（验证后删除）=====
// GET /api/admin/creem/diagnostics
// 仅 checkAdmin() 通过者可访问；只发起两次 Creem Live 商品只读 GET，
// 无数据库读写、无支付业务操作、无缓存、绝不输出任何密钥。

import { NextResponse } from "next/server";
import { checkAdmin } from "@/lib/admin/auth";
import { runCreemDiagnostics } from "@/lib/creem/diagnostics";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const revalidate = 0;
export const maxDuration = 20;

const NO_CACHE_HEADERS = {
  "Cache-Control": "no-store, private, max-age=0",
  Pragma: "no-cache",
};

export async function GET() {
  const guard = await checkAdmin();
  if (!guard.ok) {
    // 未授权：不得发起 Creem 请求
    return NextResponse.json(
      { error: guard.error, code: guard.code },
      { status: guard.status, headers: NO_CACHE_HEADERS }
    );
  }
  const result = await runCreemDiagnostics();
  return NextResponse.json(result.body, {
    status: result.httpStatus,
    headers: NO_CACHE_HEADERS,
  });
}

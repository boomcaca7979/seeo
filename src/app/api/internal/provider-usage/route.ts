// ===== GET /api/internal/provider-usage =====
// 内部读取的 Provider 用量/成本统计（fail-closed：Bearer CRON_SECRET，与 cron/funnel 同一防线）。
// 支持 groupBy=provider|module|user|day|month 与 from/to/userId/provider/module 过滤。
// 单价未知一律返回 Unknown，不输出编造金额。

import { NextResponse } from "next/server";
import {
  getProviderUsageSummary,
  PROVIDER_PRICES,
  type ProviderUsageGroupBy,
} from "@/lib/observability/provider-usage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const GROUP_BYS: readonly ProviderUsageGroupBy[] = ["provider", "module", "user", "day", "month"];

export async function GET(req: Request) {
  const authHeader = req.headers.get("authorization");
  const secret = process.env.CRON_SECRET;
  if (!secret || authHeader !== `Bearer ${secret}`) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  const { searchParams } = new URL(req.url);
  const rawGroup = searchParams.get("groupBy") ?? "provider";
  const groupBy: ProviderUsageGroupBy = (GROUP_BYS as readonly string[]).includes(rawGroup)
    ? (rawGroup as ProviderUsageGroupBy)
    : "provider";
  const filter = {
    from: searchParams.get("from"),
    to: searchParams.get("to"),
    userId: searchParams.get("userId"),
    provider: searchParams.get("provider"),
    module: searchParams.get("module"),
  };

  try {
    const summary = await getProviderUsageSummary(filter, groupBy);
    return NextResponse.json({
      data: {
        ...summary,
        unitPriceCatalog: Object.fromEntries(
          Object.entries(PROVIDER_PRICES).map(([key, value]) => [
            key,
            {
              unit: value.unit,
              unitPriceUsd: value.unitPriceUsd,
              status: value.status,
              note: value.note,
            },
          ])
        ),
      },
    });
  } catch {
    return NextResponse.json({ error: "query failed" }, { status: 500 });
  }
}

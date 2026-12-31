// ===== Creem Customer ID 解析（服务端可信来源）=====
// 账单门户必须严格绑定当前登录用户：
//   - 只接受经过鉴权的 userId，绝不接受客户端传入的 customer_id / email；
//   - 优先读取本地 Creem 客户快照（creem_customers.user_id，由签名 Webhook 写入）；
//   - 快照不可用/未命中时回退到该用户自己的 Creem 订单 param.creem.customerId；
//   - 不使用邮箱反查（防止把他人账单暴露给同邮箱/伪造邮箱）；
//   - 找不到返回 null，由调用方展示「未找到账单账户」状态。

import { getAdminClient } from "@/lib/supabase/admin";
import { getAdapter } from "@/lib/db/migrations";

function validCustomerId(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const trimmed = v.trim();
  // Creem customer id 形如 cust_xxx；只接受安全字符，避免注入/异常值进入 API 调用
  if (!trimmed || !/^[A-Za-z0-9_-]{3,128}$/.test(trimmed)) return null;
  return trimmed;
}

function extractCustomerIdFromOrderParam(param: unknown): string | null {
  if (typeof param !== "string" || !param) return null;
  try {
    const parsed = JSON.parse(param) as { creem?: { customerId?: unknown } } | null;
    return validCustomerId(parsed?.creem?.customerId);
  } catch {
    return null;
  }
}

/**
 * 解析当前用户在 Creem 的 customer_id。
 * 任一数据源故障都不代表「没有客户」：这里返回 null 前会抛错吗？
 * 不会 —— 调用方需要区分「确认无账单账户（404）」与「查询故障（503）」，
 * 因此由 resolveCreemCustomerIdForUser 返回 discriminated result。
 */
export async function resolveCreemCustomerIdForUser(userId: string): Promise<
  | { kind: "found"; customerId: string; source: "snapshot" | "order" }
  | { kind: "none" }
  | { kind: "failure"; reason: string }
> {
  if (!userId) return { kind: "none" };
  let lastFailure: string | null = null;

  // 1) Turso 客户快照（Webhook 写入 user_id ↔ customer_id）
  try {
    const db = await getAdapter();
    const row = (await db.get(
      `SELECT creem_customer_id FROM creem_customers
        WHERE user_id = ?
        ORDER BY updated_at DESC, first_seen_at DESC
        LIMIT 1`,
      [userId]
    )) as { creem_customer_id?: string } | undefined;
    const id = validCustomerId(row?.creem_customer_id);
    if (id) return { kind: "found", customerId: id, source: "snapshot" };
  } catch (err) {
    lastFailure = err instanceof Error ? err.message : String(err);
    console.error("[CreemCustomer] 客户快照查询失败:", lastFailure);
  }

  // 2) 回退到该用户自己的 Creem 订单 param（仍需 userId 过滤，绝不跨用户）
  try {
    const admin = getAdminClient();
    if (!admin) {
      return {
        kind: "failure",
        reason: lastFailure ?? "SUPABASE_SERVICE_ROLE_KEY 缺失",
      };
    }
    const { data, error } = await admin
      .from("orders")
      .select("param")
      .eq("user_id", userId)
      .eq("payment_channel", "creem")
      .order("created_at", { ascending: false })
      .limit(20);
    if (error) {
      return { kind: "failure", reason: error.message };
    }
    const rows = (data as Array<{ param?: string | null }> | null) ?? [];
    for (const row of rows) {
      const id = extractCustomerIdFromOrderParam(row.param);
      if (id) return { kind: "found", customerId: id, source: "order" };
    }
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    return { kind: "failure", reason };
  }

  // 数据源都可用但确实没有 customer_id：确认无账单账户
  return lastFailure ? { kind: "failure", reason: lastFailure } : { kind: "none" };
}

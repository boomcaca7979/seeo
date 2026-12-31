// ===== orders.param 并发安全更新（CAS，复用现有 param 列，不新增表）=====
// 背景（R38.2）：
//   - 补偿任务（Cron / 管理员重试 / 支付结果页对账）可能被重复或并发触发；
//   - 部分退款可能并发到达，累计退款台账不能丢、不能重复累计；
//   - 这些都要求「读改写」必须是原子的：用 param 列的旧值做 compare-and-swap
//     （PostgREST UPDATE ... WHERE param = <旧字符串>），失败即说明有并发现场，由调用方重读。
//
// 说明：
//   - param 为 text 列（0008 迁移），空值用 IS NULL 条件；
//   - 不修改 orders 表结构，不需要数据库迁移；
//   - 锁只是租约（lease），进程崩溃/超时后自然过期，不会永久卡死订单。

import { randomUUID } from "node:crypto";
import { getAdminClient } from "@/lib/supabase/admin";
import {
  getOrderByOutTradeNo,
  parseOrderParam,
  type OrderRecord,
} from "./service";

type AdminClient = NonNullable<ReturnType<typeof getAdminClient>>;

export function asRecord(v: unknown): Record<string, unknown> | null {
  return typeof v === "object" && v !== null && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : null;
}

/**
 * 条件更新 orders.param：仅当 param 仍等于 baseParam 时写入 nextParam。
 * 返回 true=写入成功（本调用是唯一赢家）；false=并发冲突或写入失败（调用方需重读/重试）。
 */
export async function casUpdateOrderParam(
  admin: AdminClient,
  outTradeNo: string,
  baseParam: string | null,
  nextParam: string
): Promise<boolean> {
  try {
    const base = admin
      .from("orders")
      .update({ param: nextParam })
      .eq("out_trade_no", outTradeNo);
    const filtered = baseParam === null ? base.is("param", null) : base.eq("param", baseParam);
    const { data, error } = await filtered.select("out_trade_no").single();
    if (error) {
      if (error.code !== "PGRST116") {
        console.error("[Orders] CAS 更新 param 失败:", outTradeNo, error.message);
      }
      return false;
    }
    return !!data;
  } catch (err) {
    console.error("[Orders] CAS 更新 param 异常:", outTradeNo, err);
    return false;
  }
}

/**
 * 合并写入 orders.param.lifecycle（CAS 重试，保留 param 其它字段）。
 * 用于写入人工处理标记 / 恢复耗尽标记 / 对账结果，绝不覆盖 membership、refunds 等台账。
 */
export async function patchOrderLifecycle(
  admin: AdminClient,
  outTradeNo: string,
  patch: Record<string, unknown>
): Promise<boolean> {
  for (let attempt = 0; attempt < 3; attempt++) {
    const lookup = await getOrderByOutTradeNo(outTradeNo);
    if (lookup.kind !== "found") return false;
    const order = lookup.order;
    const param = parseOrderParam(order);
    const lifecycle = { ...(asRecord(param.lifecycle) ?? {}), ...patch };
    const nextParam = JSON.stringify({ ...param, lifecycle });
    if (await casUpdateOrderParam(admin, outTradeNo, order.param, nextParam)) return true;
  }
  console.error("[Orders] 写入 lifecycle 标记 CAS 多次冲突:", outTradeNo);
  return false;
}

export interface RecoveryLockInfo {
  token: string;
  action: string;
  acquiredAt: string;
  expiresAt: string;
}

/** 订单当前是否被其它补偿任务持有未过期租约 */
export function isOrderRecoveryLocked(order: OrderRecord, now: Date): boolean {
  const recovery = asRecord(parseOrderParam(order).recovery);
  const lock = asRecord(recovery?.lock);
  if (!lock || typeof lock.expiresAt !== "string") return false;
  const expires = Date.parse(lock.expiresAt);
  return Number.isFinite(expires) && expires > now.getTime();
}

/**
 * 任务认领：为订单写入租约（CAS）。返回 null 表示订单已被其它任务锁定或并发冲突，
 * 调用方必须跳过本次处理（不得执行任何权益/退款写入）。
 */
export async function acquireOrderRecoveryLock(
  admin: AdminClient,
  order: OrderRecord,
  action: string,
  now: Date,
  ttlMs: number
): Promise<{ token: string; expiresAt: string } | null> {
  if (isOrderRecoveryLocked(order, now)) return null;
  const token = randomUUID();
  const nowMs = now.getTime();
  const expiresAt = new Date(nowMs + ttlMs).toISOString();
  const param = parseOrderParam(order);
  const recovery = asRecord(param.recovery) ?? {};
  const lock: RecoveryLockInfo = {
    token,
    action,
    acquiredAt: new Date(nowMs).toISOString(),
    expiresAt,
  };
  const nextParam = JSON.stringify({ ...param, recovery: { ...recovery, lock } });
  const ok = await casUpdateOrderParam(admin, order.out_trade_no, order.param, nextParam);
  return ok ? { token, expiresAt } : null;
}

/**
 * 释放租约：只有当前锁 token 仍是自己的才移除（CAS 重试，保留其它字段）。
 * 释放失败不影响业务结果 —— 租约到期自然失效。
 */
export async function releaseOrderRecoveryLock(
  admin: AdminClient,
  outTradeNo: string,
  token: string
): Promise<boolean> {
  for (let attempt = 0; attempt < 3; attempt++) {
    const lookup = await getOrderByOutTradeNo(outTradeNo);
    if (lookup.kind !== "found") return false;
    const order = lookup.order;
    const param = parseOrderParam(order);
    const recovery = asRecord(param.recovery);
    const lock = asRecord(recovery?.lock);
    if (!lock || lock.token !== token) return true; // 锁已释放/被接手，不再处理
    const restRecovery: Record<string, unknown> = { ...(recovery ?? {}) };
    delete restRecovery.lock;
    const nextParamObj: Record<string, unknown> = { ...param };
    if (Object.keys(restRecovery).length > 0) {
      nextParamObj.recovery = restRecovery;
    } else {
      delete nextParamObj.recovery;
    }
    if (
      await casUpdateOrderParam(
        admin,
        outTradeNo,
        order.param,
        JSON.stringify(nextParamObj)
      )
    ) {
      return true;
    }
  }
  console.error("[Orders] 释放恢复锁 CAS 多次冲突:", outTradeNo);
  return false;
}

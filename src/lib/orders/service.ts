// ===== 订单服务层 =====
// 统一处理订单的创建、完成、退款逻辑
// 所有"支付成功后开通会员"的逻辑都通过 completeOrder 完成
// 支付回调 / 订单查询均调用同一个 completeOrder，避免逻辑差异

import { randomUUID } from "node:crypto";
import { getAdminClient } from "@/lib/supabase/admin";
import { PLAN_PRICING, CUSTOM_SERVICE_PLAN, type PurchaseType, type CheckoutPlan } from "@/lib/billing";
import type { PlanTier } from "@/lib/auth";

/** 订单支付方式（orders.payment_channel 历史数据值：alipay/wxpay 为 Yaolipay 历史订单，creem 为 Creem 订单） */
export type PaymentChannel = "alipay" | "wxpay" | "creem";

/** 订单支付状态（orders.payment_status） */
export type OrderStatus = "pending" | "paid" | "failed" | "refunded";

/** 订单记录（与 0008_orders_table.sql 一一对应；0012 迁移后 plan 增加 custom） */
export interface OrderRecord {
  id: string;
  user_id: string;
  out_trade_no: string;
  trade_no: string | null;
  api_trade_no: string | null;
  plan: CheckoutPlan;
  amount: number;
  currency: string;
  payment_channel: PaymentChannel | null;
  payment_status: OrderStatus;
  paid_at: string | null;
  refund_status: "pending" | "succeeded" | "failed" | null;
  refund_amount: number | null;
  refunded_at: string | null;
  period_type: string | null;
  period_end: string | null;
  clientip: string | null;
  param: string | null;
  created_at: string;
  updated_at: string;
}

/**
 * 生成唯一商户订单号
 * 格式：S{yyyyMMddHHmmss}{6位随机}
 */
export function generateOutTradeNo(): string {
  const now = new Date();
  const pad = (n: number) => n.toString().padStart(2, "0");
  const date =
    now.getFullYear().toString() +
    pad(now.getMonth() + 1) +
    pad(now.getDate()) +
    pad(now.getHours()) +
    pad(now.getMinutes()) +
    pad(now.getSeconds());
  const rand = Math.random().toString(36).slice(2, 8).toUpperCase();
  return `S${date}${rand}`;
}

/**
 * 创建本地 pending 订单
 * 在调用支付渠道下单接口之前先创建本地订单
 * purchaseType 与 Creem 元数据写入 param 字段（JSON），复用现有列，不改变表结构
 */
export async function createPendingOrder(args: {
  userId: string;
  plan: CheckoutPlan;
  /** 唯一可创建渠道：Creem（历史 alipay/wxpay 仅用于读取既有订单，不允许新建） */
  paymentChannel: "creem";
  clientIp: string;
  purchaseType?: PurchaseType;
}): Promise<{ order: OrderRecord; error?: string } | null> {
  const admin = getAdminClient();
  if (!admin) {
    console.error("[Orders] getAdminClient 返回 null，SUPABASE_SERVICE_ROLE_KEY 可能缺失");
    return { order: null as unknown as OrderRecord, error: "admin client 不可用（SUPABASE_SERVICE_ROLE_KEY 缺失）" };
  }

  const pricing = PLAN_PRICING[args.plan];
  if (!pricing) {
    console.error("[Orders] PLAN_PRICING 未配置:", args.plan);
    return { order: null as unknown as OrderRecord, error: "套餐价格未配置" };
  }

  const outTradeNo = generateOutTradeNo();
  // 金额由服务端定价表决定（Creem 时代为 USD；历史 Yaolipay 订单为 CNY）
  // amount 写入 orders 表后，webhook/refund 均以 order.amount 为准
  const amount = pricing.amountCents / 100;

  try {
    const { data, error } = await admin
      .from("orders")
      .insert({
        user_id: args.userId,
        out_trade_no: outTradeNo,
        plan: args.plan,
        amount,
        currency: pricing.currency,
        payment_channel: args.paymentChannel,
        payment_status: "pending",
        period_type: args.plan === CUSTOM_SERVICE_PLAN ? "custom" : `${pricing.periodDays}d`,
        clientip: args.clientIp,
        param: args.purchaseType
          ? JSON.stringify({ purchase_type: args.purchaseType })
          : null,
      })
      .select()
      .single();

    if (error || !data) {
      console.error("[Orders] 创建 pending 订单失败:", error?.message);
      console.log("[Orders] ERROR_DETAIL:", JSON.stringify({ code: error?.code, message: error?.message, details: error?.details, hint: error?.hint }));
      return { order: null as unknown as OrderRecord, error: error?.message ?? "数据库插入返回空数据" };
    }

    return { order: data as unknown as OrderRecord };
  } catch (err) {
    console.error("[Orders] 创建 pending 订单异常:", err);
    console.log("[Orders] EXCEPTION_DETAIL:", err instanceof Error ? err.message : String(err));
    return { order: null as unknown as OrderRecord, error: err instanceof Error ? err.message : "数据库写入异常" };
  }
}

/**
 * 订单查询三态。
 * failure（admin 客户端不可用 / PostgREST 报错 / 请求抛异常）绝不能塌成 absent：
 * 一旦塌成「查不到 = 没有这个订单」，webhook 就会对支付成功事件返回 200 确认收货，
 * Creem 停止重投，已付款用户的会员开通永久丢失。
 */
export type OrderLookupResult =
  | { kind: "found"; order: OrderRecord }
  | { kind: "absent" }
  /** 订单存在但不属于当前用户（对外仍是 403，不回传任何订单内容） */
  | { kind: "foreign" }
  | { kind: "failure"; reason: string };

/** SUPABASE_SERVICE_ROLE_KEY 缺失等：依赖不可用，属于故障而非「没有数据」 */
export const ADMIN_CLIENT_UNAVAILABLE = "ADMIN_CLIENT_UNAVAILABLE";

/** PostgREST 对 .single() 命中 0 行（或多行）返回的固定错误码 */
const SINGLE_ROW_NO_MATCH = "PGRST116";

type PostgrestErrorLike = { code?: string; message?: string } | null | undefined;

/** 把一次「条件查询」的真实结果映射为三态；只有 PGRST116（0 行）才是 absent */
function lookupFromSingle(
  data: Record<string, unknown> | null,
  error: PostgrestErrorLike
): OrderLookupResult {
  if (error) {
    if (data === null && error.code === SINGLE_ROW_NO_MATCH) return { kind: "absent" };
    return { kind: "failure", reason: error.message ?? "ORDER_QUERY_FAILED" };
  }
  if (!data) return { kind: "absent" };
  return { kind: "found", order: data as unknown as OrderRecord };
}

/** limit(1) 型查询（按订阅号 / 渠道订单号定位）：空数组才是 absent */
function lookupFromList(
  rows: Array<Record<string, unknown>> | null,
  error: PostgrestErrorLike
): OrderLookupResult {
  if (error) return { kind: "failure", reason: error.message ?? "ORDER_QUERY_FAILED" };
  const row = rows?.[0];
  if (!row) return { kind: "absent" };
  return { kind: "found", order: row as unknown as OrderRecord };
}

function lookupFromException(err: unknown): OrderLookupResult {
  return { kind: "failure", reason: err instanceof Error ? err.message : String(err) };
}

/**
 * 根据 out_trade_no 查询订单（三态）
 */
export async function getOrderByOutTradeNo(
  outTradeNo: string
): Promise<OrderLookupResult> {
  const admin = getAdminClient();
  if (!admin) return { kind: "failure", reason: ADMIN_CLIENT_UNAVAILABLE };
  try {
    const { data, error } = await admin
      .from("orders")
      .select("*")
      .eq("out_trade_no", outTradeNo)
      .single();
    return lookupFromSingle(data as Record<string, unknown> | null, error);
  } catch (err) {
    return lookupFromException(err);
  }
}

/**
 * 「按用户查订单」的结果：四种情况必须分开，不能把依赖故障说成订单不存在。
 * - found：确实是这个用户的订单；
 * - absent：库里没有这个订单号；
 * - foreign：订单存在但属于别的账号（对外与 absent 一样不返回订单内容，状态码用 403）；
 * - failure：服务故障，调用方必须返回 5xx，让支付结果页显示「暂时无法确认」，
 *   而不是「未找到订单，请重新购买」。
 */
export async function getOrderByOutTradeNoForUser(
  outTradeNo: string,
  userId: string
): Promise<OrderLookupResult> {
  const admin = getAdminClient();
  if (!admin) return { kind: "failure", reason: ADMIN_CLIENT_UNAVAILABLE };
  try {
    const { data, error } = await admin
      .from("orders")
      .select("*")
      .eq("out_trade_no", outTradeNo)
      .eq("user_id", userId)
      .single();
    const own = lookupFromSingle(data as Record<string, unknown> | null, error);
    if (own.kind !== "absent") return own;
    // 只在「本用户查不到」这条少见的分支上再判一次：区分订单不存在 / 属于他人。
    // 探测本身故障时仍按 absent 处理 —— 第一次按 user_id 的查询已确证「这不是你的订单」，
    // 探测只用于区分 404/403，不能因探测失败把明确结果升级成 503。
    const probe = await getOrderByOutTradeNo(outTradeNo);
    if (probe.kind === "found") return { kind: "foreign" };
    if (probe.kind === "failure") {
      console.warn("[Orders] 订单归属探测失败，按「订单不属于当前用户」处理:", probe.reason);
    }
    return { kind: "absent" };
  } catch (err) {
    return lookupFromException(err);
  }
}

/**
 * 比较金额是否一致（整数 cents 比较，避免浮点精度问题）
 */
export function amountsMatch(a: number, b: number): boolean {
  return Math.round(a * 100) === Math.round(b * 100);
}

/** 解析订单 param 字段（JSON 字符串）为对象；非法/空返回 {} */
export function parseOrderParam(order: OrderRecord): Record<string, unknown> {
  if (!order.param) return {};
  try {
    const v = JSON.parse(order.param);
    return typeof v === "object" && v !== null ? (v as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/**
 * 读取订单已记录的 Creem Checkout ID。
 * 兼容历史写入的两种键：`checkoutId`（webhook/completeOrder）与 `checkout_id`（create 路由旧写法）。
 * 只用于服务端查询/对账，绝不接受任何客户端传入的 checkout id。
 */
export function getOrderCreemCheckoutId(order: OrderRecord): string | null {
  const creem = asRecord(parseOrderParam(order).creem);
  const v = creem?.checkoutId ?? creem?.checkout_id;
  return typeof v === "string" && v.trim() ? v.trim() : null;
}

/**
 * 订单写入类操作的失败语义。
 * retryable=true：本次处理没有安全落库，调用方（webhook）必须返回 5xx 让渠道重投；
 * retryable=false：永久性拒绝（订单不存在、金额不符），重投也不会成功。
 */
export type OrderServiceFailureCode =
  | "ADMIN_CLIENT_UNAVAILABLE"
  | "ORDER_QUERY_FAILED"
  | "ORDER_NOT_FOUND"
  | "AMOUNT_MISMATCH"
  | "PLAN_PRICING_MISSING"
  | "ORDER_UPDATE_FAILED"
  | "ORDER_NOT_PAYABLE"
  | "REFUND_AMOUNT_EXCEEDS"
  | "REFUND_AMOUNT_INVALID"
  | "MEMBERSHIP_RPC_FAILED"
  | "MEMBERSHIP_RECOMPUTE_FAILED"
  | "MEMBERSHIP_RECOMPUTE_IN_PROGRESS"
  | "MEMBERSHIP_REJECTED"
  | "PLAN_DOWNGRADE_NOT_ALLOWED"
  | "MEMBERSHIP_PERMANENT_IMMUTABLE"
  | "ORDER_REFUNDED"
  | "ORDER_REFUND_PENDING"
  | "ORDER_PLAN_MISMATCH"
  | "ORDER_USER_MISMATCH"
  | "ORDER_CHANNEL_NOT_CREEM"
  | "ORDER_AMOUNT_INVALID"
  | "ORDER_CURRENCY_INVALID"
  | "ORDER_NOT_PAID"
  | "INVALID_PLAN"
  | "INVALID_USER_ID"
  | "INVALID_PERIOD_END"
  | "INVALID_ORDER_REFERENCE"
  | "USER_NOT_FOUND";

/** 会员权益结果（与「订单是否已支付」分开记录） */
export type MembershipOutcome =
  | "granted"        // 本次调用真实开通/延长了会员周期
  | "already_granted" // 此前已开通（幂等命中）
  | "failed"         // 临时失败，可重试（订单已 paid）
  | "rejected"       // 永久拒绝（降级被拒 / 永久授权不可改写 / 订单状态冲突等）
  | "not_applicable"; // 无会员周期（定制服务、退款处理等）

/** 退款分类结果 */
export type RefundClassification = "full" | "partial" | "duplicate" | "none";

export interface OrderServiceResult {
  ok: boolean;
  order: OrderRecord | null;
  opened: boolean;
  error?: string;
  code?: OrderServiceFailureCode | string;
  retryable?: boolean;
  /** 订单支付状态是否已确认为 paid（即使后续会员开通失败） */
  orderPaid?: boolean;
  /** 会员权益独立结果 */
  membership?: MembershipOutcome;
  /** 退款分类（仅退款路径返回） */
  refund?: RefundClassification;
  /** 退款后会员重算状态 */
  membershipRecompute?: "pending" | "done" | "failed" | "not_needed";
}

/** 会员开通/订阅同步标记（持久化在 orders.param.creem.membership，不改表结构） */
export interface MembershipMarker {
  status: "pending" | "granted" | "failed" | "rejected";
  attempts: number;
  lastAttemptAt: string;
  code?: string;
  reason?: string;
  periodEnd?: string;
  grantedAt?: string;
}

/** 退款后重算标记（持久化在 orders.param.refund_recompute） */
export interface RefundRecomputeMarker {
  status: "pending" | "done";
  attempts: number;
  at: string;
  lastError?: string;
  /** 单飞租约持有者（并发退款事件/补偿任务只允许一个执行重算） */
  owner?: string;
  /** 租约到期时间（ISO）；到期后其它任务可接手 */
  leaseUntil?: string;
}

export interface RefundLedgerItem {
  amountCents: number;
  currency: string;
  transactionId: string | null;
  transactionAmountPaidCents: number | null;
  denominatorCents: number | null;
  at: string;
}

/** 会员补偿重试上限（Creem 自动重试之外的服务端补偿） */
export const MEMBERSHIP_RECOVERY_MAX_ATTEMPTS = 24;
/** 退款重算补偿重试上限 */
export const REFUND_RECOMPUTE_MAX_ATTEMPTS = 24;

/** 会员 RPC 永久性业务拒绝（重试不会成功） */
const PERMANENT_MEMBERSHIP_ERROR_CODES = [
  "PLAN_DOWNGRADE_NOT_ALLOWED",
  "MEMBERSHIP_PERMANENT_IMMUTABLE",
  "ORDER_REFUNDED",
  "ORDER_REFUND_PENDING",
  "ORDER_PLAN_MISMATCH",
  "ORDER_USER_MISMATCH",
  "ORDER_CHANNEL_NOT_CREEM",
  "ORDER_AMOUNT_INVALID",
  "ORDER_CURRENCY_INVALID",
  "ORDER_NOT_PAID",
  "INVALID_PLAN",
  "INVALID_USER_ID",
  "INVALID_PERIOD_END",
  "INVALID_ORDER_REFERENCE",
  "USER_NOT_FOUND",
] as const;

type AdminClient = NonNullable<ReturnType<typeof getAdminClient>>;

function asRecord(v: unknown): Record<string, unknown> | null {
  return typeof v === "object" && v !== null && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : null;
}

function validIso(v: unknown): string | undefined {
  return typeof v === "string" && !Number.isNaN(Date.parse(v)) ? v : undefined;
}

export function getMembershipMarker(order: OrderRecord): MembershipMarker | null {
  const creem = asRecord(parseOrderParam(order).creem);
  const m = asRecord(creem?.membership);
  if (!m || typeof m.status !== "string") return null;
  const allowed: MembershipMarker["status"][] = ["pending", "granted", "failed", "rejected"];
  if (!allowed.includes(m.status as MembershipMarker["status"])) return null;
  return {
    status: m.status as MembershipMarker["status"],
    attempts: typeof m.attempts === "number" && Number.isFinite(m.attempts) ? m.attempts : 0,
    lastAttemptAt: typeof m.lastAttemptAt === "string" ? m.lastAttemptAt : "",
    ...(typeof m.code === "string" ? { code: m.code } : {}),
    ...(typeof m.reason === "string" ? { reason: m.reason } : {}),
    ...(typeof m.periodEnd === "string" ? { periodEnd: m.periodEnd } : {}),
    ...(typeof m.grantedAt === "string" ? { grantedAt: m.grantedAt } : {}),
  };
}

export function getRefundRecomputeMarker(order: OrderRecord): RefundRecomputeMarker | null {
  const m = asRecord(parseOrderParam(order).refund_recompute);
  if (!m || typeof m.status !== "string") return null;
  if (m.status !== "pending" && m.status !== "done") return null;
  return {
    status: m.status,
    attempts: typeof m.attempts === "number" && Number.isFinite(m.attempts) ? m.attempts : 0,
    at: typeof m.at === "string" ? m.at : "",
    ...(typeof m.lastError === "string" ? { lastError: m.lastError } : {}),
  };
}

function storedPeriodEnd(order: OrderRecord): string | undefined {
  const param = parseOrderParam(order);
  const creem = asRecord(param.creem);
  return validIso(getMembershipMarker(order)?.periodEnd) ?? validIso(creem?.periodEnd) ?? validIso(creem?.period_end);
}

function isExpiredLifecycleOrder(order: OrderRecord): boolean {
  const lifecycle = asRecord(parseOrderParam(order).lifecycle);
  return lifecycle?.expired === true;
}

function buildParamWithMembership(
  baseParamRaw: string | null,
  marker: MembershipMarker,
  creemPatch?: Record<string, unknown>
): string {
  let base: Record<string, unknown> = {};
  if (baseParamRaw) {
    try {
      const parsed = JSON.parse(baseParamRaw);
      base = asRecord(parsed) ?? {};
    } catch {
      base = {};
    }
  }
  const creem = { ...(asRecord(base.creem) ?? {}) };
  if (creemPatch) Object.assign(creem, creemPatch);
  creem.membership = marker;
  return JSON.stringify({ ...base, creem });
}

function buildParamWithRefundRecompute(
  baseParamRaw: string | null,
  marker: RefundRecomputeMarker
): string {
  let base: Record<string, unknown> = {};
  if (baseParamRaw) {
    try {
      const parsed = JSON.parse(baseParamRaw);
      base = asRecord(parsed) ?? {};
    } catch {
      base = {};
    }
  }
  return JSON.stringify({ ...base, refund_recompute: marker });
}

function normalizeRefundState(v: unknown): { items: Record<string, RefundLedgerItem> } {
  const rec = asRecord(v);
  const rawItems = asRecord(rec?.items) ?? {};
  const items: Record<string, RefundLedgerItem> = {};
  for (const [k, raw] of Object.entries(rawItems)) {
    const it = asRecord(raw);
    if (!it) continue;
    const amount = Number(it.amountCents);
    if (!Number.isFinite(amount) || amount <= 0) continue;
    items[k] = {
      amountCents: amount,
      currency: String(it.currency ?? "").toUpperCase(),
      transactionId: typeof it.transactionId === "string" ? it.transactionId : null,
      transactionAmountPaidCents:
        typeof it.transactionAmountPaidCents === "number" ? it.transactionAmountPaidCents : null,
      denominatorCents: typeof it.denominatorCents === "number" ? it.denominatorCents : null,
      at: typeof it.at === "string" ? it.at : "",
    };
  }
  return { items };
}

/** 会员开通/退款标记写入失败只影响可观测性，不抛出掩盖真实业务结果 */
async function writeOrderParam(
  admin: AdminClient,
  outTradeNo: string,
  paramStr: string
): Promise<boolean> {
  try {
    const { error } = await admin
      .from("orders")
      .update({ param: paramStr })
      .eq("out_trade_no", outTradeNo);
    if (error) {
      console.error("[Orders] 写入订单 param 标记失败:", outTradeNo, error.message);
      return false;
    }
    return true;
  } catch (err) {
    console.error("[Orders] 写入订单 param 标记异常:", outTradeNo, err);
    return false;
  }
}

/**
 * orders.param 的 CAS 条件更新（仅当 param 仍等于 baseParam 时写入）。
 * 退款台账 / 重算标记并发安全的基础：并发写入只有一个赢家，输家重读后基于最新台账重算。
 */
async function casUpdateOrderParamInService(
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

function serviceFailure(
  code: OrderServiceFailureCode,
  error: string,
  retryable: boolean,
  order: OrderRecord | null = null
): OrderServiceResult {
  return { ok: false, order, opened: false, error, code, retryable };
}

/**
 * 完成订单：支付成功后的统一开通会员逻辑
 *
 * 幂等设计：
 *   1. 查询订单当前状态
 *   2. 如果已经是 paid/refunded，直接返回（不重复开通）
 *   3. 使用条件 UPDATE（WHERE payment_status='pending'）保证并发安全
 *   4. 更新成功后调用 RPC 原子更新 profiles：
 *      - Creem 订阅订单（periodEndIso 提供）：set_membership_period 按渠道实际周期设置
 *      - 其他订单：extend_membership 按 periodDays 延长
 *
 * 并发安全（B1 修复）：
 *   会员周期通过 PostgreSQL RPC 原子更新，
 *   使用 FOR UPDATE 行锁串行化同一用户的并发续费。
 *   不再在 JS 层读取 current_period_end 后计算，避免读到旧值。
 */
export async function completeOrder(args: {
  outTradeNo: string;
  /** 支付渠道订单号（Creem: ord_ 开头） */
  tradeNo?: string;
  /** 渠道侧订阅/会话 ID（Creem 订阅: sub_ 开头，存 api_trade_no 列） */
  apiTradeNo?: string;
  paidAmount: number;
  /**
   * 渠道返回的订阅周期结束时间（ISO）。
   * 提供时（Creem 订阅订单）使用 set_membership_period RPC 按渠道实际周期设置会员，
   * 而不是用 periodDays 自行换算。
   */
  periodEndIso?: string;
  /** Creem 元数据（写入 param JSON，供后续 webhook 匹配订阅/交易） */
  creem?: {
    checkoutId?: string;
    customerId?: string;
    subscriptionId?: string;
    transactionId?: string;
  };
  /** 内部补偿用：即使订单已 paid 且无失败标记，也强制尝试一次会员开通（cron 恢复历史遗漏） */
  forceMembershipRetry?: boolean;
}): Promise<OrderServiceResult> {
  const admin = getAdminClient();
  if (!admin) {
    return serviceFailure("ADMIN_CLIENT_UNAVAILABLE", "admin client 不可用", true);
  }

  // 1. 查询订单：故障与「不存在」是两件事，只有后者可以永久放弃
  const lookup = await getOrderByOutTradeNo(args.outTradeNo);
  if (lookup.kind === "failure") {
    console.error("[Orders] completeOrder 订单查询失败:", args.outTradeNo, lookup.reason);
    return serviceFailure("ORDER_QUERY_FAILED", `订单查询失败：${lookup.reason}`, true);
  }
  if (lookup.kind !== "found") {
    return serviceFailure("ORDER_NOT_FOUND", "订单不存在", false);
  }
  const order = lookup.order;

  // 2a. 已退款：幂等返回；若退款后会员重算未完成（竞态或 RPC 失败），补做重算
  if (order.payment_status === "refunded") {
    const recomputeMarker = getRefundRecomputeMarker(order);
    if (recomputeMarker && recomputeMarker.status !== "done") {
      const recomputed = await runRefundRecompute(admin, order);
      return { ...recomputed, refund: "full" };
    }
    return {
      ok: true,
      order,
      opened: false,
      orderPaid: true,
      membership: "not_applicable",
      ...(recomputeMarker?.status === "done" ? { membershipRecompute: "done" as const } : {}),
    };
  }

  // 2b. 已支付：不重复标记 paid；仅当上次会员开通失败/未完成（marker pending/failed）或内部强制补偿时补开
  if (order.payment_status === "paid") {
    return grantMembershipForOrder(admin, order, {
      freshPayment: args.forceMembershipRetry === true,
      periodEndIso: args.periodEndIso,
      pricing: PLAN_PRICING[order.plan],
    });
  }

  // 2c. failed 订单：若属于「未付款过期清理」且渠道签名事件证明已真实付款，允许纠正为 paid；
  //     其余 failed 为终态，不再接受支付事件。
  const promotableExpired = order.payment_status === "failed" && isExpiredLifecycleOrder(order);
  if (order.payment_status !== "pending" && !promotableExpired) {
    return serviceFailure(
      "ORDER_NOT_PAYABLE",
      `订单状态 ${order.payment_status} 不可支付`,
      false,
      order
    );
  }

  // 3. 校验金额
  if (!amountsMatch(order.amount, args.paidAmount)) {
    console.error("[Orders] 金额不匹配", {
      outTradeNo: args.outTradeNo,
      expected: order.amount,
      actual: args.paidAmount,
    });
    return serviceFailure("AMOUNT_MISMATCH", "订单金额不匹配", false, order);
  }

  // 4. 获取套餐配置（用于 periodDays）
  const pricing = PLAN_PRICING[order.plan];
  if (!pricing) {
    return serviceFailure("PLAN_PRICING_MISSING", "套餐价格配置缺失", false, order);
  }

  // 记录渠道周期（供 Creem 重试与服务端补偿重试使用；不依赖内存）
  const periodEndValidEarly =
    typeof args.periodEndIso === "string" && !Number.isNaN(Date.parse(args.periodEndIso));

  // 5. 使用条件 UPDATE 标记订单为 paid（并发安全）
  // WHERE payment_status=原状态 AND out_trade_no=xxx
  // 同一 UPDATE 写入 param：creem 元数据 + pending 会员标记（订单支付与会员开通分别记录，
  // 即使随后的会员 RPC 失败/进程中断，重试与 cron 也能定位并幂等补开）
  const mergedParam: Record<string, unknown> = { ...parseOrderParam(order) };
  const prevCreem = asRecord(mergedParam.creem) ?? {};
  const nextCreem: Record<string, unknown> = { ...prevCreem };
  if (args.creem) Object.assign(nextCreem, args.creem);
  if (periodEndValidEarly) nextCreem.periodEnd = args.periodEndIso;
  const pendingMarker: MembershipMarker = {
    status: "pending",
    attempts: 0,
    lastAttemptAt: new Date().toISOString(),
    ...(periodEndValidEarly ? { periodEnd: args.periodEndIso } : {}),
  };
  nextCreem.membership = pendingMarker;
  mergedParam.creem = nextCreem;

  const { data: updatedOrder, error: updateError } = await admin
    .from("orders")
    .update({
      payment_status: "paid",
      trade_no: args.tradeNo ?? order.trade_no,
      api_trade_no: args.apiTradeNo ?? order.api_trade_no,
      paid_at: new Date().toISOString(),
      param: JSON.stringify(mergedParam),
    })
    .eq("out_trade_no", args.outTradeNo)
    .eq("payment_status", order.payment_status)
    .select()
    .single();

  if (updateError || !updatedOrder) {
    // 条件 UPDATE 未命中或报错：必须重查确认，既不能凭空断言「已幂等处理」，
    // 也不能把查询故障说成失败原因不明 —— 重查失败时交给调用方重试。
    const reload = await getOrderByOutTradeNo(args.outTradeNo);
    if (reload.kind === "failure") {
      console.error("[Orders] 条件 UPDATE 失败且重查故障:", updateError?.message, reload.reason);
      return serviceFailure(
        "ORDER_UPDATE_FAILED",
        `订单状态更新失败且无法确认：${reload.reason}`,
        true,
        order
      );
    }
    if (reload.kind === "found") {
      if (reload.order.payment_status === "refunded") {
        const recomputeMarker = getRefundRecomputeMarker(reload.order);
        if (recomputeMarker && recomputeMarker.status !== "done") {
          const recomputed = await runRefundRecompute(admin, reload.order);
          return { ...recomputed, refund: "full" };
        }
        return { ok: true, order: reload.order, opened: false, orderPaid: true, membership: "not_applicable" };
      }
      if (reload.order.payment_status === "paid") {
        // 并发请求已把订单置为 paid：本次不重复开通（既有幂等契约）。
        // 若并发请求的会员开通失败，其自身会返回 5xx 并被 Creem 重投，且 marker 会驱动 cron 补偿。
        return {
          ok: true,
          order: reload.order,
          opened: false,
          orderPaid: true,
          membership: "already_granted",
        };
      }
      console.error("[Orders] 条件 UPDATE 失败:", updateError?.message);
      return serviceFailure("ORDER_UPDATE_FAILED", "订单状态更新失败", true, reload.order);
    }
    console.error("[Orders] 条件 UPDATE 后订单消失:", updateError?.message);
    return serviceFailure("ORDER_UPDATE_FAILED", "订单状态更新失败", true, order);
  }

  const finalOrder = updatedOrder as unknown as OrderRecord;
  if (!finalOrder.param) finalOrder.param = JSON.stringify(mergedParam);

  // 6. 会员权益开通（与订单支付结果分别记录；失败不得返回成功）
  return grantMembershipForOrder(admin, finalOrder, {
    freshPayment: true,
    periodEndIso: args.periodEndIso,
    pricing,
  });
}

/**
 * 会员权益开通（订单已 paid）。
 * 契约：
 *   - 永久/业务性拒绝 → membership=rejected、retryable=false（不能反复 500；账本记 ignored+原因）
 *   - 临时数据库/网络故障 → membership=failed、retryable=true、写 failed 标记；调用方必须 5xx 让 Creem 重投
 *   - 成功 → membership=granted（本次开通）/ already_granted（幂等）
 *   - 订单支付结果通过 orderPaid=true 与会员结果分开返回
 * 幂等：
 *   - set_membership_period 由 DB 保证 greatest/订单校验；extend_membership 仅在没有渠道周期时的历史回退
 *   - marker=pending 在订单置 paid 的同一次 UPDATE 写入；grant 成功写 granted，失败写 failed
 *   - 已 paid 且无 marker（历史数据）按既有幂等语义直接返回，不重复延长
 */
async function grantMembershipForOrder(
  admin: AdminClient,
  order: OrderRecord,
  ctx: { freshPayment: boolean; periodEndIso?: string; pricing: { periodDays: number } | undefined }
): Promise<OrderServiceResult> {
  const marker = getMembershipMarker(order);
  const orderPaid = true;

  // 定制服务：不开通会员周期，仅以 period_end 作为履约标记；同时写入 granted 标记避免重入
  if (order.plan === CUSTOM_SERVICE_PLAN) {
    if (!ctx.freshPayment) {
      if (marker?.status === "granted") {
        return { ok: true, order, opened: false, orderPaid, membership: "already_granted" };
      }
      if (marker?.status === "rejected") {
        return rejectedMembership(order, marker.code ?? "MEMBERSHIP_REJECTED", marker.reason ?? "会员开通被拒绝");
      }
      if (marker?.status !== "failed" && marker?.status !== "pending") {
        return { ok: true, order, opened: false, orderPaid, membership: "already_granted" };
      }
    }
    const paidTs = order.paid_at ?? new Date().toISOString();
    const nextOrder: OrderRecord = { ...order, period_end: order.period_end ?? paidTs };
    try {
      await admin
        .from("orders")
        .update({ period_end: nextOrder.period_end })
        .eq("out_trade_no", order.out_trade_no);
    } catch (err) {
      console.error("[Orders] 定制服务订单 period_end 更新失败:", err);
    }
    const granted: MembershipMarker = {
      status: "granted",
      attempts: (marker?.attempts ?? 0) + 1,
      lastAttemptAt: new Date().toISOString(),
      grantedAt: new Date().toISOString(),
      reason: "custom_service",
    };
    const paramStr = buildParamWithMembership(order.param, granted);
    await writeOrderParam(admin, order.out_trade_no, paramStr);
    nextOrder.param = paramStr;
    return { ok: true, order: nextOrder, opened: true, orderPaid, membership: "not_applicable" };
  }

  if (!ctx.freshPayment) {
    if (marker?.status === "granted") {
      return { ok: true, order, opened: false, orderPaid, membership: "already_granted" };
    }
    if (marker?.status === "rejected") {
      return rejectedMembership(
        order,
        marker.code ?? "MEMBERSHIP_REJECTED",
        marker.reason ?? "会员开通曾被永久拒绝"
      );
    }
    if (marker?.status !== "failed" && marker?.status !== "pending") {
      // 无标记的已支付订单：既有幂等语义 —— 不重复开通/延长
      return {
        ok: true,
        order,
        opened: false,
        orderPaid,
        membership: order.period_end ? "already_granted" : "not_applicable",
      };
    }
  }

  const candidatePeriodEnds = [ctx.periodEndIso, marker?.periodEnd, storedPeriodEnd(order)];
  const periodEndIso = candidatePeriodEnds.find(
    (v): v is string => typeof v === "string" && !Number.isNaN(Date.parse(v))
  );
  const periodEndValid = typeof periodEndIso === "string";
  if (!periodEndValid && !ctx.pricing) {
    return serviceFailure("PLAN_PRICING_MISSING", "套餐价格配置缺失", false, order);
  }

  const attempts = (marker?.attempts ?? 0) + 1;
  const nowIso = new Date().toISOString();

  let rpcError: { message?: string } | null = null;
  let rpcData: unknown = null;
  try {
    if (periodEndValid) {
      const res = await admin.rpc("set_membership_period", {
        p_user_id: order.user_id,
        p_plan: order.plan as PlanTier,
        p_period_end: periodEndIso,
        // R36：数据库层校验订单存在、属于该用户、套餐一致、Creem 渠道且已 paid
        p_out_trade_no: order.out_trade_no,
      });
      rpcError = res.error;
      rpcData = res.data;
    } else {
      const res = await admin.rpc("extend_membership", {
        p_user_id: order.user_id,
        p_plan: order.plan as PlanTier,
        p_period_days: ctx.pricing!.periodDays,
      });
      rpcError = res.error;
      rpcData = res.data;
    }
  } catch (err) {
    rpcError = { message: err instanceof Error ? err.message : String(err) };
  }

  if (!rpcError) {
    const newPeriodEndIso =
      typeof rpcData === "string" && !Number.isNaN(Date.parse(rpcData))
        ? new Date(rpcData).toISOString()
        : periodEndIso
          ? new Date(periodEndIso).toISOString()
          : null;
    const grantedOrder: OrderRecord = order;
    if (periodEndValid) {
      // R36.1：set_membership_period 在同一事务内已原子推进 orders.period_end，
      // 此处仅把 RPC 返回的周期镜像到内存返回值，不再二次覆盖订单行。
      if (newPeriodEndIso) grantedOrder.period_end = newPeriodEndIso;
    } else if (newPeriodEndIso) {
      try {
        await admin
          .from("orders")
          .update({ period_end: newPeriodEndIso })
          .eq("out_trade_no", order.out_trade_no);
        grantedOrder.period_end = newPeriodEndIso;
      } catch (err) {
        console.error("[Orders] 更新订单 period_end 失败:", err);
      }
    }
    const grantedMarker: MembershipMarker = {
      status: "granted",
      attempts,
      lastAttemptAt: nowIso,
      grantedAt: nowIso,
      ...(newPeriodEndIso ? { periodEnd: newPeriodEndIso } : {}),
    };
    const paramStr = buildParamWithMembership(order.param, grantedMarker);
    await writeOrderParam(admin, order.out_trade_no, paramStr);
    grantedOrder.param = paramStr;

    // 并发安全 post-check（completeOrder vs refund 竞态）：
    // 开通期间订单被退款 → 立即重算会员权益；重算失败必须返回可重试错误（不能吞掉）
    try {
      const { data: postCheck, error: postErr } = await admin
        .from("orders")
        .select("payment_status")
        .eq("out_trade_no", order.out_trade_no)
        .single();
      if (!postErr && postCheck?.payment_status === "refunded") {
        const recomputed = await runRefundRecompute(admin, grantedOrder);
        if (!recomputed.ok) {
          return {
            ...recomputed,
            order: grantedOrder,
            opened: true,
            membership: "failed",
            membershipRecompute: "failed",
            refund: "full",
          };
        }
        return {
          ok: true,
          order: recomputed.order ?? grantedOrder,
          opened: true,
          orderPaid,
          membership: "granted",
          membershipRecompute: "done",
          refund: "full",
        };
      }
    } catch (err) {
      console.error("[Orders] post-check 异常:", err);
    }

    return { ok: true, order: grantedOrder, opened: true, orderPaid, membership: "granted" };
  }

  const message = String(rpcError.message ?? "unknown");
  const upper = message.toUpperCase();
  const permanentCode = PERMANENT_MEMBERSHIP_ERROR_CODES.find((code) => upper.includes(code));
  if (permanentCode) {
    const rejectedOrder: OrderRecord = { ...order };
    if (permanentCode === "PLAN_DOWNGRADE_NOT_ALLOWED") {
      // 与既有降级保护同语义：订单保留 paid（钱已收，需人工处理退款），不开通周期；
      // 写 period_end 防旧逻辑无限重试，marker(rejected) 阻止新逻辑再次尝试
      const downgradeTs = new Date().toISOString();
      try {
        await admin
          .from("orders")
          .update({ period_end: downgradeTs })
          .eq("out_trade_no", order.out_trade_no);
        rejectedOrder.period_end = downgradeTs;
      } catch (err) {
        console.error("[Orders] 降级订单 period_end 更新失败:", err);
      }
    }
    const rejectedMarker: MembershipMarker = {
      status: "rejected",
      attempts,
      lastAttemptAt: nowIso,
      code: permanentCode,
      reason: message.slice(0, 300),
      ...(periodEndIso ? { periodEnd: periodEndIso } : {}),
    };
    // 已收款但被永久拒绝（降级保护 / 永久授权不可改写）：必须进入明确的人工处理状态，
    // 记录付款金额、订单号、拒绝原因与处理状态；不得把 paid 订单直接改成 refunded。
    // 状态保存在 orders.param.lifecycle.paymentReview（不新增表），管理员支付异常面板可识别。
    const baseParam = parseOrderParam(order);
    const prevLifecycle = asRecord(baseParam.lifecycle) ?? {};
    const prevReview = asRecord(prevLifecycle.paymentReview);
    const paymentReview =
      prevReview &&
      (prevReview.status === "acknowledged" || prevReview.status === "resolved")
        ? prevReview
        : {
            status: "manual_action_required",
            reasonCode: permanentCode,
            reason: message.slice(0, 300),
            detectedAt: nowIso,
            orderNo: order.out_trade_no,
            paidAmount: order.amount,
            currency: order.currency,
            ...(order.paid_at ? { paidAt: order.paid_at } : {}),
          };
    const rejectedBaseParam = JSON.stringify({
      ...baseParam,
      lifecycle: {
        ...prevLifecycle,
        needsReview: true,
        reviewReason: "payment_rejected",
        paymentReview,
      },
    });
    const paramStr = buildParamWithMembership(rejectedBaseParam, rejectedMarker);
    await writeOrderParam(admin, order.out_trade_no, paramStr);
    rejectedOrder.param = paramStr;
    return {
      ok: false,
      order: rejectedOrder,
      opened: false,
      orderPaid,
      membership: "rejected",
      code: permanentCode,
      error: message,
      retryable: false,
    };
  }

  // 临时故障（连接失败 / 超时 / 数据库不可用等）：绝不能返回成功
  const failedMarker: MembershipMarker = {
    status: "failed",
    attempts,
    lastAttemptAt: nowIso,
    code: "MEMBERSHIP_RPC_FAILED",
    reason: message.slice(0, 300),
    ...(periodEndIso ? { periodEnd: periodEndIso } : {}),
  };
  const paramStr = buildParamWithMembership(order.param, failedMarker);
  await writeOrderParam(admin, order.out_trade_no, paramStr);
  console.error("[Orders] 会员开通 RPC 失败（订单已 paid，待重试）:", {
    outTradeNo: order.out_trade_no,
    attempts,
    message,
  });
  return {
    ok: false,
    order: { ...order, param: paramStr },
    opened: false,
    orderPaid,
    membership: "failed",
    code: "MEMBERSHIP_RPC_FAILED",
    error: `会员开通失败：${message}`,
    retryable: true,
  };
}

function rejectedMembership(
  order: OrderRecord,
  code: string,
  reason: string
): OrderServiceResult {
  return {
    ok: false,
    order,
    opened: false,
    orderPaid: order.payment_status === "paid",
    membership: "rejected",
    code,
    error: reason,
    retryable: false,
  };
}

/** 退款重算单飞租约（并发退款事件/补偿任务只允许一个 worker 执行 RPC） */
const REFUND_RECOMPUTE_LEASE_MS = 2 * 60 * 1000;

/**
 * 退款后重算会员权益（幂等：recompute RPC 基于有效订单重算）。
 * 并发控制（R38.2）：
 *   - 先在 orders.param.refund_recompute 写入带 owner/leaseUntil 的领取标记（CAS 条件更新），
 *     同一时刻只有一个 worker 能执行 RPC；其它并发调用返回 retryable 的 IN_PROGRESS，
 *     由 Creem 重投或每日补偿接手，绝不重复执行/重复降级；
 *   - RPC 失败时把 pending/尝试次数/最后错误/时间写回标记（清除租约），供下一次重试；
 *   - 完成后写 done 标记（CAS），后续重复事件幂等跳过。
 */
async function runRefundRecompute(
  admin: AdminClient,
  order: OrderRecord
): Promise<OrderServiceResult> {
  const prev = getRefundRecomputeMarker(order);
  if (prev?.status === "done") {
    return {
      ok: true,
      order,
      opened: false,
      orderPaid: true,
      membership: "not_applicable",
      membershipRecompute: "done",
    };
  }
  const rawPrev = asRecord(parseOrderParam(order).refund_recompute) ?? {};
  const now = new Date();
  const nowMs = now.getTime();
  const leaseUntilPrev =
    typeof rawPrev.leaseUntil === "string" ? Date.parse(rawPrev.leaseUntil) : NaN;
  if (
    prev?.status === "pending" &&
    typeof rawPrev.owner === "string" &&
    Number.isFinite(leaseUntilPrev) &&
    leaseUntilPrev > nowMs
  ) {
    // 已有其它 worker 正在重算：不重复执行 RPC，返回可重试（渠道重投 / Cron 接手）
    return {
      ok: false,
      order,
      opened: false,
      orderPaid: true,
      membership: "failed",
      membershipRecompute: "pending",
      code: "MEMBERSHIP_RECOMPUTE_IN_PROGRESS",
      error: "退款后会员重算正在进行中",
      retryable: true,
    };
  }

  const attempts = (prev?.attempts ?? 0) + 1;
  const owner = randomUUID();
  const claimMarker: RefundRecomputeMarker = {
    status: "pending",
    attempts,
    at: now.toISOString(),
    owner,
    leaseUntil: new Date(nowMs + REFUND_RECOMPUTE_LEASE_MS).toISOString(),
    ...(prev?.lastError ? { lastError: prev.lastError } : {}),
  };
  const claimParam = buildParamWithRefundRecompute(order.param, claimMarker);
  const claimed = await casUpdateOrderParamInService(
    admin,
    order.out_trade_no,
    order.param,
    claimParam
  );
  if (!claimed) {
    const reload = await getOrderByOutTradeNo(order.out_trade_no);
    if (reload.kind === "failure") {
      return {
        ok: false,
        order,
        opened: false,
        orderPaid: true,
        membership: "failed",
        membershipRecompute: "pending",
        code: "ORDER_QUERY_FAILED",
        error: `退款重算并发冲突且重查失败：${reload.reason}`,
        retryable: true,
      };
    }
    if (reload.kind === "found") {
      const latest = getRefundRecomputeMarker(reload.order);
      if (latest?.status === "done") {
        return {
          ok: true,
          order: reload.order,
          opened: false,
          orderPaid: true,
          membership: "not_applicable",
          membershipRecompute: "done",
        };
      }
      return {
        ok: false,
        order: reload.order,
        opened: false,
        orderPaid: true,
        membership: "failed",
        membershipRecompute: "pending",
        code: "MEMBERSHIP_RECOMPUTE_IN_PROGRESS",
        error: "退款后会员重算正在进行中",
        retryable: true,
      };
    }
    return {
      ok: false,
      order,
      opened: false,
      orderPaid: true,
      membership: "failed",
      membershipRecompute: "pending",
      code: "ORDER_UPDATE_FAILED",
      error: "退款重算状态更新并发冲突",
      retryable: true,
    };
  }

  const claimedOrder: OrderRecord = { ...order, param: claimParam };
  let rpcErrorMessage: string | null = null;
  try {
    const { error: rpcError } = await admin.rpc("recompute_membership_after_refund", {
      p_user_id: order.user_id,
    });
    if (rpcError) rpcErrorMessage = rpcError.message ?? "recompute failed";
  } catch (err) {
    rpcErrorMessage = err instanceof Error ? err.message : String(err);
  }

  if (rpcErrorMessage !== null) {
    const failedMarker: RefundRecomputeMarker = {
      status: "pending",
      attempts,
      at: new Date().toISOString(),
      lastError: rpcErrorMessage.slice(0, 300),
    };
    const paramStr = buildParamWithRefundRecompute(claimParam, failedMarker);
    const failedWritten = await casUpdateOrderParamInService(
      admin,
      order.out_trade_no,
      claimParam,
      paramStr
    );
    console.error("[Orders] recompute_membership_after_refund RPC 失败（待重试）:", {
      outTradeNo: order.out_trade_no,
      attempts,
      message: rpcErrorMessage,
    });
    return {
      ok: false,
      order: failedWritten ? { ...claimedOrder, param: paramStr } : claimedOrder,
      opened: false,
      orderPaid: true,
      membership: "failed",
      membershipRecompute: "failed",
      code: "MEMBERSHIP_RECOMPUTE_FAILED",
      error: `退款后会员重算失败：${rpcErrorMessage}`,
      retryable: true,
    };
  }

  const doneMarker: RefundRecomputeMarker = {
    status: "done",
    attempts,
    at: new Date().toISOString(),
  };
  const doneParam = buildParamWithRefundRecompute(claimParam, doneMarker);
  const doneWritten = await casUpdateOrderParamInService(
    admin,
    order.out_trade_no,
    claimParam,
    doneParam
  );
  if (!doneWritten) {
    const reload = await getOrderByOutTradeNo(order.out_trade_no);
    if (reload.kind === "found" && getRefundRecomputeMarker(reload.order)?.status === "done") {
      return {
        ok: true,
        order: reload.order,
        opened: false,
        orderPaid: true,
        membership: "not_applicable",
        membershipRecompute: "done",
      };
    }
    console.error(
      "[Orders] 写入退款重算完成标记失败（重算已执行，幂等可安全重试）:",
      order.out_trade_no
    );
    return {
      ok: false,
      order: claimedOrder,
      opened: false,
      orderPaid: true,
      membership: "failed",
      membershipRecompute: "pending",
      code: "ORDER_UPDATE_FAILED",
      error: "退款重算完成标记写入失败",
      retryable: true,
    };
  }
  return {
    ok: true,
    order: { ...claimedOrder, param: doneParam },
    opened: false,
    orderPaid: true,
    membership: "not_applicable",
    membershipRecompute: "done",
  };
}

/**
 * 退款后重算补偿入口（供 recovery cron 调用）：仅处理已 refunded 且重算未完成的订单。
 * 幂等：重算 RPC 本身可重复执行；marker done 后直接跳过。
 */
export async function retryRefundRecompute(outTradeNo: string): Promise<OrderServiceResult> {
  const admin = getAdminClient();
  if (!admin) return serviceFailure("ADMIN_CLIENT_UNAVAILABLE", "admin client 不可用", true);
  const lookup = await getOrderByOutTradeNo(outTradeNo);
  if (lookup.kind === "failure") {
    return serviceFailure("ORDER_QUERY_FAILED", `订单查询失败：${lookup.reason}`, true);
  }
  if (lookup.kind !== "found") {
    return serviceFailure("ORDER_NOT_FOUND", "订单不存在", false);
  }
  const order = lookup.order;
  if (order.payment_status !== "refunded") {
    return { ok: true, order, opened: false, orderPaid: true, membership: "not_applicable", refund: "none" };
  }
  const marker = getRefundRecomputeMarker(order);
  if (marker?.status === "done") {
    return {
      ok: true,
      order,
      opened: false,
      orderPaid: true,
      membership: "not_applicable",
      refund: "full",
      membershipRecompute: "done",
    };
  }
  const recomputed = await runRefundRecompute(admin, order);
  return { ...recomputed, refund: "full" };
}

/**
 * 标记订单为失败（渠道明确报告支付失败时）。
 * 返回失败 = 未落库，调用方必须让渠道重投：留在 pending 的失败订单会让
 * 支付结果页永远显示「确认中」，而 200 确认收货会让这次纠正永久丢失。
 */
export async function markOrderFailed(outTradeNo: string): Promise<OrderServiceResult> {
  const admin = getAdminClient();
  if (!admin) {
    return serviceFailure("ADMIN_CLIENT_UNAVAILABLE", "admin client 不可用", true);
  }
  try {
    const { error } = await admin
      .from("orders")
      .update({ payment_status: "failed" })
      .eq("out_trade_no", outTradeNo)
      .eq("payment_status", "pending");
    if (error) {
      return serviceFailure(
        "ORDER_UPDATE_FAILED",
        `标记支付失败未落库：${error.message ?? "unknown"}`,
        true
      );
    }
    return { ok: true, order: null, opened: false };
  } catch (err) {
    console.error("[Orders] 标记失败异常:", err);
    return serviceFailure(
      "ORDER_UPDATE_FAILED",
      `标记支付失败异常：${err instanceof Error ? err.message : String(err)}`,
      true
    );
  }
}

/**
 * 处理退款成功
 *
 * B3 修复：
 *   退款后不再仅判断"是否有其他有效订单"来决定是否保留当前套餐。
 *   改为调用 recompute_membership_after_refund RPC，原子地：
 *   - 查询所有有效订单（paid 且未成功退款 且未过期）
 *   - 按套餐优先级（pro > lite）计算应得套餐
 *   - 使用剩余订单中最大的 period_end 作为新的到期时间
 *   - 无有效订单则降级为 free
 *
 * 并发安全：
 *   RPC 内部使用 FOR UPDATE 锁定 profile 行，串行化与 extend_membership 的并发。
 *
 * @param args.outTradeNo 退款订单号
 * @param args.refundAmount 退款金额
 * @param args.outRefundNo 商户退款单号
 */
export async function handleRefundSuccess(args: {
  outTradeNo: string;
  /** 退款金额（元，refund_currency 口径；Creem: refund_amount / 100） */
  refundAmount: number;
  /** 渠道退款单号（Creem: ref_xxx）；缺失时按历史「整笔退款」幂等键处理 */
  outRefundNo?: string;
  /** 退款币种（Creem: refund_currency，客户实际扣款币种） */
  refundCurrency?: string | null;
  /** 被退款的渠道交易号（Creem: transaction.id） */
  transactionId?: string | null;
  /** 该交易实际支付金额（元；Creem: transaction.amount_paid，与 refundCurrency 同币种） */
  transactionAmountPaid?: number | null;
}): Promise<OrderServiceResult> {
  const admin = getAdminClient();
  if (!admin) {
    return serviceFailure("ADMIN_CLIENT_UNAVAILABLE", "admin client 不可用", true);
  }

  // 1. 查询订单（故障 ≠ 不存在）
  const lookup = await getOrderByOutTradeNo(args.outTradeNo);
  if (lookup.kind === "failure") {
    console.error("[Orders] handleRefundSuccess 订单查询失败:", args.outTradeNo, lookup.reason);
    return serviceFailure("ORDER_QUERY_FAILED", `订单查询失败：${lookup.reason}`, true);
  }
  if (lookup.kind !== "found") {
    return serviceFailure("ORDER_NOT_FOUND", "订单不存在", false);
  }
  let order = lookup.order;

  const amountCents = Math.round(args.refundAmount * 100);
  if (!Number.isFinite(amountCents) || amountCents <= 0) {
    return serviceFailure("REFUND_AMOUNT_INVALID", "退款金额无效", false, order);
  }
  const orderCurrency = (order.currency || "").trim().toUpperCase();
  const refundCurrency = ((args.refundCurrency ?? orderCurrency).trim().toUpperCase()) || orderCurrency;
  const refundId = args.outRefundNo || `legacy-full-${order.out_trade_no}`;
  const txId = args.transactionId ?? null;
  const txAmountPaidCents =
    typeof args.transactionAmountPaid === "number" && Number.isFinite(args.transactionAmountPaid)
      ? Math.round(args.transactionAmountPaid * 100)
      : null;

  // 并发冲突时最多重读重试 5 次；CAS（WHERE param=旧值 AND payment_status='paid'）
  // 保证并发部分退款不会丢累计、不会重复累计，也不会重复降级
  for (let attempt = 0; attempt < 5; attempt++) {
    // 2a. 已退款：幂等；若退款后会员重算尚未完成 → 补做重算（重试后重新核对订单与会员状态）
    if (order.payment_status === "refunded") {
      const marker = getRefundRecomputeMarker(order);
      if (marker && marker.status !== "done") {
        const recomputed = await runRefundRecompute(admin, order);
        return { ...recomputed, refund: "full" };
      }
      return {
        ok: true,
        order,
        opened: false,
        orderPaid: true,
        membership: "not_applicable",
        refund: "duplicate",
        ...(marker?.status === "done" ? { membershipRecompute: "done" as const } : {}),
      };
    }

    // 2b. 未支付（含 pending）：退款事件可能先于支付完成落库，重投有可能成功
    if (order.payment_status !== "paid") {
      return serviceFailure("ORDER_NOT_PAYABLE", "订单未支付，不可退款", true, order);
    }

    const param = parseOrderParam(order);
    const refundState = normalizeRefundState(param.refunds);

    // 同一退款凭证重复事件：不重复累计、不重复降级
    if (refundState.items[refundId]) {
      return {
        ok: true,
        order,
        opened: false,
        orderPaid: true,
        membership: "not_applicable",
        refund: "duplicate",
        ...(getRefundRecomputeMarker(order)?.status === "done"
          ? { membershipRecompute: "done" as const }
          : {}),
      };
    }

    // 3. 判定是否全额退款：
    //    Creem 口径：refund_amount / transaction.amount_paid 同为客户扣款币种（refund_currency），
    //    而 order.amount 为商品币种（USD）。跨币种支付时两者不可直接比较。
    //    - 有 transaction.amount_paid → 以它作为分母（同币种）
    //    - 否则当 refund_currency == order.currency → 以订单金额作为分母
    //    - 否则口径不明 → 绝不判定为全额、绝不自动撤销会员（记 needsReview 待人工核对）
    let denominatorCents: number | null = null;
    if (txAmountPaidCents != null && txAmountPaidCents > 0) {
      denominatorCents = txAmountPaidCents;
    } else if (refundCurrency === orderCurrency) {
      denominatorCents = Math.round(order.amount * 100);
    }

    if (denominatorCents != null && amountCents > denominatorCents) {
      return serviceFailure("REFUND_AMOUNT_EXCEEDS", "退款金额超过订单金额", false, order);
    }
    if (denominatorCents == null) {
      console.warn("[Orders] 退款币种口径不明，按部分退款记录（不撤销会员）:", {
        outTradeNo: order.out_trade_no,
        refundCurrency,
        orderCurrency,
        refundId,
      });
    }

    // 同一交易/币种下的累计退款（按 refund id 去重，多次部分退款累计）
    const groupKey = txId ?? "__order__";
    let priorCumulative = 0;
    for (const [id, item] of Object.entries(refundState.items)) {
      if (id === refundId) continue;
      if ((item.transactionId ?? "__order__") === groupKey && item.currency === refundCurrency) {
        priorCumulative += item.amountCents;
      }
    }
    const cumulativeCents = priorCumulative + amountCents;
    const isFull = denominatorCents != null && cumulativeCents >= denominatorCents;

    const nextItems: Record<string, RefundLedgerItem> = {
      ...refundState.items,
      [refundId]: {
        amountCents,
        currency: refundCurrency,
        transactionId: txId,
        transactionAmountPaidCents: txAmountPaidCents,
        denominatorCents,
        at: new Date().toISOString(),
      },
    };
    const nextRefunds = {
      items: nextItems,
      lastClassification: isFull ? "full" : "partial",
      lastRefundId: refundId,
      lastCumulativeCents: cumulativeCents,
      currency: refundCurrency,
      needsReview: denominatorCents == null,
    };

    if (!isFull) {
      // 4a. 部分退款：仅记录原始金额/币种/交易关联；订单保持 paid、refund_status 不变，
      //     不触发会员降级（小额部分退款不撤销整个会员周期）
      const nextParamObj = { ...param, refunds: nextRefunds };
      const patch: Record<string, unknown> = { param: JSON.stringify(nextParamObj) };
      if (refundCurrency === orderCurrency) patch.refund_amount = cumulativeCents / 100;
      // CAS：仅当 payment_status 仍为 paid 且 param 仍为本轮读取到的旧值（无并发累计）才写入
      const updateBase = admin
        .from("orders")
        .update(patch)
        .eq("out_trade_no", order.out_trade_no)
        .eq("payment_status", "paid");
      const updateQuery =
        order.param === null ? updateBase.is("param", null) : updateBase.eq("param", order.param);
      const { data: updated, error: updateError } = await updateQuery.select().single();
      if (!updateError && updated) {
        const updatedOrder = updated as unknown as OrderRecord;
        if (!updatedOrder.param) updatedOrder.param = JSON.stringify(nextParamObj);
        return {
          ok: true,
          order: updatedOrder,
          opened: false,
          orderPaid: true,
          membership: "not_applicable",
          refund: "partial",
          membershipRecompute: "not_needed",
        };
      }
      const reload = await getOrderByOutTradeNo(order.out_trade_no);
      if (reload.kind === "failure") {
        return serviceFailure(
          "ORDER_UPDATE_FAILED",
          `退款记录更新失败且无法确认：${reload.reason}`,
          true,
          order
        );
      }
      if (reload.kind === "found") {
        // 并发写入（其它退款事件/会员标记）抢先：重读最新台账后重新累计判定
        order = reload.order;
        continue;
      }
      return serviceFailure("ORDER_UPDATE_FAILED", "退款记录更新失败", true, order);
    }

    // 4b. 全额退款（含多次部分退款累计达到全额）：
    //     条件 UPDATE + param CAS 置订单 refunded 并在同一 UPDATE 写入 refund_recompute=pending；
    //     若订单曾被标记为人工复核（paymentReview），真实退款完成后同步置为 resolved
    const nowIso = new Date().toISOString();
    const recomputeMarker: RefundRecomputeMarker = { status: "pending", attempts: 0, at: nowIso };
    const existingLifecycle = asRecord(param.lifecycle);
    const existingReview = asRecord(existingLifecycle?.paymentReview);
    const nextLifecycle = existingLifecycle
      ? {
          ...existingLifecycle,
          ...(existingLifecycle.needsReview === true ? { needsReview: false } : {}),
          ...(existingReview && existingReview.status !== "resolved"
            ? {
                paymentReview: {
                  ...existingReview,
                  status: "resolved",
                  resolvedAt: nowIso,
                  resolvedReason: "refund_completed",
                },
              }
            : {}),
        }
      : undefined;
    const nextParamObj = {
      ...param,
      refunds: nextRefunds,
      refund_recompute: recomputeMarker,
      ...(nextLifecycle ? { lifecycle: nextLifecycle } : {}),
    };
    const fullUpdateBase = admin
      .from("orders")
      .update({
        payment_status: "refunded",
        refund_status: "succeeded",
        refund_amount: cumulativeCents / 100,
        refunded_at: nowIso,
        param: JSON.stringify(nextParamObj),
      })
      .eq("out_trade_no", order.out_trade_no)
      .eq("payment_status", "paid");
    const fullUpdateQuery =
      order.param === null
        ? fullUpdateBase.is("param", null)
        : fullUpdateBase.eq("param", order.param);
    const { data: updated, error: updateError } = await fullUpdateQuery.select().single();

    if (updateError || !updated) {
      const reload = await getOrderByOutTradeNo(order.out_trade_no);
      if (reload.kind === "failure") {
        console.error("[Orders] 退款更新失败且重查故障:", updateError?.message, reload.reason);
        return serviceFailure(
          "ORDER_UPDATE_FAILED",
          `退款状态更新失败且无法确认：${reload.reason}`,
          true,
          order
        );
      }
      if (reload.kind === "found") {
        order = reload.order;
        continue;
      }
      return serviceFailure("ORDER_UPDATE_FAILED", "订单退款状态更新失败", true, order);
    }

    const refundedOrder = updated as unknown as OrderRecord;
    if (!refundedOrder.param) refundedOrder.param = JSON.stringify(nextParamObj);

    // 5. 重新计算有效会员权益；失败不得吞掉 → 返回 retryable=true 让 Creem 重投 / cron 补偿
    const recomputed = await runRefundRecompute(admin, refundedOrder);
    return { ...recomputed, refund: "full" };
  }

  return serviceFailure("ORDER_UPDATE_FAILED", "退款状态并发更新冲突，请稍后重试", true, order);
}

/**
 * 根据 Creem 订阅 ID 查找订单（api_trade_no 列存 sub_ 开头的订阅 ID）
 * 供 subscription.* 续费/取消等事件定位订单
 */
export async function findOrderByCreemSubscriptionId(
  subscriptionId: string
): Promise<OrderLookupResult> {
  const admin = getAdminClient();
  if (!admin) return { kind: "failure", reason: ADMIN_CLIENT_UNAVAILABLE };
  try {
    const { data, error } = await admin
      .from("orders")
      .select("*")
      .eq("api_trade_no", subscriptionId)
      .order("created_at", { ascending: false })
      .limit(1);
    return lookupFromList(
      (data as unknown as Array<Record<string, unknown>> | null) ?? null,
      error
    );
  } catch (err) {
    return lookupFromException(err);
  }
}

/**
 * 根据 Creem 订单 ID（ord_ 开头，存 trade_no 列）查找订单
 * 供 refund.created 等事件定位订单
 */
export async function findOrderByCreemOrderId(
  creemOrderId: string
): Promise<OrderLookupResult> {
  const admin = getAdminClient();
  if (!admin) return { kind: "failure", reason: ADMIN_CLIENT_UNAVAILABLE };
  try {
    const { data, error } = await admin
      .from("orders")
      .select("*")
      .eq("trade_no", creemOrderId)
      .order("created_at", { ascending: false })
      .limit(1);
    return lookupFromList(
      (data as unknown as Array<Record<string, unknown>> | null) ?? null,
      error
    );
  } catch (err) {
    return lookupFromException(err);
  }
}

/**
 * 同步订阅周期（subscription.paid 续费 / subscription.active 等事件）
 *
 * 幂等：set_membership_period RPC 内部使用 greatest(current_period_end, p_period_end)，
 * 并在同一事务内原子推进 orders.period_end；校验订单已 paid、非退款中/已退款、Creem 渠道、
 * 用户与套餐一致。重复投递同一事件不会缩短/重复延长会员，也不会在退款后重新开通。
 *
 * @returns true 表示同步成功
 */
export async function syncSubscriptionPeriod(args: {
  userId: string;
  plan: PlanTier;
  periodEndIso: string;
  outTradeNo?: string;
  transactionId?: string;
}): Promise<boolean> {
  const admin = getAdminClient();
  if (!admin) return false;
  if (Number.isNaN(Date.parse(args.periodEndIso))) return false;
  // R36：set_membership_period 要求订单引用做数据库层真实性校验，缺失即 fail-closed
  if (!args.outTradeNo) return false;

  try {
    const { error: rpcError } = await admin.rpc("set_membership_period", {
      p_user_id: args.userId,
      p_plan: args.plan,
      p_period_end: args.periodEndIso,
      p_out_trade_no: args.outTradeNo,
    });
    if (rpcError) {
      console.error("[Orders] syncSubscriptionPeriod RPC 失败:", rpcError.message);
      await recordSubscriptionSyncFailure(
        admin,
        args.outTradeNo,
        args.periodEndIso,
        rpcError.message ?? "set_membership_period failed"
      );
      return false;
    }
    // R36.1：orders.period_end 已由 set_membership_period 在同事务内以 greatest 推进，
    // 这里不再用事件携带的 periodEndIso 覆盖（乱序旧事件会缩短订单已付周期）。
    return true;
  } catch (err) {
    console.error("[Orders] syncSubscriptionPeriod 异常:", err);
    await recordSubscriptionSyncFailure(
      admin,
      args.outTradeNo,
      args.periodEndIso,
      err instanceof Error ? err.message : String(err)
    );
    return false;
  }
}

/**
 * 订阅续费周期同步失败：写 failed marker（含待同步的 periodEnd），
 * 供 Creem 重投与 recovery cron 幂等补同步。
 */
async function recordSubscriptionSyncFailure(
  admin: AdminClient,
  outTradeNo: string,
  periodEndIso: string,
  message: string
): Promise<void> {
  try {
    const lookup = await getOrderByOutTradeNo(outTradeNo);
    if (lookup.kind !== "found") return;
    const order = lookup.order;
    const prev = getMembershipMarker(order);
    const marker: MembershipMarker = {
      status: "failed",
      attempts: (prev?.attempts ?? 0) + 1,
      lastAttemptAt: new Date().toISOString(),
      code: "MEMBERSHIP_RPC_FAILED",
      reason: message.slice(0, 300),
      periodEnd: periodEndIso,
    };
    const paramStr = buildParamWithMembership(order.param, marker);
    await writeOrderParam(admin, outTradeNo, paramStr);
  } catch (err) {
    console.error("[Orders] 记录订阅周期同步失败标记异常:", err);
  }
}

/**
 * 查询用户最近的所有订单（用于支付状态页等）
 */
export async function listUserOrders(
  userId: string,
  limit = 20
): Promise<OrderRecord[]> {
  const admin = getAdminClient();
  if (!admin) return [];
  try {
    const { data } = await admin
      .from("orders")
      .select("*")
      .eq("user_id", userId)
      .order("created_at", { ascending: false })
      .limit(limit);
    return (data as unknown as OrderRecord[]) ?? [];
  } catch {
    return [];
  }
}

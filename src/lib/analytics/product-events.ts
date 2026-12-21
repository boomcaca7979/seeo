// ===== R29 第一方产品行为事件（服务端权威）=====
// 事件分类（追加式契约）：
//   signup_completed / login_completed / onboarding_started / project_created /
//   audit_started / audit_completed / audit_failed / report_viewed /
//   keyword_created / competitor_created / feedback_submitted / app_active
//
// 约束：
//   - 用户身份只来自已验证会话解析出的 tursoUserId（guest:/demo-user 不记）；
//   - 服务端业务事件由业务成功后的服务端代码调用，不依赖客户端上报；
//   - 客户端可调用入口只允许 CLIENT_PRODUCT_EVENTS（登录/注册），其余事件由服务端写入；
//   - props 仅允许短标量且拒绝敏感键；不存关键词原文、域名/URL、正文、邮箱、Token；
//   - 写入失败静默吞掉，绝不影响核心业务；同一 (event, user, ref) 只记一次；
//   - 90 天保留：每 50 次写入触发一次有界惰性清理 + 每日自动化任务清理。

import { insertProductEventRow, cleanupProductTables, deleteProductEventsForUser } from "@/lib/db/product";

export const PRODUCT_EVENT_NAMES = [
  "signup_completed",
  "login_completed",
  "onboarding_started",
  "project_created",
  "audit_started",
  "audit_completed",
  "audit_failed",
  "report_viewed",
  "keyword_created",
  "competitor_created",
  "feedback_submitted",
  "app_active",
] as const;

export type ProductEventName = (typeof PRODUCT_EVENT_NAMES)[number];

/** 客户端可调用入口白名单：仅限「认证成功后会话已存在」的会话事件 */
export const CLIENT_PRODUCT_EVENTS = ["signup_completed", "login_completed"] as const;
export type ClientProductEventName = (typeof CLIENT_PRODUCT_EVENTS)[number];

export function isProductEventName(value: string): value is ProductEventName {
  return (PRODUCT_EVENT_NAMES as readonly string[]).includes(value);
}

export function isClientProductEvent(value: string): value is ClientProductEventName {
  return (CLIENT_PRODUCT_EVENTS as readonly string[]).includes(value);
}

/** 非真实注册账号（访客会话 / 演示）不计入产品行为事件 */
export function isTrackableProductUser(userId: string | null | undefined): userId is string {
  if (!userId) return false;
  if (userId.startsWith("guest:")) return false;
  if (userId === "demo-user") return false;
  return userId.length >= 8 && userId.length <= 80;
}

const SENSITIVE_KEY =
  /(token|cookie|password|passwd|secret|email|authorization|api[_-]?key|session|domain|url|keyword|query)/i;
const MAX_PROPS = 8;
const MAX_KEY_LEN = 32;
const MAX_VALUE_LEN = 120;

/** props 最小化：只留短标量（string/number/boolean），拒绝敏感键与超长内容 */
export function sanitizeProductProps(
  props: Record<string, unknown> | null | undefined
): Record<string, string | number | boolean> | null {
  if (!props || typeof props !== "object" || Array.isArray(props)) return null;
  const out: Record<string, string | number | boolean> = {};
  let count = 0;
  for (const [rawKey, value] of Object.entries(props)) {
    if (count >= MAX_PROPS) break;
    const key = rawKey.trim().slice(0, MAX_KEY_LEN);
    if (!key || SENSITIVE_KEY.test(key)) continue;
    if (typeof value === "number") {
      if (!Number.isFinite(value)) continue;
      out[key] = value;
    } else if (typeof value === "boolean") {
      out[key] = value;
    } else if (typeof value === "string") {
      const trimmed = value.trim();
      if (!trimmed) continue;
      out[key] = trimmed.slice(0, MAX_VALUE_LEN);
    } else {
      continue;
    }
    count++;
  }
  return Object.keys(out).length > 0 ? out : null;
}

function toSqlUtc(date: Date | null | undefined): string | null {
  if (!date || Number.isNaN(date.getTime())) return null;
  return date.toISOString().replace("T", " ").slice(0, 19);
}

/** 当天 UTC 日期 YYYY-MM-DD（去重键用，与 SQLite date(created_at) 口径一致） */
export function utcDayKey(now: Date = new Date()): string {
  return now.toISOString().slice(0, 10);
}

let cleanupCounter = 0;
const CLEANUP_EVERY_N_WRITES = 50;

function maybeLazyCleanup(): void {
  cleanupCounter += 1;
  if (cleanupCounter % CLEANUP_EVERY_N_WRITES !== 0) return;
  // fire-and-forget：清理失败绝不影响业务
  void cleanupProductTables().catch(() => undefined);
}

export interface RecordProductEventInput {
  event: ProductEventName;
  userId: string;
  refId?: string | number | null;
  props?: Record<string, unknown> | null;
  /** 仅服务端已知的真实发生时间（例如注册时间），不得来自客户端 */
  occurredAt?: Date | null;
}

/**
 * 写入一条产品事件（唯一写入入口）。永不抛错。
 * 有 refId 时按 (event, user, ref) 幂等去重；返回是否真正写入。
 */
export async function recordProductEvent(input: RecordProductEventInput): Promise<boolean> {
  try {
    if (!isProductEventName(input.event)) return false;
    if (!isTrackableProductUser(input.userId)) return false;
    const refId =
      input.refId == null || String(input.refId).trim() === ""
        ? null
        : String(input.refId).slice(0, 120);
    // 会话类事件必须幂等：无 ref 时由调用方明确传入 "none" 之外的稳定键
    // 没有稳定去重键的事件不应写入（防重复计数）
    if (refId === null) return false;
    const cleanProps = sanitizeProductProps(input.props);
    const written = await insertProductEventRow({
      eventName: input.event,
      userId: input.userId,
      refId,
      props: cleanProps ? JSON.stringify(cleanProps) : null,
      createdAt: toSqlUtc(input.occurredAt),
    });
    if (written) maybeLazyCleanup();
    return written;
  } catch {
    return false;
  }
}

// ---------- 业务事件助手（服务端调用） ----------

/** 注册完成：同一用户只记一次（ref="signup"）；可回填服务端已知的真实注册时间 */
export function recordSignupCompleted(userId: string, occurredAt?: Date | null): Promise<boolean> {
  return recordProductEvent({
    event: "signup_completed",
    userId,
    refId: "signup",
    occurredAt: occurredAt ?? null,
  });
}

/** 登录成功：同一用户每个 UTC 日只记一次（ref="login:<day>"） */
export function recordLoginCompleted(userId: string, now: Date = new Date()): Promise<boolean> {
  return recordProductEvent({
    event: "login_completed",
    userId,
    refId: `login:${utcDayKey(now)}`,
  });
}

/** 首次使用引导开始：同一用户只记一次（ref="v1"） */
export function recordOnboardingStarted(userId: string): Promise<boolean> {
  return recordProductEvent({ event: "onboarding_started", userId, refId: "v1" });
}

/** 项目真实创建成功（ref=Supabase 项目 UUID 或 Turso 项目 id） */
export function recordProjectCreated(userId: string, projectId: string | number): Promise<boolean> {
  return recordProductEvent({
    event: "project_created",
    userId,
    refId: `project:${String(projectId).slice(0, 80)}`,
  });
}

/** 审计真正开始（createAudit 持久化成功之后；ref=audit:<id>） */
export function recordAuditStarted(
  userId: string,
  auditId: number,
  meta?: { depth?: string; projectId?: number | null }
): Promise<boolean> {
  return recordProductEvent({
    event: "audit_started",
    userId,
    refId: `audit:${auditId}`,
    props: {
      auditId,
      depth: meta?.depth === "full" ? "full" : "quick",
      ...(typeof meta?.projectId === "number" ? { projectId: meta.projectId } : {}),
    },
  });
}

/** 审计结果成功持久化之后才记（status=completed / completed_with_warnings） */
export function recordAuditCompleted(
  userId: string,
  auditId: number,
  meta: { status: string; healthScore?: number | null; errors?: number; warnings?: number; depth?: string }
): Promise<boolean> {
  return recordProductEvent({
    event: "audit_completed",
    userId,
    refId: `audit:${auditId}`,
    props: {
      auditId,
      status: meta.status === "completed_with_warnings" ? "completed_with_warnings" : "completed",
      ...(typeof meta.healthScore === "number" ? { healthScore: Math.round(meta.healthScore) } : {}),
      ...(typeof meta.errors === "number" ? { errors: Math.round(meta.errors) } : {}),
      ...(typeof meta.warnings === "number" ? { warnings: Math.round(meta.warnings) } : {}),
      ...(meta.depth === "full" ? { depth: "full" } : meta.depth === "quick" ? { depth: "quick" } : {}),
    },
  });
}

/** 审计明确失败（status=failed；只记错误码，不记域名/堆栈/用户输入） */
export function recordAuditFailed(
  userId: string,
  auditId: number,
  meta?: { errorCode?: string | null; depth?: string }
): Promise<boolean> {
  return recordProductEvent({
    event: "audit_failed",
    userId,
    refId: `audit:${auditId}`,
    props: {
      auditId,
      errorCode: String(meta?.errorCode ?? "AUDIT_FAILED").slice(0, 40),
      ...(meta?.depth === "full" ? { depth: "full" } : meta?.depth === "quick" ? { depth: "quick" } : {}),
    },
  });
}

/** 用户实际打开了一次成功审计的报告（服务端校验归属后调用；ref=audit:<id>） */
export function recordReportViewed(userId: string, auditId: number): Promise<boolean> {
  return recordProductEvent({
    event: "report_viewed",
    userId,
    refId: `audit:${auditId}`,
    props: { auditId },
  });
}

/** 追踪关键词创建成功（不记关键词原文；ref=keyword:<id>） */
export function recordKeywordCreated(userId: string, keywordId: number): Promise<boolean> {
  return recordProductEvent({
    event: "keyword_created",
    userId,
    refId: `keyword:${keywordId}`,
  });
}

/** 竞争对手创建成功（不记域名/名称；ref=competitor:<id>） */
export function recordCompetitorCreated(userId: string, competitorId: number): Promise<boolean> {
  return recordProductEvent({
    event: "competitor_created",
    userId,
    refId: `competitor:${competitorId}`,
  });
}

/** 用户反馈提交成功（不记反馈内容；ref=feedback:<id>） */
export function recordFeedbackSubmitted(
  userId: string,
  feedbackId: string,
  meta: { type: string; module: string }
): Promise<boolean> {
  return recordProductEvent({
    event: "feedback_submitted",
    userId,
    refId: `feedback:${feedbackId.slice(0, 60)}`,
    props: {
      type: String(meta.type).slice(0, 20),
      module: String(meta.module).slice(0, 40),
    },
  });
}

/** 用户有效进入产品并开展业务操作：每用户每 UTC 日只记一次 */
export function recordAppActive(userId: string, now: Date = new Date()): Promise<boolean> {
  return recordProductEvent({
    event: "app_active",
    userId,
    refId: `active:${utcDayKey(now)}`,
  });
}

/** 账户删除：清除该用户可关联的产品事件（best-effort，不抛错） */
export async function purgeProductEventsForDeletedAccount(userId: string): Promise<number> {
  try {
    if (!isTrackableProductUser(userId)) return 0;
    return await deleteProductEventsForUser(userId);
  } catch {
    return 0;
  }
}

export interface ProductRetentionCleanupResult {
  eventsDeleted: number;
  errorsDeleted: number;
}

/** 每日任务调用的有界清理（单次批量，可重复执行清积压；永不抛错） */
export async function runProductRetentionCleanup(
  limit?: number
): Promise<ProductRetentionCleanupResult> {
  try {
    return await cleanupProductTables(undefined, limit);
  } catch {
    return { eventsDeleted: 0, errorsDeleted: 0 };
  }
}

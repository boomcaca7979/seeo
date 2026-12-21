// ===== R29 产品错误可观测性（第一方；不依赖付费监控平台）=====
//
// 目标：影响真实用户的失败可被定位（错误码 + 模块 + 时间 + requestId），
// 但绝不把令牌/密码/Header/邮箱/URL/业务内容写进日志或数据库。
//
// 两层输出：
//   1. 结构化服务端日志：console.error(JSON.stringify({...}))，带 requestId 关联；
//   2. product_error_events（Turso）：只存 error_code / category / module / request_id，
//      用于运营看板「最近失败事件趋势」聚合；写入失败静默吞掉，绝不影响业务失败路径本身。
//
// 错误类别：
//   validation   用户输入不合法（不是系统故障）
//   auth         未登录/会话无效
//   permission   已登录但无权限/资源不属于当前用户
//   not_found    资源不存在
//   conflict     冲突（重复创建/冷却中/进行中等）
//   rate_limit   限流/配额用尽
//   provider     外部 Provider/上游认证或数据库不可用
//   system       内部未预期异常

import { randomUUID } from "node:crypto";
import { insertProductErrorEventRow } from "@/lib/db/product";

export type ErrorCategory =
  | "validation"
  | "auth"
  | "permission"
  | "not_found"
  | "conflict"
  | "rate_limit"
  | "provider"
  | "system";

export const ERROR_CATEGORY_LABELS: Record<ErrorCategory, string> = {
  validation: "用户输入错误",
  auth: "未登录 / 会话失效",
  permission: "权限拒绝",
  not_found: "资源不存在",
  conflict: "状态冲突 / 重复操作",
  rate_limit: "限流 / 配额用尽",
  provider: "外部服务或数据库不可用",
  system: "系统错误",
};

/** 错误码目录（稳定、可检索；与日志/数据库/看板共用） */
export const PRODUCT_ERROR_CODES = {
  SIGNUP_FAILED: { category: "provider", module: "auth", label: "注册失败" },
  LOGIN_FAILED: { category: "auth", module: "auth", label: "登录失败" },
  PROJECT_CREATE_FAILED: { category: "provider", module: "projects", label: "项目创建失败" },
  PROJECT_UPDATE_FAILED: { category: "provider", module: "projects", label: "项目更新失败" },
  PROJECT_DELETE_FAILED: { category: "provider", module: "projects", label: "项目删除失败" },
  PROJECT_QUERY_FAILED: { category: "provider", module: "projects", label: "项目读取失败" },
  AUDIT_START_FAILED: { category: "system", module: "audit", label: "审计启动失败" },
  AUDIT_EXECUTION_FAILED: { category: "system", module: "audit", label: "审计执行失败" },
  REPORT_SAVE_FAILED: { category: "system", module: "reports", label: "报告保存失败" },
  REPORT_READ_FAILED: { category: "provider", module: "reports", label: "报告读取失败" },
  KEYWORD_OP_FAILED: { category: "system", module: "keywords", label: "关键词操作失败" },
  COMPETITOR_OP_FAILED: { category: "system", module: "competitors", label: "竞品操作失败" },
  FEEDBACK_SUBMIT_FAILED: { category: "system", module: "feedback", label: "反馈提交失败" },
  PRODUCT_EVENT_INGEST_FAILED: { category: "validation", module: "product_events", label: "产品事件拒绝/失败" },
} as const satisfies Record<string, { category: ErrorCategory; module: string; label: string }>;

export type ProductErrorCode = keyof typeof PRODUCT_ERROR_CODES;

/** 请求关联 ID：优先复用网关/调用方注入的 x-request-id 或 x-vercel-id，否则新生成 */
export function resolveRequestId(req?: Request | null): string {
  const headerId =
    req?.headers.get("x-request-id")?.trim() || req?.headers.get("x-vercel-id")?.trim() || "";
  if (headerId && /^[A-Za-z0-9_.:-]{8,120}$/.test(headerId)) return headerId;
  return randomUUID();
}

const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const URL_RE = /https?:\/\/[^\s"'<>]+/gi;
const BEARER_RE = /(bearer\s+)[A-Za-z0-9._~+/=-]+/gi;
const KEY_VALUE_SECRET_RE = /\b(token|password|passwd|secret|apikey|api_key|authorization|cookie)\s*[:=]\s*\S+/gi;
const UUID_RE = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;

/** 日志摘要脱敏：去掉邮箱/URL/令牌/密码键值/UUID，截断 200 字符 */
export function sanitizeErrorSummary(raw: string): string {
  return raw
    .replace(BEARER_RE, "$1[redacted]")
    .replace(KEY_VALUE_SECRET_RE, "$1=[redacted]")
    .replace(URL_RE, "[url]")
    .replace(EMAIL_RE, "[email]")
    .replace(UUID_RE, "[id]")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 200);
}

export interface ReportProductErrorInput {
  code: ProductErrorCode;
  requestId?: string | null;
  /** 原始错误（只提取 name/message 并脱敏后进日志，绝不整体序列化） */
  error?: unknown;
  /** 安全的结构化附加上下文（禁止传入用户输入/自由文本） */
  meta?: Record<string, string | number | boolean | null | undefined>;
}

/**
 * 记录一次产品错误。永不抛错；日志与数据库写入失败都静默。
 * 返回 requestId，便于错误响应体/响应头回传给用户支持时引用。
 */
export async function reportProductError(input: ReportProductErrorInput): Promise<string> {
  const def = PRODUCT_ERROR_CODES[input.code];
  const requestId = input.requestId ?? randomUUID();
  const errName =
    input.error instanceof Error
      ? input.error.name
      : input.error && typeof input.error === "object" && "code" in input.error
        ? String((input.error as { code?: unknown }).code ?? "Error")
        : input.error
          ? "Error"
          : null;
  const errMessage =
    input.error instanceof Error
      ? sanitizeErrorSummary(input.error.message)
      : input.error
        ? sanitizeErrorSummary(String(input.error))
        : null;
  try {
    console.error(
      JSON.stringify({
        level: "error",
        kind: "product_error",
        code: input.code,
        category: def.category,
        module: def.module,
        requestId,
        at: new Date().toISOString(),
        errorName: errName,
        errorSummary: errMessage,
        ...(input.meta ? { meta: input.meta } : {}),
      })
    );
  } catch {
    // 日志失败不影响错误返回
  }
  try {
    await insertProductErrorEventRow({
      errorCode: input.code,
      category: def.category,
      module: def.module,
      requestId,
    });
  } catch {
    // 错误事件写入失败不影响业务与日志
  }
  return requestId;
}

/** 快速构造带 requestId 的错误响应体（不破坏既有 error/code 字段契约） */
export function errorBody(
  error: string,
  code: string,
  requestId?: string,
  extra?: Record<string, unknown>
): Record<string, unknown> {
  return {
    error,
    code,
    ...(requestId ? { requestId } : {}),
    ...(extra ?? {}),
  };
}

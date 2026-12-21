// ===== R29 用户反馈服务（Supabase product_feedback + RLS）=====
// 用户侧：只能通过已登录会话写入自己的反馈（RLS: user_id = auth.uid()），
//         普通用户不能读取他人反馈、不能修改处理状态（表级权限 + 无 policy）。
// 管理侧：Owner Console 仅在服务端 checkAdmin() 通过后，经 service_role 读取/更新。

import { createServer } from "@/lib/supabase/server";
import { getAdminClient } from "@/lib/supabase/admin";
import {
  FEEDBACK_CONTENT_MAX,
  FEEDBACK_CONTENT_MIN,
  FEEDBACK_MODULES,
  FEEDBACK_NOTE_MAX,
  FEEDBACK_STATUSES,
  FEEDBACK_TYPES,
  type FeedbackModule,
  type FeedbackStatus,
  type FeedbackType,
} from "./constants";

export {
  FEEDBACK_CONTENT_MAX,
  FEEDBACK_CONTENT_MIN,
  FEEDBACK_MODULES,
  FEEDBACK_NOTE_MAX,
  FEEDBACK_STATUSES,
  FEEDBACK_TYPES,
};
export type { FeedbackModule, FeedbackStatus, FeedbackType };

export interface FeedbackRow {
  id: string;
  userId: string;
  type: FeedbackType;
  content: string;
  rating: number | null;
  module: string;
  status: FeedbackStatus;
  adminNote: string | null;
  createdAt: string;
  updatedAt: string;
}

interface RawFeedbackRow {
  id: string;
  user_id: string;
  type: string;
  content: string;
  rating: number | null;
  module: string;
  status: string;
  admin_note: string | null;
  created_at: string;
  updated_at: string;
}

function mapRow(row: RawFeedbackRow): FeedbackRow {
  return {
    id: String(row.id),
    userId: String(row.user_id),
    type: row.type as FeedbackType,
    content: String(row.content),
    rating: row.rating == null ? null : Number(row.rating),
    module: String(row.module),
    status: row.status as FeedbackStatus,
    adminNote: row.admin_note == null ? null : String(row.admin_note),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

export function isFeedbackType(v: unknown): v is FeedbackType {
  return typeof v === "string" && (FEEDBACK_TYPES as readonly string[]).includes(v);
}
export function isFeedbackModule(v: unknown): v is FeedbackModule {
  return typeof v === "string" && (FEEDBACK_MODULES as readonly string[]).includes(v);
}
export function isFeedbackStatus(v: unknown): v is FeedbackStatus {
  return typeof v === "string" && (FEEDBACK_STATUSES as readonly string[]).includes(v);
}

/** 内容规范化：去首尾空白、折叠连续空白，拒绝纯空白/控制字符过多 */
export function normalizeFeedbackContent(raw: string): string {
  return raw.replace(/\r\n/g, "\n").replace(/[ \t]+\n/g, "\n").trim();
}

export async function validateFeedbackPayload(body: Record<string, unknown>): Promise<
  | { ok: true; type: FeedbackType; content: string; rating: number | null; module: FeedbackModule }
  | { ok: false; code: string; error: string }
> {
  const type = body.type;
  const contentRaw = typeof body.content === "string" ? body.content : "";
  const content = normalizeFeedbackContent(contentRaw);
  const moduleKey = body.module ?? "other";
  let rating: number | null = null;

  if (!isFeedbackType(type)) {
    return { ok: false, code: "INVALID_TYPE", error: "反馈类型无效" };
  }
  if (!isFeedbackModule(moduleKey)) {
    return { ok: false, code: "INVALID_MODULE", error: "产品模块标识无效" };
  }
  if (content.length < FEEDBACK_CONTENT_MIN) {
    return { ok: false, code: "CONTENT_TOO_SHORT", error: "反馈内容过短" };
  }
  if (content.length > FEEDBACK_CONTENT_MAX) {
    return { ok: false, code: "CONTENT_TOO_LONG", error: "反馈内容过长（最多 2000 字符）" };
  }
  if (body.rating !== undefined && body.rating !== null && body.rating !== "") {
    const n = Number(body.rating);
    if (!Number.isInteger(n) || n < 1 || n > 5) {
      return { ok: false, code: "INVALID_RATING", error: "满意度评分必须是 1–5 的整数" };
    }
    rating = n;
  }
  return { ok: true, type, content, rating, module: moduleKey };
}

/** 用户提交反馈（服务端会话 + RLS：user_id 必须是 auth.uid()；不接受客户端传入的 user_id） */
export async function createFeedback(input: {
  userId: string;
  type: FeedbackType;
  content: string;
  rating: number | null;
  module: FeedbackModule;
}): Promise<
  | { ok: true; row: { id: string; createdAt: string; status: FeedbackStatus } }
  | { ok: false; reason: "unavailable" | "write_failed" | "error"; message?: string }
> {
  try {
    const supabase = await createServer();
    const { data, error } = await supabase
      .from("product_feedback")
      .insert({
        user_id: input.userId,
        type: input.type,
        content: input.content,
        rating: input.rating,
        module: input.module,
      })
      .select("id, created_at, status")
      .single();
    if (error || !data) {
      const msg = error?.message ?? "";
      // 表不存在（0020 未应用）与权限/RLS 错误都按不可用处理，不落半截数据
      return { ok: false, reason: /does not exist|schema cache/i.test(msg) ? "unavailable" : "write_failed", message: msg };
    }
    const row = data as { id: string; created_at: string; status: FeedbackStatus };
    return { ok: true, row: { id: String(row.id), createdAt: String(row.created_at), status: row.status } };
  } catch (e) {
    return { ok: false, reason: "error", message: e instanceof Error ? e.message : String(e) };
  }
}

/** 同一用户 N 秒内是否提交过相同内容（重复提交防护） */
export async function hasDuplicateRecentFeedback(input: {
  userId: string;
  type: FeedbackType;
  content: string;
  withinSeconds?: number;
}): Promise<boolean | null> {
  try {
    const supabase = await createServer();
    const since = new Date(Date.now() - (input.withinSeconds ?? 600) * 1000).toISOString();
    const { data, error } = await supabase
      .from("product_feedback")
      .select("id")
      .eq("user_id", input.userId)
      .eq("type", input.type)
      .eq("content", input.content)
      .gte("created_at", since)
      .limit(1);
    if (error) return null;
    return Array.isArray(data) && data.length > 0;
  } catch {
    return null;
  }
}

// ---------- 管理侧（仅 checkAdmin 通过后的服务端调用） ----------

export interface FeedbackListResult {
  available: boolean;
  rows: FeedbackRow[];
  total: number;
}

export async function listFeedbackAdmin(opts?: {
  status?: FeedbackStatus | null;
  type?: FeedbackType | null;
  limit?: number;
}): Promise<FeedbackListResult> {
  const admin = getAdminClient();
  if (!admin) return { available: false, rows: [], total: 0 };
  try {
    const limit = Math.max(1, Math.min(200, Math.trunc(opts?.limit ?? 100)));
    let query = admin
      .from("product_feedback")
      .select("id, user_id, type, content, rating, module, status, admin_note, created_at, updated_at", {
        count: "exact",
      })
      .order("created_at", { ascending: false })
      .limit(limit);
    if (opts?.status) query = query.eq("status", opts.status);
    if (opts?.type) query = query.eq("type", opts.type);
    const { data, error, count } = await query;
    if (error) return { available: false, rows: [], total: 0 };
    return {
      available: true,
      rows: ((data ?? []) as RawFeedbackRow[]).map(mapRow),
      total: typeof count === "number" ? count : (data ?? []).length,
    };
  } catch {
    return { available: false, rows: [], total: 0 };
  }
}

export async function updateFeedbackAdmin(
  id: string,
  patch: { status: FeedbackStatus; adminNote?: string | null }
): Promise<{ ok: true; row: FeedbackRow } | { ok: false; reason: string }> {
  const admin = getAdminClient();
  if (!admin) return { ok: false, reason: "unavailable" };
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) {
    return { ok: false, reason: "invalid_id" };
  }
  try {
    const update: Record<string, unknown> = {
      status: patch.status,
      admin_note: patch.adminNote == null ? null : patch.adminNote.slice(0, FEEDBACK_NOTE_MAX),
    };
    const { data, error } = await admin
      .from("product_feedback")
      .update(update)
      .eq("id", id)
      .select("id, user_id, type, content, rating, module, status, admin_note, created_at, updated_at")
      .maybeSingle();
    if (error) return { ok: false, reason: "update_failed" };
    if (!data) return { ok: false, reason: "not_found" };
    return { ok: true, row: mapRow(data as RawFeedbackRow) };
  } catch {
    return { ok: false, reason: "update_failed" };
  }
}

export interface FeedbackStats {
  available: boolean;
  total: number;
  byStatus: Record<FeedbackStatus, number>;
  byType: Record<FeedbackType, number>;
  /** 全量待处理（status=new）数量，与时间窗口无关 */
  pendingAllTime: number | null;
}

/** 窗口内反馈统计（按 created_at）；不可用时返回 available=false（不冒充 0） */
export async function getFeedbackStats(sinceIso: string): Promise<FeedbackStats> {
  const empty: FeedbackStats = {
    available: false,
    total: 0,
    byStatus: { new: 0, in_progress: 0, resolved: 0 },
    byType: { bug: 0, feature: 0, experience: 0, other: 0 },
    pendingAllTime: null,
  };
  const admin = getAdminClient();
  if (!admin) return empty;
  try {
    // 每条查询独立、带 created_at 下界；数量最多 9 条，成本可忽略
    const tasks: Array<Promise<{ key: string; count: number | null; error: boolean }>> = [];
    const push = (key: string, p: PromiseLike<{ count: number | null; error: unknown }>) => {
      tasks.push(
        Promise.resolve(p).then(
          (r) => ({ key, count: r.error ? null : (r.count ?? 0), error: !!r.error }),
          () => ({ key, count: null, error: true })
        )
      );
    };
    push(
      "total",
      admin.from("product_feedback").select("id", { count: "exact", head: true }).gte("created_at", sinceIso)
    );
    for (const s of FEEDBACK_STATUSES) {
      push(
        `status:${s}`,
        admin
          .from("product_feedback")
          .select("id", { count: "exact", head: true })
          .gte("created_at", sinceIso)
          .eq("status", s)
      );
    }
    for (const t of FEEDBACK_TYPES) {
      push(
        `type:${t}`,
        admin
          .from("product_feedback")
          .select("id", { count: "exact", head: true })
          .gte("created_at", sinceIso)
          .eq("type", t)
      );
    }
    push(
      "pendingAllTime",
      admin.from("product_feedback").select("id", { count: "exact", head: true }).eq("status", "new")
    );
    const results = await Promise.all(tasks);
    const map = new Map(results.map((r) => [r.key, r]));
    if (results.some((r) => r.error)) {
      return { ...empty, available: false };
    }
    const stats: FeedbackStats = {
      available: true,
      total: map.get("total")?.count ?? 0,
      byStatus: { new: 0, in_progress: 0, resolved: 0 },
      byType: { bug: 0, feature: 0, experience: 0, other: 0 },
      pendingAllTime: map.get("pendingAllTime")?.count ?? 0,
    };
    for (const s of FEEDBACK_STATUSES) stats.byStatus[s] = map.get(`status:${s}`)?.count ?? 0;
    for (const t of FEEDBACK_TYPES) stats.byType[t] = map.get(`type:${t}`)?.count ?? 0;
    return stats;
  } catch {
    return empty;
  }
}

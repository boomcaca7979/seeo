// ===== 项目引用解析（server-only）=====
// 将前端传入的项目引用（SQLite 整数 id 字符串 或 Supabase UUID）解析为 SQLite 内部整数项目 id。
// 仅供 API route 使用；禁止被 client component 导入（依赖 supabase server client）。
//
// H-1：任何引用都必须校验归属。纯数字引用也必须经 getProjectById(userId, id) 确认属于
// 当前身份，禁止把其他 Workspace 的项目 id 直通给业务写入/查询。

import { getProjectByDomain, getProjectById, type ProjectRow } from "@/lib/db";
import { isAuthEnabled } from "@/lib/auth-config";

/**
 * 解析失败（UUID 不存在 / SQLite 无对应记录 / 不属于当前用户）返回 null。
 *
 * 双身份域（2026-12 修复）：`userId` 是 Turso 业务域（tursoUserId，SQLite projects.user_id）；
 * `authUserId` 是 Supabase Auth 域（Supabase projects.user_id）。新身份系统下两者不同，
 * 旧实现拿 tursoUserId 去查 Supabase `projects.user_id`，导致所有带项目 UUID 的接口 404。
 * 鉴权模式下缺少 authUserId 直接 fail-closed 返回 null，不做跨域回退。
 */
export async function resolveSqliteProjectId(
  userId: string,
  ref: string,
  authUserId?: string | null
): Promise<number | null> {
  const trimmed = ref.trim();
  if (!trimmed) return null;
  // 纯数字 → SQLite 整数 id：必须确认该 id 属于当前用户
  if (/^\d+$/.test(trimmed)) {
    const id = Number(trimmed);
    if (!Number.isSafeInteger(id) || id <= 0) return null;
    const owned = await getProjectById(userId, id);
    return owned ? owned.id : null;
  }
  // 鉴权模式：Supabase UUID → 按 authUserId 查 domain → 按 tursoUserId 反查整数 id
  if (!isAuthEnabled) return null;
  if (!authUserId) return null;
  const { createServer } = await import("@/lib/supabase/server");
  const supabase = await createServer();
  const { data: project } = await supabase
    .from("projects")
    .select("domain")
    .eq("id", trimmed)
    .eq("user_id", authUserId)
    .single();
  if (!project?.domain) return null;
  const sqliteProject = await getProjectByDomain(userId, project.domain);
  return sqliteProject?.id ?? null;
}

export type OptionalProjectRefResult =
  | { status: "none" }
  | { status: "invalid" }
  | { status: "not_found" }
  | { status: "owned"; project: ProjectRow };

/**
 * 解析请求体/查询参数中「可选的项目引用」（number | 数字字符串 | Supabase UUID）。
 * - 缺省（undefined / null）→ none（调用方按“不关联项目”处理）
 * - 格式非法（空串、非整数、负数、对象等）→ invalid（调用方返回 400）
 * - 格式合法但不属于当前用户/不存在 → not_found（调用方返回 404，不区分“无权”与“不存在”）
 * - 归属成立 → owned（携带项目行，供调用方继续校验 domain 等一致性）
 */
export async function resolveOptionalProjectRef(
  userId: string,
  raw: unknown,
  authUserId?: string | null
): Promise<OptionalProjectRefResult> {
  if (raw === undefined || raw === null) return { status: "none" };
  if (typeof raw === "number") {
    if (!Number.isSafeInteger(raw) || raw <= 0) return { status: "invalid" };
    const project = await getProjectById(userId, raw);
    return project ? { status: "owned", project } : { status: "not_found" };
  }
  if (typeof raw !== "string") return { status: "invalid" };
  const trimmed = raw.trim();
  if (!trimmed) return { status: "invalid" };
  if (/^\d+$/.test(trimmed)) {
    const id = Number(trimmed);
    if (!Number.isSafeInteger(id) || id <= 0) return { status: "invalid" };
    const project = await getProjectById(userId, id);
    return project ? { status: "owned", project } : { status: "not_found" };
  }
  if (!isAuthEnabled) return { status: "not_found" };
  const projectId = await resolveSqliteProjectId(userId, trimmed, authUserId);
  if (projectId === null) return { status: "not_found" };
  const project = await getProjectById(userId, projectId);
  return project ? { status: "owned", project } : { status: "not_found" };
}

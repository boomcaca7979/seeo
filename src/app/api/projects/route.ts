// ===== /api/projects =====
// 项目 CRUD
// 演示模式：数据持久化到 SQLite（user_id='demo-user'）
// 鉴权模式：双写 Supabase projects 表（RLS 按 user_id 过滤）+ SQLite projects 表（存 domain 用于指标关联）
// P2：增加 max_projects 套餐限额校验

import { NextResponse } from "next/server";
import {
  listProjectsWithMetrics,
  listProjectsWithMetricsForUser,
  addProject,
  removeProject,
  renameProject,
  getProjectByDomain,
  getProjectById,
  listProjects,
} from "@/lib/db";
import { requireAuthOrDemo } from "@/lib/auth";
import { requireTursoIdentity, authUserIdFromAuth } from "@/lib/identity/require-turso";
import { isAuthEnabled } from "@/lib/auth-config";
import { createServer } from "@/lib/supabase/server";
import { PlanLimitError, billingErrorToResponse } from "@/lib/guards";
import { isValidDomainHostname } from "@/lib/seo/domain";
import { recordAppActive, recordProjectCreated } from "@/lib/analytics/product-events";
import { errorBody, reportProductError, resolveRequestId } from "@/lib/observability/errors";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const auth = await requireAuthOrDemo();
  if (!auth.allowed) {
    return NextResponse.json({ error: auth.error, code: "AUTH_REQUIRED" }, { status: 401 });
  }
  // 双身份拆分：Supabase projects 走 RLS 会话；Turso 指标面用 tursoUserId
  const tursoIdentity = requireTursoIdentity(auth);
  if (!tursoIdentity.ok) {
    return NextResponse.json(
      { error: "service_unavailable", reason: tursoIdentity.reason },
      { status: 503 },
    );
  }
  const userId = tursoIdentity.userId;

  // 演示模式：直接读 SQLite
  if (!isAuthEnabled) {
    const projects = await listProjectsWithMetrics(userId);
    return NextResponse.json({ data: projects });
  }

  // 鉴权模式：从 Supabase 查项目（RLS 自动按 user_id 过滤），再用 domain 关联本地指标
  const supabase = await createServer();
  const { data: userProjects, error } = await supabase
    .from("projects")
    .select("id, name, domain, created_at")
    .order("created_at", { ascending: true });
  if (error) {
    const requestId = await reportProductError({
      code: "PROJECT_QUERY_FAILED",
      requestId: resolveRequestId(req),
      error: error.message,
    });
    return NextResponse.json(errorBody("查询项目失败", "PROJECT_QUERY_FAILED", requestId), { status: 500 });
  }
  const projects = await listProjectsWithMetricsForUser(userId, userProjects ?? []);
  return NextResponse.json({ data: projects });
}

export async function POST(req: Request) {
  const auth = await requireAuthOrDemo();
  if (!auth.allowed) {
    return NextResponse.json({ error: auth.error, code: "AUTH_REQUIRED" }, { status: 401 });
  }
  // 双身份拆分：Supabase projects.user_id 用 authUserId；SQLite/Turso 面用 tursoUserId
  const tursoIdentity = requireTursoIdentity(auth);
  if (!tursoIdentity.ok) {
    return NextResponse.json(
      { error: "service_unavailable", reason: tursoIdentity.reason },
      { status: 503 },
    );
  }
  const userId = tursoIdentity.userId;
  const authUserId = authUserIdFromAuth(auth);

  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: "请求体格式错误，需要 JSON", code: "INVALID_JSON" }, { status: 400 });
  }

  const name = String(body.name ?? "").trim();
  const domain = String(body.domain ?? "").trim();

  if (!name) {
    return NextResponse.json({ error: "项目名称不能为空", code: "NAME_REQUIRED" }, { status: 400 });
  }
  if (!domain) {
    return NextResponse.json({ error: "域名不能为空", code: "DOMAIN_REQUIRED" }, { status: 400 });
  }

  // 域名格式校验：与 /api/audit/* 抓取层共用 seo/domain.ts 的单一标签规则
  //（P3-2：旧 inline 正则的非首标签只允许纯字母，错误拒绝了 guest2.e2e-seo.test、a.example.com 等合法主机名）
  if (!isValidDomainHostname(domain)) {
    return NextResponse.json({ error: "域名格式不正确，如 example.com", code: "INVALID_DOMAIN" }, { status: 400 });
  }

  // 重复检查（SQLite 侧）
  const existing = await getProjectByDomain(userId, domain);
  if (existing) {
    return NextResponse.json({ error: "该域名已存在项目", code: "PROJECT_EXISTS" }, { status: 400 });
  }

  // P2：套餐项目数量限额校验（max_projects）
  // free=1, lite=3, pro=10（详见 billing.ts DEFAULT_PLAN_LIMITS）
  const maxProjects = auth.limits.max_projects;
  const existingProjects = await listProjects(userId);
  if (existingProjects.length >= maxProjects) {
    const err = new PlanLimitError("项目", auth.plan, maxProjects, "PROJECT_LIMIT_REACHED");
    const { status, body: errBody } = billingErrorToResponse(err);
    return NextResponse.json(errBody, { status });
  }

  // 鉴权模式：先写 Supabase，再写 SQLite
  if (isAuthEnabled) {
    const supabase = await createServer();
    // Supabase projects.user_id 必须是 authUserId（FK auth.users + RLS 域），
    // 不得被旧 Turso 身份覆盖
    if (!authUserId) {
      return NextResponse.json({ error: "未认证", code: "AUTH_REQUIRED" }, { status: 401 });
    }
    const { data: supaProject, error: supaErr } = await supabase
      .from("projects")
      .insert({ user_id: authUserId, name, domain })
      .select("id, name, domain, created_at, updated_at")
      .single();
    if (supaErr || !supaProject) {
      const requestId = await reportProductError({
        code: "PROJECT_CREATE_FAILED",
        requestId: resolveRequestId(req),
        error: supaErr?.message ?? "missing project row",
      });
      return NextResponse.json(
        errorBody("创建项目失败（Supabase）", "PROJECT_CREATE_FAILED", requestId),
        { status: 500 }
      );
    }
    // 同步写 SQLite（存 domain 用于指标关联，user_id 隔离）
    await addProject(userId, name, domain);
    // R29 第一方产品事件：真实创建成功后才记录（不记域名/名称）
    await Promise.all([
      recordProjectCreated(userId, String(supaProject.id)),
      recordAppActive(userId),
    ]);
    return NextResponse.json({ data: supaProject });
  }

  // 演示模式：只写 SQLite
  const created = await addProject(userId, name, domain);
  await Promise.all([recordProjectCreated(userId, created.id), recordAppActive(userId)]);
  return NextResponse.json({ data: created });
}

export async function DELETE(req: Request) {
  const auth = await requireAuthOrDemo();
  if (!auth.allowed) {
    return NextResponse.json({ error: auth.error, code: "AUTH_REQUIRED" }, { status: 401 });
  }
  // 双身份拆分：Supabase projects 条件用 authUserId；SQLite/Turso 清理用 tursoUserId
  const tursoIdentity = requireTursoIdentity(auth);
  if (!tursoIdentity.ok) {
    return NextResponse.json(
      { error: "service_unavailable", reason: tursoIdentity.reason },
      { status: 503 },
    );
  }
  const userId = tursoIdentity.userId;
  const authUserId = authUserIdFromAuth(auth);

  const { searchParams } = new URL(req.url);
  const idParam = searchParams.get("id") ?? "";

  // 鉴权模式：id 是 Supabase UUID
  if (isAuthEnabled) {
    if (!authUserId) {
      return NextResponse.json({ error: "未认证", code: "AUTH_REQUIRED" }, { status: 401 });
    }
    const supabase = await createServer();
    // 先查 domain（用于删除 SQLite 侧关联数据）
    // 三层保护：Server Auth + 显式 user_id 条件（authUserId 域）+ Supabase RLS
    const { data: project } = await supabase
      .from("projects")
      .select("domain")
      .eq("id", idParam)
      .eq("user_id", authUserId)
      .single();
    if (!project) {
      return NextResponse.json({ error: "未找到该项目", code: "PROJECT_NOT_FOUND" }, { status: 404 });
    }
    // 删 Supabase（同样带 user_id 条件，不依赖 RLS 单独兜底）
    const { error: delErr } = await supabase
      .from("projects")
      .delete()
      .eq("id", idParam)
      .eq("user_id", authUserId);
    if (delErr) {
      const requestId = await reportProductError({
        code: "PROJECT_DELETE_FAILED",
        requestId: resolveRequestId(req),
        error: delErr.message,
      });
      return NextResponse.json(errorBody("删除项目失败", "PROJECT_DELETE_FAILED", requestId), { status: 500 });
    }
    // 删 SQLite（按 domain + user_id）
    const sqliteProject = await getProjectByDomain(userId, project.domain);
    if (sqliteProject) {
      await removeProject(userId, sqliteProject.id);
    }
    return NextResponse.json({ data: { ok: true } });
  }

  // 演示模式：id 是 SQLite 整数
  const id = Number(idParam);
  if (!Number.isInteger(id) || id <= 0) {
    return NextResponse.json({ error: "id 参数无效", code: "INVALID_ID" }, { status: 400 });
  }
  const ok = await removeProject(userId, id);
  if (!ok) {
    return NextResponse.json({ error: "未找到该项目", code: "PROJECT_NOT_FOUND" }, { status: 404 });
  }
  return NextResponse.json({ data: { ok: true } });
}


/**
 * PATCH /api/projects?id=<UUID|demo id> — 编辑项目名称。
 * 域名不可修改：审计/关键词/排名历史均按 domain 关联，改域名会使既有数据脱钩。
 * 鉴权模式双写：先改 Turso（tursoUserId 域），再改 Supabase（authUserId 域），
 * Supabase 失败时回滚 Turso 名称；查询与更新都显式带 user_id 归属条件。
 */
export async function PATCH(req: Request) {
  const auth = await requireAuthOrDemo();
  if (!auth.allowed) {
    return NextResponse.json({ error: auth.error, code: "AUTH_REQUIRED" }, { status: 401 });
  }
  const tursoIdentity = requireTursoIdentity(auth);
  if (!tursoIdentity.ok) {
    return NextResponse.json(
      { error: "service_unavailable", reason: tursoIdentity.reason },
      { status: 503 },
    );
  }
  const userId = tursoIdentity.userId;
  const authUserId = authUserIdFromAuth(auth);

  const { searchParams } = new URL(req.url);
  const idParam = (searchParams.get("id") ?? "").trim();
  if (!idParam) {
    return NextResponse.json({ error: "id 参数无效", code: "INVALID_ID" }, { status: 400 });
  }

  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: "请求体格式错误，需要 JSON", code: "INVALID_JSON" }, { status: 400 });
  }

  if (typeof body.domain === "string" && body.domain.trim()) {
    return NextResponse.json(
      { error: "项目域名创建后不可修改（历史审计与关键词按域名关联）", code: "DOMAIN_IMMUTABLE" },
      { status: 400 },
    );
  }
  const name = String(body.name ?? "").trim();
  if (!name) {
    return NextResponse.json({ error: "项目名称不能为空", code: "NAME_REQUIRED" }, { status: 400 });
  }
  if (name.length > 100) {
    return NextResponse.json({ error: "项目名称不能超过 100 个字符", code: "NAME_TOO_LONG" }, { status: 400 });
  }

  if (isAuthEnabled) {
    if (!authUserId) {
      return NextResponse.json({ error: "未认证", code: "AUTH_REQUIRED" }, { status: 401 });
    }
    const supabase = await createServer();
    const { data: existing, error: readErr } = await supabase
      .from("projects")
      .select("domain")
      .eq("id", idParam)
      .eq("user_id", authUserId)
      .maybeSingle();
    if (readErr) {
      const requestId = await reportProductError({
        code: "PROJECT_QUERY_FAILED",
        requestId: resolveRequestId(req),
        error: readErr.message,
      });
      return NextResponse.json(errorBody("查询项目失败", "PROJECT_QUERY_FAILED", requestId), { status: 500 });
    }
    if (!existing?.domain) {
      return NextResponse.json({ error: "未找到该项目", code: "PROJECT_NOT_FOUND" }, { status: 404 });
    }
    const sqliteProject = await getProjectByDomain(userId, existing.domain);
    if (sqliteProject) {
      await renameProject(userId, sqliteProject.id, name);
    }
    const { data: updated, error: updErr } = await supabase
      .from("projects")
      .update({ name, updated_at: new Date().toISOString() })
      .eq("id", idParam)
      .eq("user_id", authUserId)
      .select("id, name, domain, created_at, updated_at")
      .single();
    if (updErr || !updated) {
      // 回滚 Turso 侧名称，避免双写不一致
      if (sqliteProject) {
        await renameProject(userId, sqliteProject.id, sqliteProject.name);
      }
      const requestId = await reportProductError({
        code: "PROJECT_UPDATE_FAILED",
        requestId: resolveRequestId(req),
        error: updErr?.message ?? "missing updated row",
      });
      return NextResponse.json(errorBody("更新项目失败", "PROJECT_UPDATE_FAILED", requestId), { status: 500 });
    }
    return NextResponse.json({ data: updated });
  }

  // 演示模式：id 是 SQLite 整数
  const id = Number(idParam);
  if (!Number.isInteger(id) || id <= 0) {
    return NextResponse.json({ error: "id 参数无效", code: "INVALID_ID" }, { status: 400 });
  }
  const existing = await getProjectById(userId, id);
  if (!existing) {
    return NextResponse.json({ error: "未找到该项目", code: "PROJECT_NOT_FOUND" }, { status: 404 });
  }
  const ok = await renameProject(userId, id, name);
  if (!ok) {
    return NextResponse.json({ error: "未找到该项目", code: "PROJECT_NOT_FOUND" }, { status: 404 });
  }
  return NextResponse.json({ data: { ...existing, name } });
}

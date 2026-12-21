// ===== /api/competitors =====
// GET：返回项目下所有竞品（query: project_id）
// POST：创建竞品（body: { project_id, domain, name? }）
// DELETE：删除竞品（query: id）

import { NextResponse } from "next/server";
import { requireTursoIdentity, authUserIdFromAuth } from "@/lib/identity/require-turso";
import {
  listCompetitors,
  countCompetitors,
  createCompetitor,
  updateCompetitor,
  deleteCompetitor,
  getCompetitorById,
  getProjectById,
} from "@/lib/db";
import { peekUsage } from "@/lib/seo/cache";
import { requireAuthOrDemo } from "@/lib/auth";
import { PlanLimitError, billingErrorToResponse } from "@/lib/guards";
import { resolveSqliteProjectId } from "@/lib/project-ref";
import { normalizeCompetitorDomain } from "@/lib/competitor-domain";
import { recordAppActive, recordCompetitorCreated } from "@/lib/analytics/product-events";
import { errorBody, reportProductError, resolveRequestId } from "@/lib/observability/errors";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const auth = await requireAuthOrDemo();
  if (!auth.allowed) {
    return NextResponse.json({ error: auth.error, code: "AUTH_REQUIRED" }, { status: 401 });
  }
  const tursoIdentity = requireTursoIdentity(auth);
  if (!tursoIdentity.ok) {
    // 双身份解析不可用（fail-closed）：Turso 面拒绝，不得降级写入
    return NextResponse.json(
      { error: "service_unavailable", reason: tursoIdentity.reason },
      { status: 503 },
    );
  }
  const userId = tursoIdentity.userId;
  const plan = auth.plan;
  const { searchParams } = new URL(req.url);
  // project_id 接受前端项目引用：演示模式为整数字符串，鉴权模式为 Supabase UUID
  const projectRef = (searchParams.get("project_id") ?? "").trim();
  if (!projectRef) {
    return NextResponse.json({ error: "project_id 参数无效", code: "INVALID_PROJECT_ID" }, { status: 400 });
  }
  const projectId = await resolveSqliteProjectId(userId, projectRef, authUserIdFromAuth(auth));
  if (projectId === null) {
    return NextResponse.json({ error: "未找到该项目", code: "PROJECT_NOT_FOUND" }, { status: 404 });
  }

  const list = await listCompetitors(userId, projectId);
  const usage = await peekUsage(userId, "serpapi", plan);
  return NextResponse.json({ data: list, usage });
}

export async function POST(req: Request) {
  const auth = await requireAuthOrDemo();
  if (!auth.allowed) {
    return NextResponse.json({ error: auth.error, code: "AUTH_REQUIRED" }, { status: 401 });
  }
  const tursoIdentity = requireTursoIdentity(auth);
  if (!tursoIdentity.ok) {
    // 双身份解析不可用（fail-closed）：Turso 面拒绝，不得降级写入
    return NextResponse.json(
      { error: "service_unavailable", reason: tursoIdentity.reason },
      { status: 503 },
    );
  }
  const userId = tursoIdentity.userId;
  const plan = auth.plan;
  let body: { project_id?: string | number; domain?: string; name?: string };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "请求体格式错误，需要 JSON", code: "INVALID_JSON" }, { status: 400 });
  }

  const rawDomain = String(body.domain ?? "").trim();
  const domain = normalizeCompetitorDomain(rawDomain) ?? "";
  const name = body.name?.trim() || undefined;

  const projectRef = String(body.project_id ?? "").trim();
  if (!projectRef) {
    return NextResponse.json({ error: "project_id 参数无效", code: "INVALID_PROJECT_ID" }, { status: 400 });
  }
  const projectId = await resolveSqliteProjectId(userId, projectRef, authUserIdFromAuth(auth));
  if (projectId === null) {
    return NextResponse.json({ error: "未找到该项目", code: "PROJECT_NOT_FOUND" }, { status: 404 });
  }
  if (!rawDomain) {
    return NextResponse.json({ error: "domain 不能为空", code: "DOMAIN_REQUIRED" }, { status: 400 });
  }
  if (!domain) {
    return NextResponse.json({ error: "domain 格式无效", code: "INVALID_DOMAIN" }, { status: 400 });
  }

  // 校验项目存在
  const project = await getProjectById(userId, projectId);
  if (!project) {
    return NextResponse.json({ error: "未找到该项目", code: "PROJECT_NOT_FOUND" }, { status: 404 });
  }

  // 不能添加自己为竞品
  const projectDomain = normalizeCompetitorDomain(project.domain) ?? project.domain.toLowerCase();
  if (domain === projectDomain) {
    return NextResponse.json({ error: "不能添加自己为竞品", code: "SELF_COMPETITOR" }, { status: 400 });
  }

  // P3.5：套餐竞品数量限额校验（max_competitors，project-scoped）
  const maxCompetitors = auth.limits.max_competitors;
  const existingCount = await countCompetitors(userId, projectId);
  if (existingCount >= maxCompetitors) {
    const err = new PlanLimitError("竞品", auth.plan, maxCompetitors, "COMPETITOR_LIMIT_REACHED");
    const { status, body } = billingErrorToResponse(err);
    return NextResponse.json(body, { status });
  }

  try {
    const created = await createCompetitor(userId, { project_id: projectId, domain, name: name ?? null });
    const usage = await peekUsage(userId, "serpapi", plan);
    // R29：创建成功后才记（不记竞品域名/名称，仅 ref=competitor:<id>）；事件失败不影响响应
    await Promise.all([recordCompetitorCreated(userId, created.id), recordAppActive(userId)]);
    return NextResponse.json({ data: created, usage }, { status: 201 });
  } catch (e) {
    const msg = (e as Error).message;
    if (msg.includes("UNIQUE")) {
      return NextResponse.json({ error: "该竞品域名已存在", code: "COMPETITOR_EXISTS" }, { status: 400 });
    }
    const requestId = await reportProductError({
      code: "COMPETITOR_OP_FAILED",
      requestId: resolveRequestId(req),
      error: e,
      meta: { op: "create" },
    });
    return NextResponse.json(errorBody("竞品操作失败，请稍后重试", "COMPETITOR_OP_FAILED", requestId), { status: 500 });
  }
}

// ===== PATCH：编辑竞品（名称 / 域名）=====
// 归属只按 (id, tursoUserId) 解析；body 中的 user_id / tursoUserId 被忽略，
// project_id 仅允许与当前竞品所属项目一致（不可借编辑转移项目）；不调用任何付费 Provider。
const COMPETITOR_NAME_MAX_LEN = 100;

export async function PATCH(req: Request) {
  const auth = await requireAuthOrDemo();
  if (!auth.allowed) {
    return NextResponse.json({ error: auth.error, code: "AUTH_REQUIRED" }, { status: 401 });
  }
  const tursoIdentity = requireTursoIdentity(auth);
  if (!tursoIdentity.ok) {
    // 双身份解析不可用（fail-closed）：Turso 面拒绝，不得降级写入
    return NextResponse.json(
      { error: "service_unavailable", reason: tursoIdentity.reason },
      { status: 503 },
    );
  }
  const userId = tursoIdentity.userId;
  const plan = auth.plan;
  const { searchParams } = new URL(req.url);
  const id = Number(searchParams.get("id") ?? "");
  if (!Number.isInteger(id) || id <= 0) {
    return NextResponse.json({ error: "id 参数无效", code: "INVALID_ID" }, { status: 400 });
  }

  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    return NextResponse.json({ error: "请求体格式错误，需要 JSON", code: "INVALID_JSON" }, { status: 400 });
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return NextResponse.json({ error: "请求体格式错误，需要 JSON 对象", code: "INVALID_JSON" }, { status: 400 });
  }
  const body = raw as Record<string, unknown>;
  const has = (key: string) => Object.prototype.hasOwnProperty.call(body, key) && body[key] !== undefined;

  const patch: { domain?: string; name?: string | null } = {};
  if (has("domain")) {
    if (typeof body.domain !== "string") {
      return NextResponse.json({ error: "domain 格式无效", code: "INVALID_DOMAIN" }, { status: 400 });
    }
    const normalized = normalizeCompetitorDomain(body.domain);
    if (!normalized) {
      return NextResponse.json({ error: "domain 格式无效", code: "INVALID_DOMAIN" }, { status: 400 });
    }
    patch.domain = normalized;
  }
  if (has("name")) {
    if (body.name !== null && typeof body.name !== "string") {
      return NextResponse.json({ error: "name 格式无效", code: "INVALID_NAME" }, { status: 400 });
    }
    const name = body.name === null ? null : body.name.trim();
    if (name && name.length > COMPETITOR_NAME_MAX_LEN) {
      return NextResponse.json({ error: `name 不能超过 ${COMPETITOR_NAME_MAX_LEN} 个字符`, code: "NAME_TOO_LONG" }, { status: 400 });
    }
    patch.name = name || null;
  }
  if (patch.domain === undefined && patch.name === undefined) {
    return NextResponse.json({ error: "没有可更新的字段", code: "NO_CHANGES" }, { status: 400 });
  }

  // 竞品归属（id + tursoUserId）；不存在与不属于当前用户统一 404
  const existing = await getCompetitorById(userId, id);
  if (!existing) {
    return NextResponse.json({ error: "未找到该竞品", code: "COMPETITOR_NOT_FOUND" }, { status: 404 });
  }
  // 所属项目仍必须属于当前用户（防御历史脏数据）
  const project = await getProjectById(userId, existing.project_id);
  if (!project) {
    return NextResponse.json({ error: "未找到该竞品", code: "COMPETITOR_NOT_FOUND" }, { status: 404 });
  }
  // 不允许借编辑把竞品转移到其他项目
  if (has("project_id")) {
    const ref = String(body.project_id ?? "").trim();
    const resolved = ref ? await resolveSqliteProjectId(userId, ref, authUserIdFromAuth(auth)) : null;
    if (resolved !== existing.project_id) {
      return NextResponse.json({ error: "竞品所属项目不可修改", code: "PROJECT_IMMUTABLE" }, { status: 400 });
    }
  }
  // 修改后的域名不能是项目自身域名
  if (patch.domain !== undefined) {
    const projectDomain = normalizeCompetitorDomain(project.domain) ?? project.domain.toLowerCase();
    if (patch.domain === projectDomain) {
      return NextResponse.json({ error: "不能把项目自身域名设为竞品", code: "SELF_COMPETITOR" }, { status: 400 });
    }
  }

  try {
    const updated = await updateCompetitor(userId, id, patch);
    if (!updated) {
      return NextResponse.json({ error: "未找到该竞品", code: "COMPETITOR_NOT_FOUND" }, { status: 404 });
    }
    const usage = await peekUsage(userId, "serpapi", plan);
    return NextResponse.json({ data: updated, usage });
  } catch (e) {
    const msg = (e as Error).message ?? "";
    if (msg.includes("UNIQUE")) {
      return NextResponse.json({ error: "该竞品域名已存在", code: "COMPETITOR_EXISTS" }, { status: 400 });
    }
    const requestId = await reportProductError({
      code: "COMPETITOR_OP_FAILED",
      requestId: resolveRequestId(req),
      error: e,
      meta: { op: "update" },
    });
    return NextResponse.json(errorBody("竞品操作失败，请稍后重试", "COMPETITOR_OP_FAILED", requestId), { status: 500 });
  }
}

export async function DELETE(req: Request) {
  const auth = await requireAuthOrDemo();
  if (!auth.allowed) {
    return NextResponse.json({ error: auth.error, code: "AUTH_REQUIRED" }, { status: 401 });
  }
  const tursoIdentity = requireTursoIdentity(auth);
  if (!tursoIdentity.ok) {
    // 双身份解析不可用（fail-closed）：Turso 面拒绝，不得降级写入
    return NextResponse.json(
      { error: "service_unavailable", reason: tursoIdentity.reason },
      { status: 503 },
    );
  }
  const userId = tursoIdentity.userId;
  const plan = auth.plan;
  const { searchParams } = new URL(req.url);
  const id = Number(searchParams.get("id") ?? "");

  if (!Number.isInteger(id) || id <= 0) {
    return NextResponse.json({ error: "id 参数无效", code: "INVALID_ID" }, { status: 400 });
  }

  let ok: boolean;
  try {
    ok = await deleteCompetitor(userId, id);
  } catch (e) {
    const requestId = await reportProductError({
      code: "COMPETITOR_OP_FAILED",
      requestId: resolveRequestId(req),
      error: e,
      meta: { op: "delete" },
    });
    return NextResponse.json(errorBody("竞品操作失败，请稍后重试", "COMPETITOR_OP_FAILED", requestId), { status: 500 });
  }
  if (!ok) {
    return NextResponse.json({ error: "未找到该竞品", code: "COMPETITOR_NOT_FOUND" }, { status: 404 });
  }
  const usage = await peekUsage(userId, "serpapi", plan);
  return NextResponse.json({ data: { ok: true }, usage });
}

// ===== POST /api/audit/start =====
// 发起一次技术审计：异步执行（after），立即返回 auditId，前端轮询状态
// 防滥用：同一域名 1 小时内只允许一次 + IP/用户每日限额
// P2：增加 depth 权限校验（free=quick only）+ audit_daily_limit 套餐限额

import { NextResponse, after } from "next/server";
import {
  createAudit,
  getLatestAudit,
  getProjectByDomain,
  reapStaleRunningAudit,
  tryIncrementAuditDailyUsage,
} from "@/lib/db";
import { runAudit, type AuditDepth } from "@/lib/audit";
import { autoScanOpportunitiesAfterAudit } from "@/lib/seo/audit-opportunity-trigger";
import { requireAuthAllowGuest, resolveGuestOwner } from "@/lib/auth";
import { requireTursoIdentity } from "@/lib/identity/require-turso";
import { checkAuditRateLimit, buildRateLimitKey } from "@/lib/rate-limit";
import { FeatureNotAllowedError, PlanLimitError, billingErrorToResponse } from "@/lib/guards";
import { requireFeature } from "@/lib/guards";
import {
  recordAnonymousAuditStarted,
  recordAnonymousProductEvent,
  recordAppActive,
  recordAuditStarted,
  utcDayKey,
} from "@/lib/analytics/product-events";
import { coarseDeviceClass, resolveAnonymousIdentity } from "@/lib/analytics/anonymous-identity";
import { errorBody, reportProductError, resolveRequestId } from "@/lib/observability/errors";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300; // after 任务的最大执行时长

const COOLDOWN_MS = 60 * 60 * 1000; // 1 小时

function todayStr(): string {
  const d = new Date();
  const off = d.getTimezoneOffset();
  const local = new Date(d.getTime() - off * 60_000);
  return local.toISOString().slice(0, 10);
}

export async function POST(req: Request) {
  const auth = await requireAuthAllowGuest();
  if (!auth.allowed) {
    return NextResponse.json({ error: auth.error, code: "AUTH_REQUIRED" }, { status: 401 });
  }
  // 登录用户按账号归属；未登录访客按服务端签发的访客会话 Cookie 归属（H-7）
  const guest = auth.user ? null : resolveGuestOwner(req);
  // 双身份（策略 B）：登录用户的审计归属键 = tursoUserId（已认领旧身份的用户
  // 审计落入旧 UUID 命名空间）；访客走 H-7 会话令牌，不经 identity_map。
  let userId: string;
  if (auth.user) {
    const tursoIdentity = requireTursoIdentity(auth);
    if (!tursoIdentity.ok) {
      // fail-closed：解析不可用时审计面拒绝（不降级写入 authUserId 名下）
      return NextResponse.json(
        { error: "service_unavailable", reason: tursoIdentity.reason },
        { status: 503 },
      );
    }
    userId = tursoIdentity.userId;
  } else {
    userId = guest!.ownerId;
  }
  const isAuthed = !!auth.user;
  const plan = auth.plan;
  const auditDailyLimit = auth.limits.audit_daily_limit;

  // Rate limit：匿名每天 3 次，登录每天 20 次（原有防滥用逻辑保留）
  const rlKey = buildRateLimitKey(req, isAuthed ? userId : undefined);
  const rl = checkAuditRateLimit(rlKey, isAuthed);
  if (!rl.allowed) {
    const resetHours = Math.round(rl.resetMs / (60 * 60 * 1000));
    return NextResponse.json({
      error: `今日审计次数已达上限，请约 ${resetHours} 小时后再试`, code: "AUDIT_RATE_LIMITED",
      data: { resetMs: rl.resetMs },
    }, { status: 429 });
  }

  // P2：套餐级每日审计限额检查（audit_daily_limit）
  // 使用原子 tryIncrementAuditDailyUsage 消除 TOCTOU 竞态
  const today = todayStr();

  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: "请求体格式错误，需要 JSON", code: "INVALID_JSON" }, { status: 400 });
  }

  const rawDomain = String(body.domain ?? "").trim();
  if (!rawDomain) {
    return NextResponse.json({ error: "域名不能为空", code: "DOMAIN_REQUIRED" }, { status: 400 });
  }

  // depth 参数：'quick'（默认，只爬首页）| 'full'（50 页 BFS）
  const rawDepth = String(body.depth ?? "quick").trim().toLowerCase();
  const depth: AuditDepth = rawDepth === "full" ? "full" : "quick";

  // P2：Audit 深度权限校验
  // free: 只允许 quick（audit_max_depth=1）
  // pro: 允许 full（audit_max_depth >= 3）
  if (depth === "full") {
    try {
      await requireFeature(userId, "full_audit");
    } catch (e) {
      if (e instanceof FeatureNotAllowedError) {
        const { status, body: errBody } = billingErrorToResponse(e);
        return NextResponse.json(errBody, { status });
      }
      throw e;
    }
  }

  // 简单规范化：去掉协议前缀，只保留 host
  let domain = rawDomain;
  domain = domain.replace(/^https?:\/\//i, "");
  domain = domain.replace(/\/.*$/, "");
  domain = domain.toLowerCase().trim();

  // 域名格式校验：支持多段子域（如 www.example.com），与 /api/projects 正则对齐
  // 禁止以 - 开头/结尾，TLD 2-63 字符
  if (!domain || !/^(?=.{1,253}$)(?!-)(?:[a-z0-9-]{1,63}(?<!-)\.)+[a-z]{2,63}$/i.test(domain)) {
    return NextResponse.json({ error: "域名格式无效，如 example.com", code: "INVALID_DOMAIN" }, { status: 400 });
  }

  // R31 匿名访客漏斗：域名通过服务端基础校验后记 free_audit_submitted（只统计未登录访客）。
  // 匿名分析身份只来自 HttpOnly 匿名 Cookie（无则首次签发并把 Set-Cookie 带回所有后续响应，
  // 避免事件挂在浏览器拿不到的新身份上）；与访客业务身份 guest:{token} 完全独立。
  const anon = isAuthed ? null : resolveAnonymousIdentity(req);
  const withAnonCookie = (res: NextResponse): NextResponse => {
    if (anon?.setCookie) res.headers.append("Set-Cookie", anon.setCookie);
    return res;
  };
  if (anon) {
    await recordAnonymousProductEvent({
      event: "free_audit_submitted",
      anonymousId: anon.anonId,
      refId: `submit:${utcDayKey()}`,
      props: { depth, device: coarseDeviceClass(req.headers.get("user-agent")) },
    });
  }

  // 防滥用：按 depth 分别限制 1 小时冷却
  // 先回收因 after() 被服务器回收而永久停留在 running 的审计行，避免 409 拦截阻止用户重跑
  await reapStaleRunningAudit(userId, domain);
  const latest = await getLatestAudit(userId, domain);
  if (latest && latest.status === "running") {
    return NextResponse.json({
      error: "该域名审计正在进行中，请等待完成", code: "AUDIT_IN_PROGRESS",
      data: { auditId: latest.id, status: "running", pagesCrawled: latest.pages_crawled },
    }, { status: 409 });
  }
  if (
    latest &&
    latest.status !== "failed" &&
    latest.depth === depth &&
    latest.started_at
  ) {
    const startedAt = new Date(latest.started_at + "Z").getTime();
    if (!Number.isNaN(startedAt)) {
      const elapsed = Date.now() - startedAt;
      if (elapsed < COOLDOWN_MS) {
        const remainingMs = COOLDOWN_MS - elapsed;
        const remainingMin = Math.max(1, Math.round(remainingMs / 60_000));
        const depthLabel = depth === "full" ? "深度审计" : "快速审计";
        return withAnonCookie(NextResponse.json({
          error: `该域名${depthLabel}冷却中，请约 ${remainingMin} 分钟后再试（同模式 1 小时内仅允许一次，可切另一种模式）`,
      code: "AUDIT_COOLDOWN",
          data: { cooldownRemainingMs: remainingMs, lastAuditId: latest.id },
        }, { status: 429 }));
      }
    }
  }

  // P2：原子消耗审计每日用量（UPSERT + WHERE used < limit，消除 TOCTOU 竞态）
  const auditResult = await tryIncrementAuditDailyUsage(userId, today, auditDailyLimit);
  if (!auditResult.ok) {
    const err = new PlanLimitError("每日审计", plan, auditDailyLimit, "AUDIT_DAILY_LIMIT_REACHED");
    const { status, body: errBody } = billingErrorToResponse(err);
    return withAnonCookie(NextResponse.json(errBody, { status }));
  }

  // 创建审计记录（status=running）；若该域名已归属当前用户的项目，记录 project_id
  const project = await getProjectByDomain(userId, domain).catch(() => null);
  let audit: Awaited<ReturnType<typeof createAudit>>;
  try {
    audit = await createAudit(userId, domain, depth, project?.id ?? null);
  } catch (err) {
    const requestId = await reportProductError({
      code: "AUDIT_START_FAILED",
      requestId: resolveRequestId(req),
      error: err,
    });
    return withAnonCookie(NextResponse.json(
      errorBody("审计任务创建失败，请稍后重试", "AUDIT_START_FAILED", requestId),
      { status: 500 }
    ));
  }

  // R29 第一方产品事件：审计行已真实持久化（running）后才记 audit_started；
  // 仅真实注册账号（guest:/demo 由事件层过滤），不记域名/URL。
  await Promise.all([
    recordAuditStarted(userId, audit.id, { depth, projectId: project?.id ?? null }),
    recordAppActive(userId),
    ...(anon
      ? [recordAnonymousAuditStarted(anon.anonId, audit.id, { depth, projectId: project?.id ?? null })]
      : []),
  ]);

  // 免费/套餐配额使用埋点（仅记录资源名与深度；guest 不记；失败不影响审计）
  try {
    const { recordQuotaUsed } = await import("@/lib/analytics/server");
    await recordQuotaUsed(userId, "audit", { depth });
  } catch {
    // analytics 失败不阻断审计创建
  }

  // 异步执行审计：after() 在响应返回后继续执行，不阻塞用户
  // runAudit 内部已处理 finishAudit / addAuditIssue / 失败兜底
  after(async () => {
    let result: Awaited<ReturnType<typeof runAudit>> | null = null;
    try {
      result = await runAudit(userId, audit.id, domain, { depth, analyticsAnonId: anon?.anonId ?? null });
    } catch (err) {
      console.error(`[audit ${audit.id}] async failed:`, err);
      await reportProductError({
        code: "AUDIT_EXECUTION_FAILED",
        requestId: `audit:${audit.id}`,
        error: err,
        meta: { auditId: audit.id, stage: "after_hook" },
      });
      return;
    }
    // 审计成功完成 → 自动生成机会（复用现有 scanner；fire-and-forget，失败不影响审计结果）。
    // 仅登录用户：游客审计按 IP 归属，没有可挂机会的项目。
    if (
      (result.status === "completed" || result.status === "completed_with_warnings") &&
      isAuthed
    ) {
      await autoScanOpportunitiesAfterAudit(userId, plan, domain);
    }
  });

  // 立即返回 auditId，前端轮询 /api/audit/latest 获取进度
  const response = NextResponse.json({
    data: {
      auditId: audit.id,
      domain,
      depth,
      status: "running",
      message: "审计已开始，请稍后刷新查看结果",
      auditUsage: { used: auditResult.used, limit: auditResult.limit },
    },
  });
  // 首次访客：服务端签发访客会话 Cookie，后续 status/latest/claim 仅认该 Cookie
  if (guest?.setCookie) response.headers.append("Set-Cookie", guest.setCookie);
  // R31 匿名分析身份 Cookie（首次访问未由页面事件签发时在此补发）
  if (anon?.setCookie) response.headers.append("Set-Cookie", anon.setCookie);
  return response;
}

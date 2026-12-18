// ===== POST /api/audit/reaudit =====
// 复验重新审计：完成行动后对同一网站重新运行现有 Audit 引擎，用于验证问题是否真正解决。
// 与 /api/audit/start 的差异：
//   - 不受「同模式 1 小时冷却」限制（复验必须能及时执行），但仍受运行中互斥、每日审计配额、
//     速率限制与 full 深度套餐权限约束；
//   - 只允许在存在待验证行动/未解决 Finding 时发起，避免无意义重复消耗抓取资源；
//   - 完全复用同一套 createAudit + runAudit（不建第二套抓取系统），审计完成后由
//     syncFindingsAfterAudit 自动比对并写入验证结果。

import { NextResponse, after } from "next/server";
import {
  createAudit,
  getLatestAudit,
  getProjectByDomain,
  listFindingActions,
  listFindings,
  reapStaleRunningAudit,
  tryIncrementAuditDailyUsage,
} from "@/lib/db";
import { runAudit, type AuditDepth } from "@/lib/audit";
import { autoScanOpportunitiesAfterAudit } from "@/lib/seo/audit-opportunity-trigger";
import { requireAuthAllowGuest, resolveGuestOwner } from "@/lib/auth";
import { requireTursoIdentity } from "@/lib/identity/require-turso";
import { checkAuditRateLimit, buildRateLimitKey } from "@/lib/rate-limit";
import { FeatureNotAllowedError, PlanLimitError, billingErrorToResponse, requireFeature } from "@/lib/guards";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

// 进程内单飞锁：防止并发重复请求在 DB 检查间隙各自创建审计
const inFlight = new Set<string>();

function todayStr(): string {
  const d = new Date();
  const off = d.getTimezoneOffset();
  const local = new Date(d.getTime() - off * 60_000);
  return local.toISOString().slice(0, 10);
}

function normalizeDomainInput(raw: string): string {
  return raw
    .trim()
    .replace(/^https?:\/\//i, "")
    .replace(/\/.*$/, "")
    .toLowerCase()
    .trim();
}

export async function POST(req: Request) {
  const auth = await requireAuthAllowGuest();
  if (!auth.allowed) {
    return NextResponse.json({ error: auth.error, code: "AUTH_REQUIRED" }, { status: 401 });
  }
  // 登录用户按账号归属；未登录访客按服务端签发的访客会话 Cookie 归属（H-7）
  const guest = auth.user ? null : resolveGuestOwner(req);
  // 双身份（策略 B）：登录用户审计归属键 = tursoUserId；访客走 H-7 令牌
  let userId: string;
  if (auth.user) {
    const tursoIdentity = requireTursoIdentity(auth);
    if (!tursoIdentity.ok) {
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

  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: "请求体格式错误，需要 JSON", code: "INVALID_JSON" }, { status: 400 });
  }

  const domain = normalizeDomainInput(String(body.domain ?? ""));
  if (!domain) {
    return NextResponse.json({ error: "域名不能为空", code: "DOMAIN_REQUIRED" }, { status: 400 });
  }
  if (!/^(?=.{1,253}$)(?!-)(?:[a-z0-9-]{1,63}(?<!-)\.)+[a-z]{2,63}$/i.test(domain)) {
    return NextResponse.json({ error: "域名格式无效，如 example.com", code: "INVALID_DOMAIN" }, { status: 400 });
  }

  const rawDepth = String(body.depth ?? "quick").trim().toLowerCase();
  const depth: AuditDepth = rawDepth === "full" ? "full" : "quick";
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

  const lockKey = `${userId}:${domain}`;
  if (inFlight.has(lockKey)) {
    return NextResponse.json(
      { error: "该域名复验审计正在进行中，请稍候", code: "AUDIT_IN_PROGRESS" },
      { status: 409 }
    );
  }
  inFlight.add(lockKey);

  try {
    await reapStaleRunningAudit(userId, domain);
    const latest = await getLatestAudit(userId, domain);
    if (latest && latest.status === "running") {
      return NextResponse.json(
        {
          error: "该域名审计正在进行中，请等待完成",
          code: "AUDIT_IN_PROGRESS",
          data: { auditId: latest.id, status: "running", pagesCrawled: latest.pages_crawled },
        },
        { status: 409 }
      );
    }

    // 复验对象：待验证/回归的行动、未解决 Finding，以及已解决 Finding（复验其是否保持解决 / 是否回归）
    const [actions, findings] = await Promise.all([
      listFindingActions(userId, { domain }),
      listFindings(userId, domain),
    ]);
    const pendingActions = actions.filter((a) =>
      ["awaiting_verification", "regressed"].includes(a.status)
    );
    const openFindings = findings.filter((f) =>
      ["new", "persisting", "regressed", "unverified"].includes(f.status)
    );
    if (pendingActions.length === 0 && openFindings.length === 0 && findings.length === 0 && actions.length === 0) {
      return NextResponse.json(
        {
          error: "没有待验证的行动或未解决的问题，无需复验",
          code: "NOTHING_TO_VERIFY",
        },
        { status: 409 }
      );
    }

    const rlKey = buildRateLimitKey(req, isAuthed ? userId : undefined);
    const rl = checkAuditRateLimit(rlKey, isAuthed);
    if (!rl.allowed) {
      const resetHours = Math.round(rl.resetMs / (60 * 60 * 1000));
      return NextResponse.json(
        {
          error: `今日审计次数已达上限，请约 ${resetHours} 小时后再试`,
          code: "AUDIT_RATE_LIMITED",
          data: { resetMs: rl.resetMs },
        },
        { status: 429 }
      );
    }

    const auditResult = await tryIncrementAuditDailyUsage(userId, todayStr(), auditDailyLimit);
    if (!auditResult.ok) {
      const err = new PlanLimitError("每日审计", plan, auditDailyLimit, "AUDIT_DAILY_LIMIT_REACHED");
      const { status, body: errBody } = billingErrorToResponse(err);
      return NextResponse.json(errBody, { status });
    }

    const project = await getProjectByDomain(userId, domain).catch(() => null);
    const audit = await createAudit(userId, domain, depth, project?.id ?? null);

    // 核心闭环埋点：再次审计（复验）发起 + 免费/套餐配额使用；失败不影响复验流程
    try {
      const { recordReauditStarted, recordQuotaUsed } = await import("@/lib/analytics/server");
      await recordReauditStarted(userId, audit.id);
      await recordQuotaUsed(userId, "audit", { depth, reaudit: true });
    } catch {
      // analytics 失败不阻断复验创建
    }

    after(async () => {
      let result: Awaited<ReturnType<typeof runAudit>> | null = null;
      try {
        result = await runAudit(userId, audit.id, domain, { depth });
      } catch (err) {
        console.error(`[reaudit ${audit.id}] async failed:`, err);
        return;
      }
      if (result.status === "completed" || result.status === "completed_with_warnings") {
        try {
          const { recordReauditCompleted } = await import("@/lib/analytics/server");
          await recordReauditCompleted(userId, audit.id, result.status);
        } catch {
          // analytics 失败不影响复验结果
        }
        if (isAuthed) {
          await autoScanOpportunitiesAfterAudit(userId, plan, domain);
        }
      }
    });

    const response = NextResponse.json({
      data: {
        auditId: audit.id,
        domain,
        depth,
        status: "running",
        verificationTargets: {
          pendingActions: pendingActions.map((a) => a.id),
          openFindings: openFindings.length,
        },
        message: "复验审计已开始，完成后将自动比对问题并更新行动状态",
        auditUsage: { used: auditResult.used, limit: auditResult.limit },
      },
    });
    if (guest?.setCookie) response.headers.append("Set-Cookie", guest.setCookie);
    return response;
  } finally {
    inFlight.delete(lockKey);
  }
}

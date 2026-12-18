// ===== /api/audit/issues/status =====
// 审计问题的**处理状态**（与检测结果分离）：
//   GET  ?domain=xxx                → 该域名全部处理记录（审计页据此渲染状态）
//   POST { domain, rule_id, status, note? } → 用户置位
//
// 安全边界：`verified_resolved` 是**服务端专属**，客户端直接提交会被 403 拒绝。
// 只有「再次审计」的真实检测证据能推进到已验证解决。

import { NextResponse } from "next/server";
import { requireTursoIdentity } from "@/lib/identity/require-turso";
import { requireAuthOrDemo } from "@/lib/auth";
import { getAuditById, getAuditIssues, getLatestCompletedAudit } from "@/lib/db";
import { normalizeDomain } from "@/lib/seo/domain";
import {
  listResolutionsByDomain,
  setUserResolutionStatus,
  isUserSettableStatus,
} from "@/lib/db/issue-resolutions";
import { captureAuditTaskBaseline } from "@/lib/seo/task-observations";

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
  const { searchParams } = new URL(req.url);
  const domain = normalizeDomain(searchParams.get("domain") ?? "");
  if (!domain) {
    return NextResponse.json(
      { error: "domain 参数无效，如 example.com", code: "INVALID_DOMAIN" },
      { status: 400 }
    );
  }
  const map = await listResolutionsByDomain(userId, domain);
  return NextResponse.json({ data: { domain, resolutions: [...map.values()] } });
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

  let body: { domain?: unknown; rule_id?: unknown; status?: unknown; note?: unknown; audit_id?: unknown };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return NextResponse.json(
      { error: "请求体格式错误，需要 JSON", code: "BAD_REQUEST" },
      { status: 400 }
    );
  }

  const domain = normalizeDomain(typeof body.domain === "string" ? body.domain : "");
  const ruleId = typeof body.rule_id === "string" ? body.rule_id.trim() : "";
  const status = typeof body.status === "string" ? body.status.trim() : "";
  const note = typeof body.note === "string" ? body.note.slice(0, 500) : null;

  if (!domain || !ruleId) {
    return NextResponse.json(
      { error: "domain / rule_id 参数无效", code: "BAD_REQUEST" },
      { status: 400 }
    );
  }

  // 服务端专属状态：禁止客户端自证"已验证解决"
  if (!isUserSettableStatus(status)) {
    return NextResponse.json(
      {
        error: "该状态不可由客户端设置（verified_resolved 只能通过再次审计验证）",
        code: "STATUS_NOT_USER_SETTABLE",
      },
      { status: 403 }
    );
  }

  // H-7：写入必须绑定当前用户真实拥有/执行过的审计记录与其中确实存在的问题。
  // 禁止仅凭客户端提交的 domain（+ rule_id）在 audit_issue_resolutions 中任意建行。
  // 目标审计：显式 audit_id（可选）或该域名最近一次已完成审计，均按 user_id 过滤。
  let targetAudit = null;
  if (body.audit_id !== undefined && body.audit_id !== null) {
    const auditId = Number(body.audit_id);
    if (!Number.isInteger(auditId) || auditId <= 0) {
      return NextResponse.json({ error: "audit_id 参数无效", code: "INVALID_ID" }, { status: 400 });
    }
    const owned = await getAuditById(userId, auditId);
    if (!owned || owned.domain !== domain) {
      return NextResponse.json({ error: "审计记录不存在", code: "AUDIT_NOT_FOUND" }, { status: 404 });
    }
    targetAudit = owned;
  } else {
    targetAudit = await getLatestCompletedAudit(userId, domain);
  }
  if (!targetAudit) {
    return NextResponse.json({ error: "审计记录不存在", code: "AUDIT_NOT_FOUND" }, { status: 404 });
  }
  if (targetAudit.domain !== domain) {
    return NextResponse.json({ error: "审计记录不存在", code: "AUDIT_NOT_FOUND" }, { status: 404 });
  }

  // 问题（rule_id）必须属于该审计：存在于该审计的 issues 或快照中未通过的规则
  let ruleBelongs = false;
  const issues = await getAuditIssues(userId, targetAudit.id);
  if (issues.some((i) => i.type === ruleId)) {
    ruleBelongs = true;
  } else if (targetAudit.dashboard_json) {
    try {
      const snapshot = JSON.parse(targetAudit.dashboard_json) as {
        rules?: Array<{ ruleId?: unknown; status?: unknown; findings?: unknown }>;
      };
      const rule = snapshot.rules?.find((r) => r.ruleId === ruleId);
      if (rule && (rule.status === "fail" || Number(rule.findings ?? 0) > 0)) {
        ruleBelongs = true;
      }
    } catch {
      // 快照解析失败：仅以 issues 表为准
    }
  }
  if (!ruleBelongs) {
    return NextResponse.json({ error: "该问题不属于对应的审计记录", code: "ISSUE_NOT_FOUND" }, { status: 404 });
  }

  const result = await setUserResolutionStatus(userId, domain, ruleId, status, note);
  if (!result.ok) {
    return NextResponse.json(
      { error: result.reason ?? "状态更新失败", code: "STATUS_UPDATE_FAILED" },
      { status: 400 }
    );
  }

  // 反馈闭环：用户开始处理/声称修复时，捕获**执行前**真实基线（幂等，不覆盖已有基线）。
  // 基线捕获失败不影响状态更新结果。
  if (status === "in_progress" || status === "fixed_claimed") {
    try {
      await captureAuditTaskBaseline(userId, domain, ruleId);
    } catch {
      // 无审计快照等情况：不捕获基线，队列会显示"无基线"而不是伪造数字
    }
  }

  return NextResponse.json({ data: { domain, ruleId, status } });
}

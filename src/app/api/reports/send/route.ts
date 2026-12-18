// /api/reports/send — 发送报告邮件（简化摘要，不带 PDF 附件，PDF 由客户端生成）
//
// H-6 权限验证顺序（统一资源访问边界，必须先归属后配置/权限）：
//   1. 登录身份（401）
//   2. 请求体与 report_id 基本格式校验
//   3. Report 归属当前用户（getReport(userId, id) 带 user_id 过滤）→ 不存在/他人 404
//   4. 报告具备可发送的有效内容（标题非空、data_json 为合法对象）
//   5. 邮件服务配置检查（未配置 503 —— 仅对已通过归属校验的本人报告返回）
//   6. 收件人格式 + email_report 套餐权限检查
//   7. 发送（统一 sendTransactionalEmail 出口，留 email_log）
// 任何一步失败都不会进入发送流程；对他人报告的探测统一得到 404，不泄露是否存在。

import { NextResponse } from "next/server";
import { requireTursoIdentity } from "@/lib/identity/require-turso";
import { getReport } from "@/lib/db";
import { sendTransactionalEmail, isEmailProviderConfigured } from "@/lib/email/service";
import { buildReportEmailHtml } from "@/lib/email/templates/report";
import { requireAuthOrDemo } from "@/lib/auth";
import { requireFeature, FeatureNotAllowedError, billingErrorToResponse } from "@/lib/guards";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

const typeLabel: Record<string, string> = {
  ranking: "排名追踪",
  audit: "技术审计",
  content: "内容检查",
  weekly: "综合周报",
};

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export async function POST(req: Request) {
  // 1. 登录身份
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

  // 2. 请求体
  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: "请求体格式错误", code: "INVALID_JSON" }, { status: 400 });
  }

  const rawReportId = body.report_id;
  const reportId = typeof rawReportId === "number" || typeof rawReportId === "string" ? Number(rawReportId) : NaN;
  if (!Number.isInteger(reportId) || reportId <= 0) {
    return NextResponse.json({ error: "report_id 无效", code: "INVALID_ID" }, { status: 400 });
  }

  // 3. Report 归属校验（先于配置/套餐/收件人检查，避免借 503/403 探测他人报告）
  const report = await getReport(userId, reportId);
  if (!report) {
    return NextResponse.json({ error: "报告不存在", code: "REPORT_NOT_FOUND" }, { status: 404 });
  }

  // 4. 报告有效内容校验：标题非空 + data_json 必须是合法 JSON 对象
  if (!report.title || !report.title.trim()) {
    return NextResponse.json(
      { error: "报告内容无效，无法发送", code: "REPORT_CONTENT_INVALID" },
      { status: 400 }
    );
  }
  let reportData: Record<string, unknown>;
  try {
    const parsed = JSON.parse(report.data_json) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return NextResponse.json(
        { error: "报告内容无效，无法发送", code: "REPORT_CONTENT_INVALID" },
        { status: 400 }
      );
    }
    reportData = parsed as Record<string, unknown>;
  } catch {
    return NextResponse.json(
      { error: "报告内容无效，无法发送", code: "REPORT_CONTENT_INVALID" },
      { status: 400 }
    );
  }

  // 5. 邮件服务配置（此时已确认报告属于当前用户）
  if (!isEmailProviderConfigured()) {
    return NextResponse.json(
      { error: "邮件功能未配置：缺少 RESEND_API_KEY 环境变量", code: "RESEND_NOT_CONFIGURED" },
      { status: 503 }
    );
  }

  // 6. 收件人校验 + 发送权限（email_report 为 Pro 套餐功能）
  const email = String(body.email ?? "").trim();
  if (!email || !EMAIL_RE.test(email)) {
    return NextResponse.json({ error: "邮箱格式不正确", code: "EMAIL_INVALID" }, { status: 400 });
  }
  try {
    await requireFeature(userId, "email_report");
  } catch (e) {
    if (e instanceof FeatureNotAllowedError) {
      const { status, body: errBody } = billingErrorToResponse(e);
      return NextResponse.json(errBody, { status });
    }
    throw e;
  }

  // 生成摘要（来自报告真实内容，不伪造）
  let summary = "请查看附件或登录 SeeO 工作台查看完整报告。";
  const parts: string[] = [];
  if (typeof reportData.healthScore === "number") {
    parts.push(`健康分：<strong>${reportData.healthScore}</strong> / 100`);
  }
  if (typeof reportData.contentScore === "number") {
    parts.push(`内容评分：<strong>${reportData.contentScore}</strong> / 100`);
  }
  if (Array.isArray(reportData.keywords)) {
    parts.push(`追踪关键词：<strong>${reportData.keywords.length}</strong> 个`);
  }
  if (Array.isArray(reportData.issues)) {
    parts.push(`发现问题：<strong>${reportData.issues.length}</strong> 项`);
  }
  if (parts.length > 0) {
    summary = parts.join("；") + "。";
  }

  const html = buildReportEmailHtml(
    report.title,
    typeLabel[report.type] ?? report.type,
    summary,
    report.created_at
  );

  // 7. 统一发送层：事务性通道（不受营销退订影响），失败不阻塞业务且留 email_log
  const result = await sendTransactionalEmail({
    userId,
    email,
    templateKey: "report_email_v1",
    subject: `【SeeO】${typeLabel[report.type] ?? "SEO"} 报告：${report.title}`,
    html,
    automationKey: `report_email:${reportId}:${Date.now()}`,
  });

  if (result.status === "skipped_no_provider") {
    return NextResponse.json(
      { error: "邮件功能未配置：缺少 RESEND_API_KEY 环境变量", code: "RESEND_NOT_CONFIGURED" },
      { status: 503 }
    );
  }

  if (result.status !== "sent") {
    return NextResponse.json(
      { error: result.reason ?? "发送失败", code: "SEND_FAILED" },
      { status: 502 }
    );
  }

  return NextResponse.json({ data: { success: true, messageId: result.messageId } });
}

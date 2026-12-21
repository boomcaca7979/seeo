// ===== GET /api/audit/latest?domain=xx =====
// 返回最近一次审计结果（含问题清单 + 历史对比 + 检查项覆盖 + 页面响应时间明细）

import { NextResponse } from "next/server";
import { getAuditById, getAuditIssues, getAuditHistory, reapStaleRunningAudit, type AuditIssueRow } from "@/lib/db";
import { allCheckMeta, checkMetaMap, getExecutedCheckIds, nonCatalogCheckNames, pickText, type CheckMeta, type IssueSeverity } from "@/lib/seo/audit-checks";
import type { DashboardSnapshot } from "@/lib/seo/audit-dashboard";
import { resolveAuditDetail, resolveAuditSuggestion, type UiLocale } from "@/lib/seo/audit-legacy-text";
import type { AuditHistoryComparison } from "@/lib/seo/audit-history";
import { normalizeDomain } from "@/lib/seo/domain";
import { requireAuthAllowGuest, guestUserId } from "@/lib/auth";
import { requireTursoIdentity } from "@/lib/identity/require-turso";
import { recordAnonymousAuditReportViewed, recordAppActive, recordReportViewed } from "@/lib/analytics/product-events";
import { readExistingAnonymousId } from "@/lib/analytics/anonymous-identity";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface IssueGroup {
  checkId: string;
  checkName: string;
  severity: "error" | "warning" | "notice";
  affectedPages: number;
  sampleUrl: string;
  /** 该检查命中的全部 URL（affectedPages === urls.length）。sampleUrl 只是列表里展示的第一条，
   *  旧引擎报告的页面级筛选必须看全集，否则「影响该页面的检查」会漏掉样本 URL 不是它的那些。 */
  urls: string[];
  detail: string;
  suggestion: string | null;
}

interface HistoryItem {
  id: number;
  score: number | null;
  issuesCount: number;
  errors: number;
  warnings: number;
  notices: number;
  checkedAt: string;
  engineVersion: string | null;
  ruleSetVersion: string | null;
  depth: "quick" | "full";
  pagesCrawled: number;
}

interface PageDetailEntry {
  url: string;
  responseTimeMs: number;
  status: number;
  ok: boolean;
}

/**
 * 读取 UI locale：NEXT_LOCALE cookie → Accept-Language（含 zh）→ en。
 * 与 dashboard 渲染链（src/i18n/request.ts resolveUiLocale：cookie → Accept-Language → en）保持一致——
 * 只认 cookie 会让未用过语言切换器的中文用户拿到英文的 issue 详情/建议。
 */
function readUiLocale(req: Request): UiLocale {
  const cookie = req.headers.get("cookie") ?? "";
  if (/(?:^|;\s*)NEXT_LOCALE=zh(?:;|$)/.test(cookie)) return "zh";
  const acceptLanguage = req.headers.get("accept-language") ?? "";
  if (/(^|,)\s*zh(-|;|$|\s)/i.test(acceptLanguage)) return "zh";
  return "en";
}

/** checkId → 按 locale 展示名：catalog 内 → meta.name；catalog 外（如 startpage-unparsed）→ 补充映射；未知 → 原值 */
function checkIdToName(checkId: string, locale: UiLocale): string {
  const meta = checkMetaMap[checkId];
  if (meta) return pickText(meta.name, locale);
  const extra = nonCatalogCheckNames[checkId];
  if (extra) return pickText(extra, locale);
  return checkId;
}

function groupIssues(issues: AuditIssueRow[], locale: UiLocale): IssueGroup[] {
  const map = new Map<string, IssueGroup>();
  for (const issue of issues) {
    const checkId = issue.type;
    const existing = map.get(checkId);
    if (existing) {
      existing.affectedPages++;
      existing.urls.push(issue.url);
    } else {
      map.set(checkId, {
        checkId,
        checkName: checkIdToName(checkId, locale),
        severity: issue.severity,
        affectedPages: 1,
        sampleUrl: issue.url,
        urls: [issue.url],
        detail: resolveAuditDetail(issue.detail, locale) ?? "",
        suggestion: resolveAuditSuggestion(issue.suggestion, locale),
      });
    }
  }
  const order = { error: 0, warning: 1, notice: 2 };
  return Array.from(map.values()).sort((a, b) => order[a.severity] - order[b.severity]);
}

/** 计算检查项覆盖：哪些通过、哪些未通过（name/description 按 locale 输出纯文本）。
 *  统计口径与 runAudit 健康分一致：只统计该 depth 实际执行的检查项
 *  （quick 仅单页检查；full 为单页 + 跨页），未执行的检查项不得计为"通过"。 */
type CheckCoverageEntry = Omit<CheckMeta, "name" | "description"> & {
  name: string;
  description: string;
  passed: boolean;
  affectedPages: number;
};
function computeCheckCoverage(
  issues: AuditIssueRow[],
  locale: UiLocale,
  depth: "quick" | "full"
): CheckCoverageEntry[] {
  const hitMap = new Map<string, number>();
  for (const issue of issues) {
    const checkId = issue.type;
    hitMap.set(checkId, (hitMap.get(checkId) ?? 0) + 1);
  }
  const executed = getExecutedCheckIds(depth);
  return allCheckMeta
    .filter((meta) => executed.has(meta.id))
    .map((meta) => ({
      ...meta,
      name: pickText(meta.name, locale),
      description: pickText(meta.description, locale),
      passed: !hitMap.has(meta.id),
      affectedPages: hitMap.get(meta.id) ?? 0,
    }));
}

/** comparison 快照中的 issue 结构（写入时序列化，message/checkName 为存储原值） */
interface ComparisonIssue {
  checkId: string;
  checkName: unknown;
  message: unknown;
  url: string;
  severity: string;
  suggestion?: unknown;
}

/**
 * comparison JSON 读取层双语化：
 * - checkName：历史/新数据均存 checkId（机器值）→ 映射当前 catalog 的本地化名称
 * - message：新数据为 LText JSON 字符串、历史数据为旧纯中文 → 按 locale 输出
 * 仅转换用户可见字段，score/issues 数量等机器值原样保留。
 */
function localizeComparisonIssue(
  issue: ComparisonIssue,
  locale: UiLocale
): { checkId: string; checkName: string; message: string; url: string; severity: IssueSeverity; suggestion: string } {
  const severity: IssueSeverity =
    issue.severity === "error" || issue.severity === "warning" || issue.severity === "notice"
      ? issue.severity
      : "notice";
  return {
    checkId: issue.checkId,
    checkName: checkIdToName(issue.checkId, locale),
    message:
      typeof issue.message === "string"
        ? resolveAuditDetail(issue.message, locale) ?? ""
        : "",
    url: issue.url,
    severity,
    suggestion:
      typeof issue.suggestion === "string"
        ? resolveAuditSuggestion(issue.suggestion, locale) ?? ""
        : "",
  };
}

function localizeComparison(
  comparison: AuditHistoryComparison,
  locale: UiLocale
): AuditHistoryComparison {
  return {
    ...comparison,
    newIssues: comparison.newIssues.map((i) => localizeComparisonIssue(i as unknown as ComparisonIssue, locale)),
    resolvedIssues: comparison.resolvedIssues.map((i) => localizeComparisonIssue(i as unknown as ComparisonIssue, locale)),
    unchangedIssues: comparison.unchangedIssues.map((i) => localizeComparisonIssue(i as unknown as ComparisonIssue, locale)),
  };
}

export async function GET(req: Request) {
  const auth = await requireAuthAllowGuest();
  if (!auth.allowed) {
    return NextResponse.json({ error: auth.error, code: "AUTH_REQUIRED" }, { status: 401 });
  }
  // 与 /api/audit/start 同源：登录按账号的 Turso 业务身份（tursoUserId），
  // 访客按服务端签发的访客会话 Cookie（guest:{token}）。
  // 旧实现用 auth.user.id（Auth UUID）查 Turso audits：新身份系统下 native 用户的
  // tursoUserId ≠ authUserId，导致真实审计完成后 latest 永远返回 data:null。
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
    userId = guestUserId(req);
  }
  const { searchParams } = new URL(req.url);
  const rawDomain = (searchParams.get("domain") ?? "").trim();
  if (!rawDomain) {
    return NextResponse.json({ error: "缺少 domain 参数", code: "MISSING_DOMAIN" }, { status: 400 });
  }
  // 统一域名规范化（去协议/去路径/小写/格式校验）；非法域名不进入查询
  const domain = normalizeDomain(rawDomain);
  if (!domain) {
    return NextResponse.json({ error: "域名格式无效，如 example.com", code: "INVALID_DOMAIN" }, { status: 400 });
  }

  // 回收因 after() 被服务器回收而永久停留在 running 的审计行，
  // 使重新进入页面时不再误显“审计进行中”，并允许用户重跑。
  // 返回值即 reap 内部读取到的最新审计（含回收后的最终状态）——直接复用，
  // 不再对同一行重复调 getLatestAudit（2026-10 性能修复：省一次数据库往返）。
  const reapedLatest = await reapStaleRunningAudit(userId, domain);

  // 可选 audit 参数：查看指定历史审计（必须属于当前用户+域名且已完成）；
  // 参数缺失/无效/无权限时回退到最新审计，不改变默认行为。
  const auditParam = Number(searchParams.get("audit") ?? "");
  let audit = null;
  if (Number.isInteger(auditParam) && auditParam > 0) {
    const byId = await getAuditById(userId, auditParam);
    if (byId && byId.domain === domain && (byId.status === "completed" || byId.status === "completed_with_warnings")) {
      audit = byId;
    }
  }
  if (!audit) {
    audit = reapedLatest;
  }
  if (!audit) {
    return NextResponse.json({ data: null });
  }

  const auditCompleted = audit.status === "completed" || audit.status === "completed_with_warnings";

  // issues（依赖 audit.id）与 history（只依赖 domain）相互独立，并行读取；
  // 远端 Turso 下把两次串行网络往返压缩为一层。
  const [issues, historyRows] = await Promise.all([
    auditCompleted ? getAuditIssues(userId, audit.id) : Promise.resolve([]),
    getAuditHistory(userId, domain, 10),
  ]);
  const locale = readUiLocale(req);
  const grouped = groupIssues(issues, locale);
  const coverage = computeCheckCoverage(issues, locale, audit.depth);

  // 解析 comparison JSON（读取层双语化：checkName/message 按 locale 输出）
  let comparison: AuditHistoryComparison | null = null;
  if (audit.comparison) {
    try {
      const parsed = JSON.parse(audit.comparison) as AuditHistoryComparison;
      comparison = localizeComparison(parsed, locale);
    } catch {
      comparison = null;
    }
  }
  const history: HistoryItem[] = historyRows.map((h) => ({
    id: h.id,
    score: h.health_score,
    issuesCount: h.errors + h.warnings + h.notices,
    errors: h.errors,
    warnings: h.warnings,
    notices: h.notices,
    checkedAt: h.finished_at ?? h.started_at,
    engineVersion: h.engine_version,
    ruleSetVersion: h.rule_set_version,
    depth: h.depth,
    pagesCrawled: h.pages_crawled,
  }));
  // 解析页面响应时间明细
  let pagesDetail: PageDetailEntry[] = [];
  if (audit.pages_detail) {
    try {
      pagesDetail = JSON.parse(audit.pages_detail) as PageDetailEntry[];
    } catch {
      pagesDetail = [];
    }
  }

  // 解析 Dashboard 快照（V2 第二阶段单一数据源；旧审计无快照 → null）
  let dashboard: DashboardSnapshot | null = null;
  if (audit.dashboard_json) {
    try {
      dashboard = JSON.parse(audit.dashboard_json) as DashboardSnapshot;
    } catch {
      dashboard = null;
    }
  }

  // R29 report_viewed：只有真实登录用户、且命中的是「成功审计」（排除 STARTPAGE_UNPARSED
  // 这类不可用结果）才记；归属已在上面按当前 userId 查询，非本人审计不会走到这里。
  // 事件写入失败不影响报告返回（recordProductEvent 永不抛错）；同一次审计按 ref 幂等去重。
  const reportViewed =
    !!auth.user && auditCompleted && (audit.error_code ?? "") !== "STARTPAGE_UNPARSED";
  if (reportViewed) {
    await Promise.all([
      recordReportViewed(userId, audit.id),
      recordAppActive(userId),
    ]);
  }

  // R31 匿名访客报告查看：未登录访客读取「属于当前访客会话」的成功审计报告后记录
  // （不存在/无权限/未完成/不可用结果不会走到这里或不合格；改 audit_id 由上面的
  //  按 userId 归属查询拦截）。同一访客同一审计按 ref 幂等去重，刷新不重复计数。
  if (!auth.user && auditCompleted && (audit.error_code ?? "") !== "STARTPAGE_UNPARSED") {
    const anonId = readExistingAnonymousId(req);
    if (anonId) {
      await recordAnonymousAuditReportViewed(anonId, audit.id);
    }
  }

  return NextResponse.json({
    data: {
      id: audit.id,
      domain: audit.domain,
      status: audit.status,
      pagesCrawled: audit.pages_crawled,
      healthScore: audit.health_score,
      errors: audit.errors,
      warnings: audit.warnings,
      notices: audit.notices,
      startedAt: audit.started_at,
      finishedAt: audit.finished_at,
      engineVersion: audit.engine_version,
      ruleSetVersion: audit.rule_set_version,
      issues: grouped,
      comparison,
      coverage,
      history,
      pagesDetail,
      dashboard,
      error: audit.error,
      pagesOk: audit.pages_ok ?? null,
      pagesFailed: audit.pages_failed ?? null,
      scanScope: audit.scan_scope ?? null,
      dataSource: audit.data_source ?? null,
      errorCode: audit.error_code ?? null,
    },
  });
}

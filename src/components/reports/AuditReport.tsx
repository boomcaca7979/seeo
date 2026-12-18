// 审计报告模板（用于 PDF 渲染）

import { useTranslations, useLocale } from "next-intl";
import { formatNumber } from "@/lib/ui-locale";
import { checkMetaMap, nonCatalogCheckNames, pickText, type LocalizedText } from "@/lib/seo/audit-checks";

export interface AuditReportAction {
  id: number;
  title: string;
  status: string;
  verifiedAt?: string | null;
}

export interface AuditReportVerification {
  auditId: number;
  previousAuditId: number | null;
  comparable: boolean;
  counts: { resolved: number; stillPresent: number; regressed: number; newIssue: number; unableToVerify: number };
  results?: Array<{ ruleId: string; url: string; title?: string; outcome: string; reason?: string | null }>;
}

export interface AuditReportHistoryItem {
  id: number;
  score: number | null;
  issuesCount: number;
  checkedAt: string;
}

export interface AuditReportProps {
  projectName: string;
  domain: string;
  healthScore: number;
  issues: Array<{ type: string; severity: string; url: string; detail: string; suggestion: string; checkName?: string }>;
  coverage: Array<{ id: string; name: string; passed: boolean }>;
  generatedAt: string;
  auditId?: number | null;
  status?: string | null;
  scanScope?: string | null;
  dataSource?: string | null;
  pagesOk?: number | null;
  pagesFailed?: number | null;
  warningText?: string | null;
  actions?: AuditReportAction[];
  verification?: AuditReportVerification | null;
  history?: AuditReportHistoryItem[];
}

const COLORS = {
  bg: "#F6F4EC",
  card: "#FFFFFF",
  ink: "#14121A",
  ink60: "#5A5563",
  ink40: "#8E8898",
  line: "#E6E2D6",
  brand: "#E8B84A",
  pos: "#21D19F",
  warn: "#C98A0A",
  neg: "#E14B4B",
};

const cardStyle: React.CSSProperties = {
  background: COLORS.card,
  border: `1px solid ${COLORS.line}`,
  borderRadius: 8,
  padding: 16,
};

const severityColor = (s: string): string => {
  if (s === "error") return COLORS.neg;
  if (s === "warning") return COLORS.warn;
  return COLORS.ink40;
};

/** checkId（机器值）→ 当前 locale 的检查项名称；快照自带 checkName 时优先使用 */
function checkDisplayName(issue: { type: string; checkName?: string }, locale: "en" | "zh"): string {
  const meta = checkMetaMap[issue.type];
  if (meta) return pickText(meta.name, locale);
  const extra: LocalizedText | undefined = nonCatalogCheckNames[issue.type];
  if (extra) return pickText(extra, locale);
  return issue.checkName ?? issue.type;
}

export default function AuditReport({
  projectName,
  domain,
  healthScore,
  issues,
  coverage,
  generatedAt,
  auditId,
  status,
  scanScope,
  dataSource,
  pagesOk,
  pagesFailed,
  warningText,
  actions,
  verification,
  history,
}: AuditReportProps) {
  const t = useTranslations("dashboard.pdf.audit");
  const tf = useTranslations("dashboard.findingActions");
  const locale = useLocale() as "en" | "zh";
  const scopeLabel = scanScope?.startsWith("full") ? t("scopeFull") : scanScope?.startsWith("quick") ? t("scopeQuick") : null;
  const sourceLabel = dataSource === "live-crawl" ? t("sourceLive") : dataSource ? dataSource : null;
  const failedCount = typeof pagesFailed === "number" ? pagesFailed : 0;
  const hasCoverageWarning = status === "completed_with_warnings" || failedCount > 0 || warningText;
  const outcomeLabel = (outcome: string): string => {
    const map: Record<string, string> = {
      resolved: t("outcome.resolved"),
      still_present: t("outcome.still_present"),
      regressed: t("outcome.regressed"),
      new_issue: t("outcome.new_issue"),
      unable_to_verify: t("outcome.unable_to_verify"),
    };
    return map[outcome] ?? outcome;
  };
  const outcomeColor = (outcome: string): string => {
    if (outcome === "resolved") return COLORS.pos;
    if (outcome === "still_present") return COLORS.neg;
    if (outcome === "regressed") return COLORS.warn;
    return COLORS.ink60;
  };
  const severityLabel = (s: string): string => {
    if (s === "error") return t("severityError");
    if (s === "warning") return t("severityWarning");
    return t("severityNotice");
  };
  const errors = issues.filter((i) => i.severity === "error").length;
  const warnings = issues.filter((i) => i.severity === "warning").length;
  const notices = issues.filter((i) => i.severity === "notice" || i.severity === "info").length;
  const passedCount = coverage.filter((c) => c.passed).length;
  const scoreColor = healthScore >= 80 ? COLORS.pos : healthScore >= 60 ? COLORS.warn : COLORS.neg;

  return (
    <div
      id="report-content"
      style={{
        background: COLORS.bg,
        color: COLORS.ink,
        fontFamily: "Inter, -apple-system, BlinkMacSystemFont, sans-serif",
        padding: 40,
        minWidth: 720,
      }}
    >
      {/* 封面 */}
      <div style={{ borderBottom: `2px solid ${COLORS.ink}`, paddingBottom: 16, marginBottom: 24 }}>
        <div style={{ fontFamily: "monospace", fontSize: 11, color: COLORS.ink40 }}>{t("docLabel")}</div>
        <h1 style={{ fontSize: 28, fontWeight: 700, margin: "8px 0 4px" }}>{projectName}</h1>
        <div style={{ fontSize: 13, color: COLORS.ink60 }}>{domain}</div>
        <div style={{ fontFamily: "monospace", fontSize: 11, color: COLORS.ink40, marginTop: 4 }}>
          {t("generatedAt", { time: generatedAt })}
        </div>
        <div style={{ fontFamily: "monospace", fontSize: 10, color: COLORS.ink60, marginTop: 4 }}>
          {auditId ? `#${auditId}` : null}
          {scopeLabel ? ` · ${t("metaScope", { value: scopeLabel })}` : null}
          {sourceLabel ? ` · ${t("metaSource", { value: sourceLabel })}` : null}
          {typeof pagesOk === "number" ? ` · ${t("metaPagesOk", { value: pagesOk })}` : null}
          {failedCount > 0 ? ` · ${t("metaPagesFailed", { value: failedCount })}` : null}
          {status === "completed_with_warnings" ? ` · ${t("statusWarnings")}` : null}
        </div>
      </div>

      {/* 健康分 + 统计 */}
      <div style={{ display: "grid", gridTemplateColumns: "1fr 3fr", gap: 12, marginBottom: 24 }}>
        <div style={{ ...cardStyle, textAlign: "center" }}>
          <div style={{ fontFamily: "monospace", fontSize: 10, color: COLORS.ink40 }}>{t("healthScore")}</div>
          <div style={{ fontFamily: "monospace", fontSize: 42, fontWeight: 700, color: scoreColor, marginTop: 4 }}>
            {healthScore}
          </div>
          <div style={{ fontFamily: "monospace", fontSize: 10, color: COLORS.ink40 }}>/ 100</div>
        </div>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: 8 }}>
          <SummaryCard label={t("summaryErrors")} value={formatNumber(errors, locale)} color={COLORS.neg} />
          <SummaryCard label={t("summaryWarnings")} value={formatNumber(warnings, locale)} color={COLORS.warn} />
          <SummaryCard label={t("summaryNotices")} value={formatNumber(notices, locale)} color={COLORS.ink60} />
        </div>
      </div>

      {/* 问题清单 */}
      <div style={{ ...cardStyle, marginBottom: 24 }}>
        <div style={{ fontSize: 14, fontWeight: 700, marginBottom: 12 }}>{t("issuesTitle", { count: issues.length })}</div>
        <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 12 }}>
          <thead>
            <tr style={{ borderBottom: `1px solid ${COLORS.line}`, textAlign: "left" }}>
              <th style={{ padding: "8px 6px", fontFamily: "monospace", fontSize: 10, color: COLORS.ink40 }}>{t("thSeverity")}</th>
              <th style={{ padding: "8px 6px", fontFamily: "monospace", fontSize: 10, color: COLORS.ink40 }}>{t("thType")}</th>
              <th style={{ padding: "8px 6px", fontFamily: "monospace", fontSize: 10, color: COLORS.ink40 }}>{t("thUrl")}</th>
              <th style={{ padding: "8px 6px", fontFamily: "monospace", fontSize: 10, color: COLORS.ink40 }}>{t("thDetail")}</th>
            </tr>
          </thead>
          <tbody>
            {issues.length === 0 ? (
              <tr>
                <td colSpan={4} style={{ padding: 16, textAlign: "center", color: COLORS.pos }}>
                  {t("noIssues")}
                </td>
              </tr>
            ) : (
              issues.slice(0, 50).map((issue, idx) => (
                <tr key={idx} style={{ borderBottom: `1px solid ${COLORS.line}` }}>
                  <td style={{ padding: "8px 6px", color: severityColor(issue.severity), fontWeight: 600 }}>
                    {severityLabel(issue.severity)}
                  </td>
                  <td style={{ padding: "8px 6px", fontFamily: "monospace", fontSize: 10 }}>{checkDisplayName(issue, locale)}</td>
                  <td style={{ padding: "8px 6px", fontFamily: "monospace", fontSize: 10, color: COLORS.ink60, maxWidth: 200, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                    {issue.url}
                  </td>
                  <td style={{ padding: "8px 6px", fontSize: 11 }}>{issue.detail}</td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      {/* 覆盖范围警告 */}
      {hasCoverageWarning ? (
        <div style={{ ...cardStyle, marginBottom: 24, border: `1px solid ${COLORS.warn}` }}>
          <div style={{ fontSize: 13, fontWeight: 700, marginBottom: 6 }}>{t("warningTitle")}</div>
          {warningText ? <div style={{ fontSize: 11, color: COLORS.ink60, marginBottom: 4 }}>{warningText}</div> : null}
          <div style={{ fontSize: 11, color: COLORS.ink60 }}>{t("warningBody")}</div>
        </div>
      ) : null}

      {/* 优化行动 */}
      {actions ? (
        <div style={{ ...cardStyle, marginBottom: 24 }}>
          <div style={{ fontSize: 14, fontWeight: 700, marginBottom: 12 }}>{t("actionsTitle")}</div>
          {actions.length === 0 ? (
            <div style={{ fontSize: 12, color: COLORS.ink40 }}>{t("actionsEmpty")}</div>
          ) : (
            <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 12 }}>
              <thead>
                <tr style={{ borderBottom: `1px solid ${COLORS.line}`, textAlign: "left" }}>
                  <th style={{ padding: "8px 6px", fontFamily: "monospace", fontSize: 10, color: COLORS.ink40 }}>#</th>
                  <th style={{ padding: "8px 6px", fontFamily: "monospace", fontSize: 10, color: COLORS.ink40 }}>{t("thTitle")}</th>
                  <th style={{ padding: "8px 6px", fontFamily: "monospace", fontSize: 10, color: COLORS.ink40 }}>{t("thStatus")}</th>
                  <th style={{ padding: "8px 6px", fontFamily: "monospace", fontSize: 10, color: COLORS.ink40 }}>{t("thVerifiedAt")}</th>
                </tr>
              </thead>
              <tbody>
                {actions.map((a) => (
                  <tr key={a.id} style={{ borderBottom: `1px solid ${COLORS.line}` }}>
                    <td style={{ padding: "8px 6px", fontFamily: "monospace", fontSize: 10 }}>#{a.id}</td>
                    <td style={{ padding: "8px 6px", fontSize: 12 }}>{a.title}</td>
                    <td style={{ padding: "8px 6px", fontSize: 11 }}>{tf(`actionStatus.${a.status}` as "actionStatus.open")}</td>
                    <td style={{ padding: "8px 6px", fontFamily: "monospace", fontSize: 10, color: COLORS.ink60 }}>{a.verifiedAt ?? "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      ) : null}

      {/* 重新审计验证 */}
      {verification !== undefined ? (
        <div style={{ ...cardStyle, marginBottom: 24 }}>
          <div style={{ fontSize: 14, fontWeight: 700, marginBottom: 12 }}>{t("verificationTitle")}</div>
          {!verification ? (
            <div style={{ fontSize: 12, color: COLORS.ink40 }}>{t("verificationNone")}</div>
          ) : (
            <>
              <div style={{ display: "flex", flexWrap: "wrap", gap: 8, fontFamily: "monospace", fontSize: 10, color: COLORS.ink60, marginBottom: 8 }}>
                <span>
                  {verification.previousAuditId !== null
                    ? t("verificationMeta", { audit: verification.auditId, prev: verification.previousAuditId })
                    : `#${verification.auditId}`}
                </span>
                {!verification.comparable ? <span style={{ color: COLORS.warn }}>{t("verificationIncomparable")}</span> : null}
              </div>
              <div style={{ display: "flex", flexWrap: "wrap", gap: 10, fontSize: 11, marginBottom: 8 }}>
                <span style={{ color: COLORS.pos }}>{t("resolved")}: {verification.counts.resolved}</span>
                <span style={{ color: COLORS.neg }}>{t("stillPresent")}: {verification.counts.stillPresent}</span>
                <span style={{ color: COLORS.warn }}>{t("regressed")}: {verification.counts.regressed}</span>
                <span style={{ color: COLORS.ink60 }}>{t("newIssue")}: {verification.counts.newIssue}</span>
                <span style={{ color: COLORS.ink60 }}>{t("unableToVerify")}: {verification.counts.unableToVerify}</span>
              </div>
              {verification.results && verification.results.length > 0 ? (
                <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 11 }}>
                  <thead>
                    <tr style={{ borderBottom: `1px solid ${COLORS.line}`, textAlign: "left" }}>
                      <th style={{ padding: "6px 6px", fontFamily: "monospace", fontSize: 10, color: COLORS.ink40 }}>{t("thType")}</th>
                      <th style={{ padding: "6px 6px", fontFamily: "monospace", fontSize: 10, color: COLORS.ink40 }}>{t("thUrl")}</th>
                      <th style={{ padding: "6px 6px", fontFamily: "monospace", fontSize: 10, color: COLORS.ink40 }}>{t("thStatus")}</th>
                      <th style={{ padding: "6px 6px", fontFamily: "monospace", fontSize: 10, color: COLORS.ink40 }}>{t("thDetail")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {verification.results.slice(0, 40).map((r, idx) => (
                      <tr key={idx} style={{ borderBottom: `1px solid ${COLORS.line}` }}>
                        <td style={{ padding: "6px 6px", fontFamily: "monospace", fontSize: 10 }}>{r.title ?? r.ruleId}</td>
                        <td style={{ padding: "6px 6px", fontFamily: "monospace", fontSize: 10, color: COLORS.ink60, maxWidth: 200, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{r.url}</td>
                        <td style={{ padding: "6px 6px", fontSize: 11, color: outcomeColor(r.outcome), fontWeight: 600 }}>{outcomeLabel(r.outcome)}</td>
                        <td style={{ padding: "6px 6px", fontSize: 10, color: COLORS.ink60 }}>{r.reason ?? "—"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              ) : null}
              {(() => {
                const unable = verification.results?.filter((r) => r.outcome === "unable_to_verify") ?? [];
                return (
                  <div style={{ marginTop: 10 }}>
                    <div style={{ fontFamily: "monospace", fontSize: 10, color: COLORS.ink40, marginBottom: 4 }}>{t("unableTitle")}</div>
                    {unable.length === 0 ? (
                      <div style={{ fontSize: 11, color: COLORS.ink40 }}>{t("unableEmpty")}</div>
                    ) : (
                      <ul style={{ margin: 0, paddingLeft: 16, fontSize: 11, color: COLORS.ink60 }}>
                        {unable.map((r, idx) => (
                          <li key={idx}>{r.title ?? r.ruleId} · {r.url}{r.reason ? ` · ${r.reason}` : ""}</li>
                        ))}
                      </ul>
                    )}
                  </div>
                );
              })()}
            </>
          )}
        </div>
      ) : null}

      {/* 历史审计比较 */}
      {history !== undefined ? (
        <div style={{ ...cardStyle, marginBottom: 24 }}>
          <div style={{ fontSize: 14, fontWeight: 700, marginBottom: 12 }}>{t("historyTitle")}</div>
          {history.length <= 1 ? (
            <div style={{ fontSize: 12, color: COLORS.ink40 }}>{t("historyEmpty")}</div>
          ) : (
            <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 11 }}>
              <thead>
                <tr style={{ borderBottom: `1px solid ${COLORS.line}`, textAlign: "left" }}>
                  <th style={{ padding: "6px 6px", fontFamily: "monospace", fontSize: 10, color: COLORS.ink40 }}>#</th>
                  <th style={{ padding: "6px 6px", fontFamily: "monospace", fontSize: 10, color: COLORS.ink40 }}>{t("thVerifiedAt")}</th>
                  <th style={{ padding: "6px 6px", fontFamily: "monospace", fontSize: 10, color: COLORS.ink40 }}>{t("healthScore")}</th>
                  <th style={{ padding: "6px 6px", fontFamily: "monospace", fontSize: 10, color: COLORS.ink40 }}>{t("thType")}</th>
                </tr>
              </thead>
              <tbody>
                {history.slice(0, 10).map((h) => (
                  <tr key={h.id} style={{ borderBottom: `1px solid ${COLORS.line}` }}>
                    <td style={{ padding: "6px 6px", fontFamily: "monospace", fontSize: 10 }}>#{h.id}</td>
                    <td style={{ padding: "6px 6px", fontFamily: "monospace", fontSize: 10, color: COLORS.ink60 }}>{h.checkedAt}</td>
                    <td style={{ padding: "6px 6px", fontFamily: "monospace", fontSize: 10 }}>{h.score !== null ? t("historyScore", { score: h.score }) : "—"}</td>
                    <td style={{ padding: "6px 6px", fontSize: 10, color: COLORS.ink60 }}>{t("historyIssues", { n: h.issuesCount })}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      ) : null}

      {/* 检查项覆盖 */}
      <div style={cardStyle}>
        <div style={{ fontSize: 14, fontWeight: 700, marginBottom: 12 }}>
          {t("coverageTitle", { passed: passedCount, total: coverage.length })}
        </div>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(4, 1fr)", gap: 6 }}>
          {coverage.map((c) => (
            <div
              key={c.id}
              style={{
                border: `1px solid ${COLORS.line}`,
                borderRadius: 6,
                padding: "6px 8px",
                fontSize: 11,
              }}
            >
              <div style={{ display: "flex", alignItems: "center", gap: 4 }}>
                <span style={{ color: c.passed ? COLORS.pos : COLORS.neg, fontWeight: 700 }}>
                  {c.passed ? "✓" : "✗"}
                </span>
                <span style={{ fontWeight: 500, fontSize: 10 }}>{c.name}</span>
              </div>
            </div>
          ))}
        </div>
      </div>

      <div style={{ marginTop: 24, fontFamily: "monospace", fontSize: 10, color: COLORS.ink40, textAlign: "center" }}>
        {t("footer")}
      </div>
    </div>
  );
}

function SummaryCard({ label, value, color = COLORS.ink }: { label: string; value: number | string; color?: string }) {
  return (
    <div style={{ ...cardStyle, textAlign: "center" }}>
      <div style={{ fontFamily: "monospace", fontSize: 10, color: COLORS.ink40 }}>{label}</div>
      <div style={{ fontFamily: "monospace", fontSize: 22, fontWeight: 700, color, marginTop: 4 }}>
        {typeof value === "number" ? value.toLocaleString() : value}
      </div>
    </div>
  );
}

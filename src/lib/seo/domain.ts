// ===== 域名规范化（与 /api/audit/*、/api/projects 口径一致） =====
// 单一来源，避免各路由各写一份正则导致口径漂移。

const DOMAIN_REGEX = /^(?=.{1,253}$)(?!-)(?:[a-z0-9-]{1,63}(?<!-)\.)+[a-z]{2,63}$/i;

/** 去协议、去路径、小写；不合法返回 null */
export function normalizeDomain(raw: string): string | null {
  let d = (raw ?? "").trim().toLowerCase();
  d = d.replace(/^https?:\/\//i, "");
  d = d.replace(/\/.*$/, "");
  if (!d || !DOMAIN_REGEX.test(d)) return null;
  return d;
}

/**
 * 仅校验「裸主机名」（不含协议/路径/端口/用户信息）是否合法。
 * 供 /api/projects 等存储层入口与 /api/audit/* 抓取层共用同一标签规则：
 * 每个 DNS 标签 1–63 字符、允许字母/数字/中间连字符、不能以连字符开头或结尾、
 * 至少一个点分标签 + 2–63 字符的字母 TLD、总长 ≤253。
 * 与 normalizeDomain 的区别：这里不做协议/路径剥离——输入必须是纯主机名，
 * 含 "://"、"/"、":"、"@" 的输入一律拒绝（保持存储层现有输入契约）。
 */
export function isValidDomainHostname(raw: string): boolean {
  const d = (raw ?? "").trim();
  if (!d) return false;
  return DOMAIN_REGEX.test(d);
}

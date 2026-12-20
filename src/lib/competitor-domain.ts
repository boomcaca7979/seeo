// ===== 竞品域名规范化（API 与 UI 共用）=====
// 统一口径：URL 解析提取 hostname、仅允许 http/https、小写、去前导 www.；
// 非法主机名返回 null。主机名标签规则复用 seo/domain.ts 的单一来源。

import { isValidDomainHostname } from "@/lib/seo/domain";

export function normalizeCompetitorDomain(raw: string): string | null {
  const input = (raw ?? "").trim();
  if (!input) return null;
  const candidate = /^[a-z][a-z0-9+.-]*:\/\//i.test(input) ? input : `http://${input}`;
  let host: string;
  try {
    const url = new URL(candidate);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    // 账号/密码/显式端口不属于「网站域名」输入，拒绝避免歧义
    if (url.username || url.password || url.port) return null;
    host = url.hostname.toLowerCase().replace(/\.$/, "");
  } catch {
    return null;
  }
  const stripped = host.replace(/^www\./, "");
  if (!stripped || !isValidDomainHostname(stripped)) return null;
  return stripped;
}

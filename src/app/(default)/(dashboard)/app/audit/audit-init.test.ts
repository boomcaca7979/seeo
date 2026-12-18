// ===== F2/R2：Audit 页面初始化优先级 + deep-link 竞态 契约测试 =====
// F2 根因：审计时写入 localStorage["seeo:last-audit-domain"]，但刷新初始化没有读取它，
//   域名回退到项目列表第一个 → 刚审计的结果看起来"消失"。
// R2 根因：DomainSelect 独立 fetch /api/projects 后，用挂载时闭包的 value="" 判断"无值"，
//   onChange(第一个项目域名) 覆盖 URL ?domain= 已恢复的选中值（stale closure 竞态）。
// 测试框架限制：无 @testing-library/react，按仓库惯例采用「源码契约断言」。

import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const PAGE_SRC = readFileSync(
  fileURLToPath(new URL("./page.tsx", import.meta.url)),
  "utf-8"
);
const DOMAIN_SELECT_SRC = readFileSync(
  fileURLToPath(new URL("../../../../../components/dashboard/DomainSelect.tsx", import.meta.url)),
  "utf-8"
);

describe("F2：刷新后恢复上次审计域名（初始化优先级）", () => {
  it("优先级固定：URL query > 顶部当前项目 > last-audit-domain（无可用项目时）> 空", () => {
    // 2026-12：URL ?domain= 必须规范化后回填到输入框（此前只 return 不回填，
    // 游客从首页 Hero 进入后点 Quick Audit 得到 400 DOMAIN_REQUIRED）。
    const urlIdx = PAGE_SRC.indexOf('const rawUrlDomain = (searchParams.get("domain") ?? "").trim();');
    const normIdx = PAGE_SRC.indexOf("const normalizedUrlDomain = normalizeDomain(rawUrlDomain);");
    const targetIdx = PAGE_SRC.indexOf("const target = activeDomain || lastAuditDomain;");
    expect(urlIdx).toBeGreaterThan(-1);
    expect(normIdx).toBeGreaterThan(urlIdx);
    expect(targetIdx).toBeGreaterThan(normIdx);
    // URL 回填后直接返回：不被全局项目/上次审计域名覆盖
    expect(PAGE_SRC).toContain("setDomain(normalizedUrlDomain);");
    expect(PAGE_SRC).toContain("appliedUrlDomainRef");
    expect(PAGE_SRC).toContain('import { normalizeDomain } from "@/lib/seo/domain";');
  });

  it("非法 URL domain 不写入输入框，回落正常初始化；URL 规范化后刷新仍保持", () => {
    // 非法值走回落分支（不 setDomain(raw)）；合法值经 normalizeDomain 统一小写/去协议路径
    expect(PAGE_SRC).toContain("// 非法 URL 域名：忽略该参数并回落到正常初始化");
    expect(PAGE_SRC).not.toContain("setDomain(rawUrlDomain");
    expect(PAGE_SRC).toMatch(/const normalizedUrlDomain = normalizeDomain\(rawUrlDomain\);/);
  });

  it("初始化读取 localStorage['seeo:last-audit-domain']（与审计写入同一 key）", () => {
    // 写入端（handleConfirmAudit）
    expect(PAGE_SRC).toContain('localStorage.setItem("seeo:last-audit-domain"');
    // 读取端（挂载初始化）
    expect(PAGE_SRC).toContain('window.localStorage.getItem("seeo:last-audit-domain")');
  });

  it("localStorage 读取有 try/catch 防护（隐私模式等场景不抛错）", () => {
    const readIdx = PAGE_SRC.indexOf('window.localStorage.getItem("seeo:last-audit-domain")');
    expect(readIdx).toBeGreaterThan(-1);
    const around = PAGE_SRC.slice(Math.max(0, readIdx - 200), readIdx + 300);
    expect(around).toContain("try");
    expect(around).toContain("catch");
  });
});

describe("R2：DomainSelect deep-link 竞态（stale closure 覆盖）", () => {
  it("默认选值前读取 valueRef.current（最新 value），不用闭包旧值", () => {
    expect(DOMAIN_SELECT_SRC).toContain("const valueRef = useRef(value);");
    expect(DOMAIN_SELECT_SRC).toContain("valueRef.current = value;");
    // 默认值本身也改了：优先顶部当前项目，兜底才是列表第一个
    expect(DOMAIN_SELECT_SRC).toContain("if (!valueRef.current && fallback)");
    // 不允许回退到闭包 value 判断
    expect(DOMAIN_SELECT_SRC).not.toContain("if (!value && fallback)");
  });
});

describe("R2：手动切换同步 URL query（刷新保持选中）", () => {
  it("handleDomainChange 用 router.replace 更新 ?domain=（不产生历史记录）", () => {
    expect(PAGE_SRC).toContain("const router = useRouter();");
    expect(PAGE_SRC).toMatch(/router\.replace\(`\/app\/audit\?domain=\$\{encodeURIComponent\(d\)\}`/);
    expect(PAGE_SRC).toContain("{ scroll: false }");
  });

  it("DomainSelect 延迟到页面初始化完成（projectsLoading=false）后挂载，避免瞬态选中第一个项目", () => {
    // 页面先按 URL > localStorage > 项目一 确定 domain，再挂载 DomainSelect；
    // 否则 DomainSelect 的 auto-select 可能先于初始化生效，发起多余的 latest 请求
    const gateIdx = PAGE_SRC.indexOf("{projectsLoading ? (");
    expect(gateIdx).toBeGreaterThan(-1);
    const dsIdx = PAGE_SRC.indexOf("<DomainSelect", gateIdx);
    expect(dsIdx).toBeGreaterThan(gateIdx);
  });
});

// ===== H-11 回归测试：审计完成后 Findings 自动展示（无需用户展开） =====
// 背景（run-02）：375px ZH 视口下 E2E 用 getByText("缺失标题").first() 等待可见超时。
// 诊断结论（Test Harness Failure，非产品缺陷）：
//   Overview/IssuesCenter 按响应式惯例渲染两份内容——桌面表格包在 `hidden md:block`、
//   移动端列表包在 `md:hidden`；375px 下 DOM 顺序靠前的桌面副本是 display:none，
//   文本定位 .first() 命中隐藏副本导致超时。产品行为正确：审计完成后 overview 默认
//   自动渲染「需要关注」问题列表（无需任何展开操作），EN/ZH 逻辑一致。
// 本测试钉住两个契约：
//   1. 审计完成后 Findings 自动展示（view 默认 overview → Overview 渲染 rankedRules，无折叠门槛）。
//   2. 响应式双份渲染必须包裹在 display:none 切换容器内（E2E 须用 visible 过滤定位）。
// 测试框架限制：无 @testing-library/react，按仓库惯例采用「源码契约断言」。

import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const OVERVIEW_SRC = readFileSync(
  fileURLToPath(new URL("./Overview.tsx", import.meta.url)),
  "utf-8",
);
const AUDIT_PAGE_SRC = readFileSync(
  fileURLToPath(new URL("../../app/(default)/(dashboard)/app/audit/page.tsx", import.meta.url)),
  "utf-8",
);

describe("H-11：审计完成后 Findings 自动展示（无需用户操作）", () => {
  it("审计结果页默认视图为 overview（view 缺省值，无需点 Tab 即见 Findings）", () => {
    expect(AUDIT_PAGE_SRC).toContain('searchParams.get("view") ?? "overview"');
  });

  it("Overview「需要关注」区块直接渲染问题规则（rankedRules.map，不要求先展开）", () => {
    expect(OVERVIEW_SRC).toMatch(/rankedRules\.slice\(0, 8\)\.map/);
    // 点击行为是导航到 issues 详情，不是展开门槛
    expect(OVERVIEW_SRC).toContain('onNavigate({ view: "issues", issue: rule.ruleId })');
  });

  it("Findings 渲染不依赖 locale 条件（EN/ZH 同一套组件与可见性逻辑）", () => {
    // 规则名统一经 textOf(rule.name, locale) 取双语内容，可见性结构与 locale 无关
    expect(OVERVIEW_SRC).toContain("textOf(rule.name, locale)");
    expect(OVERVIEW_SRC).not.toMatch(/locale === ["']zh["']\s*\?[\s\S]{0,80}hidden/);
  });
});

describe("H-11：响应式双份渲染契约（E2E 定位必须 visible 过滤）", () => {
  it("桌面表格副本包在 hidden md:block 内（display:none 于移动端）", () => {
    expect(OVERVIEW_SRC).toContain('<div className="hidden md:block">');
    const start = OVERVIEW_SRC.indexOf('<div className="hidden md:block">');
    const table = OVERVIEW_SRC.slice(start, start + 400);
    expect(table).toContain("DataTable");
  });

  it("移动端列表副本包在 md:hidden 内（display:none 于桌面端）", () => {
    expect(OVERVIEW_SRC).toContain('<div className="md:hidden">');
  });

  it("两份副本都渲染同一批 rankedRules（文案在 DOM 中必然成对出现）", () => {
    const occurrences = OVERVIEW_SRC.match(/rankedRules\.slice\(0, 8\)\.map/g) ?? [];
    expect(occurrences.length).toBe(2);
  });
});

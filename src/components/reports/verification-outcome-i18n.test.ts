// ===== P3-1 回归契约：verificationOutcome.new_issue 在 EN/ZH 必须存在 =====
//
// 事故：reports/audit/page.tsx 第 603 行渲染 `tf(`verificationOutcome.${r.outcome}`)`
// （dashboard.findingActions 命名空间），VerificationResultItem["outcome"] 联合类型含
// "new_issue"（src/lib/seo/findings.ts 复验时新审计中出现、此前未被跟踪的问题），
// 但 messages 只有 resolved/still_present/regressed/unable_to_verify 四个 key
// → 报告页触发 next-intl MISSING_MESSAGE（run-05 attempt-4/5/6 server-stderr 三次复现）。
//
// 本测试钉住整类问题：outcome 联合类型的每个取值在两种语言的 verificationOutcome
// 下都必须有 key，且 EN/ZH 键结构一致，报告组件取值不会落到 fallback。

import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const MESSAGES_DIR = fileURLToPath(new URL("../../../messages/", import.meta.url));
const PAGE_SRC = readFileSync(
  fileURLToPath(new URL("../../app/(default)/(dashboard)/app/reports/audit/page.tsx", import.meta.url)),
  "utf-8"
);

/** 与 src/lib/db/findings.ts 的 VerificationOutcome 联合类型保持一致 */
const OUTCOMES = ["resolved", "still_present", "regressed", "new_issue", "unable_to_verify"] as const;

const bundles = Object.fromEntries(
  (["en", "zh"] as const).map((lang) => [
    lang,
    JSON.parse(readFileSync(`${MESSAGES_DIR}${lang}.json`, "utf-8")) as Record<string, unknown>,
  ])
);

function verificationOutcome(lang: "en" | "zh"): Record<string, string> {
  const fa = (bundles[lang] as { dashboard: { findingActions: Record<string, unknown> } }).dashboard.findingActions;
  expect(fa.verificationOutcome, `${lang}.dashboard.findingActions.verificationOutcome 必须存在`).toBeTypeOf("object");
  return fa.verificationOutcome as Record<string, string>;
}

describe("P3-1 verificationOutcome.new_issue i18n 契约", () => {
  it("EN 存在 new_issue 且值自然（非空、非 key 回显）", () => {
    const vo = verificationOutcome("en");
    expect(vo.new_issue).toBeTruthy();
    expect(vo.new_issue).not.toBe("new_issue");
  });

  it("ZH 存在 new_issue 且值自然（非空、非 key 回显）", () => {
    const vo = verificationOutcome("zh");
    expect(vo.new_issue).toBeTruthy();
    expect(vo.new_issue).not.toBe("new_issue");
  });

  it("EN/ZH 的 verificationOutcome 键结构完全一致（含全部 5 个 outcome）", () => {
    const en = Object.keys(verificationOutcome("en")).sort();
    const zh = Object.keys(verificationOutcome("zh")).sort();
    expect(zh).toEqual(en);
    expect(en).toEqual([...OUTCOMES].sort());
  });

  it("报告页通过 verificationOutcome.<outcome> 动态取值，每个 outcome 都能命中翻译（无 MISSING_MESSAGE fallback）", () => {
    // page.tsx:603 `tf(`verificationOutcome.${r.outcome}`)` 的取值形态必须被消息覆盖
    expect(PAGE_SRC).toContain("verificationOutcome.");
    for (const lang of ["en", "zh"] as const) {
      const vo = verificationOutcome(lang);
      for (const outcome of OUTCOMES) {
        expect(vo[outcome], `${lang} 缺 ${outcome}`).toBeTruthy();
      }
    }
  });

  it("报告页 outcome 类型定义中的每个字面量都被消息 key 覆盖（类型 ↔ 消息同步）", () => {
    // 从页面源码提取 VerificationResultItem["outcome"] 联合类型，防止未来新增 outcome 漏配消息
    const match = PAGE_SRC.match(/outcome:\s*([^\n]+);/);
    expect(match).toBeTruthy();
    const literals = [...match![1].matchAll(/"([a-z_]+)"/g)].map((m) => m[1]);
    expect(literals.length).toBeGreaterThan(0);
    for (const lang of ["en", "zh"] as const) {
      const vo = verificationOutcome(lang);
      for (const literal of literals) {
        expect(vo[literal], `${lang} 缺类型字面量 ${literal}`).toBeTruthy();
      }
    }
  });
});

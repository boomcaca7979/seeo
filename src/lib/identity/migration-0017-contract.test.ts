// ===== 0017_identity_map.sql 结构与安全属性校验 =====
// 本地无 psql/docker，远程 Staging 应用需 Owner 授权；
// 这里以静态断言钉住迁移文件的关键安全属性，防止后续改动破坏安全设计。

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const SQL_PATH = "supabase/migrations/0017_identity_map.sql";
const sql = readFileSync(SQL_PATH, "utf8");

function countOccurrences(haystack: string, needle: string): number {
  let n = 0;
  let i = haystack.indexOf(needle);
  while (i !== -1) {
    n += 1;
    i = haystack.indexOf(needle, i + 1);
  }
  return n;
}

describe("0017_identity_map.sql 安全属性", () => {
  it("两表都启用 RLS", () => {
    expect(
      countOccurrences(sql, "alter table public.identity_map enable row level security;")
    ).toBe(1);
    expect(
      countOccurrences(sql, "alter table public.identity_claim_requests enable row level security;")
    ).toBe(1);
  });

  it("不为普通用户创建任何 policy（全锁 = 默认拒绝）", () => {
    expect(sql.includes("create policy")).toBe(false);
    expect(sql.includes("create policy ")).toBe(false);
  });

  it("收回 anon/authenticated 的表权限与 RPC 执行权限", () => {
    expect(countOccurrences(sql, "revoke all on public.identity_map from anon, authenticated, public;")).toBe(1);
    expect(
      countOccurrences(sql, "revoke all on public.identity_claim_requests from anon, authenticated, public;")
    ).toBe(1);
    // 三个 RPC 的 EXECUTE 必须从 PUBLIC 收回（函数默认 ACL 含 PUBLIC，
    // 仅 revoke anon/authenticated 不生效），并显式授予 service_role
    expect(countOccurrences(sql, "from public, anon, authenticated;")).toBe(3);
    expect(countOccurrences(sql, "to service_role;")).toBe(3);
    // 2 处表权限 + 3 处 RPC EXECUTE，均收回 anon/authenticated
    expect(countOccurrences(sql, "anon, authenticated")).toBeGreaterThanOrEqual(5);
  });

  it("双向唯一是 active 范围的部分唯一索引（允许撤销后重新认领）", () => {
    expect(sql.includes("uq_identity_map_old_active")).toBe(true);
    expect(sql.includes("uq_identity_map_new_active")).toBe(true);
    expect(
      /on public\.identity_map\(old_user_id\)\s*\n\s*where mapping_status = 'active';/.test(sql)
    ).toBe(true);
    expect(
      /on public\.identity_map\(new_auth_user_id\)\s*\n\s*where mapping_status = 'active';/.test(sql)
    ).toBe(true);
    // 禁止列级 unique（否则撤销行永久阻止重新认领）
    expect(/old_user_id uuid not null unique/.test(sql)).toBe(false);
    expect(/new_auth_user_id uuid not null unique/.test(sql)).toBe(false);
  });

  it("confidence 只允许 A/B；状态只允许 active/revoked", () => {
    expect(sql.includes("check (confidence in ('A', 'B'))")).toBe(true);
    expect(sql.includes("check (mapping_status in ('active', 'revoked'))")).toBe(true);
  });

  it("三个 RPC 均 security definer 且固定 search_path = public", () => {
    expect(countOccurrences(sql, "security definer set search_path = public")).toBe(4);
    expect(sql.includes("approve_identity_claim(")).toBe(true);
    expect(sql.includes("reject_identity_claim(")).toBe(true);
    expect(sql.includes("revoke_identity_mapping(")).toBe(true);
  });

  it("审批 RPC 校验 pending 状态、旧身份占用、新账户已有映射、B 级 review note", () => {
    expect(sql.includes("raise exception 'request is not pending")).toBe(true);
    expect(sql.includes("raise exception 'old identity already claimed'")).toBe(true);
    expect(sql.includes("raise exception 'account already has an active mapping'")).toBe(true);
    expect(sql.includes("raise exception 'confidence B requires a review note'")).toBe(true);
  });

  it("禁止删除 identity_map 历史行（撤销只改状态）", () => {
    expect(sql.includes("identity_map_no_delete")).toBe(true);
    expect(sql.includes("raise exception 'identity_map rows are immutable")).toBe(true);
  });

  it("一个用户至多一个 pending 申请（唯一部分索引）", () => {
    expect(
      sql.includes("where status = 'pending'")
    ).toBe(true);
  });

  it("不存在 RLS 拼写错误（level level security）", () => {
    expect(sql.includes("level level security")).toBe(false);
  });
});

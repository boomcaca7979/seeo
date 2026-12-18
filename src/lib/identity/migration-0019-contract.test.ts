import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * 0019 契约测试：新账户独立 Turso 身份（native_turso_identity）。
 * 结构/权限/并发安全/不覆盖 legacy active 映射。
 */
const sql = readFileSync(
  new URL("../../../supabase/migrations/0019_native_turso_identity.sql", import.meta.url),
  "utf8",
);

function countOccurrences(haystack: string, needle: string): number {
  return haystack.split(needle).length - 1;
}

describe("migration 0019: native turso identity", () => {
  it("幂等建表：auth_user_id 主键 FK cascade、turso_user_id 唯一、两 ID 不得相同", () => {
    expect(countOccurrences(sql, "create table if not exists public.native_turso_identity (")).toBe(1);
    expect(sql).toContain("auth_user_id uuid primary key references auth.users(id) on delete cascade");
    expect(sql).toContain("turso_user_id uuid not null unique");
    expect(sql).toMatch(/check \(turso_user_id <> auth_user_id\)/);
  });

  it("RLS 全锁：普通角色无任何读写权限，仅 service_role 可读", () => {
    expect(sql).toContain("alter table public.native_turso_identity enable row level security;");
    expect(sql).toContain(
      "revoke all on public.native_turso_identity from public, anon, authenticated;",
    );
    expect(sql).toContain("grant select on public.native_turso_identity to service_role;");
    // 不创建任何 policy（默认拒绝）
    expect(sql).not.toMatch(/create policy/i);
  });

  it("RPC 安全定义：security definer + 固定 search_path + 仅 service_role 执行", () => {
    expect(
      /create or replace function public\.resolve_turso_user_id\([\s\S]*?\)\s*returns table \(turso_user_id uuid, mapping_status text\)\s*language plpgsql\s*security definer set search_path = public/.test(
        sql,
      ),
    ).toBe(true);
    expect(
      countOccurrences(
        sql,
        "revoke execute on function public.resolve_turso_user_id(uuid, uuid)\n  from public, anon, authenticated;",
      ),
    ).toBe(1);
    expect(
      countOccurrences(
        sql,
        "grant execute on function public.resolve_turso_user_id(uuid, uuid)\n  to service_role;",
      ),
    ).toBe(1);
  });

  it("不覆盖已有 active 历史映射：先查 identity_map active 并直接返回", () => {
    const fnStart = sql.indexOf("function public.resolve_turso_user_id");
    const fnBody = sql.slice(fnStart);
    const legacyQuery = fnBody.indexOf("from public.identity_map im");
    const nativeInsert = fnBody.indexOf("insert into public.native_turso_identity");
    expect(legacyQuery).toBeGreaterThan(-1);
    expect(legacyQuery).toBeLessThan(nativeInsert);
    expect(fnBody).toContain("and im.mapping_status = 'active'");
    expect(fnBody).toContain("mapping_status := 'active';");
    expect(fnBody).toContain("return next;\n    return;");
  });

  it("并发/幂等：主键 + ON CONFLICT (auth_user_id) DO NOTHING，随后权威回读", () => {
    const fnStart = sql.indexOf("function public.resolve_turso_user_id");
    const fnBody = sql.slice(fnStart);
    expect(fnBody).toContain("on conflict (auth_user_id) do nothing");
    expect(fnBody).toContain("exception when unique_violation");
    expect(fnBody).toContain("gen_random_uuid()");
    expect(fnBody).toContain("where n.auth_user_id = p_auth_user_id");
    // 候选不得等于 authUserId
    expect(fnBody).toContain("p_candidate_turso_user_id <> p_auth_user_id");
    // 候选不得与历史 legacy old_user_id 冲突
    expect(fnBody).toContain("where im.old_user_id = v_candidate");
  });
});

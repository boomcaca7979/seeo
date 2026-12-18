import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * 0018 契约测试：账户删除生命周期（审计保留兼容方案）。
 * R20 设计交付，尚未应用到远程；应用前此测试是唯一结构守卫。
 */
const sql = readFileSync(
  new URL("../../../supabase/migrations/0018_identity_map_user_deletion.sql", import.meta.url),
  "utf8",
);

function countOccurrences(haystack: string, needle: string): number {
  return haystack.split(needle).length - 1;
}

describe("migration 0018: identity_map user deletion lifecycle", () => {
  it("审计快照表存在且不含指向 auth.users 的 FK", () => {
    expect(countOccurrences(sql, "create table if not exists public.identity_map_audit (")).toBe(1);
    expect(
      countOccurrences(sql, "create table if not exists public.identity_claim_requests_audit (")
    ).toBe(1);
    expect(sql).not.toMatch(/identity_map_audit[\s\S]*references auth\.users/);
    expect(sql).not.toMatch(/identity_claim_requests_audit[\s\S]*references auth\.users/);
  });

  it("快照表 append-only（禁 update/delete）且 RLS 全锁", () => {
    expect(countOccurrences(sql, "before update or delete on public.identity_map_audit")).toBe(1);
    expect(
      countOccurrences(sql, "before update or delete on public.identity_claim_requests_audit")
    ).toBe(1);
    expect(countOccurrences(sql, "alter table public.identity_map_audit enable row level security;")).toBe(1);
    expect(
      countOccurrences(sql, "alter table public.identity_claim_requests_audit enable row level security;")
    ).toBe(1);
    expect(countOccurrences(sql, "revoke all on public.identity_map_audit from anon, authenticated, public;")).toBe(1);
    expect(
      countOccurrences(sql, "revoke all on public.identity_claim_requests_audit from anon, authenticated, public;")
    ).toBe(1);
  });

  it("no-delete 触发器默认仍拦截；仅 purge GUC 闸门放行", () => {
    expect(sql).toContain("if coalesce(current_setting('app.identity_map_purge', true), '') = 'on' then");
    expect(sql).toContain("raise exception 'identity_map rows are immutable audit records; revoke instead';");
    // 闸门必须出现在 raise 之前（先判定后拦截）
    const gatePos = sql.indexOf("app.identity_map_purge");
    const raisePos = sql.indexOf("raise exception 'identity_map rows are immutable");
    expect(gatePos).toBeGreaterThan(-1);
    expect(gatePos).toBeLessThan(raisePos);
  });

  it("purge RPC：security definer、固定 search_path、先归档后删除、reason 必填", () => {
    expect(
      /create or replace function public\.purge_deleted_user_identity\(\s*p_user_id uuid,\s*p_reason text\s*\)\s*returns integer\s*language plpgsql\s*security definer set search_path = public/.test(
        sql,
      ),
    ).toBe(true);
    const fnStart = sql.indexOf("function public.purge_deleted_user_identity");
    const fnBody = sql.slice(fnStart);
    // 归档先于删除
    expect(fnBody.indexOf("insert into public.identity_map_audit")).toBeLessThan(
      fnBody.indexOf("delete from public.identity_map where"),
    );
    expect(fnBody.indexOf("insert into public.identity_claim_requests_audit")).toBeLessThan(
      fnBody.indexOf("delete from public.identity_claim_requests where"),
    );
    // GUC 仅事务内生效
    expect(fnBody).toContain("set_config('app.identity_map_purge', 'on', true)");
    // 并发串行化：同一目标用户的 advisory lock
    expect(fnBody).toContain("pg_advisory_xact_lock(hashtextextended('identity_purge:' || p_user_id::text, 0))");
    // reason 必填
    expect(fnBody).toContain("raise exception 'purge reason is required'");
  });

  it("purge RPC 仅 service_role 可执行（PUBLIC/anon/authenticated 全部收回）", () => {
    expect(
      countOccurrences(
        sql,
        "revoke execute on function public.purge_deleted_user_identity(uuid, text)\n  from public, anon, authenticated;",
      ),
    ).toBe(1);
    expect(
      countOccurrences(
        sql,
        "grant execute on function public.purge_deleted_user_identity(uuid, text)\n  to service_role;",
      ),
    ).toBe(1);
  });
});

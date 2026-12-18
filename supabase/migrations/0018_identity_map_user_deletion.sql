-- ===== 0018_identity_map_user_deletion.sql =====
-- 账户删除生命周期：让持有 identity_map 行（active 或 revoked）的 Auth 用户
-- 可以通过正式生命周期删除，同时完整保留审计证据。
--
-- 背景（R20 实证）：
--   0017 的 identity_map.new_auth_user_id FK 为 on delete cascade，但
--   identity_map_no_delete() 触发器无条件拦截一切 DELETE——包括 auth.users
--   级联触发的删除。结果：任何持有映射行的 Auth 用户永远无法删除
--   （Admin deleteUser / 直接 SQL 全部失败，P0001）。
--
-- 方案（不放松任何客户端可见的安全边界）：
--   1. 新增 identity_map_audit / identity_claim_requests_audit 两张 append-only
--      快照表：列结构与原表一致，但不含指向 auth.users 的 FK（保存 UUID 快照），
--      追加删除时间与原因。审计语义从「行不可删」升级为「删除前先归档」。
--   2. no-delete 触发器改为带闸门：仅当事务内 app.identity_map_purge = 'on'
--      时放行 DELETE。该 GUC 只能由 security definer 的 purge 函数设置；
--      普通角色即使 set_config 也无法触达 DELETE（表权限已全部 revoke + RLS 全锁，
--      唯一删除路径是 service_role/admin 发起的 auth.users 级联）。
--   3. 新增 purge_deleted_user_identity(p_user_id, p_reason) RPC（security definer，
--      仅 service_role）：先归档该用户全部映射与申请行，再在事务内放行删除。
--      Owner/服务端删除账户流程 = 先调 purge，再 Admin deleteUser。
--      同一目标用户的并发 purge 经事务级 advisory lock 串行化，不重复归档。
--   4. 解析层（resolveIdentity）只读 identity_map：purge 后用户自然回到
--      unmapped 状态，无需任何代码改动；审计表不参与任何身份解析查询。
-- 幂等可重复执行。尚未应用到任何远程环境（R20 仅本地交付）。

-- ============ 审计快照表 ============
create table if not exists public.identity_map_audit (
  id uuid primary key, -- 原行主键快照
  old_user_id uuid not null,
  new_auth_user_id uuid not null, -- 快照：不引用 auth.users
  confidence text not null,
  evidence jsonb not null default '{}'::jsonb,
  mapping_status text not null,
  review_note text,
  reviewed_by text not null,
  reviewed_at timestamptz,
  created_at timestamptz,
  updated_at timestamptz,
  purged_at timestamptz not null default now(),
  purge_reason text not null
);

create table if not exists public.identity_claim_requests_audit (
  id uuid primary key,
  auth_user_id uuid not null, -- 快照：不引用 auth.users
  claim_reference text not null,
  evidence_summary text not null,
  status text not null,
  resolution_note text,
  reviewed_by text,
  reviewed_at timestamptz,
  submitted_at timestamptz,
  updated_at timestamptz,
  purged_at timestamptz not null default now(),
  purge_reason text not null
);

-- 快照表 append-only：禁止 update / delete
create or replace function public.identity_audit_append_only()
returns trigger
language plpgsql
as $$
begin
  raise exception '% rows are append-only audit records',
    tg_table_name;
end;
$$;

drop trigger if exists identity_map_audit_no_update on public.identity_map_audit;
create trigger identity_map_audit_no_update
  before update or delete on public.identity_map_audit
  for each row execute function public.identity_audit_append_only();

drop trigger if exists identity_claim_requests_audit_no_update on public.identity_claim_requests_audit;
create trigger identity_claim_requests_audit_no_update
  before update or delete on public.identity_claim_requests_audit
  for each row execute function public.identity_audit_append_only();

-- 快照表同样全锁：无 policy = 默认拒绝；权限仅 service_role
alter table public.identity_map_audit enable row level security;
alter table public.identity_claim_requests_audit enable row level security;
revoke all on public.identity_map_audit from anon, authenticated, public;
revoke all on public.identity_claim_requests_audit from anon, authenticated, public;

-- ============ no-delete 触发器加闸门 ============
-- 默认仍拦截一切 DELETE；仅当 security definer purge 函数在事务内
-- 设置 app.identity_map_purge = 'on' 时放行。
create or replace function public.identity_map_no_delete()
returns trigger
language plpgsql
security definer set search_path = public
as $$
begin
  if coalesce(current_setting('app.identity_map_purge', true), '') = 'on' then
    return old;
  end if;
  raise exception 'identity_map rows are immutable audit records; revoke instead';
end;
$$;

-- ============ purge RPC（service_role 专用） ============
-- 调用顺序：Admin deleteUser 之前先调用本函数。
create or replace function public.purge_deleted_user_identity(
  p_user_id uuid,
  p_reason text
)
returns integer
language plpgsql
security definer set search_path = public
as $$
declare
  v_archived integer := 0;
begin
  if p_reason is null or btrim(p_reason) = '' then
    raise exception 'purge reason is required';
  end if;

  -- 并发安全：同一目标用户的并发 purge 必须串行。
  -- READ COMMITTED 下两个并发事务的 insert-select 都可能读到未删除的
  -- 映射行，造成审计表重复归档；事务级 advisory lock 消除该窗口。
  perform pg_advisory_xact_lock(hashtextextended('identity_purge:' || p_user_id::text, 0));

  -- 归档映射行（快照不含 FK，auth.users 删除后仍完整保留）
  insert into public.identity_map_audit (
    id, old_user_id, new_auth_user_id, confidence, evidence,
    mapping_status, review_note, reviewed_by, reviewed_at,
    created_at, updated_at, purge_reason
  )
  select id, old_user_id, new_auth_user_id, confidence, evidence,
         mapping_status, review_note, reviewed_by, reviewed_at,
         created_at, updated_at, p_reason
  from public.identity_map
  where new_auth_user_id = p_user_id;

  get diagnostics v_archived = row_count;

  -- 归档申请行
  insert into public.identity_claim_requests_audit (
    id, auth_user_id, claim_reference, evidence_summary, status,
    resolution_note, reviewed_by, reviewed_at, submitted_at,
    updated_at, purge_reason
  )
  select id, auth_user_id, claim_reference, evidence_summary, status,
         resolution_note, reviewed_by, reviewed_at, submitted_at,
         updated_at, p_reason
  from public.identity_claim_requests
  where auth_user_id = p_user_id;

  -- 事务内放行删除（GUC 仅在本事务可见，函数结束即失效）
  perform set_config('app.identity_map_purge', 'on', true);
  delete from public.identity_map where new_auth_user_id = p_user_id;
  delete from public.identity_claim_requests where auth_user_id = p_user_id;

  return v_archived;
end;
$$;

revoke execute on function public.purge_deleted_user_identity(uuid, text)
  from public, anon, authenticated;
grant execute on function public.purge_deleted_user_identity(uuid, text)
  to service_role;

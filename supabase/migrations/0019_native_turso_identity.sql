-- ===== 0019_native_turso_identity.sql =====
-- 新账户独立 Turso 身份（R27）：
--   未映射的新注册用户不再复用 Supabase Auth UUID 作为 Turso 业务归属键；
--   每个新账户由服务端生成独立的随机 UUID 作为 tursoUserId，并在此表持久化。
--
-- 设计要点：
--   1. 一个 auth 账户至多一条 native 映射（auth_user_id 主键）；
--      turso_user_id 全局唯一且强制 != auth_user_id（CHECK）。
--   2. 仅 service_role 可调用 resolve_turso_user_id(uuid, uuid) RPC（security definer，
--      固定 search_path）；普通角色（anon/authenticated/public）对表无任何读写权限，
--      RLS 开启且不提供任何 policy（默认拒绝）。
--   3. 幂等 + 并发安全：以 auth_user_id 主键 + INSERT ... ON CONFLICT (auth_user_id)
--      DO NOTHING 保证并发首请求只产生一行，随后权威回读返回同一 turso_user_id；
--      随机候选与已有 legacy old_user_id / 自身 auth_user_id 冲突时自动重试
--      （候选由 Node crypto.randomUUID() 生成，数据库仅在冲突时用 gen_random_uuid() 兜底）。
--   4. 不覆盖已有 active 历史认领映射：identity_map 存在 active 行时直接返回其
--      old_user_id（mapping_status='active'），不写入 native 行；撤销后回落到
--      native 身份（若此前已创建），历史 legacy 数据不动。
--   5. 兼容账户删除：auth_user_id 外键 ON DELETE CASCADE，Auth 用户删除后 native 行
--      随事务删除，不残留可复用映射；identity_map 仍由 purge_deleted_user_identity
--      先归档后删除（0017/0018 逻辑不变）。
--   6. guest:/demo-user 不进入本表；历史认领/审批/撤销 RPC 与表结构均不修改。
-- 幂等可重复执行。

-- ============ native_turso_identity ============
create table if not exists public.native_turso_identity (
  auth_user_id uuid primary key references auth.users(id) on delete cascade,
  turso_user_id uuid not null unique,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint native_turso_identity_distinct_ids check (turso_user_id <> auth_user_id)
);

comment on table public.native_turso_identity is
  'Per-account independent Turso identity (R27). Service-role only via resolve_turso_user_id RPC.';

-- updated_at 自动维护
drop trigger if exists native_turso_identity_touch_updated_at on public.native_turso_identity;
create trigger native_turso_identity_touch_updated_at
  before update on public.native_turso_identity
  for each row execute function public.update_updated_at();

-- ============ RLS：全锁（无 policy = 默认拒绝） ============
alter table public.native_turso_identity enable row level security;
revoke all on public.native_turso_identity from public, anon, authenticated;
grant select on public.native_turso_identity to service_role;

-- ============ 解析/首次创建 RPC（仅 service_role 可执行） ============
create or replace function public.resolve_turso_user_id(
  p_auth_user_id uuid,
  p_candidate_turso_user_id uuid default null
)
returns table (turso_user_id uuid, mapping_status text)
language plpgsql
security definer set search_path = public
as $$
declare
  v_legacy uuid;
  v_native uuid;
  v_candidate uuid;
  v_attempt integer := 0;
begin
  if p_auth_user_id is null then
    raise exception 'auth_user_id is required';
  end if;

  -- 1) 已有 active 历史认领映射：始终优先，绝不覆盖、不创建 native 行
  select im.old_user_id into v_legacy
  from public.identity_map im
  where im.new_auth_user_id = p_auth_user_id
    and im.mapping_status = 'active'
  limit 1;
  if v_legacy is not null then
    turso_user_id := v_legacy;
    mapping_status := 'active';
    return next;
    return;
  end if;

  -- 2) 已有 native 身份：幂等返回
  select n.turso_user_id into v_native
  from public.native_turso_identity n
  where n.auth_user_id = p_auth_user_id;
  if v_native is not null then
    turso_user_id := v_native;
    mapping_status := 'native';
    return next;
    return;
  end if;

  -- 3) 首次创建：主键 + ON CONFLICT 并发安全
  loop
    v_attempt := v_attempt + 1;
    if v_attempt = 1
       and p_candidate_turso_user_id is not null
       and p_candidate_turso_user_id <> p_auth_user_id then
      v_candidate := p_candidate_turso_user_id;
    else
      v_candidate := gen_random_uuid();
    end if;

    if v_candidate <> p_auth_user_id
       and not exists (
         select 1 from public.identity_map im where im.old_user_id = v_candidate
       ) then
      begin
        insert into public.native_turso_identity as n (auth_user_id, turso_user_id)
        values (p_auth_user_id, v_candidate)
        on conflict (auth_user_id) do nothing;
        exit;
      exception when unique_violation then
        if v_attempt >= 5 then
          raise;
        end if;
      end;
    elsif v_attempt >= 5 then
      raise exception 'unable to allocate native turso identity';
    end if;
  end loop;

  -- 4) 权威回读（并发下另一请求可能已先创建同一 auth_user_id 的行）
  select n.turso_user_id into v_native
  from public.native_turso_identity n
  where n.auth_user_id = p_auth_user_id;
  if v_native is null then
    raise exception 'native turso identity resolution failed';
  end if;

  turso_user_id := v_native;
  mapping_status := 'native';
  return next;
end;
$$;

revoke execute on function public.resolve_turso_user_id(uuid, uuid)
  from public, anon, authenticated;
grant execute on function public.resolve_turso_user_id(uuid, uuid)
  to service_role;

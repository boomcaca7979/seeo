-- ===== 0017_identity_map.sql =====
-- 双身份体系（策略 B）：旧 Turso user_id 与新 Supabase Auth UUID 的受审核映射
--
-- 设计要点：
--   1. identity_map / identity_claim_requests 两表 RLS 全锁（无任何 policy），
--      anon/authenticated 默认拒绝；仅 service_role（服务端可信逻辑）可访问。
--   2. 双向唯一（active 范围）：一个旧身份至多绑定一个新账户，一个新账户至多
--      持有一个旧身份。用部分唯一索引（仅 mapping_status='active'）而非列级
--      UNIQUE——撤销行必须永久保留（审计），同时允许撤销后重新认领。
--   3. active 状态仅允许 confidence A/B；B 级必须记录额外审查理由（review_note）。
--   4. 撤销只改状态（revoked），保留完整审计；禁止 DELETE 历史映射（触发器强制）。
--   5. old_user_id 必须是 UUID 形态（Postgres uuid 类型天然拒绝 guest:/demo-user）。
--   6. 审批经 security definer RPC 原子完成（申请状态 + 映射写入同事务），
--      search_path 固定，仅 service_role 可执行，客户端无法直接调用提权。
--   7. 不自动导入任何既有候选（含两个 B 级 email_log 候选）；一切映射必须走审批流。
-- 幂等可重复执行。

-- ============ identity_map ============
create table if not exists public.identity_map (
  id uuid primary key default gen_random_uuid(),
  old_user_id uuid not null,
  new_auth_user_id uuid not null references auth.users(id) on delete cascade,
  confidence text not null check (confidence in ('A', 'B')),
  evidence jsonb not null default '{}'::jsonb,
  mapping_status text not null default 'active'
    check (mapping_status in ('active', 'revoked')),
  review_note text,
  reviewed_by text not null,
  reviewed_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- 双向唯一只在 active 范围生效：revoked 行永久保留（审计），不阻止重新认领
create unique index if not exists uq_identity_map_old_active
  on public.identity_map(old_user_id)
  where mapping_status = 'active';
create unique index if not exists uq_identity_map_new_active
  on public.identity_map(new_auth_user_id)
  where mapping_status = 'active';

create index if not exists idx_identity_map_new_auth
  on public.identity_map(new_auth_user_id);
create index if not exists idx_identity_map_status
  on public.identity_map(mapping_status);

-- 撤销只改状态：禁止删除行（审计保留）
create or replace function public.identity_map_no_delete()
returns trigger
language plpgsql
security definer set search_path = public
as $$
begin
  raise exception 'identity_map rows are immutable audit records; revoke instead';
end;
$$;

drop trigger if exists identity_map_no_delete_trigger on public.identity_map;
create trigger identity_map_no_delete_trigger
  before delete on public.identity_map
  for each row execute function public.identity_map_no_delete();

-- updated_at 自动维护
drop trigger if exists identity_map_touch_updated_at on public.identity_map;
create trigger identity_map_touch_updated_at
  before update on public.identity_map
  for each row execute function public.update_updated_at();

-- ============ identity_claim_requests ============
create table if not exists public.identity_claim_requests (
  id uuid primary key default gen_random_uuid(),
  auth_user_id uuid not null references auth.users(id) on delete cascade,
  claim_reference text not null,
  evidence_summary text not null,
  status text not null default 'pending'
    check (status in ('pending', 'approved', 'rejected', 'cancelled')),
  resolution_note text,
  reviewed_by text,
  reviewed_at timestamptz,
  submitted_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_claim_requests_auth_user
  on public.identity_claim_requests(auth_user_id);
create index if not exists idx_claim_requests_status
  on public.identity_claim_requests(status, submitted_at);

-- 一个用户同一时间至多一个 pending 申请（速率限制的数据库防线）
create unique index if not exists uq_claim_requests_one_pending
  on public.identity_claim_requests(auth_user_id)
  where status = 'pending';

drop trigger if exists identity_claim_requests_touch_updated_at
  on public.identity_claim_requests;
create trigger identity_claim_requests_touch_updated_at
  before update on public.identity_claim_requests
  for each row execute function public.update_updated_at();

-- ============ RLS：两表全锁（无 policy = 默认拒绝） ============
alter table public.identity_map enable row level security;
alter table public.identity_claim_requests enable row level security;

revoke all on public.identity_map from anon, authenticated, public;
revoke all on public.identity_claim_requests from anon, authenticated, public;

-- 注意：故意不创建任何 for anon/authenticated 的 policy。
-- 用户端读取自己的申请走 service_role 服务端 API（按 auth_user_id 过滤后返回），
-- 不暴露表级访问，避免通过构造查询探测他人申请或映射存在性。

-- ============ 审批 RPC（原子：申请状态 + 映射写入） ============
-- 仅 service_role 可执行。函数默认 ACL 会把 EXECUTE 授予 PUBLIC（所有角色继承），
-- 必须先从 PUBLIC 收回再显式授予 service_role——仅 revoke anon/authenticated 不生效。
-- 调用方（Owner 审核 API）必须先经 checkAdmin() 服务端鉴权；
-- p_reviewed_by 由服务端从管理员会话解析，绝不信任客户端字段。
create or replace function public.approve_identity_claim(
  p_request_id uuid,
  p_old_user_id uuid,
  p_confidence text,
  p_reviewed_by text,
  p_review_note text
)
returns uuid
language plpgsql
security definer set search_path = public
as $$
declare
  v_request public.identity_claim_requests%rowtype;
  v_mapping_id uuid;
begin
  -- 1. confidence 白名单（A/B 才可激活）
  if p_confidence not in ('A', 'B') then
    raise exception 'confidence must be A or B';
  end if;

  -- 2. B 级必须记录额外审查理由
  if p_confidence = 'B' and (p_review_note is null or btrim(p_review_note) = '') then
    raise exception 'confidence B requires a review note';
  end if;

  -- 3. 锁定申请行（并发审批串行化）
  select * into v_request from public.identity_claim_requests
  where id = p_request_id for update;

  if not found then
    raise exception 'request not found';
  end if;
  if v_request.status <> 'pending' then
    raise exception 'request is not pending (status=%)', v_request.status;
  end if;

  -- 4. 旧身份必须与申请一致（申请中从不携带 old_user_id，由 Owner 服务端核验后传入）
  --    且不得已被其他账户占用
  if exists (
    select 1 from public.identity_map
    where old_user_id = p_old_user_id and mapping_status = 'active'
  ) then
    raise exception 'old identity already claimed';
  end if;

  -- 5. 新账户不得已有另一条 active 映射
  if exists (
    select 1 from public.identity_map
    where new_auth_user_id = v_request.auth_user_id and mapping_status = 'active'
  ) then
    raise exception 'account already has an active mapping';
  end if;

  -- 6. 原子写入：先置申请 approved，再写映射（同一事务，失败即整体回滚）
  update public.identity_claim_requests
  set status = 'approved',
      reviewed_by = p_reviewed_by,
      reviewed_at = now(),
      resolution_note = p_review_note
  where id = p_request_id;

  insert into public.identity_map (
    old_user_id, new_auth_user_id, confidence, evidence,
    mapping_status, review_note, reviewed_by, reviewed_at
  ) values (
    p_old_user_id, v_request.auth_user_id, p_confidence,
    jsonb_build_object(
      'claim_reference', v_request.claim_reference,
      'evidence_summary', v_request.evidence_summary,
      'request_id', p_request_id
    ),
    'active', p_review_note, p_reviewed_by, now()
  )
  returning id into v_mapping_id;

  return v_mapping_id;
end;
$$;

revoke execute on function public.approve_identity_claim(uuid, uuid, text, text, text)
  from public, anon, authenticated;
grant execute on function public.approve_identity_claim(uuid, uuid, text, text, text)
  to service_role;

-- ============ 拒绝申请 RPC（同样原子 + 仅 service_role） ============
create or replace function public.reject_identity_claim(
  p_request_id uuid,
  p_reviewed_by text,
  p_resolution_note text
)
returns void
language plpgsql
security definer set search_path = public
as $$
declare
  v_status text;
begin
  select status into v_status from public.identity_claim_requests
  where id = p_request_id for update;
  if not found then
    raise exception 'request not found';
  end if;
  if v_status <> 'pending' then
    raise exception 'request is not pending (status=%)', v_status;
  end if;
  update public.identity_claim_requests
  set status = 'rejected',
      reviewed_by = p_reviewed_by,
      reviewed_at = now(),
      resolution_note = p_resolution_note
  where id = p_request_id;
end;
$$;

revoke execute on function public.reject_identity_claim(uuid, text, text)
  from public, anon, authenticated;
grant execute on function public.reject_identity_claim(uuid, text, text)
  to service_role;

-- ============ 撤销映射 RPC（Owner 操作；保留审计行） ============
create or replace function public.revoke_identity_mapping(
  p_old_user_id uuid,
  p_revoked_by text,
  p_reason text
)
returns void
language plpgsql
security definer set search_path = public
as $$
begin
  update public.identity_map
  set mapping_status = 'revoked',
      review_note = coalesce(review_note, '') || ' | revoked: ' || coalesce(p_reason, ''),
      reviewed_by = p_revoked_by,
      reviewed_at = now(),
      updated_at = now()
  where old_user_id = p_old_user_id and mapping_status = 'active';
  if not found then
    raise exception 'no active mapping for old identity';
  end if;
end;
$$;

revoke execute on function public.revoke_identity_mapping(uuid, text, text)
  from public, anon, authenticated;
grant execute on function public.revoke_identity_mapping(uuid, text, text)
  to service_role;

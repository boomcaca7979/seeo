-- ===== 0020_product_feedback.sql =====
-- R29 站内用户反馈（第一方，不依赖邮件/第三方工单）。
--
-- 设计要点：
--   1. 反馈内容属于用户业务数据，放在 Supabase Postgres 以便用 RLS 直接约束归属：
--      - 普通登录用户只能 INSERT 自己的反馈（user_id = auth.uid()）并只能 SELECT 自己的行；
--      - 普通用户没有任何 UPDATE / DELETE 权限（处理状态与备注只能由 service_role 在
--        checkAdmin() 通过后修改）；
--      - anon 无任何权限；
--      - service_role 拥有全表 DML（Owner Console 反馈管理仅经服务端 checkAdmin 后使用）。
--   2. user_id 外键 ON DELETE CASCADE：账户删除（auth.users 删除）时，关联反馈按隐私规则
--      随之删除，不残留可关联数据。
--   3. 长度/枚举在数据库层兜底校验（应用层还有更严格的类型、速率与重复防护）。
--   4. updated_at 由既有 public.update_updated_at() 触发器函数维护（0019 同款）。
-- 幂等可重复执行。

create table if not exists public.product_feedback (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  type text not null check (type in ('bug', 'feature', 'experience', 'other')),
  content text not null check (char_length(content) between 1 and 2000),
  rating integer check (rating is null or (rating between 1 and 5)),
  module text not null check (char_length(module) between 1 and 40),
  status text not null default 'new' check (status in ('new', 'in_progress', 'resolved')),
  admin_note text check (admin_note is null or char_length(admin_note) <= 1000),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

comment on table public.product_feedback is
  'First-party user feedback (R29). Owner-only management via service_role after checkAdmin().';

create index if not exists idx_product_feedback_created
  on public.product_feedback (created_at desc);
create index if not exists idx_product_feedback_user
  on public.product_feedback (user_id, created_at desc);
create index if not exists idx_product_feedback_status
  on public.product_feedback (status, created_at desc);

drop trigger if exists product_feedback_touch_updated_at on public.product_feedback;
create trigger product_feedback_touch_updated_at
  before update on public.product_feedback
  for each row execute function public.update_updated_at();

-- ============ 权限：最小授权 ============
revoke all on public.product_feedback from public, anon, authenticated;
-- authenticated 只能插入与读取（由 RLS 进一步限定为仅本人）；不能更新/删除处理状态
grant select, insert on public.product_feedback to authenticated;
-- service_role：服务端管理（Owner Console 反馈列表/状态更新）
grant select, insert, update, delete on public.product_feedback to service_role;

-- ============ RLS：启用，默认拒绝 ============
alter table public.product_feedback enable row level security;

drop policy if exists "Users can insert their own feedback" on public.product_feedback;
create policy "Users can insert their own feedback"
  on public.product_feedback for insert
  to authenticated
  with check (user_id = auth.uid());

drop policy if exists "Users can read their own feedback" on public.product_feedback;
create policy "Users can read their own feedback"
  on public.product_feedback for select
  to authenticated
  using (user_id = auth.uid());

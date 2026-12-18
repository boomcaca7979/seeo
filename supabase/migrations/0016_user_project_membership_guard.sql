-- ===== 0016_user_project_membership_guard.sql =====
-- user_projects 成员关联归属校验（数据完整性修复，非安全越权修复）
--
-- 背景（§16.6-M1 / §17.6）：
--   原 INSERT policy 仅校验 auth.uid() = user_id，用户可将自己加入他人项目
--   （成员表噪音写入）。projects 的 RLS 不引用 user_projects，该行不产生
--   项目数据访问；但产品无团队共享功能（can_team_collaboration 恒 false，
--   llms.txt 明示不提供团队协作），关联表不应接受无效成员关系。
--
-- 策略：只允许用户把自己加入自己拥有的项目。
--   - projects 的 SELECT policy 为 owner-only（auth.uid() = user_id），
--     子查询天然受 projects RLS 约束，他人项目不可见 → EXISTS 为 false；
--     双重防护（RLS 可见性 + user_id 归属条件），无 RLS 递归
--     （子查询不引用 user_projects 自身）。
--   - handle_new_project 触发器以表 owner（SECURITY DEFINER）身份写入
--     owner 关联，绕过 RLS，不受本 policy 影响。
--
-- 递归审查：本 policy 引用 public.projects（其 policy 仅引用 auth.uid()），
-- 不引用 user_projects → 不构成策略递归。

drop policy if exists "Users can insert own project links" on public.user_projects;

create policy "Users can insert own project links"
on public.user_projects
for insert
to authenticated
with check (
  auth.uid() = user_id
  and exists (
    select 1
    from public.projects p
    where p.id = project_id
      and p.user_id = auth.uid()
  )
);

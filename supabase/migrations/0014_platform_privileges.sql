-- ===== 0014_platform_privileges.sql =====
-- 新 Supabase 平台（PG17，2026-12 创建的项目）默认权限变更修复
--
-- 缺陷（2026-12-17 独立 staging iynvbfsrvffhqdaymzib 云端实测证实）：
--   postgres 角色创建的表，默认对 anon / authenticated / service_role 仅授予
--   TRUNCATE / REFERENCES / TRIGGER / MAINTAIN（pg_default_acl: anon=Dxtm/postgres），
--   不再授予 SELECT / INSERT / UPDATE / DELETE。
--   0001–0013 的迁移在该类项目上应用后，Data API 所有请求返回
--   42501 permission denied for table（实测 anon GET /rest/v1/plan_limits）。
--
-- 本迁移按应用既定权限设计补齐 GRANT（幂等可重复执行）：
--   - anon / authenticated：授予与 RLS policy 预期一致的读写面，RLS 仍是准入边界
--   - service_role：全表 DML（服务端 admin client 的设计前提，见 0004/0008 注释）
--   - profiles 的列级 UPDATE 限制（0010）保持不变：
--     本迁移不授予 authenticated 表级 UPDATE，仅保留 0010 的
--     update(display_name, avatar_url) 列级授权

-- ---------- profiles ----------
-- SELECT：own-only policy；INSERT/DELETE：无 policy → RLS 拒绝（与旧平台默认一致）
grant select, insert, delete on public.profiles to anon;
grant select, insert, delete on public.profiles to authenticated;
-- UPDATE：不给表级授权，保持 0010 列级限制
grant select, insert, update, delete on public.profiles to service_role;

-- ---------- projects ----------
-- owner-only policies（select/insert/update/delete）
grant select, insert, update, delete on public.projects to anon;
grant select, insert, update, delete on public.projects to authenticated;
grant select, insert, update, delete on public.projects to service_role;

-- ---------- user_projects ----------
-- own-link policies；UPDATE 无 policy → RLS 拒绝
grant select, insert, update, delete on public.user_projects to anon;
grant select, insert, update, delete on public.user_projects to authenticated;
grant select, insert, update, delete on public.user_projects to service_role;

-- ---------- plan_limits ----------
-- 公开可读（policy 允许 anon + authenticated）；写入仅 service_role（见 0004 注释）
grant select on public.plan_limits to anon;
grant select on public.plan_limits to authenticated;
grant select, insert, update, delete on public.plan_limits to service_role;

-- ---------- orders ----------
-- 只读自己的订单（policy select own）；写入仅 service_role（见 0008 注释）
grant select on public.orders to anon;
grant select on public.orders to authenticated;
grant select, insert, update, delete on public.orders to service_role;

-- ---------- 未来新表默认权限（对齐旧平台行为） ----------
alter default privileges for role postgres in schema public
  grant select, insert, update, delete on tables to anon;
alter default privileges for role postgres in schema public
  grant select, insert, update, delete on tables to authenticated;
alter default privileges for role postgres in schema public
  grant select, insert, update, delete on tables to service_role;

# Production Supabase 初始化执行手册（v2，R22 修订）

R20（2026-12-18）编制；R22（2026-12-18）修订：纳入迁移 **0018**，补齐迁移清单 SHA、依赖说明、备份/回滚准备、隔离验证与 Staging 防混用检查。**本手册是计划文档：未创建任何 Production 项目、未修改 Vercel、未连接 Production Turso。** 执行需 Owner 单独授权。

## 0. 前提事实（已核实）

| 事实 | 状态 |
|---|---|
| 原 Production Supabase `vivtpitzyaegnzpekawt` | 已删除，Management API 404，不可恢复 |
| Staging `iynvbfsrvffhqdaymzib` | 0001–0018 已全部应用，0017/0018 已实测验证；**绝不可当 Production 用** |
| Production Turso `libsql://seeo-boomcaca7979.aws-us-east-1.turso.io` | 独立存活（R13-14 只读实测）；本手册不触碰 |
| Migrations | **0001–0018 共 18 个**，位于 `supabase/migrations/`（R22 实测 `ls` 确认） |
| 0017 SHA-256 | `f861bb4967afaf05a971caab9c590ce492a5c08a1e41d2c6350a346d3a50d0e4` |
| 0018 SHA-256 | `af2a21a74e8f2fe16b5eb75c2ffd1f1fe788186664b63f844817a247fa2affa2`（R22 本机 shasum+openssl 双工具一致；R21 报告值尾段 `...817a2472affa2` 为 62 位，判定为转录截断，以本机 64 位实测值为准） |

### 0.1 ⚠️ 高危前置缺口：0014–0018 尚未提交进 Git（R22 实测）

`git ls-files supabase/migrations/` 只包含 0001–0013（含一对重复编号 0010），`git status` 显示：

```
 D supabase/migrations/0010_plan_downgrade_guard.sql          ← 工作树已删除旧 0010（其内容重编号为 0015）
?? supabase/migrations/0014_platform_privileges.sql           ← 未跟踪
?? supabase/migrations/0015_plan_downgrade_guard.sql          ← 未跟踪
?? supabase/migrations/0016_user_project_membership_guard.sql ← 未跟踪
?? supabase/migrations/0017_identity_map.sql                  ← 未跟踪
?? supabase/migrations/0018_identity_map_user_deletion.sql    ← 未跟踪
```

**后果：从任何 git clone / Vercel 构建初始化 Production，只会拿到 0001–0013，缺 0014–0018，identity_map/账户删除体系整体缺失。**

执行生产初始化**之前**，Owner 必须先在本地仓库执行：

```bash
git add supabase/migrations/ docs/production-supabase-init-runbook.md
git commit -m "chore: track migrations 0014-0018 for production init"
git push origin main
```

并推送后重新 `shasum -a 256` 复核 0014–0018 的 SHA 与 §2 表格一致（防止推送过程中文件损坏）。在完成该提交之前，初始化必须使用**本地磁盘上的迁移文件**（配合 §2 SHA 表逐文件核对），不得依赖远端仓库。

### 0.2 迁移编号说明（避免误判）

- HEAD 中同时存在 `0010_plan_downgrade_guard.sql` 与 `0010_profiles_rls_hardening.sql` 两个 0010；工作树已删除前者（其内容已重编号为 0015）。**最终序列以工作树文件系统为准：0001–0009、0010_profiles_rls_hardening、0011–0018，共 18 个。**
- 0015 文件头部注释仍写 `===== 0010_plan_downgrade_guard.sql =====`，是重编号时遗留的注释，文件内容正确且已按 0015 应用于 Staging。**不得为了注释一致而改动已应用迁移的文件内容。**

## 1. 初始化前提（全部满足才可开始）

1. **授权**：Owner 明确授权创建 Production Supabase（本项目未经授权不得触碰 Production）。
2. **Git 缺口已修复**：§0.1 的 git add/commit/push 已完成，或明确采用「本地文件 + SHA 逐项核对」方式。
3. **迁移文件完整性核对通过**：对全部 18 个迁移执行 `shasum -a 256 supabase/migrations/*.sql`，0017/0018 必须与 §0 表格完全一致；其余文件与 §2.2 SHA 表一致。
4. **环境防混用确认**：执行者当前使用的 Supabase CLI/Dashboard 账号能明确区分 Staging 与新 Production；`supabase link` 之后先跑 `supabase migration list` 确认远程迁移历史为空（Staging 不为空，若列出 17/18 行说明链错项目，立即 `supabase unlink`）。
5. **备份/回滚准备**：
   - 全新项目初始无数据，「备份」= 迁移前保存 `supabase migration list` 与 Dashboard Project Settings 截图（Project Ref、Region、PG 版本）。
   - 每个迁移应用前记录时间点；任一失败即停止（§6）。
   - 回滚策略：全新项目无生产数据，**不做逐迁移 down**；若中途失败且无法修复，删除该项目重建（零数据损失），Vercel 变量在切换验证成功前不改动。
   - **Production Turso 任何时刻只读，不在本手册任何步骤中出现写操作。**

## 2. 迁移序列与作用

### 2.1 顺序（严格按编号升序应用，不可跳号、不可重排）

| # | 文件 | 作用 | 结构依赖 | 幂等 | 备注 |
|---|---|---|---|---|---|
| 1 | `0001_init.sql` | profiles 等基础表 | — | 部分 | 0002 会合并补全，缺漏由 0002 修复 |
| 2 | `0002_auth_isolation.sql` | profiles+projects+user_projects 全量合并、RLS、触发器 | 0001 | 是 | 幂等合并迁移 |
| 3 | `0003_subscription.sql` | profiles 订阅/套餐字段 | 0002 | 是 | |
| 4 | `0004_plan_limits.sql` | plan_limits 表（套餐限额统一在库管理） | 0003 | 是 | |
| 5 | `0005_plan_limits_content_check.sql` | plan_limits 加 content_check_monthly_limit | 0004 | 是 | |
| 6 | `0006_plan_limits_competitors_groups.sql` | plan_limits 加 max_competitors / max_keyword_groups | 0004 | 是 | |
| 7 | `0007_pricing_migration.sql` | 套餐体系 free/pro/team/enterprise → free/lite/pro | 0003 | 是 | 全新库无旧数据，upsert 路径 |
| 8 | `0008_orders_table.sql` | orders 表（Yaolipay V2 一次性会员）、RLS | 0002/0003 | 是 | |
| 9 | `0009_atomic_membership_extension.sql` | extend_membership / refund 相关 SECURITY DEFINER 函数，原子续费与退款重算 | 0008 | 是 | 0015 依赖其中的 extend_membership |
| 10 | `0010_profiles_rls_hardening.sql` | profiles UPDATE policy 列级 with check 加固（防 anon client 篡改敏感列） | 0002 | 是 | 注意不是旧的 plan_downgrade_guard |
| 11 | `0011_free_quota_update.sql` | Free 套餐额度与 src/lib/billing.ts DEFAULT_PLAN_LIMITS 对齐 | 0004 | 是 | |
| 12 | `0012_custom_service_plan.sql` | 「定制服务 ¥649」plan='custom'，放宽 orders.plan CHECK | 0008 | 是 | 不改现有数据 |
| 13 | `0013_creem_payment_channel.sql` | 放宽 orders currency/payment_channel CHECK（USD、creem 渠道） | 0008 | 是 | |
| 14 | `0014_platform_privileges.sql` | 修复 PG17 新项目默认权限（anon/authenticated/service_role 对 postgres 建的表默认无 CRUD 权限的缺陷） | 全部前序表 | 是 | **全新 Production 必需**；已在 Staging 云端实测证实必要性 |
| 15 | `0015_plan_downgrade_guard.sql` | extend_membership 拒绝降级购买（纵深防御） | 0009 | 是 | 文件头注释遗留旧名，见 §0.2 |
| 16 | `0016_user_project_membership_guard.sql` | user_projects INSERT 归属校验（防把自己加入他人项目） | 0002 | 是 | |
| 17 | `0017_identity_map.sql` | 双身份体系（策略 B）：identity_map / identity_claim_requests 两表，RLS 全锁、三 Owner RPC（approve/reject/revoke）、no-delete 触发器 | 0002 | 是 | SHA 见 §0 |
| 18 | `0018_identity_map_user_deletion.sql` | 账户删除生命周期：审计快照表 ×2、no-delete 触发器加 purge 闸门、purge_deleted_user_identity RPC（service_role 专用） | **0017（表 + 触发器函数 + 两表结构）** | 是 | SHA 见 §0 |

### 2.2 全部迁移文件 SHA-256（R22 实测基线）

```
30ce4bb6c7fdf1e8ceee4624d14ae6aff82f82f5a9557273bc7937a2478e81b2  0001_init.sql
c701b814c43c572a4a5529355a81456a27f8c6b9cf3b523de0403b4e7036dd1e  0002_auth_isolation.sql
5cd06de6df368becbd466d7266858a78905e9c8b300078a9adefe2d8ca2a695e  0003_subscription.sql
aa87833bf3f9f248710ca3b16515dbdd51d6d3777bc3070c4f38a97aac29fc83  0004_plan_limits.sql
18fd9903cdc6161a6ff7331278aa4f60a50ab33431196cd3deaa5ce969e1735a  0005_plan_limits_content_check.sql
e8fc7b86eb07356f57c116174244111b7f9a94503ebe82e2b56c6ecf7af38248  0006_plan_limits_competitors_groups.sql
b206bb62bea34cf7475250d0db1f161dc08926dd0014a495618a2fb6588e1e85  0007_pricing_migration.sql
5d6d0042c634959fe716445f6b98e17d2aa944b2b5aeaef9843cafef73632a2b  0008_orders_table.sql
1afee036650bad38455c2c3ea6c7ab40e6ac6535394bab502be0e16abddee06a  0009_atomic_membership_extension.sql
083bad7d075ceab92d9682853f57d0274fc26d8c94d7e86000ae6054c5f6d12c  0010_profiles_rls_hardening.sql
64a97c90ec3078e17861d9a7a48b42b74622bb5b6ed2cda8815c3efdc311b1f0  0011_free_quota_update.sql
c822c67d8830d40c5a907f32e4b938ec82f68a6bf28d826f9f40a02d52a24f43  0012_custom_service_plan.sql
34a3a7c70f7117da34f20f14dd58f8d776ac72fb03f2df3cc600ce0a9e3f10e7  0013_creem_payment_channel.sql
054b47c9a8dbb2f1493bee5462293bfb57c40d29e97a276af9043bd849ec5df9  0014_platform_privileges.sql
5001aaa713cc68c33e53385eb4058d9e15389f6b09d2c8eb4fa822d7bd4116e3  0015_plan_downgrade_guard.sql
3e4c5d5edb7ebf9171ba43a881cd999d9129c911d62fc15c5abb629b585ad04f  0016_user_project_membership_guard.sql
f861bb4967afaf05a971caab9c590ce492a5c08a1e41d2c6350a346d3a50d0e4  0017_identity_map.sql
af2a21a74e8f2fe16b5eb75c2ffd1f1fe788186664b63f844817a247fa2affa2  0018_identity_map_user_deletion.sql
```

### 2.3 0018 为什么是账户删除/身份归档体系必需的迁移

0017 把 identity_map 行做成「无条件不可删」（no-delete 触发器拦截一切 DELETE），但 auth.users 被删除时 Postgres 级联也会走 DELETE 路径——结果**任何持有映射行的 Auth 用户永远无法删除账户**（Admin deleteUser、直接 SQL 全部 P0001 失败）。0018 在不放松任何客户端安全边界的前提下解决：

1. 新增 `identity_map_audit` / `identity_claim_requests_audit` 两张 append-only 快照表（列结构同原表但**不含指向 auth.users 的 FK**，Auth 用户删除后审计证据仍完整保留），带 no-update/no-delete 触发器，RLS 全锁 + 权限全 revoke（仅 service_role）。
2. no-delete 触发器加闸门：仅当事务内 GUC `app.identity_map_purge='on'` 时放行 DELETE；该 GUC 只能由 security definer 的 purge 函数设置，普通角色即使 set_config 也无法触达（表权限已全 revoke + RLS 全锁）。
3. 新增 `purge_deleted_user_identity(p_user_id, p_reason)` RPC（security definer，**仅 service_role 可执行**）：先归档该用户全部映射与申请行，再在事务内放行删除；并发 purge 经事务级 advisory lock 串行化，不会重复归档。
4. 身份解析层（resolveIdentity）只读 identity_map：purge 后用户自然回到 unmapped 状态，旧数据访问立即失效，无需代码改动。

没有 0018：账户删除流程无法执行（P0001）、或绕过归档硬删（丢失审计证据）。**Production 上线账户删除功能前 0018 必须在位。**

### 2.4 迁移的环境/数据依赖检查结论（R22）

- 全部 18 个迁移为纯 DDL/幂等 DML，**不依赖** Staging 数据、测试数据、环境变量或人工预处理。
- 全部可重复执行（`create table if not exists` / `do $$ add column if not exists` / `create or replace` / `drop trigger if exists + create trigger`）。
- **无不可逆操作、无 delete/drop 已有数据的风险语句**：0007 pricing migration 在全新库走 upsert 种子路径（旧数据迁移分支在空表上为 no-op）；0012/0013 只放宽 CHECK；0018 只新增对象。
- 「哪些步骤只适用于全新 Production 项目」：整个 §2 序列都是为全新项目设计。**禁止在已有数据的数据库重复执行本手册**（尤其 0007 的旧套餐迁移分支、0002 的 profile 回填分支是为旧库写的，在有数据的库上行为需重新评估）；对已存在的库只能增量补缺失迁移，且必须先备份。

## 3. 创建新 Production 项目

1. Supabase Dashboard → New project（**全新项目，不要复制 Staging、不要用 Staging 的备份恢复**）。
2. Region：与 Staging 同为 West EU (Ireland) 或按 Owner 延迟偏好选择；PostgreSQL **17**（0014 按 PG17 默认权限缺陷修复验证，勿选其他大版本）。
3. 设置强数据库密码（Owner 自管，不入库不入 Git）。
4. 创建后立即在 Project Settings → API 页面取三项：Project URL、anon key、service_role key。**service_role key 只进 Vercel 服务端环境变量，绝不进任何 NEXT_PUBLIC_*。**

记录处：Owner 填写 → Project Ref：`________`，Region：`________`。

## 4. 按序应用 migrations

```bash
cd /Users/boomcaca/projects/SeeO
shasum -a 256 supabase/migrations/*.sql   # 与 §2.2 逐行比对，任何不一致立即停止
supabase link --project-ref <新 Production Ref>
supabase migration list          # 确认远程为空；若列出迁移 = 链到了 Staging，立即 unlink
supabase db push --dry-run       # 必须：唯一 pending = 0001..0018 全部 18 个，按序
supabase db push                 # 正式应用
supabase migration list          # 确认 0001-0018 全部 Up to date（18 行）
```

禁止：`db reset`、`--include-all` 绕过 dry-run 异常、对 Staging 执行同一命令、跳过 dry-run。

每次迁移前后验证：

- **前**：`supabase migration list` 显示的已完成集合与本轮预期一致（第 N 次失败重来时前 N-1 个应为 applied）。
- **后**：全部应用完成后执行 §5 验收；如需逐迁移验证，对每个迁移在 SQL Editor 跑 §5 中与其对象对应的检查项（例如 0008 后查 orders 表存在 + RLS enabled；0009 后查 extend_membership 函数存在且 security definer）。

## 5. 应用后 SQL 验收（真实 catalog，不认文件）

```sql
-- 5.1 migration 版本（migration history 检查）
select version from supabase_migrations.schema_migrations order by version;
-- 预期 18 行：0001..0010（profiles_rls_hardening）、0011..0018，末行 0018

-- 5.2 identity_map 结构与部分唯一索引（0017）
select indexdef from pg_indexes
where schemaname='public' and tablename='identity_map' and indexname like 'uq_%';
-- 预期两条 WHERE (mapping_status = 'active') 的 UNIQUE

-- 5.3 RLS：0017 两表 + 0018 两张审计表，全部 enabled、0 policy（默认拒绝）
select c.relname, c.relrowsecurity,
  (select count(*) from pg_policies p
   where p.schemaname='public' and p.tablename=c.relname) as policies
from pg_class c join pg_namespace n on n.oid=c.relnamespace
where n.nspname='public'
  and c.relname in ('identity_map','identity_claim_requests',
                    'identity_map_audit','identity_claim_requests_audit');
-- 预期 4 行全部 relrowsecurity = true, policies = 0

-- 5.4 RPC：0017 三个 + 0018 purge，security definer + search_path + EXECUTE 仅 service_role/postgres
select p.proname, p.prosecdef, p.proconfig,
  (select string_agg(g.grantee::regrole::role_name || ':' || g.privilege_type, ', ')
   from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) g) as acl
from pg_proc p join pg_namespace n on n.oid=p.pronamespace
where n.nspname='public'
  and p.proname in ('approve_identity_claim','reject_identity_claim',
                    'revoke_identity_mapping','purge_deleted_user_identity');
-- acl 里绝不能出现 anon / authenticated / PUBLIC

-- 5.5 触发器：0017 no-delete + 0018 两张审计表 append-only
select tgrelid::regclass::text, t.tgname from pg_trigger t
where not t.tgisinternal
  and tgrelid in ('public.identity_map'::regclass,
                  'public.identity_claim_requests'::regclass,
                  'public.identity_map_audit'::regclass,
                  'public.identity_claim_requests_audit'::regclass);
-- 预期至少 4 行：identity_map_no_delete + 三张表的 no_update/no-delete 触发器

-- 5.6 关键索引抽查（0002/0008/0009 相关）
select tablename, indexname from pg_indexes
where schemaname='public' and tablename in ('profiles','projects','user_projects','orders','plan_limits')
order by tablename;
-- 与本地 0002/0008 定义的索引名逐一比对

-- 5.7 函数权限抽查（0009/0015）
select proname, prosecdef from pg_proc
where pronamespace='public'::regnamespace
  and proname in ('extend_membership','recalculate_membership_after_refund');
-- prosecdef 必须为 true
```

RLS 行为实测（用 anon key 直连 REST，四个表都要测）：

```
GET {PROJECT_URL}/rest/v1/identity_map                 → 0 行或 4xx
GET {PROJECT_URL}/rest/v1/identity_map_audit           → 0 行或 4xx
GET {PROJECT_URL}/rest/v1/identity_claim_requests      → 0 行或 4xx
GET {PROJECT_URL}/rest/v1/identity_claim_requests_audit→ 0 行或 4xx
```

绝不能返回数据。任何一张表返回行 = FAIL，停止。

## 6. 权限与身份隔离验收（迁移完成、环境变量接入前）

1. 创建一个一次性合成 Auth 用户（测完删除，不留下真实身份数据）。
2. 确认无 identity_map 行的用户新注册后 `resolveIdentity` 路径为 unmapped（日志/行为层面：Dashboard 无旧数据可见）。
3. 用 service_role 手工插入一行 `mapping_status='active'` 的合成映射 → 验证映射用户可见对应 tursoUserId 数据；`revoke_identity_mapping` 后立即不可见（撤销即时生效）。
4. 测试数据清理：删除合成 Auth 用户前先调 `purge_deleted_user_identity`（这正是 0018 流程），确认归档表出现快照行、identity_map 对应行消失。
5. 以上全部通过后删除/停用合成数据，保留审计表中的合成快照行属预期行为。

## 7. Owner 管理权限

- Vercel（或新环境）设 `ADMIN_EMAILS=<owner 邮箱>`（逗号分隔，大小写不敏感）。
- Owner 用该邮箱注册登录 → `/admin/recovery` 可访问。
- 非白名单账户访问 `/admin/*` 必须 403/404（`checkAdmin()` fail-closed）。

## 8. Production 环境变量清单（Vercel）

### 8.1 新项目创建后必须提供的（Owner 操作）

| 变量 | 来源 |
|---|---|
| `NEXT_PUBLIC_SUPABASE_URL` | 新项目 Settings → API |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | 同上 |
| `SUPABASE_SERVICE_ROLE_KEY` | 同上（服务端） |
| `ADMIN_EMAILS` | Owner 邮箱白名单 |

### 8.2 已失效（指向已删除的旧项目），必须全部更换

- 旧 `NEXT_PUBLIC_SUPABASE_URL` / `NEXT_PUBLIC_SUPABASE_ANON_KEY` / `SUPABASE_SERVICE_ROLE_KEY`（`.env.vercel-prod` 快照中的值全部作废）。
- `.env.production` / `.env.vercel-prod` 本地快照仅作历史参考，不得直接回灌。

### 8.3 仍有效、无需变更（逐一核对现值即可）

| 变量 | 说明 |
|---|---|
| `TURSO_DATABASE_URL` / `TURSO_AUTH_TOKEN` | Production Turso 未变 |
| `TURSO_READONLY_DATABASE_URL` / `TURSO_READONLY_AUTH_TOKEN` | 只读凭据（R13 引入） |
| `SERPAPI_KEY` / `DATAFORSEO_LOGIN` / `DATAFORSEO_PASSWORD` | 外部数据源 |
| `CREEM_API_KEY` / `CREEM_WEBHOOK_SECRET` / `CREEM_API_MODE` | Creem（webhook URL 需随新 Supabase 复核） |
| `RESEND_API_KEY` / `EMAIL_FROM` | 邮件 |
| `CRON_SECRET` | Cron 鉴权 |
| `GSC_TOKEN_ENCRYPTION_KEY` / `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` / `GSC_ADMIN_PROPERTY` | GSC（OAuth redirect URI 需补新域） |
| `ADSENSE_*` | AdSense |
| `NEXT_PUBLIC_APP_URL` / `NEXT_PUBLIC_ENABLE_AUTH` | 域名与开关 |

（完整代码级配置矩阵见 `docs/production-config-matrix.md`，R22 生成。）

### 8.4 可重新生成

- GSC OAuth tokens（用户重新授权）；AdSense refresh token 同理。

### 8.5 已永久丢失、无法恢复

- 旧 Supabase 的全部数据：profiles、orders、订阅/配额记录、identity（UUID↔email 映射）。
- 旧 Auth 用户（含密码哈希）——所有用户需重新注册。

## 9. 防止把 Staging 配置用于 Production（强制检查清单）

- [ ] `NEXT_PUBLIC_SUPABASE_URL` 域名中的 project ref **不是** `iynvbfsrvffhqdaymzib`（Staging ref）。
- [ ] Dashboard 中新项目 URL 与 Staging 项目 URL 并排打开核对，ref 逐字符不同。
- [ ] Vercel 环境变量按 Environment（Production/Preview）分别设置，Production 值不复制自 Preview/本地 `.env.local`。
- [ ] `supabase link` 后 `supabase migration list` 为空（Staging 不为空）——链错项目时此项必失败。
- [ ] 新项目的 Auth 回调 URL（Site URL / Redirect URLs）配置为生产域名，不从 Staging 复制。
- [ ] Creem/Yaolipay webhook URL 若区分环境，确认 Production 用生产回调而非 Staging URL。
- [ ] 本地 `.env.local` / `.env.production` 中任何指向 `iynvbfsrvffhqdaymzib` 的值不得进入 Production 环境。

## 10. 失败时停止与回滚策略

- `db push` 任一 migration 失败 → 停止，记录 CLI 完整输出，不做手工 SQL 修补；修本地 migration 文件后重新 dry-run（已应用的不动，只补 pending）。
- 验收 SQL 任一项不符 → 停止，不进入环境变量配置。
- 新项目整体失败且无法短期修复 → 删除/搁置该项目即可（全新项目，无数据损失），Vercel 环境变量改回前不部署。
- **回滚红线**：Production Turso 任何时刻不可写；Vercel 上旧的 Supabase 变量在切换验证成功前不删除（改名保留）。

## 11. 没有新 Production Supabase 时的功能状态

| 功能 | 状态 |
|---|---|
| 登录/注册/Auth | 不可用（Auth 无后端） |
| profiles / orders / 订阅配额 | 不可用 |
| identity_map / 数据恢复申请与审核 | 不可用 |
| 支付（Creem/Yaolipay 回调落库） | 不可用 |
| 匿名审计（guest 模式） | 部分可用（Turso 独立） |
| MCP 只读工具 | 部分可用（视鉴权路径） |

## 12. 停止条件

本手册执行完毕 = Production Supabase 就绪。此后另行授权：数据恢复（B 级候选导入）、Vercel 切换、域名验证。**Staging 全部成功不构成进入 Production 的授权。**

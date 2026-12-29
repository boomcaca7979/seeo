-- ===== 0021_membership_rpc_security.sql =====
-- R36 / R36.1 — 会员权益 RPC 安全修复与支付数据库准备（forward-only）
--
-- 背景（R35 生产只读审计 + R36.1 安全复核）：
--   1. public.extend_membership / public.recompute_membership_after_refund 虽为 SECURITY DEFINER，
--      但默认权限 + 0009/0015 仅 revoke anon/authenticated，PUBLIC 仍持有 EXECUTE
--      （proacl = {=X/postgres,...}）。任何持有 anon key 的请求都能经 PostgREST 调用，
--      直接给自己开 Pro 或重算他人权益。
--   2. 代码已调用 public.set_membership_period，但仓库与生产库从未定义该函数：
--      Creem 订阅首付/续费会在会员 RPC 处失败（订单 paid、权益未开通）。
--
-- 本迁移做四件事：
--   A. 收紧两个既有函数的 EXECUTE：PUBLIC / anon / authenticated 全部收回，仅 service_role。
--   B. 新增 set_membership_period(uuid, text, timestamptz, text)：按真实已付款 Creem 订单
--      设置/续期会员周期；完整校验订单真实性、退款状态、金额/币种前提；幂等、不可降级、
--      不可缩短、不可改永久授权。
--   C. 修复 recompute_membership_after_refund：按“退款后仍有效的最高套餐”确定 plan，
--      并只用该套餐的有效订单计算到期时间（Lite 订单不得延长 Pro 期限；Pro 全部退款后
--      正确恢复仍有效的 Lite；Lite 全部退款后无有效订单则回到 free/expired/NULL）。
--   D. 给既有 extend_membership / recompute_membership_after_refund 补充输入校验、
--      退款状态规则与永久授权保护（Owner 的 active + current_period_end IS NULL 权益
--      不得被支付/退款事件改写）。
--
-- 退款状态规则（orders.refund_status ∈ {NULL, 'pending', 'succeeded', 'failed'}）：
--   - NULL / 'failed' : 订单仍是有效已付权益，可作为开通、续期与退款重算的依据。
--   - 'pending'       : 退款处理中 → fail-closed：set_membership_period 拒绝（ORDER_REFUND_PENDING），
--                       recompute 也不将其计入有效订单（避免退款落定前继续把权益算进去，
--                       也避免把待退款订单再次延长）。
--   - 'succeeded'     : 已退款 → set_membership_period 拒绝（ORDER_REFUNDED），
--                       recompute 不计入有效订单。
--   - 不能只看 payment_status：异常/并发窗口可能出现 payment_status='paid' 而
--     refund_status='pending'/'succeeded'，必须显式校验 refund_status。
--   - 金额与币种：orders.amount / orders.currency 只能由服务端 admin 写入，Webhook 已在
--     completeOrder 前用签名事件校验金额（分）与币种；数据库层再校验 amount > 0、
--     currency='USD'（Creem 唯一结算币种），不接受任何客户端传入金额/币种。
--
-- 幂等与并发：
--   - 同一 Webhook 事件重复：creem_webhook_events 主键去重；即便绕过账本再次进入本函数，
--     同一订单/同一 period_end 调用结果不变（greatest 不延长）。
--   - 同一订单不同周期事件/乱序旧事件：新到期时间取 greatest(当前未过期到期时间, p_period_end)，
--     旧事件不会缩短、不会重复延长；订单自身 period_end 同样只增不减（greatest）。
--   - 已退款/退款中的订单再次收到付款成功事件：直接拒绝，不能恢复已撤销权益。
--   - 支付成功与退款并发：统一锁序——set_membership_period / extend_membership /
--     recompute_membership_after_refund 均先锁 public.profiles（FOR UPDATE），
--     set_membership_period 再锁 public.orders（FOR UPDATE）。
--     退款落库（handleRefundSuccess）在独立事务中先 UPDATE orders 置 refunded 并提交，
--     随后 recompute 事务只锁 profiles；不存在「持有 orders 锁再等待 profiles 锁」的事务，
--     因此不会死锁。并发顺序：
--       set 先持锁 → 退款 UPDATE 等待 set 提交 → 退款提交后 recompute 依据 refunded 重算；
--       退款先提交 → set 读取到 refund_status='succeeded' 直接拒绝。
--
-- 安全约定：
--   - 三个函数全部 SECURITY DEFINER + 固定 search_path = pg_catalog, pg_temp，
--     所有业务对象显式 public.* 限定（pg_temp 放在 pg_catalog 之后，避免临时对象劫持）。
--   - 业务调用方只有服务端 admin client（SUPABASE_SERVICE_ROLE_KEY，service_role）。
--   - 不修改默认权限（ALTER DEFAULT PRIVILEGES 会影响其他函数）；Supabase 默认会给
--     postgres 新建函数授予 anon/authenticated EXECUTE（实测 defaclacl 含 anon/authenticated），
--     因此每个新 SECURITY DEFINER 函数都必须显式 revoke（本文件末尾已做），并由测试守卫。
--
-- 幂等：create or replace + revoke/grant，可重复执行。
-- 回滚（仅在代码同步回滚时；绝不可恢复 PUBLIC/anon/authenticated 授权）：
--   drop function if exists public.set_membership_period(uuid, text, timestamptz, text);
--   -- 如确需旧函数体：从 0015（extend_membership）/ 0009（recompute_membership_after_refund）
--   -- 复制定义后 create or replace，但必须保留本文件的 REVOKE/GRANT 语句。
--   -- 不要 DROP 既有函数，避免依赖对象失效。

-- ============ 1. extend_membership：收紧权限 + 输入校验 + 永久授权保护 ============
-- 调用路径审计（R36.1）：仅 service_role 服务端可执行。
--   - src/lib/orders/service.ts completeOrder 的非订阅/历史回退分支（订单已服务端置 paid、
--     金额已校验、plan/periodDays 均来自服务端配置，不接受客户端输入）。
--   - 旧 retryMembershipActivation 已无调用方，R36.1 已移除该导出函数。
create or replace function public.extend_membership(
  p_user_id uuid,
  p_plan text,
  p_period_days integer
) returns timestamptz
language plpgsql
security definer set search_path = pg_catalog, pg_temp
as $$
declare
  v_current_plan text;
  v_subscription_status text;
  v_current_period_end timestamptz;
  v_new_period_end timestamptz;
  v_effective_plan text;
  v_current_rank integer;
  v_target_rank integer;
begin
  if p_user_id is null then
    raise exception 'INVALID_USER_ID: p_user_id is required';
  end if;
  if p_plan is null or p_plan not in ('lite', 'pro') then
    raise exception 'INVALID_PLAN: only lite/pro membership plans are allowed';
  end if;
  if p_period_days is null or p_period_days <= 0 then
    raise exception 'INVALID_PERIOD_DAYS: p_period_days must be positive';
  end if;

  -- 读取当前状态，加行锁串行化并发续费
  select plan, subscription_status, current_period_end
    into v_current_plan, v_subscription_status, v_current_period_end
  from public.profiles
  where id = p_user_id
  for update;

  if not found then
    raise exception 'USER_NOT_FOUND: profile does not exist';
  end if;

  -- 永久/内部授权（active/trialing 且无到期时间，如 Owner Pro）不可被支付事件改写
  if v_subscription_status in ('active', 'trialing') and v_current_period_end is null then
    raise exception 'MEMBERSHIP_PERMANENT_IMMUTABLE: permanent entitlement is not changed by payment events';
  end if;

  -- 计算当前有效套餐（与 JS isSubscriptionActive 一致）：
  --   status 为 active/trialing 且未过期 → 有效；否则视为 free（允许重新购买）
  if v_subscription_status in ('active', 'trialing')
     and (v_current_period_end is null or v_current_period_end > now()) then
    v_effective_plan := coalesce(v_current_plan, 'free');
  else
    v_effective_plan := 'free';
  end if;

  v_current_rank := case v_effective_plan
    when 'pro' then 2 when 'lite' then 1 else 0 end;
  v_target_rank := case p_plan
    when 'pro' then 2 when 'lite' then 1 else 0 end;

  -- 降级保护：目标套餐等级低于当前有效套餐 → 拒绝
  if v_target_rank < v_current_rank then
    raise exception 'PLAN_DOWNGRADE_NOT_ALLOWED: current effective plan %, target plan %',
      v_effective_plan, p_plan;
  end if;

  -- current_period_end IS NULL → now() + period_days
  -- 已过期 → now() + period_days；未过期 → current_period_end + period_days
  v_new_period_end := greatest(coalesce(v_current_period_end, now()), now())
    + make_interval(days => p_period_days);

  update public.profiles
  set
    plan = p_plan,
    subscription_status = 'active',
    current_period_end = v_new_period_end
  where id = p_user_id;

  return v_new_period_end;
end;
$$;

-- ============ 2. recompute_membership_after_refund：收紧权限 + 永久授权保护 + 按套餐分算期限 ============
create or replace function public.recompute_membership_after_refund(
  p_user_id uuid
) returns text
language plpgsql
security definer set search_path = pg_catalog, pg_temp
as $$
declare
  v_current_plan text;
  v_current_status text;
  v_current_period_end timestamptz;
  v_pro_period_end timestamptz := null;
  v_lite_period_end timestamptz := null;
  v_plan text := 'free';
  v_subscription_status text := 'expired';
  v_period_end timestamptz := null;
begin
  if p_user_id is null then
    raise exception 'INVALID_USER_ID: p_user_id is required';
  end if;

  -- 锁定 profile 行，串行化与 extend_membership / set_membership_period 的并发
  select plan, subscription_status, current_period_end
    into v_current_plan, v_current_status, v_current_period_end
  from public.profiles
  where id = p_user_id
  for update;

  if not found then
    raise exception 'USER_NOT_FOUND: profile does not exist';
  end if;

  -- 永久/内部授权不参与“按订单重算”，退款事件不得抹掉 Owner Pro
  if v_current_status in ('active', 'trialing') and v_current_period_end is null then
    return coalesce(v_current_plan, 'pro');
  end if;

  -- 有效订单判定（与 set_membership_period 完全一致）：
  --   plan 为 lite/pro；payment_status = 'paid'；
  --   refund_status 为 NULL 或 'failed'（pending 退款中 / succeeded 已退款均不计入）；
  --   period_end > now()。
  -- 先确定退款后仍有效的最高套餐（pro > lite），再只用该套餐的订单计算到期时间。
  select max(o.period_end)
    into v_pro_period_end
  from public.orders o
  where o.user_id = p_user_id
    and o.plan = 'pro'
    and o.payment_status = 'paid'
    and (o.refund_status is null or o.refund_status = 'failed')
    and o.period_end > now();

  if v_pro_period_end is not null then
    v_plan := 'pro';
    v_subscription_status := 'active';
    v_period_end := v_pro_period_end;
  else
    select max(o.period_end)
      into v_lite_period_end
    from public.orders o
    where o.user_id = p_user_id
      and o.plan = 'lite'
      and o.payment_status = 'paid'
      and (o.refund_status is null or o.refund_status = 'failed')
      and o.period_end > now();

    if v_lite_period_end is not null then
      v_plan := 'lite';
      v_subscription_status := 'active';
      v_period_end := v_lite_period_end;
    else
      v_plan := 'free';
      v_subscription_status := 'expired';
      v_period_end := null;
    end if;
  end if;

  update public.profiles
  set
    plan = v_plan,
    subscription_status = v_subscription_status,
    current_period_end = v_period_end
  where id = p_user_id;

  return v_plan;
end;
$$;

-- ============ 3. set_membership_period：按真实已付款订单设置/续期会员周期 ============
-- 契约（与 src/lib/orders/service.ts 的 completeOrder / syncSubscriptionPeriod 对齐）：
--   p_user_id      目标 Auth User ID（必须与订单 user_id 一致）
--   p_plan         仅 lite / pro；必须与订单 plan 一致
--   p_period_end   渠道返回的当前订阅周期结束时间（必须晚于 now()）
--   p_out_trade_no 本地已存在、payment_channel='creem'、payment_status='paid'、
--                  refund_status 非 pending/succeeded 的订单号（唯一）
--
-- 语义：
--   - 只允许 service_role 调用；订单必须已由签名 Webhook 校验金额/币种、经条件 UPDATE 确认 paid。
--   - 目标套餐低于当前有效套餐 → 抛 PLAN_DOWNGRADE_NOT_ALLOWED（与 extend 一致）。
--   - 新到期时间 = greatest(当前到期时间, p_period_end)：重复/乱序事件不会缩短或重复延长。
--   - 同一函数的 orders 更新：订单 period_end 取 greatest(旧值, p_period_end)，与 profiles 同事务原子写入。
--   - 永久授权（active/trialing 且 current_period_end IS NULL）→ 抛 MEMBERSHIP_PERMANENT_IMMUTABLE。
--   - 锁序：profiles FOR UPDATE → orders FOR UPDATE（与退款/重算路径一致，见文件头）。
create or replace function public.set_membership_period(
  p_user_id uuid,
  p_plan text,
  p_period_end timestamptz,
  p_out_trade_no text
) returns timestamptz
language plpgsql
security definer set search_path = pg_catalog, pg_temp
as $$
declare
  v_current_plan text;
  v_subscription_status text;
  v_current_period_end timestamptz;
  v_new_period_end timestamptz;
  v_effective_plan text;
  v_current_rank integer;
  v_target_rank integer;
  v_order_user_id uuid;
  v_order_plan text;
  v_order_status text;
  v_order_channel text;
  v_order_refund_status text;
  v_order_amount numeric(10,2);
  v_order_currency text;
  v_order_period_end timestamptz;
begin
  if p_user_id is null then
    raise exception 'INVALID_USER_ID: p_user_id is required';
  end if;
  if p_out_trade_no is null or btrim(p_out_trade_no) = '' then
    raise exception 'INVALID_ORDER_REFERENCE: p_out_trade_no is required';
  end if;
  if p_plan is null or p_plan not in ('lite', 'pro') then
    raise exception 'INVALID_PLAN: only lite/pro membership plans are allowed';
  end if;
  if p_period_end is null or p_period_end <= now() then
    raise exception 'INVALID_PERIOD_END: period end must be in the future';
  end if;

  -- 锁序：先 profile（与 extend/recompute 一致），再订单行
  select plan, subscription_status, current_period_end
    into v_current_plan, v_subscription_status, v_current_period_end
  from public.profiles
  where id = p_user_id
  for update;

  if not found then
    raise exception 'USER_NOT_FOUND: profile does not exist';
  end if;

  -- 订单真实性（行锁串行化与退款状态更新的并发；out_trade_no 唯一）
  select o.user_id, o.plan, o.payment_status, o.payment_channel,
         o.refund_status, o.amount, o.currency, o.period_end
    into v_order_user_id, v_order_plan, v_order_status, v_order_channel,
         v_order_refund_status, v_order_amount, v_order_currency, v_order_period_end
  from public.orders o
  where o.out_trade_no = p_out_trade_no
  for update;

  if not found then
    raise exception 'ORDER_NOT_FOUND: order % does not exist', p_out_trade_no;
  end if;
  if v_order_user_id is distinct from p_user_id then
    raise exception 'ORDER_USER_MISMATCH: order % does not belong to target user', p_out_trade_no;
  end if;
  if v_order_plan is distinct from p_plan then
    raise exception 'ORDER_PLAN_MISMATCH: order % plan % does not match %', p_out_trade_no, v_order_plan, p_plan;
  end if;
  if v_order_channel is distinct from 'creem' then
    raise exception 'ORDER_CHANNEL_NOT_CREEM: order % is not a Creem order', p_out_trade_no;
  end if;

  -- 退款状态必须独立校验（不能只看 payment_status='paid'）
  if v_order_refund_status = 'succeeded' then
    raise exception 'ORDER_REFUNDED: order % has a succeeded refund', p_out_trade_no;
  end if;
  if v_order_refund_status = 'pending' then
    raise exception 'ORDER_REFUND_PENDING: order % has a refund in progress', p_out_trade_no;
  end if;

  if v_order_status is distinct from 'paid' then
    raise exception 'ORDER_NOT_PAID: order % payment_status is %', p_out_trade_no, v_order_status;
  end if;
  if v_order_amount is null or v_order_amount <= 0 then
    raise exception 'ORDER_AMOUNT_INVALID: order % amount is invalid', p_out_trade_no;
  end if;
  if upper(coalesce(v_order_currency, '')) <> 'USD' then
    raise exception 'ORDER_CURRENCY_INVALID: order % currency % is not USD', p_out_trade_no, v_order_currency;
  end if;

  -- 永久/内部授权（如 Owner Pro）不可被支付事件改写为有到期时间的订阅
  if v_subscription_status in ('active', 'trialing') and v_current_period_end is null then
    raise exception 'MEMBERSHIP_PERMANENT_IMMUTABLE: permanent entitlement is not changed by payment events';
  end if;

  -- 当前有效套餐
  if v_subscription_status in ('active', 'trialing')
     and (v_current_period_end is null or v_current_period_end > now()) then
    v_effective_plan := coalesce(v_current_plan, 'free');
  else
    v_effective_plan := 'free';
  end if;

  v_current_rank := case v_effective_plan
    when 'pro' then 2 when 'lite' then 1 else 0 end;
  v_target_rank := case p_plan
    when 'pro' then 2 when 'lite' then 1 else 0 end;

  if v_target_rank < v_current_rank then
    raise exception 'PLAN_DOWNGRADE_NOT_ALLOWED: current effective plan %, target plan %',
      v_effective_plan, p_plan;
  end if;

  -- greatest：重复事件/乱序旧周期不缩短、不重复延长
  v_new_period_end := greatest(coalesce(v_current_period_end, p_period_end), p_period_end);

  update public.profiles
  set
    plan = p_plan,
    subscription_status = 'active',
    current_period_end = v_new_period_end
  where id = p_user_id;

  -- 订单自身 period_end 同事务原子推进（只增不减）；退款重算依赖订单 period_end
  update public.orders
  set period_end = greatest(coalesce(v_order_period_end, p_period_end), p_period_end)
  where out_trade_no = p_out_trade_no;

  return v_new_period_end;
end;
$$;

-- ============ 权限：仅可信服务端角色可执行（显式撤销 PUBLIC/anon/authenticated） ============
revoke execute on function public.extend_membership(uuid, text, integer)
  from public, anon, authenticated;
grant execute on function public.extend_membership(uuid, text, integer)
  to service_role;

revoke execute on function public.recompute_membership_after_refund(uuid)
  from public, anon, authenticated;
grant execute on function public.recompute_membership_after_refund(uuid)
  to service_role;

revoke execute on function public.set_membership_period(uuid, text, timestamptz, text)
  from public, anon, authenticated;
grant execute on function public.set_membership_period(uuid, text, timestamptz, text)
  to service_role;

comment on function public.set_membership_period(uuid, text, timestamptz, text) is
  'R36.1: set/extend membership period from a verified paid Creem order (service_role only; rejects refunded/refund-pending orders; greatest period end; atomic order period_end; no downgrade; permanent grants immutable).';

-- 让 PostgREST 立即感知新函数与权限变更（否则新 RPC 可能要等 schema cache 刷新）
notify pgrst, 'reload schema';

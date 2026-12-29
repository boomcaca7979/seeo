-- ===== R36.1 会员权益 RPC 安全测试（PostgreSQL / Supabase） =====
-- 用途：在已应用 0021_membership_rpc_security.sql 的非生产 PostgreSQL 环境
--       （先本地/临时库，生产须另行授权）验证：
--       - 函数定义/唯一重载/ACL/固定 search_path；普通角色不可执行；仅 service_role 可执行
--       - set_membership_period：订单真实性、用户/套餐/渠道/支付状态、退款状态
--         （succeeded / pending 均拒绝）、金额/币种前提、幂等/乱序、降级保护、永久授权保护
--       - recompute_membership_after_refund：Pro/Lite 混合期限不混算、Pro 退款恢复 Lite、
--         Lite 退款不保留无权权益、待退款订单不计入、重复重算幂等、永久授权不变
--       - extend_membership：校验、幂等累加、永久授权保护
--
-- 运行方式（整文件在单事务内执行并回滚，不写入真实业务数据）：
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f supabase/tests/0021_membership_rpc_security.sql
--   或在 SQL Editor 中整段执行（文件自带 begin; ... rollback;）。
--
-- 注意：
--   - 测试只创建临时 auth.users/profiles/orders 行，结尾 ROLLBACK，不会改动生产现有用户；
--   - 不触碰 boomcaca666@gmail.com（用合成用户 44444444-... 模拟永久 Pro）；
--   - 并发（两会话同时支付/退款）无法在单事务脚本中真实并发执行，锁序由迁移中的
--     FOR UPDATE 顺序与生产维护窗口验证保证，本文件只验证单事务串行语义。
--   - 任一断言失败会 raise exception，事务不会提交。

begin;

-- ---------------------------------------------------------------------------
-- 1) 权限矩阵 + 定义：has_function_privilege + ACL 展开 + search_path/owner
-- ---------------------------------------------------------------------------
do $$
declare
  v_fns_to_check text[] := array[
    'public.extend_membership(uuid,text,integer)',
    'public.recompute_membership_after_refund(uuid)',
    'public.set_membership_period(uuid,text,timestamptz,text)'
  ];
  v_fn text;
  v_count integer;
  v_oid oid;
begin
  foreach v_fn in array v_fns_to_check loop
    -- 每个函数只允许一个重载（不能有遗留/绕过版本）
    select count(*) into v_count
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and p.proname = split_part(split_part(v_fn, '(', 1), '.', 2);
    if v_count <> 1 then
      raise exception 'FAIL: % has % overloads (expected 1)', v_fn, v_count;
    end if;

    v_oid := v_fn::regprocedure::oid;

    if has_function_privilege('anon', v_oid, 'execute') then
      raise exception 'FAIL: anon can execute %', v_fn;
    end if;
    if has_function_privilege('authenticated', v_oid, 'execute') then
      raise exception 'FAIL: authenticated can execute %', v_fn;
    end if;
    if not has_function_privilege('service_role', v_oid, 'execute') then
      raise exception 'FAIL: service_role cannot execute %', v_fn;
    end if;
    if has_function_privilege('postgres', v_oid, 'execute') is not true then
      raise exception 'FAIL: postgres/owner lost execute on %', v_fn;
    end if;

    -- ACL 里不能出现 PUBLIC(grantee=0) / anon / authenticated 的 EXECUTE
    if exists (
      select 1
      from pg_proc p,
           aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) g
      where p.oid = v_oid
        and g.privilege_type = 'EXECUTE'
        and (
          g.grantee = 0
          or g.grantee = 'anon'::regrole::oid
          or g.grantee = 'authenticated'::regrole::oid
        )
    ) then
      raise exception 'FAIL: ACL still grants EXECUTE to PUBLIC/anon/authenticated on %', v_fn;
    end if;

    -- SECURITY DEFINER + 固定安全 search_path（pg_catalog 优先，不含 public）+ postgres owner
    if not exists (
      select 1
      from pg_proc p
      join pg_namespace n on n.oid = p.pronamespace
      where p.oid = v_oid
        and n.nspname = 'public'
        and p.prosecdef
        and pg_get_userbyid(p.proowner) = 'postgres'
        and exists (
          select 1
          from unnest(coalesce(p.proconfig, array[]::text[])) as cfg
          where cfg like 'search_path=%'
            and cfg like '%pg_catalog%'
            and cfg not like '%public%'
        )
    ) then
      raise exception 'FAIL: % must be SECURITY DEFINER with fixed search_path=pg_catalog, pg_temp and owned by postgres', v_fn;
    end if;
  end loop;

  -- 普通角色不得在 public schema 创建对象（防止 search_path 对象劫持）
  if has_schema_privilege('anon', 'public', 'create') then
    raise exception 'FAIL: anon has CREATE on public schema';
  end if;
  if has_schema_privilege('authenticated', 'public', 'create') then
    raise exception 'FAIL: authenticated has CREATE on public schema';
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- 2) 测试数据（全部为合成用户；事务结束 ROLLBACK）
-- ---------------------------------------------------------------------------
insert into auth.users (id, email) values
  ('11111111-1111-1111-1111-111111111111', 'r36-u1@example.invalid'),
  ('22222222-2222-2222-2222-222222222222', 'r36-u2@example.invalid'),
  ('33333333-3333-3333-3333-333333333333', 'r36-u3@example.invalid'),
  ('44444444-4444-4444-4444-444444444444', 'r36-permanent@example.invalid'),
  ('55555555-5555-5555-5555-555555555555', 'r36-refund@example.invalid'),
  ('66666666-6666-6666-6666-666666666666', 'r36-refundpending@example.invalid'),
  ('77777777-7777-7777-7777-777777777777', 'r36-extend@example.invalid')
on conflict (id) do nothing;

update public.profiles
set plan = 'free', subscription_status = 'inactive', current_period_end = null
where id in (
  '11111111-1111-1111-1111-111111111111',
  '22222222-2222-2222-2222-222222222222',
  '33333333-3333-3333-3333-333333333333',
  '55555555-5555-5555-5555-555555555555',
  '66666666-6666-6666-6666-666666666666',
  '77777777-7777-7777-7777-777777777777'
);

-- 永久授权测试档案（模拟 Owner：active Pro + NULL 到期时间）
update public.profiles
set plan = 'pro', subscription_status = 'active', current_period_end = null
where id = '44444444-4444-4444-4444-444444444444';

-- ---------------------------------------------------------------------------
-- 3) set_membership_period：输入校验 + 订单真实性 + 退款状态 + 幂等/升级/降级/永久授权
-- ---------------------------------------------------------------------------
do $$
declare
  v_u1 uuid := '11111111-1111-1111-1111-111111111111';
  v_u2 uuid := '22222222-2222-2222-2222-222222222222';
  v_u4 uuid := '44444444-4444-4444-4444-444444444444';
  v_end1 timestamptz := now() + interval '30 days';
  v_end2 timestamptz := now() + interval '60 days';
  v_end3 timestamptz := now() + interval '90 days';
  v_end4 timestamptz := now() + interval '120 days';
  v_old timestamptz := now() + interval '10 days';
  v_ret timestamptz;
  v_plan text;
  v_status text;
  v_period_end timestamptz;
  v_order_end timestamptz;
begin
  -- 3.1 无效套餐（在订单校验前拒绝）
  begin
    perform public.set_membership_period(v_u1, 'custom', v_end1, 'R36-ORDER-LITE-U1');
    raise exception 'FAIL: invalid plan should be rejected';
  exception when raise_exception then
    if sqlerrm not like 'INVALID_PLAN%' then raise; end if;
  end;

  -- 3.2 无效用户
  begin
    perform public.set_membership_period(
      '99999999-9999-9999-9999-999999999999', 'lite', v_end1, 'R36-ANY'
    );
    raise exception 'FAIL: unknown user should be rejected';
  exception when raise_exception then
    if sqlerrm not like 'USER_NOT_FOUND%' then raise; end if;
  end;

  -- 3.3 过去/空周期
  begin
    perform public.set_membership_period(v_u1, 'lite', now() - interval '1 second', 'R36-ORDER-LITE-U1');
    raise exception 'FAIL: past period_end should be rejected';
  exception when raise_exception then
    if sqlerrm not like 'INVALID_PERIOD_END%' then raise; end if;
  end;

  -- 3.4 未付款 / 失败 / 非 Creem / 币种错误 订单不能开通
  -- （ORDER_AMOUNT_INVALID 由函数层防御；orders_amount_check 已在表层禁止 amount <= 0 写入）
  insert into public.orders (
    user_id, out_trade_no, plan, amount, currency, payment_channel, payment_status, period_type
  ) values
    (v_u2, 'R36-ORDER-LITE-U2-PENDING', 'lite', 1.49, 'USD', 'creem', 'pending', '30d'),
    (v_u2, 'R36-ORDER-LITE-U2-FAILED', 'lite', 1.49, 'USD', 'creem', 'failed', '30d'),
    (v_u2, 'R36-ORDER-LITE-U2-ALIPAY', 'lite', 1.49, 'USD', 'alipay', 'paid', '30d'),
    (v_u2, 'R36-ORDER-LITE-U2-CURRENCY', 'lite', 1.49, 'CNY', 'creem', 'paid', '30d');

  begin
    perform public.set_membership_period(v_u2, 'lite', v_end1, 'R36-ORDER-LITE-U2-PENDING');
    raise exception 'FAIL: pending order should be rejected';
  exception when raise_exception then
    if sqlerrm not like 'ORDER_NOT_PAID%' then raise; end if;
  end;

  begin
    perform public.set_membership_period(v_u2, 'lite', v_end1, 'R36-ORDER-LITE-U2-FAILED');
    raise exception 'FAIL: failed order should be rejected';
  exception when raise_exception then
    if sqlerrm not like 'ORDER_NOT_PAID%' then raise; end if;
  end;

  begin
    perform public.set_membership_period(v_u2, 'lite', v_end1, 'R36-ORDER-LITE-U2-ALIPAY');
    raise exception 'FAIL: non-Creem order should be rejected';
  exception when raise_exception then
    if sqlerrm not like 'ORDER_CHANNEL_NOT_CREEM%' then raise; end if;
  end;

  begin
    perform public.set_membership_period(v_u2, 'lite', v_end1, 'R36-ORDER-LITE-U2-CURRENCY');
    raise exception 'FAIL: non-USD Creem order should be rejected';
  exception when raise_exception then
    if sqlerrm not like 'ORDER_CURRENCY_INVALID%' then raise; end if;
  end;

  select plan, subscription_status, current_period_end
    into v_plan, v_status, v_period_end
  from public.profiles where id = v_u2;
  if v_plan <> 'free' or v_status <> 'inactive' or v_period_end is not null then
    raise exception 'FAIL: rejected orders changed profile (plan=%, status=%, end=%)',
      v_plan, v_status, v_period_end;
  end if;

  -- 3.5 退款状态独立校验（payment_status='paid' 但已退款/退款中必须拒绝）
  insert into public.orders (
    user_id, out_trade_no, plan, amount, currency, payment_channel, payment_status,
    refund_status, period_type, period_end
  ) values
    (v_u1, 'R36-ORDER-LITE-U1-REFUNDED', 'lite', 1.49, 'USD', 'creem', 'paid',
     'succeeded', '30d', now() + interval '30 days'),
    (v_u1, 'R36-ORDER-LITE-U1-REFUNDPENDING', 'lite', 1.49, 'USD', 'creem', 'paid',
     'pending', '30d', now() + interval '30 days'),
    (v_u1, 'R36-ORDER-LITE-U1-REFUNDEDSTATE', 'lite', 1.49, 'USD', 'creem', 'refunded',
     'succeeded', '30d', now() + interval '30 days');

  begin
    perform public.set_membership_period(v_u1, 'lite', v_end1, 'R36-ORDER-LITE-U1-REFUNDED');
    raise exception 'FAIL: succeeded refund order (payment still paid) should be rejected';
  exception when raise_exception then
    if sqlerrm not like 'ORDER_REFUNDED%' then raise; end if;
  end;

  begin
    perform public.set_membership_period(v_u1, 'lite', v_end1, 'R36-ORDER-LITE-U1-REFUNDEDSTATE');
    raise exception 'FAIL: refunded order should be rejected';
  exception when raise_exception then
    if sqlerrm not like 'ORDER_REFUNDED%' then raise; end if;
  end;

  begin
    perform public.set_membership_period(v_u1, 'lite', v_end1, 'R36-ORDER-LITE-U1-REFUNDPENDING');
    raise exception 'FAIL: refund-pending order should be rejected';
  exception when raise_exception then
    if sqlerrm not like 'ORDER_REFUND_PENDING%' then raise; end if;
  end;

  -- 3.6 refund_status='failed'（退款未成功）仍可作为有效付款订单
  insert into public.orders (
    user_id, out_trade_no, plan, amount, currency, payment_channel, payment_status,
    refund_status, period_type, period_end
  ) values (
    v_u2, 'R36-ORDER-LITE-U2-REFUNDFAILED', 'lite', 1.49, 'USD', 'creem', 'paid',
    'failed', '30d', now() + interval '45 days'
  );
  v_ret := public.set_membership_period(v_u2, 'lite', v_end1, 'R36-ORDER-LITE-U2-REFUNDFAILED');
  if v_ret <> v_end1 then
    raise exception 'FAIL: refund-failed order should still grant entitlement (% vs %)', v_ret, v_end1;
  end if;

  -- 3.7 订单不存在
  begin
    perform public.set_membership_period(v_u1, 'lite', v_end1, 'R36-NO-SUCH-ORDER');
    raise exception 'FAIL: missing order should be rejected';
  exception when raise_exception then
    if sqlerrm not like 'ORDER_NOT_FOUND%' then raise; end if;
  end;

  -- 3.8 正常首付：Creem 已支付 Lite 订单
  insert into public.orders (
    user_id, out_trade_no, plan, amount, currency, payment_channel, payment_status, period_type
  ) values (
    v_u1, 'R36-ORDER-LITE-U1', 'lite', 1.49, 'USD', 'creem', 'paid', '30d'
  );

  -- 用户不匹配（拿 u1 的订单开 u2）
  begin
    perform public.set_membership_period(v_u2, 'lite', v_end1, 'R36-ORDER-LITE-U1');
    raise exception 'FAIL: order/user mismatch should be rejected';
  exception when raise_exception then
    if sqlerrm not like 'ORDER_USER_MISMATCH%' then raise; end if;
  end;

  -- 套餐不匹配（订单 lite，传 pro）
  begin
    perform public.set_membership_period(v_u1, 'pro', v_end1, 'R36-ORDER-LITE-U1');
    raise exception 'FAIL: order/plan mismatch should be rejected';
  exception when raise_exception then
    if sqlerrm not like 'ORDER_PLAN_MISMATCH%' then raise; end if;
  end;

  v_ret := public.set_membership_period(v_u1, 'lite', v_end1, 'R36-ORDER-LITE-U1');
  if v_ret <> v_end1 then
    raise exception 'FAIL: initial period end mismatch (% vs %)', v_ret, v_end1;
  end if;
  select plan, subscription_status, current_period_end
    into v_plan, v_status, v_period_end
  from public.profiles where id = v_u1;
  if v_plan <> 'lite' or v_status <> 'active' or v_period_end <> v_end1 then
    raise exception 'FAIL: lite first payment not applied (plan=%, status=%, end=%)',
      v_plan, v_status, v_period_end;
  end if;
  select period_end into v_order_end from public.orders where out_trade_no = 'R36-ORDER-LITE-U1';
  if v_order_end <> v_end1 then
    raise exception 'FAIL: order period_end not atomically advanced (%)', v_order_end;
  end if;

  -- 3.9 重复同一事件/同一周期：幂等（不延长）
  v_ret := public.set_membership_period(v_u1, 'lite', v_end1, 'R36-ORDER-LITE-U1');
  if v_ret <> v_end1 then
    raise exception 'FAIL: duplicate event changed period end (% vs %)', v_ret, v_end1;
  end if;

  -- 3.10 乱序旧周期：不可缩短，订单 period_end 也不被缩短
  v_ret := public.set_membership_period(v_u1, 'lite', v_old, 'R36-ORDER-LITE-U1');
  if v_ret <> v_end1 then
    raise exception 'FAIL: older period shortened membership (% vs %)', v_ret, v_end1;
  end if;
  select period_end into v_order_end from public.orders where out_trade_no = 'R36-ORDER-LITE-U1';
  if v_order_end <> v_end1 then
    raise exception 'FAIL: older event shortened order period_end (%)', v_order_end;
  end if;

  -- 3.11 同一订单续费新周期：延长到新周期（订单/profile 同步）
  v_ret := public.set_membership_period(v_u1, 'lite', v_end2, 'R36-ORDER-LITE-U1');
  if v_ret <> v_end2 then
    raise exception 'FAIL: renewal did not advance period (% vs %)', v_ret, v_end2;
  end if;
  select period_end into v_order_end from public.orders where out_trade_no = 'R36-ORDER-LITE-U1';
  if v_order_end <> v_end2 then
    raise exception 'FAIL: renewal did not advance order period_end (%)', v_order_end;
  end if;

  -- 3.11b 新周期之后旧事件晚到：回退拒绝（不缩短）
  v_ret := public.set_membership_period(v_u1, 'lite', v_end1, 'R36-ORDER-LITE-U1');
  if v_ret <> v_end2 then
    raise exception 'FAIL: stale event after renewal shortened membership (% vs %)', v_ret, v_end2;
  end if;

  -- 3.12 升级 Pro + 降级保护
  insert into public.orders (
    user_id, out_trade_no, plan, amount, currency, payment_channel, payment_status, period_type
  ) values (
    v_u1, 'R36-ORDER-PRO-U1', 'pro', 4.49, 'USD', 'creem', 'paid', '30d'
  );
  v_ret := public.set_membership_period(v_u1, 'pro', v_end3, 'R36-ORDER-PRO-U1');
  if v_ret <> v_end3 then
    raise exception 'FAIL: upgrade period mismatch (% vs %)', v_ret, v_end3;
  end if;
  select plan, subscription_status, current_period_end
    into v_plan, v_status, v_period_end
  from public.profiles where id = v_u1;
  if v_plan <> 'pro' or v_status <> 'active' or v_period_end <> v_end3 then
    raise exception 'FAIL: upgrade to pro not applied';
  end if;

  begin
    perform public.set_membership_period(v_u1, 'lite', v_end4, 'R36-ORDER-LITE-U1');
    raise exception 'FAIL: downgrade should be rejected';
  exception when raise_exception then
    if sqlerrm not like 'PLAN_DOWNGRADE_NOT_ALLOWED%' then raise; end if;
  end;
  -- 被拒绝的降级事件不得推进订单 period_end
  select period_end into v_order_end from public.orders where out_trade_no = 'R36-ORDER-LITE-U1';
  if v_order_end <> v_end2 then
    raise exception 'FAIL: rejected downgrade modified order period_end (%)', v_order_end;
  end if;

  -- 3.13 永久授权（Owner 同构）：active Pro + NULL 到期时间不可被支付事件改写
  insert into public.orders (
    user_id, out_trade_no, plan, amount, currency, payment_channel, payment_status, period_type
  ) values (
    v_u4, 'R36-ORDER-PRO-PERMANENT', 'pro', 4.49, 'USD', 'creem', 'paid', '30d'
  );
  begin
    perform public.set_membership_period(v_u4, 'pro', v_end1, 'R36-ORDER-PRO-PERMANENT');
    raise exception 'FAIL: permanent entitlement should be immutable';
  exception when raise_exception then
    if sqlerrm not like 'MEMBERSHIP_PERMANENT_IMMUTABLE%' then raise; end if;
  end;
  select plan, subscription_status, current_period_end
    into v_plan, v_status, v_period_end
  from public.profiles where id = v_u4;
  if v_plan <> 'pro' or v_status <> 'active' or v_period_end is not null then
    raise exception 'FAIL: permanent entitlement was modified';
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- 4) recompute_membership_after_refund：混合套餐期限 + 退款恢复 + 幂等 + 永久授权
-- ---------------------------------------------------------------------------
do $$
declare
  v_u3 uuid := '33333333-3333-3333-3333-333333333333';
  v_u4 uuid := '44444444-4444-4444-4444-444444444444';
  v_u5 uuid := '55555555-5555-5555-5555-555555555555';
  v_u6 uuid := '66666666-6666-6666-6666-666666666666';
  v_pro_end timestamptz := now() + interval '30 days';
  v_lite_end timestamptz := now() + interval '90 days';
  v_pro2_end timestamptz := now() + interval '120 days';
  v_u5_end timestamptz := now() + interval '60 days';
  v_u6_end timestamptz := now() + interval '60 days';
  v_ret text;
  v_plan text;
  v_status text;
  v_period_end timestamptz;
begin
  -- 4.1 混合订单：Pro(30d) + Lite(90d)，应先定 Pro，且到期时间只取 Pro 订单的 30d
  insert into public.orders (
    user_id, out_trade_no, plan, amount, currency, payment_channel, payment_status,
    refund_status, period_type, period_end
  ) values
    (v_u3, 'R36-ORDER-PRO-LITE-MIXED', 'pro', 4.49, 'USD', 'creem', 'paid',
     null, '30d', v_pro_end),
    (v_u3, 'R36-ORDER-LITE-MIXED', 'lite', 1.49, 'USD', 'creem', 'paid',
     null, '90d', v_lite_end);

  v_ret := public.recompute_membership_after_refund(v_u3);
  if v_ret <> 'pro' then
    raise exception 'FAIL: mixed orders expected pro, got %', v_ret;
  end if;
  select plan, subscription_status, current_period_end
    into v_plan, v_status, v_period_end
  from public.profiles where id = v_u3;
  if v_plan <> 'pro' or v_status <> 'active' or v_period_end <> v_pro_end then
    raise exception 'FAIL: lite order extended pro period (plan=%, status=%, end=% vs %)',
      v_plan, v_status, v_period_end, v_pro_end;
  end if;

  -- 4.2 Pro 退款 → 正确恢复仍有效的 Lite，期限取 Lite 订单的 90d
  update public.orders
  set payment_status = 'refunded', refund_status = 'succeeded'
  where out_trade_no = 'R36-ORDER-PRO-LITE-MIXED';
  v_ret := public.recompute_membership_after_refund(v_u3);
  if v_ret <> 'lite' then
    raise exception 'FAIL: after pro refund expected lite, got %', v_ret;
  end if;
  select plan, subscription_status, current_period_end
    into v_plan, v_status, v_period_end
  from public.profiles where id = v_u3;
  if v_plan <> 'lite' or v_status <> 'active' or v_period_end <> v_lite_end then
    raise exception 'FAIL: pro refund did not restore lite correctly (%, %, %)',
      v_plan, v_status, v_period_end;
  end if;

  -- 4.3 新 Pro 订单 + 保留 Lite：重新回到 Pro；Lite 退款不影响 Pro
  insert into public.orders (
    user_id, out_trade_no, plan, amount, currency, payment_channel, payment_status,
    refund_status, period_type, period_end
  ) values (
    v_u3, 'R36-ORDER-PRO-LITE-MIXED-2', 'pro', 4.49, 'USD', 'creem', 'paid',
    null, '30d', v_pro2_end
  );
  v_ret := public.recompute_membership_after_refund(v_u3);
  if v_ret <> 'pro' then
    raise exception 'FAIL: expected pro with new pro order, got %', v_ret;
  end if;
  select current_period_end into v_period_end from public.profiles where id = v_u3;
  if v_period_end <> v_pro2_end then
    raise exception 'FAIL: pro period end wrong after new pro order';
  end if;

  update public.orders
  set payment_status = 'refunded', refund_status = 'succeeded'
  where out_trade_no = 'R36-ORDER-LITE-MIXED';
  v_ret := public.recompute_membership_after_refund(v_u3);
  if v_ret <> 'pro' then
    raise exception 'FAIL: lite refund must not downgrade active pro, got %', v_ret;
  end if;
  select plan, current_period_end into v_plan, v_period_end
  from public.profiles where id = v_u3;
  if v_plan <> 'pro' or v_period_end <> v_pro2_end then
    raise exception 'FAIL: lite refund changed pro entitlement';
  end if;

  -- 4.4 所有订单都退款 → free/expired/NULL；重复重算幂等
  update public.orders
  set payment_status = 'refunded', refund_status = 'succeeded'
  where out_trade_no = 'R36-ORDER-PRO-LITE-MIXED-2';
  v_ret := public.recompute_membership_after_refund(v_u3);
  if v_ret <> 'free' then
    raise exception 'FAIL: all refunded expected free, got %', v_ret;
  end if;
  v_ret := public.recompute_membership_after_refund(v_u3);
  if v_ret <> 'free' then
    raise exception 'FAIL: duplicate refund recompute not idempotent, got %', v_ret;
  end if;
  select plan, subscription_status, current_period_end
    into v_plan, v_status, v_period_end
  from public.profiles where id = v_u3;
  if v_plan <> 'free' or v_status <> 'expired' or v_period_end is not null then
    raise exception 'FAIL: all refunded state wrong (%, %, %)', v_plan, v_status, v_period_end;
  end if;

  -- 4.5 Lite-only 订单：退款后 free；再次收到付款完成事件被拒绝（不能恢复已撤销权益）
  insert into public.orders (
    user_id, out_trade_no, plan, amount, currency, payment_channel, payment_status,
    refund_status, period_type, period_end
  ) values (
    v_u5, 'R36-ORDER-LITE-U5-REFUND', 'lite', 1.49, 'USD', 'creem', 'paid',
    null, '30d', v_u5_end
  );
  v_ret := public.recompute_membership_after_refund(v_u5);
  if v_ret <> 'lite' then
    raise exception 'FAIL: lite-only expected lite, got %', v_ret;
  end if;
  update public.orders
  set payment_status = 'refunded', refund_status = 'succeeded'
  where out_trade_no = 'R36-ORDER-LITE-U5-REFUND';
  v_ret := public.recompute_membership_after_refund(v_u5);
  if v_ret <> 'free' then
    raise exception 'FAIL: lite refund expected free, got %', v_ret;
  end if;
  v_ret := public.recompute_membership_after_refund(v_u5);
  if v_ret <> 'free' then
    raise exception 'FAIL: duplicate lite refund recompute not idempotent';
  end if;
  begin
    perform public.set_membership_period(v_u5, 'lite', v_u5_end + interval '30 days', 'R36-ORDER-LITE-U5-REFUND');
    raise exception 'FAIL: refunded lite order re-granted entitlement';
  exception when raise_exception then
    if sqlerrm not like 'ORDER_REFUNDED%' then raise; end if;
  end;
  select plan, subscription_status, current_period_end
    into v_plan, v_status, v_period_end
  from public.profiles where id = v_u5;
  if v_plan <> 'free' or v_status <> 'expired' or v_period_end is not null then
    raise exception 'FAIL: refunded lite regained entitlement';
  end if;

  -- 4.6 退款中（refund_status='pending'）订单不计入重算，且拒绝开通/续期
  insert into public.orders (
    user_id, out_trade_no, plan, amount, currency, payment_channel, payment_status,
    refund_status, period_type, period_end
  ) values (
    v_u6, 'R36-ORDER-LITE-U6-REFUNDPENDING', 'lite', 1.49, 'USD', 'creem', 'paid',
    'pending', '30d', v_u6_end
  );
  v_ret := public.recompute_membership_after_refund(v_u6);
  if v_ret <> 'free' then
    raise exception 'FAIL: refund-pending order must be excluded from recompute, got %', v_ret;
  end if;
  begin
    perform public.set_membership_period(v_u6, 'lite', v_u6_end, 'R36-ORDER-LITE-U6-REFUNDPENDING');
    raise exception 'FAIL: refund-pending order granted entitlement';
  exception when raise_exception then
    if sqlerrm not like 'ORDER_REFUND_PENDING%' then raise; end if;
  end;
  select plan, subscription_status, current_period_end
    into v_plan, v_status, v_period_end
  from public.profiles where id = v_u6;
  if v_plan <> 'free' or v_status <> 'expired' or v_period_end is not null then
    raise exception 'FAIL: refund-pending order changed profile';
  end if;

  -- 4.7 永久授权不被退款重算抹掉
  v_ret := public.recompute_membership_after_refund(v_u4);
  if v_ret <> 'pro' then
    raise exception 'FAIL: recompute changed permanent plan (%)', v_ret;
  end if;
  select plan, subscription_status, current_period_end
    into v_plan, v_status, v_period_end
  from public.profiles where id = v_u4;
  if v_plan <> 'pro' or v_status <> 'active' or v_period_end is not null then
    raise exception 'FAIL: recompute modified permanent entitlement';
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- 5) extend_membership：校验 + 幂等累加 + 永久授权保护
-- ---------------------------------------------------------------------------
do $$
declare
  v_u4 uuid := '44444444-4444-4444-4444-444444444444';
  v_u7 uuid := '77777777-7777-7777-7777-777777777777';
  v_first timestamptz;
  v_second timestamptz;
  v_plan text;
begin
  begin
    perform public.extend_membership(v_u7, 'free', 30);
    raise exception 'FAIL: invalid plan should be rejected';
  exception when raise_exception then
    if sqlerrm not like 'INVALID_PLAN%' then raise; end if;
  end;

  begin
    perform public.extend_membership(v_u7, 'lite', 0);
    raise exception 'FAIL: non-positive days should be rejected';
  exception when raise_exception then
    if sqlerrm not like 'INVALID_PERIOD_DAYS%' then raise; end if;
  end;

  begin
    perform public.extend_membership('99999999-9999-9999-9999-999999999999', 'lite', 30);
    raise exception 'FAIL: unknown user should be rejected';
  exception when raise_exception then
    if sqlerrm not like 'USER_NOT_FOUND%' then raise; end if;
  end;

  v_first := public.extend_membership(v_u7, 'lite', 30);
  v_second := public.extend_membership(v_u7, 'lite', 30);
  if v_second <= v_first or v_second < v_first + interval '29 days' then
    raise exception 'FAIL: extend_membership did not add 30 days (% -> %)', v_first, v_second;
  end if;
  select plan into v_plan from public.profiles where id = v_u7;
  if v_plan <> 'lite' then
    raise exception 'FAIL: extend_membership plan not lite (%)', v_plan;
  end if;

  begin
    perform public.extend_membership(v_u4, 'pro', 30);
    raise exception 'FAIL: extend on permanent entitlement should be rejected';
  exception when raise_exception then
    if sqlerrm not like 'MEMBERSHIP_PERMANENT_IMMUTABLE%' then raise; end if;
  end;
end $$;

-- ---------------------------------------------------------------------------
-- 6) 收尾：断言全部通过后回滚（不留下任何测试数据）
-- ---------------------------------------------------------------------------
rollback;

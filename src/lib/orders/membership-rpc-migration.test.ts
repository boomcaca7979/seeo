import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * R36 / R36.1 契约测试：0021 会员权益 RPC 安全迁移 + 服务端调用参数。
 *
 * 说明：本测试是静态契约守卫，不能替代在 PostgreSQL/Supabase 上实际执行
 * supabase/tests/0021_membership_rpc_security.sql 的运行时权限与行为验证。
 */
const migrationPath = new URL(
  "../../../supabase/migrations/0021_membership_rpc_security.sql",
  import.meta.url
);
const sql = readFileSync(migrationPath, "utf8");
const serviceSource = readFileSync(
  new URL("./service.ts", import.meta.url),
  "utf8"
);
const sqlTestPath = new URL(
  "../../../supabase/tests/0021_membership_rpc_security.sql",
  import.meta.url
);

function functionBody(name: string): string {
  const start = sql.indexOf(`create or replace function public.${name}(`);
  expect(start).toBeGreaterThan(-1);
  const next = sql.indexOf("create or replace function public.", start + 1);
  return sql.slice(start, next === -1 ? sql.length : next);
}

describe("migration 0021: 会员 RPC 权限与契约", () => {
  it("三个函数均为 SECURITY DEFINER + 固定安全 search_path，对象显式 public.* 限定", () => {
    for (const fn of [
      "extend_membership",
      "recompute_membership_after_refund",
      "set_membership_period",
    ]) {
      const body = functionBody(fn);
      expect(body).toMatch(
        /language plpgsql\s*\nsecurity definer set search_path = pg_catalog, pg_temp/
      );
      // 业务表全部显式 schema 限定，避免 search_path/临时对象劫持
      expect(body).toMatch(/public\.profiles/);
      expect(body).not.toMatch(/\bfrom\s+profiles\b/);
      expect(body).not.toMatch(/\bupdate\s+profiles\b/);
      if (fn !== "extend_membership") {
        expect(body).toMatch(/public\.orders/);
        expect(body).not.toMatch(/\bfrom\s+orders\b/);
        expect(body).not.toMatch(/\bupdate\s+orders\b/);
      }
    }
  });

  it("显式撤销 PUBLIC / anon / authenticated 执行权，仅授权 service_role", () => {
    for (const sig of [
      "public\\.extend_membership\\(uuid, text, integer\\)",
      "public\\.recompute_membership_after_refund\\(uuid\\)",
      "public\\.set_membership_period\\(uuid, text, timestamptz, text\\)",
    ]) {
      expect(sql).toMatch(
        new RegExp(
          `revoke execute on function ${sig}\\s+from public, anon, authenticated;`
        )
      );
      expect(sql).toMatch(new RegExp(`grant execute on function ${sig}\\s+to service_role;`));
    }
    // 绝不允许把执行权授回普通角色
    expect(sql).not.toMatch(/grant execute on function[\s\S]*?\bto (public|anon|authenticated)\b/i);
    expect(sql).not.toMatch(/grant[^;]*on function[^;]*to (anon|authenticated)\b/i);
  });

  it("set_membership_period 按真实已付款且未退款的 Creem USD 订单设置/续期会员", () => {
    const body = functionBody("set_membership_period");
    for (const token of [
      "INVALID_PLAN",
      "INVALID_PERIOD_END",
      "USER_NOT_FOUND",
      "ORDER_NOT_FOUND",
      "ORDER_USER_MISMATCH",
      "ORDER_PLAN_MISMATCH",
      "ORDER_CHANNEL_NOT_CREEM",
      "ORDER_REFUNDED",
      "ORDER_REFUND_PENDING",
      "ORDER_NOT_PAID",
      "ORDER_AMOUNT_INVALID",
      "ORDER_CURRENCY_INVALID",
      "PLAN_DOWNGRADE_NOT_ALLOWED",
      "MEMBERSHIP_PERMANENT_IMMUTABLE",
    ]) {
      expect(body).toContain(token);
    }
    // 订单必须是被行锁读取的唯一真实订单
    expect(body).toContain("from public.orders o");
    expect(body).toContain("where o.out_trade_no = p_out_trade_no");
    expect(body).toMatch(/for update;/);
    // 退款状态独立校验，不能只依赖 payment_status
    expect(body).toContain("v_order_refund_status = 'succeeded'");
    expect(body).toContain("v_order_refund_status = 'pending'");
    expect(body).toContain("v_order_status is distinct from 'paid'");
    expect(body).toContain("v_order_channel is distinct from 'creem'");
    // 金额/币种前提
    expect(body).toContain("v_order_amount is null or v_order_amount <= 0");
    expect(body).toContain("upper(coalesce(v_order_currency, '')) <> 'USD'");
    // 幂等：greatest 不缩短；订单 period_end 同事务原子推进
    expect(body).toContain(
      "greatest(coalesce(v_current_period_end, p_period_end), p_period_end)"
    );
    expect(body).toContain("update public.orders");
    expect(body).toContain(
      "greatest(coalesce(v_order_period_end, p_period_end), p_period_end)"
    );
    expect(body).toContain("where o.out_trade_no = p_out_trade_no");
    expect(body).toContain("where id = p_user_id;");
  });

  it("recompute_membership_after_refund 先定最高有效套餐，再只用该套餐订单算期限", () => {
    const body = functionBody("recompute_membership_after_refund");
    expect(body).toContain("USER_NOT_FOUND");
    // 永久授权直接返回当前套餐，不执行 UPDATE
    const guard = body.indexOf("return coalesce(v_current_plan, 'pro');");
    const update = body.indexOf("update public.profiles");
    expect(guard).toBeGreaterThan(-1);
    expect(guard).toBeLessThan(update);
    // Pro 与 Lite 分别计算期限，禁止跨套餐 max(period_end)
    expect(body).toContain("o.plan = 'pro'");
    expect(body).toContain("o.plan = 'lite'");
    const proQuery = body.slice(body.indexOf("o.plan = 'pro'"), body.indexOf("o.plan = 'lite'"));
    expect(proQuery).not.toContain("'lite'");
    expect(body).not.toMatch(/bool_or\(plan = 'pro'\)/);
    // 与 set_membership_period 一致的有效订单判定（排除 pending/succeeded 退款）
    expect(body.match(/o\.refund_status is null or o\.refund_status = 'failed'/g)?.length).toBe(2);
    expect(body.match(/o\.payment_status = 'paid'/g)?.length).toBe(2);
    // Pro 无有效订单时回退 Lite
    expect(body).toContain("if v_pro_period_end is not null then");
    expect(body).toContain("if v_lite_period_end is not null then");
  });

  it("既有 extend_membership 保留输入校验与永久授权保护", () => {
    const extendBody = functionBody("extend_membership");
    expect(extendBody).toContain("INVALID_PLAN");
    expect(extendBody).toContain("INVALID_PERIOD_DAYS");
    expect(extendBody).toContain("USER_NOT_FOUND");
    expect(extendBody).toContain("MEMBERSHIP_PERMANENT_IMMUTABLE");
  });

  it("服务端调用：set_membership_period 携带订单号；extend_membership 仅保留服务端回退路径", () => {
    const calls = serviceSource.match(
      /admin\.rpc\(\s*"set_membership_period",\s*\{[\s\S]*?\n\s*\}\s*\)/g
    );
    expect(calls?.length).toBe(2);
    for (const call of calls ?? []) {
      expect(call).toContain("p_user_id");
      expect(call).toContain("p_plan");
      expect(call).toContain("p_period_end");
      expect(call).toContain("p_out_trade_no");
    }
    // extend_membership 只保留 completeOrder 的历史/非订阅回退分支（1 处）
    const extendCalls = serviceSource.match(/admin\.rpc\(\s*"extend_membership",/g);
    expect(extendCalls?.length).toBe(1);
    // 已废弃的无订单引用重试函数不得回归
    expect(serviceSource).not.toContain("retryMembershipActivation");
    // 不再用事件周期覆盖订单 period_end（RPC 已原子推进）
    expect(serviceSource).not.toContain("update({ period_end: args.periodEndIso })");
  });

  it("提供可在授权环境执行的 SQL 权限/行为测试文件（覆盖新增断言）", () => {
    expect(existsSync(sqlTestPath)).toBe(true);
    const sqlTest = readFileSync(sqlTestPath, "utf8");
    for (const token of [
      "ORDER_REFUNDED",
      "ORDER_REFUND_PENDING",
      "ORDER_AMOUNT_INVALID",
      "ORDER_CURRENCY_INVALID",
      "R36-ORDER-PRO-LITE-MIXED",
      "R36-ORDER-LITE-MIXED",
      "recompute",
      "pending",
      "succeeded",
      "has_function_privilege",
      "pg_catalog",
    ]) {
      expect(sqlTest).toContain(token);
    }
  });
});

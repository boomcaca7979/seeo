# 历史支付订单恢复方案（R22 准备文档，2026-12-18）

**本轮不导入任何真实订单、不发放真实权益、不执行退款或改变真实订阅。** 本文是未来获得授权后的执行方案 + 现有代码核查结论。

## 1. 现有支付代码核查结论（R22 实测）

| 检查项 | 结论 | 证据 |
|---|---|---|
| Creem 集成 | 完整：create（PAYMENTS_ENABLED fail-closed 总闸）、status 轮询、webhook（HMAC-SHA256 验签，无 secret 拒绝处理） | `src/app/api/payment/creem/create|status|webhook/route.ts` |
| Webhook 幂等 | `claimWebhookEvent` 事件账本：duplicate 直接 `received`，不重复发放 | webhook route + `src/lib/creem/snapshot.ts` |
| 事件覆盖 | checkout 支付、subscription.paid/active/canceled/scheduled_cancel/past_due、refund.created | webhook route 事件表 |
| 权益发放 | 原子 `extend_membership` RPC（0009）；退款走 `handleRefundSuccess` 条件 UPDATE 幂等重算 | `src/lib/billing.ts` + webhook |
| 缺单时是否错误授益 | **否**：权益只来自 webhook/核验路径 + profiles.effectivePlan；无订单 → 无权益 | 代码路径 + route.test 钉住 fail-closed |
| Webhook 丢失恢复路径 | 存在客户端 status 轮询（`/api/payment/creem/status` + result 页 status-monitor），可向 Creem 主动查询订单状态补齐 | `src/app/(default)/payment/result/status-monitor.ts` |
| 退款/撤销后权益失效 | 是：refund 事件原子重算；订阅到期 cron `/api/cron/membership-expire` 自然降级 | webhook + vercel.json |
| Yaolipay 集成 | **已无活跃集成**：入站支付/回调路由不存在；代码中仅剩历史订单语义（`orders.payment_channel` 的 alipay/wxpay 历史值）与 `/api/payments/notify/retry`（通知重试，非收单） | R22 全仓实测 |

## 2. 历史订单数据现状与可恢复来源

| 数据 | 现状 | 可恢复来源 |
|---|---|---|
| 原 Supabase Production `vivtpitzyaegnzpekawt` 的 profiles/orders/订阅记录 | **不可访问**（项目已删除，无备份证据） | 无（除非 Owner 手上有未知的本地导出；有则单独评估） |
| Production Turso `creem_customers` / `creem_transactions` / `payment_notifications` | **为空**（R22 仅采信此前只读实测结论；本轮未重查） | — |
| Production Turso 业务表（项目/关键词/审计等） | 存活（R13-14 只读实测） | 可作用户归属交叉证据 |
| Creem 交易记录 | 未知数量，**不能猜测** | Creem Live Dashboard：历史订单导出、交易 ID、支付/退款/订阅状态、事件记录 |
| Yaolipay 交易记录 | 未知数量，**不能猜测** | Yaolipay 商户后台：历史订单导出（alipay/wxpay 一次性 30 天会员） |
| 本地文件 | `~/Documents/SeeO-Recovery-Private/` 有 `creem_identity_mapping.csv`、`creem_transactions_mapping.csv`、`payment_identity_mapping.csv`（历史导出快照） | 可作对账参考，不是订单权威源 |

**当前没有证据的数据**：历史订单总数、总收入、退款数。本方案不猜测任何数字。

## 3. Owner 需要从商户后台获取的只读材料（清单）

1. **Creem Live Dashboard**：全部历史订单/订阅导出（CSV），含：checkout/订单 ID、客户邮箱、金额/币种、状态（paid/refunded/canceled）、订阅周期与取消状态、退款记录、事件时间线。
2. **Yaolipay 商户后台**：全部历史订单导出，含：商户订单号（= `orders.out_trade_no`）、第三方交易号、金额 CNY、支付状态、退款状态、回调记录。
3. 如有：Creem webhook 投递日志（用于核对哪些事件从未到达）。

## 4. 恢复流程（授权后执行；全部满足才导入）

1. **来源可追溯**：每条导入订单必须标注来源（creem-export / yaolipay-export）与原始记录 ID，写入 `orders` 及对账表，不覆盖已有行。
2. **交易 ID 去重**：以第三方交易 ID（Creem checkout id / Yaolipay 交易号）+ `orders.out_trade_no` 双键查重；已存在则跳过。
3. **订单状态核验**：导出状态与 `orders.status` 语义映射（paid/refunded/failed/canceled）；不确定状态标 `pending_review`，不自动放行。
4. **用户归属人工确认**：按导出邮箱 → 新 Supabase Auth 用户匹配；**仅邮箱相同不得自动归属**，需 Owner 逐条人工确认；无匹配用户的进入挂起表等待注册/身份认领。
5. **身份映射独立审核**：涉及旧 Turso 身份归属的，必须走 `/admin/recovery` 0017 审批流，不与订单导入混在同一操作。
6. **权益发放幂等**：导入的 paid 订单通过既有 `extend_membership`（0009 原子、防降级 0015）路径生效；重复导入不重复延期（同交易 ID 去重 + RPC 幂等）。
7. **退款/撤销**：refunded 订单走 `handleRefundSuccess` 等价重算；canceled 订阅不延期。
8. **前后对账**：导入前后各出一份对账表（订单数/金额/状态分布），与商户后台导出逐项核对；差异逐条列明原因。

## 5. 安全红线

- 不凭邮箱自动归属订单或身份。
- 不在未核对商户后台前补写任何订单。
- Turso 只在获得明确授权后由 Owner 操作写入；本轮与未授权期间 Production Turso 保持只读。
- 导入脚本不得复用 Staging 测试数据；测试只用合成账户与虚构交易号（前缀区分如 `SYNTH-`），测后清理。

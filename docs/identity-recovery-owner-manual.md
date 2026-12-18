# 身份恢复 Owner 操作手册

R20（2026-12-18）编制；R22（2026-12-18）脱敏修订：真实邮箱与真实 UUID 替换为稳定占位标签（Candidate A/B），原始对照仅存于仓库外私有证据目录。证据目录：`~/Documents/SeeO-Recovery-Private/`（权限 700/600，永不入 Git）。

> **脱敏说明（R22）**：本手册不再包含任何真实邮箱、真实 old_user_id 或完整 UUID。Candidate A/B 与真实邮箱、真实旧 UUID 的对照关系保存在 `~/Documents/SeeO-Recovery-Private/README-RUNBOOK.md`（Owner 私有）。审批时一律从私有 CSV 依据申请账号的 verified_email 查得真实 `old_user_id`，不要凭记忆输入 UUID。

## 1. 候选证据现状（已核对，未导入）

`legacy_identity_map.csv` 中共 **2 个 B 级候选**（均为 email_log 证据、无支付记录）：

| 候选 | old_user_id（占位标识） | 证据 | 活跃区间 | 付费 |
|---|---|---|---|---|
| Candidate A | `OLD-UUID-A`（真实值见私有证据目录） | email_log 5 事件 | 2026-09-28 ~ 10-09 | 无 |
| Candidate B | `OLD-UUID-B`（真实值见私有证据目录） | email_log 3 事件 | 2026-10-05 ~ 10-09 | 无 |

安全基线（不得违反）：

- 其余 24 个未映射 UUID 维持隔离——**26 个旧 UUID 中有 24 个缺乏充分身份依据**，不得恢复。
- **不能仅凭邮箱相同自动认领**；一切映射必须走「用户申请 → Owner 审批」。
- 两个 B 级候选（Candidate A/B）即便单一 email_log 证据匹配，仍须人工审核 + 用户侧验证，不得自动升级。
- 7 个 `guest:{IP}` 身份不能自动升级为真实用户。
- `demo-user` 不能作为真实用户，必须隔离。
- 无映射用户不能访问其他人的 Turso 私有业务数据。
- Creem Live / Yaolipay 历史支付未核实前不恢复任何付费权益。

## 2. 用户侧：需要完成什么验证

1. 用旧数据关联的邮箱**注册新 SeeO 账号**（邮箱必须与服务端记录的 `verified_email` 完全一致；用户不知道 Candidate 标签，只知道自己用过哪个邮箱）。
2. 完成邮箱验证（未验证邮箱提交申请会被服务端拒绝）。
3. 进入 Settings → 「数据恢复」tab，提交申请：
   - `claim_reference`：填写能证明旧账号所有权的描述（如旧账号使用时间段、曾创建的项目名）；
   - `evidence_summary`：说明与该邮箱关联的历史使用证据。
4. 提交后状态为「待审核」，每个账号同时至多一个 pending 申请；可自行取消。

## 3. Owner 侧：`/admin/recovery` 审批操作

前置：Vercel（或环境）配置 `ADMIN_EMAILS` 含 Owner 邮箱，Owner 已用该邮箱登录。

1. 打开 `/admin/recovery`（AdminShell 导航「历史身份审核」）。
2. 列出 pending 申请，核对 `claim_reference` / `evidence_summary`。
3. **旧 UUID 来源（唯一合法途径）**：从 `~/Documents/SeeO-Recovery-Private/legacy_identity_map.csv` 依据申请账号邮箱查得 `old_user_id`，再对照 README-RUNBOOK.md 确认其属于 Candidate A 或 Candidate B。**不属于这两个候选的申请一律驳回**（其余 24 个 UUID 证据不足）。
4. 审批表单：
   - **旧身份 UUID**：粘贴从私有 CSV 查得的真实 UUID（必须是 UUID 格式；`guest:*` / `demo-user` 会被服务端拒绝）。
   - **置信度**：这两个候选选 `B`。
   - **B 级审核理由（必填）**：写明独立判断依据，例如（模板，实发时填真实邮箱）：
     `email_log 5 事件全部来自该候选 verified_email（2026-09-28~10-09），与申请账号邮箱一致；无支付记录需核对。`
   - A 级（更强证据，如支付记录匹配）理由可选。
5. 点批准 → RPC 原子完成「申请 approved + identity_map 写入」。
6. 驳回：填写驳回理由（申请者可见 resolution_note）。

服务端保证（R19 实测）：`reviewed_by` 取自 Owner 会话，伪造字段无效；同一旧身份/同一账号的双重绑定被部分唯一索引阻止；并发审批只可能一个成功。

## 4. 映射激活后如何验证数据归属

1. 让该用户重新登录并打开 Dashboard（如 Projects / Keywords）。
2. `resolveIdentity` 返回 `tursoUserId = <真实 old_user_id>` → 用户应能看到**旧 Turso 数据**（历史项目、审计、关键词）。
3. Owner 可在 `/admin/recovery` 看到映射状态为 active。
4. 注意：Production Turso 中该 UUID 的数据量是预期的「数据应有量」参照（私有目录导出 CSV `old_uuid_email_mapping.csv` 有 event_count）。

## 5. 如何撤销错误映射

1. `/admin/recovery` → 找到该 active 映射 → 撤销，填写原因。
2. 撤销**即时生效**（下一次请求即回到 unmapped，无缓存残留）。
3. 映射行转为 revoked 并永久保留（审计）；撤销后：
   - 同一旧身份可以被**重新申请认领**（R19 D19 实测）；
   - 若需彻底删除（用户注销场景），按「purge（0018 RPC `purge_deleted_user_identity`）→ Admin 删除用户」顺序执行。

## 6. 纪律

- 不自动导入：一切映射必须走「用户申请 → Owner 审批」。
- 支付相关权益：在 Creem Live / Yaolipay 历史交易核实完成前，不因身份映射恢复任何付费套餐。
- 本手册与证据目录内容不进 Git、不贴公开渠道（候选标签对照表为敏感资料）。
- 本手册任何后续修改不得重新引入真实邮箱 / 真实 UUID / 支付凭证。

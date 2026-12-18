// ===== 身份认领申请与 Owner 审核（服务端可信逻辑） =====
//
// 权限边界：
//   - 全部经 service_role（admin client）访问 identity_map / identity_claim_requests；
//   - 普通用户只能通过本模块的服务端 API 操作**自己的**申请，不接触 identity_map；
//   - Owner 操作入口必须先经 checkAdmin()（API route 层完成）；
//   - reviewed_by 由服务端从管理员会话解析，绝不信任客户端字段。
//
// 隐私边界：
//   - 用户端响应不返回旧 UUID、他人申请、映射存在性；
//   - 服务端日志不输出完整 UUID / 邮箱 / evidence 内容。

import { getAdminClient } from "@/lib/supabase/admin";
import { isUuidLike, IDENTITY_UNAVAILABLE } from "@/lib/identity/context";

/** identity_map / claim_requests 表不存在（0017 未应用）时的稳定错误标记 */
export { IDENTITY_UNAVAILABLE };

export interface ClaimRequestRow {
  id: string;
  status: "pending" | "approved" | "rejected" | "cancelled";
  claim_reference: string;
  evidence_summary: string;
  submitted_at: string;
  reviewed_at: string | null;
  resolution_note: string | null;
}

export interface PublicClaimRow {
  id: string;
  status: ClaimRequestRow["status"];
  claimReference: string;
  submittedAt: string;
  reviewedAt: string | null;
  resolutionNote: string | null;
}

function isMissingRelation(error: unknown): boolean {
  const code =
    (error as { code?: string } | null)?.code ??
    (error as { error?: { code?: string } } | null)?.error?.code;
  return code === "42P01" || code === "PGRST205";
}

export type SubmitClaimResult =
  | { ok: true; request: PublicClaimRow }
  | { ok: false; code: "EMAIL_NOT_VERIFIED" | "PENDING_EXISTS" | "INVALID_INPUT" | "SERVICE_UNAVAILABLE" | "CLAIM_FAILED" };

/**
 * 用户提交历史身份认领申请。
 * 要求：邮箱已验证；无进行中（pending）申请；输入非空且长度受限。
 */
export async function submitIdentityClaim(
  authUserId: string,
  claimReference: string,
  evidenceSummary: string
): Promise<SubmitClaimResult> {
  const admin = getAdminClient();
  if (!admin) return { ok: false, code: "SERVICE_UNAVAILABLE" };

  const ref = claimReference.trim();
  const summary = evidenceSummary.trim();
  if (!ref || ref.length > 300 || !summary || summary.length > 2000) {
    return { ok: false, code: "INVALID_INPUT" };
  }

  try {
    // 邮箱验证状态：未验证的账户不得进入有效认领流程
    const { data: userData, error: userErr } = await admin.auth.admin.getUserById(authUserId);
    if (userErr || !userData?.user) return { ok: false, code: "CLAIM_FAILED" };
    if (!userData.user.email_confirmed_at) {
      return { ok: false, code: "EMAIL_NOT_VERIFIED" };
    }

    // pending 唯一由部分索引兜底；这里先查一次给出友好错误
    const { data: existing, error: existErr } = await admin
      .from("identity_claim_requests")
      .select("id")
      .eq("auth_user_id", authUserId)
      .eq("status", "pending")
      .limit(1);
    if (existErr && !isMissingRelation(existErr)) {
      return { ok: false, code: "SERVICE_UNAVAILABLE" };
    }
    if (existing && existing.length > 0) {
      return { ok: false, code: "PENDING_EXISTS" };
    }

    const { data, error } = await admin
      .from("identity_claim_requests")
      .insert({
        auth_user_id: authUserId,
        claim_reference: ref,
        evidence_summary: summary,
        status: "pending",
      })
      .select("id, status, claim_reference, submitted_at, reviewed_at, resolution_note")
      .single();
    if (error) {
      if ((error as { code?: string }).code === "23505") {
        return { ok: false, code: "PENDING_EXISTS" };
      }
      if (isMissingRelation(error)) return { ok: false, code: "SERVICE_UNAVAILABLE" };
      return { ok: false, code: "CLAIM_FAILED" };
    }
    return {
      ok: true,
      request: {
        id: data.id,
        status: data.status,
        claimReference: data.claim_reference,
        submittedAt: data.submitted_at,
        reviewedAt: data.reviewed_at,
        resolutionNote: data.resolution_note,
      },
    };
  } catch {
    return { ok: false, code: "CLAIM_FAILED" };
  }
}

/** 用户查看自己的申请（仅本人；不含 evidence 原文） */
export async function getMyIdentityClaims(
  authUserId: string
): Promise<PublicClaimRow[] | null> {
  const admin = getAdminClient();
  if (!admin) return null;
  try {
    const { data, error } = await admin
      .from("identity_claim_requests")
      .select("id, status, claim_reference, submitted_at, reviewed_at, resolution_note")
      .eq("auth_user_id", authUserId)
      .order("submitted_at", { ascending: false })
      .limit(20);
    if (error) return null;
    return (data ?? []).map((r) => ({
      id: r.id,
      status: r.status,
      claimReference: r.claim_reference,
      submittedAt: r.submitted_at,
      reviewedAt: r.reviewed_at,
      resolutionNote: r.resolution_note,
    }));
  } catch {
    return null;
  }
}

/** 用户取消自己的 pending 申请 */
export async function cancelMyIdentityClaim(
  authUserId: string,
  requestId: string
): Promise<boolean> {
  const admin = getAdminClient();
  if (!admin) return false;
  try {
    const { data, error } = await admin
      .from("identity_claim_requests")
      .update({ status: "cancelled", reviewed_at: new Date().toISOString() })
      .eq("id", requestId)
      .eq("auth_user_id", authUserId)
      .eq("status", "pending")
      .select("id");
    if (error) return false;
    return (data ?? []).length > 0;
  } catch {
    return false;
  }
}

// ---------- Owner 侧 ----------

export interface OwnerClaimRow {
  id: string;
  authUserId: string;
  status: ClaimRequestRow["status"];
  claimReference: string;
  evidenceSummary: string;
  submittedAt: string;
  resolutionNote: string | null;
}

export type OwnerAction =
  | { ok: true; mappingId?: string }
  | { ok: false; code: string; message: string };

function shortId(id: string): string {
  return id.slice(0, 8);
}

/** Owner：列出全部申请（含已处理，供审核历史查看） */
export async function listClaimsForOwner(): Promise<OwnerClaimRow[] | null> {
  const admin = getAdminClient();
  if (!admin) return null;
  try {
    const { data, error } = await admin
      .from("identity_claim_requests")
      .select(
        "id, auth_user_id, status, claim_reference, evidence_summary, submitted_at, resolution_note, reviewed_at"
      )
      .order("submitted_at", { ascending: false })
      .limit(100);
    if (error) return null;
    return (data ?? []).map((r) => ({
      id: r.id,
      authUserId: r.auth_user_id,
      status: r.status,
      claimReference: r.claim_reference,
      evidenceSummary: r.evidence_summary,
      submittedAt: r.submitted_at,
      resolutionNote: r.resolution_note,
    }));
  } catch {
    return null;
  }
}

/** Owner：列出当前活动映射（审核历史） */
export async function listActiveMappings(): Promise<
  Array<{ oldUserId: string; newAuthUserId: string; confidence: string; reviewedAt: string; reviewedBy: string }> | null
> {
  const admin = getAdminClient();
  if (!admin) return null;
  try {
    const { data, error } = await admin
      .from("identity_map")
      .select("old_user_id, new_auth_user_id, confidence, reviewed_at, reviewed_by")
      .eq("mapping_status", "active")
      .order("reviewed_at", { ascending: false })
      .limit(100);
    if (error) {
      if (isMissingRelation(error)) return [];
      return null;
    }
    return (data ?? []).map((r) => ({
      oldUserId: r.old_user_id,
      newAuthUserId: r.new_auth_user_id,
      confidence: r.confidence,
      reviewedAt: r.reviewed_at,
      reviewedBy: r.reviewed_by,
    }));
  } catch {
    return null;
  }
}

export type ApproveInput = {
  requestId: string;
  oldUserId: string;
  confidence: "A" | "B";
  reviewNote: string;
};

/**
 * Owner 审批通过（原子 RPC）。
 * 服务端最终校验：旧身份为 UUID（天然拒绝 guest:/demo）、申请 pending、
 * 双向唯一、B 级必须 review note。任何失败不产生部分写入。
 */
export async function approveIdentityClaim(
  input: ApproveInput,
  reviewedBy: string
): Promise<OwnerAction & { mappingId?: string }> {
  const admin = getAdminClient();
  if (!admin) return { ok: false, code: "SERVICE_UNAVAILABLE", message: "admin client 不可用" };

  const oldUserId = input.oldUserId.trim();
  if (!isUuidLike(oldUserId)) {
    return { ok: false, code: "INVALID_OLD_USER_ID", message: "旧身份必须是有效 UUID（拒绝 guest/demo/任意字符串）" };
  }
  if (input.confidence !== "A" && input.confidence !== "B") {
    return { ok: false, code: "INVALID_CONFIDENCE", message: "confidence 只允许 A/B" };
  }
  if (input.confidence === "B" && !input.reviewNote.trim()) {
    return { ok: false, code: "REVIEW_NOTE_REQUIRED", message: "B 级映射必须记录额外审查理由" };
  }
  if (!input.reviewNote.trim() || input.reviewNote.length > 1000) {
    return { ok: false, code: "INVALID_REVIEW_NOTE", message: "审查理由为必填且过长" };
  }

  try {
    const { data, error } = await admin.rpc("approve_identity_claim", {
      p_request_id: input.requestId,
      p_old_user_id: oldUserId,
      p_confidence: input.confidence,
      p_reviewed_by: reviewedBy,
      p_review_note: input.reviewNote.trim(),
    });
    if (error) {
      const msg = error.message ?? "";
      if (msg.includes("already claimed")) {
        return { ok: false, code: "OLD_IDENTITY_TAKEN", message: "该旧身份已被其他账户占用" };
      }
      if (msg.includes("already has an active mapping")) {
        return { ok: false, code: "ACCOUNT_HAS_MAPPING", message: "该账户已有生效映射" };
      }
      if (msg.includes("not pending")) {
        return { ok: false, code: "NOT_PENDING", message: "申请已被处理（并发审批被拒绝）" };
      }
      if (isMissingRelation(error)) {
        return { ok: false, code: "MIGRATION_MISSING", message: "0017 迁移未应用" };
      }
      return { ok: false, code: "APPROVE_FAILED", message: msg || "审批失败" };
    }
    console.log(`[Identity] mapping approved request=${shortId(input.requestId)} confidence=${input.confidence}`);
    return { ok: true, mappingId: typeof data === "string" ? data : undefined };
  } catch {
    return { ok: false, code: "APPROVE_FAILED", message: "审批失败" };
  }
}

/** Owner：拒绝申请 */
export async function rejectIdentityClaim(
  requestId: string,
  reviewedBy: string,
  resolutionNote: string
): Promise<OwnerAction> {
  const admin = getAdminClient();
  if (!admin) return { ok: false, code: "SERVICE_UNAVAILABLE", message: "admin client 不可用" };
  if (!resolutionNote.trim()) {
    return { ok: false, code: "NOTE_REQUIRED", message: "拒绝必须给出理由" };
  }
  try {
    const { error } = await admin.rpc("reject_identity_claim", {
      p_request_id: requestId,
      p_reviewed_by: reviewedBy,
      p_resolution_note: resolutionNote.trim(),
    });
    if (error) {
      if (error.message.includes("not pending")) {
        return { ok: false, code: "NOT_PENDING", message: "申请已被处理" };
      }
      return { ok: false, code: "REJECT_FAILED", message: error.message };
    }
    console.log(`[Identity] claim rejected request=${shortId(requestId)}`);
    return { ok: true };
  } catch {
    return { ok: false, code: "REJECT_FAILED", message: "拒绝失败" };
  }
}

/** Owner：撤销已生效映射（保留审计行；Turso 数据不动） */
export async function revokeIdentityMapping(
  oldUserId: string,
  revokedBy: string,
  reason: string
): Promise<OwnerAction> {
  const admin = getAdminClient();
  if (!admin) return { ok: false, code: "SERVICE_UNAVAILABLE", message: "admin client 不可用" };
  if (!isUuidLike(oldUserId)) {
    return { ok: false, code: "INVALID_OLD_USER_ID", message: "旧身份必须是有效 UUID" };
  }
  if (!reason.trim()) {
    return { ok: false, code: "NOTE_REQUIRED", message: "撤销必须给出理由" };
  }
  try {
    const { error } = await admin.rpc("revoke_identity_mapping", {
      p_old_user_id: oldUserId,
      p_revoked_by: revokedBy,
      p_reason: reason.trim(),
    });
    if (error) {
      return { ok: false, code: "REVOKE_FAILED", message: error.message };
    }
    console.log(`[Identity] mapping revoked old=${shortId(oldUserId)}`);
    return { ok: true };
  } catch {
    return { ok: false, code: "REVOKE_FAILED", message: "撤销失败" };
  }
}

/** Owner：校验申请对应的 Supabase 用户真实存在（展示申请人身份信息） */
export async function getClaimApplicantProfile(
  authUserId: string
): Promise<{ email: string | null; emailConfirmed: boolean } | null> {
  const admin = getAdminClient();
  if (!admin) return null;
  try {
    const { data, error } = await admin.auth.admin.getUserById(authUserId);
    if (error || !data?.user) return null;
    return {
      email: data.user.email ?? null,
      emailConfirmed: !!data.user.email_confirmed_at,
    };
  } catch {
    return null;
  }
}

// 抑制未使用导入告警（IDENTITY_UNAVAILABLE re-export 供 API 层判定使用）
void IDENTITY_UNAVAILABLE;

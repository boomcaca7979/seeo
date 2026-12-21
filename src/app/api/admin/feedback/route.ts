// ===== /api/admin/feedback =====
// Owner Console 反馈管理（checkAdmin fail-closed）：
//   GET  列表（?status=new|in_progress|resolved&type=bug|feature|experience|other&limit=1..200）
//   PATCH 更新处理状态与管理员备注 { id, status, adminNote? }
// 仅管理员可读/可改；普通用户 403，未登录 401，未配置 503。

import { NextResponse } from "next/server";
import { checkAdmin } from "@/lib/admin/auth";
import {
  FEEDBACK_NOTE_MAX,
  isFeedbackStatus,
  isFeedbackType,
  listFeedbackAdmin,
  updateFeedbackAdmin,
} from "@/lib/feedback/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const guard = await checkAdmin();
  if (!guard.ok) {
    return NextResponse.json({ error: guard.error, code: guard.code }, { status: guard.status });
  }
  const { searchParams } = new URL(req.url);
  const rawStatus = searchParams.get("status");
  const rawType = searchParams.get("type");
  const rawLimit = Number(searchParams.get("limit") ?? "100");

  const status = rawStatus && rawStatus !== "all" ? rawStatus : null;
  if (status && !isFeedbackStatus(status)) {
    return NextResponse.json({ error: "status 参数无效", code: "INVALID_STATUS" }, { status: 400 });
  }
  const type = rawType && rawType !== "all" ? rawType : null;
  if (type && !isFeedbackType(type)) {
    return NextResponse.json({ error: "type 参数无效", code: "INVALID_TYPE" }, { status: 400 });
  }
  const limit = Number.isInteger(rawLimit) ? Math.max(1, Math.min(200, rawLimit)) : 100;

  const result = await listFeedbackAdmin({
    status: status && isFeedbackStatus(status) ? status : null,
    type: type && isFeedbackType(type) ? type : null,
    limit,
  });
  if (!result.available) {
    return NextResponse.json(
      { error: "反馈服务暂不可用（0020 迁移可能未应用）", code: "FEEDBACK_UNAVAILABLE" },
      { status: 503 }
    );
  }
  return NextResponse.json({ data: result });
}

export async function PATCH(req: Request) {
  const guard = await checkAdmin();
  if (!guard.ok) {
    return NextResponse.json({ error: guard.error, code: guard.code }, { status: guard.status });
  }
  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    return NextResponse.json({ error: "请求体格式错误", code: "INVALID_JSON" }, { status: 400 });
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return NextResponse.json({ error: "请求体格式错误", code: "INVALID_JSON" }, { status: 400 });
  }
  const body = raw as Record<string, unknown>;
  const id = typeof body.id === "string" ? body.id.trim() : "";
  const status = body.status;
  if (!id || !isFeedbackStatus(status)) {
    return NextResponse.json({ error: "id 或 status 参数无效", code: "INVALID_INPUT" }, { status: 400 });
  }
  let adminNote: string | null | undefined;
  if (Object.prototype.hasOwnProperty.call(body, "adminNote")) {
    if (body.adminNote === null || body.adminNote === "") {
      adminNote = null;
    } else if (typeof body.adminNote === "string") {
      if (body.adminNote.length > FEEDBACK_NOTE_MAX) {
        return NextResponse.json(
          { error: `备注不能超过 ${FEEDBACK_NOTE_MAX} 个字符`, code: "NOTE_TOO_LONG" },
          { status: 400 }
        );
      }
      adminNote = body.adminNote.trim() || null;
    } else {
      return NextResponse.json({ error: "adminNote 格式无效", code: "INVALID_INPUT" }, { status: 400 });
    }
  }

  const result = await updateFeedbackAdmin(id, { status, adminNote });
  if (!result.ok) {
    if (result.reason === "invalid_id") {
      return NextResponse.json({ error: "反馈 ID 无效", code: "INVALID_ID" }, { status: 400 });
    }
    if (result.reason === "not_found") {
      return NextResponse.json({ error: "未找到该反馈", code: "FEEDBACK_NOT_FOUND" }, { status: 404 });
    }
    if (result.reason === "unavailable") {
      return NextResponse.json({ error: "反馈服务暂不可用", code: "FEEDBACK_UNAVAILABLE" }, { status: 503 });
    }
    return NextResponse.json({ error: "反馈更新失败", code: "FEEDBACK_UPDATE_FAILED" }, { status: 500 });
  }
  // 审计日志：只记反馈 ID/状态/操作者标识（服务端解析），不记正文
  console.info(
    JSON.stringify({
      level: "info",
      kind: "admin_action",
      action: "feedback_update",
      feedbackId: result.row.id,
      status: result.row.status,
      reviewedBy: guard.identity.email,
      at: new Date().toISOString(),
    })
  );
  return NextResponse.json({ data: result.row });
}

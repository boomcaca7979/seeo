// ===== /api/account/identity-claim =====
// 用户端历史身份恢复申请（策略 B）：提交 / 查看自己的申请 / 取消 pending。
//
// 安全边界：
//   - requireAuth 严格登录；只操作 auth.user.id（authUserId 域）名下的申请；
//   - 不返回旧 UUID、映射存在性或他人申请；
//   - 未验证邮箱不能提交（EMAIL_NOT_VERIFIED）；
//   - pending 唯一（服务层 + 0017 部分索引双重防线）。

import { NextResponse } from "next/server";
import { requireAuth } from "@/lib/auth";
import {
  submitIdentityClaim,
  getMyIdentityClaims,
  cancelMyIdentityClaim,
} from "@/lib/identity/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** 错误码 → HTTP 状态与用户可见文案（不泄露任何内部身份信息） */
const ERROR_RESPONSES: Record<string, { status: number; error: string; code: string }> = {
  EMAIL_NOT_VERIFIED: {
    status: 403,
    error: "请先完成邮箱验证，再申请恢复历史数据。",
    code: "EMAIL_NOT_VERIFIED",
  },
  PENDING_EXISTS: {
    status: 409,
    error: "你已有一个待审核的申请，请等待处理或先取消。",
    code: "PENDING_EXISTS",
  },
  INVALID_INPUT: {
    status: 400,
    error: "请填写申请内容（凭据/订单参考与说明）。",
    code: "INVALID_INPUT",
  },
  SERVICE_UNAVAILABLE: {
    status: 503,
    error: "身份服务暂不可用，请稍后重试。",
    code: "SERVICE_UNAVAILABLE",
  },
  CLAIM_FAILED: {
    status: 500,
    error: "提交失败，请稍后重试。",
    code: "CLAIM_FAILED",
  },
};

export async function GET() {
  const auth = await requireAuth();
  if (!auth.allowed || !auth.user) {
    return NextResponse.json({ error: "Unauthorized", code: "AUTH_REQUIRED" }, { status: 401 });
  }
  const claims = await getMyIdentityClaims(auth.user.id);
  if (claims === null) {
    return NextResponse.json(
      { error: "身份服务暂不可用", code: "SERVICE_UNAVAILABLE" },
      { status: 503 }
    );
  }
  return NextResponse.json({ data: claims });
}

export async function POST(req: Request) {
  const auth = await requireAuth();
  if (!auth.allowed || !auth.user) {
    return NextResponse.json({ error: "Unauthorized", code: "AUTH_REQUIRED" }, { status: 401 });
  }

  let body: { claimReference?: unknown; evidenceSummary?: unknown };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: "请求体格式错误", code: "INVALID_JSON" }, { status: 400 });
  }
  if (typeof body.claimReference !== "string" || typeof body.evidenceSummary !== "string") {
    return NextResponse.json(
      { error: "请填写申请内容", code: "INVALID_INPUT" },
      { status: 400 }
    );
  }

  const result = await submitIdentityClaim(
    auth.user.id,
    body.claimReference,
    body.evidenceSummary
  );
  if (!result.ok) {
    const resp = ERROR_RESPONSES[result.code] ?? ERROR_RESPONSES.CLAIM_FAILED;
    return NextResponse.json(resp, { status: resp.status });
  }
  return NextResponse.json({ data: result.request }, { status: 201 });
}

export async function DELETE(req: Request) {
  const auth = await requireAuth();
  if (!auth.allowed || !auth.user) {
    return NextResponse.json({ error: "Unauthorized", code: "AUTH_REQUIRED" }, { status: 401 });
  }
  const { searchParams } = new URL(req.url);
  const id = (searchParams.get("id") ?? "").trim();
  if (!id) {
    return NextResponse.json({ error: "缺少 id 参数", code: "INVALID_INPUT" }, { status: 400 });
  }
  const ok = await cancelMyIdentityClaim(auth.user.id, id);
  if (!ok) {
    return NextResponse.json(
      { error: "取消失败（不存在或已处理）", code: "CANCEL_FAILED" },
      { status: 409 }
    );
  }
  return NextResponse.json({ data: { ok: true } });
}

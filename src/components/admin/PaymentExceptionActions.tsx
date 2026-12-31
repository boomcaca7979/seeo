"use client";

// ===== Owner Console：支付异常订单的人工操作按钮 =====
// 只调用受 checkAdmin 保护的 POST /api/admin/payments/exceptions。
// 操作复用 Cron 同一单订单入口（租约 + 幂等）；完成后 router.refresh() 重新读取服务端列表。

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { availableActions, type PaymentExceptionRow } from "@/lib/admin/payment-exceptions";

const ACTION_LABELS: Record<string, string> = {
  retry_membership: "补开会员",
  reconcile: "核验并对账",
  retry_refund_recompute: "重试会员重算",
  acknowledge: "确认已阅",
};

const OUTCOME_LABELS: Record<string, string> = {
  recovered: "已恢复",
  skipped: "已跳过",
  failed: "失败",
  locked: "正在被其他任务处理",
  exhausted: "已达重试上限，需人工处理",
  needs_review: "需人工处理",
  unverified: "无法核验",
  expired: "已标记过期",
  not_paid: "渠道未支付",
};

export default function PaymentExceptionActions({ row }: { row: PaymentExceptionRow }) {
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const inFlight = useRef(false);
  const actions = availableActions(row);

  if (actions.length === 0) return null;

  const run = async (action: string) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(action);
    setMessage(null);
    setError(null);
    try {
      const res = await fetch("/api/admin/payments/exceptions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, outTradeNo: row.outTradeNo }),
      });
      const json = (await res.json().catch(() => null)) as
        | {
            data?: { acknowledged?: boolean; status?: string; code?: string; detail?: string };
            error?: string;
            code?: string;
          }
        | null;
      if (!res.ok) {
        setError(`${json?.error ?? "操作失败"}${json?.code ? ` (${json.code})` : ""}`);
        return;
      }
      if (action === "acknowledge") {
        setMessage("已确认，状态已记录");
      } else {
        const status = json?.data?.status ?? "";
        const code = json?.data?.code ? ` · ${json.data.code}` : "";
        setMessage(`${OUTCOME_LABELS[status] ?? (status || "完成")}${code}`);
      }
      router.refresh();
    } catch {
      setError("网络异常，操作未完成");
    } finally {
      inFlight.current = false;
      setBusy(null);
    }
  };

  return (
    <div className="flex flex-col items-start gap-1">
      <div className="flex flex-wrap gap-1.5">
        {actions.map((action) => (
          <button
            key={action}
            type="button"
            disabled={busy !== null}
            onClick={() => void run(action)}
            className="rounded-md border border-line px-2 py-0.5 text-xs text-ink hover:bg-line-soft disabled:opacity-50"
          >
            {busy === action ? "处理中…" : ACTION_LABELS[action]}
          </button>
        ))}
      </div>
      {message ? <span className="text-xs text-ink-60">{message}</span> : null}
      {error ? <span className="text-xs text-neg">{error}</span> : null}
    </div>
  );
}

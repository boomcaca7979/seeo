"use client";

// ===== Owner Console：单条反馈的状态/备注处理 =====
// 只调用受 checkAdmin 保护的 PATCH /api/admin/feedback；普通用户调用会被 401/403/503 拒绝。
// 保存成功后 router.refresh() 重新读取服务端列表；不把备注/正文写入任何客户端日志。

import { useId, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import type { FeedbackStatus } from "@/lib/feedback/constants";

const STATUS_OPTIONS: Array<{ value: FeedbackStatus; label: string }> = [
  { value: "new", label: "待处理" },
  { value: "in_progress", label: "处理中" },
  { value: "resolved", label: "已解决" },
];

export default function FeedbackAdminControls({
  id,
  status: initialStatus,
  adminNote: initialNote,
}: {
  id: string;
  status: FeedbackStatus;
  adminNote: string | null;
}) {
  const router = useRouter();
  const uid = useId();
  const [status, setStatus] = useState<FeedbackStatus>(initialStatus);
  const [note, setNote] = useState(initialNote ?? "");
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const inFlight = useRef(false);

  const save = async () => {
    if (inFlight.current) return;
    inFlight.current = true;
    setSaving(true);
    setMessage(null);
    setError(null);
    try {
      const res = await fetch("/api/admin/feedback", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id, status, adminNote: note.trim() === "" ? null : note }),
      });
      const json = (await res.json().catch(() => null)) as
        | { data?: { status?: string }; error?: string; code?: string }
        | null;
      if (!res.ok) {
        setError(`${json?.error ?? "保存失败"}${json?.code ? ` (${json.code})` : ""}`);
        return;
      }
      setMessage(`已保存：${STATUS_OPTIONS.find((o) => o.value === status)?.label ?? status}`);
      router.refresh();
    } catch {
      setError("网络异常，保存失败");
    } finally {
      inFlight.current = false;
      setSaving(false);
    }
  };

  return (
    <div className="mt-3 border-t border-line pt-3">
      <div className="flex flex-col gap-2 lg:flex-row lg:items-start">
        <div className="flex-none">
          <label htmlFor={`${uid}-status`} className="block text-xs text-ink-40">
            处理状态
          </label>
          <select
            id={`${uid}-status`}
            value={status}
            onChange={(e) => setStatus(e.target.value as FeedbackStatus)}
            disabled={saving}
            className="mt-1 rounded-md border border-line bg-paper px-2 py-1 text-sm text-ink focus:border-ink-25 focus:outline-none"
          >
            {STATUS_OPTIONS.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
        </div>
        <div className="min-w-0 flex-1">
          <label htmlFor={`${uid}-note`} className="block text-xs text-ink-40">
            管理员备注（仅 owner 可见，最多 1000 字符）
          </label>
          <textarea
            id={`${uid}-note`}
            value={note}
            onChange={(e) => setNote(e.target.value)}
            disabled={saving}
            rows={2}
            maxLength={1000}
            className="mt-1 w-full rounded-md border border-line bg-paper px-2 py-1 text-sm text-ink focus:border-ink-25 focus:outline-none"
          />
        </div>
        <div className="flex flex-none flex-col items-start gap-1 lg:pt-5">
          <button type="button" onClick={save} disabled={saving} className="btn-primary px-3 py-1 text-xs">
            {saving ? "保存中…" : "保存处理结果"}
          </button>
          {message ? (
            <span role="status" className="text-xs text-pos">
              {message}
            </span>
          ) : null}
          {error ? (
            <span role="alert" className="text-xs text-neg">
              {error}
            </span>
          ) : null}
        </div>
      </div>
    </div>
  );
}

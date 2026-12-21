"use client";

// ===== R29 站内用户反馈：表单 + 入口 =====
// 约束：
//   - 仅登录用户可提交（服务端仍会校验会话与 RLS；访客/演示模式由 API 拒绝）；
//   - 类型/模块固定枚举，内容 5–2000 字符，评分可选 1–5；
//   - 提交中禁用 + 同步 ref 闸门防重复；成功后显示明确成功状态；
//   - 失败按服务端错误码给本地化提示，并展示可引用的 requestId（不含敏感内容）。

import { useId, useRef, useState, type FormEvent } from "react";
import { useTranslations } from "next-intl";
import Modal from "@/components/dashboard/Modal";
import {
  FEEDBACK_CONTENT_MAX,
  FEEDBACK_CONTENT_MIN,
  FEEDBACK_MODULES,
  FEEDBACK_TYPES,
  type FeedbackModule,
  type FeedbackType,
} from "@/lib/feedback/constants";

const ERROR_KEY_BY_CODE: Record<string, string> = {
  CONTENT_TOO_SHORT: "errShort",
  CONTENT_TOO_LONG: "errLong",
  INVALID_TYPE: "errInvalid",
  INVALID_MODULE: "errInvalid",
  INVALID_RATING: "errInvalid",
  DUPLICATE_FEEDBACK: "errDuplicate",
  RATE_LIMITED: "errRateLimited",
  AUTH_REQUIRED: "errAuth",
  DEMO_MODE: "errDemo",
  FEEDBACK_SUBMIT_FAILED: "errGeneric",
};

type FormStatus = "idle" | "submitting" | "success" | "error";

export function FeedbackForm({ module }: { module: FeedbackModule }) {
  const t = useTranslations("dashboard.feedback");
  const uid = useId();
  const [type, setType] = useState<FeedbackType>("bug");
  const [content, setContent] = useState("");
  const [rating, setRating] = useState("");
  const [status, setStatus] = useState<FormStatus>("idle");
  const [errorKey, setErrorKey] = useState<string | null>(null);
  const [requestId, setRequestId] = useState<string | null>(null);
  const inFlight = useRef(false);

  // 模块标识由调用方固定传入且必须在白名单内（不允许自由文本）
  const safeModule: FeedbackModule = FEEDBACK_MODULES.includes(module) ? module : "other";
  const trimmed = content.trim();
  const tooShort = trimmed.length < FEEDBACK_CONTENT_MIN;
  const tooLong = trimmed.length > FEEDBACK_CONTENT_MAX;
  const submitting = status === "submitting";

  const handleSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (inFlight.current) return;
    if (tooShort) {
      setErrorKey("errShort");
      setRequestId(null);
      setStatus("error");
      return;
    }
    if (tooLong) {
      setErrorKey("errLong");
      setRequestId(null);
      setStatus("error");
      return;
    }
    inFlight.current = true;
    setStatus("submitting");
    setErrorKey(null);
    setRequestId(null);
    try {
      const res = await fetch("/api/feedback", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          type,
          content: trimmed,
          rating: rating === "" ? null : Number(rating),
          module: safeModule,
        }),
      });
      const json = (await res.json().catch(() => null)) as
        | { data?: { id?: string }; code?: string; requestId?: string }
        | null;
      if (res.ok && json?.data?.id) {
        setStatus("success");
        setContent("");
        setRating("");
        return;
      }
      const code = typeof json?.code === "string" ? json.code : "";
      setErrorKey(ERROR_KEY_BY_CODE[code] ?? "errGeneric");
      setRequestId(typeof json?.requestId === "string" ? json.requestId : null);
      setStatus("error");
    } catch {
      setErrorKey("errNetwork");
      setRequestId(null);
      setStatus("error");
    } finally {
      inFlight.current = false;
    }
  };

  if (status === "success") {
    return (
      <div className="rounded-md border border-pos/30 bg-pos/5 px-4 py-4">
        <div role="status" className="font-sans text-sm font-semibold text-ink">
          {t("successTitle")}
        </div>
        <p className="mt-1 font-sans text-xs leading-5 text-ink-60">{t("successDesc")}</p>
        <button
          type="button"
          onClick={() => {
            setStatus("idle");
            setErrorKey(null);
          }}
          className="btn-secondary mt-4"
        >
          {t("submitAnother")}
        </button>
      </div>
    );
  }

  return (
    <form onSubmit={handleSubmit} noValidate className="space-y-4">
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <div>
          <label htmlFor={`${uid}-type`} className="font-sans text-xs text-ink-60">
            {t("typeLabel")}
          </label>
          <select
            id={`${uid}-type`}
            value={type}
            onChange={(e) => setType(e.target.value as FeedbackType)}
            disabled={submitting}
            className="mt-2 w-full rounded-md border border-line bg-card px-3 py-2 font-sans text-sm text-ink focus:border-ink-25 focus:outline-none"
          >
            {FEEDBACK_TYPES.map((option) => (
              <option key={option} value={option}>
                {t(`typeOptions.${option}`)}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label htmlFor={`${uid}-rating`} className="font-sans text-xs text-ink-60">
            {t("ratingLabel")}
          </label>
          <select
            id={`${uid}-rating`}
            value={rating}
            onChange={(e) => setRating(e.target.value)}
            disabled={submitting}
            className="mt-2 w-full rounded-md border border-line bg-card px-3 py-2 font-sans text-sm text-ink focus:border-ink-25 focus:outline-none"
          >
            <option value="">{t("ratingNone")}</option>
            {[5, 4, 3, 2, 1].map((n) => (
              <option key={n} value={String(n)}>
                {t("ratingOption", { n })}
              </option>
            ))}
          </select>
        </div>
      </div>

      <div>
        <label htmlFor={`${uid}-content`} className="font-sans text-xs text-ink-60">
          {t("contentLabel")}
        </label>
        <textarea
          id={`${uid}-content`}
          value={content}
          onChange={(e) => setContent(e.target.value)}
          disabled={submitting}
          rows={4}
          maxLength={FEEDBACK_CONTENT_MAX}
          placeholder={t("contentPlaceholder")}
          aria-describedby={`${uid}-hint`}
          className="mt-2 w-full rounded-md border border-line bg-card px-3 py-2 font-sans text-sm leading-6 text-ink placeholder:text-ink-40 focus:border-ink-25 focus:outline-none"
        />
        <div
          id={`${uid}-hint`}
          className="mt-1 flex items-center justify-between font-sans text-xs text-ink-40"
        >
          <span>{t("contentHint", { min: FEEDBACK_CONTENT_MIN, max: FEEDBACK_CONTENT_MAX })}</span>
          <span className="font-mono">
            {content.length}/{FEEDBACK_CONTENT_MAX}
          </span>
        </div>
      </div>

      {status === "error" && errorKey && (
        <div role="alert" className="rounded-md border border-neg/40 bg-neg/5 px-3 py-2">
          <p className="font-sans text-xs leading-5 text-neg">{t(errorKey)}</p>
          {requestId ? (
            <p className="mt-1 font-mono text-xs text-ink-40">
              {t("requestIdLabel", { id: requestId })}
            </p>
          ) : null}
        </div>
      )}

      <div className="flex items-center justify-end gap-3">
        <button type="submit" disabled={submitting} className="btn-primary">
          {submitting ? t("submitting") : t("submit")}
        </button>
      </div>
    </form>
  );
}

interface FeedbackLauncherProps {
  module: FeedbackModule;
  /** card = 工作台底部带说明的反馈卡片；button = 仅按钮（打开弹窗表单） */
  variant?: "button" | "card";
}

/** 反馈入口：按钮/卡片 → 弹窗内 FeedbackForm（Dashboard 等位置复用） */
export function FeedbackLauncher({ module, variant = "button" }: FeedbackLauncherProps) {
  const t = useTranslations("dashboard.feedback");
  const [open, setOpen] = useState(false);

  const button = (
    <button type="button" onClick={() => setOpen(true)} className="btn-secondary flex-none">
      {t("entryCta")}
    </button>
  );

  return (
    <>
      {variant === "card" ? (
        <div className="flex flex-col items-start justify-between gap-3 rounded-lg border border-line bg-card px-4 py-4 sm:flex-row sm:items-center">
          <div className="min-w-0">
            <h2 className="font-display text-base font-semibold text-ink">
              {t("dashboardEntryTitle")}
            </h2>
            <p className="mt-1 font-sans text-xs leading-5 text-ink-60">
              {t("dashboardEntryDesc")}
            </p>
          </div>
          {button}
        </div>
      ) : (
        button
      )}

      <Modal open={open} onClose={() => setOpen(false)} title={t("title")}>
        <p className="mb-4 font-sans text-xs leading-5 text-ink-60">{t("subtitle")}</p>
        <FeedbackForm module={module} />
      </Modal>
    </>
  );
}

"use client";

// ===== 编辑项目（名称可改，域名不可改）=====
// 真实 PATCH /api/projects?id=...：保存后 toast + router.refresh() 重新读取服务端数据。
// 防重复提交用同步 ref 闸门（disabled 挡不住同一 tick 的连续触发）。
// 项目卡片用 icon 变体（绝对定位，与删除按钮并列），详情页用 button 变体。

import { useId, useRef, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import Modal from "@/components/dashboard/Modal";
import { useToast } from "@/components/dashboard/Toast";

interface EditProjectButtonProps {
  projectId: string;
  name: string;
  domain: string;
  variant?: "icon" | "button";
}

function PencilIcon({ className }: { className: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
      <path
        d="M12 20h9M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5Z"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export default function EditProjectButton({
  projectId,
  name,
  domain,
  variant = "button",
}: EditProjectButtonProps) {
  const router = useRouter();
  const { show } = useToast();
  const t = useTranslations("dashboard.projectList");
  const tc = useTranslations("dashboard.common");
  const formId = useId();
  const inputId = useId();
  const hintId = useId();

  const [open, setOpen] = useState(false);
  const [editName, setEditName] = useState(name);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const inFlight = useRef(false);

  const openModal = () => {
    setEditName(name);
    setError(null);
    setOpen(true);
  };

  const closeModal = () => {
    if (inFlight.current) return;
    setOpen(false);
    setError(null);
  };

  const handleSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (inFlight.current) return;
    const trimmed = editName.trim();
    if (!trimmed) {
      setError(t("editNameRequired"));
      return;
    }
    if (trimmed.length > 100) {
      setError(t("nameTooLong"));
      return;
    }
    inFlight.current = true;
    setSaving(true);
    setError(null);
    try {
      const res = await fetch(`/api/projects?id=${encodeURIComponent(projectId)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: trimmed }),
      });
      const data = (await res.json().catch(() => ({}))) as { error?: string; code?: string };
      if (!res.ok) {
        const code = data.code;
        setError(
          code === "NAME_REQUIRED"
            ? t("editNameRequired")
            : code === "NAME_TOO_LONG"
              ? t("nameTooLong")
              : code === "DOMAIN_IMMUTABLE"
                ? t("domainImmutable")
                : code === "PROJECT_NOT_FOUND"
                  ? t("projectNotFound")
                  : t("editFailed")
        );
        return;
      }
      setOpen(false);
      show(t("updatedToast"), "success");
      router.refresh();
    } catch {
      setError(tc("networkError"));
    } finally {
      inFlight.current = false;
      setSaving(false);
    }
  };

  const unchanged = editName.trim() === name;

  return (
    <>
      {variant === "icon" ? (
        <button
          type="button"
          onClick={openModal}
          className="absolute right-11 top-3 flex h-7 w-7 items-center justify-center rounded-md text-ink-40 hover:bg-line-soft hover:text-ink"
          aria-label={t("editProject")}
          title={t("editProject")}
        >
          <PencilIcon className="h-4 w-4" />
        </button>
      ) : (
        <button
          type="button"
          onClick={openModal}
          className="btn-secondary inline-flex items-center gap-1.5"
        >
          <PencilIcon className="h-3.5 w-3.5" />
          {t("editProject")}
        </button>
      )}

      <Modal
        open={open}
        onClose={closeModal}
        title={t("editTitle")}
        footer={
          <>
            <button
              type="button"
              onClick={closeModal}
              disabled={saving}
              className="btn-secondary"
            >
              {tc("cancel")}
            </button>
            <button
              type="submit"
              form={formId}
              disabled={saving || !editName.trim() || unchanged}
              className="btn-primary"
            >
              {saving ? t("saving") : t("editCta")}
            </button>
          </>
        }
      >
        <form id={formId} onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label htmlFor={inputId} className="font-sans text-xs text-ink-60">
              {t("projectName")}
            </label>
            <input
              id={inputId}
              name="name"
              type="text"
              required
              maxLength={100}
              value={editName}
              onChange={(e) => {
                setEditName(e.target.value);
                if (error) setError(null);
              }}
              disabled={saving}
              placeholder={t("projectNamePlaceholder")}
              className="mt-2 w-full rounded-md border border-line bg-card px-3 py-2 font-sans text-sm text-ink placeholder:text-ink-40 focus:border-ink-25 focus:outline-none disabled:opacity-60"
            />
          </div>
          <div>
            <label htmlFor={`${inputId}-domain`} className="font-sans text-xs text-ink-60">
              {t("domain")}
            </label>
            <input
              id={`${inputId}-domain`}
              type="text"
              value={domain}
              readOnly
              disabled
              aria-describedby={hintId}
              className="mt-2 w-full rounded-md border border-line bg-line-soft px-3 py-2 font-mono text-sm text-ink-60"
            />
            <p id={hintId} className="mt-2 font-sans text-xs text-ink-40">
              {t("editDomainHint")}
            </p>
          </div>
          {error ? (
            <p role="alert" className="font-sans text-xs text-neg">
              {error}
            </p>
          ) : null}
        </form>
      </Modal>
    </>
  );
}

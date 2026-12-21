// ===== R29 用户反馈枚举/长度常量（客户端与服务端共用；不含任何服务端依赖） =====

export const FEEDBACK_TYPES = ["bug", "feature", "experience", "other"] as const;
export type FeedbackType = (typeof FEEDBACK_TYPES)[number];

export const FEEDBACK_MODULES = [
  "dashboard",
  "audit",
  "reports",
  "keywords",
  "competitors",
  "settings",
  "other",
] as const;
export type FeedbackModule = (typeof FEEDBACK_MODULES)[number];

export const FEEDBACK_STATUSES = ["new", "in_progress", "resolved"] as const;
export type FeedbackStatus = (typeof FEEDBACK_STATUSES)[number];

export const FEEDBACK_CONTENT_MIN = 5;
export const FEEDBACK_CONTENT_MAX = 2000;
export const FEEDBACK_NOTE_MAX = 1000;

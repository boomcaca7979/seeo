// ===== R29 第一方产品事件客户端辅助（仅会话事件 + 认证失败上报）=====
// 产品行为事件默认由服务端权威写入；客户端只允许「认证成功后会话已存在」的
// signup_completed / login_completed 两件事在此触发，且服务端会重新校验 Session
// 并自行确定用户身份与时间（客户端字段一律不信任）。
// 所有调用都是 fire-and-forget：失败静默，绝不影响登录/注册业务。

export type ClientProductEvent = "signup_completed" | "login_completed";
export type ClientProductError = "SIGNUP_FAILED" | "LOGIN_FAILED";

function postProductEvent(body: Record<string, unknown>): void {
  if (typeof window === "undefined") return;
  try {
    void fetch("/api/product/events", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      keepalive: true,
    }).catch(() => {
      // 遥测失败不影响业务
    });
  } catch {
    // 遥测失败不影响业务
  }
}

/** 注册/登录成功后触发（服务端按 Session 确定身份；幂等） */
export function recordClientProductEvent(event: ClientProductEvent): void {
  postProductEvent({ type: "event", event });
}

/** 注册/登录失败上报（服务端白名单仅接受 SIGNUP_FAILED / LOGIN_FAILED，不携带任何输入） */
export function reportClientAuthFailure(code: ClientProductError): void {
  postProductEvent({ type: "error", code });
}

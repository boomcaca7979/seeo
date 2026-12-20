import { requireAuthOrDemo, type PlanTier } from "@/lib/auth";
import { isAuthEnabled } from "@/lib/auth-config";
import { authenticateApiKey } from "./api-key-auth";
import { McpNormalizedError } from "./errors";

export interface ToolAuthContext {
  /** Turso 业务数据归属键（tursoUserId）——MCP 工具用它访问本地业务表 */
  userId: string;
  /** Supabase Auth 域用户 id（authUserId）——Supabase projects/profiles 查询必须用它 */
  authUserId?: string | null;
  plan: PlanTier;
  scopes: string[];
  baseUrl: string;
  authMode: "session" | "api-key" | "demo";
}

export async function createMcpContext(request: Request): Promise<ToolAuthContext> {
  const authHeader = request.headers.get("authorization");
  const bearer = authHeader?.match(/^Bearer\s+(.+)$/i)?.[1] ?? request.headers.get("x-api-key");
  if (bearer) {
    const key = await authenticateApiKey(bearer);
    if (!key) throw new McpNormalizedError("AUTH_REQUIRED", "A valid SeeO API key is required.");
    // API key 记录的 user_id 属 Turso 身份域；查 Supabase profiles/项目归属需要反查 authUserId
    const { resolveAuthUserIdFromTurso } = await import("@/lib/identity/context");
    let authUserId: string | null = null;
    try {
      authUserId = await resolveAuthUserIdFromTurso(key.userId);
    } catch {
      authUserId = null;
    }
    const { getUserPlan } = await import("@/lib/billing");
    const plan = authUserId ? (await getUserPlan(authUserId)).effectivePlan : "free";
    return {
      userId: key.userId,
      authUserId,
      plan,
      scopes: key.scopes,
      baseUrl: new URL(request.url).origin,
      authMode: "api-key",
    };
  }
  const auth = await requireAuthOrDemo();
  if (!auth.allowed) throw new McpNormalizedError("AUTH_REQUIRED", "A SeeO session or API key is required.");
  if (isAuthEnabled) {
    const { requireTursoIdentity } = await import("@/lib/identity/require-turso");
    const turso = requireTursoIdentity(auth);
    if (!turso.ok) {
      throw new McpNormalizedError(
        "NOT_CONFIGURED",
        "Turso identity is temporarily unavailable for this account.",
      );
    }
    return {
      userId: turso.userId,
      authUserId: auth.user?.id ?? null,
      plan: auth.plan,
      scopes: ["mcp:read"],
      baseUrl: new URL(request.url).origin,
      authMode: "session",
    };
  }
  return {
    userId: auth.user?.id ?? "demo-user",
    authUserId: auth.user?.id ?? "demo-user",
    plan: auth.plan,
    scopes: ["mcp:read"],
    baseUrl: new URL(request.url).origin,
    authMode: "demo",
  };
}

/** Enforce the scope attached to an API key (session callers receive mcp:read). */
export function requireScope(ctx: ToolAuthContext, scope: string): void {
  if (!ctx.scopes.includes(scope)) {
    throw new McpNormalizedError("PROJECT_ACCESS_DENIED", `The API key does not grant scope '${scope}'.`);
  }
}

/** Demo sessions must never be able to incur third-party provider costs. */
export function requireProviderAccess(ctx: ToolAuthContext): void {
  if (ctx.authMode === "demo") {
    throw new McpNormalizedError(
      "PROVIDER_ACCESS_DENIED",
      "Provider-backed MCP tools are unavailable in demo mode.",
    );
  }
}

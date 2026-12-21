import { createServer } from "@/lib/supabase/server";
import { getDashboardSession } from "@/lib/dashboard-session";
import { resolveIdentityContext } from "@/lib/identity/context";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { isAuthEnabled } from "@/lib/auth-config";
import ProjectList from "@/components/dashboard/ProjectList";
import ScopedOverview from "@/components/dashboard/ScopedOverview";
import { getWorkspaceDashboard, type WorkspaceDashboardData, type OverviewScope } from "@/lib/seo/workspace-overview";
import type { WorkspaceActionSummary } from "@/lib/seo/work-queue";
import Onboarding from "@/components/dashboard/Onboarding";
import {
  listProjectsWithMetrics,
  listProjectsWithMetricsForUser,
  listAlerts,
  countUnreadAlerts,
  getOnboardingFacts,
  type OnboardingFacts,
} from "@/lib/db";
import { OVERVIEW_SCOPE_COOKIE } from "@/lib/project-selector";
import { computeOnboardingGuide } from "@/lib/onboarding/guide";
import { recordOnboardingStarted } from "@/lib/analytics/product-events";
import { FeedbackLauncher } from "@/components/feedback/FeedbackForm";

// 演示模式下读 Turso/SQLite，避免 Vercel 构建期静态预渲染导致 router.refresh() 拿到旧快照
export const dynamic = "force-dynamic";

/**
 * 首页数据：概览 + 增长机会面板。
 * 两者共用同一次队列构建（getWorkspaceDashboard），不再对同一批项目各跑一遍。
 * 任何失败都降级为"无数据"，绝不阻塞工作台渲染。
 */
async function loadDashboardData(
  userId: string,
  projects: Array<{ id: number; domain: string }>
): Promise<WorkspaceDashboardData> {
  try {
    return await getWorkspaceDashboard(userId, projects);
  } catch {
    const actionSummary: WorkspaceActionSummary = {
      open: 0,
      inProgress: 0,
      fixedClaimed: 0,
      verifiedResolved: 0,
      auditedDomains: 0,
      topAction: null,
      growth: {
        counts: { regain: 0, capture: 0, improve: 0 },
        top: [],
        gaps: [],
      },
    };
    return {
      overview: {
        hasProjects: projects.length > 0,
        hasAudit: false,
        auditedDomains: 0,
        audit: null,
        counts: { open: 0, in_progress: 0, fixed_claimed: 0, verified_resolved: 0, dismissed: 0 },
        auditCounts: { open: 0, in_progress: 0, fixed_claimed: 0, verified_resolved: 0, dismissed: 0 },
        auditPriority: { P0: 0, P1: 0, P2: 0 },
        verification: { pass: 0, fail: 0, inconclusive: 0, pending: 0 },
        tasks: [],
        trend: null,
        gaps: ["no_completed_audit"],
      },
      actionSummary,
    };
  }
}

/**
 * 概况页 SSR 数据范围（2026-10 单项目模式）：
 * 按范围 cookie 把 SSR 数据收敛到「当前项目」自己的聚合；cookie 缺失/非法时回退
 * 「全部项目」（客户端 ScopedOverview 挂载后会按顶部项目上下文纠正到当前项目）。
 * cookie 只是范围选择，不携带授权语义：项目必须命中当前用户自己的项目列表，
 * 否则一律回退，绝不为伪造的 id 取数据。
 */
function resolveInitialScope(
  cookieValue: string,
  projects: Array<{ id: number; domain: string }>,
  /** 鉴权模式：UUID → domain（来自本人 Supabase 项目列表）；演示模式传 null */
  domainByUuid: Map<string, string> | null
): { scope: OverviewScope; scopedProjects: Array<{ id: number; domain: string }> } {
  if (!cookieValue || cookieValue === "all") {
    return { scope: { kind: "all" }, scopedProjects: projects };
  }
  if (domainByUuid) {
    const domain = domainByUuid.get(cookieValue);
    const matched = domain ? projects.find((p) => p.domain === domain) : undefined;
    if (matched) return { scope: { kind: "project", id: cookieValue }, scopedProjects: [matched] };
  } else {
    const matched = projects.find((p) => String(p.id) === cookieValue);
    if (matched) return { scope: { kind: "project", id: cookieValue }, scopedProjects: [matched] };
  }
  return { scope: { kind: "all" }, scopedProjects: projects };
}

/** 首次使用引导的真实业务事实；读取失败返回 null（不伪造进度、不阻塞页面） */
async function loadOnboardingFactsSafe(userId: string): Promise<OnboardingFacts | null> {
  try {
    return await getOnboardingFacts(userId);
  } catch {
    return null;
  }
}

/** 工作台首屏：范围边界（头部 + 可视化概览 + 增长机会面板）→ 项目与预警明细（跨项目列表） */
function WorkbenchBody({
  displayName,
  projects,
  alerts,
  unread,
  dashboard,
  initialScope,
}: {
  displayName: string;
  projects: Awaited<ReturnType<typeof listProjectsWithMetrics>>;
  alerts: Awaited<ReturnType<typeof listAlerts>>;
  unread: number;
  dashboard: WorkspaceDashboardData;
  initialScope: OverviewScope;
}) {
  return (
    <>
      <ScopedOverview
        initialScope={initialScope}
        initialOverview={dashboard.overview}
        initialActionSummary={dashboard.actionSummary}
        displayName={displayName}
        totalProjects={projects.length}
        unreadAlertCount={unread}
      />
      <ProjectList projects={projects} alerts={alerts} />
      <section className="dash-container px-6 pb-10 sm:px-8">
        <FeedbackLauncher module="dashboard" variant="card" />
      </section>
    </>
  );
}

export default async function WorkbenchPage() {
  const cookieStore = await cookies();
  const scopeCookie = cookieStore.get(OVERVIEW_SCOPE_COOKIE)?.value ?? "";

  // 演示模式：直接读 SQLite
  if (!isAuthEnabled) {
    const ts = await getTranslations("dashboard.sidebar");
    const projects = await listProjectsWithMetrics("demo-user");
    // 无项目时显示首次使用 Onboarding，跳过 alerts/预警区块
    if (projects.length === 0) {
      return <Onboarding displayName={ts("demoUser")} mode="demo" />;
    }
    const alerts = await listAlerts("demo-user", 50);
    const unread = await countUnreadAlerts("demo-user");
    const scopedAll = projects.map((p) => ({ id: Number(p.id), domain: p.domain }));
    const { scope: initialScope, scopedProjects } = resolveInitialScope(scopeCookie, scopedAll, null);
    // 概览与增长机会面板共用一次队列构建（范围为当前项目时只构建该项目的队列）
    const dashboard = await loadDashboardData("demo-user", scopedProjects);
    return (
      <WorkbenchBody
        displayName={ts("demoUser")}
        projects={projects}
        alerts={alerts}
        unread={unread}
        dashboard={dashboard}
        initialScope={initialScope}
      />
    );
  }

  // 身份与展示字段与 layout 共享同一次查询（@/lib/dashboard-session）：
  // 此前 layout 与本页面各打一次 /auth/v1/user + profiles，登录后的首屏要串行等两轮。
  const session = await getDashboardSession();

  if (!session.userId) {
    // 上游不可用与「确实未登录」都跳登录（故障即登出，绝不放行工作台内容），
    // 只有前者带可重试标记，避免把基础设施故障说成用户凭据的问题。
    redirect(
      `/login?redirect=${encodeURIComponent("/app")}${
        session.authUnavailable ? "&auth=unavailable" : ""
      }`
    );
  }

  const supabase = await createServer();
  // 双身份（策略 B）：session.userId 是 authUserId（Supabase 域，RLS 会话）；
  // Turso 业务面（项目指标 / 告警 / 概况）必须用解析后的 tursoUserId。
  const tursoIdentity = await resolveIdentityContext(session.userId);
  if (!tursoIdentity.tursoAvailable || !tursoIdentity.tursoUserId) {
    // fail-closed：映射解析不可用时 Turso 面拒绝渲染（不降级写入 authUserId 名下）
    redirect(`/login?redirect=${encodeURIComponent("/app")}&auth=identity_unavailable`);
  }
  const userId = tursoIdentity.tursoUserId!;
  const displayName = session.displayName;

  // 查询当前用户的项目（Supabase RLS 自动按 user_id 过滤）
  const { data: userProjects } = await supabase
    .from("projects")
    .select("id, name, domain, created_at")
    .order("created_at", { ascending: true });

  // 用 domain 关联本地 SQLite/Turso 获取指标
  const projects = await listProjectsWithMetricsForUser(userId, userProjects ?? []);

  // R29 首次使用动态引导：进度只来自真实业务事实（项目数 + 审计/报告/处理/复测记录）
  const onboardingFacts = await loadOnboardingFactsSafe(userId);

  // 无项目时显示首次使用 Onboarding
  if (projects.length === 0) {
    await recordOnboardingStarted(userId);
    return (
      <>
        <Onboarding
          displayName={displayName}
          mode="live"
          projectCount={0}
          facts={onboardingFacts}
        />
        <section className="dash-container px-6 pb-10 sm:px-8">
          <FeedbackLauncher module="dashboard" variant="card" />
        </section>
      </>
    );
  }

  // 已有项目但尚未达成首次价值（成功审计 + 真实打开对应报告）：继续按真实状态引导下一步；
  // 事实读取失败时不拦截用户，按正常工作台渲染（不拿故障状态冒充「未完成」）。
  if (onboardingFacts) {
    const guide = computeOnboardingGuide(onboardingFacts, projects.length);
    if (!guide.firstValueReached) {
      await recordOnboardingStarted(userId);
      return (
        <>
          <Onboarding
            displayName={displayName}
            mode="live"
            projectCount={projects.length}
            facts={onboardingFacts}
          />
          <section className="dash-container px-6 pb-10 sm:px-8">
            <FeedbackLauncher module="dashboard" variant="card" />
          </section>
        </>
      );
    }
  }

  const scopedAll = projects.map((p) => ({ id: Number(p.id), domain: p.domain }));
  // UUID → domain 映射来自本人项目列表（RLS 过滤），同时是范围 cookie 的所有权凭证
  const domainByUuid = new Map(
    (userProjects ?? []).map((p) => [p.id as string, p.domain as string]),
  );
  const { scope: initialScope, scopedProjects } = resolveInitialScope(scopeCookie, scopedAll, domainByUuid);

  // 登录后的首屏等待（2026-10-21）：这三件事互不依赖——告警列表、未读数都只按
  // userId 取，概览/队列只需上面已同步算好的 scopedProjects。此前是三次串行 await，
  // 在「远程 Supabase + 远程 Turso」下每个往返都直接叠加进用户等待的空白里。
  // 有真实依赖的链路（项目 → 指标 → 队列）保持原顺序，不做投机并行。
  const [alerts, unread, dashboard] = await Promise.all([
    listAlerts(userId, 50),
    countUnreadAlerts(userId),
    // 概览与增长机会面板共用一次队列构建（范围为当前项目时只构建该项目的队列）
    loadDashboardData(userId, scopedProjects),
  ]);


  return (
    <WorkbenchBody
      displayName={displayName}
      projects={projects}
      alerts={alerts}
      unread={unread}
      dashboard={dashboard}
      initialScope={initialScope}
    />
  );
}

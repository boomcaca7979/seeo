"use client";

import { useEffect, useId, useState, useCallback, useRef, useMemo } from "react";
import {
  CartesianGrid,
  Line,
  LineChart,
  Legend,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { useTranslations, useLocale } from "next-intl";
import Link from "next/link";
import { useToast } from "@/components/dashboard/Toast";
import Modal from "@/components/dashboard/Modal";
import { normalizeCompetitorDomain } from "@/lib/competitor-domain";
import { handleBillingError, resolveApiErrorMessage, readUiLocale } from "@/lib/billing-error-client";
import {
  COMMON_GRID_PROPS,
  COMMON_XAXIS_PROPS,
  CHART_TOOLTIP_STYLE,
  CHART_TOOLTIP_LABEL_STYLE,
  CHART_TOOLTIP_ITEM_STYLE,
} from "@/components/dashboard/chart-theme";
import ChartCard from "@/components/dashboard/charts/ChartCard";
import SOVGroupBars from "@/components/dashboard/charts/SOVGroupBars";
import CompetitorRankBars, { CompetitorRankRow } from "@/components/dashboard/charts/CompetitorRankBars";
import PageHeader from "@/components/viz/PageHeader";
import MetricCard from "@/components/viz/MetricCard";
import { DataTable, THead, Th, TBody, TR, TD } from "@/components/viz/DataTable";
import { SELECTED_PROJECT_KEY, PROJECT_CHANGED_EVENT, loadProjectList } from "@/lib/project-selector";
import { formatNumber, intlLocale } from "@/lib/ui-locale";
import { useDialogA11y } from "@/lib/useDialogA11y";

interface Competitor {
  id: number;
  /** SQLite 竞品记录内部整数 id（非前端项目 UUID） */
  project_id: number;
  domain: string;
  name: string | null;
  created_at: string;
}

interface TrackedKeyword {
  id: number;
  keyword: string;
  location: string;
  device: "PC" | "移动端";
  domain: string;
}

interface RankResult {
  competitor_id: number;
  domain: string;
  rank: number | null;
  target_url: string | null;
  checked_at: string;
  is_self: boolean;
}

interface RanksData {
  keyword: string;
  keyword_id: number;
  domain: string;
  results: RankResult[];
  fromCache: boolean;
  /** 数据已超过 24h：仍可展示，但必须与最新数据区分 */
  stale?: boolean;
  /** 库里没有可比数据（或已过期），需要用户显式点击刷新才会请求上游 */
  needsRefresh?: boolean;
  /** 本批结果里最新的抓取时间（SQLite datetime 或 ISO 字符串） */
  checkedAt?: string | null;
}

/** 排名区提示：区分「读取失败」与「刷新失败」，两者的可执行动作不同 */
interface RanksNotice {
  kind: "read" | "refresh";
  message: string;
}

interface UsageInfo {
  used: number;
  limit: number;
  month: string;
}

// ===== 关键词差距（区域 C，/api/competitors/gap 只读展示）=====
type GapCategory = "shared" | "weaklyOwned" | "competitorOnly" | "projectOnly";

interface CompetitorGapKeyword {
  keyword: string;
  location: string;
  device: string;
  projectRank: number | null;
  projectUrl: string | null;
  competitorRank: number | null;
  competitorUrl: string | null;
  rankGap: number | null;
  category: GapCategory;
  searchVolume: number | null;
  difficulty: number | null;
  cpc: number | null;
  competition: number | null;
  intent: string | null;
}

interface CompetitorGapData {
  competitor: { domain: string; registrableDomain: string; id: number };
  summary: {
    analyzedKeywords: number;
    shared: number;
    weaklyOwned: number;
    competitorOnly: number;
    projectOnly: number;
  };
  keywords: CompetitorGapKeyword[];
  warnings: string[];
}

type GapSortMode = "opportunity" | "keyword" | "projectRank" | "competitorRank" | "gap" | "volume" | "kd";

interface SOVItem {
  domain: string;
  score: number;
  percentage: number;
  avgRank: number | null;
  top10Count: number;
  keywordCount: number;
}

interface SOVData {
  projectDomain: string;
  totalKeywords: number;
  analyzedKeywords: number;
  competitorCount: number;
  sov: SOVItem[];
}

// 排名颜色：1-3 绿 / 4-10 琥珀 / >10 或 未上榜 灰
function rankColor(rank: number | null): string {
  if (rank === null) return "text-ink-40";
  if (rank <= 3) return "text-pos";
  if (rank <= 10) return "text-warn";
  return "text-neg";
}

function rankText(rank: number | null): string {
  if (rank === null) return "—";
  return `#${rank}`;
}

/**
 * 数据时间：SQLite datetime 或 ISO 字符串 → 本地可读时间；解析失败时不显示（不编造时间）。
 * 无时区后缀按 UTC 解释，与 ranks 路由 24h 新鲜度判断（toEpochMs）用同一套约定，
 * 否则界面显示的时间与"是否过期"的判断会互相矛盾。
 */
function formatCheckedAt(raw: string | null | undefined, locale: "en" | "zh"): string | null {
  if (!raw) return null;
  const iso = /Z|[+-]\d{2}:?\d{2}$/.test(raw) ? raw : `${raw.replace(" ", "T")}Z`;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  return date.toLocaleString(intlLocale(locale), { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });
}

// SOV 百分比颜色：≥50% 绿 / 30-49% 琥珀 / <30% 红
function sovColor(pct: number): string {
  if (pct >= 50) return "text-pos";
  if (pct >= 30) return "text-warn";
  return "text-neg";
}

function sovBarColor(pct: number): string {
  if (pct >= 50) return "bg-pos";
  if (pct >= 30) return "bg-warn";
  return "bg-neg";
}

/** gap 设备值（API 返回 "desktop"/"mobile"）→ 展示文案 */
function gapDeviceLabel(device: string, locale: "en" | "zh"): string {
  if (device === "desktop") return "PC";
  if (device === "mobile") return locale === "zh" ? "移动端" : "Mobile";
  return device;
}

/** CSV 组装 + 下载（UTF-8 BOM + CRLF，Excel 中文兼容）；缺失值传 null → 空串，不写 0 */
function downloadCsvFile(filename: string, header: string[], rows: Array<Array<string | number | null>>) {
  const esc = (value: string | number | null) => {
    const s = value === null || value === undefined ? "" : String(value);
    return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const lines = [header, ...rows].map((cells) => cells.map(esc).join(","));
  const blob = new Blob([`\uFEFF${lines.join("\r\n")}`], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

// 地区/城市显示名（仅 UI 展示；API location 参数值保持中文原值不变）
const LOCALE_DISPLAY: Record<"en" | "zh", Record<string, string>> = {
  zh: {},
  en: {
    "中国": "China", "美国": "United States", "英国": "United Kingdom",
    "日本": "Japan", "香港": "Hong Kong", "台湾": "Taiwan",
    "北京": "Beijing", "上海": "Shanghai", "广州": "Guangzhou", "深圳": "Shenzhen",
    "纽约": "New York", "洛杉矶": "Los Angeles", "芝加哥": "Chicago",
    "伦敦": "London", "曼彻斯特": "Manchester", "东京": "Tokyo", "大阪": "Osaka", "台北": "Taipei",
  },
};

export default function CompetitorsPage() {
  const t = useTranslations("dashboard.competitors");
  const tc = useTranslations("dashboard.common");
  const locale = useLocale() as "en" | "zh";
  const display = (name: string) => LOCALE_DISPLAY[locale][name] ?? name;
  const { show, Toast } = useToast();

  const [projectId, setProjectId] = useState<string | null>(null);
  const [projectDomain, setProjectDomain] = useState<string>("");

  // 竞品列表
  const [competitors, setCompetitors] = useState<Competitor[]>([]);
  const [compLoading, setCompLoading] = useState(true);
  const [addDomain, setAddDomain] = useState("");
  const [addName, setAddName] = useState("");
  const [adding, setAdding] = useState(false);
  const [deleteId, setDeleteId] = useState<number | null>(null);
  // 编辑竞品（域名 / 名称）
  const [editTarget, setEditTarget] = useState<Competitor | null>(null);
  const [editDomain, setEditDomain] = useState("");
  const [editName, setEditName] = useState("");
  const [editSaving, setEditSaving] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);
  const editInFlightRef = useRef(false);
  // BUG-24：删除二次确认是自绘遮层（未走共享 Modal），补齐 dialog 语义与焦点管理
  const deleteTitleId = useId();
  const deletePanelRef = useDialogA11y(deleteId !== null, () => setDeleteId(null));

  // 关键词列表（项目下）
  const [keywords, setKeywords] = useState<TrackedKeyword[]>([]);
  const [selectedKeywordId, setSelectedKeywordId] = useState<number | null>(null);

  // 排名数据
  const [ranks, setRanks] = useState<RanksData | null>(null);
  const [ranksLoading, setRanksLoading] = useState(false);
  const [ranksNotice, setRanksNotice] = useState<RanksNotice | null>(null);

  // SOV
  const [sov, setSov] = useState<SOVData | null>(null);
  const [sovLoading, setSovLoading] = useState(false);

  // 关键词差距（区域 C）：GET 是纯读已存数据，但仅由用户显式点击触发，
  // 不随页面自动加载（enrich 默认 true，生产环境会按 DataForSEO 语义补全指标）
  const [gapCompetitorId, setGapCompetitorId] = useState<number | null>(null);
  const [gapData, setGapData] = useState<CompetitorGapData | null>(null);
  const [gapLoading, setGapLoading] = useState(false);
  const [gapError, setGapError] = useState<string | null>(null);
  const [gapCategory, setGapCategory] = useState<"all" | GapCategory>("all");
  const [gapSortMode, setGapSortMode] = useState<GapSortMode>("opportunity");

  // 用量
  const [usage, setUsage] = useState<UsageInfo | null>(null);

  // 读取 localStorage 选中的项目 + 监听 Topbar 项目切换事件
  useEffect(() => {
    if (typeof window === "undefined") return;

    const applyStored = () => {
      // 项目 id 统一 string（鉴权模式 UUID / 演示模式整数），不做 Number() 转换
      const stored = window.localStorage.getItem(SELECTED_PROJECT_KEY);
      if (stored) {
        setProjectId((prev) => (prev === stored ? prev : stored));
      }
    };

    // 首次挂载：读取 localStorage（推迟到下一帧避免 effect 同步路径 setState）
    const tid = window.setTimeout(applyStored, 0);

    // 监听 Topbar 切换项目的自定义事件（同 tab 通知，payload id 为 string）
    const onProjectChanged = (e: Event) => {
      const detail = (e as CustomEvent<{ id: string }>).detail;
      if (detail && typeof detail.id === "string" && detail.id) {
        setProjectId((prev) => (prev === detail.id ? prev : detail.id));
      }
    };
    window.addEventListener(PROJECT_CHANGED_EVENT, onProjectChanged);

    // 跨 tab 切换时 storage 事件也能触发
    window.addEventListener("storage", applyStored);

    return () => {
      window.clearTimeout(tid);
      window.removeEventListener(PROJECT_CHANGED_EVENT, onProjectChanged);
      window.removeEventListener("storage", applyStored);
    };
  }, []);

  // 拉取竞品列表（pid 为前端项目 id string：UUID 或演示模式整数）
  const loadCompetitors = useCallback(async (pid: string) => {
    setCompLoading(true);
    try {
      const res = await fetch(`/api/competitors?project_id=${pid}`, { cache: "no-store" });
      const json = await res.json();
      if (res.ok) {
        setCompetitors(json.data ?? []);
        if (json.usage) setUsage(json.usage);
      } else {
        show(tc("loadFailed"), "error");
      }
    } catch {
      show(tc("networkError"), "error");
    } finally {
      setCompLoading(false);
    }
  }, [show, tc]);

  // 拉取项目追踪关键词
  const loadKeywords = useCallback(async () => {
    try {
      const res = await fetch("/api/tracking", { cache: "no-store" });
      const json = await res.json();
      if (res.ok) {
        const all: TrackedKeyword[] = json.data ?? [];
        // 只取当前项目域名下的关键词
        const filtered = projectDomain
          ? all.filter((k) => k.domain === projectDomain)
          : all;
        setKeywords(filtered);
        // BUG-21：selectedKeywordId 不能进 useCallback 依赖 —— 这个回调自己会写它，
        // 于是「拉词 → 选中第一个 → 回调换引用 → projectDomain effect 重跑」，
        // 同一次进页面打两次 GET /api/tracking。改用函数式 setState 只补空位。
        if (filtered.length > 0) {
          setSelectedKeywordId((cur) => cur ?? filtered[0].id);
        }
        if (json.usage) setUsage(json.usage);
      } else {
        show(tc("loadFailed"), "error");
      }
    } catch {
      show(tc("networkError"), "error");
    }
  }, [projectDomain, show, tc]);

  // 拉取 SOV（pid 为前端项目 id string）
  const loadSov = useCallback(async (pid: string) => {
    setSovLoading(true);
    try {
      const res = await fetch(`/api/competitors/sov?project_id=${pid}`, { cache: "no-store" });
      const json = await res.json();
      if (res.ok) {
        setSov(json.data);
        if (json.usage) setUsage(json.usage);
      } else {
        show(tc("loadFailed"), "error");
      }
    } catch {
      show(tc("networkError"), "error");
    } finally {
      setSovLoading(false);
    }
  }, [show, tc]);

  // 项目变化时拉取竞品 + SOV（推迟到下一帧避免 effect 同步路径 setState）
  useEffect(() => {
    if (projectId === null) return;
    const tid = window.setTimeout(() => {
      // 切换项目时重置关联状态，避免旧项目数据残留
      setProjectDomain("");
      setCompetitors([]);
      setKeywords([]);
      setSelectedKeywordId(null);
      setRanks(null);
      setRanksNotice(null);
      setSov(null);
      setGapCompetitorId(null);
      setGapData(null);
      setGapError(null);
      void loadCompetitors(projectId);
      void loadSov(projectId);
    }, 0);
    return () => window.clearTimeout(tid);
  }, [projectId, loadCompetitors, loadSov]);

  // 项目变化时直接拉取项目域名（不再依赖竞品列表推断）
  useEffect(() => {
    if (projectId === null) return;
    let cancelled = false;
    (async () => {
      try {
        // 共享取数入口：与 Topbar / 其他页面并发调用时只发一次 /api/projects
        const json = await loadProjectList();
        if (cancelled) return;
        if (json.ok) {
          const proj = (json.data ?? []).find(
            (p: { id: string; domain: string }) => p.id === projectId
          );
          if (proj) setProjectDomain(proj.domain);
        }
      } catch {
        // ignore
      }
    })();
    return () => { cancelled = true; };
  }, [projectId, show, tc]);

  // projectDomain 变化时拉取关键词
  useEffect(() => {
    if (!projectDomain) return;
    const tid = window.setTimeout(() => {
      void loadKeywords();
    }, 0);
    return () => window.clearTimeout(tid);
  }, [projectDomain, loadKeywords]);

  // 添加竞品
  const handleAddCompetitor = async (e: React.FormEvent) => {
    e.preventDefault();
    const dm = addDomain.trim().replace(/^https?:\/\//, "").replace(/^www\./, "");
    if (!dm) {
      show(t("errDomain"), "error");
      return;
    }
    if (!projectId) {
      show(t("errNoProject"), "error");
      return;
    }
    setAdding(true);
    try {
      const res = await fetch("/api/competitors", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          project_id: projectId,
          domain: dm,
          name: addName.trim() || undefined,
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        const { message } = handleBillingError(json, t("addFailed"));
        show(message, "error");
        return;
      }
      show(t("added", { domain: dm }), "success");
      setAddDomain("");
      setAddName("");
      if (json.usage) setUsage(json.usage);
      await loadCompetitors(projectId);
    } catch (err) {
      show(`${tc("networkError")} ${(err as Error).message}`, "error");
    } finally {
      setAdding(false);
    }
  };

  const openEditCompetitor = (c: Competitor) => {
    setEditTarget(c);
    setEditDomain(c.domain);
    setEditName(c.name ?? "");
    setEditError(null);
  };

  const closeEditCompetitor = () => {
    if (editInFlightRef.current) return;
    setEditTarget(null);
    setEditError(null);
  };

  const handleEditCompetitor = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editTarget || editInFlightRef.current) return;
    const rawDomain = editDomain.trim();
    const normalized = normalizeCompetitorDomain(rawDomain);
    if (!normalized) {
      setEditError(t("errInvalidDomain"));
      return;
    }
    const name = editName.trim();
    if (name.length > 100) {
      setEditError(t("errNameTooLong"));
      return;
    }
    if (normalized === editTarget.domain && name === (editTarget.name ?? "")) {
      setEditTarget(null);
      setEditError(null);
      return;
    }
    editInFlightRef.current = true;
    setEditSaving(true);
    setEditError(null);
    try {
      const res = await fetch(`/api/competitors?id=${editTarget.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ domain: normalized, name }),
      });
      let json: Record<string, unknown> | null = null;
      try { json = (await res.json()) as Record<string, unknown>; } catch { /* 非 JSON 错误响应 */ }
      if (!res.ok) {
        const code = typeof json?.code === "string" ? json.code : "";
        const byCode: Record<string, string> = {
          INVALID_DOMAIN: t("errInvalidDomain"),
          COMPETITOR_EXISTS: t("errDuplicate"),
          SELF_COMPETITOR: t("errSelf"),
          NAME_TOO_LONG: t("errNameTooLong"),
          COMPETITOR_NOT_FOUND: t("errNotFound"),
          PROJECT_IMMUTABLE: t("errProjectImmutable"),
        };
        const message = byCode[code] ?? handleBillingError(json ?? {}, t("editFailed")).message;
        setEditError(message);
        show(message, "error");
        return;
      }
      const updated = json?.data as Competitor | undefined;
      show(t("updated", { domain: updated?.domain ?? normalized }), "success");
      if (json?.usage) setUsage(json.usage as UsageInfo);
      setEditTarget(null);
      setEditError(null);
      if (projectId) {
        await loadCompetitors(projectId);
        await loadSov(projectId);
      }
    } catch (err) {
      const message = `${tc("networkError")} ${(err as Error).message}`;
      setEditError(message);
      show(message, "error");
    } finally {
      editInFlightRef.current = false;
      setEditSaving(false);
    }
  };

  // 删除竞品
  const handleDeleteCompetitor = async (id: number) => {
    try {
      const res = await fetch(`/api/competitors?id=${id}`, { method: "DELETE" });
      const json = await res.json();
      if (!res.ok) {
        const { message } = handleBillingError(json, t("deleteFailed"));
        show(message, "error");
        return;
      }
      show(t("deleted"), "success");
      if (json.usage) setUsage(json.usage);
      if (projectId) {
        await loadCompetitors(projectId);
        await loadSov(projectId);
      }
    } catch (err) {
      show(`${tc("networkError")} ${(err as Error).message}`, "error");
    }
  };

  // 刷新排名（用户显式动作：唯一会请求上游 SerpApi 的入口）
  const ranksRefreshRef = useRef(false);
  const handleRefreshRanks = async () => {
    if (selectedKeywordId === null) {
      show(t("errNoKeyword"), "info");
      return;
    }
    if (competitors.length === 0) {
      show(t("errNoCompetitors"), "info");
      return;
    }
    // 刷新进行中不重复发起：disabled 要等 React 提交后才生效，同一 tick 内的连点只能靠 ref 挡住
    if (ranksLoading || ranksRefreshRef.current) return;
    ranksRefreshRef.current = true;
    setRanksLoading(true);
    try {
      const res = await fetch("/api/competitors/ranks", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ keyword_id: selectedKeywordId }),
      });
      const json = await res.json();
      if (!res.ok) {
        // billing code（日/月度额度）→ 本地化文案 + 升级引导；
        // 上游额度（UPSTREAM_QUOTA）等非 billing code 只给准确原因，不弹升级窗。
        const { message } = handleBillingError(json, t("refreshFailed"));
        show(message, "error");
        // 失败原因常驻显示，且不销毁已展示的旧数据（旧数据仍带它自己的时间标记）
        setRanksNotice({ kind: "refresh", message });
        return;
      }
      setRanks(json.data);
      setRanksNotice(null);
      if (json.usage) setUsage(json.usage);
      if (json.data?.fromCache) {
        show(t("cacheHit"), "info");
      } else {
        show(t("refreshed"), "success");
      }
      // 刷新 SOV
      if (projectId) await loadSov(projectId);
    } catch (err) {
      const message = `${tc("networkError")} ${(err as Error).message}`;
      show(message, "error");
      setRanksNotice({ kind: "refresh", message });
    } finally {
      ranksRefreshRef.current = false;
      setRanksLoading(false);
    }
  };

  // 读取已入库的对比结果：GET 是纯读操作（不请求上游、不消耗额度），
  // 每次新读取都会取消上一个在途请求，避免旧关键词/旧项目的结果覆盖新状态。
  const ranksAbortRef = useRef<AbortController | null>(null);
  const loadRanks = useCallback(async (keywordId: number) => {
    ranksAbortRef.current?.abort();
    const controller = new AbortController();
    ranksAbortRef.current = controller;
    setRanksLoading(true);
    setRanksNotice(null);
    try {
      const res = await fetch(`/api/competitors/ranks?keyword_id=${keywordId}`, {
        cache: "no-store",
        signal: controller.signal,
      });
      const json = await res.json();
      if (controller.signal.aborted) return;
      if (res.ok) {
        setRanks(json.data);
        if (json.usage) setUsage(json.usage);
      } else {
        // 读取失败按真实 code 显示本地化原因；
        // 读操作不消耗额度，因此不走 handleBillingError（不弹升级窗，避免误导付费）
        setRanks(null);
        setRanksNotice({ kind: "read", message: resolveApiErrorMessage(json, readUiLocale(), t("ranksLoadFailed")) });
      }
    } catch {
      if (controller.signal.aborted) return;
      setRanks(null);
      setRanksNotice({ kind: "read", message: tc("networkError") });
    } finally {
      if (!controller.signal.aborted) setRanksLoading(false);
    }
  }, [t, tc]);

  const ranksFetchRef = useRef<number | null>(null);
  useEffect(() => {
    if (selectedKeywordId === null) {
      // 切换项目 / 清空关键词：取消在途读取并重置展示状态
      ranksFetchRef.current = null;
      ranksAbortRef.current?.abort();
      const tid = window.setTimeout(() => {
        setRanks(null);
        setRanksNotice(null);
      }, 0);
      return () => window.clearTimeout(tid);
    }
    // 同一关键词只读一次：effect 因回调身份变化重跑、StrictMode 双挂载都不会重复请求
    if (ranksFetchRef.current === selectedKeywordId) return;
    ranksFetchRef.current = selectedKeywordId;
    const tid = window.setTimeout(() => {
      void loadRanks(selectedKeywordId);
    }, 0);
    return () => {
      window.clearTimeout(tid);
      // 让真正重新挂载（StrictMode）时仍能发起一次读取
      if (ranksFetchRef.current === selectedKeywordId) ranksFetchRef.current = null;
    };
  }, [selectedKeywordId, loadRanks]);

  // 读取失败后的重试：重发只读请求（同样不产生上游调用）
  const retryRanks = () => {
    if (selectedKeywordId === null) return;
    void loadRanks(selectedKeywordId);
  };

  // ===== 区域 C：关键词差距（只读 GET；显式点击触发，切竞品即取消上一个在途请求）=====
  const gapAbortRef = useRef<AbortController | null>(null);
  const loadGap = useCallback(async (pid: string, competitorId: number) => {
    gapAbortRef.current?.abort();
    const controller = new AbortController();
    gapAbortRef.current = controller;
    setGapLoading(true);
    setGapError(null);
    try {
      const res = await fetch(`/api/competitors/gap?project_id=${pid}&competitor_id=${competitorId}`, {
        cache: "no-store",
        signal: controller.signal,
      });
      const json = await res.json();
      if (controller.signal.aborted) return;
      if (res.ok) {
        setGapData(json.data);
        // gap 路由的 usage 是 {serpapi, dataforseo} 嵌套结构（其余竞品路由为扁平 serpapi 用量），
        // 只取 serpapi 部分与页面既有用量条口径对齐
        if (json.usage?.serpapi) setUsage(json.usage.serpapi);
      } else {
        // 纯读失败按真实 code 显示原因，不走 handleBillingError（读操作不消耗额度）
        setGapError(resolveApiErrorMessage(json, readUiLocale(), t("gapLoadFailed")));
      }
    } catch (err) {
      if (controller.signal.aborted) return;
      setGapError(`${tc("networkError")} ${(err as Error).message}`);
    } finally {
      if (!controller.signal.aborted) setGapLoading(false);
    }
  }, [t, tc]);

  const handleLoadGap = () => {
    if (!projectId) return;
    if (gapCompetitorId === null) {
      show(t("errNoCompetitors"), "info");
      return;
    }
    void loadGap(projectId, gapCompetitorId);
  };

  const retryGap = () => {
    if (projectId !== null && gapCompetitorId !== null) void loadGap(projectId, gapCompetitorId);
  };

  const usagePercent = usage ? (usage.used / usage.limit) * 100 : 0;
  const quotaExceeded = usage ? usage.used >= usage.limit : false;

  // 排名数据时间（GET 只读返回的 checkedAt 与 POST 刷新结果都用同一字段展示）
  const rankCheckedAt = ranks ? formatCheckedAt(ranks.checkedAt, locale) : null;

  // SOV 趋势图数据（基于当前 sov 结果，单点占位；历史数据需多次刷新积累）
  const sovTrendData = sov && sov.sov.length > 0
    ? [{
        day: new Date().toLocaleDateString(intlLocale(locale), { month: "2-digit", day: "2-digit" }),
        ...Object.fromEntries(sov.sov.map((s) => [s.domain, s.percentage])),
      }]
    : [];

  // SOV 柱状图数据（自己 vs 竞品）
  const sovBarData = sov
    ? sov.sov.map((s) => ({
        domain: s.domain,
        isSelf: s.domain === sov.projectDomain,
        sov: s.percentage,
      }))
    : [];

  // 排名对比柱状图数据（基于当前 ranks.results）
  const rankBarData: CompetitorRankRow[] = ranks && ranks.results.length > 0
    ? [{
        keyword: ranks.keyword,
        ranks: ranks.results.map((r) => ({
          domain: r.domain,
          isSelf: r.is_self,
          rank: r.rank,
        })),
      }]
    : [];

  // ===== 区域 C 派生：分类过滤 + 排序（null 永远排最后，不当作 0）=====
  const gapCategoryLabel = (c: GapCategory) => t(`gapCat_${c}`);
  const gapRows = useMemo(() => {
    if (!gapData) return [];
    const filtered = gapCategory === "all"
      ? gapData.keywords
      : gapData.keywords.filter((r) => r.category === gapCategory);
    if (gapSortMode === "opportunity") return filtered;
    const rows = [...filtered];
    const byMetric = (pick: (r: CompetitorGapKeyword) => number | null, dir: 1 | -1) =>
      (a: CompetitorGapKeyword, b: CompetitorGapKeyword) => {
        const av = pick(a);
        const bv = pick(b);
        if (av === null && bv === null) return a.keyword.localeCompare(b.keyword);
        if (av === null) return 1;
        if (bv === null) return -1;
        return (av - bv) * dir || a.keyword.localeCompare(b.keyword);
      };
    const cmp = {
      keyword: (a: CompetitorGapKeyword, b: CompetitorGapKeyword) => a.keyword.localeCompare(b.keyword),
      projectRank: byMetric((r) => r.projectRank, 1),
      competitorRank: byMetric((r) => r.competitorRank, 1),
      // 差距降序：竞品领先最多的机会词在前（正数 = 竞品更靠前）
      gap: byMetric((r) => r.rankGap, -1),
      volume: byMetric((r) => r.searchVolume, -1),
      kd: byMetric((r) => r.difficulty, 1),
    }[gapSortMode];
    return rows.sort(cmp);
  }, [gapData, gapCategory, gapSortMode]);

  const handleGapCsv = () => {
    if (!gapData) return;
    const header = [
      t("gapColKeyword"), t("gapColLocation"), t("gapColDevice"), t("gapColCategory"),
      t("gapColProjectRank"), t("gapColProjectUrl"), t("gapColCompetitorRank"), t("gapColCompetitorUrl"),
      t("gapColGap"), t("gapColVolume"), t("gapColKd"), t("gapColCpc"),
    ];
    const rows = gapRows.map((r) => [
      r.keyword,
      r.location,
      gapDeviceLabel(r.device, locale),
      gapCategoryLabel(r.category),
      r.projectRank,
      r.projectUrl,
      r.competitorRank,
      r.competitorUrl,
      r.rankGap,
      r.searchVolume,
      r.difficulty,
      r.cpc,
    ]);
    const safeDomain = gapData.competitor.domain.replace(/[^a-zA-Z0-9.-]/g, "") || "competitor";
    downloadCsvFile(`seeo-gap-${safeDomain}.csv`, header, rows);
  };

  return (
    <div className="dash-container p-4 lg:p-8">
      {/* 页头：统一 PageHeader（标题 + 副标题 + 元信息条） */}
      <PageHeader
        title={t("title")}
        meta={
          projectId !== null && projectDomain ? (
            <span>{projectDomain}</span>
          ) : null
        }
      />

      {/* 项目未选择提示 */}
      {projectId === null && (
        <div className="card-a mt-6 p-6 text-center">
          <div className="font-sans text-sm text-ink-40">
            {t("selectProjectFirst")}
          </div>
        </div>
      )}

      {/* SerpApi 额度用尽 banner */}
      {quotaExceeded && (
        <div className="mt-4 rounded-lg border border-neg/30 bg-neg/5 px-4 py-3 font-sans text-sm text-neg">
          {t("quotaExceeded", { used: formatNumber(usage?.used ?? 0, locale), limit: formatNumber(usage?.limit ?? 0, locale) })}
        </div>
      )}

      {projectId !== null && (
        <>
          {/* API 用量条 */}
          {usage && (
            <div className="card-a mt-4 flex items-center gap-3 px-4 py-2">
              <span className="font-mono text-xs font-semibold text-ink">
                {t("usageBar", { used: formatNumber(usage.used, locale), limit: formatNumber(usage.limit, locale) })}
              </span>
              <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-line-soft">
                <div
                  className={`h-full rounded-full transition-all ${usagePercent > 80 ? "bg-neg" : usagePercent > 70 ? "bg-warn" : "bg-pos"}`}
                  style={{ width: `${Math.min(100, usagePercent)}%` }}
                />
              </div>
              {usagePercent > 70 && (
                <span className="font-mono text-xs text-neg">{t("quotaTight")}</span>
              )}
              <span className="font-mono text-xs text-ink-40">
                {t("countsSummary", { competitors: formatNumber(competitors.length, locale), keywords: formatNumber(keywords.length, locale) })}
              </span>
            </div>
          )}

          {/* ===== 区域 A：管理竞品网站（只负责添加/查看/删除，不产生分析数据） ===== */}
          <div className="card-a mt-6 p-5">
            <div className="flex items-center justify-between">
              <h2 className="font-display text-lg font-semibold text-ink">
                {t("manageTitle")}
              </h2>
              <span className="font-mono text-xs text-ink-40">
                {t("competitorCount", { n: formatNumber(competitors.length, locale) })}
              </span>
            </div>

            {/* 添加表单：标签明确置于输入框上方，与列表在视觉上分离 */}
            <form onSubmit={handleAddCompetitor} className="mt-4">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-[minmax(0,1fr)_10rem_auto] sm:items-end">
                <div className="min-w-0">
                  <label htmlFor="competitor-domain-input" className="font-sans text-xs text-ink-40">
                    {t("domainLabel")}
                  </label>
                  <input
                    id="competitor-domain-input"
                    type="text"
                    value={addDomain}
                    onChange={(e) => setAddDomain(e.target.value)}
                    placeholder={t("domainPlaceholder")}
                    className="mt-1.5 w-full rounded-md border border-line bg-card px-3 py-2 font-mono text-sm text-ink placeholder:text-ink-40 focus:border-ink-25 focus:outline-none"
                  />
                </div>
                <div className="min-w-0">
                  <label htmlFor="competitor-name-input" className="font-sans text-xs text-ink-40">
                    {t("namePlaceholder")}
                  </label>
                  <input
                    id="competitor-name-input"
                    type="text"
                    value={addName}
                    onChange={(e) => setAddName(e.target.value)}
                    className="mt-1.5 w-full rounded-md border border-line bg-card px-3 py-2 font-sans text-sm text-ink focus:border-ink-25 focus:outline-none"
                  />
                </div>
                <button
                  type="submit"
                  disabled={adding || quotaExceeded}
                  className="btn-primary h-10 disabled:opacity-60"
                >
                  {adding ? t("adding") : t("addBtn")}
                </button>
              </div>
            </form>

            {/* 已添加竞品列表：独立子区块，与表单以分隔线 + 小标题明确分层 */}
            <div className="mt-5 border-t border-line-soft pt-4">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-semibold text-ink">{t("addedListTitle")}</h3>
                <span className="font-mono text-xs text-ink-40">
                  {t("competitorCount", { n: formatNumber(competitors.length, locale) })}
                </span>
              </div>
              <div className="mt-2">
                {compLoading ? (
                  <div className="space-y-2">
                    {[1, 2].map((i) => (
                      <div key={i} className="h-10 rounded-md bg-line-soft" />
                    ))}
                  </div>
                ) : competitors.length === 0 ? (
                  <div className="py-5 text-center font-mono text-xs text-ink-40">
                    {t("noCompetitors")}
                  </div>
                ) : (
                  <ul className="divide-y divide-line-soft">
                    {competitors.map((c) => {
                      // 真实状态：SOV 由已比较关键词的排名数据计算——
                      // 域名出现在 SOV 结果中 = 该竞品已参与过对比
                      const compared = !!sov?.sov.some((s) => s.domain === c.domain);
                      return (
                        <li key={c.id} className="flex items-center gap-3 py-3">
                          <span className="min-w-0 flex-1 truncate font-mono text-sm text-ink" title={c.domain}>
                            {c.domain}
                          </span>
                          {c.name && (
                            <span className="hidden shrink-0 font-sans text-xs text-ink-40 sm:inline">
                              {c.name}
                            </span>
                          )}
                          <span
                            className={`shrink-0 whitespace-nowrap rounded-full px-2 py-0.5 font-mono text-xs ${
                              compared ? "bg-pos/10 text-pos" : "bg-line-soft text-ink-40"
                            }`}
                          >
                            {compared ? t("compStatusCompared") : t("compStatusPending")}
                          </span>
                          <button
                            onClick={() => openEditCompetitor(c)}
                            className="shrink-0 rounded px-1.5 py-1 font-sans text-xs text-ink-40 transition-colors hover:bg-line-soft hover:text-ink"
                            aria-label={t("editAria", { domain: c.domain })}
                          >
                            {t("editAction")}
                          </button>
                          <button
                            onClick={() => setDeleteId(c.id)}
                            className="shrink-0 rounded px-1.5 py-1 font-sans text-xs text-ink-40 transition-colors hover:bg-neg/10 hover:text-neg"
                            aria-label={t("deleteAria", { domain: c.domain })}
                          >
                            {locale === "zh" ? "删除" : "Delete"} ×
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </div>
            </div>

            {/* 下一步引导（真实状态，不伪装分析）：添加竞品只保存域名，
                对比需要用户选择关键词并刷新排名；无关键词时引导去位置追踪 */}
            {!compLoading && (
              <div className="mt-4 flex flex-wrap items-center gap-2 rounded-lg border border-line-soft bg-line-soft/40 px-3 py-2 font-sans text-xs text-ink-60">
                <span className="font-mono uppercase tracking-wide text-ink-40">
                  {locale === "zh" ? "下一步" : "Next"}
                </span>
                {competitors.length === 0 ? (
                  <span>{t("nextStepNoCompetitor")}</span>
                ) : keywords.length === 0 ? (
                  <>
                    <span>{t("nextStepNoKeyword")}</span>
                    <Link
                      href={`/app/position-tracking?domain=${encodeURIComponent(projectDomain)}`}
                      className="font-mono text-xs text-brand hover:underline"
                    >
                      → {t("nextStepNoKeywordLink")}
                    </Link>
                  </>
                ) : (
                  <span>{t("nextStepReady")}</span>
                )}
              </div>
            )}
          </div>

          {/* ===== 区域 B：竞品对比分析（核心功能：选关键词 → 刷新排名并对比 → 看结果） ===== */}
          <div className="card-a mt-6 p-5">
            <h2 className="font-display text-lg font-semibold text-ink">
              {t("compareSectionTitle")}
            </h2>

            <div className="mt-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <div className="flex min-w-0 items-center gap-2">
                <label htmlFor="competitor-keyword-select" className="font-mono text-xs text-ink-40">{t("keywordLabel")}</label>
                <select
                  id="competitor-keyword-select"
                  value={selectedKeywordId ?? ""}
                  onChange={(e) => setSelectedKeywordId(Number(e.target.value))}
                  className="min-w-0 max-w-full rounded-md border border-line bg-card px-3 py-2 font-mono text-sm text-ink focus:border-ink-25 focus:outline-none"
                >
                  {keywords.length === 0 ? (
                    <option value="">{t("noKeywords")}</option>
                  ) : (
                    keywords.map((k) => (
                      <option key={k.id} value={k.id}>
                        {k.keyword} · {display(k.location)} · {k.device === "PC" ? "PC" : locale === "zh" ? "移动端" : "Mobile"}
                      </option>
                    ))
                  )}
                </select>
              </div>
              <button
                onClick={handleRefreshRanks}
                disabled={ranksLoading || selectedKeywordId === null || competitors.length === 0 || quotaExceeded}
                className="btn-secondary disabled:opacity-60"
              >
                {ranksLoading ? t("refreshing") : t("refreshBtn")}
              </button>
            </div>

            {/* 数据状态提示：读取失败 / 刷新失败的真实原因常驻显示，
                并按失败来源给出对应动作（重读 vs 重新刷新） */}
            {!ranksLoading && ranksNotice && (
              <div
                role="status"
                aria-live="polite"
                className="mt-4 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-neg/25 bg-neg/5 px-3 py-2"
              >
                <span className="font-mono text-xs text-neg">{ranksNotice.message}</span>
                <button
                  type="button"
                  onClick={ranksNotice.kind === "read" ? retryRanks : handleRefreshRanks}
                  className="btn-secondary"
                >
                  {ranksNotice.kind === "read" ? t("retryBtn") : t("refreshBtn")}
                </button>
              </div>
            )}

            {/* SERP 交叉对比表格：仅在加载中 / 有排名行 / 需要空态引导时渲染，避免说明文案删除后留下空框 */}
            {(ranksLoading || (ranks && ranks.results.length > 0) || competitors.length === 0 || keywords.length === 0) && (
            <div className="mt-4 overflow-hidden rounded-lg border border-line-soft">
              {ranksLoading ? (
                <div className="space-y-2 p-3">
                  {[1, 2, 3].map((i) => (
                    <div key={i} className="flex items-center gap-3 px-4 py-3">
                      <div className="h-3.5 w-1/4 rounded bg-line-soft" />
                      <div className="h-3.5 w-12 rounded bg-line-soft" />
                      <div className="h-3.5 w-12 rounded bg-line-soft" />
                    </div>
                  ))}
                </div>
              ) : ranks && ranks.results.length > 0 ? (
                <DataTable minWidthRem={44}>
                  <THead>
                    <Th width="14rem">{t("thDomain")}</Th>
                    <Th width="6rem">{t("thRank")}</Th>
                    <Th>{t("thUrl")}</Th>
                    <Th width="8rem">{t("thStatus")}</Th>
                  </THead>
                  <TBody>
                    {ranks.results.map((r) => {
                      const selfRank = ranks.results.find((x) => x.is_self)?.rank ?? null;
                      const isCompBetter = r.is_self
                        ? false
                        : (r.rank !== null && (selfRank === null || r.rank < selfRank));
                      const isSelfBetter = r.is_self
                        ? false
                        : (selfRank !== null && (r.rank === null || selfRank < r.rank));
                      return (
                        <TR
                          key={`${r.competitor_id}-${r.domain}`}
                          className={`transition-colors hover:bg-line-soft/50 ${
                            r.is_self ? "bg-brand/5" : ""
                          }`}
                        >
                          <TD>
                            <div className="flex items-center gap-2">
                              <span className={`truncate font-mono text-sm ${r.is_self ? "font-semibold text-brand" : "text-ink"}`}>
                                {r.domain}
                              </span>
                              {r.is_self && (
                                <span className="badge-warn whitespace-nowrap">{t("selfBadge")}</span>
                              )}
                            </div>
                          </TD>
                          <TD
                            numeric
                            className={isCompBetter ? "bg-warn/5" : isSelfBetter ? "bg-pos/5" : ""}
                          >
                            <span className={`text-base font-semibold ${rankColor(r.rank)}`}>
                              {rankText(r.rank)}
                            </span>
                          </TD>
                          <TD>
                            {r.target_url ? (
                              <a
                                href={r.target_url}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="block max-w-xs truncate font-mono text-xs text-brand hover:text-brand-deep hover:underline"
                                title={r.target_url}
                              >
                                {r.target_url}
                              </a>
                            ) : (
                              <span className="font-mono text-xs text-ink-40">—</span>
                            )}
                          </TD>
                          <TD>
                            {r.is_self ? (
                              <span className="font-mono text-xs text-ink-40 whitespace-nowrap">{t("statusBaseline")}</span>
                            ) : isCompBetter ? (
                              <span className="font-mono text-xs text-neg whitespace-nowrap">{t("statusAhead")}</span>
                            ) : isSelfBetter ? (
                              <span className="font-mono text-xs text-pos whitespace-nowrap">{t("statusBehind")}</span>
                            ) : (
                              <span className="font-mono text-xs text-ink-40 whitespace-nowrap">{t("statusTied")}</span>
                            )}
                          </TD>
                        </TR>
                      );
                    })}
                  </TBody>
                </DataTable>
              ) : competitors.length === 0 ? (
                <div className="px-4 py-10 text-center">
                  <div className="font-mono text-xs text-ink-40">{t("emptyAddFirst")}</div>
                </div>
              ) : (
                <div className="flex flex-col items-center gap-3 px-4 py-10 text-center">
                  <div className="font-mono text-xs text-ink-40">{t("emptyNoKeywords")}</div>
                  <Link href={`/app/position-tracking?domain=${encodeURIComponent(projectDomain)}`} className="btn-primary">
                    {t("addKeywordsCta")}
                  </Link>
                  <span className="font-mono text-xs text-ink-40">
                    → {t("nextStepNoKeywordLink")}
                  </span>
                </div>
              )}
            </div>
            )}

            {/* 表格底部统计：仅在真有排名行时展示数据状态（无缓存时不得谎称"实时数据"） */}
            {ranks && ranks.results.length > 0 && (
              <div className="mt-3 flex flex-wrap items-center justify-between gap-2 font-mono text-xs text-ink-40">
                <span>
                  {t("tableKeyword", { keyword: ranks.keyword })} ·{" "}
                  {ranks.stale ? t("staleHint") : ranks.fromCache ? t("cachedHint") : t("liveHint")}
                  {rankCheckedAt && ` · ${t("checkedAtHint", { time: rankCheckedAt })}`}
                </span>
                <span>
                  {t("domainsCompared", { n: formatNumber(ranks.results.length, locale) })}
                </span>
              </div>
            )}
          </div>

          {/* SOV 概览卡（统一 MetricCard） */}
          <div className="mt-6 grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
            {sovLoading ? (
              [1, 2, 3, 4].map((i) => (
                <div key={i} className="card-a p-4">
                  <div className="h-3 w-20 rounded bg-line-soft" />
                  <div className="mt-2 h-8 w-24 rounded bg-line-soft" />
                </div>
              ))
            ) : sov && sov.sov.length > 0 ? (
              <>
                {/* 我的 SOV */}
                {(() => {
                  const mySov = sov.sov.find((s) => s.domain === sov.projectDomain) ?? sov.sov[0];
                  const pct = mySov.percentage;
                  return (
                    <MetricCard
                      hintStyle="plain"
                      label={t("mySov")}
                      value={`${pct}%`}
                      tone={pct >= 50 ? "pos" : pct >= 30 ? "warn" : "neg"}
                      caption={t("mySovDetail", { score: formatNumber(mySov.score, locale), keywords: formatNumber(mySov.keywordCount, locale) })}
                    />
                  );
                })()}
                {/* Top 10 关键词数（label 键沿用 top3Keywords，文案已修正为 Top 10 与数值一致；0 为中性不用正向色） */}
                <MetricCard
                  hintStyle="plain"
                  label={t("top3Keywords")}
                  value={(() => {
                    const my = sov.sov.find((s) => s.domain === sov.projectDomain);
                    return my?.top10Count ?? 0;
                  })()}
                  tone={(() => {
                    const my = sov.sov.find((s) => s.domain === sov.projectDomain);
                    return (my?.top10Count ?? 0) > 0 ? "pos" : undefined;
                  })()}
                />
                {/* 平均排名（无排名时诚实降级，不用 0 冒充） */}
                <MetricCard
                  hintStyle="plain"
                  label={t("myAvgRank")}
                  value={(() => {
                    const my = sov.sov.find((s) => s.domain === sov.projectDomain);
                    return my?.avgRank !== null && my?.avgRank !== undefined ? `#${my.avgRank}` : null;
                  })()}
                  unavailableLabel="—"
                />
                {/* 竞品数量 */}
                <MetricCard
                  hintStyle="plain"
                  label={t("competitorCountLabel")}
                  value={sov.competitorCount}
                  caption={t("analyzedKeywords", { analyzed: formatNumber(sov.analyzedKeywords, locale), total: formatNumber(sov.totalKeywords, locale) })}
                />
              </>
            ) : (
              <div className="card-a col-span-full p-6 text-center">
                <div className="font-mono text-xs text-ink-40">
                  {t("noSov")}
                </div>
              </div>
            )}
          </div>

          {/* 图表区：SOV 柱状图 + 排名对比柱状图 */}
          {sov && sov.sov.length > 0 && (
            <div className="mt-6 grid grid-cols-1 gap-4 lg:grid-cols-12">
              <ChartCard
                title={t("sovChartTitle")}
                height={Math.max(220, sovBarData.length * 32 + 80)}
                className="lg:col-span-6"
              >
                <SOVGroupBars data={sovBarData} />
              </ChartCard>
              <ChartCard
                title={t("rankChartTitle")}
                subtitle={ranks ? t("rankChartSubtitle", { keyword: ranks.keyword }) : undefined}
                height={Math.max(220, rankBarData.length * 40 + 80)}
                className="lg:col-span-6"
              >
                <CompetitorRankBars data={rankBarData} />
              </ChartCard>
            </div>
          )}

          {/* SOV 排名对比表 */}
          {sov && sov.sov.length > 0 && (
            <div className="card-a mt-6 overflow-hidden">
              <div className="border-b border-line-soft px-5 py-3">
                <h2 className="font-display text-lg font-semibold text-ink">
                  {t("sovDetailTitle")}
                </h2>
              </div>
              <DataTable minWidthRem={46}>
                <THead>
                  <Th width="14rem">{t("thDomain")}</Th>
                  <Th width="10rem">{t("thSov")}</Th>
                  <Th width="7rem">{t("thScore")}</Th>
                  <Th width="7rem">{t("thAvgRank")}</Th>
                  <Th width="7rem">{t("thTop10")}</Th>
                  <Th width="7rem">{t("thKeywords")}</Th>
                </THead>
                <TBody>
                  {sov.sov.map((s) => {
                    const isSelf = s.domain === sov.projectDomain;
                    return (
                      <TR
                        key={s.domain}
                        className={`transition-colors hover:bg-line-soft/50 ${
                          isSelf ? "bg-brand/5" : ""
                        }`}
                      >
                        <TD>
                          <div className="flex items-center gap-2">
                            <span className={`truncate font-mono text-sm ${isSelf ? "font-semibold text-brand" : "text-ink"}`}>
                              {s.domain}
                            </span>
                            {isSelf && <span className="badge-warn whitespace-nowrap">{t("selfBadge")}</span>}
                          </div>
                        </TD>
                        <TD>
                          <div className="flex items-center gap-2">
                            <span className={`font-mono text-sm font-semibold ${sovColor(s.percentage)}`}>
                              {s.percentage}%
                            </span>
                            <div className="h-1 w-16 overflow-hidden rounded-full bg-line-soft">
                              <div
                                className={`h-full rounded-full ${sovBarColor(s.percentage)}`}
                                style={{ width: `${Math.min(100, s.percentage)}%` }}
                              />
                            </div>
                          </div>
                        </TD>
                        <TD numeric className="text-ink-60">{s.score}</TD>
                        <TD numeric>
                          <span className={`font-mono text-sm font-semibold ${rankColor(s.avgRank)}`}>
                            {s.avgRank !== null ? `#${s.avgRank}` : "—"}
                          </span>
                        </TD>
                        <TD numeric className="text-ink-60">{s.top10Count}</TD>
                        <TD numeric className="text-ink-60">{s.keywordCount}</TD>
                      </TR>
                    );
                  })}
                </TBody>
              </DataTable>
            </div>
          )}

          {/* SOV 趋势图 */}
          {sov && sov.sov.length > 0 && (
            <div className="card-a mt-6 p-5">
              <div className="flex items-center justify-between">
                <div>
                  <h2 className="font-display text-lg font-semibold text-ink">
                    {t("sovTrendTitle")}
                  </h2>
                </div>
              </div>
              <div className="mt-4 h-64">
                {sovTrendData.length > 0 && sov.sov.length > 1 ? (
                  <ResponsiveContainer width="100%" height="100%">
                    <LineChart data={sovTrendData} margin={{ top: 10, right: 10, bottom: 0, left: -20 }}>
                      <CartesianGrid {...COMMON_GRID_PROPS} />
                      <XAxis dataKey="day" {...COMMON_XAXIS_PROPS} />
                      <YAxis
                        domain={[0, 100]}
                        tick={{ fontSize: 11, fontFamily: "JetBrains Mono, monospace", fill: "#7A766E" }}
                        axisLine={{ stroke: "#E8E4D7" }}
                        tickLine={false}
                      />
                      <Tooltip
                        contentStyle={CHART_TOOLTIP_STYLE}
                        labelStyle={CHART_TOOLTIP_LABEL_STYLE}
                        itemStyle={CHART_TOOLTIP_ITEM_STYLE}
                        formatter={(v) => [`${v}%`, "SOV"]}
                      />
                      <Legend
                        wrapperStyle={{ fontSize: 11, fontFamily: "JetBrains Mono, monospace", paddingTop: 8 }}
                      />
                      {sov.sov.map((s) => (
                        <Line
                          key={s.domain}
                          type="monotone"
                          dataKey={s.domain}
                          stroke={s.domain === sov.projectDomain ? "#C98A0A" : "#7A766E"}
                          strokeWidth={s.domain === sov.projectDomain ? 2.5 : 1.5}
                          dot={{ r: 3 }}
                          isAnimationActive={false}
                        />
                      ))}
                    </LineChart>
                  </ResponsiveContainer>
                ) : (
                  <div className="flex h-full items-center justify-center font-mono text-xs text-ink-40">
                    {sov.sov.length <= 1
                      ? t("trendNeedCompetitor")
                      : t("trendNoHistory")}
                  </div>
                )}
              </div>
            </div>
          )}

          {/* ===== 区域 C：关键词差距（只读已存数据；universe = 项目已追踪关键词，不是全市场关键词库）===== */}
          <div className="card-a mt-6 p-5">
            <h2 className="font-display text-lg font-semibold text-ink">
              {t("gapTitle")}
            </h2>

            <div className="mt-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <div className="flex min-w-0 items-center gap-2">
                <label htmlFor="gap-competitor-select" className="font-mono text-xs text-ink-40">{t("gapCompetitorLabel")}</label>
                <select
                  id="gap-competitor-select"
                  value={gapCompetitorId ?? ""}
                  onChange={(e) => setGapCompetitorId(e.target.value === "" ? null : Number(e.target.value))}
                  className="min-w-0 max-w-full rounded-md border border-line bg-card px-3 py-2 font-mono text-sm text-ink focus:border-ink-25 focus:outline-none"
                >
                  {competitors.length === 0 ? (
                    <option value="">{t("gapNoCompetitors")}</option>
                  ) : (
                    competitors.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.domain}{c.name ? ` · ${c.name}` : ""}
                      </option>
                    ))
                  )}
                </select>
              </div>
              <button
                onClick={handleLoadGap}
                disabled={gapLoading || competitors.length === 0}
                className="btn-secondary disabled:opacity-60"
              >
                {gapLoading ? t("gapLoading") : t("gapLoadBtn")}
              </button>
            </div>

            {/* 读取失败：显示真实原因，不销毁已展示的旧数据 */}
            {!gapLoading && gapError && (
              <div
                role="status"
                aria-live="polite"
                className="mt-4 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-neg/25 bg-neg/5 px-3 py-2"
              >
                <span className="font-mono text-xs text-neg">{gapError}</span>
                <button type="button" onClick={retryGap} className="btn-secondary">
                  {t("gapRetry")}
                </button>
              </div>
            )}

            {gapData && (
              <>
                <div className="mt-4 font-mono text-xs text-ink-60">
                  {t("gapSummaryLine", {
                    total: formatNumber(gapData.summary.analyzedKeywords, locale),
                    shared: formatNumber(gapData.summary.shared, locale),
                    weaklyOwned: formatNumber(gapData.summary.weaklyOwned, locale),
                    competitorOnly: formatNumber(gapData.summary.competitorOnly, locale),
                    projectOnly: formatNumber(gapData.summary.projectOnly, locale),
                  })}
                </div>
                {gapData.warnings.length > 0 && (
                  <p className="mt-2 font-mono text-xs text-warn">
                    {t("gapWarnings", { count: formatNumber(gapData.warnings.length, locale) })}：{gapData.warnings[0]}
                  </p>
                )}

                {/* 过滤 / 排序 / 导出 */}
                <div className="mt-4 flex flex-wrap items-center gap-3">
                  <div className="flex items-center gap-2">
                    <label htmlFor="gap-category-select" className="font-mono text-xs text-ink-40">{t("gapFilterCategory")}</label>
                    <select
                      id="gap-category-select"
                      value={gapCategory}
                      onChange={(e) => setGapCategory(e.target.value as "all" | GapCategory)}
                      className="min-w-0 max-w-full rounded-md border border-line bg-card px-3 py-2 font-mono text-sm text-ink focus:border-ink-25 focus:outline-none"
                    >
                      <option value="all">{t("gapFilterAll")}</option>
                      <option value="shared">{t("gapCat_shared")}</option>
                      <option value="weaklyOwned">{t("gapCat_weaklyOwned")}</option>
                      <option value="competitorOnly">{t("gapCat_competitorOnly")}</option>
                      <option value="projectOnly">{t("gapCat_projectOnly")}</option>
                    </select>
                  </div>
                  <div className="flex items-center gap-2">
                    <label htmlFor="gap-sort-select" className="font-mono text-xs text-ink-40">{t("gapSortLabel")}</label>
                    <select
                      id="gap-sort-select"
                      value={gapSortMode}
                      onChange={(e) => setGapSortMode(e.target.value as GapSortMode)}
                      className="min-w-0 max-w-full rounded-md border border-line bg-card px-3 py-2 font-mono text-sm text-ink focus:border-ink-25 focus:outline-none"
                    >
                      <option value="opportunity">{t("gapSortOpportunity")}</option>
                      <option value="keyword">{t("gapSortKeyword")}</option>
                      <option value="projectRank">{t("gapSortProjectRank")}</option>
                      <option value="competitorRank">{t("gapSortCompetitorRank")}</option>
                      <option value="gap">{t("gapSortGap")}</option>
                      <option value="volume">{t("gapSortVolume")}</option>
                      <option value="kd">{t("gapSortKd")}</option>
                    </select>
                  </div>
                  <button onClick={handleGapCsv} className="btn-secondary" title={t("gapExportCsvTitle")}>
                    {t("gapExportCsv")}
                  </button>
                </div>

                <div className="mt-4 overflow-hidden rounded-lg border border-line-soft">
                  {gapRows.length === 0 ? (
                    <div className="px-4 py-10 text-center font-mono text-xs text-ink-40">
                      {gapData.keywords.length === 0 ? t("gapEmptyRows") : t("gapFilteredEmpty")}
                    </div>
                  ) : (
                    <DataTable minWidthRem={56}>
                      <THead>
                        <Th>{t("gapColKeyword")}</Th>
                        <Th width="7rem">{t("gapColCategory")}</Th>
                        <Th align="right" width="6rem">{t("gapColProjectRank")}</Th>
                        <Th align="right" width="6rem">{t("gapColCompetitorRank")}</Th>
                        <Th align="right" width="6rem">
                          <span>{t("gapColGap")}</span>
                        </Th>
                        <Th align="right" width="6rem">{t("gapColVolume")}</Th>
                        <Th align="right" width="6rem">{t("gapColKd")}</Th>
                        <Th width="12rem">{t("gapColLinks")}</Th>
                      </THead>
                      <TBody>
                        {gapRows.map((r) => (
                          <TR
                            key={`${r.keyword}|${r.location}|${r.device}`}
                            className="transition-colors hover:bg-line-soft/50"
                          >
                            <TD>
                              <div className="font-sans text-sm font-medium text-ink">{r.keyword}</div>
                              <div className="mt-0.5 font-mono text-xs text-ink-40">
                                {display(r.location)} · {gapDeviceLabel(r.device, locale)}
                              </div>
                            </TD>
                            <TD>
                              <span
                                className={`whitespace-nowrap rounded-full px-2 py-0.5 font-mono text-xs ${
                                  r.category === "weaklyOwned" ? "bg-warn/10 text-warn"
                                  : r.category === "competitorOnly" ? "bg-neg/10 text-neg"
                                  : r.category === "projectOnly" ? "bg-pos/10 text-pos"
                                  : "bg-line-soft text-ink-60"
                                }`}
                              >
                                {gapCategoryLabel(r.category)}
                              </span>
                            </TD>
                            <TD numeric>
                              <span className={`text-base font-semibold ${rankColor(r.projectRank)}`}>
                                {rankText(r.projectRank)}
                              </span>
                              {r.projectUrl && (
                                <a
                                  href={r.projectUrl}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="mt-0.5 block max-w-[10rem] truncate font-mono text-xs text-brand hover:underline"
                                  title={r.projectUrl}
                                >
                                  {r.projectUrl.replace(/^https?:\/\//, "")}
                                </a>
                              )}
                            </TD>
                            <TD numeric>
                              <span className={`text-base font-semibold ${rankColor(r.competitorRank)}`}>
                                {rankText(r.competitorRank)}
                              </span>
                              {r.competitorUrl && (
                                <a
                                  href={r.competitorUrl}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="mt-0.5 block max-w-[10rem] truncate font-mono text-xs text-brand hover:underline"
                                  title={r.competitorUrl}
                                >
                                  {r.competitorUrl.replace(/^https?:\/\//, "")}
                                </a>
                              )}
                            </TD>
                            <TD numeric>
                              {r.rankGap === null ? (
                                <span className="font-mono text-sm text-ink-40">—</span>
                              ) : (
                                <span
                                  className={`font-mono text-sm font-semibold ${r.rankGap > 0 ? "text-neg" : r.rankGap < 0 ? "text-pos" : "text-ink-60"}`}
                                >
                                  {r.rankGap > 0 ? `+${r.rankGap}` : r.rankGap}
                                </span>
                              )}
                            </TD>
                            <TD numeric className="text-ink-60">
                              {r.searchVolume === null ? <span className="text-ink-40">—</span> : formatNumber(r.searchVolume, locale)}
                            </TD>
                            <TD numeric className="text-ink-60">
                              {r.difficulty === null ? <span className="text-ink-40">—</span> : formatNumber(r.difficulty, locale)}
                            </TD>
                            <TD>
                              <Link
                                href={`/app/position-tracking?keyword=${encodeURIComponent(r.keyword)}&domain=${encodeURIComponent(projectDomain)}`}
                                className="font-sans text-xs font-medium text-brand hover:underline"
                              >
                                {t("gapTrackView")} →
                              </Link>
                            </TD>
                          </TR>
                        ))}
                      </TBody>
                    </DataTable>
                  )}
                </div>
              </>
            )}
          </div>
        </>
      )}

      {/* 编辑竞品 */}
      <Modal
        open={editTarget !== null}
        onClose={closeEditCompetitor}
        title={t("editTitle")}
        footer={
          <>
            <button type="button" onClick={closeEditCompetitor} disabled={editSaving} className="btn-secondary disabled:opacity-60">{tc("cancel")}</button>
            <button type="submit" form="edit-competitor-form" disabled={editSaving} className="btn-primary disabled:opacity-60">{editSaving ? t("saving") : t("save")}</button>
          </>
        }
      >
        <form id="edit-competitor-form" onSubmit={handleEditCompetitor} className="space-y-4">
          <div>
            <label htmlFor="edit-competitor-domain" className="font-sans text-xs text-ink-40">{t("domainLabel")}</label>
            <input
              id="edit-competitor-domain"
              type="text"
              value={editDomain}
              onChange={(e) => { setEditDomain(e.target.value); setEditError(null); }}
              required
              placeholder={t("domainPlaceholder")}
              className="mt-1.5 w-full rounded-md border border-line bg-card px-3 py-2 font-mono text-sm text-ink placeholder:text-ink-40 focus:border-ink-25 focus:outline-none"
            />
            <p className="mt-1 font-sans text-xs text-ink-40">{t("editDomainHint")}</p>
          </div>
          <div>
            <label htmlFor="edit-competitor-name" className="font-sans text-xs text-ink-40">{t("editNameLabel")}</label>
            <input
              id="edit-competitor-name"
              type="text"
              value={editName}
              maxLength={100}
              onChange={(e) => { setEditName(e.target.value); setEditError(null); }}
              className="mt-1.5 w-full rounded-md border border-line bg-card px-3 py-2 font-sans text-sm text-ink placeholder:text-ink-40 focus:border-ink-25 focus:outline-none"
            />
          </div>
          {editError && <p role="alert" className="font-sans text-sm text-neg">{editError}</p>}
        </form>
      </Modal>

      {/* 删除二次确认 */}
      {deleteId !== null && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <div className="absolute inset-0 bg-black/40" onClick={() => setDeleteId(null)} aria-hidden />
          <div
            ref={deletePanelRef}
            role="dialog"
            aria-modal="true"
            aria-labelledby={deleteTitleId}
            tabIndex={-1}
            className="relative w-full max-w-sm rounded-lg border border-line bg-card"
          >
            <div className="border-b border-line-soft px-5 py-4">
              <h3 id={deleteTitleId} className="font-display text-base font-semibold text-ink">{t("deleteConfirmTitle")}</h3>
            </div>
            <div className="px-5 py-4">
              <p className="font-sans text-sm text-ink-60">
                {t("deleteConfirmBody")}
              </p>
            </div>
            <div className="flex justify-end gap-2 border-t border-line-soft px-5 py-4">
              <button
                onClick={() => setDeleteId(null)}
                className="btn-secondary"
              >
                {tc("cancel")}
              </button>
              <button
                onClick={() => {
                  if (deleteId) handleDeleteCompetitor(deleteId);
                  setDeleteId(null);
                }}
                className="rounded-md bg-neg px-4 py-2 font-sans text-sm font-semibold text-paper transition-opacity hover:opacity-90"
              >
                {t("deleteConfirmBtn")}
              </button>
            </div>
          </div>
        </div>
      )}

      <Toast />
    </div>
  );
}

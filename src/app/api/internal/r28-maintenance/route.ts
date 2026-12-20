// ===== TEMPORARY R28 FINAL maintenance endpoint (remove immediately after cleanup) =====
// Fixed-scope cleanup for the verified R28 synthetic users' rows.
// - Protected by an independent one-time R28_MAINTENANCE_SECRET (Bearer, timing-safe).
// - Accepts ONLY { mode?: "dry-run" | "apply" }; no table names, SQL, or user IDs from client.
// - Targets are derived ONLY from fixed (project name, project domain) pairs below.
// - Dry-run is the default and performs reads only. Apply deletes only rows matching those
//   exact user_ids in an atomic libsql write batch (children first).
// - Returns aggregate counts only; never returns user IDs, emails, or row content.

import { NextResponse } from "next/server";
import { timingSafeEqual } from "node:crypto";
import { createClient, type InStatement, type Row } from "@libsql/client";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const TARGET_PAIRS = [
  { name: "R28 A Project", domain: "example.org" },
  { name: "R28 B Project", domain: "example.net" },
  { name: "R28F A Project", domain: "final-a.example.org" },
  { name: "R28F B Project", domain: "final-b.example.net" },
] as const;
const MAX_TARGETS = TARGET_PAIRS.length;

// Children before parents; every table has a user_id column.
const TABLES = [
  "ai_search_runs",
  "alerts",
  "analytics_events",
  "analytics_identities",
  "api_usage_daily_per_user",
  "api_usage_per_user",
  "audit_finding_events",
  "audit_findings",
  "audit_issue_resolutions",
  "audit_issues",
  "audit_usage_per_user",
  "audit_verifications",
  "audits",
  "automation_logs",
  "automation_settings",
  "backlink_summaries",
  "backlinks",
  "competitor_ranks",
  "competitors",
  "content_checks",
  "creem_customers",
  "creem_subscriptions",
  "creem_transactions",
  "email_log",
  "email_preferences",
  "finding_actions",
  "github_connections",
  "gsc_connections",
  "keyword_group_members",
  "keyword_groups",
  "keyword_researches",
  "keyword_strategies",
  "mcp_api_keys",
  "provider_usage_events",
  "rank_history",
  "reports",
  "seo_actions",
  "seo_opportunities",
  "site_content_pages",
  "site_scans",
  "task_observations",
  "tracked_keywords",
  "projects",
] as const;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function countNum(row: Row | undefined): number {
  return Number((row as { n?: unknown } | undefined)?.n ?? 0);
}

function authorized(req: Request): { ok: true } | { ok: false; status: number; code: string } {
  const secret = process.env.R28_MAINTENANCE_SECRET;
  if (!secret) return { ok: false, status: 503, code: "MAINTENANCE_NOT_CONFIGURED" };
  const header = req.headers.get("authorization") ?? "";
  const expected = `Bearer ${secret}`;
  const a = Buffer.from(header);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) {
    return { ok: false, status: 401, code: "UNAUTHORIZED" };
  }
  return { ok: true };
}

export async function POST(req: Request) {
  const auth = authorized(req);
  if (!auth.ok) {
    return NextResponse.json({ error: auth.code, code: auth.code }, { status: auth.status });
  }

  let mode: "dry-run" | "apply";
  try {
    const text = await req.text();
    const body = text.trim() ? (JSON.parse(text) as { mode?: unknown }) : {};
    if (body.mode === undefined || body.mode === "dry-run") mode = "dry-run";
    else if (body.mode === "apply") mode = "apply";
    else return NextResponse.json({ error: "INVALID_MODE", code: "INVALID_MODE" }, { status: 400 });
  } catch {
    return NextResponse.json({ error: "INVALID_JSON", code: "INVALID_JSON" }, { status: 400 });
  }

  const url = process.env.TURSO_DATABASE_URL?.trim();
  const token = process.env.TURSO_AUTH_TOKEN;
  if (!url || !token) {
    return NextResponse.json({ error: "DB_NOT_CONFIGURED", code: "DB_NOT_CONFIGURED" }, { status: 503 });
  }

  const client = createClient({ url, authToken: token });
  try {
    // Guard: derive target users strictly from the fixed (name, domain) pairs.
    const pairClauses = TARGET_PAIRS.map(() => "(name = ? AND domain = ?)").join(" OR ");
    const pairArgs = TARGET_PAIRS.flatMap((p) => [p.name, p.domain]);
    const projectRes = await client.execute({
      sql: `SELECT id, user_id, name, domain FROM projects WHERE ${pairClauses}`,
      args: pairArgs,
    });
    const rows = projectRes.rows as Array<{ id?: unknown; user_id?: unknown; name?: unknown; domain?: unknown }>;
    const pairMatched = rows.every((r) =>
      TARGET_PAIRS.some((p) => r.name === p.name && r.domain === p.domain)
    );
    const userIds: string[] = [];
    for (const r of rows) {
      if (typeof r.user_id !== "string" || !UUID_RE.test(r.user_id)) {
        return NextResponse.json({ ok: false, error: "GUARD_FAILED", code: "GUARD_FAILED" }, { status: 409 });
      }
      if (!userIds.includes(r.user_id)) userIds.push(r.user_id);
    }
    const guardOk =
      rows.length >= 1 &&
      rows.length <= MAX_TARGETS &&
      pairMatched &&
      userIds.length === rows.length;
    if (!guardOk) {
      return NextResponse.json({ ok: false, error: "GUARD_FAILED", code: "GUARD_FAILED" }, { status: 409 });
    }
    // Exactly one project per distinct target user.
    const perUser = new Map<string, number>();
    for (const r of rows) {
      const uid = r.user_id as string;
      perUser.set(uid, (perUser.get(uid) ?? 0) + 1);
    }
    if ([...perUser.values()].some((n) => n !== 1)) {
      return NextResponse.json({ ok: false, error: "GUARD_FAILED", code: "GUARD_FAILED" }, { status: 409 });
    }

    const uidPlaceholders = userIds.map(() => "?").join(", ");

    const countStatements = (): Array<{ label: string; stmt: InStatement }> => {
      const list: Array<{ label: string; stmt: InStatement }> = [];
      for (const t of TABLES) {
        list.push({
          label: `scope:${t}`,
          stmt: { sql: `SELECT count(*) AS n FROM "${t}" WHERE user_id IN (${uidPlaceholders})`, args: userIds },
        });
      }
      for (const t of TABLES) {
        list.push({ label: `total:${t}`, stmt: { sql: `SELECT count(*) AS n FROM "${t}"`, args: [] } });
      }
      return list;
    };

    const runCounts = async (): Promise<Record<string, number>> => {
      const descriptors = countStatements();
      const results = await client.batch(
        descriptors.map((d) => d.stmt),
        "read"
      );
      const out: Record<string, number> = {};
      descriptors.forEach((d, i) => {
        out[d.label] = countNum(results[i]?.rows?.[0]);
      });
      return out;
    };

    const before = await runCounts();
    if (mode === "dry-run") {
      return NextResponse.json({ ok: true, mode, guard: "verified", targets: rows.length, before });
    }

    const deleteStatements: InStatement[] = TABLES.map((t) => ({
      sql: `DELETE FROM "${t}" WHERE user_id IN (${uidPlaceholders})`,
      args: userIds,
    }));
    await client.batch(deleteStatements, "write");

    const after = await runCounts();
    let allClean = true;
    let nonTargetUnchanged = true;
    const deleted: Record<string, number> = {};
    const remaining: Record<string, number> = {};
    for (const t of TABLES) {
      const key = `scope:${t}`;
      const d = (before[key] ?? 0) - (after[key] ?? 0);
      deleted[t] = d;
      remaining[t] = after[key] ?? 0;
      if ((after[key] ?? 0) !== 0) allClean = false;
      // Non-target rows (total minus scoped) must be identical before and after.
      const nonBefore = (before[`total:${t}`] ?? 0) - (before[key] ?? 0);
      const nonAfter = (after[`total:${t}`] ?? 0) - (after[key] ?? 0);
      if (nonBefore !== nonAfter) nonTargetUnchanged = false;
    }

    return NextResponse.json({
      ok: allClean && nonTargetUnchanged,
      mode,
      guard: "verified",
      targets: rows.length,
      deleted,
      remaining,
      nonTargetUnchanged,
      before,
      after,
    });
  } catch {
    return NextResponse.json({ ok: false, error: "MAINTENANCE_FAILED", code: "MAINTENANCE_FAILED" }, { status: 500 });
  } finally {
    client.close();
  }
}

// ===== TEMPORARY R27 maintenance endpoint (remove immediately after R26 cleanup) =====
// Fixed-scope cleanup for the single verified R26 synthetic user's rows.
// - Protected by an independent one-time R26_MAINTENANCE_SECRET (Bearer, timing-safe).
// - Accepts ONLY { mode?: "dry-run" | "apply" }; no table names, SQL, or user IDs from client.
// - Derives the target synthetic user_id from the verified fixed project id=19 / audit id=55.
// - Dry-run is the default and performs reads only. Apply deletes only rows matching that
//   exact user_id (and fixed domain/audit scope) in an atomic libsql write batch.
// - Returns aggregate counts only; never returns user IDs, emails, or row content.

import { NextResponse } from "next/server";
import { timingSafeEqual } from "node:crypto";
import { createClient, type InStatement, type Row } from "@libsql/client";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const TABLES = [
  "analytics_events",
  "analytics_identities",
  "provider_usage_events",
  "alerts",
  "audit_issues",
  "audit_finding_events",
  "audit_findings",
  "audit_verifications",
  "audit_usage_per_user",
  "audits",
  "projects",
] as const;
type TargetTable = (typeof TABLES)[number];

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// Fixed ID of the synthetic R27 production verification user (for removing its single zero-cost preflight row).
const R27_VERIFY_UID = "f0bb4840-5670-4492-96e3-94ce59f4d78e";

function scopeWhere(table: TargetTable): string {
  switch (table) {
    case "projects":
      return "id = 19 AND user_id = ?";
    case "audits":
      return "id = 55 AND user_id = ?";
    case "audit_issues":
      return "audit_id = 55 AND user_id = ?";
    case "audit_findings":
    case "audit_finding_events":
    case "audit_verifications":
    case "alerts":
      return "user_id = ? AND domain = 'example.com'";
    case "analytics_events":
    case "analytics_identities":
    case "provider_usage_events":
    case "audit_usage_per_user":
      return "user_id = ?";
  }
}

function countNum(row: Row | undefined): number {
  return Number((row as { n?: unknown } | undefined)?.n ?? 0);
}

function authorized(req: Request): { ok: true } | { ok: false; status: number; code: string } {
  const secret = process.env.R26_MAINTENANCE_SECRET;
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
    // Guard: fixed R26 project/audit must exist, match exact identity, and share one synthetic user.
    const projectRes = await client.execute({
      sql: "SELECT user_id, name, domain FROM projects WHERE id = 19 LIMIT 1",
      args: [],
    });
    const auditRes = await client.execute({
      sql: "SELECT user_id, domain FROM audits WHERE id = 55 LIMIT 1",
      args: [],
    });
    const project = projectRes.rows[0] as { user_id?: unknown; name?: unknown; domain?: unknown } | undefined;
    const audit = auditRes.rows[0] as { user_id?: unknown; domain?: unknown } | undefined;
    const uid = typeof project?.user_id === "string" ? project.user_id : "";
    const guardOk =
      Boolean(uid) &&
      UUID_RE.test(uid) &&
      project?.name === "R26 E2E Project" &&
      project?.domain === "example.com" &&
      audit?.user_id === uid &&
      audit?.domain === "example.com";
    if (!guardOk) {
      return NextResponse.json({ ok: false, error: "GUARD_FAILED", code: "GUARD_FAILED" }, { status: 409 });
    }

    /** Count statements: 11 scoped + 11 table totals + 4 non-target baselines. */
    const countStatements = (): Array<{ label: string; stmt: InStatement }> => {
      const list: Array<{ label: string; stmt: InStatement }> = [];
      for (const t of TABLES) {
        list.push({
          label: `scope:${t}`,
          stmt: { sql: `SELECT count(*) AS n FROM "${t}" WHERE ${scopeWhere(t)}`, args: [uid] },
        });
      }
      for (const t of TABLES) {
        list.push({ label: `total:${t}`, stmt: { sql: `SELECT count(*) AS n FROM "${t}"`, args: [] } });
      }
      list.push({
        label: "nonTarget:projects_9_10",
        stmt: { sql: "SELECT count(*) AS n FROM projects WHERE id IN (9, 10)", args: [] },
      });
      list.push({
        label: "nonTarget:audits_10_50",
        stmt: { sql: "SELECT count(*) AS n FROM audits WHERE id IN (10, 50)", args: [] },
      });
      list.push({
        label: "nonTarget:issues_10",
        stmt: { sql: "SELECT count(*) AS n FROM audit_issues WHERE audit_id = 10", args: [] },
      });
      list.push({
        label: "nonTarget:issues_50",
        stmt: { sql: "SELECT count(*) AS n FROM audit_issues WHERE audit_id = 50", args: [] },
      });
      list.push({
        label: "verify:preflight",
        stmt: {
          sql: "SELECT count(*) AS n FROM provider_usage_events WHERE user_id = ? AND provider = 'serpapi' AND module = 'serp' AND operation = 'preflight' AND outcome = 'unconfigured'",
          args: [R27_VERIFY_UID],
        },
      });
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
      return NextResponse.json({ ok: true, mode, guard: "verified", before });
    }

    const deleteStatements: InStatement[] = TABLES.map((t) => ({
      sql: `DELETE FROM "${t}" WHERE ${scopeWhere(t)}`,
      args: [uid],
    }));
    deleteStatements.push({
      sql: "DELETE FROM provider_usage_events WHERE user_id = ? AND provider = 'serpapi' AND module = 'serp' AND operation = 'preflight' AND outcome = 'unconfigured'",
      args: [R27_VERIFY_UID],
    });
    await client.batch(deleteStatements, "write");

    const after = await runCounts();
    let allClean = true;
    const deleted: Record<string, number> = {};
    const remaining: Record<string, number> = {};
    for (const t of TABLES) {
      const key = `scope:${t}`;
      const d = (before[key] ?? 0) - (after[key] ?? 0);
      deleted[t] = d;
      remaining[t] = after[key] ?? 0;
      if ((after[key] ?? 0) !== 0) allClean = false;
    }
    const nonTargetUnchanged =
      before["nonTarget:projects_9_10"] === after["nonTarget:projects_9_10"] &&
      before["nonTarget:audits_10_50"] === after["nonTarget:audits_10_50"] &&
      before["nonTarget:issues_10"] === after["nonTarget:issues_10"] &&
      before["nonTarget:issues_50"] === after["nonTarget:issues_50"];

    const verificationDeleted = (before["verify:preflight"] ?? 0) - (after["verify:preflight"] ?? 0);
    const verificationRemaining = after["verify:preflight"] ?? 0;
    const verificationClean = verificationRemaining === 0;

    return NextResponse.json({
      ok: allClean && nonTargetUnchanged && verificationClean,
      mode,
      guard: "verified",
      deleted,
      remaining,
      verificationCleanup: { deleted: verificationDeleted, remaining: verificationRemaining },
      before,
      after,
    });
  } catch {
    return NextResponse.json({ ok: false, error: "MAINTENANCE_FAILED", code: "MAINTENANCE_FAILED" }, { status: 500 });
  } finally {
    try {
      client.close();
    } catch {
      /* ignore */
    }
  }
}

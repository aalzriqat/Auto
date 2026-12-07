/**
 * SCRUM-1023: the read side of the dry-run manifest (every scanned table once, under the budget) and the phase 1d protected-id check.
 * Moved out of purgeManifest.ts to keep it under the 600-line production limit; no behaviour change.
 */
import type { QueryCtx } from "../_generated/server";
import type { Id } from "../_generated/dataModel";
import { overBound, refuseIn, type Run } from "./purgeManifestRoots";
import { PURGE_ORG_INDEX, PURGE_ROOT_SURVIVOR_INDEX } from "./purgeImpactMap";
import { readOrgLessAdminAudit } from "./purgeAuditRows";
import type { Row, TokenIndex } from "./purgeSurvivors";

/**
 * One localized cast: the table name is data here (the impact map), so the
 * generated per-table types cannot apply. Every table read this way is covered
 * by the census test, which proves each name exists and has its org-leading index.
 */
async function readOrgTable(ctx: QueryCtx, table: string, index: string, orgId: Id<"organizations">, limit: number): Promise<Row[]> {
  // `as "sales"` / `as "by_org"` only satisfy the compiler; the runtime names are the map's.
  return await ctx.db.query(table as "sales").withIndex(index as "by_org", (b) => b.eq("orgId", orgId)).take(limit);
}

/**
 * Reads every scanned table once (then the root tables, as survivors); a table that cannot be read completely refuses,
 * and a spent budget ends the scan: nothing is read past it.
 */
export async function readTables(run: Run, perTableCap: number): Promise<Map<string, Row[]>> {
  const tableRows = new Map<string, Row[]>();
  const plan = [...Object.entries(PURGE_ORG_INDEX), ...Object.entries(PURGE_ROOT_SURVIVOR_INDEX)];
  for (const [table, index] of plan) {
    const limit = Math.min(perTableCap + 1, run.budget.room());
    if (limit === 0 || !run.budget.reserve(1)) { run.budget.stop(); overBound(run, table, "the read budget was exhausted"); break; }
    const rows = await readOrgTable(run.ctx, table, index, run.orgId, limit);
    run.budget.record(rows.length);
    if (rows.length > perTableCap) { overBound(run, table, `the table is too large to scan completely (cap ${perTableCap})`); continue; }
    if (rows.length === limit && limit < perTableCap + 1) { run.budget.stop(); overBound(run, table, "the read budget was exhausted"); break; }
    tableRows.set(table, rows);
  }
  const orgLess = run.budget.exhausted ? null : await readOrgLessAdminAudit(run.ctx, run.budget, tableRows, perTableCap);
  if (orgLess) overBound(run, "adminAuditLog", orgLess);
  return tableRows;
}

/** The organization row has no org index: one `db.get`, token-checked like a scanned table. */
export async function readOrganization(run: Run): Promise<Row | null> {
  if (!run.budget.reserve(1)) { overBound(run, "organizations", "the read budget was exhausted"); return null; }
  const org = await run.ctx.db.get(run.orgId);
  if (org) run.budget.record(1);
  return org;
}

/** Phase 1d inputs the caller adds to the roots: exact ids, never patterns. */
export interface PurgeExtras {
  /** Trace rows (collectionPayments, depositRequests, paymentVouchers) the owner lists; each is PROVEN before it joins. */
  approvedTraceIds?: ReadonlyArray<string>;
  /** Rows that must never enter the purge (a row that IS one of these, or names one, refuses PROTECTED_ROW_IN_PURGE). */
  protectedIds?: ReadonlyArray<string>;
}

export const isOverBound = (r: { code: string }): boolean => r.code === "OVER_BOUND";

/**
 * Protected ids are judged against the FINAL purge set, whatever table a row came from (journal lines are read by their journal, never by a
 * table scan, so they are not in `tableRows`): a protected id that IS in the set, or that a purged row or purged journal line names, refuses
 * PROTECTED_ROW_IN_PURGE. A protected id that matches no row this run read refuses PROTECTED_ID_UNMATCHED (fail closed: it protects nothing
 * we can see). A protected id in an approval list is never an approval.
 */
export function refuseProtected(
  run: Run, tableRows: ReadonlyMap<string, Row[]>, lines: ReadonlyArray<Row>, tok: TokenIndex, protectedIds: ReadonlySet<string>, approvals: ReadonlyArray<string>,
): void {
  if (protectedIds.size === 0) return;
  const reported = new Set<string>();
  const judge = (table: string, rows: ReadonlyArray<Row>): void => {
    const hits = rows.filter((r) => run.set.has(r._id) && (protectedIds.has(r._id) || tok.of(r).some((t) => protectedIds.has(t))));
    for (const r of hits) for (const id of [r._id, ...tok.of(r)]) if (protectedIds.has(id)) reported.add(id);
    if (hits.length > 0) refuseIn(run, "PROTECTED_ROW_IN_PURGE", table, "a purged row is, or names, a protected id", hits.length);
  };
  for (const [table, rows] of tableRows) judge(table, rows);
  judge("journalLines", lines);
  const stray = [...protectedIds].filter((id) => run.set.has(id) && !reported.has(id));
  if (stray.length > 0) refuseIn(run, "PROTECTED_ROW_IN_PURGE", "purgeSet", "a protected id is in the purge set", stray.length);
  const read = new Set<string>([run.orgId, ...lines.map((r) => r._id), ...[...tableRows.values()].flatMap((rows) => rows.map((r) => r._id))]);
  const unmatched = [...protectedIds].filter((id) => !read.has(id) && !run.set.has(id));
  if (unmatched.length > 0) refuseIn(run, "PROTECTED_ID_UNMATCHED", "protectedIds", "a protected id matches no row this run read, so it protects nothing that can be seen", unmatched.length);
  const listed = approvals.filter((id) => protectedIds.has(id)).length;
  if (listed > 0) refuseIn(run, "APPROVED_ROW_NOT_IN_PURGE", "protectedIds", "a protected id is listed in an approval list", listed);
}


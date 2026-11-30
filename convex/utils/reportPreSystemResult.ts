import type { Doc, Id } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import { isSystemOwnerRole, PERMISSIONS } from "./permissions";
import { preSystemResult } from "./preSystemRecognitionProof";

/**
 * SCRUM-997 (owner ruling 2026-11-30, comment 26459): the month's net profit must be readable on the reports screen, so
 * the sales and profit report returns the organisation's LIVE pre-system recognitions of its period as ONE separate
 * figure. It is never prorated, never spread over sale rows and never added into the sale-row totals, which keep
 * agreeing with accounts 4100 and 5100. It fails closed: anything the reader cannot prove is "unavailable", never a
 * partial sum. A live recognition is APPROVED or UNDO_PENDING (journal posted, not yet reversed).
 */
export type ReportPreSystemUnavailableReason = "READ_LIMIT" | "ROWS_DISAGREE" | "ROW_INVALID" | "REPORT_CURRENCY_DIFFERS";

export type ReportPreSystemResult =
  | { status: "NONE" }
  | { status: "WITHHELD" }
  | {
      status: "AVAILABLE";
      amountMinor: number;
      currency: string;
      windowStart: number;
      windowEnd: number;
      recognitionCount: number;
      basis: "NET_ONLY" | "SALES_AND_COST" | "MIXED";
    }
  | { status: "UNAVAILABLE"; reason: ReportPreSystemUnavailableReason };

/** Database calls the read makes (one index range per live status). The report adds this to its declared call budget. */
export const REPORT_PRE_SYSTEM_READS = 2;
/** Live recognitions are few (two people approve each, under one margin ceiling). More than this cannot be proven. */
export const REPORT_PRE_SYSTEM_BOUND = 100;

type LiveRows = Doc<"openingPreSystemRecognitions">[];
export type ReportPreSystemRead = { kind: "WITHHELD" } | { kind: "ROWS"; rows: LiveRows; truncated: boolean };

/** The recognition's own readers need finance view; the report already requires cost view and view:reports. */
export function mayReadReportPreSystemResult(role: Doc<"roles">): boolean {
  return isSystemOwnerRole(role) || role.permissions.includes(PERMISSIONS.VIEW_FINANCE);
}

/**
 * The only database access: the two live statuses of one organisation through `by_org_status`, each bounded to
 * REPORT_PRE_SYSTEM_BOUND + 1 rows so that a full read is detectable. A reader without finance view makes no read.
 */
export async function readLivePreSystemRows(ctx: QueryCtx, orgId: Id<"organizations">, role: Doc<"roles">): Promise<ReportPreSystemRead> {
  if (!mayReadReportPreSystemResult(role)) return { kind: "WITHHELD" };
  const [approved, undoing] = await Promise.all((["APPROVED", "UNDO_PENDING"] as const).map((status) =>
    ctx.db.query("openingPreSystemRecognitions").withIndex("by_org_status", (q) => q.eq("orgId", orgId).eq("status", status)).take(REPORT_PRE_SYSTEM_BOUND + 1)));
  const truncated = approved.length > REPORT_PRE_SYSTEM_BOUND || undoing.length > REPORT_PRE_SYSTEM_BOUND;
  return { kind: "ROWS", rows: [...approved, ...undoing], truncated };
}

/** Pure: the figure for the period [startDate, endDate] from the live rows read, in the report's currency. */
export function reportPreSystemResult(read: ReportPreSystemRead, period: { startDate: number; endDate: number; orgCurrency: string }): ReportPreSystemResult {
  if (read.kind === "WITHHELD") return { status: "WITHHELD" };
  if (read.truncated) return { status: "UNAVAILABLE", reason: "READ_LIMIT" };
  const inPeriod = read.rows.filter((row) => row.windowEnd >= period.startDate && row.windowEnd <= period.endDate);
  if (inPeriod.length === 0) return { status: "NONE" };
  const [first] = inPeriod;
  if (inPeriod.some((row) => row.windowStart !== first.windowStart || row.windowEnd !== first.windowEnd || row.currency !== first.currency)) {
    return { status: "UNAVAILABLE", reason: "ROWS_DISAGREE" };
  }
  if (first.currency !== period.orgCurrency) return { status: "UNAVAILABLE", reason: "REPORT_CURRENCY_DIFFERS" };
  let amountMinor = 0;
  const modes = new Set<"NET_ONLY" | "SALES_AND_COST">();
  for (const row of inPeriod) {
    const result = preSystemResult(row);
    if (result === null) return { status: "UNAVAILABLE", reason: "ROW_INVALID" };
    amountMinor += result.marginMinor;
    modes.add(result.mode);
  }
  if (!Number.isSafeInteger(amountMinor)) return { status: "UNAVAILABLE", reason: "ROW_INVALID" };
  const basis = modes.size > 1 ? "MIXED" : modes.has("NET_ONLY") ? "NET_ONLY" : "SALES_AND_COST";
  return { status: "AVAILABLE", amountMinor, currency: first.currency, windowStart: first.windowStart, windowEnd: first.windowEnd, recognitionCount: inPeriod.length, basis };
}

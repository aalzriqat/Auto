import { v } from "convex/values";
import type { Id } from "../_generated/dataModel";
import { openingDatabase, type OpeningReadCtx } from "../utils/openingSourceIdentity";
import {
  MANUAL_LINE_LIMIT, combineWithManualOrUnnamed, loadManualJournals, type ReconciledCurrency,
} from "./manualJournalAmounts";

/**
 * SCRUM-1057 PR 2, ADR D5: the pieces the reconciliation readers in `accountingReports.ts` share when they name the
 * manual-journal amount. They moved here from that file (which may only shrink) without changing what they do.
 */

/** The validator of one currency of a reconciliation result: today's three figures, the manual amount, the residual. */
export const reconciledCurrencyFields = {
  glBalanceMinor: v.number(),
  subledgerBalanceMinor: v.number(),
  discrepancyMinor: v.number(),
  manualMinor: v.number(),
  residualMinor: v.number(),
  isReconciled: v.boolean(),
};

/** The receivables reconciliation names its two sides differently from the other readers; the rest is the same. */
export type ArReconciledCurrency = Omit<ReconciledCurrency, "glBalanceMinor" | "subledgerBalanceMinor"> & {
  glArBalanceMinor: number;
  subledgerOutstandingMinor: number;
};

/** The receivables reconciliation of one organization: the ledger side against the sub-ledger, the manual amount named. */
export async function reconcileReceivablesWithManual(
  ctx: OpeningReadCtx,
  request: { orgId: Id<"organizations">; accounts: ReadonlySet<Id<"chartOfAccounts">>; cutoff: number | undefined },
  glByCurrency: ReadonlyMap<string, number>,
  subByCurrency: ReadonlyMap<string, number>,
): Promise<{ currencies: string[]; byCurrency: Record<string, ArReconciledCurrency>; isReconciled: boolean }> {
  const combined = await combineWithManualOrUnnamed(ctx, { ...request, sign: "DEBIT" }, glByCurrency, subByCurrency);
  const byCurrency = Object.fromEntries(combined.currencies.map((currency) => {
    const { glBalanceMinor: glArBalanceMinor, subledgerBalanceMinor: subledgerOutstandingMinor, ...rest } = combined.byCurrency[currency];
    return [currency, { glArBalanceMinor, subledgerOutstandingMinor, ...rest }];
  }));
  return { currencies: combined.currencies, byCurrency, isReconciled: combined.isReconciled };
}

/**
 * The lines that do not belong to a proven manual journal, in order. OVER_LIMIT when the manual journals cannot be read
 * in full, so a line is never judged manual or not on a partial read.
 */
export async function linesOutsideManual<L extends { journalEntryId: Id<"journalEntries"> }>(
  ctx: OpeningReadCtx,
  orgId: Id<"organizations">,
  lines: readonly L[],
): Promise<L[] | "OVER_LIMIT"> {
  const manual = await loadManualJournals(ctx, orgId);
  if (manual.status === "OVER_LIMIT") return "OVER_LIMIT";
  const others: L[] = [];
  for (const line of lines) if (!manual.ids.has(line.journalEntryId)) others.push(line);
  return others;
}

/**
 * Takes every proven manual journal out of `journalIds` (in place), because a reader names its amount instead of refusing it.
 * OVER_LIMIT when the manual journals cannot be read in full.
 */
export async function excuseManualJournals(
  ctx: OpeningReadCtx,
  orgId: Id<"organizations">,
  journalIds: Set<Id<"journalEntries">>,
): Promise<"OVER_LIMIT" | null> {
  const manual = await loadManualJournals(ctx, orgId);
  if (manual.status === "OVER_LIMIT") return "OVER_LIMIT";
  for (const id of manual.ids) journalIds.delete(id);
  return null;
}

/**
 * The supplier-receivables reconciliation compares the ledger at the cutoff with the sub-ledger as it is now, so later ledger
 * lines on a sub-ledger account refuse it. Later lines that all belong to proven manual journals move no sub-ledger row and
 * are named instead. "OK" when every such account passes; otherwise the refusal reason.
 */
export async function laterActivityVerdict(
  ctx: OpeningReadCtx,
  request: {
    orgId: Id<"organizations">;
    accountsWithLaterLines: readonly Id<"chartOfAccounts">[];
    subledgerAccounts: ReadonlySet<Id<"chartOfAccounts">>;
    cutoff: number;
  },
): Promise<"OK" | "OVER_LIMIT" | "ACTIVITY_AFTER_CUTOFF"> {
  const { orgId, accountsWithLaterLines, subledgerAccounts, cutoff } = request;
  const manual = await loadManualJournals(ctx, orgId);
  if (manual.status === "OVER_LIMIT") return "OVER_LIMIT";
  for (const accountId of accountsWithLaterLines) {
    if (!subledgerAccounts.has(accountId)) continue;
    const later = await openingDatabase(ctx).query("journalLines")
      .withIndex("by_org_account_date", (q) => q.eq("orgId", orgId).eq("accountId", accountId).gt("accountingDate", cutoff))
      .take(MANUAL_LINE_LIMIT + 1);
    if (later.length > MANUAL_LINE_LIMIT || later.some((line) => !manual.ids.has(line.journalEntryId))) return "ACTIVITY_AFTER_CUTOFF";
  }
  return "OK";
}

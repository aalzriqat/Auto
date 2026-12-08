import { v } from "convex/values";
import type { Id } from "../_generated/dataModel";
import { openingDatabase, type OpeningReadCtx } from "../utils/openingSourceIdentity";
import { combineGlAndSubledger, type ReconciledCurrency } from "./manualJournalAmounts";

/**
 * SCRUM-1057 PR 2, ADR D5: the pieces the reconciliation readers in `accountingReports.ts` share when they name the
 * manual-journal amount. They moved here from that file (which may only shrink) without changing what they do.
 * Part 3a: every decision here is taken from the mark on the lines the reader holds (`manualJournal: true`, set only by the
 * posting engine and the reversal engine), not from a load of manual journals.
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
export function reconcileReceivablesWithManual(
  glByCurrency: ReadonlyMap<string, number>,
  subByCurrency: ReadonlyMap<string, number>,
  manualByCurrency: ReadonlyMap<string, number>,
): { currencies: string[]; byCurrency: Record<string, ArReconciledCurrency>; isReconciled: boolean } {
  const combined = combineGlAndSubledger(glByCurrency, subByCurrency, manualByCurrency);
  const byCurrency = Object.fromEntries(combined.currencies.map((currency) => {
    const { glBalanceMinor: glArBalanceMinor, subledgerBalanceMinor: subledgerOutstandingMinor, ...rest } = combined.byCurrency[currency];
    return [currency, { glArBalanceMinor, subledgerOutstandingMinor, ...rest }];
  }));
  return { currencies: combined.currencies, byCurrency, isReconciled: combined.isReconciled };
}

/**
 * The supplier-receivables reconciliation compares the ledger at the cutoff with the sub-ledger as it is now, so later ledger
 * lines on a sub-ledger account refuse it. Later lines that are all marked manual-journal lines move no sub-ledger row and
 * are named instead: for each such account one indexed probe asks for a later line WITHOUT the mark. "OK" when no account has
 * one; otherwise the refusal reason. One read per account, never a count of lines.
 */
export async function laterActivityVerdict(
  ctx: OpeningReadCtx,
  request: {
    orgId: Id<"organizations">;
    accountsWithLaterLines: readonly Id<"chartOfAccounts">[];
    subledgerAccounts: ReadonlySet<Id<"chartOfAccounts">>;
    cutoff: number;
  },
): Promise<"OK" | "ACTIVITY_AFTER_CUTOFF"> {
  const { orgId, accountsWithLaterLines, subledgerAccounts, cutoff } = request;
  for (const accountId of accountsWithLaterLines) {
    if (!subledgerAccounts.has(accountId)) continue;
    const unmarked = await openingDatabase(ctx).query("journalLines")
      .withIndex("by_org_account_manual_date", (q) => q.eq("orgId", orgId).eq("accountId", accountId).eq("manualJournal", undefined).gt("accountingDate", cutoff))
      .first();
    if (unmarked) return "ACTIVITY_AFTER_CUTOFF";
  }
  return "OK";
}

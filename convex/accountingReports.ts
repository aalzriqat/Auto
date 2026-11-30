import { verifiedOpeningVoidJournalIds } from "./utils/openingVoidProof";
import { openingDatabase, type OpeningReadCtx } from "./utils/openingSourceIdentity";
import { createOpeningSettlementReader, requireOpeningSettlementBasis } from "./utils/openingSettlementBasis";
import {readOpeningUnallocatedLiabilities} from "./utils/openingUnallocatedLiabilities";
import { openingPayableBasis, openingRecoveryBasis } from "./utils/openingSupplierBasis";
import { loadOpeningSourceIdentity, verifyOpeningRead } from "./utils/openingSourceIdentity";
import { hasReadHeadroom, inTurn, type HeadroomCtx } from "./utils/transactionReadHeadroom";
import { openingPolicyForAccount, openingAccountAllowsFamily, isRemainingOpeningKind, openingDeclaredFamilyRefusal } from "./utils/openingAccountPolicy";
import { UNEXPLAINED_OPENING_DIFFERENCE_LABEL } from "./utils/closeWarnings";
import { openingCommissionRemainingAsOf } from "./utils/openingCommissionBasis";
/**
 * Phase 5 — Ledger-backed financial reports
 *
 * All reports are computed from posted journalLines (the GL), not from the
 * legacy transactions table.  Reports only include POSTED journal entries.
 */
import { v, ConvexError } from "convex/values";
import { resolvePrepaidScheduleSource } from "./utils/openingPrepaidBasis";
import { query, type QueryCtx } from "./_generated/server";
import { Doc, Id } from "./_generated/dataModel";
import { requireTenantAuth } from "./utils/tenancy";
// SCRUM-902: supplier and inventory totals are acquisition cost; they need the supplier statement's pair.
import { STATEMENT_PERMISSIONS } from "./supplierStatement";
import { PERMISSIONS } from "./utils/permissions";
import { addBalanceMinor, isUnsafeBalanceError, fromMinorUnits, scaleForCurrency, toMinorUnits } from "./utils/money";
import { SYSTEM_KEYS, SystemKey } from "./utils/defaultChart";
import { liveAppliedMinorForDeposit } from "./utils/depositApplications";
import { requireFeature } from "./subscriptions";
import {
  getControlAccountBalancesAsOf,
  getCumulativeBalancesAsOf,
  getCumulativeBalancesAsOfBounded,
  getCumulativeBalancesAsOfChecked,
  hasDocumentHeadroom,
  ReadHeadroomExhausted,
  readBoundedDocuments,
  type CumulativeBalance,
} from "./accounting/accountSnapshots";
import { computeVehicleCapitalizedCost } from "./utils/vehicleCost";
import { recognizedDueThroughDateMinor } from "./utils/expenseAmortization";
import { reconciliationEventFamilySupported, SUPPORTED_SOURCE_FAMILIES, type ReconciliationControlFamily } from "./accounting/reconciliationSourceFamilies";
import { settlementView } from "./utils/supplierSettlement";
import { AP_AFFECTING_BY_EVENT_TYPE, SUPPLIER_RECEIVABLE_AFFECTING_BY_EVENT_TYPE } from "./accounting/postingRules";
import { MANUAL_LINE_LIMIT, combineWithManual, combineWithManualOrExhaust, combineWithManualOrUnnamed, loadManualJournals, type ReconciledCurrency } from "./accounting/manualJournalAmounts";

/**
 * GL Phase 14 note on aggregation: every aggregate below keys on
 * (accountId, line.currency), never accountId alone — minor units in
 * different currencies are different units and must not be summed. For a
 * single-currency org this collapses to exactly the pre-Phase-14 output.
 * The legacy top-level totals are kept as the org-currency subtotal, with
 * the full picture in totalsByCurrency.
 */
function currencyKey(accountId: string, currency: string): string {
  return `${accountId}__${currency}`;
}

/**
 * Latest defined rate for from→to at or before asOf. Direction is explicit:
 * a JOD→USD rate does not imply USD→JOD.
 */
async function getLatestRate(
  ctx: QueryCtx,
  orgId: Id<"organizations">,
  fromCurrency: string,
  toCurrency: string,
  asOf: number
): Promise<number | null> {
  const rate = await ctx.db
    .query("exchangeRates")
    .withIndex("by_org_pair", (q) =>
      q.eq("orgId", orgId).eq("fromCurrency", fromCurrency).eq("toCurrency", toCurrency).lte("asOfDate", asOf)
    )
    .order("desc")
    .first();
  return rate?.rate ?? null;
}

/** Display-only translation — books never convert. Scale shift keeps the result in the target currency's minor units. */
function translateMinor(amountMinor: number, rate: number, fromCurrency: string, toCurrency: string): number {
  return Math.round(amountMinor * rate * Math.pow(10, scaleForCurrency(toCurrency) - scaleForCurrency(fromCurrency)));
}

/** Resolve the organization's display currency (defaults to JOD). */
async function getOrgCurrencyForReports(ctx: OpeningReadCtx, orgId: Id<"organizations">): Promise<string> {
  const settings = await openingDatabase(ctx)
    .query("orgSettings")
    .withIndex("by_org", (q) => q.eq("orgId", orgId))
    .unique();
  return settings?.currency ?? "JOD";
}

// ─── Internal helpers ─────────────────────────────────────────────────────────

/** accountingDate value historical queries treat as "no date" when a range bound is open. */
export const NO_ACCOUNTING_DATE_SENTINEL = -1;

/**
 * Concatenate index reads and put them back in insertion (_creationTime) order,
 * or by `primary` first when given, with _creationTime as the tiebreak.
 */
function mergeByCreation<T extends { _creationTime: number }>(parts: T[][], primary?: (row: T) => number): T[] {
  return parts
    .flat()
    .sort((a, b) => (primary ? primary(a) - primary(b) : 0) || a._creationTime - b._creationTime);
}

export async function getPostedLines(
  ctx: QueryCtx,
  orgId: Id<"organizations">,
  fromDate?: number,
  toDate?: number,
  options?: { preferBulkRead?: boolean }
) {
  // Leave headroom under Convex's per-transaction index-range limit for the
  // rest of the report. Lines sharing a parent require only one point read.
  const maxTargetedParents = 512;
  const excludeSentinel = fromDate === undefined || toDate === undefined;
  const eligibility = await ctx.db.query("journalReportEligibility")
    .withIndex("by_org", q => q.eq("orgId", orgId)).unique();
  if (eligibility?.phase === "READY") {
    const lines = await ctx.db.query("journalLines")
      .withIndex("by_org_reportPosted_date", q => {
        const scoped = q.eq("orgId", orgId).eq("reportPosted", true);
        if (fromDate !== undefined && toDate !== undefined) return scoped.gte("accountingDate", fromDate).lte("accountingDate", toDate);
        if (fromDate !== undefined) return scoped.gte("accountingDate", fromDate);
        if (toDate !== undefined) return scoped.lte("accountingDate", toDate);
        return scoped;
      }).collect();
    return mergeByCreation([lines.filter(line => !excludeSentinel || line.accountingDate !== NO_ACCOUNTING_DATE_SENTINEL)]);
  }
  const lineQuery = () => ctx.db
    .query("journalLines")
    .withIndex("by_org_date", (q) => {
      const scoped = q.eq("orgId", orgId);
      if (fromDate !== undefined && toDate !== undefined) {
        return scoped.gte("accountingDate", fromDate).lte("accountingDate", toDate);
      }
      if (fromDate !== undefined) return scoped.gte("accountingDate", fromDate);
      if (toDate !== undefined) return scoped.lte("accountingDate", toDate);
      return scoped;
    });

  // Read the requested lines once. A two-sided window with a bounded number
  // of parent entries can avoid reading every posted entry in the organization.
  // Cumulative callers can retain the bulk parent scan.
  const hasDateBound = fromDate !== undefined && toDate !== undefined;
  const inRange = await lineQuery().collect();
  const parentIds = hasDateBound && !options?.preferBulkRead
    ? [...new Set(inRange.map((line) => line.journalEntryId))]
    : [];
  if (hasDateBound && !options?.preferBulkRead && parentIds.length <= maxTargetedParents) {
    const parents = await Promise.all(parentIds.map((id) => ctx.db.get("journalEntries", id)));
    const allowedIds = new Set<Id<"journalEntries">>();
    for (const parent of parents) {
      if (parent?.orgId === orgId && (parent.status === "POSTED" || parent.status === "REVERSED")) {
        allowedIds.add(parent._id);
      }
    }
    return mergeByCreation([
      inRange.filter(
        (line) => (!excludeSentinel || line.accountingDate !== NO_ACCOUNTING_DATE_SENTINEL) && allowedIds.has(line.journalEntryId)
      ),
    ]);
  }

  // Include REVERSED entries too, not just POSTED ones: a reversed entry's
  // own lines are still real, immutable historical postings — its status
  // just means a *separate*, independently-posted reversal entry later
  // cancelled it out. Excluding it here would keep the reversal's inverted
  // lines while silently dropping the original half of the pair, turning a
  // net-zero cancellation into a one-sided, wrong balance.
  const [postedEntries, reversedEntries] = await Promise.all(
    (["POSTED", "REVERSED"] as const).map((status) =>
      ctx.db
        .query("journalEntries")
        .withIndex("by_org_status", (q) => q.eq("orgId", orgId).eq("status", status))
        .collect()
    )
  );
  const entryIds = new Set<Id<"journalEntries">>();
  for (const e of postedEntries) entryIds.add(e._id);
  for (const e of reversedEntries) entryIds.add(e._id);

  // With an open bound, a line carrying the -1 sentinel date stays excluded.
  // Callers expect insertion order; the date index returns accountingDate order.
  return mergeByCreation([
    inRange.filter(
      (l) => (!excludeSentinel || l.accountingDate !== NO_ACCOUNTING_DATE_SENTINEL) && entryIds.has(l.journalEntryId)
    ),
  ]);
}

/**
 * Checklist-only account projection of getPostedLines. AR and inventory discard every other account
 * anyway; reading those wide descriptions twice concurrently can exhaust bytes before opening checks.
 * Preserve the READY certificate and the legacy parent/date rules, using the account-leading index.
 */
async function getPostedControlLines(
  ctx: QueryCtx,
  orgId: Id<"organizations">,
  accounts: ReadonlySet<Id<"chartOfAccounts">>,
  toDate: number | undefined,
): Promise<Doc<"journalLines">[]> {
  if (accounts.size === 0) return [];
  const eligibility = await ctx.db.query("journalReportEligibility")
    .withIndex("by_org", (q) => q.eq("orgId", orgId)).unique();
  const parents = eligibility?.phase === "READY" ? null : await postedControlParentIds(ctx, orgId);
  const included: Doc<"journalLines">[] = [];
  await inTurn([...accounts], async (accountId) => {
    const lines = ctx.db.query("journalLines").withIndex("by_org_account_date", (q) => {
      const scoped = q.eq("orgId", orgId).eq("accountId", accountId);
      return toDate === undefined ? scoped : scoped.lte("accountingDate", toDate);
    });
    for await (const line of lines) {
      if (line.accountingDate === NO_ACCOUNTING_DATE_SENTINEL) continue;
      const posted = parents ? parents.has(line.journalEntryId) : line.reportPosted === true;
      if (posted) included.push(line);
    }
  });
  return mergeByCreation([included]);
}

async function postedControlParentIds(
  ctx: QueryCtx,
  orgId: Id<"organizations">,
): Promise<Set<Id<"journalEntries">>> {
  // Retain the legacy reader's two status ranges. Per-parent gets here would add a range per journal
  // and could make a large, previously readable AR population take close over the 4,096-range limit.
  const batches = await Promise.all((["POSTED", "REVERSED"] as const).map((status) => ctx.db
    .query("journalEntries").withIndex("by_org_status", (q) => q.eq("orgId", orgId).eq("status", status)).collect()));
  return new Set(batches.flat().map((entry) => entry._id));
}

// ─── Trial Balance ────────────────────────────────────────────────────────────

export const trialBalance = query({
  args: {
    orgId: v.id("organizations"),
    fromDate: v.optional(v.number()),
    toDate: v.optional(v.number()),
    // Optional display translation through org-defined exchange rates.
    reportingCurrency: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    // SCRUM-902: the trial balance carries the vehicle inventory and COGS accounts, so it needs the cost permission too.
    await requireTenantAuth(ctx, args.orgId, STATEMENT_PERMISSIONS);
    await requireFeature(ctx, args.orgId, "accounting");

    // Include all accounts (active and inactive) so historical postings on
    // deactivated accounts still appear in the trial balance.
    const accounts = await ctx.db
      .query("chartOfAccounts")
      .withIndex("by_org", (q) => q.eq("orgId", args.orgId))
      .collect();
    const accountMap = new Map(accounts.map((a) => [a._id as string, a]));

    const orgCurrency = await getOrgCurrencyForReports(ctx, args.orgId);

    const totals = new Map<string, { accountId: string; currency: string; debitMinor: number; creditMinor: number }>();
    if (args.fromDate === undefined) {
      // GL Phase 18: the common case (cumulative since inception through
      // toDate, which is what "trial balance" conventionally means) reads
      // running snapshots instead of collecting every journal line ever
      // posted.
      const balances = await getCumulativeBalancesAsOf(ctx, args.orgId, args.toDate ?? Date.now());
      for (const b of balances) {
        totals.set(currencyKey(b.accountId, b.currency), { accountId: b.accountId, currency: b.currency, debitMinor: b.debitMinor, creditMinor: b.creditMinor });
      }
    } else {
      // A two-sided bounded range isn't a snapshot-as-of computation (it
      // would need snapshot(toDate) − snapshot(justBeforeFromDate)); kept as
      // the original full scan since this is a non-standard trial-balance
      // shape, not the path the acceptance gate targets.
      const lines = await getPostedLines(ctx, args.orgId, args.fromDate, args.toDate);
      for (const line of lines) {
        const key = currencyKey(line.accountId, line.currency);
        const existing = totals.get(key) ?? { accountId: line.accountId as string, currency: line.currency, debitMinor: 0, creditMinor: 0 };
        existing.debitMinor = addBalanceMinor(existing.debitMinor, line.debitMinor);
        existing.creditMinor = addBalanceMinor(existing.creditMinor, line.creditMinor);
        totals.set(key, existing);
      }
    }

    const reportingCurrency = args.reportingCurrency?.toUpperCase();
    const rateAsOf = args.toDate ?? Date.now();
    const missingRates = new Set<string>();

    const rows = [];
    for (const t of totals.values()) {
      const account = accountMap.get(t.accountId);
      if (!account) continue;
      if (t.debitMinor === 0 && t.creditMinor === 0) continue;
      const netMinor = account.normalBalance === "DEBIT"
        ? t.debitMinor - t.creditMinor
        : t.creditMinor - t.debitMinor;

      let translatedNetMinor: number | undefined;
      if (reportingCurrency) {
        if (t.currency === reportingCurrency) {
          translatedNetMinor = netMinor;
        } else {
          const rate = await getLatestRate(ctx, args.orgId, t.currency, reportingCurrency, rateAsOf);
          if (rate === null) missingRates.add(t.currency);
          else translatedNetMinor = translateMinor(netMinor, rate, t.currency, reportingCurrency);
        }
      }

      rows.push({
        accountId: account._id,
        code: account.code,
        name: account.name,
        nameAr: account.nameAr,
        type: account.type,
        normalBalance: account.normalBalance,
        debitMinor: t.debitMinor,
        creditMinor: t.creditMinor,
        netMinor,
        currency: t.currency,
        netDisplay: fromMinorUnits(netMinor, t.currency),
        translatedNetMinor,
      });
    }
    rows.sort((a, b) => a.code.localeCompare(b.code) || a.currency.localeCompare(b.currency));

    const byCurrency = new Map<string, { totalDebits: number; totalCredits: number }>();
    for (const r of rows) {
      const c = byCurrency.get(r.currency) ?? { totalDebits: 0, totalCredits: 0 };
      c.totalDebits = addBalanceMinor(c.totalDebits, r.debitMinor);
      c.totalCredits = addBalanceMinor(c.totalCredits, r.creditMinor);
      byCurrency.set(r.currency, c);
    }
    const totalsByCurrency = Array.from(byCurrency.entries()).map(([currency, c]) => ({
      currency,
      totalDebits: c.totalDebits,
      totalCredits: c.totalCredits,
      isBalanced: c.totalDebits === c.totalCredits,
    }));

    // Legacy top-level totals = the org-currency subtotal (identical output
    // for single-currency orgs); isBalanced demands EVERY currency balances.
    const orgTotals = byCurrency.get(orgCurrency) ?? { totalDebits: 0, totalCredits: 0 };
    return {
      rows,
      totalDebits: orgTotals.totalDebits,
      totalCredits: orgTotals.totalCredits,
      isBalanced: totalsByCurrency.every((c) => c.isBalanced),
      currency: orgCurrency,
      totalsByCurrency,
      reportingCurrency: reportingCurrency ?? null,
      missingRates: Array.from(missingRates),
    };
  },
});

// ─── Income Statement (P&L) ───────────────────────────────────────────────────

/** Shared native GL flow reader for authenticated accounting report handlers.
 * Closed balance consumers separately use accountSnapshots. */
export async function computeIncomeStatement(ctx: QueryCtx, args: {
  orgId: Id<"organizations">; fromDate: number; toDate: number;
}) {
    const accounts = await ctx.db
      .query("chartOfAccounts")
      .withIndex("by_org", (q) => q.eq("orgId", args.orgId))
      .collect();

    const lines = await getPostedLines(ctx, args.orgId, args.fromDate, args.toDate);
    const orgCurrency = await getOrgCurrencyForReports(ctx, args.orgId);

    const accountMap = new Map(accounts.map((a) => [a._id as string, a]));
    const totals = new Map<string, { accountId: string; currency: string; netMinor: number }>();

    for (const line of lines) {
      const account = accountMap.get(line.accountId);
      if (!account) continue;
      const type = account.type;
      if (!["REVENUE", "COGS", "EXPENSE", "OTHER_INCOME", "OTHER_EXPENSE"].includes(type)) continue;

      const key = currencyKey(line.accountId, line.currency);
      const existing = totals.get(key) ?? { accountId: line.accountId as string, currency: line.currency, netMinor: 0 };
      existing.netMinor += account.normalBalance === "CREDIT"
        ? line.creditMinor - line.debitMinor
        : line.debitMinor - line.creditMinor;
      totals.set(key, existing);
    }

    const rowsFor = (type: string) => {
      const rows = [];
      for (const t of totals.values()) {
        const account = accountMap.get(t.accountId);
        if (!account || account.type !== type || t.netMinor === 0) continue;
        rows.push({
          accountId: account._id, code: account.code, name: account.name, nameAr: account.nameAr,
          type: account.type, netMinor: t.netMinor, currency: t.currency,
        });
      }
      rows.sort((a, b) => a.code.localeCompare(b.code) || a.currency.localeCompare(b.currency));
      return rows;
    };

    const sumFor = (type: string, currency: string) => {
      let sum = 0;
      for (const t of totals.values()) {
        const account = accountMap.get(t.accountId);
        if (account && account.type === type && t.currency === currency) sum += t.netMinor;
      }
      return sum;
    };

    const currencies = Array.from(new Set(Array.from(totals.values()).map((t) => t.currency)));
    if (!currencies.includes(orgCurrency)) currencies.push(orgCurrency);

    const totalsByCurrency = currencies.map((currency) => {
      const totalRevenue = sumFor("REVENUE", currency);
      const totalCogs = sumFor("COGS", currency);
      const grossProfit = totalRevenue - totalCogs;
      const totalExpenses = sumFor("EXPENSE", currency);
      const totalOtherIncome = sumFor("OTHER_INCOME", currency);
      const totalOtherExpenses = sumFor("OTHER_EXPENSE", currency);
      return {
        currency, totalRevenue, totalCogs, grossProfit, totalExpenses, totalOtherIncome, totalOtherExpenses,
        netIncome: grossProfit - totalExpenses + totalOtherIncome - totalOtherExpenses,
      };
    });

    // Legacy top-level figures = org-currency subtotal (unchanged for
    // single-currency orgs); other currencies live in totalsByCurrency.
    const org = totalsByCurrency.find((c) => c.currency === orgCurrency)!;

    return {
      revenueRows: rowsFor("REVENUE"),
      cogsRows: rowsFor("COGS"),
      expenseRows: rowsFor("EXPENSE"),
      otherIncomeRows: rowsFor("OTHER_INCOME"),
      otherExpenseRows: rowsFor("OTHER_EXPENSE"),
      totalRevenue: org.totalRevenue,
      totalCogs: org.totalCogs,
      grossProfit: org.grossProfit,
      totalExpenses: org.totalExpenses,
      totalOtherIncome: org.totalOtherIncome,
      totalOtherExpenses: org.totalOtherExpenses,
      netIncome: org.netIncome,
      currency: orgCurrency,
      totalsByCurrency,
    };
}

export const incomeStatement = query({
  args: {
    orgId: v.id("organizations"),
    fromDate: v.number(),
    toDate: v.number(),
  },
  handler: async (ctx, args) => {
    // SCRUM-902: the income statement shows cost of goods sold and gross margin.
    await requireTenantAuth(ctx, args.orgId, STATEMENT_PERMISSIONS);
    await requireFeature(ctx, args.orgId, "accounting");
    return computeIncomeStatement(ctx, args);
  },
});

// ─── Balance Sheet ────────────────────────────────────────────────────────────

export const balanceSheet = query({
  args: {
    orgId: v.id("organizations"),
    asOfDate: v.number(),
  },
  handler: async (ctx, args) => {
    // SCRUM-902: the balance sheet carries the vehicle inventory line.
    await requireTenantAuth(ctx, args.orgId, STATEMENT_PERMISSIONS);
    await requireFeature(ctx, args.orgId, "accounting");

    const accounts = await ctx.db
      .query("chartOfAccounts")
      .withIndex("by_org", (q) => q.eq("orgId", args.orgId))
      .collect();

    // GL Phase 18: sums running snapshots for every fully-elapsed period plus
    // a bounded scan of just the containing period's own entries, instead of
    // collecting every journal line the org has ever posted.
    const balances = await getCumulativeBalancesAsOf(ctx, args.orgId, args.asOfDate);
    const orgCurrency = await getOrgCurrencyForReports(ctx, args.orgId);

    const accountMap = new Map(accounts.map((a) => [a._id as string, a]));
    const totals = new Map<string, { accountId: string; currency: string; netMinor: number }>();

    // Net balance per (account, currency) — all types, P&L included for net income.
    for (const balance of balances) {
      const account = accountMap.get(balance.accountId);
      if (!account) continue;
      if (balance.debitMinor === 0 && balance.creditMinor === 0) continue;
      const key = currencyKey(balance.accountId, balance.currency);
      const netMinor = account.normalBalance === "DEBIT"
        ? balance.debitMinor - balance.creditMinor
        : balance.creditMinor - balance.debitMinor;
      totals.set(key, { accountId: balance.accountId, currency: balance.currency, netMinor });
    }

    const rowsFor = (type: string) => {
      const rows = [];
      for (const t of totals.values()) {
        const account = accountMap.get(t.accountId);
        if (!account || account.type !== type || t.netMinor === 0) continue;
        rows.push({
          accountId: account._id, code: account.code, name: account.name, nameAr: account.nameAr,
          type: account.type, netMinor: t.netMinor, currency: t.currency,
        });
      }
      rows.sort((a, b) => a.code.localeCompare(b.code) || a.currency.localeCompare(b.currency));
      return rows;
    };

    const assetRows = rowsFor("ASSET");
    const liabilityRows = rowsFor("LIABILITY");
    const equityRows = rowsFor("EQUITY");

    const currencies = Array.from(new Set(Array.from(totals.values()).map((t) => t.currency)));
    if (!currencies.includes(orgCurrency)) currencies.push(orgCurrency);

    const totalsByCurrency = currencies.map((currency) => {
      let totalAssets = 0, totalLiabilities = 0, totalEquity = 0, netIncomeMinor = 0;
      for (const t of totals.values()) {
        if (t.currency !== currency) continue;
        const account = accountMap.get(t.accountId);
        if (!account) continue;
        if (account.type === "ASSET") totalAssets = addBalanceMinor(totalAssets, t.netMinor);
        else if (account.type === "LIABILITY") totalLiabilities = addBalanceMinor(totalLiabilities, t.netMinor);
        else if (account.type === "EQUITY") totalEquity = addBalanceMinor(totalEquity, t.netMinor);
        else if (account.type === "REVENUE" || account.type === "OTHER_INCOME") netIncomeMinor = addBalanceMinor(netIncomeMinor, t.netMinor);
        else if (account.type === "COGS" || account.type === "EXPENSE" || account.type === "OTHER_EXPENSE") netIncomeMinor = addBalanceMinor(netIncomeMinor, -t.netMinor);
      }
      return {
        currency, totalAssets, totalLiabilities, totalEquity, netIncomeMinor,
        // Assets = Liabilities + Equity + Current-period Net Income (pre-close)
        isBalanced: totalAssets === addBalanceMinor(addBalanceMinor(totalLiabilities, totalEquity), netIncomeMinor),
      };
    });

    // Legacy top-level figures = org-currency subtotal; the equation must
    // hold in EVERY currency for the sheet to count as balanced.
    const org = totalsByCurrency.find((c) => c.currency === orgCurrency)!;

    return {
      assetRows, liabilityRows, equityRows,
      totalAssets: org.totalAssets,
      totalLiabilities: org.totalLiabilities,
      totalEquity: org.totalEquity,
      netIncomeMinor: org.netIncomeMinor,
      isBalanced: totalsByCurrency.every((c) => c.isBalanced),
      currency: orgCurrency,
      totalsByCurrency,
    };
  },
});

// ─── AR Aging ─────────────────────────────────────────────────────────────────

/**
 * Allocated amount as of a historical date, for every receivable in the org
 * at once. Reversing an allocation patches the original row's status to
 * REVERSED (in place) and inserts a separate marker row for the reversal —
 * so filtering live rows by `status === "ACTIVE"` reflects only the CURRENT
 * state, not the state as of an arbitrary past date. An allocation active on
 * asOfDate but reversed after it must still count; one reversed before
 * asOfDate must not.
 *
 * Scans `paymentAllocations` once per report call (via the `by_org` index)
 * instead of once per receivable — the previous per-receivable `by_receivable`
 * query was an N+1 that degrades on orgs with a large receivable history.
 */
async function getAllocatedAsOfByReceivable(
  ctx: QueryCtx,
  orgId: Id<"organizations">,
  asOfDate: number
): Promise<Map<string, number>> {
  const allAllocations = await ctx.db
    .query("paymentAllocations")
    .withIndex("by_org", (q) => q.eq("orgId", orgId))
    .collect();

  const reversedAtByOriginal = new Map<string, number>();
  for (const a of allAllocations) {
    if (a.reversalOfAllocationId) {
      reversedAtByOriginal.set(a.reversalOfAllocationId, a.createdAt);
    }
  }

  const allocatedByReceivable = new Map<string, number>();
  for (const a of allAllocations) {
    if (a.reversalOfAllocationId) continue; // marker row, not an original allocation
    if (a.createdAt > asOfDate) continue; // didn't exist yet as of the date
    const reversedAt = reversedAtByOriginal.get(a._id);
    if (reversedAt !== undefined && reversedAt <= asOfDate) continue; // reversed by then
    const key = a.receivableDocumentId;
    allocatedByReceivable.set(key, (allocatedByReceivable.get(key) ?? 0) + a.amountMinor);
  }
  return allocatedByReceivable;
}

/**
 * Receivables issued on or before asOfDate that had NOT yet been cancelled as
 * of that date. Cancellation reverses a receivable's allocations (so
 * getAllocatedAsOfByReceivable stops counting them from cancelledAt onward),
 * but without also excluding the receivable itself here, it would reappear
 * as fully outstanding for every asOfDate on/after cancellation — even though
 * the GL side was already zeroed out by the same cancellation's reversal
 * journal (hookSaleCancelled). A receivable cancelled AFTER asOfDate must
 * still count, exactly like the CURRENT-status independence documented above
 * for arAging/subledgerReconciliation — only whether it was cancelled BY
 * asOfDate matters.
 *
 * Two index reads: never cancelled and issued by asOfDate, plus cancelled
 * after asOfDate (issueDate applied in memory; it follows an inequality).
 */
async function getReceivablesAsOf(
  ctx: QueryCtx,
  orgId: Id<"organizations">,
  asOfDate: number
) {
  const [neverCancelled, cancelledAfter] = await Promise.all([
    ctx.db
      .query("receivableDocuments")
      .withIndex("by_org_cancelledAt_issueDate", (q) =>
        q.eq("orgId", orgId).eq("cancelledAt", undefined).lte("issueDate", asOfDate)
      )
      .collect(),
    ctx.db
      .query("receivableDocuments")
      .withIndex("by_org_cancelledAt_issueDate", (q) => q.eq("orgId", orgId).gt("cancelledAt", asOfDate))
      .collect(),
  ]);
  // Both streams are in issueDate order, not insertion order, so the merge sort stays.
  return mergeByCreation([neverCancelled, cancelledAfter.filter((r) => r.issueDate <= asOfDate)]);
}

type AgingBuckets = { current: number; days30: number; days60: number; days90: number; over90: number };
type AgingRow = {
  receivableId: string;
  customerId: string | undefined;
  dueDate: number;
  originalAmountMinor: number;
  outstandingMinor: number;
  ageDays: number;
  bucket: string;
};

export const arAging = query({
  args: {
    orgId: v.id("organizations"),
    asOfDate: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    await requireTenantAuth(ctx, args.orgId, [PERMISSIONS.VIEW_FINANCE]);
    await requireFeature(ctx, args.orgId, "accounting");

    const asOfDate = args.asOfDate ?? Date.now();

    // Scan every receivable issued on or before asOfDate regardless of its
    // CURRENT status — a receivable that was open as of asOfDate but has since
    // been fully paid must still appear in a historical report; filtering by
    // by_org_status (current status) would make it invisible. "Outstanding as
    // of asOfDate" is instead derived purely from allocations that themselves
    // existed by that date (below), which is what actually makes this correct.
    // The one exception is cancellation (getReceivablesAsOf) — a cancelled
    // receivable's reversed allocations stop counting as of cancelledAt, so
    // the receivable itself must also stop counting from cancelledAt onward,
    // or it would reappear as fully outstanding forever after cancellation.
    const allReceivables = await getReceivablesAsOf(ctx, args.orgId, asOfDate);
    const allocatedByReceivable = await getAllocatedAsOfByReceivable(ctx, args.orgId, asOfDate);

    const byCurrency = new Map<string, { buckets: AgingBuckets; rows: AgingRow[] }>();

    for (const rec of allReceivables) {
      const allocated = allocatedByReceivable.get(rec._id) ?? 0;
      const outstanding = Math.max(0, rec.originalAmountMinor - allocated);
      if (outstanding === 0) continue;

      const ageDays = Math.floor((asOfDate - rec.dueDate) / 86400_000);
      let bucket: keyof AgingBuckets;
      if (ageDays <= 0) { bucket = "current"; }
      else if (ageDays <= 30) { bucket = "days30"; }
      else if (ageDays <= 60) { bucket = "days60"; }
      else if (ageDays <= 90) { bucket = "days90"; }
      else { bucket = "over90"; }

      const entry = byCurrency.get(rec.currency) ?? {
        buckets: { current: 0, days30: 0, days60: 0, days90: 0, over90: 0 },
        rows: [],
      };
      entry.buckets[bucket] += outstanding;
      entry.rows.push({
        receivableId: rec._id,
        customerId: rec.customerId?.toString(),
        dueDate: rec.dueDate,
        originalAmountMinor: rec.originalAmountMinor,
        outstandingMinor: outstanding,
        ageDays,
        bucket,
      });
      byCurrency.set(rec.currency, entry);
    }

    // Different currencies' minor units (e.g. JOD fils vs USD cents) are never
    // summed together — each currency gets its own bucket set and total.
    const currencies = [...byCurrency.keys()].sort((a, b) => a.localeCompare(b));
    return {
      currencies,
      byCurrency: Object.fromEntries(
        currencies.map((currency) => {
          const entry = byCurrency.get(currency)!;
          return [
            currency,
            {
              rows: entry.rows,
              buckets: entry.buckets,
              totalOutstandingMinor: Object.values(entry.buckets).reduce((s, v) => s + v, 0),
            },
          ];
        })
      ),
    };
  },
});

// ─── Subledger-to-GL Reconciliation ──────────────────────────────────────────

export type SubledgerReconciliationResult = {
  currencies: string[];
  byCurrency: Record<
    string,
    { glArBalanceMinor: number; subledgerOutstandingMinor: number; discrepancyMinor: number; manualMinor: number; residualMinor: number; isReconciled: boolean }
  >;
  isReconciled: boolean;
};

/**
 * Shared with accountingPeriods.ts's close-checklist, which needs the same
 * AR-vs-GL check as of a period's end date without duplicating the logic.
 */
export async function computeSubledgerReconciliation(
  ctx: QueryCtx,
  orgId: Id<"organizations">,
  toDate: number | undefined,
  scopeGlToControls = false,
): Promise<SubledgerReconciliationResult> {
    // GL total for AR accounts — cumulative from inception to toDate so the
    // basis matches the subledger outstanding balance (not period movement).
    const accounts = await ctx.db
      .query("chartOfAccounts")
      .withIndex("by_org_type", (q) => q.eq("orgId", orgId).eq("type", "ASSET"))
      .collect();

    const arAccountIds = new Set(accounts.filter((a) =>
      a.systemKey === SYSTEM_KEYS.ACCOUNTS_RECEIVABLE_CUSTOMERS ||
      a.systemKey === SYSTEM_KEYS.ACCOUNTS_RECEIVABLE_FINANCE_COMPANIES
    ).map((a) => a._id));

    const lines = scopeGlToControls
      ? await getPostedControlLines(ctx, orgId, arAccountIds, toDate)
      : await getPostedLines(ctx, orgId, undefined, toDate);
    const arLines = lines.filter((l) => arAccountIds.has(l.accountId));
    // Never sum minor units across currencies (JOD fils + USD cents is not a
    // meaningful number) — accumulate each currency's GL balance separately.
    const glByCurrency = new Map<string, number>();
    for (const l of arLines) {
      glByCurrency.set(l.currency, (glByCurrency.get(l.currency) ?? 0) + l.debitMinor - l.creditMinor);
    }

    // Subledger total — scan every receivable issued on or before toDate
    // regardless of its CURRENT status, same reasoning as arAging: a
    // receivable open as of toDate but since fully paid must still count
    // (and one cancelled by toDate must not — see getReceivablesAsOf).
    const effectiveAsOf = toDate ?? Date.now();
    const allRecs = await getReceivablesAsOf(ctx, orgId, effectiveAsOf);
    const allocatedByReceivable = await getAllocatedAsOfByReceivable(ctx, orgId, effectiveAsOf);

    const subByCurrency = new Map<string, number>();
    for (const rec of allRecs) {
      const allocated = allocatedByReceivable.get(rec._id) ?? 0;
      const outstanding = Math.max(0, rec.originalAmountMinor - allocated);
      subByCurrency.set(rec.currency, (subByCurrency.get(rec.currency) ?? 0) + outstanding);
    }

    // SCRUM-1057 D5: the manual-journal amount is named; the blocker follows the residual (gl - sub - manual).
    const combined = await combineWithManualOrUnnamed(ctx, { orgId, accounts: arAccountIds, sign: "DEBIT", cutoff: toDate }, glByCurrency, subByCurrency);
    const byCurrency = Object.fromEntries(combined.currencies.map((currency) => {
      const { glBalanceMinor: glArBalanceMinor, subledgerBalanceMinor: subledgerOutstandingMinor, ...rest } = combined.byCurrency[currency];
      return [currency, { glArBalanceMinor, subledgerOutstandingMinor, ...rest }];
    }));
    return { currencies: combined.currencies, byCurrency, isReconciled: combined.isReconciled };
}

export const subledgerReconciliation = query({
  args: {
    orgId: v.id("organizations"),
    // No fromDate: both sides are cumulative balances from inception to toDate
    // (not period movement), so a "from" bound has no meaningful effect here —
    // a prior version accepted one but silently ignored it, which is worse
    // than not accepting it at all.
    toDate: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    await requireTenantAuth(ctx, args.orgId, [PERMISSIONS.VIEW_FINANCE]);
    await requireFeature(ctx, args.orgId, "accounting");
    return computeSubledgerReconciliation(ctx, args.orgId, args.toDate);
  },
});

// ─── Additional GL-vs-subledger reconciliation reports ────────────────────────
//
// These four cover the remaining subledgers that only have one side of the
// picture today (a subledger table but no GL comparison): Vehicle Inventory,
// AP-Suppliers, Customer Deposits Liability, and Commission Payable. Unlike
// arAging/subledgerReconciliation above, the subledger side here reflects
// CURRENT state, not a point-in-time reconstruction as of `toDate` — none of
// these four track historical state changes (e.g. a vehicle's status history
// isn't recorded), so building that rigor isn't possible without new audit
// tables. `toDate` only bounds the GL side; for the common case (an
// unspecified toDate, defaulting to now) both sides line up exactly. These
// are informational reports for the accountant to check manually — not
// period-close blockers.
//
// Customer Deposits is the exception since SCRUM-858 (round-1 review F2): it
// refuses to compare when any deposit-side activity is dated after `toDate`
// and reports UNAVAILABLE instead of a difference (see
// hasDepositActivityAfter). The A/P case is tracked as SCRUM-876.

export type GlVsSubledgerResult = {
  attributionStatus?: "ATTRIBUTED" | "UNALLOCATED" | "UNAVAILABLE";
  heldOpeningMinor?: Record<string,number>;
  currencies: string[];
  byCurrency: Record<string, ReconciledCurrency>;
  isReconciled: boolean;
};

/** One system control account's ledger balance against its sub-ledger, with the manual-journal amount named (SCRUM-1057 D5). */
async function reconcileSystemAccount(
  ctx: QueryCtx,
  orgId: Id<"organizations">,
  request: { systemKey: SystemKey; toDate: number | undefined; scopeGlToControls: boolean },
  subByCurrency: Map<string, number>,
): Promise<GlVsSubledgerResult> {
  const { systemKey, toDate, scopeGlToControls } = request;
  const account = await ctx.db
    .query("chartOfAccounts")
    .withIndex("by_org_systemKey", (q) => q.eq("orgId", orgId).eq("systemKey", systemKey))
    .unique();

  const glByCurrency = new Map<string, number>();
  if (account) {
    const posted = scopeGlToControls
      ? await getPostedControlLines(ctx, orgId, new Set([account._id]), toDate)
      : await getPostedLines(ctx, orgId, undefined, toDate);
    for (const l of posted.filter((line) => line.accountId === account._id)) {
      const delta = account.normalBalance === "DEBIT" ? l.debitMinor - l.creditMinor : l.creditMinor - l.debitMinor;
      glByCurrency.set(l.currency, (glByCurrency.get(l.currency) ?? 0) + delta);
    }
  }
  const accounts = new Set(account ? [account._id] : []);
  return combineWithManualOrUnnamed(ctx, { orgId, accounts, sign: account?.normalBalance === "CREDIT" ? "CREDIT" : "DEBIT", cutoff: toDate }, glByCurrency, subByCurrency);
}

/**
 * Shared with accountingPeriods.ts's close-checklist, same reason as
 * computeSubledgerReconciliation above.
 */
export async function computeVehicleInventoryReconciliation(
  ctx: QueryCtx,
  orgId: Id<"organizations">,
  toDate: number | undefined,
  scopeGlToControls = false,
): Promise<GlVsSubledgerResult> {
  const orgCurrency = await getOrgCurrencyForReports(ctx, orgId);
  const vehicles = await ctx.db
    .query("vehicles")
    .withIndex("by_org", (q) => q.eq("orgId", orgId))
    .collect();
  // Sourced/drop-ship vehicles never capitalize into Vehicle Inventory
  // (ruleSaleCompleted credits AP-Suppliers for them instead) — excluding
  // status SOLD/ARCHIVED leaves everything still physically in stock.
  const inStock = vehicles.filter((v) =>
    !v.isDeleted && v.sourceType !== "SOURCED" && v.status !== "SOLD" && v.status !== "ARCHIVED"
  );

  let subledgerMinor = 0;
  for (const vehicle of inStock) {
    const cost = await computeVehicleCapitalizedCost(ctx, vehicle);
    if (cost > 0) subledgerMinor += toMinorUnits(cost, orgCurrency);
  }

  const subByCurrency = new Map<string, number>();
  if (subledgerMinor > 0) subByCurrency.set(orgCurrency, subledgerMinor);

  return reconcileSystemAccount(ctx, orgId, { systemKey: SYSTEM_KEYS.VEHICLE_INVENTORY, toDate, scopeGlToControls }, subByCurrency);
}

export const vehicleInventoryReconciliation = query({
  args: { orgId: v.id("organizations"), toDate: v.optional(v.number()) },
  handler: async (ctx, args) => {
    await requireTenantAuth(ctx, args.orgId, STATEMENT_PERMISSIONS);
    await requireFeature(ctx, args.orgId, "accounting");
    return computeVehicleInventoryReconciliation(ctx, args.orgId, args.toDate);
  },
});

/**
 * Prepaid Expenses asset (GL) vs the unamortized remainder of every ACTIVE
 * prepaid schedule (subledger). Like the other four here the subledger side is
 * CURRENT state, so this is an informational report / close warning, not a
 * close blocker — but for a clean books it should be zero-discrepancy.
 */
export async function computePrepaidExpensesReconciliation(
  ctx: QueryCtx,
  orgId: Id<"organizations">,
  toDate: number | undefined
): Promise<GlVsSubledgerResult> {
  const active = await ctx.db
    .query("prepaidExpenseSchedules")
    .withIndex("by_org_status", (q) => q.eq("orgId", orgId).eq("status", "ACTIVE"))
    .collect();

  const subByCurrency = new Map<string, number>();
  for (const s of active) {
    const source = await resolvePrepaidScheduleSource(ctx, orgId, s._id);
    if (source.kind === "UNAVAILABLE") throw new ConvexError(source.reason);
    const remaining = Math.max(s.totalMinor - s.recognizedMinor, 0);
    if (remaining > 0) subByCurrency.set(s.currency, (subByCurrency.get(s.currency) ?? 0) + remaining);
  }

  return reconcileSystemAccount(ctx, orgId, { systemKey: SYSTEM_KEYS.PREPAID_EXPENSES, toDate, scopeGlToControls: false }, subByCurrency);
}

export const prepaidExpensesReconciliation = query({
  args: { orgId: v.id("organizations"), toDate: v.optional(v.number()) },
  handler: async (ctx, args) => {
    await requireTenantAuth(ctx, args.orgId, [PERMISSIONS.VIEW_FINANCE]);
    await requireFeature(ctx, args.orgId, "accounting");
    return computePrepaidExpensesReconciliation(ctx, args.orgId, args.toDate);
  },
});

export type PrepaidRecognitionShortfallResult = {
  hasShortfall: boolean;
  scheduleCount: number; // schedules that are behind as of the date
  byCurrency: Record<string, number>; // unrecognized-but-due minor units, per currency
};

/**
 * How much prepaid recognition is DUE through `asOfDate` but has not yet been
 * recognized on the subledger. Unlike prepaidExpensesReconciliation (a
 * remaining-vs-GL current-state check that a stalled schedule still passes
 * because the GL and subledger fall behind together), this compares each
 * schedule's authoritative "should have recognized by now" figure against what
 * it actually has — so it catches a schedule the monthly cron never advanced
 * (e.g. an expense paid mid-period, with the period closed before the next
 * cron run). A positive shortfall means the period's P&L is missing expense
 * that belongs in it, which is a genuine books error, not a timing artifact —
 * hence a close BLOCKER rather than a warning.
 */
export async function computePrepaidRecognitionShortfall(
  ctx: QueryCtx,
  orgId: Id<"organizations">,
  asOfDate: number
): Promise<PrepaidRecognitionShortfallResult> {
  const schedules = await ctx.db
    .query("prepaidExpenseSchedules")
    .withIndex("by_org", (q) => q.eq("orgId", orgId))
    .collect();

  const byCurrency: Record<string, number> = {};
  let scheduleCount = 0;
  for (const s of schedules) {
    const source = await resolvePrepaidScheduleSource(ctx, orgId, s._id);
    if (source.kind === "UNAVAILABLE") throw new ConvexError(source.reason);
    if (s.status === "CANCELLED") continue;
    const dueMinor = recognizedDueThroughDateMinor(
      { totalMinor: s.totalMinor, termMonths: s.termMonths, startYearMonth: s.startYearMonth, currency: s.currency },
      { recognizedMinor: s.recognizedMinor, monthsRecognized: s.monthsRecognized ?? 0 },
      asOfDate
    );
    const shortfall = dueMinor - s.recognizedMinor;
    if (shortfall > 0) {
      byCurrency[s.currency] = (byCurrency[s.currency] ?? 0) + shortfall;
      scheduleCount++;
    }
  }

  return { hasShortfall: scheduleCount > 0, scheduleCount, byCurrency };
}

/**
 * SCRUM-651 (D-42). The AP-Suppliers subledger and its honesty about what it could see.
 *
 * AVAILABLE: `byCurrency` / `isReconciled` are the real comparison.
 * UNAVAILABLE: the whole truth could not be read, so NOTHING is claimed - `isReconciled` is false
 * and `currencies` / `byCurrency` are empty. A consumer that only reads `isReconciled` can
 * therefore never mistake "could not check" for "reconciled"; `status` / `unavailableReason` say why.
 */
export type SupplierPayablesReconciliationResult = GlVsSubledgerResult & {
  status: "AVAILABLE" | "UNAVAILABLE";
  unavailableReason?: SupplierPayablesUnavailableReason;
  /** Present on AVAILABLE results (SCRUM-858); see OpeningDifferenceReport. */
  unexplainedOpeningDifference?: OpeningDifferenceReport;
};

/**
 * SCRUM-876. POST_CUTOFF_ACTIVITY: the subledger and the GL cannot be shown to be measured at the
 * cutoff (a native payable row moved after it, or the AP control account holds a line dated after it).
 * INVALID_DATE: the cutoff is not a finite instant.
 * INCONSISTENT_REFERENCE (SCRUM-889): a journal line carries another organization's id, or an A/P-account
 * line names a parent entry that is missing or belongs to another organization.
 */
type SupplierPayablesUnavailableReason =
  | "OVER_LIMIT"
  | "PENDING_POSTINGS"
  | "OPENING_SOURCE_UNAVAILABLE"
  | "POST_CUTOFF_ACTIVITY"
  | "INVALID_DATE"
  | "INCONSISTENT_REFERENCE";

/**
 * How many supplier-payable rows (all open-balance statuses and CANCELLED together) and, separately, how many
 * outbox events / drafts one reconciliation reads before it declares itself UNAVAILABLE. The whole
 * figure is needed to be true, so a truncated read is refused rather than summed. Convex allows 32,000
 * documents scanned and 4,096 index ranges per function (https://docs.convex.dev/production/state/limits);
 * this figure has not been re-derived against both (the A/R reader's budget has: see
 * SUPPLIER_RECEIVABLES_RECON_LIMITS). The limit bounds this function's own payable, outbox and draft reads
 * and, since SCRUM-889, the extra control-account line and parent-entry reads of the checked GL read
 * (getCumulativeBalancesAsOfChecked), which also has a byte cap (SUPPLIER_PAYABLES_RECON_READ_BYTES_LIMIT) and is
 * admitted read by read against the transaction's own remaining headroom. The caps do not budget that read's walk over
 * the period's entries and lines, or the rest of the period-close checklist; the headroom check is what accounts for
 * them. Fully paid rows still count toward it.
 */
const SUPPLIER_PAYABLES_RECON_READ_LIMIT = 4000;

/**
 * The byte cap of the checked GL read's extra verification pass (SCRUM-889 round 4), beside the document cap above,
 * measured with `getDocumentSize`: Convex caps one function at 16 MiB read as well as 32,000 documents
 * (https://docs.convex.dev/production/state/limits), and a journal line's description or an entry's memo is an
 * unbounded string. This is an UPPER BOUND on the pass's own spend and nothing more. The limit is per transaction, and
 * the unchanged entry walk, which reads the same lines once, spends first and is not visible to a constant: round 5
 * showed 12.8 MB of lines the walk reads fit under 16 MiB while a 4 MiB cap still let the pass run into the limit. The
 * pass is therefore also admitted before every read against the transaction's remaining headroom
 * (`ctx.meta.getTransactionMetrics()`, see getCumulativeBalancesAsOfChecked), which is what keeps it from throwing.
 */
const SUPPLIER_PAYABLES_RECON_READ_BYTES_LIMIT = 4 * 1024 * 1024;

/**
 * How many AP-control lines dated after the cutoff are attributed one by one (one journal-entry read each)
 * when no native payable survives. Kept small because every attribution is a point read against Convex's
 * 4,096-index-range ceiling, which the per-payable opening-basis lookups already draw on. The first later line
 * is enough for the common case, so this bounds only the case where retained opening payables are being excused.
 */
const SUPPLIER_PAYABLES_RECON_LATER_LINE_LIMIT = 200;

/**
 * Every status that can carry an open balance, in read order. Exhaustive over the schema's status
 * union, so a new payable status fails typecheck until it is classified. CANCELLED is the one
 * status whose AP credit is reversed.
 */
const SUPPLIER_PAYABLE_STATUS_CARRIES_BALANCE = {
  PENDING: true,
  NOT_YET_DUE: true,
  DUE_ON_SALE: true,
  PARTIALLY_PAID: true,
  DISPUTED: true,
  PAID: true,
  CANCELLED: false,
} satisfies Record<Doc<"vehicleSupplierPayables">["status"], boolean>;
const SUPPLIER_PAYABLE_OPEN_STATUSES = (
  Object.keys(SUPPLIER_PAYABLE_STATUS_CARRIES_BALANCE) as Array<keyof typeof SUPPLIER_PAYABLE_STATUS_CARRIES_BALANCE>
).filter((status) => SUPPLIER_PAYABLE_STATUS_CARRIES_BALANCE[status]);
/** Open statuses first, then CANCELLED (see the cancelled-row guard in computeSupplierPayablesReconciliation). */
const SUPPLIER_PAYABLE_RECON_READ_STATUSES: ReadonlyArray<Doc<"vehicleSupplierPayables">["status"]> = [
  ...SUPPLIER_PAYABLE_OPEN_STATUSES,
  "CANCELLED",
];

/** Posting event types whose rule touches ACCOUNTS_PAYABLE_SUPPLIERS (classified in postingRules.ts). */
export const AP_AFFECTING_EVENT_TYPES: ReadonlySet<string> = new Set(
  Object.entries(AP_AFFECTING_BY_EVENT_TYPE)
    .filter(([, affectsAp]) => affectsAp)
    .map(([eventType]) => eventType)
);

/**
 * Whether a queued posting could move the GL, with the original-event lookups held to the transaction's read budget
 * (transactionReadHeadroom.ts): each queued reversal's original is an `accountingEvents` document with an unbounded `payload`, so
 * the lookups are read one at a time, each after a headroom check. `OVER_LIMIT` means the budget ran out before the answer was
 * known; the caller must not read that as "nothing pending" (#764 round 5).
 */
export async function pendingAffectingPostingState(
  ctx: Pick<QueryCtx, "db"> & HeadroomCtx,
  events: Array<Doc<"pendingAccountingEvents">>,
  affectingEventTypes: ReadonlySet<string>
): Promise<"NONE" | "AFFECTING" | "OVER_LIMIT"> {
  const reversals: Array<Doc<"pendingAccountingEvents">> = [];
  for (const event of events) {
    if (event.kind === "REVERSE") reversals.push(event);
    else if (!event.eventType || affectingEventTypes.has(event.eventType)) return "AFFECTING";
  }
  const originalOrgs = new Map<NonNullable<Doc<"pendingAccountingEvents">["originalEventId"]>, Id<"organizations">>();
  for (const event of reversals) {
    if (!event.originalEventId) return "AFFECTING";
    originalOrgs.set(event.originalEventId, event.orgId);
  }
  for (const [id, orgId] of originalOrgs) {
    if (!(await hasReadHeadroom(ctx))) return "OVER_LIMIT";
    const original = await ctx.db.get(id);
    if (!original || original.orgId !== orgId || affectingEventTypes.has(original.eventType)) return "AFFECTING";
  }
  return "NONE";
}

export async function hasPendingAffectingPosting(
  ctx: Pick<QueryCtx, "db"> | OpeningReadCtx,
  events: Array<Doc<"pendingAccountingEvents">>,
  affectingEventTypes: ReadonlySet<string>
): Promise<boolean> {
  // Postings need no reads, so settle them first.
  const reversals: Array<Doc<"pendingAccountingEvents">> = [];
  for (const event of events) {
    if (event.kind === "REVERSE") reversals.push(event);
    else if (!event.eventType || affectingEventTypes.has(event.eventType)) return true;
  }
  // A queued reversal inherits the AP effect of the event it reverses. One that cannot be
  // resolved is treated as AP-affecting: unknown must not read as safe.
  // `db.get` does not scope by tenant, so an original owned by another organization is unresolved too
  // (SCRUM-889): a foreign event's type must not decide this organization's reconciliation.
  const originalOrgs = new Map<NonNullable<Doc<"pendingAccountingEvents">["originalEventId"]>, Id<"organizations">>();
  for (const event of reversals) {
    if (!event.originalEventId) return true;
    originalOrgs.set(event.originalEventId, event.orgId);
  }
  const originals = await Promise.all([...originalOrgs].map(async ([id, orgId]) => ({ orgId, original: await openingDatabase(ctx).get(id) })));
  return originals.some(({ orgId, original }) => !original || original.orgId !== orgId || affectingEventTypes.has(original.eventType));
}

/**
 * A manual journal or opening-balance draft still awaiting approval that touches the AP account
 * will move the GL when approved, so the comparison is not final. "over" = could not read them all.
 */
async function pendingControlAccountDraftState(
  ctx: OpeningReadCtx,
  orgId: Id<"organizations">,
  readLimit: number,
  controlAccountKey: SystemKey,
  additionalAccounts: ReadonlySet<Id<"chartOfAccounts">> = new Set(),
): Promise<"NONE" | "PENDING" | "OVER_LIMIT"> {
  const [apAccount, manual, opening] = await Promise.all([
    openingDatabase(ctx)
      .query("chartOfAccounts")
      .withIndex("by_org_systemKey", (q) => q.eq("orgId", orgId).eq("systemKey", controlAccountKey))
      .unique(),
    openingDatabase(ctx)
      .query("manualJournalDrafts")
      .withIndex("by_org_status", (q) => q.eq("orgId", orgId).eq("status", "PENDING_APPROVAL"))
      .take(readLimit + 1),
    openingDatabase(ctx)
      .query("openingBalanceDrafts")
      .withIndex("by_org_status", (q) => q.eq("orgId", orgId).eq("status", "PENDING_APPROVAL"))
      .take(readLimit + 1),
  ]);
  if (!apAccount && additionalAccounts.size === 0) return "NONE";
  if (manual.length > readLimit || opening.length > readLimit) return "OVER_LIMIT";

  const touchesAp = [...manual, ...opening].some((d) => d.lines.some((line) => line.accountId === apAccount?._id || additionalAccounts.has(line.accountId)));
  return touchesAp ? "PENDING" : "NONE";
}

async function supplierPayableOpenBalanceAsOf(
  ctx: OpeningReadCtx,
  request: Readonly<{ orgId: Id<"organizations">; payable: Doc<"vehicleSupplierPayables">; cutoff: number }>,
): Promise<
  | { status: "AVAILABLE"; openMinor: number | null; accountId?: Id<"chartOfAccounts"> }
  | { status: "UNAVAILABLE"; reason: "OPENING_SOURCE_UNAVAILABLE" | "OVER_LIMIT" }
> {
  const { orgId, payable: p, cutoff } = request;
  let openMinor: number;
  let basis;
  try {
    basis = await openingPayableBasis(ctx, orgId, p);
  } catch (error) {
    if (error instanceof ReadHeadroomExhausted) throw error;
    return { status: "UNAVAILABLE", reason: "OPENING_SOURCE_UNAVAILABLE" };
  }
  if (basis) {
    if (basis.asOfDate > cutoff) return { status: "AVAILABLE", openMinor: null, accountId: basis.accountId };
    const payments = await openingDatabase(ctx)
      .query("openingPayablePayments")
      .withIndex("by_payable", (q) => q.eq("payableId", p._id))
      .take(101);
    if (payments.length > 100) return { status: "UNAVAILABLE", reason: "OVER_LIMIT" };
    if (
      payments.some(
        (payment) =>
          payment.orgId !== orgId ||
          payment.openingBalanceDraftId !== basis.draftId ||
          payment.openingRowKey !== basis.rowKey ||
          !Number.isSafeInteger(payment.amountMinor) ||
          payment.amountMinor <= 0 ||
          payment.currency !== p.currency,
      )
    )
      return { status: "UNAVAILABLE", reason: "OPENING_SOURCE_UNAVAILABLE" };
    const paid = payments
      .filter(
        (payment) =>
          payment.occurredAt <= cutoff &&
          (payment.status !== "REVERSED" || (payment.reversedAt !== undefined && payment.reversedAt > cutoff)),
      )
      .reduce((sum, payment) => sum + payment.amountMinor, 0);
    openMinor = basis.amountMinor - paid;
  } else openMinor = toMinorUnits(p.amountDue, p.currency) - toMinorUnits(settlementView(p).amountPaid, p.currency);
  return { status: "AVAILABLE", openMinor, accountId: basis?.accountId };
}

/** True when a lifecycle stamp is after the cutoff, or is not a finite instant (it cannot be placed before it). */
const stampAfter = (stamp: number | undefined, cutoff: number): boolean =>
  stamp !== undefined && (!Number.isFinite(stamp) || stamp > cutoff);

/** True when any lifecycle stamp on a LIVE native row is after the cutoff. */
function nativePayableMovedAfter(payable: Doc<"vehicleSupplierPayables">, cutoff: number): boolean {
  return [payable.createdAt, payable.updatedAt, payable.paidAt, payable.disputedAt, payable.cancelledAt].some((stamp) =>
    stampAfter(stamp, cutoff),
  );
}

/**
 * True when a CANCELLED native row cannot be placed on the cutoff's side of its own life: it was written
 * after the cutoff, or it was cancelled after it. Such a row contributes nothing now but stood for its
 * AP credit at the cutoff, and its reversal is dated after the cutoff, so neither side can be restated.
 * Cancellation stamps `cancelledAt` and `updatedAt` together; a legacy row without `cancelledAt` is
 * placed by `updatedAt`. A row cancelled at or before the cutoff and merely touched later still
 * contributes zero at the cutoff, so a later `updatedAt` alone does not refuse it.
 */
function cancelledNativePayableMovedAfter(payable: Doc<"vehicleSupplierPayables">, cutoff: number): boolean {
  return stampAfter(payable.createdAt, cutoff) || stampAfter(payable.cancelledAt ?? payable.updatedAt, cutoff);
}

/**
 * SCRUM-876 round 3. Is there AP-control activity dated after the cutoff that the comparison cannot account for?
 *
 * The GL side is always read as of the cutoff, so a later line cannot distort it. What a later line can do is
 * mark that the NATIVE subledger moved after the cutoff: native rows are only their current state, and once a
 * row is hard-deleted its own timestamps are gone with it. So:
 * - while a native row survives, any later line is treated as possibly its effect (a future-dated credit,
 *   a payment, a reversal): UNEXPLAINED, without further reads;
 * - with no native row, each later line is attributed through its journal entry. It is EXPLAINED only when a
 *   retained opening payable already rebuilt as of the cutoff accounts for it (a settlement or its reversal,
 *   both of which carry the payable as their source) or when it is an opening-balance posting, whose own
 *   date places it on the right side of the cutoff on both sides of the comparison. Anything else - a sale or
 *   acquisition posting, a reversal of one, a payable that no longer exists, a journal that merely has source type manual - is UNEXPLAINED (a PROVEN manual journal is named, SCRUM-1057 D5).
 *
 * `lineLimit` bounds the later lines attributed (one entry read each). More than that is OVER_LIMIT, never assumed explained.
 */
async function laterApControlActivity(
  ctx: OpeningReadCtx,
  request: Readonly<{
    orgId: Id<"organizations">;
    accountId: Id<"chartOfAccounts">;
    cutoff: number;
    hasNativeRow: boolean;
    datedOpeningPayableIds: ReadonlySet<string>;
    lineLimit: number;
  }>,
): Promise<"NONE" | "UNEXPLAINED" | "OVER_LIMIT"> {
  const { orgId, accountId, cutoff, hasNativeRow, datedOpeningPayableIds, lineLimit } = request;
  const lines = await openingDatabase(ctx)
    .query("journalLines")
    .withIndex("by_org_account_date", (q) => q.eq("orgId", orgId).eq("accountId", accountId).gt("accountingDate", cutoff))
    .take(lineLimit + 1);
  if (lines.length === 0) return "NONE";
  // SCRUM-1057 D5: a manual journal proven by its own event is named later activity. It moves no payable row, so it neither
  // marks the native sub-ledger as moved nor needs attributing; every other later line is judged exactly as before.
  const manual = await loadManualJournals(ctx, orgId);
  if (manual.status === "OVER_LIMIT") return "OVER_LIMIT";
  const others = lines.filter((line) => !manual.ids.has(line.journalEntryId));
  if (others.length === 0) return lines.length > lineLimit ? "OVER_LIMIT" : "NONE";
  if (hasNativeRow) return "UNEXPLAINED";
  if (lines.length > lineLimit) return "OVER_LIMIT";
  for (const entryId of new Set(others.map((line) => line.journalEntryId))) {
    const entry = await openingDatabase(ctx).get(entryId);
    if (!entry || entry.orgId !== orgId) return "UNEXPLAINED";
    if (entry.category === "OPENING_BALANCE") continue;
    if (entry.sourceType === "vehicleSupplierPayables" && datedOpeningPayableIds.has(entry.sourceId)) continue;
    return "UNEXPLAINED";
  }
  return "NONE";
}

export async function computeSupplierPayablesReconciliation(
  ctx: OpeningReadCtx,
  orgId: Id<"organizations">,
  toDate: number | undefined,
  opts: {
    readLimit?: number;
    /** Byte cap (`getDocumentSize`) of the checked GL read's verification pass (tests); defaults to SUPPLIER_PAYABLES_RECON_READ_BYTES_LIMIT. */
    readBytesLimit?: number;
    /** PENDING + FAILED outbox rows the caller already read (period close shares them); read here if omitted. */
    outboxEvents?: Array<Doc<"pendingAccountingEvents">>;
  } = {}
): Promise<SupplierPayablesReconciliationResult> {
  return verifyOpeningRead<SupplierPayablesReconciliationResult>(ctx, guarded => readSupplierPayablesReconciliation(guarded, orgId, toDate, opts), () => ({
    status: "UNAVAILABLE", unavailableReason: "OVER_LIMIT", currencies: [], byCurrency: {}, isReconciled: false,
  }));
}

async function readSupplierPayableRows(
  ctx: OpeningReadCtx,
  orgId: Id<"organizations">,
  readLimit: number,
): Promise<Array<Doc<"vehicleSupplierPayables">> | null> {
  const rows: Array<Doc<"vehicleSupplierPayables">> = [];
  let overLimit = false;
  await inTurn(SUPPLIER_PAYABLE_RECON_READ_STATUSES, async (status) => {
    if (overLimit) return;
    const budget = readLimit - rows.length;
    const batch = await openingDatabase(ctx)
      .query("vehicleSupplierPayables")
      .withIndex("by_org_status", (q) => q.eq("orgId", orgId).eq("status", status))
      .take(budget + 1);
    if (batch.length > budget) {
      overLimit = true;
      return;
    }
    rows.push(...batch);
  });
  return overLimit ? null : rows;
}

interface SupplierPayableSubledger {
  subByCurrency: Map<string, number>;
  controlAccounts: Set<Id<"chartOfAccounts">>;
  hasNativeRow: boolean;
  datedOpeningPayableIds: Set<string>;
}

async function supplierPayablePendingRefusal(
  ctx: OpeningReadCtx,
  orgId: Id<"organizations">,
  readLimit: number,
  suppliedOutboxEvents: Array<Doc<"pendingAccountingEvents">> | undefined,
): Promise<SupplierPayablesUnavailableReason | null> {
  const readOutbox = async (): Promise<Array<Doc<"pendingAccountingEvents">> | null> => {
    const [queued, failed] = await Promise.all(
      (["PENDING", "FAILED"] as const).map((status) =>
        openingDatabase(ctx)
          .query("pendingAccountingEvents")
          .withIndex("by_org_status", (q) => q.eq("orgId", orgId).eq("status", status))
          .take(readLimit + 1)
      )
    );
    return queued.length > readLimit || failed.length > readLimit ? null : [...queued, ...failed];
  };
  const [outboxEvents, drafts] = await Promise.all([
    suppliedOutboxEvents ?? readOutbox(),
    pendingControlAccountDraftState(ctx, orgId, readLimit, SYSTEM_KEYS.ACCOUNTS_PAYABLE_SUPPLIERS),
  ]);
  if (!outboxEvents) return "OVER_LIMIT";
  if (await hasPendingAffectingPosting(ctx, outboxEvents, AP_AFFECTING_EVENT_TYPES)) return "PENDING_POSTINGS";
  if (drafts === "OVER_LIMIT") return "OVER_LIMIT";
  if (drafts === "PENDING") return "PENDING_POSTINGS";
  return null;
}

async function addSupplierPayableBalance(
  ctx: OpeningReadCtx,
  request: { orgId: Id<"organizations">; cutoff: number },
  p: Doc<"vehicleSupplierPayables">,
  subledger: SupplierPayableSubledger,
): Promise<SupplierPayablesUnavailableReason | null> {
  const { orgId, cutoff } = request;
  if (p.status === "CANCELLED") {
    // No balance now, and an opening-basis row keeps its own dated reconstruction (never read here).
    if (p.origin === "OPENING") return null;
    subledger.hasNativeRow = true;
    if (cancelledNativePayableMovedAfter(p, cutoff)) return "POST_CUTOFF_ACTIVITY";
    return null;
  }
  const balance = await supplierPayableOpenBalanceAsOf(ctx, { orgId, payable: p, cutoff });
  if (balance.status === "UNAVAILABLE") return balance.reason;
  if (balance.accountId) {
    subledger.controlAccounts.add(balance.accountId);
    subledger.datedOpeningPayableIds.add(p._id);
  } else {
    // A native row is only its CURRENT state (one cumulative `amountPaid`, one `updatedAt`). It stands
    // for the cutoff only when nothing on it moved after the cutoff; it cannot be restated to it.
    subledger.hasNativeRow = true;
    if (nativePayableMovedAfter(p, cutoff)) return "POST_CUTOFF_ACTIVITY";
  }
  if (balance.openMinor === null) return null;
  const openMinor = balance.openMinor;
  subledger.subByCurrency.set(p.currency, (subledger.subByCurrency.get(p.currency) ?? 0) + openMinor);
  return null;
}

async function accumulateSupplierPayableBalances(
  ctx: OpeningReadCtx,
  request: { orgId: Id<"organizations">; cutoff: number },
  rows: Array<Doc<"vehicleSupplierPayables">>,
  subledger: SupplierPayableSubledger,
): Promise<SupplierPayablesUnavailableReason | null> {
  let refusal: SupplierPayablesUnavailableReason | null = null;
  await inTurn(rows, async (p) => {
    if (refusal) return;
    refusal = await addSupplierPayableBalance(ctx, request, p, subledger);
  });
  if (refusal) return refusal;
  for (const [currency, minor] of subledger.subByCurrency) {
    if (minor === 0) subledger.subByCurrency.delete(currency);
  }
  return null;
}

function supplierPayableGlByCurrency(
  balances: CumulativeBalance[],
  controlAccounts: ReadonlySet<Id<"chartOfAccounts">>,
): Map<string, number> {
  const glByCurrency = new Map<string, number>();
  for (const balance of balances) {
    if (!controlAccounts.has(balance.accountId)) continue;
    glByCurrency.set(balance.currency, addBalanceMinor(glByCurrency.get(balance.currency) ?? 0, addBalanceMinor(balance.creditMinor, -balance.debitMinor)));
  }
  return glByCurrency;
}

async function readSupplierPayablesReconciliation(
  ctx: OpeningReadCtx,
  orgId: Id<"organizations">,
  toDate: number | undefined,
  opts: {
    readLimit?: number;
    /** Byte cap (`getDocumentSize`) of the checked GL read's verification pass (tests); defaults to SUPPLIER_PAYABLES_RECON_READ_BYTES_LIMIT. */
    readBytesLimit?: number;
    /** PENDING + FAILED outbox rows the caller already read (period close shares them); read here if omitted. */
    outboxEvents?: Array<Doc<"pendingAccountingEvents">>;
  } = {}
): Promise<SupplierPayablesReconciliationResult> {
  const readLimit = opts.readLimit ?? SUPPLIER_PAYABLES_RECON_READ_LIMIT;
  const readBytesLimit = opts.readBytesLimit ?? SUPPLIER_PAYABLES_RECON_READ_BYTES_LIMIT;
  const unavailable = (unavailableReason: SupplierPayablesUnavailableReason): SupplierPayablesReconciliationResult => ({
    currencies: [],
    byCurrency: {},
    isReconciled: false,
    status: "UNAVAILABLE",
    unavailableReason,
  });

  // ONE cutoff for the row guard and the ledger read. NaN and +/-Infinity pass `v.number()`, and every
  // comparison against NaN is false, so an unchecked value would read as "nothing is later".
  const cutoff = toDate ?? Date.now();
  if (!Number.isFinite(cutoff)) return unavailable("INVALID_DATE");

  // 1. Postings still in flight: the GL side is about to move, so a comparison now is not the truth.
  // The outbox and draft reads are independent, so they run together; the verdicts below are
  // still taken in the original order (outbox over-limit, queued posting, drafts).
  const pendingRefusal = await supplierPayablePendingRefusal(ctx, orgId, readLimit, opts.outboxEvents);
  if (pendingRefusal) return unavailable(pendingRefusal);

  // 2. Every payable, under one shared bound. Status is a label, not the balance: a payable leaves
  // PENDING on a partial payment or a dispute while the liability stands. CANCELLED rows are read last
  // (open-status verdicts keep their precedence) and contribute no balance, but a native one cancelled
  // after the cutoff stood for its AP credit at it (SCRUM-876), so they are read under the same bound.
  const rows = await readSupplierPayableRows(ctx, orgId, readLimit);
  if (!rows) return unavailable("OVER_LIMIT");

  // Signed open balance in minor units. Deliberately NOT clamped: an overpaid row is a real
  // negative that the GL carries (AP in debit), and a legacy PAID row with no amountPaid is read by
  // settlementView as fully paid (contributes 0). Soft-deleted vehicles do not matter - the
  // liability does not go away with the car.
  const subByCurrency = new Map<string, number>();
  const controlAccounts = new Set<Id<"chartOfAccounts">>();
  const canonical = await openingDatabase(ctx).query("chartOfAccounts").withIndex("by_org_systemKey",q=>q.eq("orgId",orgId).eq("systemKey",SYSTEM_KEYS.ACCOUNTS_PAYABLE_SUPPLIERS)).unique();
  if(canonical)controlAccounts.add(canonical._id);
  // Opening-basis payables whose balance was rebuilt AS OF the cutoff from their dated payments.
  const datedOpeningPayableIds = new Set<string>();
  const subledger: SupplierPayableSubledger = { subByCurrency, controlAccounts, hasNativeRow: false, datedOpeningPayableIds };
  const balanceRefusal = await accumulateSupplierPayableBalances(ctx, { orgId, cutoff }, rows, subledger);
  if (balanceRefusal) return unavailable(balanceRefusal);

  // SCRUM-858: a declared payable control account is known from the immutable opening, not only from
  // the surviving rows. Otherwise a cancelled or deleted opening payable would take its own control
  // account out of the comparison and the missing liability would read as "reconciled".
  const openingControls = await openingAllocationAccounts(ctx, orgId, new Set(["SUPPLIER_PAYABLE", "OTHER_PAYABLE"]));
  if (!openingControls) return unavailable("OPENING_SOURCE_UNAVAILABLE");
  for (const accountId of openingControls) controlAccounts.add(accountId);

  // A native payable's AP credit is dated by its sale/acquisition, which can be after the row was written
  // (sales.create accepts a future saleDate). A GL line on the control account dated after the cutoff is
  // therefore invisible to the GL read while the row already counts its effect. A cancelled native row
  // counts too: its credit can be dated after the cutoff while its reversal is dated before it.
  // This runs whether or not a native row survives: a hard-deleted row takes its own timestamps with it,
  // and the later GL line is then the only evidence left that the native subledger moved (SCRUM-876 round 3).
  if (canonical) {
    const later = await laterApControlActivity(ctx, {
      orgId, accountId: canonical._id, cutoff, hasNativeRow: subledger.hasNativeRow, datedOpeningPayableIds,
      lineLimit: Math.min(readLimit, SUPPLIER_PAYABLES_RECON_LATER_LINE_LIMIT),
    });
    if (later === "OVER_LIMIT") return unavailable("OVER_LIMIT");
    if (later === "UNEXPLAINED") return unavailable("POST_CUTOFF_ACTIVITY");
  }

  // The checked read refuses a journal line that carries another organization's id and a line on a control
  // account whose parent entry is missing or foreign (SCRUM-889): neither may be summed or skipped, because
  // dropping one could report an unreconciled ledger as reconciled. Its extra line and parent reads are
  // counted against `readLimit` (documents) and `readBytesLimit` (bytes), and each is admitted against the transaction's own
  // remaining read headroom; it is refused as OVER_LIMIT past any of them. The trial balance and the other
  // readers of getCumulativeBalancesAsOf are deliberately unchanged here.
  const glRead = await getCumulativeBalancesAsOfChecked(ctx, orgId, cutoff, [...controlAccounts], readLimit, readBytesLimit, true);
  if (glRead.status === "INCONSISTENT_REFERENCE") return unavailable("INCONSISTENT_REFERENCE");
  if (glRead.status === "OVER_LIMIT") return unavailable("OVER_LIMIT");
  const glByCurrency = supplierPayableGlByCurrency(glRead.balances, controlAccounts);
  const combined = await combineWithManualOrExhaust(ctx, { orgId, accounts: controlAccounts, sign: "CREDIT", cutoff }, glByCurrency, subByCurrency);
  return { ...(await withOpeningDifferenceReport(ctx, orgId, combined)), status: "AVAILABLE" };
}

export const supplierPayablesReconciliation = query({
  args: { orgId: v.id("organizations"), toDate: v.optional(v.number()) },
  handler: async (ctx, args) => {
    await requireTenantAuth(ctx, args.orgId, STATEMENT_PERMISSIONS);
    await requireFeature(ctx, args.orgId, "accounting");
    return computeSupplierPayablesReconciliation(ctx, args.orgId, args.toDate);
  },
});


/**
 * SCRUM-858 — subledger-to-GL readers for the opening-balance families that had none: staff
 * advances, supplier recoverables and partner capital. They follow the supplier-payables pattern
 * and add the owner-ruled difference label. Past cutoffs are unavailable because these mutable
 * subledgers cannot reconstruct historical state. A dated GL must not be compared to today's rows.
 *
 * Owner ruling 2026-10-28: a difference is REPORTED, never resolved. Nothing here writes; no
 * journal, plug, clearing line or equity entry is ever created to force the two sides to agree.
 */
export type OpeningDifferenceReport = {
  label: { en: string; ar: string };
  /** Currencies whose GL and subledger sides disagree. */
  currencies: string[];
} | null;

export type OpeningFamilyReconciliationResult = GlVsSubledgerResult & {
  status: "AVAILABLE" | "UNAVAILABLE";
  unavailableReason?: "OVER_LIMIT" | "PENDING_POSTINGS" | "OPENING_SOURCE_UNAVAILABLE" | "AS_OF_DATE_UNSUPPORTED" | "SOURCE_FAMILY_UNSUPPORTED";
  unexplainedOpeningDifference: OpeningDifferenceReport;
};

export type OpeningCheckState = "OPEN" | "CLEAR" | "UNAVAILABLE";

/** History exists, is absent, or could not be verified. Refusal proves neither side. */
export async function orgHasOpeningHistory(ctx: OpeningReadCtx, orgId: Id<"organizations">): Promise<OpeningCheckState> {
  return verifyOpeningRead(ctx, async guarded => {
    const source = await loadOpeningSourceIdentity(guarded, orgId);
    return source.headers.length > 0 || source.status !== "ABSENT" ? "OPEN" : "CLEAR";
  }, () => "UNAVAILABLE");
}

/**
 * Labels a non-zero difference only when the organization has opening history; without one the
 * difference is still reported in `byCurrency`, but it is not an opening-balance difference.
 */
async function withOpeningDifferenceReport<T extends GlVsSubledgerResult>(
  ctx: OpeningReadCtx,
  orgId: Id<"organizations">,
  result: T
): Promise<T & { unexplainedOpeningDifference: OpeningDifferenceReport }> {
  const currencies = result.currencies.filter((currency) => result.byCurrency[currency].residualMinor !== 0);
  if (currencies.length === 0) return { ...result, unexplainedOpeningDifference: null };
  const history = await orgHasOpeningHistory(ctx, orgId);
  if (history === "UNAVAILABLE") throw new ReadHeadroomExhausted();
  return {
    ...result,
    unexplainedOpeningDifference: history === "OPEN"
      ? { label: { ...UNEXPLAINED_OPENING_DIFFERENCE_LABEL }, currencies }
      : null,
  };
}

const openingFamilyReconciliationValidator = v.object({
  attributionStatus: v.optional(v.union(v.literal("ATTRIBUTED"), v.literal("UNALLOCATED"), v.literal("UNAVAILABLE"))),
  heldOpeningMinor: v.optional(v.record(v.string(), v.number())),
  currencies: v.array(v.string()),
  byCurrency: v.record(v.string(), v.object({
    glBalanceMinor: v.number(), subledgerBalanceMinor: v.number(), discrepancyMinor: v.number(), manualMinor: v.number(), residualMinor: v.number(), isReconciled: v.boolean(),
  })),
  isReconciled: v.boolean(),
  status: v.union(v.literal("AVAILABLE"), v.literal("UNAVAILABLE")),
  unavailableReason: v.optional(v.union(v.literal("OVER_LIMIT"), v.literal("PENDING_POSTINGS"), v.literal("OPENING_SOURCE_UNAVAILABLE"), v.literal("AS_OF_DATE_UNSUPPORTED"), v.literal("SOURCE_FAMILY_UNSUPPORTED"))),
  unexplainedOpeningDifference: v.union(v.null(), v.object({ label: v.object({ en: v.string(), ar: v.string() }), currencies: v.array(v.string()) })),
});

function unavailableFamilyResult(
  unavailableReason: NonNullable<OpeningFamilyReconciliationResult["unavailableReason"]>
): OpeningFamilyReconciliationResult {
  return {
    currencies: [],
    byCurrency: {},
    isReconciled: false,
    status: "UNAVAILABLE",
    unavailableReason,
    unexplainedOpeningDifference: null,
  };
}

/** Any queued or failed posting means the GL side is about to move; a comparison now is not the truth. */
async function hasQueuedPosting(ctx: OpeningReadCtx, orgId: Id<"organizations">): Promise<boolean> {
  for (const status of ["PENDING", "FAILED"] as const) {
    const row = await openingDatabase(ctx)
      .query("pendingAccountingEvents")
      .withIndex("by_org_status", (q) => q.eq("orgId", orgId).eq("status", status))
      .first();
    if (row) return true;
  }
  return false;
}

async function openingJournalAccountTotals(
  ctx: OpeningReadCtx, orgId: Id<"organizations">, journal: Doc<"journalEntries">,
): Promise<Map<Id<"chartOfAccounts">, number> | null> {
  const lines = await openingDatabase(ctx).query("journalLines")
    .withIndex("by_journal_entry", q => q.eq("journalEntryId", journal._id)).take(101);
  if (lines.length === 0 || lines.length > 100) return null;
  const totals = new Map<Id<"chartOfAccounts">, number>();
  for (const line of lines) {
    if (line.orgId !== orgId || line.currency !== journal.currency || line.accountingDate !== journal.accountingDate ||
      !Number.isSafeInteger(line.debitMinor) || !Number.isSafeInteger(line.creditMinor)) return null;
    totals.set(line.accountId, (totals.get(line.accountId) ?? 0) + line.debitMinor - line.creditMinor);
  }
  return totals;
}

type OpeningControlAllocationContext = {
  orgId: Id<"organizations">;
  currency: string;
  account: Doc<"chartOfAccounts">;
  allocations: NonNullable<Doc<"openingBalanceDrafts">["allocations"]>;
  results: NonNullable<Doc<"openingBalanceDrafts">["allocationResults"]>;
};

async function openingAccountAllocationsSupported(ctx: OpeningReadCtx, {
  orgId, currency, account, allocations, results,
}: OpeningControlAllocationContext): Promise<boolean> {
  const policy = openingPolicyForAccount(account, true);
  for (const row of allocations) {
    const purpose = "purpose" in row ? row.purpose : undefined;
    const allowed = isRemainingOpeningKind(row.kind)
      ? await openingAccountAllowsFamily(ctx, orgId, account, currency, row.kind, purpose)
      : row.kind === policy;
    if (!allowed) return false;
    const matches = results.filter(result => result.rowKey === row.rowKey);
    if (matches.length !== 1 || matches[0].kind !== row.kind) return false;
    if (row.kind === "UNALLOCATED_LIABILITY" &&
      (matches[0].kind !== "UNALLOCATED_LIABILITY" || matches[0].purpose !== row.purpose)) return false;
  }
  return !allocations.some(row => isRemainingOpeningKind(row.kind)) || openingDeclaredFamilyRefusal(allocations) === null;
}

async function openingControlCoverage(ctx: OpeningReadCtx, {
  orgId, currency, account, allocations: openingAllocations, results, kinds, netMinor,
}: OpeningControlAllocationContext & { kinds: ReadonlySet<string>; netMinor: number }): Promise<"INCLUDED" | "OUTSIDE" | null> {
  // Custom equity remains potential capital when its allocation declaration is lost.
  const policy = openingPolicyForAccount(account, !account.systemKey && account.type === "EQUITY");
  const allocations = openingAllocations.filter(row => row.accountId === account._id);
  if (!(await openingAccountAllocationsSupported(ctx, { orgId, currency, account, allocations, results }))) return null;
  const ambiguousLiability = policy === "DECLARED_LIABILITY" && kinds.has("SUPPLIER_PAYABLE");
  if (!policy || (!kinds.has(policy) && !ambiguousLiability)) return "OUTSIDE";
  const allocatedMinor = allocations.reduce((sum, row) => sum + row.amountMinor, 0);
  const expectedMinor = account.normalBalance === "DEBIT" ? netMinor : -netMinor;
  if (allocations.length === 0 || allocations.some(row => !Number.isSafeInteger(row.amountMinor) || row.amountMinor <= 0) ||
    !Number.isSafeInteger(allocatedMinor) || allocatedMinor !== expectedMinor) return null;
  return allocations.some(row => kinds.has(row.kind)) ? "INCLUDED" : "OUTSIDE";
}

/**
 * Discover controls from actual opening journal lines, then prove allocation coverage. Header
 * allocations alone cannot establish completeness: losing an allocation and its materialized row
 * must not hide the retained GL account. Ambiguous custom liabilities require coverage by every
 * declared family before selecting the payable subset. Null means classification is unverifiable.
 */
async function openingAllocationAccounts(
  ctx: OpeningReadCtx,
  orgId: Id<"organizations">,
  kinds: ReadonlySet<string>
): Promise<Set<Id<"chartOfAccounts">> | null> {
  // GL-side source authority survives deletion of both the subledger row and draft header.
  // A retained header without its live opening journal is equally unverifiable.
  const source = await loadOpeningSourceIdentity(ctx, orgId);
  if (source.status === "UNAVAILABLE" || (source.status === "ABSENT" && source.headers.length > 0)) return null;
  const accounts = new Set<Id<"chartOfAccounts">>();
  if (source.status !== "AVAILABLE") return accounts;
  if (!source.journal.currency) return null;
  const totals = await openingJournalAccountTotals(ctx, orgId, source.journal);
  if (!totals) return null;
  for (const [accountId, netMinor] of totals) {
    const account = await openingDatabase(ctx).get(accountId);
    if (!account || account.orgId !== orgId) return null;
    const coverage = await openingControlCoverage(ctx, { orgId, currency: source.journal.currency, account,
      allocations: source.parent.allocations ?? [], results: source.parent.allocationResults ?? [], kinds, netMinor });
    if (coverage === null) return null;
    if (coverage === "INCLUDED") accounts.add(accountId);
  }
  return accounts;
}

/** Current mutable subledgers cannot be restated. Future effective activity is just as unsafe as
 * a past request: the GL excludes it while the current subledger already includes it. This indexed
 * probe conservatively refuses even future drafts; it is not a scan of the whole ledger. */
async function reconciliationDateUnsupported(ctx: OpeningReadCtx, orgId: Id<"organizations">, cutoff: number, now: number): Promise<boolean> {
  if (!Number.isFinite(cutoff) || cutoff < now) return true;
  return (await openingDatabase(ctx).query("journalEntries").withIndex("by_org_date", q => q.eq("orgId", orgId).gt("accountingDate", cutoff)).first()) !== null;
}



/** Read budget for the per-id provenance strategy: index ranges one reader may spend. Convex allows 4,096
 * ranges per function and the close checklist runs two readers in one function, so each gets well under half.
 * https://docs.convex.dev/production/state/limits (harness evidence only: convex-test enforces no limit). */
export const PROVENANCE_RANGE_BUDGET = 1500;
/** Document budget for the batch strategy (journals plus events). Convex allows 32,000 documents scanned per
 * function; the control lines (4,000) and the subledger rows each reader already reads sit on top of this. */
export const PROVENANCE_BATCH_DOC_BUDGET = 6000;

type ProvenanceVerdict = "OVER_LIMIT" | "SOURCE_FAMILY_UNSUPPORTED" | null;

/** One evaluator for both read strategies, so they cannot disagree. Every distinct control journal must be a
 * POSTED or REVERSED journal of the family (a reversal is judged by its original), apart from the organization's
 * own OPENING_BALANCE cutover, and its original's accounting event must be a supported event of the family. */
async function evaluateControlProvenance(
  orgId: Id<"organizations">,
  distinctJournalIds: ReadonlySet<Id<"journalEntries">>,
  family: ReconciliationControlFamily,
  getJournal: (id: Id<"journalEntries">) => Promise<Doc<"journalEntries"> | null>,
  getEvent: (id: Id<"accountingEvents">) => Promise<Doc<"accountingEvents"> | null>,
): Promise<ProvenanceVerdict> {
  const neededOriginals = await collectNeededOriginals(orgId, distinctJournalIds, family, getJournal);
  if (neededOriginals === null) return "SOURCE_FAMILY_UNSUPPORTED";
  for (const original of neededOriginals.values()) {
    const event = original.accountingEventId ? await getEvent(original.accountingEventId) : null;
    if (!eventConfirmsOriginal(event, original, orgId, family)) return "SOURCE_FAMILY_UNSUPPORTED";
  }
  return null;
}

/** The distinct original journals whose accounting event must be checked, or null when any control journal falls
 * outside the family. The organization's own OPENING_BALANCE cutover needs no event. */
async function collectNeededOriginals(
  orgId: Id<"organizations">,
  distinctJournalIds: ReadonlySet<Id<"journalEntries">>,
  family: ReconciliationControlFamily,
  getJournal: (id: Id<"journalEntries">) => Promise<Doc<"journalEntries"> | null>,
): Promise<Map<Id<"journalEntries">, Doc<"journalEntries">> | null> {
  const config = SUPPORTED_SOURCE_FAMILIES[family];
  const inFamily = (journal: Doc<"journalEntries"> | null): journal is Doc<"journalEntries"> =>
    journal !== null && journal.orgId === orgId && config.journalSourceTypes.includes(journal.sourceType ?? "");
  const neededOriginals = new Map<Id<"journalEntries">, Doc<"journalEntries">>();
  for (const journalId of distinctJournalIds) {
    const journal = await getJournal(journalId);
    if (!inFamily(journal)) return null;
    if (journal.status !== "POSTED" && journal.status !== "REVERSED") continue;
    const original = journal.reversalOfJournalEntryId ? await getJournal(journal.reversalOfJournalEntryId) : journal;
    if (!inFamily(original)) return null;
    if (original.category === "OPENING_BALANCE" && original.sourceType === "cutover" && original.sourceId === String(orgId)) continue;
    if (!original.accountingEventId) return null;
    neededOriginals.set(original._id, original);
  }
  return neededOriginals;
}

function eventConfirmsOriginal(
  event: Doc<"accountingEvents"> | null,
  original: Doc<"journalEntries">,
  orgId: Id<"organizations">,
  family: ReconciliationControlFamily,
): boolean {
  return (
    event !== null &&
    event.orgId === orgId &&
    event.journalEntryId === original._id &&
    event.sourceType === original.sourceType &&
    event.sourceId === original.sourceId &&
    reconciliationEventFamilySupported(event, family)
  );
}

/** Prove family coverage independently of surviving subledger rows. All cumulative lines count, including
 * REVERSED originals; a net-zero foreign family still cannot certify this subledger.
 *
 * Two strategies, one evaluator. Per-id (`db.get`) touches only the control journals and their events, so
 * organization-wide history of other families costs nothing; each journal needs at most three ranges
 * (journal, original, event), so it is used while 3 x distinct journals fits PROVENANCE_RANGE_BUDGET. Larger
 * histories batch by indexed source type under one shared PROVENANCE_BATCH_DOC_BUDGET and honestly report
 * OVER_LIMIT beyond it. Worst case per call: control lines <= SUPPLIER_PAYABLES_RECON_READ_LIMIT documents,
 * then either <= PROVENANCE_RANGE_BUDGET ranges or <= PROVENANCE_BATCH_DOC_BUDGET documents in <= 6 ranges. */
async function controlSourceFamilyRefusal(
  ctx: OpeningReadCtx,
  orgId: Id<"organizations">,
  controls: ReadonlySet<Id<"chartOfAccounts">>,
  family: ReconciliationControlFamily,
): Promise<ProvenanceVerdict> {
  const distinctJournalIds = await readControlJournalIds(ctx, orgId, controls);
  if (distinctJournalIds === "OVER_LIMIT") return "OVER_LIMIT";
  if (distinctJournalIds.size === 0) return null;
  const voidJournals = await verifiedOpeningVoidJournalIds(ctx, orgId);
  if (!voidJournals) return "SOURCE_FAMILY_UNSUPPORTED";
  // Excuse only proved identities; all other source families retain refusal.
  for (const id of voidJournals) distinctJournalIds.delete(id);
  if (distinctJournalIds.size === 0) return null;
  // SCRUM-1057 D5: a manual journal proven by its own event is a recognised family; its amount is named by the reader, not refused.
  const manual = await loadManualJournals(ctx, orgId);
  if (manual.status === "OVER_LIMIT") return "OVER_LIMIT";
  for (const id of manual.ids) distinctJournalIds.delete(id);
  if (distinctJournalIds.size === 0) return null;

  if (3 * distinctJournalIds.size <= PROVENANCE_RANGE_BUDGET) {
    // Each point read asks the transaction for headroom first; running out answers OVER_LIMIT, never a platform error.
    const requireHeadroom = async () => {
      if (!(await hasDocumentHeadroom(ctx))) throw new ReadHeadroomExhausted();
    };
    const journals = new Map<Id<"journalEntries">, Doc<"journalEntries"> | null>();
    try {
      return await evaluateControlProvenance(
        orgId, distinctJournalIds, family,
        async (id) => {
          if (!journals.has(id)) {
            await requireHeadroom();
            journals.set(id, await openingDatabase(ctx).get(id));
          }
          return journals.get(id) ?? null;
        },
        async (id) => {
          await requireHeadroom();
          return openingDatabase(ctx).get(id);
        },
      );
    } catch (error) {
      if (error instanceof ReadHeadroomExhausted) return "OVER_LIMIT";
      throw error;
    }
  }

  const config = SUPPORTED_SOURCE_FAMILIES[family];
  let docsLeft = PROVENANCE_BATCH_DOC_BUDGET;
  const journalBatches = await readSourceBatches(ctx, config.journalSourceTypes, docsLeft, (sourceType) =>
    openingDatabase(ctx).query("journalEntries").withIndex("by_org_source", (q) => q.eq("orgId", orgId).eq("sourceType", sourceType)));
  if (journalBatches === "OVER_LIMIT") return "OVER_LIMIT";
  docsLeft -= journalBatches.size;
  const eventBatches = await readSourceBatches(ctx, config.eventSourceTypes, docsLeft, (sourceType) =>
    openingDatabase(ctx).query("accountingEvents").withIndex("by_org_source", (q) => q.eq("orgId", orgId).eq("sourceType", sourceType)));
  if (eventBatches === "OVER_LIMIT") return "OVER_LIMIT";
  return evaluateControlProvenance(
    orgId, distinctJournalIds, family,
    (id) => Promise.resolve(journalBatches.get(id) ?? null),
    (id) => Promise.resolve(eventBatches.get(id) ?? null),
  );
}

/** Distinct journal ids on the control accounts, or OVER_LIMIT past the shared control-line read limit. */
async function readControlJournalIds(
  ctx: OpeningReadCtx,
  orgId: Id<"organizations">,
  controls: ReadonlySet<Id<"chartOfAccounts">>,
): Promise<Set<Id<"journalEntries">> | "OVER_LIMIT"> {
  let remaining = SUPPLIER_PAYABLES_RECON_READ_LIMIT;
  const distinctJournalIds = new Set<Id<"journalEntries">>();
  for (const accountId of controls) {
    const lines = await readBoundedDocuments(
      ctx,
      openingDatabase(ctx).query("journalLines").withIndex("by_org_account", (q) => q.eq("orgId", orgId).eq("accountId", accountId)),
      remaining,
    );
    if (lines === "OVER_LIMIT") return "OVER_LIMIT";
    remaining -= lines.length;
    for (const line of lines) distinctJournalIds.add(line.journalEntryId);
  }
  return distinctJournalIds;
}

/** Every row of `table` for the given indexed source types, or OVER_LIMIT once `budget` documents are exceeded. */
async function readSourceBatches<Row extends { _id: Id<"journalEntries"> | Id<"accountingEvents"> }>(
  ctx: OpeningReadCtx,
  sourceTypes: readonly string[],
  budget: number,
  readBatch: (sourceType: string) => AsyncIterable<Row>,
): Promise<Map<Row["_id"], Row> | "OVER_LIMIT"> {
  let left = budget;
  const byId = new Map<Row["_id"], Row>();
  for (const sourceType of sourceTypes) {
    const batch = await readBoundedDocuments(ctx, readBatch(sourceType), left);
    if (batch === "OVER_LIMIT") return "OVER_LIMIT";
    left -= batch.length;
    for (const row of batch) byId.set(row._id, row);
  }
  return byId;
}
async function addSystemAccount(
  ctx: OpeningReadCtx,
  orgId: Id<"organizations">,
  accounts: Set<Id<"chartOfAccounts">>,
  systemKey: SystemKey
): Promise<void> {
  const account = await openingDatabase(ctx)
    .query("chartOfAccounts")
    .withIndex("by_org_systemKey", (q) => q.eq("orgId", orgId).eq("systemKey", systemKey))
    .unique();
  if (account) accounts.add(account._id);
}

/** One complete, bounded GL read shared by the opening readers in a transaction. Both success and refusal
 * are cached: every GL period, snapshot, entry and line read checks live headroom and charges the same
 * document/byte budget. Earlier provenance work therefore cannot leave an unguarded GL scan (R15d). */
export type SharedGlBalances = (cutoff: number) => ReturnType<typeof getCumulativeBalancesAsOfBounded>;

async function glNetByAccounts(
  ctx: OpeningReadCtx,
  orgId: Id<"organizations">,
  cutoff: number,
  accounts: ReadonlySet<Id<"chartOfAccounts">>,
  normalSide: "DEBIT" | "CREDIT",
  shared?: SharedGlBalances,
): Promise<Map<string, number> | "OVER_LIMIT"> {
  const read = await (shared ? shared(cutoff) : getCumulativeBalancesAsOfBounded(ctx, orgId, cutoff));
  if (read.status === "OVER_LIMIT") return "OVER_LIMIT";
  const byCurrency = new Map<string, number>();
  for (const balance of read.balances) {
    if (!accounts.has(balance.accountId)) continue;
    const net = normalSide === "DEBIT" ? balance.debitMinor - balance.creditMinor : balance.creditMinor - balance.debitMinor;
    byCurrency.set(balance.currency, addBalanceMinor(byCurrency.get(balance.currency) ?? 0, net));
  }
  return byCurrency;
}

/** Documents the suspense balance read may scan: one snapshot per period plus the open period's lines. */
const OPENING_SUSPENSE_READ_LIMIT = 2000;

/** A statement about suspense requires a complete balance. Unknown remains a separate warning. */
export async function openingSuspenseIsOpen(ctx: OpeningReadCtx, orgId: Id<"organizations">, cutoff: number): Promise<OpeningCheckState> {
  return verifyOpeningRead(ctx, async guarded => {
    const account = await openingDatabase(guarded).query("chartOfAccounts")
      .withIndex("by_org_systemKey", q => q.eq("orgId", orgId).eq("systemKey", SYSTEM_KEYS.OPENING_SUSPENSE)).first();
    if (!account) return "CLEAR";
    const gl = await getControlAccountBalancesAsOf(guarded, orgId, [account._id], cutoff, OPENING_SUSPENSE_READ_LIMIT, true);
    if (gl.status !== "OK") return "UNAVAILABLE";
    return gl.balances.some(balance => balance.debitMinor !== balance.creditMinor) ? "OPEN" : "CLEAR";
  }, () => "UNAVAILABLE");
}

/** Employee Advances asset (GL, debit-normal) vs the unrecovered remainder of every live advance. */
export async function computeEmployeeAdvancesReconciliation(
  ctx: OpeningReadCtx,
  orgId: Id<"organizations">,
  toDate: number | undefined,
  shared?: SharedGlBalances,
): Promise<OpeningFamilyReconciliationResult> {
  return verifyOpeningRead(ctx, guarded => readEmployeeAdvancesReconciliation(guarded, orgId, toDate, shared), () => unavailableFamilyResult("OVER_LIMIT"));
}

async function readEmployeeAdvancesReconciliation(
  ctx: OpeningReadCtx,
  orgId: Id<"organizations">,
  toDate: number | undefined,
  shared?: SharedGlBalances,
): Promise<OpeningFamilyReconciliationResult> {
  const now = Date.now();
  const cutoff = toDate ?? now;
  if (await reconciliationDateUnsupported(ctx, orgId, cutoff, now)) return unavailableFamilyResult("AS_OF_DATE_UNSUPPORTED");
  if (await hasQueuedPosting(ctx, orgId)) return unavailableFamilyResult("PENDING_POSTINGS");
  const rows = await readBoundedDocuments(
    ctx,
    openingDatabase(ctx).query("employeeAdvances").withIndex("by_org", (q) => q.eq("orgId", orgId)),
    SUPPLIER_PAYABLES_RECON_READ_LIMIT,
  );
  if (rows === "OVER_LIMIT") return unavailableFamilyResult("OVER_LIMIT");
  const subByCurrency = new Map<string, number>();
  for (const row of rows) {
    if (row.date > cutoff || row.updatedAt > cutoff) return unavailableFamilyResult("AS_OF_DATE_UNSUPPORTED");
    // A deleted row is no longer a receivable; a written-off one has left the asset. Neither is
    // clamped away if the GL still carries it — that stays visible as a difference.
    if (row.isDeleted || row.status === "WRITTEN_OFF") continue;
    subByCurrency.set(row.currency, (subByCurrency.get(row.currency) ?? 0) + row.amountMinor - row.recoveredMinor);
  }
  // The opening writer only allows an advance on the system Employee Advances account (a declared
  // custom asset account is classified as a supplier recoverable), so that account is the whole control set.
  const controls = new Set<Id<"chartOfAccounts">>();
  await addSystemAccount(ctx, orgId, controls, SYSTEM_KEYS.EMPLOYEE_ADVANCES);
  const familyRefusal = await controlSourceFamilyRefusal(ctx, orgId, controls, "EMPLOYEE_ADVANCE");
  if (familyRefusal) return unavailableFamilyResult(familyRefusal);
  const glByCurrency = await glNetByAccounts(ctx, orgId, cutoff, controls, "DEBIT", shared);
  if (glByCurrency === "OVER_LIMIT") return unavailableFamilyResult("OVER_LIMIT");
  const combined = await combineWithManualOrExhaust(ctx, { orgId, accounts: controls, sign: "DEBIT", cutoff }, glByCurrency, subByCurrency);
  return { ...(await withOpeningDifferenceReport(ctx, orgId, combined)), status: "AVAILABLE" };
}

export const employeeAdvancesReconciliation = query({
  args: { orgId: v.id("organizations"), toDate: v.optional(v.number()) },
  returns: openingFamilyReconciliationValidator,
  handler: async (ctx, args) => {
    try {
      await requireTenantAuth(ctx, args.orgId, [PERMISSIONS.VIEW_FINANCE]);
      await requireFeature(ctx, args.orgId, "accounting");
      return await computeEmployeeAdvancesReconciliation(ctx, args.orgId, args.toDate);
    } catch (error) {
      if (error instanceof ConvexError) throw error;
      console.error("Employee advances reconciliation failed", error);
      throw new ConvexError("An unexpected error occurred. Please try again later.");
    }
  },
});

/** Receivable from Suppliers (system and declared opening controls) vs the unrecovered supplier claims. */
export async function computeSupplierRecoverablesReconciliation(
  ctx: OpeningReadCtx,
  orgId: Id<"organizations">,
  toDate: number | undefined,
  shared?: SharedGlBalances,
): Promise<OpeningFamilyReconciliationResult> {
  return verifyOpeningRead(ctx, guarded => readSupplierRecoverablesReconciliation(guarded, orgId, toDate, shared), () => unavailableFamilyResult("OVER_LIMIT"));
}

async function readSupplierRecoverablesReconciliation(
  ctx: OpeningReadCtx,
  orgId: Id<"organizations">,
  toDate: number | undefined,
  shared?: SharedGlBalances,
): Promise<OpeningFamilyReconciliationResult> {
  const now = Date.now();
  const cutoff = toDate ?? now;
  if (await reconciliationDateUnsupported(ctx, orgId, cutoff, now)) return unavailableFamilyResult("AS_OF_DATE_UNSUPPORTED");
  if (await hasQueuedPosting(ctx, orgId)) return unavailableFamilyResult("PENDING_POSTINGS");
  const rows: Array<Doc<"supplierCostRecoveries">> = [];
  // REVERSED is the one status whose source posting was reversed out of the GL, so it is excluded.
  for (const status of ["OPEN", "PARTIALLY_RECOVERED", "RECOVERED"] as const) {
    const batch = await readBoundedDocuments(
      ctx,
      openingDatabase(ctx).query("supplierCostRecoveries").withIndex("by_org_status", (q) => q.eq("orgId", orgId).eq("status", status)),
      SUPPLIER_PAYABLES_RECON_READ_LIMIT - rows.length,
    );
    if (batch === "OVER_LIMIT") return unavailableFamilyResult("OVER_LIMIT");
    rows.push(...batch);
  }
  const subByCurrency = new Map<string, number>();
  for (const row of rows) {
    if (row.createdAt > cutoff || row.updatedAt > cutoff) return unavailableFamilyResult("AS_OF_DATE_UNSUPPORTED");
    subByCurrency.set(row.currency, (subByCurrency.get(row.currency) ?? 0) + row.amountDueMinor - row.amountRecoveredMinor);
  }
  const controls = await openingAllocationAccounts(ctx, orgId, new Set(["SUPPLIER_RECOVERABLE"]));
  if (!controls) return unavailableFamilyResult("OPENING_SOURCE_UNAVAILABLE");
  await addSystemAccount(ctx, orgId, controls, SYSTEM_KEYS.RECEIVABLE_FROM_SUPPLIERS);
  const familyRefusal = await controlSourceFamilyRefusal(ctx, orgId, controls, "SUPPLIER_RECOVERABLE");
  if (familyRefusal) return unavailableFamilyResult(familyRefusal);
  const glByCurrency = await glNetByAccounts(ctx, orgId, cutoff, controls, "DEBIT", shared);
  if (glByCurrency === "OVER_LIMIT") return unavailableFamilyResult("OVER_LIMIT");
  const combined = await combineWithManualOrExhaust(ctx, { orgId, accounts: controls, sign: "DEBIT", cutoff }, glByCurrency, subByCurrency);
  return { ...(await withOpeningDifferenceReport(ctx, orgId, combined)), status: "AVAILABLE" };
}

export const supplierRecoverablesReconciliation = query({
  args: { orgId: v.id("organizations"), toDate: v.optional(v.number()) },
  returns: openingFamilyReconciliationValidator,
  handler: async (ctx, args) => {
    try {
      await requireTenantAuth(ctx, args.orgId, STATEMENT_PERMISSIONS);
      await requireFeature(ctx, args.orgId, "accounting");
      return await computeSupplierRecoverablesReconciliation(ctx, args.orgId, args.toDate);
    } catch (error) {
      if (error instanceof ConvexError) throw error;
      console.error("Supplier recoverables reconciliation failed", error);
      throw new ConvexError("An unexpected error occurred. Please try again later.");
    }
  },
});

function addDatedPartnerMovements(
  balances: Map<string, number>, movements: readonly Doc<"partnerEquityTransactions">[], cutoff: number,
): boolean {
  for (const movement of movements) {
    if (movement.occurredAt > cutoff) return false;
    const amountMinor = movement.type === "DRAW" ? -movement.amountMinor : movement.amountMinor;
    balances.set(movement.currency, (balances.get(movement.currency) ?? 0) + amountMinor);
  }
  return true;
}

/**
 * Partner equity (GL: capital and declared capital controls, net of drawings) vs the sum of the live
 * partners' balances. The subledger side is read raw — opening base plus signed movements — and is
 * deliberately NOT routed through the partner-basis validation: a tampered base must surface as a
 * difference here, not turn the whole comparison into "unavailable".
 */
export async function computePartnerCapitalReconciliation(
  ctx: OpeningReadCtx,
  orgId: Id<"organizations">,
  toDate: number | undefined,
  shared?: SharedGlBalances,
): Promise<OpeningFamilyReconciliationResult> {
  return verifyOpeningRead(ctx, guarded => readPartnerCapitalReconciliation(guarded, orgId, toDate, shared), () => unavailableFamilyResult("OVER_LIMIT"));
}

async function readPartnerCapitalReconciliation(
  ctx: OpeningReadCtx,
  orgId: Id<"organizations">,
  toDate: number | undefined,
  shared?: SharedGlBalances,
): Promise<OpeningFamilyReconciliationResult> {
  const now = Date.now();
  const cutoff = toDate ?? now;
  if (await reconciliationDateUnsupported(ctx, orgId, cutoff, now)) return unavailableFamilyResult("AS_OF_DATE_UNSUPPORTED");
  if (await hasQueuedPosting(ctx, orgId)) return unavailableFamilyResult("PENDING_POSTINGS");
  const orgCurrency = await getOrgCurrencyForReports(ctx, orgId);
  const partners = await readBoundedDocuments(
    ctx,
    openingDatabase(ctx).query("partnerEquity").withIndex("by_org", (q) => q.eq("orgId", orgId)),
    SUPPLIER_PAYABLES_RECON_READ_LIMIT,
  );
  if (partners === "OVER_LIMIT") return unavailableFamilyResult("OVER_LIMIT");
  const subByCurrency = new Map<string, number>();
  const add = (currency: string, minor: number) => subByCurrency.set(currency, (subByCurrency.get(currency) ?? 0) + minor);
  for (const partner of partners) {
    if (partner.isDeleted) continue;
    add(orgCurrency, partner.openingBalanceMinor ?? toMinorUnits(partner.currentBalance ?? 0, orgCurrency));
    const movements = await readBoundedDocuments(
      ctx,
      openingDatabase(ctx)
        .query("partnerEquityTransactions")
        .withIndex("by_org_partner_time", (q) => q.eq("orgId", orgId).eq("partnerId", partner._id)),
      SUPPLIER_PAYABLES_RECON_READ_LIMIT,
    );
    if (movements === "OVER_LIMIT") return unavailableFamilyResult("OVER_LIMIT");
    if (!addDatedPartnerMovements(subByCurrency, movements, cutoff)) return unavailableFamilyResult("AS_OF_DATE_UNSUPPORTED");
  }
  const controls = await openingAllocationAccounts(ctx, orgId, new Set(["PARTNER_CAPITAL"]));
  if (!controls) return unavailableFamilyResult("OPENING_SOURCE_UNAVAILABLE");
  await addSystemAccount(ctx, orgId, controls, SYSTEM_KEYS.PARTNER_CAPITAL);
  // Draws debit Partner Drawings, a separate account that lowers each partner's balance.
  await addSystemAccount(ctx, orgId, controls, SYSTEM_KEYS.PARTNER_DRAWINGS);
  const glByCurrency = await glNetByAccounts(ctx, orgId, cutoff, controls, "CREDIT", shared);
  if (glByCurrency === "OVER_LIMIT") return unavailableFamilyResult("OVER_LIMIT");
  const combined = await combineWithManualOrExhaust(ctx, { orgId, accounts: controls, sign: "CREDIT", cutoff }, glByCurrency, subByCurrency);
  return { ...(await withOpeningDifferenceReport(ctx, orgId, combined)), status: "AVAILABLE" };
}

export const partnerCapitalReconciliation = query({
  args: { orgId: v.id("organizations"), toDate: v.optional(v.number()) },
  returns: openingFamilyReconciliationValidator,
  handler: async (ctx, args) => {
    try {
      await requireTenantAuth(ctx, args.orgId, [PERMISSIONS.VIEW_FINANCE]);
      await requireFeature(ctx, args.orgId, "accounting");
      return await computePartnerCapitalReconciliation(ctx, args.orgId, args.toDate);
    } catch (error) {
      if (error instanceof ConvexError) throw error;
      console.error("Partner capital reconciliation failed", error);
      throw new ConvexError("An unexpected error occurred. Please try again later.");
    }
  },
});
/**
 * SCRUM-869 (S2, owner ruling SCRUM-869#c23881, design c23880). The supplier RECEIVABLES subledger
 * reconciled to GL 1240 (Receivable from Suppliers), per currency.
 *
 * Subledger = the signed open balance of every non-CANCELLED margin receivable
 * (`vehicleSupplierReceivables`) plus every non-REVERSED cost recovery (`supplierCostRecoveries`):
 * both post to 1240 (recognition debits, receipt credits). The deposit retained against commission
 * credits 1240 too; the receivable is seeded with it (`alreadyReceivedAmount`), so it is inside
 * `amountReceived`.
 *
 * Established practice (ACCA FA1 examiner's report, September 2019-August 2020, example 1):
 * https://www.accaglobal.com/content/dam/acca/global/PDF-students/fia/examreports/FA1/FA1%20examiners%20report%20spet-19-aug20.pdf
 * The subledger and GL control account are independent sides. This report compares per currency, and the reconciling
 * difference is reported and investigated, never silently adjusted or posted. Rows that cannot be
 * attributed to a supplier stay in the total and are shown separately (the Unlinked bucket) so a
 * per-supplier view can never add up to less than the control account without saying why.
 *
 * Report-only (OQ-10): a difference is displayed, never posted, and period close does not read this.
 * Nothing is stored: every figure is derived from the rows on each call.
 */
export type SupplierReceivablesUnavailableReason =
  | "OVER_LIMIT"
  | "PENDING_POSTINGS"
  | "OPENING_SOURCE_UNAVAILABLE"
  /** `toDate` is earlier than now: the subledger cannot be read as of a past date (see below). */
  | "AS_OF_DATE_UNSUPPORTED"
  /** `toDate` is NaN or infinite (`v.number()` accepts both): it is not a date, so it is not read as a cutoff. */
  | "INVALID_AS_OF_DATE"
  /**
   * A control account has a posting dated after the cutoff (a sale or expense may be dated up to ten days
   * ahead). The subledger is the rows' current state, which already includes what that posting belongs to,
   * so the GL as of the cutoff and the subledger are not the same moment: neither "reconciled" nor a
   * difference would be true.
   */
  | "ACTIVITY_AFTER_CUTOFF"
  /** A stored journal reference points at a missing entry or another organization's (SCRUM-889): the GL cannot be trusted. */
  | "INCONSISTENT_REFERENCE";

const SUPPLIER_RECEIVABLES_GL_LABEL = {
  en: "GL 1240 and declared opening supplier recovery control accounts",
  ar: "حساب الأستاذ العام 1240 وحسابات الرقابة المعلنة لمبالغ الموردين القابلة للاسترداد الافتتاحية",
};

export type SupplierReceivablesReconciliationResult = Omit<GlVsSubledgerResult, "byCurrency"> & {
  glBalanceLabel: { en: string; ar: string };
  byCurrency: Record<
    string,
    GlVsSubledgerResult["byCurrency"][string] & {
      /** Open margin receivables (minor units, signed). */
      marginMinor: number;
      /** Open supplier-borne cost recoveries (minor units, signed). */
      recoveryMinor: number;
      /** Rows with supplierId, or id-less rows with a real supplier name. */
      linkedMinor: number;
      /** Rows without supplierId whose name is blank or the "Unknown supplier" default. */
      unlinkedMinor: number;
    }
  >;
  status: "AVAILABLE" | "UNAVAILABLE";
  unavailableReason?: SupplierReceivablesUnavailableReason;
  /** True only when every source was read in full; UNAVAILABLE is never complete. */
  complete: boolean;
  rowsRead?: { receivables: number; recoveries: number };
};

/**
 * How much one supplier-receivables reconciliation may read before it says UNAVAILABLE (OVER_LIMIT).
 * Convex allows one query or mutation function (https://docs.convex.dev/production/state/limits):
 *   - 32,000 documents scanned (documents dropped by a filter still count), and
 *   - 4,096 index ranges, counting every `db.get` and every `db.query`.
 * (The A/P figure's comment cites a 16,384-document ceiling; that is not Convex's limit.)
 *
 * Each source has its own cap, so a truncated read is refused rather than summed:
 *   rows              margin receivables and cost recoveries, each on its own, all statuses together.
 *                     Plain indexed queries: they spend documents, not ranges.
 *   inFlight          each of the PENDING outbox rows, the FAILED outbox rows and the two pending-draft
 *                     lists. A queued reversal needs one `db.get` of the event it reverses, so this also
 *                     bounds those reads (at most two lists of originals).
 *   gl                every document the GL read touches: periods, snapshots, and on the journal-line path
 *                     the lines and one `db.get` per parent entry.
 *   openingRecoveries OPENING cost recoveries, each of which re-verifies its opening draft (a scan of up
 *                     to 100 drafts, a journal probe, up to 200 lines and a few `db.get`s).
 * Discovery has a constant allowance (SUPPLIER_GL_DISCOVERY_LIMITS) that must still fit after reserving
 * actual subledger counts, actual opening proofs, and the full in-flight/GL caps. It reads identities,
 * not history: cutover journals, retained opening headers, the opening journal's lines and the chart's
 * ASSET accounts. It never scans the organization's journal lines, so its cost does not grow with age.
 * `supplierReceivablesReconWorstCase` includes the refusal sentinel. Opening proof allowances
 * come from openingRecoveryBasis / requireOpeningSettlementBasis, with headroom.
 */
export const SUPPLIER_RECEIVABLES_RECON_LIMITS = { rows: 4000, inFlight: 400, gl: 2400, openingRecoveries: 25 } as const;
// Includes independent declared-account verification and row verification. The request-local
// reader shares parent drafts and journal lines; the additional journal-provenance scan is bounded.
// Per opening row: declaration basis <=105 documents, recovery basis <=105,
// recovery parent-reference inventory <=101. Shared parent + 201 lines are reserved once.
const OPENING_ROW_DOCUMENT_ALLOWANCE = 320;
const OPENING_SHARED_DOCUMENT_ALLOWANCE = 202;
const OPENING_ROW_RANGE_ALLOWANCE = 24;
const SUPPLIER_GL_DISCOVERY_LIMITS = { documents: 1000, ranges: 160 } as const;
// Chart-class coverage reads the ASSET accounts once (<= 100 documents) and probes each custom one that
// is not already compared with two one-row ranges (<= 30 accounts = 60 ranges and 60 documents).
const SUPPLIER_CLASS_COVERAGE_LIMITS = { assetAccounts: 100, probedAccounts: 30 } as const;
const SUPPLIER_RECON_DOCUMENT_BUDGET = 31_900;
export const CONVEX_DOCUMENTS_SCANNED_LIMIT = 32_000;
export const CONVEX_INDEX_RANGES_LIMIT = 4_096;

function supplierReceivablesReservedReads(limits: {
  rows: number; inFlight: number; gl: number; openingRecoveries: number;
}): { documents: number; ranges: number } {
  const outbox = 2 * (limits.inFlight + 1);
  const originals = 2 * limits.inFlight; // one db.get per reversed event
  const drafts = 2 * (limits.inFlight + 1) + 1; // manual + opening drafts, and the control account
  const rows = 2 * (limits.rows + 1);
  const referenceDrafts = 101;
  const opening = limits.openingRecoveries * OPENING_ROW_DOCUMENT_ALLOWANCE + OPENING_SHARED_DOCUMENT_ALLOWANCE;
  const openingAccounts = 1 + limits.openingRecoveries;
  const glDocuments = limits.gl + 1 + openingAccounts;
  // Source identity adds a 101-journal probe to the existing 101-header inventory.
  // All further discovery queries/gets share hard document and range budgets.
  const documents = outbox + originals + drafts + rows + 1 + referenceDrafts + opening + glDocuments + 101;
  const ranges =
    2 /* outbox */ + originals + 3 /* drafts */ + 4 + 3 /* statuses of both subledgers */ + 1 /* control account */ +
    1 /* opening references */ + limits.openingRecoveries * OPENING_ROW_RANGE_ALLOWANCE +
    2 /* periods, future-entry probe */ + 3 * openingAccounts /* snapshots, later-line probe, lines */ + limits.gl /* parent entries */ +
    1 /* source identity journals */;
  return { documents, ranges };
}

export function supplierReceivablesReconWorstCase(limits: {
  rows: number; inFlight: number; gl: number; openingRecoveries: number;
}): { documents: number; ranges: number } {
  const reserved = supplierReceivablesReservedReads(limits);
  return {
    documents: Math.max(SUPPLIER_RECON_DOCUMENT_BUDGET,
      reserved.documents + SUPPLIER_GL_DISCOVERY_LIMITS.documents) + 1,
    ranges: reserved.ranges + SUPPLIER_GL_DISCOVERY_LIMITS.ranges,
  };
}

/** Exhaustive over each status union, so a new status fails typecheck until it is classified. */
const SUPPLIER_RECEIVABLE_STATUS_CARRIES_BALANCE = {
  OPEN: true,
  PARTIALLY_PAID: true,
  PAID: true,
  DISPUTED: true,
  CANCELLED: false,
} satisfies Record<Doc<"vehicleSupplierReceivables">["status"], boolean>;
const SUPPLIER_COST_RECOVERY_STATUS_CARRIES_BALANCE = {
  OPEN: true,
  PARTIALLY_RECOVERED: true,
  RECOVERED: true,
  REVERSED: false,
} satisfies Record<Doc<"supplierCostRecoveries">["status"], boolean>;
const statusesCarryingBalance = <S extends string>(map: Record<S, boolean>): S[] =>
  (Object.keys(map) as S[]).filter((status) => map[status]);

const SUPPLIER_RECEIVABLE_AFFECTING_EVENT_TYPES: ReadonlySet<string> = new Set(
  Object.entries(SUPPLIER_RECEIVABLE_AFFECTING_BY_EVENT_TYPE)
    .filter(([, affects1240]) => affects1240)
    .map(([eventType]) => eventType)
);

/** Stored identity takes precedence; legacy and opening rows without an id retain the name rule. */
function isUnlinkedSupplier(row: Pick<Doc<"vehicleSupplierReceivables">, "supplierId" | "sourcedFromName">): boolean {
  if (row.supplierId !== undefined) return false;
  const normalized = (row.sourcedFromName ?? "").trim().toLowerCase();
  return normalized === "" || normalized === "unknown supplier";
}

class SupplierGlDiscoveryRefusal extends Error {
  constructor(readonly reason: "OVER_LIMIT" | "OPENING_SOURCE_UNAVAILABLE") {
    super(reason);
  }
}

/** Discover the comparison from durable GL sources, never from surviving subledger/allocation rows.
 * Coverage is independent of the opening journal and its header: the chart's custom ASSET accounts are
 * probed for GL evidence, so an account omitted from both cannot hide a surviving balance. The read
 * follows the chart, not the organization's journal history. Balances still come from the
 * snapshot-aware GL reader; these reads establish account identity, not a second balance. */
async function discoverSupplierReceivableGlAccounts(
  ctx: QueryCtx, orgId: Id<"organizations">, cutoff: number, maxAccounts: number,
  reservation: Parameters<typeof supplierReceivablesReservedReads>[0],
) {
  const source = await loadOpeningSourceIdentity(ctx, orgId);
  const refuse = () => { throw new SupplierGlDiscoveryRefusal("OPENING_SOURCE_UNAVAILABLE"); };
  if (source.status === "UNAVAILABLE") refuse();
  const openingProofs = Math.max(reservation.openingRecoveries,
    source.parent?.allocations?.filter(row => row.kind === "SUPPLIER_RECOVERABLE").length ?? 0);
  if (openingProofs >= maxAccounts) throw new SupplierGlDiscoveryRefusal("OVER_LIMIT");
  const reserved = supplierReceivablesReservedReads({ ...reservation, openingRecoveries: openingProofs });
  // Missing allocations can leave more discovered controls than surviving proofs.
  // Reserve the maximum compared-account allowance even on that corruption path.
  const available = SUPPLIER_RECON_DOCUMENT_BUDGET - reserved.documents - (maxAccounts - 1 - openingProofs);
  if (available < SUPPLIER_GL_DISCOVERY_LIMITS.documents) throw new SupplierGlDiscoveryRefusal("OVER_LIMIT");
  // Discovery reads identities (cutover journals, retained headers, the opening journal's lines, the
  // chart's asset accounts and one-row probes), never history, so its allowance is a constant and the
  // worst-case arithmetic below is true rather than an upper bound that borrowed ~10k more documents.
  const documentLimit = SUPPLIER_GL_DISCOVERY_LIMITS.documents;
  let documents = 0;
  let ranges = 0;
  const chargeRange = () => {
    if (++ranges > SUPPLIER_GL_DISCOVERY_LIMITS.ranges) throw new SupplierGlDiscoveryRefusal("OVER_LIMIT");
  };
  const chargeDocuments = (count: number) => {
    documents += count;
    if (documents > documentLimit) throw new SupplierGlDiscoveryRefusal("OVER_LIMIT");
  };
  const readRows = async <T>(query: { take: (count: number) => Promise<T[]> }, maxRows?: number): Promise<T[]> => {
    chargeRange();
    const remaining = documentLimit - documents + 1;
    const rows = await query.take(maxRows === undefined ? remaining : Math.min(maxRows, remaining));
    chargeDocuments(rows.length);
    return rows;
  };
  const accounts = new Map<Id<"chartOfAccounts">, Doc<"chartOfAccounts"> | null>();
  const readAccount = async (id: Id<"chartOfAccounts">) => {
    if (!accounts.has(id)) {
      chargeRange();
      const account = await ctx.db.get(id);
      chargeDocuments(1);
      accounts.set(id, account);
    }
    return accounts.get(id) ?? null;
  };
  const controlAccounts = new Set<Id<"chartOfAccounts">>();
  const subledgerAccounts = new Set<Id<"chartOfAccounts">>();
  const addControl = (id: Id<"chartOfAccounts">, effectiveDate: number) => {
    controlAccounts.add(id);
    if (controlAccounts.size > maxAccounts) throw new SupplierGlDiscoveryRefusal("OVER_LIMIT");
    if (effectiveDate <= cutoff) subledgerAccounts.add(id);
  };
  const canonical = await ctx.db.query("chartOfAccounts")
    .withIndex("by_org_systemKey", q => q.eq("orgId", orgId).eq("systemKey", SYSTEM_KEYS.RECEIVABLE_FROM_SUPPLIERS)).unique();
  if (canonical) addControl(canonical._id, Number.NEGATIVE_INFINITY);

  const voidJournals = await verifiedOpeningVoidJournalIds(ctx, orgId, {
    range: chargeRange, documents: chargeDocuments,
  });
  if (!voidJournals) refuse();

  // Reversed or malformed cutover journals cannot disappear behind ABSENT, even if their rows were lost.
  const cutovers = await readRows(ctx.db.query("journalEntries")
    .withIndex("by_org_source", q => q.eq("orgId", orgId).eq("sourceType", "cutover")));
  if (cutovers.some(journal => (journal.status === "POSTED" || journal.status === "REVERSED") &&
    journal._id !== source.journal?._id && !voidJournals?.has(journal._id))) refuse();

  // Reset retains headers but deletes chart and journal authority. Prove retirement from those
  // identities; ABSENT alone would also accept a current journal that was accidentally deleted.
  for (const header of source.headers) {
    if (header._id === source.parent?._id) continue;
    if (header.journalEntryId) {
      chargeRange();
      const journal = await ctx.db.get(header.journalEntryId);
      chargeDocuments(1);
      if (journal) refuse();
    }
    const references = new Set([...header.lines.map(line => line.accountId),
      ...(header.allocations ?? []).map(allocation => allocation.accountId)]);
    // Reference-only legacy headers still participate in the recovery-id contradiction check
    // below. They declare no journal/account authority to retire. A formerly linked header with
    // erased account evidence cannot establish retirement.
    if (references.size === 0 && header.journalEntryId) refuse();
    for (const id of references) {
      if (await readAccount(id)) refuse();
      // Account/journal metadata loss is not proof that reset removed the GL. Probe both
      // consumers' evidence, including closed-period snapshots and zero-net orphan rows.
      const lines = await readRows(ctx.db.query("journalLines")
        .withIndex("by_org_account", q => q.eq("orgId", orgId).eq("accountId", id)), 1);
      const snapshots = await readRows(ctx.db.query("accountBalanceSnapshots")
        .withIndex("by_org_account_currency_period_shard", q => q.eq("orgId", orgId).eq("accountId", id)), 1);
      if (lines.length > 0 || snapshots.length > 0) refuse();
    }
  }

  if (source.status === "AVAILABLE") {
    const lines = await readRows(ctx.db.query("journalLines")
      .withIndex("by_journal_entry", q => q.eq("journalEntryId", source.journal._id)));
    if (lines.length === 0 || lines.length !== source.parent.lines.length) refuse();
    // A surviving counterpart is not proof of a complete journal. Prove the
    // retained header's exact account/amount multiset before discovering controls.
    // Amounts still come exclusively from the snapshot-aware balance consumer.
    const remainingLines = [...source.parent.lines];
    let journalDebit = 0;
    let journalCredit = 0;
    for (const line of lines) {
      journalDebit += line.debitMinor;
      journalCredit += line.creditMinor;
      const match = remainingLines.findIndex(expected => expected.accountId === line.accountId &&
        expected.debitMinor === line.debitMinor && expected.creditMinor === line.creditMinor);
      if (match < 0 || line.currency !== source.journal.currency ||
        line.accountingDate !== source.journal.accountingDate) refuse();
      remainingLines.splice(match, 1);
      const account = await readAccount(line.accountId);
      if (line.orgId !== orgId || !account || account.orgId !== orgId) refuse();
      // This classifies posted identities, not permission to post: recognize custom partner
      // equity as outside A/R even if its allocation metadata is lost. Supplier controls still
      // come from the actual asset-account lines, independently of all allocations.
      const policy = account ? openingPolicyForAccount(account, true) : undefined;
      if (!policy || policy === "UNSUPPORTED") refuse();
      if (account && policy === "SUPPLIER_RECOVERABLE") {
        addControl(account._id, source.journal.accountingDate);
      }
    }
    // A posted journal balances by construction. A retained set that does not has lost a leg,
    // whatever the header says; no snapshot is needed to see it.
    if (!Number.isSafeInteger(journalDebit) || !Number.isSafeInteger(journalCredit) || journalDebit !== journalCredit) refuse();
  }

  // Independent account-class coverage (SCRUM-869 r5 H2, M1). Everything above starts from records an
  // actor can alter together: the posted opening journal and its retained header can be edited to agree
  // with each other, and the recovery-family journals only name accounts through their own lines.
  // What cannot be edited away with them is the chart itself: the product classifies every custom
  // ASSET account as a supplier-recoverable account (`openingPolicyForAccount`, the one authority the
  // opening writer uses) and the GL consumer still holds that account's lines and closed-period
  // snapshots. So read the chart's ASSET accounts through `by_org_type`, and refuse when a
  // supplier-recoverable-class account carries any GL evidence yet is not among the compared accounts.
  // The cost follows the chart (a bounded handful of accounts, two one-row probes per custom asset
  // account), never the organization's journal history: it replaces a scan of every journal line that
  // went OVER_LIMIT permanently at ~26.7k lines and could pass 16 MiB of descriptions first.
  // Stated limit: this class check does not read the recovery-family journals themselves, so a family
  // leg moved onto a non-ASSET custom account is not caught here (it still shows as a displayed
  // difference when the subledger disagrees). Reading the families again would need an indexed family
  // tag on journalLines, a schema decision recorded in docs/architecture/scrum869-s2-discovery-remediation.md.
  const assets = await readRows(ctx.db.query("chartOfAccounts")
    .withIndex("by_org_type", q => q.eq("orgId", orgId).eq("type", "ASSET")), SUPPLIER_CLASS_COVERAGE_LIMITS.assetAccounts + 1);
  if (assets.length > SUPPLIER_CLASS_COVERAGE_LIMITS.assetAccounts) throw new SupplierGlDiscoveryRefusal("OVER_LIMIT");
  let probed = 0;
  for (const account of assets) {
    accounts.set(account._id, account);
    if (account.orgId !== orgId) refuse();
    if (controlAccounts.has(account._id)) continue;
    if (openingPolicyForAccount(account, false) !== "SUPPLIER_RECOVERABLE") continue;
    if (++probed > SUPPLIER_CLASS_COVERAGE_LIMITS.probedAccounts) throw new SupplierGlDiscoveryRefusal("OVER_LIMIT");
    // Existence of either GL storage path, not a net total: zero-net residue is evidence too.
    const lines = await readRows(ctx.db.query("journalLines")
      .withIndex("by_org_account", q => q.eq("orgId", orgId).eq("accountId", account._id)), 1);
    const snapshots = await readRows(ctx.db.query("accountBalanceSnapshots")
      .withIndex("by_org_account_currency_period_shard", q => q.eq("orgId", orgId).eq("accountId", account._id)), 1);
    if (lines.length > 0 || snapshots.length > 0) refuse();
  }
  return { controlAccounts, subledgerAccounts, source };
}

export async function computeSupplierReceivablesReconciliation(
  ctx: QueryCtx,
  orgId: Id<"organizations">,
  toDate: number | undefined,
  opts: { readLimit?: number } = {}
): Promise<SupplierReceivablesReconciliationResult> {
  // `opts.readLimit` (tests) applies one figure to every source; the default is the derived budget.
  const limits = opts.readLimit === undefined
    ? SUPPLIER_RECEIVABLES_RECON_LIMITS
    : { ...SUPPLIER_RECEIVABLES_RECON_LIMITS, rows: opts.readLimit, inFlight: opts.readLimit, gl: opts.readLimit };
  const unavailable = (unavailableReason: SupplierReceivablesUnavailableReason): SupplierReceivablesReconciliationResult => ({
    glBalanceLabel: SUPPLIER_RECEIVABLES_GL_LABEL,
    currencies: [],
    byCurrency: {},
    isReconciled: false,
    status: "UNAVAILABLE",
    unavailableReason,
    complete: false,
  });

  // 0. One cutoff for both sides (SCRUM-858 F1). The GL can be read as of any date, but the subledger
  // only as it is now: a margin receivable keeps a running `amountReceived` with no receipt dates, and
  // the dates of the other facts are not the GL's accounting dates. Rebuilding it at a past date would
  // be a guess, and comparing a past GL with today's rows can hide a real error behind a row created
  // after the cutoff, or invent a difference from one. So a past `toDate` is refused, not approximated.
  // `v.number()` accepts NaN and the infinities, and `NaN < now` is false: without this check NaN would
  // pass the guard below and be used as a cutoff. A non-finite value is not a date, so it is refused.
  if (toDate !== undefined && !Number.isFinite(toDate)) return unavailable("INVALID_AS_OF_DATE");
  const now = Date.now();
  if (toDate !== undefined && toDate < now) return unavailable("AS_OF_DATE_UNSUPPORTED");

  // 1. Postings still in flight: the GL side is about to move, so a comparison now is not the truth.
  const outbox = await Promise.all(
      (["PENDING", "FAILED"] as const).map((status) =>
        ctx.db
          .query("pendingAccountingEvents")
          .withIndex("by_org_status", (q) => q.eq("orgId", orgId).eq("status", status))
          .take(limits.inFlight + 1)
      )
  );
  const [queued, failed] = outbox;
  if (queued.length > limits.inFlight || failed.length > limits.inFlight) return unavailable("OVER_LIMIT");
  if (await hasPendingAffectingPosting(ctx, [...queued, ...failed], SUPPLIER_RECEIVABLE_AFFECTING_EVENT_TYPES)) {
    return unavailable("PENDING_POSTINGS");
  }

  // 2. Both subledgers under one shared bound. Status is a label, not the balance.
  const receivables: Array<Doc<"vehicleSupplierReceivables">> = [];
  for (const status of statusesCarryingBalance(SUPPLIER_RECEIVABLE_STATUS_CARRIES_BALANCE)) {
    const budget = limits.rows - receivables.length;
    const batch = await ctx.db
      .query("vehicleSupplierReceivables")
      .withIndex("by_org_status", (q) => q.eq("orgId", orgId).eq("status", status))
      .take(budget + 1);
    if (batch.length > budget) return unavailable("OVER_LIMIT");
    receivables.push(...batch);
  }
  const recoveries: Array<Doc<"supplierCostRecoveries">> = [];
  for (const status of statusesCarryingBalance(SUPPLIER_COST_RECOVERY_STATUS_CARRIES_BALANCE)) {
    const budget = limits.rows - recoveries.length;
    const batch = await ctx.db
      .query("supplierCostRecoveries")
      .withIndex("by_org_status", (q) => q.eq("orgId", orgId).eq("status", status))
      .take(budget + 1);
    if (batch.length > budget) return unavailable("OVER_LIMIT");
    recoveries.push(...batch);
  }
  // Each OPENING recovery re-verifies its opening draft with reads of its own (see the limits above), so
  // their number is capped before the first one is verified, not discovered by running into Convex's limit.
  if (recoveries.filter((row) => row.origin === "OPENING").length > limits.openingRecoveries) return unavailable("OVER_LIMIT");

  // Signed open balance in minor units, NOT clamped: an over-received row is a real negative that
  // the GL carries. The subledger side is the current state of the rows and `toDate` is not in the
  // past (step 0), so both sides are read at the same moment.
  const margin = new Map<string, number>();
  const recovery = new Map<string, number>();
  const linked = new Map<string, number>();
  const unlinked = new Map<string, number>();
  const add = (map: Map<string, number>, currency: string, minor: number) =>
    map.set(currency, (map.get(currency) ?? 0) + minor);
  // The accounts whose later-dated postings would make the comparison mixed: 1240 and declared opening
  // accounts in force by the cutoff, including those whose recovery row was lost. An opening dated after the cutoff is on
  // neither side, so its own account may hold lines dated after the cutoff without any mismatch.
  const cutoff = toDate ?? now;
  let discovered;
  try {
    discovered = await discoverSupplierReceivableGlAccounts(ctx, orgId, cutoff, 1 + limits.openingRecoveries, {
      ...limits, rows: Math.max(receivables.length, recoveries.length),
      openingRecoveries: recoveries.filter(row => row.origin === "OPENING").length,
    });
  } catch (error) {
    if (error instanceof SupplierGlDiscoveryRefusal) return unavailable(error.reason);
    throw error;
  }
  const { controlAccounts, subledgerAccounts, source } = discovered;
  const declarations = (source.parent?.allocations ?? [])
    .filter(allocation => allocation.kind === "SUPPLIER_RECOVERABLE")
    .map(allocation => ({ draftId: source.parent!._id, rowKey: allocation.rowKey }));
  if (declarations.length > limits.openingRecoveries) return unavailable("OVER_LIMIT");
  const openingReader = createOpeningSettlementReader(ctx, orgId);
  const openingReferences = new Set(source.headers.flatMap((draft) =>
    (draft.allocationResults ?? []).flatMap((result) => "recoveryId" in result ? [result.recoveryId] : []),
  ));
  for (const ref of declarations) {
    try {
      const basis = await requireOpeningSettlementBasis(ctx, orgId, ref, "SUPPLIER_RECOVERABLE", openingReader);
      if (!controlAccounts.has(basis.accountId)) return unavailable("OPENING_SOURCE_UNAVAILABLE");
    } catch {
      return unavailable("OPENING_SOURCE_UNAVAILABLE");
    }
  }
  const drafts = await pendingControlAccountDraftState(ctx, orgId, limits.inFlight, SYSTEM_KEYS.RECEIVABLE_FROM_SUPPLIERS, controlAccounts);
  if (drafts === "OVER_LIMIT") return unavailable("OVER_LIMIT");
  if (drafts === "PENDING") return unavailable("PENDING_POSTINGS");

  for (const row of receivables) {
    const openMinor = toMinorUnits(row.amountDue, row.currency) - toMinorUnits(row.amountReceived ?? 0, row.currency);
    add(margin, row.currency, openMinor);
    add(isUnlinkedSupplier(row) ? unlinked : linked, row.currency, openMinor);
  }
  for (const row of recoveries) {
    if (row.origin !== "OPENING") {
      // A native row is recognised by the same transaction as its expense posting, so it needs no basis.
      // It must still not be claimed by a POSTED opening draft (the integrity check A/P applies to every
      // payable): one read of the drafts serves all native rows.
      if (openingReferences.has(row._id)) return unavailable("OPENING_SOURCE_UNAVAILABLE");
    }
    if (row.origin === "OPENING") {
      // An opening recovery needs its basis verified (a bounded draft scan each).
      let basis;
      try {
        basis = await openingRecoveryBasis(ctx, orgId, row, openingReader);
      } catch {
        return unavailable("OPENING_SOURCE_UNAVAILABLE");
      }
      if (!basis) return unavailable("OPENING_SOURCE_UNAVAILABLE");
      if (!controlAccounts.has(basis.accountId)) return unavailable("OPENING_SOURCE_UNAVAILABLE");
      if (basis.asOfDate > cutoff) continue;
      subledgerAccounts.add(basis.accountId);
    }
    const openMinor = row.amountDueMinor - row.amountRecoveredMinor;
    add(recovery, row.currency, openMinor);
    add(isUnlinkedSupplier(row) ? unlinked : linked, row.currency, openMinor);
  }

  const subByCurrency = new Map<string, number>();
  for (const map of [margin, recovery]) {
    for (const [currency, minor] of map) subByCurrency.set(currency, (subByCurrency.get(currency) ?? 0) + minor);
  }
  for (const [currency, minor] of subByCurrency) {
    if (minor === 0) subByCurrency.delete(currency);
  }

  try {
    // 1240 is debit-normal: its balance is debits minus credits.
    const glByCurrency = new Map<string, number>();
    // Only the control accounts are read, through account-first indexes, and every document read is
    // counted against `limits.gl`; past it the comparison is refused rather than summed from a partial read.
    const gl = await getControlAccountBalancesAsOf(ctx, orgId, [...controlAccounts], cutoff, limits.gl);
    if (gl.status === "OVER_LIMIT") return unavailable("OVER_LIMIT");
    if (gl.status === "INCONSISTENT_REFERENCE") return unavailable("INCONSISTENT_REFERENCE");
    // SCRUM-869 r3 H1. The subledger is the rows' current state; a sale or expense may be dated up to ten days
    // ahead, so its row can exist now while its GL line lies after the cutoff (or the reverse). Summing the
    // GL only to the cutoff would then compare two different moments and could print "reconciled" over a real
    // error, or a difference that is only timing. The subledger cannot be rebuilt at the cutoff (a receipt
    // carries no date), so this is refused rather than approximated.
    // SCRUM-1057 D5: later lines that all belong to PROVEN manual journals are named, not refused (they move no row).
    const manualJournals = await loadManualJournals(ctx, orgId);
    if (manualJournals.status === "OVER_LIMIT") return unavailable("OVER_LIMIT");
    for (const accountId of gl.accountsWithLaterLines) {
      if (!subledgerAccounts.has(accountId)) continue;
      const later = await openingDatabase(ctx).query("journalLines")
        .withIndex("by_org_account_date", (q) => q.eq("orgId", orgId).eq("accountId", accountId).gt("accountingDate", cutoff))
        .take(MANUAL_LINE_LIMIT + 1);
      if (later.length > MANUAL_LINE_LIMIT || later.some((line) => !manualJournals.ids.has(line.journalEntryId))) {
        return unavailable("ACTIVITY_AFTER_CUTOFF");
      }
    }
    for (const balance of gl.balances) {
      glByCurrency.set(balance.currency, addBalanceMinor(glByCurrency.get(balance.currency) ?? 0, addBalanceMinor(balance.debitMinor, -balance.creditMinor)));
    }

    const combined = await combineWithManual(ctx, { orgId, accounts: controlAccounts, sign: "DEBIT", cutoff }, glByCurrency, subByCurrency);
    if (combined === "OVER_LIMIT") return unavailable("OVER_LIMIT");
    return {
      ...combined,
      glBalanceLabel: SUPPLIER_RECEIVABLES_GL_LABEL,
      byCurrency: Object.fromEntries(
        combined.currencies.map((currency) => [
          currency,
          {
            ...combined.byCurrency[currency],
            marginMinor: margin.get(currency) ?? 0,
            recoveryMinor: recovery.get(currency) ?? 0,
            linkedMinor: linked.get(currency) ?? 0,
            unlinkedMinor: unlinked.get(currency) ?? 0,
          },
        ])
      ),
      status: "AVAILABLE",
      complete: true,
      rowsRead: { receivables: receivables.length, recoveries: recoveries.length },
    };
  } catch (error) {
    if (isUnsafeBalanceError(error)) return unavailable("OVER_LIMIT");
    throw error;
  }
}

export const supplierReceivablesReconciliation = query({
  args: { orgId: v.id("organizations"), toDate: v.optional(v.number()) },
  returns: v.object({
    glBalanceLabel: v.object({ en: v.string(), ar: v.string() }),
    currencies: v.array(v.string()),
    byCurrency: v.record(v.string(), v.object({
      glBalanceMinor: v.number(), subledgerBalanceMinor: v.number(), discrepancyMinor: v.number(), manualMinor: v.number(), residualMinor: v.number(), isReconciled: v.boolean(),
      marginMinor: v.number(), recoveryMinor: v.number(), linkedMinor: v.number(), unlinkedMinor: v.number(),
    })),
    isReconciled: v.boolean(),
    status: v.union(v.literal("AVAILABLE"), v.literal("UNAVAILABLE")),
    unavailableReason: v.optional(v.union(
      v.literal("OVER_LIMIT"), v.literal("PENDING_POSTINGS"), v.literal("OPENING_SOURCE_UNAVAILABLE"),
      v.literal("AS_OF_DATE_UNSUPPORTED"), v.literal("INVALID_AS_OF_DATE"), v.literal("ACTIVITY_AFTER_CUTOFF"),
      v.literal("INCONSISTENT_REFERENCE"),
    )),
    complete: v.boolean(),
    rowsRead: v.optional(v.object({ receivables: v.number(), recoveries: v.number() })),
  }),
  handler: async (ctx, args) => {
    try {
      await requireTenantAuth(ctx, args.orgId, STATEMENT_PERMISSIONS);
      await requireFeature(ctx, args.orgId, "accounting");
      return await computeSupplierReceivablesReconciliation(ctx, args.orgId, args.toDate);
    } catch (error) {
      // Deliberate application refusals have structured codes. Conversion errors can also be
      // ConvexErrors, but their free-text payloads contain internal data and must not escape.
      if (error instanceof ConvexError && typeof error.data === "object" && error.data !== null && "code" in error.data) throw error;
      console.error("Supplier receivables reconciliation failed", error);
      throw new ConvexError("An unexpected error occurred. Please try again later.");
    }
  },
});
/**
 * What the dealership still owes on a reservation deposit, row by row.
 *
 * A `deposits` row is no longer all-or-nothing. Its money is applied per car on
 * a multi-vehicle quote and can be released in part, so `status` records only
 * whichever thing happened last: a row stays HELD until its LAST slice is
 * consumed, and one that has been part-refunded stays HELD too.
 *
 * The GL, meanwhile, debits Customer Deposits per slice, at the moment each one
 * is applied or paid back. So the two sides only agree if the subledger side is
 * computed as the outstanding remainder rather than the row's face value.
 * Reading face value made every multi-car deal mid-life, and permanently any
 * deal with a zero-share car or a partial refund, report "customer deposits do
 * not reconcile" — turning the one control that detects a real deposit-liability
 * error into noise an accountant has to acknowledge at every close.
 *
 * Rows that are no longer HELD are included when something is still owed on
 * them, for the same reason: the status is not the balance.
 */
async function outstandingDepositMinor(
  ctx: QueryCtx,
  deposit: Doc<"deposits">,
  currency: string
): Promise<number> {
  const face = deposit.amountMinor ?? toMinorUnits(deposit.amount, currency);
  const appliedToSales = await liveAppliedMinorForDeposit(ctx, deposit._id);
  const paidOut = deposit.releasedAmountMinor ?? 0;

  const holds = await ctx.db
    .query("depositVehicleHolds")
    .withIndex("by_deposit", (q) => q.eq("depositId", deposit._id))
    .collect();
  // OTHER is deliberately NOT here. It records a treatment the system does not
  // post, so the GL keeps the credit — dropping it from this side would leave
  // the two apart from the moment it is chosen. Mirrors
  // recordUnpostedDepositTreatment: the liability stays on the books awaiting a
  // manual journal.
  //
  // Known limit: this is right until that manual journal is posted. Once an
  // accountant debits Customer Deposits by hand the GL drops and this side does
  // not, and nothing records that it happened — so the pair goes out of balance
  // with no way to clear it. No UI sends OTHER today (QuoteDepositManager's
  // treatments omit it), so the state is reachable only through the API.
  const slicesFinalized = holds
    .filter(
      (hold) =>
        hold.allocationStatus === "RESOLVED" &&
        (hold.resolutionTreatment === "REFUND_TO_CUSTOMER" ||
          hold.resolutionTreatment === "FORFEITED")
    )
    .reduce((sum, hold) => sum + (hold.allocatedAmountMinor ?? 0), 0);

  const accountedFor = appliedToSales + paidOut + slicesFinalized;

  // A row resolved before any of this existed carries no per-slice evidence at
  // all: no application rows, no `releasedAmountMinor`, no hold treatments. Its
  // status is the only record of what happened, and it says the whole row went.
  // Without this every historical applied, refunded and forfeited deposit would
  // reappear as an outstanding liability the moment this deploys.
  const resolvedWithoutSliceRecord = deposit.status !== "HELD" && accountedFor === 0;
  if (resolvedWithoutSliceRecord) return 0;

  const outstanding = face - accountedFor;
  if (outstanding < 0) {
    // More has been relieved than the row ever held. Nothing reachable does
    // that today, and if something starts to, this is the control that is
    // supposed to say so — clamping it to zero would hide exactly the class of
    // error the reconciliation exists to catch.
    console.error(
      `Deposit ${deposit._id} has been relieved by ${accountedFor} against a face value of ${face}.`
    );
  }
  return outstanding;
}

/**
 * SCRUM-858 S1 (owner ruling 2026-10-28, c23884): a deposit-liability difference in an organization
 * that has an opening balance is REPORTED under the owner's label. Nothing here writes: no journal,
 * plug, clearing line or equity entry is ever created to force the two sides to agree.
 */
export type CustomerDepositsReconciliationResult = GlVsSubledgerResult & {
  /**
   * AVAILABLE: `byCurrency` / `isReconciled` are the real comparison.
   * UNAVAILABLE: nothing is claimed. `isReconciled` is false, `currencies` / `byCurrency` are empty and
   * no difference is invented, so a consumer reading only `isReconciled` can never take "could not
   * check" for "reconciled". `unavailableReason` says why.
   */
  status: "AVAILABLE" | "UNAVAILABLE";
  unavailableReason?: "POST_CUTOFF_ACTIVITY" | "INVALID_DATE" | "OPENING_SOURCE_UNAVAILABLE";
  unexplainedOpeningDifference: {
    label: { en: string; ar: string };
    /** Currencies whose GL and subledger sides disagree. */
    currencies: string[];
  } | null;
};

async function labelDepositsOpeningDifference(
  ctx: QueryCtx,
  orgId: Id<"organizations">,
  result: GlVsSubledgerResult
): Promise<CustomerDepositsReconciliationResult> {
  const currencies = result.currencies.filter((currency) => result.byCurrency[currency].residualMinor !== 0);
  if (currencies.length === 0) return { ...result, status: "AVAILABLE", unexplainedOpeningDifference: null };
  const source = await loadOpeningSourceIdentity(ctx, orgId);
  const hasOpeningHistory = source.headers.length > 0 || source.status !== "ABSENT";
  return {
    ...result,
    status: "AVAILABLE",
    unexplainedOpeningDifference: hasOpeningHistory
      ? { label: { ...UNEXPLAINED_OPENING_DIFFERENCE_LABEL }, currencies }
      : null,
  };
}

function unavailableDepositsReconciliation(
  unavailableReason: NonNullable<CustomerDepositsReconciliationResult["unavailableReason"]>
): CustomerDepositsReconciliationResult {
  return {
    currencies: [],
    byCurrency: {},
    isReconciled: false,
    attributionStatus: "UNAVAILABLE",
    status: "UNAVAILABLE",
    unavailableReason,
    unexplainedOpeningDifference: null,
  };
}

/** True when any stamp is strictly after the cutoff. A stamp equal to the cutoff is ON it, and the GL read includes it. */
function isAfterCutoff(cutoff: number, ...stamps: Array<number | undefined>): boolean {
  return stamps.some((stamp) => stamp !== undefined && stamp > cutoff);
}

/** The deposit row's own lifecycle stamps: received, resolved (refunded, applied, forfeited, voided) or deleted. */
function depositRowMovedAfter(deposit: Doc<"deposits">, cutoff: number): boolean {
  return isAfterCutoff(cutoff, deposit.createdAt, deposit.resolvedAt, deposit.deletedAt);
}

function applicationMovedAfter(application: Doc<"depositApplications">, cutoff: number): boolean {
  return isAfterCutoff(cutoff, application.appliedAt, application.reversalStartedAt, application.reversedAt);
}

function holdMovedAfter(hold: Doc<"depositVehicleHolds">, cutoff: number): boolean {
  return isAfterCutoff(cutoff, hold.createdAt, hold.allocatedAt, hold.resolvedAt);
}

type DepositActivityScan = "CLEAR" | "POST_CUTOFF_ACTIVITY" | "OPENING_SOURCE_UNAVAILABLE";

/**
 * The accounting date an OPENING deposit carries in the GL: the opening journal is dated at the draft's
 * `asOfDate` (SCRUM-858 S1, openingAllocations posts `date: plan.asOfDate`), while the row's own
 * `createdAt` is the approval time. A row approved today for an opening dated tomorrow therefore exists
 * on the subledger side while the GL has not yet recorded its credit.
 *
 * UNREADABLE when the draft the row points at is gone or is not POSTED: the row cannot be dated, so
 * nothing about it can be compared.
 */
async function openingDatesVerdict(
  ctx: QueryCtx,
  deposits: ReadonlyArray<Doc<"deposits">>,
  cutoff: number
): Promise<"CLEAR" | "LATER" | "UNREADABLE"> {
  const draftIds = new Set<Id<"openingBalanceDrafts">>();
  for (const deposit of deposits) {
    if (deposit.openingBalanceDraftId !== undefined) draftIds.add(deposit.openingBalanceDraftId);
  }
  let verdict: "CLEAR" | "LATER" | "UNREADABLE" = "CLEAR";
  for (const draftId of draftIds) {
    const draft = await ctx.db.get(draftId);
    if (draft === null || draft.status !== "POSTED") return "UNREADABLE";
    if (isAfterCutoff(cutoff, draft.asOfDate)) verdict = "LATER";
  }
  return verdict;
}

async function depositChildrenMovedAfter(
  ctx: QueryCtx,
  deposit: Doc<"deposits">,
  cutoff: number
): Promise<boolean> {
  const applications = await ctx.db
    .query("depositApplications")
    .withIndex("by_deposit", (q) => q.eq("depositId", deposit._id))
    .collect();
  if (applications.some((application) => applicationMovedAfter(application, cutoff))) return true;
  const holds = await ctx.db
    .query("depositVehicleHolds")
    .withIndex("by_deposit", (q) => q.eq("depositId", deposit._id))
    .collect();
  return holds.some((hold) => holdMovedAfter(hold, cutoff));
}

/**
 * Whether anything on the deposit side is dated AFTER `cutoff`: a row created, resolved or deleted, an
 * opening row whose opening date is later, an application made or reversed, or a hold allocated or
 * resolved. The caller resolves ONE cutoff (an omitted `toDate` is "now") and uses the same value for
 * the GL read, so the guard and the ledger can never disagree about which instant is being compared.
 *
 * Why this is a refusal and not a reconstruction. The GL side is read as of the cutoff; the subledger
 * side is the CURRENT state of the deposit rows. The two agree only when nothing on the deposit side
 * has moved since. The deposit side cannot be restated to an earlier date from what is recorded:
 * `releasedAmountMinor` is one cumulative figure with no per-release date, `resolvedAt` is overwritten
 * by whichever event came last, and an opening row is created when it is approved but dated at the
 * opening date in the GL. Any restated figure would be a guess presented as a balance, so the
 * comparison is declared UNAVAILABLE instead (the AP-Suppliers control does the same when it cannot
 * see everything). Applications carry their own dates (`appliedAt` equals the journal's accounting
 * date), so this scan is exact about what is "later".
 */
async function scanDepositActivityAfter(
  ctx: QueryCtx,
  deposits: ReadonlyArray<Doc<"deposits">>,
  cutoff: number
): Promise<DepositActivityScan> {
  if (deposits.some((deposit) => depositRowMovedAfter(deposit, cutoff))) return "POST_CUTOFF_ACTIVITY";
  const opening = await openingDatesVerdict(ctx, deposits, cutoff);
  if (opening === "UNREADABLE") return "OPENING_SOURCE_UNAVAILABLE";
  if (opening === "LATER") return "POST_CUTOFF_ACTIVITY";
  for (const deposit of deposits) {
    if (await depositChildrenMovedAfter(ctx, deposit, cutoff)) return "POST_CUTOFF_ACTIVITY";
  }
  return "CLEAR";
}

/** Outstanding subledger liability per currency for every row that could still owe something. */
async function outstandingDepositsByCurrency(
  ctx: QueryCtx,
  allRows: ReadonlyArray<Doc<"deposits">>,
  orgCurrency: string
): Promise<Map<string, number>> {
  // A HELD row usually owes; an APPLIED, REFUNDED or FORFEITED one can too, when only part of it went.
  // VOIDED rows never received money in the first place.
  const candidates = allRows.filter((d) => d.isDeleted !== true && d.status !== "VOIDED");
  const byCurrency = new Map<string, number>();
  for (const d of candidates) {
    const currency = d.currency ?? orgCurrency;
    const outstanding = await outstandingDepositMinor(ctx, d, currency);
    if (outstanding === 0) continue;
    byCurrency.set(currency, (byCurrency.get(currency) ?? 0) + outstanding);
  }
  return byCurrency;
}

/**
 * The control accounts the deposit liability lives on (the native Customer Deposits account plus the
 * account of every held opening deposit pool) and the held opening pools' amounts per currency.
 */
async function depositControlsAndHeldOpening(
  ctx: QueryCtx,
  orgId: Id<"organizations">,
  heldRows: ReadonlyArray<{ purpose: string; accountId: Id<"chartOfAccounts">; currency: string; amountMinor: number }>
): Promise<{ controls: Set<Id<"chartOfAccounts">>; heldOpeningMinor: Record<string, number> }> {
  const controls = new Set<Id<"chartOfAccounts">>();
  const native = await ctx.db
    .query("chartOfAccounts")
    .withIndex("by_org_systemKey", (q) => q.eq("orgId", orgId).eq("systemKey", SYSTEM_KEYS.CUSTOMER_DEPOSITS_LIABILITY))
    .unique();
  if (native) controls.add(native._id);
  const heldOpeningMinor: Record<string, number> = {};
  for (const row of heldRows) {
    if (row.purpose !== "CUSTOMER_DEPOSIT") continue;
    controls.add(row.accountId);
    heldOpeningMinor[row.currency] = (heldOpeningMinor[row.currency] ?? 0) + row.amountMinor;
  }
  return { controls, heldOpeningMinor };
}

/** GL credit minus debit on the customer-deposit control accounts, per currency, as of the cutoff. */
async function depositControlGlByCurrency(
  ctx: QueryCtx,
  orgId: Id<"organizations">,
  controls: ReadonlySet<Id<"chartOfAccounts">>,
  cutoff: number
): Promise<Map<string, number>> {
  const byCurrency = new Map<string, number>();
  for (const balance of await getCumulativeBalancesAsOf(ctx, orgId, cutoff)) {
    if (!controls.has(balance.accountId)) continue;
    byCurrency.set(balance.currency, addBalanceMinor(byCurrency.get(balance.currency) ?? 0, addBalanceMinor(balance.creditMinor, -balance.debitMinor)));
  }
  return byCurrency;
}

export async function computeCustomerDepositsReconciliation(
  ctx: QueryCtx,
  orgId: Id<"organizations">,
  toDate: number | undefined
): Promise<CustomerDepositsReconciliationResult> {
  // ONE effective cutoff for the guard, the opening-pool read and the ledger read. An omitted `toDate`
  // is "now", and "now" gets the same activity guard as an explicit date: a sale dated tomorrow, or an
  // opening dated tomorrow, is later than now exactly as it is later than any earlier cutoff.
  // NaN and +/-Infinity pass `v.number()`, and every comparison against NaN is false, so an unchecked
  // value would read as "nothing is later" and be handed to the ledger read as a cutoff.
  const cutoff = toDate ?? Date.now();
  if (!Number.isFinite(cutoff)) return unavailableDepositsReconciliation("INVALID_DATE");
  const orgCurrency = await getOrgCurrencyForReports(ctx, orgId);
  const allRows = await ctx.db
    .query("deposits")
    .withIndex("by_org", (q) => q.eq("orgId", orgId))
    .collect();
  const scan = await scanDepositActivityAfter(ctx, allRows, cutoff);
  if (scan !== "CLEAR") return unavailableDepositsReconciliation(scan);

  const subByCurrency = await outstandingDepositsByCurrency(ctx, allRows, orgCurrency);

  const held = await readOpeningUnallocatedLiabilities(ctx, orgId, cutoff);
  if (held.status === "UNAVAILABLE") return unavailableDepositsReconciliation("OPENING_SOURCE_UNAVAILABLE");
  const { controls, heldOpeningMinor } = await depositControlsAndHeldOpening(ctx, orgId, held.rows);
  for (const [currency, amountMinor] of Object.entries(heldOpeningMinor)) {
    subByCurrency.set(currency, (subByCurrency.get(currency) ?? 0) + amountMinor);
  }
  try {
    const glByCurrency = await depositControlGlByCurrency(ctx, orgId, controls, cutoff);
    // SCRUM-1057 D5: the manual amount on the deposit controls is named; a read too large to prove refuses, like the other reads here.
    const combined = await combineWithManual(ctx, { orgId, accounts: new Set(controls), sign: "CREDIT", cutoff }, glByCurrency, subByCurrency);
    if (combined === "OVER_LIMIT") return unavailableDepositsReconciliation("OPENING_SOURCE_UNAVAILABLE");
    return labelDepositsOpeningDifference(ctx, orgId, {
      ...combined,
      heldOpeningMinor,
      attributionStatus: Object.keys(heldOpeningMinor).length ? "UNALLOCATED" : "ATTRIBUTED",
    });
  } catch (error) {
    if (isUnsafeBalanceError(error)) return unavailableDepositsReconciliation("OPENING_SOURCE_UNAVAILABLE");
    throw error;
  }
}

export const customerDepositsReconciliation = query({
  args: { orgId: v.id("organizations"), toDate: v.optional(v.number()) },
  handler: async (ctx, args) => {
    await requireTenantAuth(ctx, args.orgId, [PERMISSIONS.VIEW_FINANCE]);
    await requireFeature(ctx, args.orgId, "accounting");
    return computeCustomerDepositsReconciliation(ctx, args.orgId, args.toDate);
  },
});

export async function computeCommissionPayableReconciliation(
  ctx: QueryCtx,
  orgId: Id<"organizations">,
  toDate: number | undefined,
  /** See computeCommissionRecognitionDivergence — the same shared read. */
  provided?: { sales?: Doc<"sales">[] }
): Promise<GlVsSubledgerResult> {
  // No org-currency read here: the subledger side is keyed by the currency each
  // entry was POSTED in, so today's org currency plays no part.
  const asOfDate = toDate ?? Date.now();
  const sales =
    provided?.sales ??
    (await ctx.db
      .query("sales")
      .withIndex("by_org", (q) => q.eq("orgId", orgId))
      .collect());

  // BOTH SIDES ARE EVALUATED AS OF `toDate`. The GL side always was
  // (getPostedLines filters accountingDate <= toDate); the subledger side used
  // to read current state, and mixing the two is what made correct books look
  // wrong. A commission accrued on 28 July and paid on 2 August, reconciled at
  // 31 July: the GL correctly still carries the liability, while current state
  // says the sale is paid and drops it — a difference reported on books that
  // are right. Paying a month's commissions before closing that month is the
  // normal workflow, so that fired on most closes. It matters because closing
  // requires acknowledging every warning verbatim (accountingPeriods.close),
  // and a warning that cries wolf is how a real one later gets clicked through.
  //
  // Deliberately NOT isCommissionOwed (convex/utils/commission.ts): that is the
  // shared CURRENT-state rule the commissions page and the payroll sweep use,
  // and it is right for them. A point-in-time report cannot use it — it would
  // have to ask "was this owed then", which the predicate cannot express.
  const { bySale: recognizedBySale, byLine: recognizedByLine } = await computeRecognizedCommissionAsOf(
    ctx,
    orgId,
    asOfDate
  );

  const subledgerMinor = new Map<string, number>();
  // Extra deal commission lines are their own subledger: each owes the payable
  // until payroll pays it. Settled at or before the reporting date means the GL
  // had already cleared it; a removed line has recognized nothing left (its
  // reversal is netted in the recognition read).
  for (const [lineId, recognized] of recognizedByLine) {
    const normalized = ctx.db.normalizeId("dealCommissionLines", lineId);
    const line = normalized ? await ctx.db.get(normalized) : null;
    if (!line || line.orgId !== orgId) continue;
    if (line.paidAt !== undefined && line.paidAt <= asOfDate) continue;
    for (const [currency, minor] of recognized) {
      subledgerMinor.set(currency, (subledgerMinor.get(currency) ?? 0) + minor);
    }
  }
  for (const sale of sales) {
    if (sale.isDeleted === true) continue;
    // What the GL had recognized for this sale as of the reporting date. Summed
    // from the ENTRIES, not the sale's live commissionAmount: a correction can
    // land in a later period than the accrual it corrects (when the sale's own
    // period has since closed), so the live amount would charge the whole
    // corrected figure against a window whose GL holds only part of it.
    //
    // Absent means nothing was recognized by then — the liability did not exist
    // yet, so it belongs on neither side. A cancelled sale lands here too: its
    // reversal removes the recognition as of the reversal date.
    const recognized = recognizedBySale.get(sale._id);
    if (recognized === undefined) continue;
    // Settled at or before the reporting date, so the GL had already cleared it.
    if (sale.commissionPaidAt != null && sale.commissionPaidAt <= asOfDate) {
      continue;
    }
    // Keyed by the currency each entry was POSTED in, not the org's current
    // one. The GL side splits by currency, so folding everything into today's
    // org currency would make the two disagree permanently after a currency
    // change — and would compare scale-3 minors (JOD/KWD/BHD/OMR) against
    // scale-2 ones as if they were the same unit.
    for (const [currency, minor] of recognized) {
      subledgerMinor.set(currency, (subledgerMinor.get(currency) ?? 0) + minor);
    }
  }

  const openingRows = await ctx.db.query("openingCommissionLiabilities").withIndex("by_org", q => q.eq("orgId", orgId)).take(101);
  if (openingRows.length > 100) throw new ConvexError("Opening commission reconciliation is unavailable.");
  const controlAccounts = new Set<Id<"chartOfAccounts">>();
  const canonical = await ctx.db.query("chartOfAccounts").withIndex("by_org_systemKey", q => q.eq("orgId", orgId).eq("systemKey", SYSTEM_KEYS.COMMISSION_PAYABLE)).unique();
  if (canonical) controlAccounts.add(canonical._id);
  const openingReader = createOpeningSettlementReader(ctx, orgId);
  for (const row of openingRows) {
    const source = await openingCommissionRemainingAsOf(ctx, orgId, row._id, asOfDate, openingReader);
    if (source.kind !== "AVAILABLE") throw new ConvexError(source.reason);
    controlAccounts.add(source.accountId);
    subledgerMinor.set(row.currency, (subledgerMinor.get(row.currency) ?? 0) + source.remainingMinor);
  }

  const subByCurrency = new Map<string, number>();
  // `!== 0`, not `> 0`: a negative total is exactly the kind of discrepancy this
  // report exists to surface, and suppressing it reported a clean zero instead.
  for (const [currency, minor] of subledgerMinor) {
    if (minor !== 0) subByCurrency.set(currency, minor);
  }

  // Match the actual balance-sheet consumer: closed balances use native snapshots.
  const glByCurrency = new Map<string, number>();
  const balances = await getCumulativeBalancesAsOf(ctx, orgId, asOfDate);
  for (const balance of balances) {
    if (!controlAccounts.has(balance.accountId)) continue;
    const account = await ctx.db.get(balance.accountId);
    if (!account || account.orgId !== orgId) throw new ConvexError("Commission control account is unavailable.");
    const minor = account.normalBalance === "CREDIT" ? balance.creditMinor - balance.debitMinor : balance.debitMinor - balance.creditMinor;
    if (!Number.isSafeInteger(minor)) throw new ConvexError("Commission control balance is unavailable.");
    glByCurrency.set(balance.currency, addBalanceMinor(glByCurrency.get(balance.currency) ?? 0, minor));
  }
  return combineWithManualOrUnnamed(ctx, { orgId, accounts: controlAccounts, sign: "ACCOUNT", cutoff: asOfDate }, glByCurrency, subByCurrency);
}

/**
 * Commission recognized in the GL per sale, as of `toDate` — accrual plus every
 * correction, minus anything a reversal had already backed out by then.
 *
 * An entry counts when it was dated at or before the reporting date and was
 * still live at that moment. "Still live" is not the same as `status ===
 * "POSTED"` today: a July accrual reversed in August was POSTED throughout
 * July, and dropping it because the row now reads REVERSED would understate
 * July against a GL that still carries it. So a REVERSED entry counts too,
 * unless its reversal itself landed at or before the reporting date.
 */
async function computeRecognizedCommissionAsOf(
  ctx: QueryCtx,
  orgId: Id<"organizations">,
  toDate: number | undefined
): Promise<{ bySale: Map<string, Map<string, number>>; byLine: Map<string, Map<string, number>> }> {
  // by_org_eventType_status_date loads one event type, one status, for just its
  // own window instead of the org's whole history (this runs inside the close
  // checklist). POSTED and REVERSED are two reads merged back into accountingDate order.
  const inWindow = async (eventType: "COMMISSION_ACCRUED" | "COMMISSION_ADJUSTED") => {
    const read = (status: "POSTED" | "REVERSED") =>
      ctx.db
        .query("accountingEvents")
        .withIndex("by_org_eventType_status_date", (q) => {
          const scoped = q.eq("orgId", orgId).eq("eventType", eventType).eq("status", status);
          return toDate === undefined ? scoped : scoped.lte("accountingDate", toDate);
        })
        .collect();
    const [posted, reversed] = await Promise.all([read("POSTED"), read("REVERSED")]);
    return mergeByCreation([posted, reversed], (e) => e.accountingDate);
  };

  const recognized = new Map<string, Map<string, number>>();
  // Extra deal commission lines carry `payload.lineId`. They are kept apart from
  // the sale's own commission so the divergence control (recognized vs the
  // decided sale amount) is not disturbed by them.
  const recognizedLines = new Map<string, Map<string, number>>();
  const add = (saleId: unknown, minor: unknown, currency: string, lineId?: string) => {
    if (typeof saleId !== "string" || typeof minor !== "number" || !Number.isFinite(minor)) return;
    const target = lineId !== undefined ? recognizedLines : recognized;
    const key = lineId ?? saleId;
    const byCurrency = target.get(key) ?? new Map<string, number>();
    byCurrency.set(currency, (byCurrency.get(currency) ?? 0) + minor);
    target.set(key, byCurrency);
  };

  const wasLiveAt = async (event: Doc<"accountingEvents">): Promise<boolean> => {
    if (event.status !== "REVERSED") return true;
    if (!event.reversedByEventId) return false;
    const reversal = await ctx.db.get(event.reversedByEventId);
    if (!reversal || reversal.orgId !== orgId) return false;
    return toDate !== undefined && reversal.accountingDate > toDate;
  };

  for (const e of await inWindow("COMMISSION_ACCRUED")) {
    if (await wasLiveAt(e)) add(e.payload?.saleId, e.payload?.amountMinor, e.currency, e.sourceType === "dealCommissionLines" ? e.sourceId : undefined);
  }
  for (const e of await inWindow("COMMISSION_ADJUSTED")) {
    if (await wasLiveAt(e)) add(e.payload?.saleId, e.payload?.deltaMinor, e.currency);
  }
  return { bySale: recognized, byLine: recognizedLines };
}

/**
 * Sales that owe a commission whose RECOGNIZED total does not equal the amount
 * decided on the sale row — the independent control the reconciliation above
 * cannot be.
 *
 * That reconciliation compares the GL against amounts derived from the same
 * posted events, which makes it strong on settlement and reversal drift but
 * blind to the one thing this change introduces: signed-delta arithmetic. If a
 * delta were ever computed against the wrong base — a stale amount, an
 * interrupted sequence, or an amount edited straight through the admin
 * raw-JSON editor, which can write `sales` rows — the GL and that subledger
 * would be wrong by the same amount and reconcile perfectly.
 *
 * Comparing recognition against the DECIDED amount closes that hole, and also
 * catches a commission that was never recognized at all.
 *
 * Sales with an entry still in the outbox are excluded: recognition there is
 * pending rather than wrong, and the close checklist already reports unposted
 * events as a blocker in its own right.
 */
/** Minor units, or null when the value cannot be expressed as such. */
function safeToMinorUnits(amount: number | undefined, currency: string): number | null {
  if (amount == null || !Number.isFinite(amount)) return null;
  try {
    const minor = toMinorUnits(amount, currency);
    return Number.isSafeInteger(minor) ? minor : null;
  } catch {
    return null;
  }
}

export async function computeCommissionRecognitionDivergence(
  ctx: QueryCtx,
  orgId: Id<"organizations">,
  // Threaded in by computeCloseChecklist, which has already collected both in
  // the same transaction. Re-reading them there meant the org's whole sales
  // table twice and both outbox statuses twice, on top of six other full-table
  // reconciliations. Crossing Convex's read limit does not just drop this
  // warning: `close` recomputes the checklist before it builds its blockers, so
  // the period could not be closed at all, and the owner override meant to be
  // the escape hatch is never reached.
  //
  // The recognition history is deliberately NOT shared. This control reads it
  // as of now while the reconciliation reads it as of the period end, so one
  // map cannot serve both without silently giving one of them the wrong answer.
  provided?: {
    pendingEvents?: Doc<"pendingAccountingEvents">[];
    sales?: Doc<"sales">[];
  }
): Promise<{
  unrecognizedCount: number;
  divergentCount: number;
  /** Unrecognized AND in a CLOSED/LOCKED period, so the backfill cannot fix them. */
  strandedCount: number;
  /** Unrecognized AND no period covers the sale date, so nothing will ever post them. */
  noPeriodCount: number;
  currency: string;
}> {
  const orgCurrency = await getOrgCurrencyForReports(ctx, orgId);
  const sales =
    provided?.sales ??
    (await ctx.db
      .query("sales")
      .withIndex("by_org", (q) => q.eq("orgId", orgId))
      .collect());

  // NOT isCommissionOwed. Payment does not reverse the accrual, so a commission
  // recognized at the wrong figure is still wrong after it is paid — and the
  // owed-only filter dropped it the moment it was settled, which is precisely
  // when nobody would look again. Cancelled sales ARE excluded: their entries
  // are reversed, so recognition of zero against a surviving commissionAmount
  // is correct rather than missing. Drafts are excluded because nothing is
  // owed or recognized on them yet.
  const candidates = sales.filter(
    (s) =>
      s.isDeleted !== true &&
      s.status === "COMPLETED" &&
      s.commissionAmount != null &&
      s.commissionAmount > 0
  );
  if (candidates.length === 0) {
    return {
      unrecognizedCount: 0,
      divergentCount: 0,
      strandedCount: 0,
      noPeriodCount: 0,
      currency: orgCurrency,
    };
  }

  // CURRENT state on both sides, deliberately — unlike the payable
  // reconciliation above, which is point-in-time on both sides.
  //
  // Bounding recognition at the period end while comparing it against the
  // sale's CURRENT amount mixes two bases: a sale completed after the period
  // reads as "never recognized", and a correction posted after the period makes
  // the period read as divergent. Neither can be cleared by anything — the
  // events exist, so re-running the backfill changes nothing — and both land on
  // a warning that must be acknowledged verbatim at every close.
  //
  // This control asks "does what the ledger recognized match what was decided",
  // which is a question about now, not about a date. Its cost is one bounded
  // read of the org's commission events; the duplicate outbox reads that made
  // the checklist expensive are threaded in above.
  const { bySale: recognized } = await computeRecognizedCommissionAsOf(ctx, orgId, undefined);
  const outbox =
    provided?.pendingEvents ??
    (
      await ctx.db
        .query("pendingAccountingEvents")
        .withIndex("by_org_status", (q) => q.eq("orgId", orgId).eq("status", "PENDING"))
        .collect()
    ).concat(
      await ctx.db
        .query("pendingAccountingEvents")
        .withIndex("by_org_status", (q) => q.eq("orgId", orgId).eq("status", "FAILED"))
        .collect()
    );

  // Parsed once into the set of sale ids with a commission entry still in the
  // outbox. Scanning every queued key per candidate sale was O(sales × queued)
  // and rebuilt the key list on each iteration.
  const salesWithQueuedEntry = new Set<string>();
  for (const p of outbox) {
    const accrual = /^commission_accrued_(.+)$/.exec(p.idempotencyKey);
    if (accrual) salesWithQueuedEntry.add(accrual[1]);
    const adjustment = /^commission_adjusted_(.+)_\d+$/.exec(p.idempotencyKey);
    if (adjustment) salesWithQueuedEntry.add(adjustment[1]);
  }

  let unrecognizedCount = 0;
  let divergentCount = 0;
  let strandedCount = 0;
  let noPeriodCount = 0;
  // Loaded once rather than a checkPostingAllowed call per sale: this runs
  // inside the close checklist, where read count is the constraint that decides
  // whether a period can be closed at all.
  const periods = await ctx.db
    .query("accountingPeriods")
    .withIndex("by_org_startDate", (q) => q.eq("orgId", orgId))
    .collect();
  for (const sale of candidates) {
    if (salesWithQueuedEntry.has(sale._id)) continue;
    const byCurrency = recognized.get(sale._id);
    // Read the ORG-CURRENCY total only. Summing across currencies adds scale-3
    // JOD minor units to scale-2 USD ones, which is not a number — the same
    // hazard recognizedCommissionMinor, recognizedCommissionForSale and the
    // payable reconciliation each guard against explicitly. After an org
    // currency change it manufactured a divergence out of arithmetic, on a
    // warning that has to be acknowledged verbatim at every close.
    //
    // Recognition in some OTHER currency is real and must not be silently
    // dropped either: it is a genuine divergence, because the sale's decided
    // amount is expressed in the org currency and the ledger holds something
    // that cannot be compared with it.
    const recognizedMinor = byCurrency?.get(orgCurrency) ?? 0;
    const recognizedInOtherCurrency = byCurrency
      ? [...byCurrency.entries()].some(([cur, minor]) => cur !== orgCurrency && minor !== 0)
      : false;
    if (recognizedInOtherCurrency) {
      divergentCount++;
      continue;
    }
    // Never recognized at all is a DIFFERENT problem from recognized at the
    // wrong figure, and reporting them under one message made the deploy-time
    // backlog read as ledger corruption. One is fixed by running the backfill;
    // the other needs a human to work out what happened.
    // Convertibility is checked BEFORE the not-recognized branch. An amount the
    // ledger cannot express is a divergence whatever its recognition is, and
    // the backfill refuses it (isConvertibleAmount) — so routing it to "run the
    // backfill" named a remedy that can never clear the warning.
    const decided = safeToMinorUnits(sale.commissionAmount, orgCurrency);
    if (decided === null) {
      divergentCount++;
      continue;
    }
    if (recognizedMinor === 0 && byCurrency !== undefined) {
      // Entries EXIST and net to zero, against a decided amount that is
      // positive. The backfill finds the posted accrual and skips this sale as
      // already recognized, so routing it to "run the backfill" would be the
      // fourth version of an instruction that cannot clear its own warning.
      // A human has to work out how the sale's amount and its entries parted
      // company. Absence of the map key — not a zero total — is what actually
      // means "never recognized".
      divergentCount++;
      continue;
    }
    if (recognizedMinor === 0) {
      // Only counted when the backfill could actually fix it — i.e. the
      // commission is still unpaid. A commission SETTLED before commission GL
      // hooks existed has no entries and never will: the backfill skips it
      // (isCommissionOwed requires an unpaid commission), so counting it here
      // named a remedy that provably cannot clear the warning, on a line that
      // must be acknowledged verbatim at every close, forever.
      if (sale.commissionPaidAt == null) {
        // Same rule once more, one level deeper. The backfill ALSO skips a sale
        // whose own period is CLOSED or LOCKED (skippedClosedPeriod), so telling
        // an accountant to run it would be the third version of that same empty
        // instruction. These need the period reopened — or the commission zeroed
        // — before any backfill can touch them, so they are counted apart.
        const period = periods.find(
          (p) => p.startDate <= sale.saleDate && p.endDate >= sale.saleDate
        );
        if (!period) {
          // No period covers this sale at all. The backfill does enqueue these
          // ("queues harmlessly"), but harmless is only true if a period is
          // eventually created — otherwise the row sits PENDING forever, and an
          // unposted event dated in the past is a HARD close blocker for every
          // period after it. An org importing historical sales at go-live hits
          // exactly this, and nothing in the product tells them the fix is to
          // create a period covering the old dates.
          noPeriodCount++;
        } else if (period.status === "CLOSED" || period.status === "LOCKED") {
          strandedCount++;
        } else {
          unrecognizedCount++;
        }
      }
      continue;
    }
    if (recognizedMinor !== decided) {
      divergentCount++;
    }
  }
  return { unrecognizedCount, divergentCount, strandedCount, noPeriodCount, currency: orgCurrency };
}

export const commissionPayableReconciliation = query({
  args: { orgId: v.id("organizations"), toDate: v.optional(v.number()) },
  handler: async (ctx, args) => {
    await requireTenantAuth(ctx, args.orgId, [PERMISSIONS.VIEW_FINANCE]);
    await requireFeature(ctx, args.orgId, "accounting");
    return computeCommissionPayableReconciliation(ctx, args.orgId, args.toDate);
  },
});

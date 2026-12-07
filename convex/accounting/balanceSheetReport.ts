import type { Id } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import { addBalanceMinor } from "../utils/money";
import { openingDatabase } from "../utils/openingSourceIdentity";
import { getCumulativeBalancesAsOf } from "./accountSnapshots";
import { addToBalanceSheetTotals, isContraToSection } from "./sectionSignedBalance";

/**
 * The balance sheet figures as of a date, without the permission checks. `accountingReports.balanceSheet` calls this after its
 * checks (moved here unchanged, SCRUM-1083), so the one-time November close door reads back the very report an accountant sees.
 */
export async function computeBalanceSheet(ctx: QueryCtx, args: { orgId: Id<"organizations">; asOfDate: number }) {
  const accounts = await ctx.db
    .query("chartOfAccounts")
    .withIndex("by_org", (q) => q.eq("orgId", args.orgId))
    .collect();

  // GL Phase 18: sums running snapshots for every fully-elapsed period plus
  // a bounded scan of just the containing period's own entries, instead of
  // collecting every journal line the org has ever posted.
  const balances = await getCumulativeBalancesAsOf(ctx, args.orgId, args.asOfDate);
  const settings = await openingDatabase(ctx).query("orgSettings").withIndex("by_org", (q) => q.eq("orgId", args.orgId)).unique();
  const orgCurrency = settings?.currency ?? "JOD";

  const accountMap = new Map(accounts.map((a) => [a._id as string, a]));
  const totals = new Map<string, { accountId: string; currency: string; netMinor: number }>();

  // Net balance per (account, currency) — all types, P&L included for net income.
  for (const balance of balances) {
    const account = accountMap.get(balance.accountId);
    if (!account) continue;
    if (balance.debitMinor === 0 && balance.creditMinor === 0) continue;
    const key = `${balance.accountId}__${balance.currency}`;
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
        // SCRUM-1086: additive; the screen shows a contra row as a deduction. Same predicate as the section sign.
        isContra: isContraToSection(account.type, account.normalBalance),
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
    const sums = { totalAssets: 0, totalLiabilities: 0, totalEquity: 0, netIncomeMinor: 0 };
    for (const t of totals.values()) {
      if (t.currency !== currency) continue;
      const account = accountMap.get(t.accountId);
      if (account) addToBalanceSheetTotals(sums, account.type, account.normalBalance, t.netMinor);
    }
    const { totalAssets, totalLiabilities, totalEquity, netIncomeMinor } = sums;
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
}

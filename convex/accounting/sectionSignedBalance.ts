import type { Doc } from "../_generated/dataModel";
import { NORMAL_BALANCE_BY_ACCOUNT_TYPE } from "../../lib/accounting/accountNormalBalance";
import { addBalanceMinor } from "../utils/money";

type AccountType = Doc<"chartOfAccounts">["type"];
type NormalBalance = Doc<"chartOfAccounts">["normalBalance"];

export type BalanceSheetTotals = { totalAssets: number; totalLiabilities: number; totalEquity: number; netIncomeMinor: number };

/**
 * SCRUM-1084: a balance sheet section total is the sum of each account's balance signed toward
 * the SECTION's normal side, not toward the account's own. An account keeps its own-side balance
 * for display (a positive Partner Drawings line is a debit balance); in a total, a contra account
 * (Partner Drawings, DEBIT inside CREDIT-normal Equity; Accumulated Depreciation, CREDIT inside
 * DEBIT-normal Assets) subtracts. The section side is the account type's own default, the same
 * table that forces every custom account to follow its type.
 */
export function sectionSignedMinor(type: AccountType, normalBalance: NormalBalance, ownSideNetMinor: number): number {
  return isContraToSection(type, normalBalance) ? -ownSideNetMinor : ownSideNetMinor;
}

/**
 * SCRUM-1086: true when the account's own normal side opposes its section's (the contra case). The one predicate behind
 * both the section sign above and the report's per-row `isContra` flag, so the flag and the sign cannot disagree.
 */
export function isContraToSection(type: AccountType, normalBalance: NormalBalance): boolean {
  return NORMAL_BALANCE_BY_ACCOUNT_TYPE[type] !== normalBalance;
}

/** Adds one account's own-side balance to its section total (income types add, cost types subtract from net income). */
export function addToBalanceSheetTotals(sums: BalanceSheetTotals, type: AccountType, normalBalance: NormalBalance, ownSideNetMinor: number): void {
  const signed = sectionSignedMinor(type, normalBalance, ownSideNetMinor);
  if (type === "ASSET") sums.totalAssets = addBalanceMinor(sums.totalAssets, signed);
  else if (type === "LIABILITY") sums.totalLiabilities = addBalanceMinor(sums.totalLiabilities, signed);
  else if (type === "EQUITY") sums.totalEquity = addBalanceMinor(sums.totalEquity, signed);
  else if (type === "REVENUE" || type === "OTHER_INCOME") sums.netIncomeMinor = addBalanceMinor(sums.netIncomeMinor, signed);
  else sums.netIncomeMinor = addBalanceMinor(sums.netIncomeMinor, -signed);
}

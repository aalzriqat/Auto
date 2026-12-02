import type { Doc } from "../_generated/dataModel";
import { NORMAL_BALANCE_BY_ACCOUNT_TYPE } from "../../lib/accounting/accountNormalBalance";

type AccountType = Doc<"chartOfAccounts">["type"];
type NormalBalance = Doc<"chartOfAccounts">["normalBalance"];

/**
 * SCRUM-1084: a balance sheet section total is the sum of each account's balance signed toward
 * the SECTION's normal side, not toward the account's own. An account keeps its own-side balance
 * for display (a positive Partner Drawings line is a debit balance); in a total, a contra account
 * (Partner Drawings, DEBIT inside CREDIT-normal Equity; Accumulated Depreciation, CREDIT inside
 * DEBIT-normal Assets) subtracts. The section side is the account type's own default, the same
 * table that forces every custom account to follow its type.
 */
export function sectionSignedMinor(type: AccountType, normalBalance: NormalBalance, ownSideNetMinor: number): number {
  return NORMAL_BALANCE_BY_ACCOUNT_TYPE[type] === normalBalance ? ownSideNetMinor : -ownSideNetMinor;
}

/**
 * SCRUM-1057 part 3a: the manual-journal mark and the manual amount that rides beside every ledger total.
 *
 * A journal line carries `manualJournal: true` only when the posting engine posted it for a manual journal or the
 * reversal engine mirrored one (the two write sites, pinned by a source-scan test). A balance-snapshot row carries
 * the part of its running totals that came from those lines (`manualDebitMinor`, `manualCreditMinor`) and
 * `manualOnly` while nothing but manual journals ever touched it. A reader takes its manual amount from exactly the
 * rows and lines it sums for the ledger figure, so the two cannot be computed over different sets.
 */
import type { Id } from "../_generated/dataModel";
import { addBalanceMinor } from "../utils/money";

export type ManualAmounts = readonly [debitMinor: number, creditMinor: number];

export interface CumulativeBalance {
  accountId: Id<"chartOfAccounts">;
  currency: string;
  debitMinor: number;
  creditMinor: number;
  /** The part of the totals from marked manual lines/rows; set only when non-zero. */
  manualDebitMinor?: number;
  manualCreditMinor?: number;
}

export type BalanceAdder = (
  accountId: Id<"chartOfAccounts">,
  currency: string,
  debitMinor: number,
  creditMinor: number,
  ...manual: ManualAmounts
) => void;

/** Sums into `totals` per (account, currency); the manual amounts are kept only when non-zero. */
export function balanceAdder(totals: Map<string, CumulativeBalance>): BalanceAdder {
  return (accountId, currency, debitMinor, creditMinor, manualDebit, manualCredit) => {
    const key = `${accountId}__${currency}`;
    const existing = totals.get(key) ?? { accountId, currency, debitMinor: 0, creditMinor: 0 };
    existing.debitMinor = addBalanceMinor(existing.debitMinor, debitMinor);
    existing.creditMinor = addBalanceMinor(existing.creditMinor, creditMinor);
    if (manualDebit || manualCredit) {
      existing.manualDebitMinor = addBalanceMinor(existing.manualDebitMinor ?? 0, manualDebit);
      existing.manualCreditMinor = addBalanceMinor(existing.manualCreditMinor ?? 0, manualCredit);
    }
    totals.set(key, existing);
  };
}

type SnapshotRow = {
  accountId: Id<"chartOfAccounts">;
  currency: string;
  runningDebitMinor: number;
  runningCreditMinor: number;
  manualDebitMinor?: number;
  manualCreditMinor?: number;
};

/** Adds one snapshot row: its ledger totals and its manual amounts (absent = 0). */
export function addSnapshotRow(addTo: BalanceAdder, s: SnapshotRow): void {
  addTo(s.accountId, s.currency, s.runningDebitMinor, s.runningCreditMinor, s.manualDebitMinor ?? 0, s.manualCreditMinor ?? 0);
}

type LineRow = {
  accountId: Id<"chartOfAccounts">;
  currency: string;
  debitMinor: number;
  creditMinor: number;
  manualJournal?: boolean;
};

/** Adds one journal line: its amounts, and again as manual when the line is marked. */
export function addLineRow(addTo: BalanceAdder, line: LineRow): void {
  const marked = line.manualJournal === true;
  addTo(line.accountId, line.currency, line.debitMinor, line.creditMinor, marked ? line.debitMinor : 0, marked ? line.creditMinor : 0);
}

export type NormalSide = "DEBIT" | "CREDIT";
const net = (side: NormalSide, debitMinor: number, creditMinor: number): number =>
  side === "DEBIT" ? addBalanceMinor(debitMinor, -creditMinor) : addBalanceMinor(creditMinor, -debitMinor);

/**
 * The manual amount on `accounts`, per currency, in the reader's sign (one side for all, or each account's own side), taken
 * from the SAME balances the reader sums for its ledger figure.
 */
export function manualNetOfBalances(
  balances: ReadonlyArray<CumulativeBalance>,
  accounts: ReadonlySet<Id<"chartOfAccounts">>,
  side: NormalSide | ReadonlyMap<Id<"chartOfAccounts">, NormalSide>,
): Map<string, number> {
  const byCurrency = new Map<string, number>();
  for (const balance of balances) {
    const own = typeof side === "string" ? side : side.get(balance.accountId);
    if (!accounts.has(balance.accountId) || !own) continue;
    const minor = net(own, balance.manualDebitMinor ?? 0, balance.manualCreditMinor ?? 0);
    byCurrency.set(balance.currency, addBalanceMinor(byCurrency.get(balance.currency) ?? 0, minor));
  }
  return byCurrency;
}

/** The same for lines a reader already holds: only marked lines on `accounts` count. */
export function manualNetOfLines(
  lines: ReadonlyArray<LineRow>,
  accounts: ReadonlySet<Id<"chartOfAccounts">>,
  side: NormalSide,
): Map<string, number> {
  const byCurrency = new Map<string, number>();
  for (const line of lines) {
    if (line.manualJournal !== true || !accounts.has(line.accountId)) continue;
    byCurrency.set(line.currency, addBalanceMinor(byCurrency.get(line.currency) ?? 0, net(side, line.debitMinor, line.creditMinor)));
  }
  return byCurrency;
}

/** The fields one increment writes beside the running totals: manual amounts only for a manual increment. */
export function manualSnapshotFields(
  existing: { manualDebitMinor?: number; manualCreditMinor?: number } | null,
  args: { manual?: boolean; debitMinor: number; creditMinor: number },
): { manualDebitMinor?: number; manualCreditMinor?: number; manualOnly?: true } {
  if (!args.manual) return {};
  return {
    manualDebitMinor: addBalanceMinor(existing?.manualDebitMinor ?? 0, args.debitMinor),
    manualCreditMinor: addBalanceMinor(existing?.manualCreditMinor ?? 0, args.creditMinor),
    ...(existing ? {} : { manualOnly: true as const }),
  };
}

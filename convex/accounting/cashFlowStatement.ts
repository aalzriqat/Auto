/**
 * Statement views of the cash receipts and payments report (SCRUM-1045, owner ruling 2026-11-30, comment 26466).
 * Every figure is derived here, on the server, from the per-account results the report already proved against the control
 * accounts (convex/accounting/cashFlowAssembly.ts): no new read, and nothing is recomputed from the ledger. A total exists
 * only when every account in the view is available (and, for all accounts, when the banks sum to the bank control account).
 * See docs/adr/2026-11-29-cash-receipts-and-payments-report.md.
 */
import { addBalanceMinor } from "../utils/money";
import type { AccountResult, FeedLine, Reason, StatementView } from "./cashFlowShapes";

type Row = StatementView["rows"][number];
type Side = StatementView["receipts"];
type Total = NonNullable<StatementView["total"]>;
type Item = FeedLine & { order: number; accountKey: string; amountMinor: number };
type BankControl = { opening: number; closing: number } | null;

const keyOf = (a: AccountResult): string => (a.kind === "cash" ? "cash" : a.bankAccountId ? String(a.bankAccountId) : "bankSide");
const compare = <T extends string | number>(a: T, b: T): number => (a < b ? -1 : a > b ? 1 : 0);
const nameKey = (name: string): string => name.trim().toLowerCase();

/** The account as the screen receives it: without the internal feed. */
export function publicAccount(account: AccountResult): AccountResult {
  const copy = { ...account };
  delete copy.feed;
  return copy;
}

function rowOf(a: AccountResult, duplicate: boolean): Row {
  const listed = a.kind === "bank" && a.bankAccountId !== undefined;
  const ok = a.status === "OK";
  return {
    key: keyOf(a), kind: a.kind === "cash" ? "cash" : listed ? "bank" : "bankSide",
    ...(a.bankAccountId ? { bankAccountId: a.bankAccountId } : {}), ...(listed ? { name: a.name } : {}),
    active: a.active, deleted: a.deleted, duplicateName: duplicate, status: a.status,
    ...(a.reason ? { reason: a.reason } : {}), ...(a.unattributed ? { unattributed: a.unattributed } : {}),
    ...(ok ? { openingMinor: a.openingMinor ?? 0, inMinor: a.inMinor ?? 0, outMinor: a.outMinor ?? 0, closingMinor: a.closingMinor ?? 0 } : {}),
  };
}

function totalOf(accounts: AccountResult[]): Total {
  const sum = (pick: (a: AccountResult) => number | undefined) => accounts.reduce((s, a) => addBalanceMinor(s, pick(a) ?? 0), 0);
  return {
    openingMinor: sum((a) => a.openingMinor), inMinor: sum((a) => a.inMinor), outMinor: sum((a) => a.outMinor),
    closingMinor: sum((a) => a.closingMinor), transfersInMinor: sum((a) => a.transfersInMinor), transfersOutMinor: sum((a) => a.transfersOutMinor),
  };
}

/** Date, journal number, line number, then the account's place in the report (cash first), then the line id. */
function byPosition(a: Item, b: Item): number {
  return compare(a.date, b.date) || compare(a.journalNumber, b.journalNumber) || compare(a.lineNumber, b.lineNumber) ||
    compare(a.order, b.order) || compare(String(a.lineId), String(b.lineId));
}

function sideOf(items: Item[], withTotals: boolean): Side {
  const lines = items.filter((i) => !i.restricted).sort(byPosition).map((i) => ({
    lineId: i.lineId, journalEntryId: i.journalEntryId, date: i.date, description: i.description, family: i.family,
    accountKey: i.accountKey, amountMinor: i.amountMinor, reversal: i.reversal, transfer: i.transfer,
  }));
  if (!withTotals) return { lines };
  const hidden = items.filter((i) => i.restricted);
  const add = (list: Item[]) => list.reduce((s, i) => addBalanceMinor(s, i.amountMinor), 0);
  return { lines, totalMinor: add(items), count: items.length, restricted: { amountMinor: add(hidden), count: hidden.length } };
}

/** Movements of one side from the available accounts: a receipt is a debit line, a payment a credit line. */
function itemsOf(accounts: AccountResult[], order: Map<AccountResult, number>, side: "receipts" | "payments"): Item[] {
  const items: Item[] = [];
  for (const a of accounts) {
    if (a.status !== "OK") continue;
    for (const f of a.feed ?? []) {
      const amountMinor = side === "receipts" ? f.debitMinor : f.creditMinor;
      if (amountMinor !== 0) items.push({ ...f, order: order.get(a) ?? 0, accountKey: keyOf(a), amountMinor });
    }
  }
  return items;
}

/** Why the total cannot be shown, or null when it can. `bankSum` is the check for the all-accounts view only. */
function withholdReason(accounts: AccountResult[], bankSum: (() => Reason | null) | null): Reason | null {
  if (accounts.some((a) => a.status !== "OK")) return "ACCOUNT_WITHHELD";
  return bankSum ? bankSum() : null;
}

function bankControlCheck(accounts: AccountResult[], control: BankControl): () => Reason | null {
  return () => {
    // An unknown control total is never "equal" (the same rule as combine, without its net-transfers condition).
    if (!control) return "NOT_RECONCILED";
    const banks = accounts.filter((a) => a.kind === "bank");
    const sum = (key: "openingMinor" | "closingMinor") => banks.reduce((s, b) => addBalanceMinor(s, b[key] ?? 0), 0);
    return sum("openingMinor") === control.opening && sum("closingMinor") === control.closing ? null : "NOT_RECONCILED";
  };
}

function viewOf(meta: Omit<StatementView, "rows" | "receipts" | "payments" | "total" | "totalWithheldReason">, accounts: AccountResult[],
  rows: Row[], order: Map<AccountResult, number>, bankSum: (() => Reason | null) | null): StatementView {
  const reason = withholdReason(accounts, bankSum);
  const total = reason ? null : totalOf(accounts);
  const receiptItems = itemsOf(accounts, order, "receipts"), paymentItems = itemsOf(accounts, order, "payments");
  const receipts = sideOf(receiptItems, total !== null), payments = sideOf(paymentItems, total !== null);
  // The lists and the summary come from the same proven accounts; if they ever disagree, show neither total.
  if (total && (receipts.totalMinor !== total.inMinor || payments.totalMinor !== total.outMinor)) {
    return { ...meta, rows, totalWithheldReason: "NOT_RECONCILED", receipts: sideOf(receiptItems, false), payments: sideOf(paymentItems, false) };
  }
  return { ...meta, rows, ...(total ? { total } : { totalWithheldReason: reason ?? "NOT_RECONCILED" }), receipts, payments };
}

/** One view for all accounts, then one per selectable account in the report's order (cash first, then each listed bank). */
export function buildStatements(accounts: AccountResult[], bankControl: BankControl): StatementView[] {
  const order = new Map<AccountResult, number>(accounts.map((a, i) => [a, i]));
  const names = new Map<string, number>();
  for (const a of accounts) {
    if (a.kind === "bank" && a.bankAccountId) names.set(nameKey(a.name), (names.get(nameKey(a.name)) ?? 0) + 1);
  }
  const rows = accounts.map((a) => rowOf(a, a.kind === "bank" && a.bankAccountId !== undefined && (names.get(nameKey(a.name)) ?? 0) > 1));
  const views: StatementView[] = [viewOf({ key: "all", kind: "all" }, accounts, rows, order, bankControlCheck(accounts, bankControl))];
  accounts.forEach((a, i) => {
    if (a.kind === "bank" && !a.bankAccountId) return; // the bank side as a whole is never a selectable account
    const row = rows[i];
    views.push(viewOf({
      key: row.key, kind: a.kind, ...(a.bankAccountId ? { bankAccountId: a.bankAccountId } : {}), ...(row.name !== undefined ? { name: row.name } : {}),
      active: a.active, deleted: a.deleted, duplicateName: row.duplicateName,
    }, [a], [row], order, null));
  });
  return views;
}

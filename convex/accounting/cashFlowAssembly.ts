/** Classification, line loading and the equality checks of the cash receipts and payments report (SCRUM-1045). */
import type { QueryCtx } from "../_generated/server";
import type { Doc, Id } from "../_generated/dataModel";
import { addBalanceMinor } from "../utils/money";
import { hasReadHeadroom } from "../utils/transactionReadHeadroom";
import { SOURCE_FAMILY_BY_EVENT_TYPE, isKnownEventType } from "./journalDisplay";
import type { AccountResult, Classified, FeedLine, Group, Line, Reason, ShownLine, Viewer } from "./cashFlowShapes";
/** Scanned journal lines allowed per source (the cash account, and the bank control account), counted before filtering. */
export const CASH_FLOW_LINE_SCAN_CAP = 200;
const OWN_TRANSFER_EVENTS = new Set<string>(["TREASURY_TRANSFER", "CASH_DRAWER_DEPOSITED"]);

export function withheld(base: Pick<AccountResult, "kind" | "name" | "active" | "deleted" | "bankAccountId">, reason: Reason,
  extra: Partial<AccountResult> = {}): AccountResult {
  return { ...base, status: "WITHHELD", reason, groups: [], lines: [], ...extra };
}

/** Classification of one entry. Never silently "Other": an entry that cannot be classified is UNCLASSIFIED. */
export async function classifyEntry(ctx: QueryCtx, orgId: Id<"organizations">, entry: Doc<"journalEntries">,
  events: Map<string, Doc<"accountingEvents"> | null>): Promise<Classified> {
  const load = async (id: Id<"accountingEvents"> | undefined) => {
    if (!id) return null;
    if (!events.has(String(id))) {
      const row = await ctx.db.get(id);
      events.set(String(id), row && row.orgId === orgId ? row : null);
    }
    return events.get(String(id)) ?? null;
  };
  const memo = entry.memo, journalNumber = entry.journalNumber;
  const reversal = entry.category === "REVERSAL" || entry.reversalOfJournalEntryId !== undefined;
  const event = await load(entry.accountingEventId);
  let type: string | null = isKnownEventType(event?.eventType) ? event.eventType : null;
  if (type === "JOURNAL_REVERSAL") {
    const original = await load(event?.reversalOfEventId);
    const payloadType = (event?.payload as { originalEventType?: unknown } | undefined)?.originalEventType;
    const candidate = original?.eventType ?? payloadType;
    type = isKnownEventType(candidate) && candidate !== "JOURNAL_REVERSAL" ? candidate : null;
  }
  if (type && OWN_TRANSFER_EVENTS.has(type)) return { family: "OWN_TRANSFER", transfer: true, reversal, memo, journalNumber };
  if (type && isKnownEventType(type)) return { family: SOURCE_FAMILY_BY_EVENT_TYPE[type], transfer: false, reversal, memo, journalNumber };
  if (!event && entry.category === "MANUAL") return { family: "MANUAL_JOURNAL", transfer: false, reversal, memo, journalNumber };
  if (!event && entry.category === "OPENING_BALANCE") return { family: "OPENING_BALANCE", transfer: false, reversal, memo, journalNumber };
  return { family: "UNCLASSIFIED", transfer: false, reversal, memo, journalNumber };
}

/** Counted entries (POSTED or REVERSED, same organisation), classified once each. Null = the budget cannot take more. */
export async function loadCountedEntries(ctx: QueryCtx, orgId: Id<"organizations">, lines: Line[]) {
  const counted = new Map<string, Classified>();
  const events = new Map<string, Doc<"accountingEvents"> | null>();
  const seen = new Set<string>();
  for (const line of lines) {
    const key = String(line.journalEntryId);
    if (seen.has(key)) continue;
    seen.add(key);
    if (!(await hasReadHeadroom(ctx))) return null;
    const entry = await ctx.db.get(line.journalEntryId);
    if (!entry || entry.orgId !== orgId || (entry.status !== "POSTED" && entry.status !== "REVERSED")) continue;
    counted.set(key, await classifyEntry(ctx, orgId, entry, events));
  }
  return counted;
}

export function netOf(rows: Array<{ currency: string; debitMinor: number; creditMinor: number }>, currency: string): number {
  let net = 0;
  for (const row of rows) {
    if (row.currency === currency) net = addBalanceMinor(net, addBalanceMinor(row.debitMinor, -row.creditMinor));
  }
  return net;
}

/** Totals, groups and lines for one account from its counted lines; proves opening + in - out = closing. */
export function assemble(base: Pick<AccountResult, "kind" | "name" | "active" | "deleted" | "bankAccountId">, lines: Line[],
  counted: Map<string, Classified>, openingMinor: number, closingMinor: number, viewer: Viewer, extra: Partial<AccountResult> = {}): AccountResult {
  const groups = new Map<string, Group>();
  const shown: ShownLine[] = [];
  const feed: FeedLine[] = [];
  let inMinor = 0, outMinor = 0, transfersInMinor = 0, transfersOutMinor = 0;
  for (const line of lines) {
    const info = counted.get(String(line.journalEntryId));
    if (!info) continue;
    inMinor = addBalanceMinor(inMinor, line.debitMinor);
    outMinor = addBalanceMinor(outMinor, line.creditMinor);
    if (info.transfer) {
      transfersInMinor = addBalanceMinor(transfersInMinor, line.debitMinor);
      transfersOutMinor = addBalanceMinor(transfersOutMinor, line.creditMinor);
    }
    const restricted = (info.family === "PAYROLL" && !viewer.payroll) || (info.family === "COMMISSION" && !viewer.commissions);
    const group = groups.get(info.family) ?? { family: info.family, inMinor: 0, outMinor: 0, count: 0, restricted };
    group.inMinor = addBalanceMinor(group.inMinor, line.debitMinor);
    group.outMinor = addBalanceMinor(group.outMinor, line.creditMinor);
    group.count += 1;
    groups.set(info.family, group);
    const description = line.description ?? info.memo;
    feed.push({
      lineId: line._id, journalEntryId: line.journalEntryId, journalNumber: info.journalNumber, lineNumber: line.lineNumber,
      date: line.accountingDate, description, family: info.family, reversal: info.reversal, transfer: info.transfer,
      debitMinor: line.debitMinor, creditMinor: line.creditMinor, restricted,
    });
    if (!restricted) {
      shown.push({
        lineId: line._id, journalEntryId: line.journalEntryId, date: line.accountingDate, family: info.family, description,
        inMinor: line.debitMinor, outMinor: line.creditMinor, reversal: info.reversal, transfer: info.transfer,
      });
    }
  }
  if (addBalanceMinor(addBalanceMinor(openingMinor, inMinor), -outMinor) !== closingMinor) {
    return withheld(base, "NOT_RECONCILED", extra);
  }
  shown.sort((a, b) => a.date - b.date || String(a.lineId).localeCompare(String(b.lineId)));
  return {
    ...base, status: "OK", openingMinor, closingMinor, inMinor, outMinor, transfersInMinor, transfersOutMinor,
    groups: [...groups.values()].sort((a, b) => a.family.localeCompare(b.family)), lines: shown, feed, ...extra,
  };
}

export function combine(accounts: AccountResult[], bankControl: { opening: number; closing: number } | null) {
  if (accounts.some((a) => a.status !== "OK")) return { status: "WITHHELD" as const, reason: "ACCOUNT_WITHHELD" as const, groups: [] };
  const banks = accounts.filter((a) => a.kind === "bank");
  // The combined figure exists only when the banks sum to the bank control total; an unknown total is never "equal".
  if (!bankControl) return { status: "WITHHELD" as const, reason: "NOT_RECONCILED" as const, groups: [] };
  const sum = (key: "openingMinor" | "closingMinor") => banks.reduce((s, b) => addBalanceMinor(s, b[key] ?? 0), 0);
  if (sum("openingMinor") !== bankControl.opening || sum("closingMinor") !== bankControl.closing) {
    return { status: "WITHHELD" as const, reason: "NOT_RECONCILED" as const, groups: [] };
  }
  let opening = 0, closing = 0, inMinor = 0, outMinor = 0, tIn = 0, tOut = 0;
  const groups = new Map<string, Group>();
  for (const a of accounts) {
    opening = addBalanceMinor(opening, a.openingMinor ?? 0);
    closing = addBalanceMinor(closing, a.closingMinor ?? 0);
    inMinor = addBalanceMinor(inMinor, addBalanceMinor(a.inMinor ?? 0, -(a.transfersInMinor ?? 0)));
    outMinor = addBalanceMinor(outMinor, addBalanceMinor(a.outMinor ?? 0, -(a.transfersOutMinor ?? 0)));
    tIn = addBalanceMinor(tIn, a.transfersInMinor ?? 0);
    tOut = addBalanceMinor(tOut, a.transfersOutMinor ?? 0);
    for (const g of a.groups) {
      if (g.family === "OWN_TRANSFER") continue;
      const into = groups.get(g.family) ?? { family: g.family, inMinor: 0, outMinor: 0, count: 0, restricted: g.restricted };
      into.inMinor = addBalanceMinor(into.inMinor, g.inMinor);
      into.outMinor = addBalanceMinor(into.outMinor, g.outMinor);
      into.count += g.count;
      groups.set(g.family, into);
    }
  }
  const transfersNetMinor = addBalanceMinor(tIn, -tOut);
  if (transfersNetMinor !== 0 || addBalanceMinor(addBalanceMinor(addBalanceMinor(opening, inMinor), -outMinor), transfersNetMinor) !== closing) {
    return { status: "WITHHELD" as const, reason: "NOT_RECONCILED" as const, groups: [] };
  }
  return {
    status: "OK" as const, openingMinor: opening, closingMinor: closing, inMinor, outMinor,
    transfersInMinor: tIn, transfersOutMinor: tOut, transfersNetMinor,
    groups: [...groups.values()].sort((a, b) => a.family.localeCompare(b.family)),
  };
}

export type LineRead = { lines: Line[]; over: boolean };

/** One capped range of an account's lines in the period and currency: at most CASH_FLOW_LINE_SCAN_CAP + 1 scanned. */
export async function readLines(ctx: QueryCtx, orgId: Id<"organizations">, accountId: Id<"chartOfAccounts">, currency: string,
  fromDate: number, toDate: number): Promise<LineRead> {
  const rows = await ctx.db.query("journalLines").withIndex("by_org_account_currency_date", (q) =>
    q.eq("orgId", orgId).eq("accountId", accountId).eq("currency", currency).gte("accountingDate", fromDate).lte("accountingDate", toDate),
  ).take(CASH_FLOW_LINE_SCAN_CAP + 1);
  return { lines: rows.slice(0, CASH_FLOW_LINE_SCAN_CAP), over: rows.length > CASH_FLOW_LINE_SCAN_CAP };
}

import type { Doc, Id } from "../_generated/dataModel";
import { openingDatabase, type OpeningReadCtx } from "../utils/openingSourceIdentity";
import { MANUAL_JOURNAL_EVENT, MANUAL_JOURNAL_SOURCE } from "../utils/manualJournalPayload";
import { addBalanceMinor, fromMinorUnits, scaleForCurrency } from "../utils/money";
import { MANUAL_JOURNAL_MOVEMENT_OVER_LIMIT_WARNING, manualJournalMovementWarning } from "../utils/closeWarnings";
import { SYSTEM_KEYS, type SystemKey } from "../utils/defaultChart";
import { hasDocumentHeadroom, readBoundedDocuments, ReadHeadroomExhausted } from "./accountSnapshots";

/**
 * SCRUM-1057 PR 2, ADR D5: the amount manual journals put on a control account, named apart from the sub-ledger
 * difference. A reconciliation judges only what is left (`residualMinor = gl - sub - manual`); `discrepancyMinor`
 * keeps its meaning (gl - sub).
 *
 * Provenance is never the free-text source type alone. A journal is manual only when its own accounting event proves it:
 * a MANUAL_JOURNAL_POSTED event that points back at it, or a JOURNAL_REVERSAL whose original is such an event of the same
 * organization; or (legacy, before manual journals wrote an event) category MANUAL with no event at all.
 * Precedent: `classifyEntry` in cashFlowAssembly.ts (event first, legacy fallback on category MANUAL). Discarded from it:
 * the `originalEventType` payload fallback (a payload is data a writer chose, not proof) and the organization-blind
 * `isKnownEventType` family mapping.
 *
 * Bounds (all reads ask `hasDocumentHeadroom` first; past a bound the answer is OVER_LIMIT, never a partial sum):
 * MANUAL_EVENT_LIMIT posted manual journals, LEGACY_SCAN_LIMIT journals of source type `manual` read to find legacy ones
 * (posted ones and mirrors share that source type, so it is read as a whole), MANUAL_LINE_LIMIT lines per journal.
 * Worst case one load: 150 events + 300 journals + 150 mirror events + 150 mirror journals + 100 lines each; the typical
 * load of a handful of journals is tens of documents. https://docs.convex.dev/production/state/limits
 */
export const MANUAL_EVENT_LIMIT = 150;
export const MANUAL_LEGACY_SCAN_LIMIT = 300;
export const MANUAL_LINE_LIMIT = 100;

export type ManualKind = "POSTED" | "MIRROR" | "LEGACY";
export type ManualLine = { accountId: Id<"chartOfAccounts">; currency: string; debitMinor: number; creditMinor: number };
export type ManualJournal = { journalId: Id<"journalEntries">; accountingDate: number; kind: ManualKind; lines: ManualLine[] };
export type ManualJournals =
  | { status: "OK"; journals: ManualJournal[]; ids: ReadonlySet<Id<"journalEntries">> }
  | { status: "OVER_LIMIT" };
export type ManualSign = "DEBIT" | "CREDIT" | "ACCOUNT";

/** One currency of a reconciliation: today's three figures, the manual amount, and what is left after it. */
export type ReconciledCurrency = {
  glBalanceMinor: number;
  subledgerBalanceMinor: number;
  discrepancyMinor: number;
  manualMinor: number;
  residualMinor: number;
  isReconciled: boolean;
};

const countsInLedger = (entry: Doc<"journalEntries">) => entry.status === "POSTED" || entry.status === "REVERSED";

/** `ReadHeadroomExhausted` when the transaction cannot take another read; callers turn it into OVER_LIMIT. */
async function admitted<T>(ctx: OpeningReadCtx, read: () => Promise<T>): Promise<T> {
  if (!(await hasDocumentHeadroom(ctx))) throw new ReadHeadroomExhausted();
  return read();
}

/**
 * Is this journal a manual journal of the organization, and which kind? Null for anything else (a journal of another
 * organization, a draft, a system journal, a journal that merely carries source type `manual`).
 */
export async function isManualJournal(ctx: OpeningReadCtx, orgId: Id<"organizations">, entry: Doc<"journalEntries">): Promise<ManualKind | null> {
  if (entry.orgId !== orgId || !countsInLedger(entry)) return null;
  if (!entry.accountingEventId) return entry.category === "MANUAL" ? "LEGACY" : null;
  const eventId = entry.accountingEventId;
  const event = await admitted(ctx, () => openingDatabase(ctx).get(eventId));
  if (!event || event.orgId !== orgId || event.journalEntryId !== entry._id) return null;
  if (event.eventType === MANUAL_JOURNAL_EVENT) return entry.category === "MANUAL" ? "POSTED" : null;
  if (event.eventType !== "JOURNAL_REVERSAL" || entry.category !== "REVERSAL") return null;
  if (!event.reversalOfEventId || !entry.reversalOfJournalEntryId) return null;
  const originalId = event.reversalOfEventId;
  const original = await admitted(ctx, () => openingDatabase(ctx).get(originalId));
  const proven = original && original.orgId === orgId && original.eventType === MANUAL_JOURNAL_EVENT && original.journalEntryId === entry.reversalOfJournalEntryId;
  return proven ? "MIRROR" : null;
}

async function linesOf(ctx: OpeningReadCtx, orgId: Id<"organizations">, journalId: Id<"journalEntries">): Promise<ManualLine[] | null> {
  const rows = await readBoundedDocuments(
    ctx,
    openingDatabase(ctx).query("journalLines").withIndex("by_journal_entry", (q) => q.eq("journalEntryId", journalId)),
    MANUAL_LINE_LIMIT,
  );
  if (rows === "OVER_LIMIT") throw new ReadHeadroomExhausted();
  // A line of another organization on a journal that claims to be ours is not evidence of anything: leave it unattributed.
  if (rows.some((row) => row.orgId !== orgId)) return null;
  return rows.map((row) => ({ accountId: row.accountId, currency: row.currency, debitMinor: row.debitMinor, creditMinor: row.creditMinor }));
}

async function admit(ctx: OpeningReadCtx, orgId: Id<"organizations">, entry: Doc<"journalEntries"> | null, expected: ManualKind, into: Map<Id<"journalEntries">, ManualJournal>) {
  if (!entry || (await isManualJournal(ctx, orgId, entry)) !== expected) return;
  const lines = await linesOf(ctx, orgId, entry._id);
  if (lines) into.set(entry._id, { journalId: entry._id, accountingDate: entry.accountingDate, kind: expected, lines });
}

async function readManualJournals(ctx: OpeningReadCtx, orgId: Id<"organizations">): Promise<ManualJournals> {
  const db = openingDatabase(ctx);
  const found = new Map<Id<"journalEntries">, ManualJournal>();
  try {
    const events = await readBoundedDocuments(
      ctx,
      db.query("accountingEvents").withIndex("by_org_eventType_date", (q) => q.eq("orgId", orgId).eq("eventType", MANUAL_JOURNAL_EVENT)),
      MANUAL_EVENT_LIMIT,
    );
    if (events === "OVER_LIMIT") return { status: "OVER_LIMIT" };
    for (const event of events) {
      // An event only leads to a journal; `isManualJournal` (inside `admit`) is the proof, including that the journal points back at its event.
      const journal = event.journalEntryId ? await admitted(ctx, () => db.get(event.journalEntryId!)) : null;
      await admit(ctx, orgId, journal, "POSTED", found);
      if (!event.reversedByEventId) continue;
      const mirrorEventId = event.reversedByEventId;
      const mirrorEvent = await admitted(ctx, () => db.get(mirrorEventId));
      const mirror = mirrorEvent?.journalEntryId ? await admitted(ctx, () => db.get(mirrorEvent.journalEntryId!)) : null;
      await admit(ctx, orgId, mirror, "MIRROR", found);
    }
    // Legacy journals have no event to find them by; the shared source type is only how they are discovered, never the proof.
    const sourced = await readBoundedDocuments(
      ctx,
      db.query("journalEntries").withIndex("by_org_source", (q) => q.eq("orgId", orgId).eq("sourceType", MANUAL_JOURNAL_SOURCE)),
      MANUAL_LEGACY_SCAN_LIMIT,
    );
    if (sourced === "OVER_LIMIT") return { status: "OVER_LIMIT" };
    for (const entry of sourced) await admit(ctx, orgId, entry, "LEGACY", found);
  } catch (error) {
    if (error instanceof ReadHeadroomExhausted) return { status: "OVER_LIMIT" };
    throw error;
  }
  return { status: "OK", journals: [...found.values()], ids: new Set(found.keys()) };
}

// One load per transaction context and organization: the close checklist runs several readers in one function, and a
// manual journal is never posted between two readers of the same context.
const loads = new WeakMap<object, Map<string, Promise<ManualJournals>>>();

/** Every proven manual journal of the organization (any date), or OVER_LIMIT. */
export function loadManualJournals(ctx: OpeningReadCtx, orgId: Id<"organizations">): Promise<ManualJournals> {
  const perOrg = loads.get(ctx) ?? new Map<string, Promise<ManualJournals>>();
  loads.set(ctx, perOrg);
  const key = String(orgId);
  if (!perOrg.has(key)) perOrg.set(key, readManualJournals(ctx, orgId));
  return perOrg.get(key)!;
}

const signed = (side: "DEBIT" | "CREDIT", line: ManualLine): number =>
  side === "DEBIT" ? addBalanceMinor(line.debitMinor, -line.creditMinor) : addBalanceMinor(line.creditMinor, -line.debitMinor);

async function sideOf(ctx: OpeningReadCtx, orgId: Id<"organizations">, accounts: ReadonlySet<Id<"chartOfAccounts">>, sign: ManualSign): Promise<Map<Id<"chartOfAccounts">, "DEBIT" | "CREDIT">> {
  const sides = new Map<Id<"chartOfAccounts">, "DEBIT" | "CREDIT">();
  for (const accountId of accounts) {
    if (sign !== "ACCOUNT") sides.set(accountId, sign);
    else {
      const account = await admitted(ctx, () => openingDatabase(ctx).get(accountId));
      if (account && account.orgId === orgId) sides.set(accountId, account.normalBalance === "CREDIT" ? "CREDIT" : "DEBIT");
    }
  }
  return sides;
}

/**
 * What manual journals put on `accounts` at or before `cutoff` (all dates when undefined), per currency, in the reader's
 * normal-balance sign. A journal and its mirror both on or before the cutoff net to zero by summing; a journal before and
 * its mirror after the cutoff counts the journal only. `sign: "ACCOUNT"` takes each account's own normal side.
 */
export async function manualMinorByCurrency(
  ctx: OpeningReadCtx,
  orgId: Id<"organizations">,
  accounts: ReadonlySet<Id<"chartOfAccounts">>,
  sign: ManualSign,
  cutoff: number | undefined,
): Promise<Map<string, number> | "OVER_LIMIT"> {
  const loaded = await loadManualJournals(ctx, orgId);
  if (loaded.status === "OVER_LIMIT") return "OVER_LIMIT";
  const sides = await sideOf(ctx, orgId, accounts, sign).catch((error) => {
    if (error instanceof ReadHeadroomExhausted) return null;
    throw error;
  });
  if (!sides) return "OVER_LIMIT";
  const byCurrency = new Map<string, number>();
  for (const journal of loaded.journals) {
    if (cutoff !== undefined && journal.accountingDate > cutoff) continue;
    for (const line of journal.lines) {
      const side = sides.get(line.accountId);
      if (side) byCurrency.set(line.currency, addBalanceMinor(byCurrency.get(line.currency) ?? 0, signed(side, line)));
    }
  }
  return byCurrency;
}

/** Manual debits and credits on one account inside a period, per currency. */
export type ManualMovement = { accountId: Id<"chartOfAccounts">; currency: string; debitMinor: number; creditMinor: number };

/** Manual lines dated from `fromDate` to `toDate` (both inclusive) on `accountIds`, summed per account and currency. */
export async function manualMovementInPeriod(
  ctx: OpeningReadCtx,
  request: { orgId: Id<"organizations">; accountIds: ReadonlySet<Id<"chartOfAccounts">>; fromDate: number; toDate: number },
): Promise<ManualMovement[] | "OVER_LIMIT"> {
  const loaded = await loadManualJournals(ctx, request.orgId);
  if (loaded.status === "OVER_LIMIT") return "OVER_LIMIT";
  const totals = new Map<string, ManualMovement>();
  for (const journal of loaded.journals) {
    if (journal.accountingDate < request.fromDate || journal.accountingDate > request.toDate) continue;
    for (const line of journal.lines) {
      if (!request.accountIds.has(line.accountId)) continue;
      const key = `${line.accountId}|${line.currency}`;
      const row = totals.get(key) ?? { accountId: line.accountId, currency: line.currency, debitMinor: 0, creditMinor: 0 };
      row.debitMinor = addBalanceMinor(row.debitMinor, line.debitMinor);
      row.creditMinor = addBalanceMinor(row.creditMinor, line.creditMinor);
      totals.set(key, row);
    }
  }
  return [...totals.values()];
}

const SYSTEM_KEY_ACCOUNT_LIMIT = 20;

/** The control accounts the ten readers compare, by family, and the direction each family's balance is stated in. */
const CONTROL_FAMILIES: ReadonlyArray<{ family: string; keys: readonly SystemKey[]; sign: "ACCOUNT" | "CREDIT" }> = [
  { family: "accounts receivable", keys: [SYSTEM_KEYS.ACCOUNTS_RECEIVABLE_CUSTOMERS, SYSTEM_KEYS.ACCOUNTS_RECEIVABLE_FINANCE_COMPANIES], sign: "ACCOUNT" },
  { family: "vehicle inventory", keys: [SYSTEM_KEYS.VEHICLE_INVENTORY], sign: "ACCOUNT" },
  { family: "prepaid expenses", keys: [SYSTEM_KEYS.PREPAID_EXPENSES], sign: "ACCOUNT" },
  { family: "supplier payables", keys: [SYSTEM_KEYS.ACCOUNTS_PAYABLE_SUPPLIERS], sign: "ACCOUNT" },
  { family: "employee advances", keys: [SYSTEM_KEYS.EMPLOYEE_ADVANCES], sign: "ACCOUNT" },
  { family: "supplier recoverables", keys: [SYSTEM_KEYS.RECEIVABLE_FROM_SUPPLIERS], sign: "ACCOUNT" },
  { family: "partner capital", keys: [SYSTEM_KEYS.PARTNER_CAPITAL, SYSTEM_KEYS.PARTNER_DRAWINGS], sign: "CREDIT" },
  { family: "customer deposits", keys: [SYSTEM_KEYS.CUSTOMER_DEPOSITS_LIABILITY], sign: "ACCOUNT" },
  { family: "commission payable", keys: [SYSTEM_KEYS.COMMISSION_PAYABLE], sign: "ACCOUNT" },
];

/**
 * One close warning per control-account family and currency whose net manual movement inside the period is non-zero, whatever
 * the residual is. It reads the manual journals only, so it does not depend on any reader being available. A manual journal
 * set too large to read gives one fixed warning instead of a silent pass.
 */
export async function manualControlMovementWarnings(
  ctx: OpeningReadCtx,
  orgId: Id<"organizations">,
  period: { startDate: number; endDate: number },
): Promise<string[]> {
  const accounts = new Map<Id<"chartOfAccounts">, { family: string; sign: "ACCOUNT" | "CREDIT"; creditNormal: boolean }>();
  for (const { family, keys, sign } of CONTROL_FAMILIES) {
    for (const systemKey of keys) {
      // Every account of the key, not `.unique()`: a duplicate system-key account is a state `resolveSystemAccount` tolerates.
      const rows = await openingDatabase(ctx).query("chartOfAccounts").withIndex("by_org_systemKey", (q) => q.eq("orgId", orgId).eq("systemKey", systemKey)).take(SYSTEM_KEY_ACCOUNT_LIMIT + 1);
      if (rows.length > SYSTEM_KEY_ACCOUNT_LIMIT) return [MANUAL_JOURNAL_MOVEMENT_OVER_LIMIT_WARNING];
      for (const account of rows) if (account.orgId === orgId) accounts.set(account._id, { family, sign, creditNormal: account.normalBalance === "CREDIT" });
    }
  }
  const moved = await manualMovementInPeriod(ctx, { orgId, accountIds: new Set(accounts.keys()), fromDate: period.startDate, toDate: period.endDate });
  if (moved === "OVER_LIMIT") return [MANUAL_JOURNAL_MOVEMENT_OVER_LIMIT_WARNING];
  const net = new Map<string, { family: string; currency: string; minor: number }>();
  for (const row of moved) {
    const info = accounts.get(row.accountId)!;
    const credit = info.sign === "CREDIT" || info.creditNormal;
    const key = `${info.family}|${row.currency}`;
    const entry = net.get(key) ?? { family: info.family, currency: row.currency, minor: 0 };
    entry.minor = addBalanceMinor(entry.minor, credit ? row.creditMinor - row.debitMinor : row.debitMinor - row.creditMinor);
    net.set(key, entry);
  }
  return [...net.values()]
    .filter((entry) => entry.minor !== 0)
    .map((entry) => manualJournalMovementWarning(entry.family, entry.currency, fromMinorUnits(entry.minor, entry.currency).toFixed(scaleForCurrency(entry.currency))));
}

/**
 * The ledger side against the sub-ledger side, with the manual amount named. `isReconciled` follows the residual
 * (gl - sub - manual); with no manual journal every figure equals today's (residual = discrepancy).
 */
export function combineGlAndSubledger(
  glByCurrency: ReadonlyMap<string, number>,
  subByCurrency: ReadonlyMap<string, number>,
  manualByCurrency: ReadonlyMap<string, number> = new Map(),
): { currencies: string[]; byCurrency: Record<string, ReconciledCurrency>; isReconciled: boolean } {
  const currencies = [...new Set([...glByCurrency.keys(), ...subByCurrency.keys(), ...manualByCurrency.keys()])].sort((a, b) => a.localeCompare(b));
  const byCurrency = Object.fromEntries(currencies.map((currency) => {
    const glBalanceMinor = glByCurrency.get(currency) ?? 0;
    const subledgerBalanceMinor = subByCurrency.get(currency) ?? 0;
    const manualMinor = manualByCurrency.get(currency) ?? 0;
    const discrepancyMinor = addBalanceMinor(glBalanceMinor, -subledgerBalanceMinor);
    const residualMinor = addBalanceMinor(discrepancyMinor, -manualMinor);
    return [currency, { glBalanceMinor, subledgerBalanceMinor, discrepancyMinor, manualMinor, residualMinor, isReconciled: residualMinor === 0 }];
  }));
  return { currencies, byCurrency, isReconciled: currencies.every((currency) => byCurrency[currency].isReconciled) };
}

/** The same, reading the manual amount for `accounts` first. OVER_LIMIT when the manual journals cannot be read in full. */
export async function combineWithManual(
  ctx: OpeningReadCtx,
  request: { orgId: Id<"organizations">; accounts: ReadonlySet<Id<"chartOfAccounts">>; sign: ManualSign; cutoff: number | undefined },
  glByCurrency: ReadonlyMap<string, number>,
  subByCurrency: ReadonlyMap<string, number>,
): Promise<ReturnType<typeof combineGlAndSubledger> | "OVER_LIMIT"> {
  const manual = await manualMinorByCurrency(ctx, request.orgId, request.accounts, request.sign, request.cutoff);
  return manual === "OVER_LIMIT" ? "OVER_LIMIT" : combineGlAndSubledger(glByCurrency, subByCurrency, manual);
}

/** For readers run under `verifyOpeningRead`: past the bound it throws `ReadHeadroomExhausted`, which that wrapper turns into the reader's OVER_LIMIT result. */
export async function combineWithManualOrExhaust(
  ctx: OpeningReadCtx,
  request: { orgId: Id<"organizations">; accounts: ReadonlySet<Id<"chartOfAccounts">>; sign: ManualSign; cutoff: number | undefined },
  glByCurrency: ReadonlyMap<string, number>,
  subByCurrency: ReadonlyMap<string, number>,
): Promise<ReturnType<typeof combineGlAndSubledger>> {
  const combined = await combineWithManual(ctx, request, glByCurrency, subByCurrency);
  if (combined === "OVER_LIMIT") throw new ReadHeadroomExhausted();
  return combined;
}

/** For readers with no UNAVAILABLE state: when the manual journals cannot be read in full the manual amount stays unnamed, so the whole difference shows as the residual (never hidden). */
export async function combineWithManualOrUnnamed(
  ctx: OpeningReadCtx,
  request: { orgId: Id<"organizations">; accounts: ReadonlySet<Id<"chartOfAccounts">>; sign: ManualSign; cutoff: number | undefined },
  glByCurrency: ReadonlyMap<string, number>,
  subByCurrency: ReadonlyMap<string, number>,
): Promise<ReturnType<typeof combineGlAndSubledger>> {
  const combined = await combineWithManual(ctx, request, glByCurrency, subByCurrency);
  return combined === "OVER_LIMIT" ? combineGlAndSubledger(glByCurrency, subByCurrency) : combined;
}

import type { Doc, Id } from "../_generated/dataModel";
import { openingDatabase, type OpeningReadCtx } from "../utils/openingSourceIdentity";
import { MANUAL_JOURNAL_EVENT } from "../utils/manualJournalPayload";
import { addBalanceMinor, fromMinorUnits, scaleForCurrency } from "../utils/money";
import { MANUAL_JOURNAL_MOVEMENT_OVER_LIMIT_WARNING, manualJournalMovementWarning } from "../utils/closeWarnings";
import { warningControlAccounts } from "./manualJournalControlSets";
import { hasDocumentHeadroom, readBoundedDocuments, ReadHeadroomExhausted } from "./accountSnapshots";

/**
 * SCRUM-1057 PR 2, ADR D5 (reworked in part 3a): the amount manual journals put on a control account, named apart from the
 * sub-ledger difference. A reconciliation judges only what is left (`residualMinor = gl - sub - manual`); `discrepancyMinor`
 * keeps its meaning (gl - sub).
 *
 * Part 3a: the manual amount is no longer found by loading manual journals (150 events, 300 journals, 100 lines each).
 * The posting engine marks the lines of a manual journal (`manualJournal: true`) and writes the manual amount beside the
 * running totals of the balance-snapshot row, so a reader takes the manual amount from exactly the rows and lines it sums
 * for the ledger figure (`manualMark.ts`): nothing is read twice and no count of manual journals can make a reader
 * unavailable. What is left here: `isManualJournal`, the read-time PROOF that a journal is a manual journal (kept for a
 * future backfill; part 3a has none, so a legacy journal is never netted), and the close warning.
 *
 * Provenance is never the free-text source type alone. A journal is manual only when its own accounting event proves it:
 * a MANUAL_JOURNAL_POSTED event that points back at it, or a JOURNAL_REVERSAL whose original is such an event of the same
 * organization; or (legacy, before manual journals wrote an event) category MANUAL with no event at all.
 * Precedent: `classifyEntry` in cashFlowAssembly.ts (event first, legacy fallback on category MANUAL). Discarded from it:
 * the `originalEventType` payload fallback (a payload is data a writer chose, not proof) and the organization-blind
 * `isKnownEventType` family mapping.
 */
export type ManualKind = "POSTED" | "MIRROR" | "LEGACY";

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

/** The most marked lines the close warning reads for one period, across every control account (a period, never the lifetime). */
export const MANUAL_WARNING_LINE_LIMIT = 2_000;

/**
 * One close warning per control-account family and currency whose net manual movement inside the period is non-zero, whatever
 * the residual is. Which accounts are control accounts comes from `warningControlAccounts`, built from the same sets the readers
 * compare. The first read is one indexed probe for a marked line dated inside the period, BEFORE the control sets are read, so an
 * organization with no manual journal in the period pays one read and cannot be broken by the sets. A period with more than
 * `MANUAL_WARNING_LINE_LIMIT` marked control lines, or a control set too large or too damaged to read, gives one fixed warning
 * instead of a silent pass.
 */
export async function manualControlMovementWarnings(
  ctx: OpeningReadCtx,
  orgId: Id<"organizations">,
  period: { startDate: number; endDate: number },
): Promise<string[]> {
  const db = openingDatabase(ctx);
  const any = await db.query("journalLines")
    .withIndex("by_org_manual_date", (q) => q.eq("orgId", orgId).eq("manualJournal", true).gte("accountingDate", period.startDate).lte("accountingDate", period.endDate))
    .first();
  if (!any) return [];
  const controls = await warningControlAccounts(ctx, orgId, period.endDate);
  if (controls === "INCOMPLETE") return [MANUAL_JOURNAL_MOVEMENT_OVER_LIMIT_WARNING];
  const net = new Map<string, FamilyMovement>();
  let remaining = MANUAL_WARNING_LINE_LIMIT;
  for (const [accountId, info] of controls) {
    const lines = await readBoundedDocuments(
      ctx,
      db.query("journalLines").withIndex("by_org_account_manual_date", (q) =>
        q.eq("orgId", orgId).eq("accountId", accountId).eq("manualJournal", true).gte("accountingDate", period.startDate).lte("accountingDate", period.endDate)),
      remaining,
    );
    if (lines === "OVER_LIMIT") return [MANUAL_JOURNAL_MOVEMENT_OVER_LIMIT_WARNING];
    remaining -= lines.length;
    addMarkedLines(net, info, lines);
  }
  return [...net.values()]
    .filter((entry) => entry.minor !== 0)
    .map((entry) => manualJournalMovementWarning(entry.family, entry.currency, fromMinorUnits(entry.minor, entry.currency).toFixed(scaleForCurrency(entry.currency))));
}

type FamilyMovement = { family: string; currency: string; minor: number };

/** Adds the marked lines of one control account to the per-family, per-currency net, in the family's own direction. */
function addMarkedLines(
  net: Map<string, FamilyMovement>,
  info: { family: string; sign: "ACCOUNT" | "CREDIT" | "DEBIT"; creditNormal: boolean },
  lines: ReadonlyArray<Pick<Doc<"journalLines">, "currency" | "debitMinor" | "creditMinor">>,
): void {
  const credit = info.sign === "ACCOUNT" ? info.creditNormal : info.sign === "CREDIT";
  for (const line of lines) {
    const key = `${info.family}|${line.currency}`;
    const entry = net.get(key) ?? { family: info.family, currency: line.currency, minor: 0 };
    entry.minor = addBalanceMinor(entry.minor, credit ? line.creditMinor - line.debitMinor : line.debitMinor - line.creditMinor);
    net.set(key, entry);
  }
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

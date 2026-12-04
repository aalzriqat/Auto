import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";
import { resolveSystemAccount } from "../accounting/chartAccountsRead";
import { SYSTEM_KEYS } from "./defaultChart";
import type { OpeningSettlementBasis } from "./openingSettlementBasis";
import { openingDatabase, type OpeningReadCtx } from "./openingSourceIdentity";
import {
  OPENING_PAYABLE_INCREASE_EVENT, OPENING_PAYABLE_INCREASE_SOURCE, OPENING_PAYABLE_INCREASE_VERSION, openingPayableIncreaseKey,
  parseOpeningPayableIncreasePayload,
} from "./openingPayableIncreasePayload";

/**
 * SCRUM-1083: the ONE proof of "this opening supplier-payable row carries a verified increase", shared by the row's basis
 * reader (payments, lists, both reconciliations). PERMANENT: it reads stored events only and never the one-time item, so
 * it keeps working after the one-time door is removed.
 *
 * Fail closed, as the claim-correction proof is: no event of the type for the row is an increase of 0; one event that is
 * POSTED, names this payable, draft and row key, whose journal is POSTED, not reversed, dated with the event on or after
 * the opening date, and whose two lines equal the payload (Dr Retained Earnings, Cr the row's own opening control account)
 * is the increase; anything else (a second event, a non-POSTED event, a journal that differs) is `null`, which every
 * caller treats as UNAVAILABLE, never as 0.
 */
type Ctx = OpeningReadCtx | MutationCtx;
type AvailableBasis = Extract<OpeningSettlementBasis, { kind: "AVAILABLE" }>;

/** One event per row is the contract; `take(n)` gives no signal that more exist, so a read this long is a contradiction. */
const EVENTS_PER_ROW_BOUND = 2;
const LINES_BOUND = 10;

export interface PayableIncreaseInForce {
  /** What the row is raised by (0 when none). */
  increaseMinor: number;
  /** The date of the increase's journal (0 when none): it counts in an as-of rebuild only from that date. */
  accountingDate: number;
}

export const NO_PAYABLE_INCREASE: PayableIncreaseInForce = { increaseMinor: 0, accountingDate: 0 };

/** Every stored event of this type for one payable, bounded. */
export async function payableIncreaseEvents(ctx: Ctx, orgId: Id<"organizations">, payableId: string): Promise<Doc<"accountingEvents">[]> {
  return await openingDatabase(ctx).query("accountingEvents")
    .withIndex("by_org_event_source_version", (q) => q.eq("orgId", orgId).eq("eventType", OPENING_PAYABLE_INCREASE_EVENT)
      .eq("sourceType", OPENING_PAYABLE_INCREASE_SOURCE).eq("sourceId", payableId))
    .take(EVENTS_PER_ROW_BOUND + 1);
}

/** What the stored events prove for a payable row, or null when they cannot be proven. Only an OPENING row can carry one. */
export async function payableIncreaseInForce(
  ctx: Ctx, orgId: Id<"organizations">, payable: Doc<"vehicleSupplierPayables">, basis: AvailableBasis,
): Promise<PayableIncreaseInForce | null> {
  const payableId = String(payable._id);
  const events = await payableIncreaseEvents(ctx, orgId, payableId);
  if (events.length === 0) return NO_PAYABLE_INCREASE;
  if (events.length > 1 || payable.origin !== "OPENING") return null;
  const event = events[0];
  const payload = parseOpeningPayableIncreasePayload(event.payload);
  if (!payload || payload.payableId !== payableId || payload.openingDraftId !== String(basis.draftId) ||
      payload.openingRowKey !== basis.rowKey) return null;
  if (event.orgId !== orgId || event.status !== "POSTED" || event.eventType !== OPENING_PAYABLE_INCREASE_EVENT ||
      event.sourceType !== OPENING_PAYABLE_INCREASE_SOURCE || event.sourceId !== payableId ||
      event.eventVersion !== OPENING_PAYABLE_INCREASE_VERSION || event.idempotencyKey !== openingPayableIncreaseKey(payableId) ||
      event.currency.toUpperCase() !== basis.currency.toUpperCase() || event.accountingDate < basis.asOfDate ||
      event.journalEntryId === undefined) return null;
  const db = openingDatabase(ctx);
  const journal = await db.get(event.journalEntryId);
  if (!journal || journal.orgId !== orgId || journal.status !== "POSTED" || journal.reversedByJournalEntryId !== undefined ||
      journal.category !== "ADJUSTMENT" || journal.sourceType !== OPENING_PAYABLE_INCREASE_SOURCE || journal.sourceId !== payableId ||
      journal.accountingEventId !== event._id || journal.accountingDate !== event.accountingDate ||
      journal.currency?.toUpperCase() !== basis.currency.toUpperCase()) return null;
  const lines = await db.query("journalLines").withIndex("by_journal_entry", (q) => q.eq("journalEntryId", journal._id)).take(LINES_BOUND + 1);
  if (lines.length !== 2) return null;
  let retained: Id<"chartOfAccounts">;
  try { retained = await resolveSystemAccount(ctx, orgId, SYSTEM_KEYS.RETAINED_EARNINGS); } catch { return null; }
  const debit = lines.find((line) => line.accountId === retained && line.debitMinor === payload.increaseMinor && line.creditMinor === 0);
  const credit = lines.find((line) => line.accountId === basis.accountId && line.creditMinor === payload.increaseMinor && line.debitMinor === 0);
  if (!debit || !credit || debit._id === credit._id) return null;
  if (lines.some((line) => line.orgId !== orgId || line.currency.toUpperCase() !== basis.currency.toUpperCase() ||
      line.accountingDate !== event.accountingDate)) return null;
  return { increaseMinor: payload.increaseMinor, accountingDate: event.accountingDate };
}

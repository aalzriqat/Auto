import { ConvexError } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";
import { assertManualJournalsEnabled } from "../utils/manualJournalContainment";
import { MANUAL_JOURNAL_EVENT } from "../utils/manualJournalPayload";

/**
 * SCRUM-1057 D4: the engine-side rule for undoing a manual journal. A leaf of the posting engine's import closure: it
 * imports no door (the doors import it). `reverseAccountingEvent` calls `requireManualJournalReversal` beside the other
 * family refusals, so `accountingLedger.reverse`, the outbox's reversal rows and every domain hook are refused for a
 * manual journal unless the two-person reversal door (convex/manualJournalReversal.ts) is the caller.
 */
export const MANUAL_JOURNAL_REVERSAL_REFUSAL =
  "A manual journal can be reversed only through its approved reversal request. Nothing was reversed.";
export const MANUAL_JOURNAL_MIRROR_REFUSAL =
  "The mirror of a manual journal cannot be reversed. Post a new manual journal instead. Nothing was reversed.";
export const MANUAL_JOURNAL_STATEMENT_MATCH_REFUSAL =
  "Unmatch the bank statement lines before reversing this manual journal.";

/** The one idempotency key a request's mirror may post under: derived from the request id, never chosen by the caller. */
export function manualJournalReversalKey(requestId: string): string {
  return `manual_journal_reversal_${requestId}`;
}

/** The treasury rule (treasuryTransfer.ts requireTreasuryReversal): no line of the journal may be matched to a bank statement line. */
export async function requireNoStatementMatch(ctx: MutationCtx, journalEntryId: Id<"journalEntries">): Promise<void> {
  for await (const line of ctx.db.query("journalLines").withIndex("by_journal_entry", (q) => q.eq("journalEntryId", journalEntryId))) {
    const matched = await ctx.db.query("bankStatementLines")
      .withIndex("by_matched_journal_line", (q) => q.eq("matchedJournalLineId", line._id)).first();
    if (matched) throw new ConvexError(MANUAL_JOURNAL_STATEMENT_MATCH_REFUSAL);
  }
}

/**
 * The mirror of a manual journal is refused outright (Seat 2 B1). For an event of any other type: nothing. For a manual journal: only a stored PENDING request of the same organization,
 * for this event and journal, whose date and reason equal the call's, whose idempotency key is the one derived from the
 * request, and whose requester is not the actor; and never while a line of the journal is matched to a bank statement.
 */
export async function requireManualJournalReversal(
  ctx: MutationCtx,
  original: Doc<"accountingEvents"> & { journalEntryId: Id<"journalEntries"> },
  cmd: { reversalDate: number; reason: string; actorId: Id<"users">; idempotencyKey: string },
): Promise<void> {
  // SCRUM-1057 (Seat 2 B1): reversing the mirror would put the journal back with no second person. The mirror is a
  // JOURNAL_REVERSAL event pointing at the manual journal event; a mirror of any other family is reversible as before.
  if (original.eventType === "JOURNAL_REVERSAL" && original.reversalOfEventId) {
    const target = await ctx.db.get(original.reversalOfEventId);
    if (target && target.orgId === original.orgId && target.eventType === MANUAL_JOURNAL_EVENT) throw new ConvexError(MANUAL_JOURNAL_MIRROR_REFUSAL);
  }
  if (original.eventType !== MANUAL_JOURNAL_EVENT) return;
  // SCRUM-795/1057: the pilot switch holds for every caller of the engine, not only the public doors.
  assertManualJournalsEnabled();
  const pending = await ctx.db.query("manualJournalReversalRequests")
    .withIndex("by_org_event_status", (q) => q.eq("orgId", original.orgId).eq("eventId", original._id).eq("status", "PENDING"))
    .take(2);
  const request = pending.length === 1 ? pending[0] : null;
  if (!request || request.journalEntryId !== original.journalEntryId || request.reversalDate !== cmd.reversalDate ||
      request.reason !== cmd.reason || request.requestedBy === cmd.actorId || cmd.idempotencyKey !== manualJournalReversalKey(request._id)) {
    throw new ConvexError(MANUAL_JOURNAL_REVERSAL_REFUSAL);
  }
  await requireNoStatementMatch(ctx, original.journalEntryId);
}

/**
 * SCRUM-1057 (Seat 2 B2): the engine's internal reversal door accepts the derived key of a PENDING request, so a request can
 * be fulfilled without being approved. Dismissing it then would read DISMISSED beside a reversed journal. Refuses when a
 * reversal event of this event holds the request's derived key, or the original event is already REVERSED (by this request
 * or by any other, since a manual journal has only one reversal).
 */
export async function requireReversalNotAlreadyPosted(
  ctx: MutationCtx,
  request: { _id: Id<"manualJournalReversalRequests">; orgId: Id<"organizations">; eventId: Id<"accountingEvents"> },
): Promise<void> {
  const held = await ctx.db.query("accountingEvents")
    .withIndex("by_org_idempotency", (q) => q.eq("orgId", request.orgId).eq("idempotencyKey", manualJournalReversalKey(request._id))).unique();
  const original = await ctx.db.get(request.eventId);
  if ((held && held.eventType === "JOURNAL_REVERSAL" && held.reversalOfEventId === request.eventId) || original?.status === "REVERSED") {
    throw new ConvexError("This manual journal has already been reversed and the request cannot be dismissed.");
  }
}
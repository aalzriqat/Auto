import { ConvexError, v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx } from "./_generated/server";
import { query } from "./_generated/server";
import { mutation } from "./functions";
import { reverseAccountingEvent } from "./accounting/reversals";
import { manualJournalReversalKey, requireNoStatementMatch, requireReversalNotAlreadyPosted } from "./accounting/manualJournalReversalGuard";
import { requireManualJournalDoor } from "./utils/manualJournalDoorGuard";
import { MANUAL_JOURNAL_EVENT } from "./utils/manualJournalPayload";
import { auditLog } from "./utils/financialAuditWriter";
import { PERMISSIONS } from "./utils/permissions";
import { requireOwnedRow, requireTenantAuth } from "./utils/tenancy";

/**
 * SCRUM-1057 D4: the two-step reversal door for a posted manual journal.
 *
 *  - requestManualJournalReversal stores a PENDING request (one per journal) after proving the journal.
 *  - approveManualJournalReversal, a DIFFERENT finance person (hardcoded, not routed through allowSoDBypasses), posts the
 *    mirror through reverseAccountingEvent. The engine independently re-proves the stored request.
 *  - dismissManualJournalReversal drops a PENDING request.
 *
 * The handle is the JOURNAL id the register shows. The engine reverses the journal's accounting event, which the door
 * reads from the journal and proves (type, organization, link both ways, the draft that produced it). A journal
 * posted before manual journals wrote an event has no event to mirror and is refused with its own text (known limit).
 * A refusal throws (never catches): in Convex a caught failure would still commit what ran before it.
 */
const REASON_MAX = 500;
const KEY_MAX = 200;

type Journal = Doc<"journalEntries">;
type Request = Doc<"manualJournalReversalRequests">;

const requestResult = v.object({ requestId: v.id("manualJournalReversalRequests"), alreadyRequested: v.boolean() });
const approveResult = v.object({
  reversalEventId: v.id("accountingEvents"), reversalJournalEntryId: v.id("journalEntries"), alreadyReversed: v.boolean(),
});

function trimmed(value: string, max: number, message: string): string {
  const text = value.trim();
  if (!text || text.length > max) throw new ConvexError(message);
  return text;
}

/** The journal must be a live POSTED manual journal with a MANUAL_JOURNAL_POSTED event and the draft that produced it. */
async function proveManualJournal(ctx: MutationCtx, orgId: Id<"organizations">, journal: Journal) {
  const notManual = () => new ConvexError("Only a posted manual journal can be reversed here.");
  if (!journal.accountingEventId) {
    if (journal.category === "MANUAL") {
      throw new ConvexError("This manual journal was posted before manual journals recorded an accounting event, so it cannot be reversed here.");
    }
    throw notManual();
  }
  const event = await ctx.db.get(journal.accountingEventId);
  if (!event || event.orgId !== orgId || event.eventType !== MANUAL_JOURNAL_EVENT || event.journalEntryId !== journal._id) throw notManual();
  if (event.status === "REVERSED" || journal.status === "REVERSED") throw new ConvexError("This manual journal has already been reversed.");
  if (event.status !== "POSTED" || journal.status !== "POSTED") throw notManual();
  const draftId = ctx.db.normalizeId("manualJournalDrafts", event.sourceId);
  const draft = draftId ? await ctx.db.get(draftId) : null;
  if (!draft || draft.orgId !== orgId || draft.journalEntryId !== journal._id) throw notManual();
  return { event, draft };
}

export const requestManualJournalReversal = mutation({
  args: {
    orgId: v.id("organizations"),
    journalEntryId: v.id("journalEntries"),
    reversalDate: v.number(),
    reason: v.string(),
    idempotencyKey: v.string(),
  },
  returns: requestResult,
  handler: async (ctx, args) => {
    const { user, membership } = await requireTenantAuth(ctx, args.orgId, [PERMISSIONS.MANAGE_FINANCE]);
    await requireManualJournalDoor(ctx, args.orgId, membership);
    const reason = trimmed(args.reason, REASON_MAX, "A reason of 1 to 500 characters is required to reverse a manual journal.");
    const key = trimmed(args.idempotencyKey, KEY_MAX, "An idempotency key is required.");
    const journal = await requireOwnedRow(ctx, args.orgId, "journalEntries", args.journalEntryId, "Manual journal not found in this organization.");

    // A retry after a lost response is the same request: replay it. The same key with other content is refused.
    const held = await ctx.db.query("manualJournalReversalRequests")
      .withIndex("by_org_idempotency", (q) => q.eq("orgId", args.orgId).eq("idempotencyKey", key)).first();
    if (held) {
      if (held.journalEntryId !== journal._id || held.reversalDate !== args.reversalDate || held.reason !== reason || held.requestedBy !== user._id) {
        throw new ConvexError("Idempotency key reused with a different reversal request.");
      }
      // A dismissed request is no longer pending: replaying it as "already requested" would leave the caller waiting on nothing.
      if (held.status === "DISMISSED") throw new ConvexError("This reversal request was dismissed. Make a new request.");
      return { requestId: held._id, alreadyRequested: true };
    }

    const { event, draft } = await proveManualJournal(ctx, args.orgId, journal);
    if (!Number.isSafeInteger(args.reversalDate) || Number.isNaN(new Date(args.reversalDate).getTime())) {
      throw new ConvexError("Enter a valid reversal date.");
    }
    if (args.reversalDate < journal.accountingDate) {
      throw new ConvexError("The reversal date cannot be before the journal's accounting date.");
    }
    const pending = await ctx.db.query("manualJournalReversalRequests")
      .withIndex("by_org_event_status", (q) => q.eq("orgId", args.orgId).eq("eventId", event._id).eq("status", "PENDING")).first();
    if (pending) throw new ConvexError("A reversal of this manual journal is already waiting for approval.");
    await requireNoStatementMatch(ctx, journal._id);

    // H3 (SCRUM-1057 3a): the proven draft's own id, not the event's source-id spelling.
    const requestId = await ctx.db.insert("manualJournalReversalRequests", {
      orgId: args.orgId, journalEntryId: journal._id, eventId: event._id, draftId: draft._id, status: "PENDING",
      reversalDate: args.reversalDate, reason, idempotencyKey: key, requestedBy: user._id, requestedAt: Date.now(),
    });
    await auditLog(ctx, {
      orgId: args.orgId, actorId: user._id, actionType: "REQUEST_MANUAL_JOURNAL_REVERSAL", resourceType: "manualJournalReversalRequests",
      resourceId: requestId.toString(), description: `Requested reversal of manual journal ${journal.journalNumber}: ${reason}`,
      after: { journalEntryId: journal._id, reversalDate: args.reversalDate }, idempotencyKey: key,
    });
    return { requestId, alreadyRequested: false };
  },
});

export const approveManualJournalReversal = mutation({
  args: { orgId: v.id("organizations"), requestId: v.id("manualJournalReversalRequests") },
  returns: approveResult,
  handler: async (ctx, args) => {
    const { user, membership } = await requireTenantAuth(ctx, args.orgId, [PERMISSIONS.MANAGE_FINANCE]);
    await requireManualJournalDoor(ctx, args.orgId, membership);
    const request: Request = await requireOwnedRow(ctx, args.orgId, "manualJournalReversalRequests", args.requestId, "Reversal request not found in this organization.");
    // Hardcoded, like approveManualJournal: a manual journal is the unrestricted GL posting, so the second person cannot be waived.
    if (request.requestedBy === user._id) throw new ConvexError("Manual journal reversal reviewer cannot be the same as the requester.");
    // A second approval of a posted reversal returns the stored result and posts nothing.
    if (request.status === "APPROVED" && request.reversalEventId && request.reversalJournalEntryId) {
      return { reversalEventId: request.reversalEventId, reversalJournalEntryId: request.reversalJournalEntryId, alreadyReversed: true };
    }
    if (request.status !== "PENDING") throw new ConvexError("This reversal request has already been resolved.");

    // The engine re-proves the request (date, reason, key, requester, statement match) and applies the period rule to the date.
    const done = await reverseAccountingEvent(ctx, {
      orgId: args.orgId, originalEventId: request.eventId, reversalDate: request.reversalDate, reason: request.reason,
      actorId: user._id, idempotencyKey: manualJournalReversalKey(request._id),
    });
    const now = Date.now();
    await ctx.db.patch(request._id, {
      status: "APPROVED", decidedBy: user._id, decidedAt: now,
      reversalEventId: done.reversalEventId, reversalJournalEntryId: done.reversalJournalEntryId,
    });
    await ctx.db.patch(request.draftId, { reversalRequestId: request._id });
    await auditLog(ctx, {
      orgId: args.orgId, actorId: user._id, actionType: "REVERSE_MANUAL_JOURNAL", resourceType: "journalEntries",
      resourceId: done.reversalJournalEntryId.toString(), description: `Manual journal reversed: ${request.reason}`,
      before: { journalEntryId: request.journalEntryId }, after: { reversalEventId: done.reversalEventId, requestId: request._id, requestedBy: request.requestedBy },
    });
    return { ...done };
  },
});

export const dismissManualJournalReversal = mutation({
  args: { orgId: v.id("organizations"), requestId: v.id("manualJournalReversalRequests") },
  returns: v.null(),
  handler: async (ctx, args) => {
    const { user, membership } = await requireTenantAuth(ctx, args.orgId, [PERMISSIONS.MANAGE_FINANCE]);
    await requireManualJournalDoor(ctx, args.orgId, membership);
    const request = await requireOwnedRow(ctx, args.orgId, "manualJournalReversalRequests", args.requestId, "Reversal request not found in this organization.");
    if (request.status !== "PENDING") throw new ConvexError("This reversal request has already been resolved.");
    // The requester or any other authorised person may withdraw it; the journal stays posted. Not once the mirror is posted.
    await requireReversalNotAlreadyPosted(ctx, request);
    await ctx.db.patch(request._id, { status: "DISMISSED", decidedBy: user._id, decidedAt: Date.now() });
    await auditLog(ctx, {
      orgId: args.orgId, actorId: user._id, actionType: "DISMISS_MANUAL_JOURNAL_REVERSAL", resourceType: "manualJournalReversalRequests",
      resourceId: request._id.toString(), description: `Dismissed the request to reverse a manual journal: ${request.reason}`,
      after: { journalEntryId: request.journalEntryId },
    });
    return null;
  },
});

const pendingReversalRow = v.object({
  requestId: v.id("manualJournalReversalRequests"),
  journalEntryId: v.id("journalEntries"),
  journalNumber: v.string(),
  journalMemo: v.string(),
  accountingDate: v.number(),
  reversalDate: v.number(),
  reason: v.string(),
  requestedBy: v.id("users"),
  requesterName: v.string(),
  requestedAt: v.number(),
});

/** Scan cap and page cap for the pending list. Requests are never deleted, so the scan is bounded; a manual journal reversal is rare. */
const PENDING_SCAN_LIMIT = 500;
const PENDING_RETURN_LIMIT = 100;

/**
 * SCRUM-1057 PR 4a: the reversal requests waiting for a decision, so the approver can see them (the requester alone
 * learned the id from the request door). Read-only. Same guard as listPendingManualJournals (MANAGE_FINANCE through
 * requireTenantAuth). The by_org_event_status index cannot answer "all PENDING of an organization" (its prefix is the
 * event), so this reads by_org newest first, at most PENDING_SCAN_LIMIT rows, and returns at most PENDING_RETURN_LIMIT.
 * A request whose journal is missing or belongs to another organization is dropped, never served.
 */
export const listPendingManualJournalReversals = query({
  args: { orgId: v.id("organizations") },
  returns: v.array(pendingReversalRow),
  handler: async (ctx, args) => {
    await requireTenantAuth(ctx, args.orgId, [PERMISSIONS.MANAGE_FINANCE]);
    const rows = await ctx.db.query("manualJournalReversalRequests")
      .withIndex("by_org", (q) => q.eq("orgId", args.orgId)).order("desc").take(PENDING_SCAN_LIMIT);
    const pending = rows.filter((r) => r.status === "PENDING").slice(0, PENDING_RETURN_LIMIT);
    const out = [];
    for (const request of pending) {
      const journal = await ctx.db.get(request.journalEntryId);
      if (!journal || journal.orgId !== args.orgId) continue;
      const requester = await ctx.db.get(request.requestedBy);
      out.push({
        requestId: request._id,
        journalEntryId: journal._id,
        journalNumber: journal.journalNumber,
        journalMemo: journal.memo,
        accountingDate: journal.accountingDate,
        reversalDate: request.reversalDate,
        reason: request.reason,
        requestedBy: request.requestedBy,
        requesterName: requester?.name || requester?.email || "Unknown",
        requestedAt: request.requestedAt,
      });
    }
    return out;
  },
});

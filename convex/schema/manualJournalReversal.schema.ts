import { defineTable } from "convex/server";
import { v } from "convex/values";

/**
 * SCRUM-1057 D4: a pending request to reverse one posted manual journal. Stored as its own row (not a field on the
 * draft) so the posting engine can read it by the original event, a request can be dismissed and replaced, and every
 * decided request stays as proof of who asked and who approved. Rows are never deleted.
 */
export const manualJournalReversalTables = {
  manualJournalReversalRequests: defineTable({
    orgId: v.id("organizations"),
    // The posted journal and the accounting event that posted it (MANUAL_JOURNAL_POSTED); the engine reverses the event.
    journalEntryId: v.id("journalEntries"),
    eventId: v.id("accountingEvents"),
    draftId: v.id("manualJournalDrafts"),
    status: v.union(v.literal("PENDING"), v.literal("APPROVED"), v.literal("DISMISSED")),
    reversalDate: v.number(),
    reason: v.string(),
    idempotencyKey: v.string(),
    requestedBy: v.id("users"),
    requestedAt: v.number(),
    decidedBy: v.optional(v.id("users")),
    decidedAt: v.optional(v.number()),
    // Set on approval only: the mirror the engine posted.
    reversalEventId: v.optional(v.id("accountingEvents")),
    reversalJournalEntryId: v.optional(v.id("journalEntries")),
  })
    .index("by_org", ["orgId"])
    .index("by_org_event_status", ["orgId", "eventId", "status"])
    .index("by_org_idempotency", ["orgId", "idempotencyKey"]),
};
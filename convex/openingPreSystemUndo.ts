import { ConvexError, v } from "convex/values";
import type { Doc } from "./_generated/dataModel";
import { mutation } from "./functions";
import { postAccountingEvent } from "./accounting/postingEngine";
import { PRE_SYSTEM_SOURCE, PRE_SYSTEM_VERSION, preSystemBoundary, refusePreSystem, sameReviewedFigures } from "./accounting/preSystemRecognition";
import { PRE_SYSTEM_UNDO_EVENT, preSystemUndoKey } from "./accounting/preSystemUndo";
import { AppErrorCode } from "./utils/errors";
import { auditLog } from "./utils/financialAuditWriter";
import { PERMISSIONS } from "./utils/permissions";
import { checkPostingAllowed } from "./utils/postingPeriod";
import { PRE_SYSTEM_REASON_MAX } from "./utils/preSystemRecognitionProof";
import { requireOwnedRow, requireTenantAuth } from "./utils/tenancy";

/**
 * SCRUM-997 PR B: undo of an approved recognition, through the same two-person door. requestUndo (APPROVED -> UNDO_PENDING),
 * approveUndo (UNDO_PENDING -> UNDONE, a different person, posts the mirror journal at the opening date) and dismissUndo
 * (UNDO_PENDING -> APPROVED, posts nothing). The whole recognition is undone; there is no partial undo. A caught failure
 * would still COMMIT in Convex, so every refusal throws uncaught and the boundary only translates unexpected errors.
 */
type Row = Doc<"openingPreSystemRecognitions">;

/** The opening month must still accept postings at the opening date, or the mirror cannot be dated there. */
async function requireOpenPeriod(ctx: Parameters<typeof checkPostingAllowed>[0], row: Row): Promise<void> {
  if (!(await checkPostingAllowed(ctx, row.orgId, row.windowEnd)).ok) refusePreSystem(AppErrorCode.PRE_SYSTEM_PERIOD);
}

export const requestUndo = mutation({
  args: { orgId: v.id("organizations"), recognitionId: v.id("openingPreSystemRecognitions"), reason: v.string() },
  returns: v.object({ recognitionId: v.id("openingPreSystemRecognitions") }),
  handler: async (ctx, args) => preSystemBoundary(async () => {
    const auth = await requireTenantAuth(ctx, args.orgId, [PERMISSIONS.MANAGE_FINANCE]);
    const row = await requireOwnedRow(ctx, args.orgId, "openingPreSystemRecognitions", args.recognitionId);
    if (auth.membership.impersonationGrantId) refusePreSystem(AppErrorCode.PRE_SYSTEM_AUTHORITY);
    const reason = args.reason.trim();
    if (!reason || reason.length > PRE_SYSTEM_REASON_MAX) refusePreSystem(AppErrorCode.PRE_SYSTEM_REASON);
    // A retry after a lost response is the same request: replay it instead of refusing it as a second one.
    if (row.status === "UNDO_PENDING" && row.undoRequestedBy === auth.user._id && row.undoReason === reason) return { recognitionId: row._id };
    if (row.status !== "APPROVED") refusePreSystem(AppErrorCode.PRE_SYSTEM_UNDO_STATE);
    await requireOpenPeriod(ctx, row);
    await ctx.db.patch(row._id, { status: "UNDO_PENDING", undoReason: reason, undoRequestedBy: auth.user._id, undoRequestedAt: Date.now() });
    await auditLog(ctx, { orgId: args.orgId, actorId: auth.user._id, actionType: "REQUEST_PRE_SYSTEM_UNDO", resourceType: PRE_SYSTEM_SOURCE,
      resourceId: String(row._id), description: "Requested undoing the recognition of sales and cost of sales for the days before the system started",
      after: { salesMinor: row.salesMinor, costMinor: row.costMinor, reason } });
    return { recognitionId: row._id };
  }),
});

export const approveUndo = mutation({
  args: { orgId: v.id("organizations"), recognitionId: v.id("openingPreSystemRecognitions"), expectedSalesMinor: v.number(), expectedCostMinor: v.number(), expectedWindowStart: v.number(), expectedWindowEnd: v.number() },
  returns: v.object({ eventId: v.id("accountingEvents"), journalEntryId: v.id("journalEntries") }),
  handler: async (ctx, args) => preSystemBoundary(async () => {
    const auth = await requireTenantAuth(ctx, args.orgId, [PERMISSIONS.MANAGE_FINANCE]);
    const row = await requireOwnedRow(ctx, args.orgId, "openingPreSystemRecognitions", args.recognitionId);
    if (auth.membership.impersonationGrantId) refusePreSystem(AppErrorCode.PRE_SYSTEM_AUTHORITY);
    if (row.undoRequestedBy === auth.user._id) refusePreSystem(AppErrorCode.PRE_SYSTEM_SECOND_PERSON);
    // A second approval of a posted undo returns the stored result and posts nothing.
    if (row.status === "UNDONE" && row.undoEventId && row.undoJournalEntryId) return { eventId: row.undoEventId, journalEntryId: row.undoJournalEntryId };
    if (row.status !== "UNDO_PENDING") refusePreSystem(AppErrorCode.PRE_SYSTEM_STATE);
    if (!sameReviewedFigures(row, args)) refusePreSystem(AppErrorCode.PRE_SYSTEM_FIGURES_CHANGED);
    await requireOpenPeriod(ctx, row);
    const now = Date.now();
    const posted = await postAccountingEvent(ctx, {
      orgId: args.orgId, eventType: PRE_SYSTEM_UNDO_EVENT, sourceType: PRE_SYSTEM_SOURCE, sourceId: String(row._id), eventVersion: PRE_SYSTEM_VERSION,
      accountingDate: row.windowEnd, occurredAt: now, currency: row.currency,
      payload: { recognitionId: String(row._id), openingDraftId: String(row.openingDraftId), salesMinor: row.salesMinor, costMinor: row.costMinor },
      actorId: auth.user._id, idempotencyKey: preSystemUndoKey(String(row._id)),
    });
    if (!posted.eventId || !posted.journalEntryId) throw new ConvexError("The undo was not posted.");
    await ctx.db.patch(row._id, { status: "UNDONE", undoDecidedBy: auth.user._id, undoDecidedAt: now, undoEventId: posted.eventId, undoJournalEntryId: posted.journalEntryId });
    await auditLog(ctx, { orgId: args.orgId, actorId: auth.user._id, actionType: "APPROVE_PRE_SYSTEM_UNDO", resourceType: PRE_SYSTEM_SOURCE,
      resourceId: String(row._id), description: "Approved undoing the recognition of sales and cost of sales for the days before the system started",
      after: { salesMinor: row.salesMinor, costMinor: row.costMinor, eventId: posted.eventId, journalEntryId: posted.journalEntryId } });
    return { eventId: posted.eventId, journalEntryId: posted.journalEntryId };
  }),
});

export const dismissUndo = mutation({
  args: { orgId: v.id("organizations"), recognitionId: v.id("openingPreSystemRecognitions") },
  returns: v.null(),
  handler: async (ctx, args) => preSystemBoundary(async () => {
    const auth = await requireTenantAuth(ctx, args.orgId, [PERMISSIONS.MANAGE_FINANCE]);
    const row = await requireOwnedRow(ctx, args.orgId, "openingPreSystemRecognitions", args.recognitionId);
    if (auth.membership.impersonationGrantId) refusePreSystem(AppErrorCode.PRE_SYSTEM_AUTHORITY);
    if (row.status !== "UNDO_PENDING") refusePreSystem(AppErrorCode.PRE_SYSTEM_STATE);
    // Requester or any other authorised person may withdraw it; the recognition stays live and the undo fields are cleared.
    await ctx.db.patch(row._id, { status: "APPROVED", undoReason: undefined, undoRequestedBy: undefined, undoRequestedAt: undefined });
    await auditLog(ctx, { orgId: args.orgId, actorId: auth.user._id, actionType: "DISMISS_PRE_SYSTEM_UNDO", resourceType: PRE_SYSTEM_SOURCE,
      resourceId: String(row._id), description: "Dismissed a request to undo the recognition of sales and cost of sales for the days before the system started" });
    return null;
  }),
});

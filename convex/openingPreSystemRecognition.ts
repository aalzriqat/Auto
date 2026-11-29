import { ConvexError, v, type Infer } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import { query } from "./_generated/server";
import { mutation } from "./functions";
import { ensureSystemAccount } from "./accounting/chartAccountsProvision";
import { postAccountingEvent } from "./accounting/postingEngine";
import {
  blockingCode, loadPreSystemBasis, PRE_SYSTEM_EVENT, PRE_SYSTEM_SOURCE, PRE_SYSTEM_VERSION, preSystemBoundary, preSystemKey, refusePreSystem,
  sameRecognitionRequest, sameReviewedFigures, storedFigures, withinCeiling, type PreSystemBasis,
} from "./accounting/preSystemRecognition";
import { SYSTEM_KEYS } from "./utils/defaultChart";
import { AppErrorCode } from "./utils/errors";
import { auditLog } from "./utils/financialAuditWriter";
import { PERMISSIONS } from "./utils/permissions";
import { PRE_SYSTEM_COST_CODE, PRE_SYSTEM_NET_RESULT_CODE, PRE_SYSTEM_SALES_CODE } from "./utils/preSystemChart";
import { PRE_SYSTEM_READ_BOUND, PRE_SYSTEM_REASON_MAX, preSystemResult } from "./utils/preSystemRecognitionProof";
import { requireOwnedRow, requireTenantAuth } from "./utils/tenancy";

/** The readers see the same figures a statement shows, so they need the same two permissions. */
const STATEMENT_PERMISSIONS = [PERMISSIONS.VIEW_FINANCE, PERMISSIONS.VIEW_COST_PRICE];

/**
 * SCRUM-997: request, dismiss and approve recognising the sales and cost of sales of the days before the system started,
 * plus the readers the screen needs. Writers need finance management and never a support session; readers need what the
 * income statement needs for its cost rows. The undo pair lives in openingPreSystemUndo.ts. A caught failure would still
 * COMMIT in Convex, so every refusal throws uncaught and the boundary only translates unexpected errors.
 */
const statusValidator = v.union(v.literal("PENDING"), v.literal("APPROVED"), v.literal("DISMISSED"), v.literal("UNDO_PENDING"), v.literal("UNDONE"));
const viewValidator = v.object({
  recognitionId: v.id("openingPreSystemRecognitions"), status: statusValidator,
  salesMinor: v.union(v.number(), v.null()), costMinor: v.union(v.number(), v.null()), netResultMinor: v.union(v.number(), v.null()), windowStart: v.number(), windowEnd: v.number(), reason: v.string(), requestedByMe: v.boolean(), journalEntryId: v.union(v.id("journalEntries"), v.null()),
  undoRequestedByMe: v.boolean(), undoReason: v.union(v.string(), v.null()), undoJournalEntryId: v.union(v.id("journalEntries"), v.null()),
});
const previewValidator = v.object({
  available: v.boolean(), blockedReason: v.union(v.string(), v.null()), openingDate: v.union(v.number(), v.null()),
  windowStart: v.union(v.number(), v.null()), windowEnd: v.union(v.number(), v.null()),
  openingNetRetainedMinor: v.union(v.number(), v.null()), openingExpenseMinor: v.union(v.number(), v.null()),
  recognisedMarginMinor: v.union(v.number(), v.null()), remainingCeilingMinor: v.union(v.number(), v.null()), codeClash: v.boolean(), netResultCodeClash: v.boolean(),
});
export type PreSystemPreview = Infer<typeof previewValidator>;
export type PreSystemView = Infer<typeof viewValidator>;

function toView(row: Doc<"openingPreSystemRecognitions">, viewer: Id<"users">): PreSystemView {
  return { recognitionId: row._id, status: row.status, salesMinor: row.salesMinor ?? null, costMinor: row.costMinor ?? null,
    netResultMinor: row.netResultMinor ?? null, windowStart: row.windowStart,
    windowEnd: row.windowEnd, reason: row.reason, requestedByMe: row.requestedBy === viewer, journalEntryId: row.journalEntryId ?? null,
    undoRequestedByMe: row.undoRequestedBy === viewer, undoReason: row.undoReason ?? null, undoJournalEntryId: row.undoJournalEntryId ?? null };
}

function previewOf(basis: PreSystemBasis): PreSystemPreview {
  // A request is available when either shape could go ahead: a foreign 4191 account blocks only the net-only shape.
  const salesBlock = blockingCode(basis, "SALES_AND_COST");
  const netBlock = blockingCode(basis, "NET_ONLY");
  const blocked = (salesBlock && netBlock ? salesBlock : null) ?? (basis.remainingCeilingMinor <= 0 ? AppErrorCode.PRE_SYSTEM_CEILING : null);
  return { available: blocked === null, blockedReason: blocked, openingDate: basis.openingDate, windowStart: basis.windowStart, windowEnd: basis.windowEnd,
    openingNetRetainedMinor: basis.netRetainedMinor, openingExpenseMinor: basis.openingExpenseMinor, recognisedMarginMinor: basis.recognisedMarginMinor,
    remainingCeilingMinor: basis.remainingCeilingMinor, codeClash: basis.codeClash, netResultCodeClash: basis.netResultCodeClash };
}

export const requestRecognition = mutation({
  // Flat and optional so the sales-and-cost call keeps its shape: exactly one of sales-and-cost or netResultMinor is valid.
  args: { orgId: v.id("organizations"), salesMinor: v.optional(v.number()), costMinor: v.optional(v.number()), netResultMinor: v.optional(v.number()), reason: v.string() },
  returns: v.object({ recognitionId: v.id("openingPreSystemRecognitions") }),
  handler: async (ctx, args) => preSystemBoundary(async () => {
    const auth = await requireTenantAuth(ctx, args.orgId, [PERMISSIONS.MANAGE_FINANCE]);
    if (auth.membership.impersonationGrantId) refusePreSystem(AppErrorCode.PRE_SYSTEM_AUTHORITY);
    const reason = args.reason.trim();
    if (!reason || reason.length > PRE_SYSTEM_REASON_MAX) refusePreSystem(AppErrorCode.PRE_SYSTEM_REASON);
    const figures = { salesMinor: args.salesMinor, costMinor: args.costMinor, netResultMinor: args.netResultMinor };
    const result = preSystemResult(figures);
    if (result === null) refusePreSystem(AppErrorCode.PRE_SYSTEM_FIGURES);
    const loaded = await loadPreSystemBasis(ctx, args.orgId);
    if (!loaded.ok) refusePreSystem(loaded.code);
    const { basis } = loaded;
    // A retry after a lost response is the same request: replay it instead of refusing it as a second pending request.
    const pending = await ctx.db.query("openingPreSystemRecognitions").withIndex("by_org_status", (q) => q.eq("orgId", args.orgId).eq("status", "PENDING")).take(PRE_SYSTEM_READ_BOUND);
    const same = pending.find((row) => sameRecognitionRequest(row, auth.user._id, basis.draft._id, figures, reason));
    if (same) return { recognitionId: same._id };
    const blocked = blockingCode(basis, result.mode);
    if (blocked) refusePreSystem(blocked);
    if (!withinCeiling(basis, result.marginMinor)) refusePreSystem(AppErrorCode.PRE_SYSTEM_CEILING);
    const recognitionId = await ctx.db.insert("openingPreSystemRecognitions", {
      orgId: args.orgId, openingDraftId: basis.draft._id, status: "PENDING", ...figures, currency: basis.currency,
      windowStart: basis.windowStart, windowEnd: basis.windowEnd, reason, requestedBy: auth.user._id, requestedAt: Date.now(),
    });
    await auditLog(ctx, { orgId: args.orgId, actorId: auth.user._id, actionType: "REQUEST_PRE_SYSTEM_RECOGNITION",
      resourceType: PRE_SYSTEM_SOURCE, resourceId: String(recognitionId),
      description: "Requested recognising sales and cost of sales for the days before the system started",
      after: { ...figures, windowStart: basis.windowStart, windowEnd: basis.windowEnd, reason } });
    return { recognitionId };
  }),
});

export const dismissRecognition = mutation({
  args: { orgId: v.id("organizations"), recognitionId: v.id("openingPreSystemRecognitions") },
  returns: v.null(),
  handler: async (ctx, args) => preSystemBoundary(async () => {
    const auth = await requireTenantAuth(ctx, args.orgId, [PERMISSIONS.MANAGE_FINANCE]);
    const row = await requireOwnedRow(ctx, args.orgId, "openingPreSystemRecognitions", args.recognitionId);
    if (auth.membership.impersonationGrantId) refusePreSystem(AppErrorCode.PRE_SYSTEM_AUTHORITY);
    if (row.status !== "PENDING") refusePreSystem(AppErrorCode.PRE_SYSTEM_STATE);
    // Requester or any other authorised person may withdraw it.
    await ctx.db.patch(row._id, { status: "DISMISSED", decidedBy: auth.user._id, decidedAt: Date.now() });
    await auditLog(ctx, { orgId: args.orgId, actorId: auth.user._id, actionType: "DISMISS_PRE_SYSTEM_RECOGNITION",
      resourceType: PRE_SYSTEM_SOURCE, resourceId: String(row._id),
      description: "Dismissed a request to recognise sales and cost of sales for the days before the system started" });
    return null;
  }),
});

/**
 * Public since PR B. The approver is the authenticated session: finance management, never a support session, never the
 * requester. The caller sends the figures and window it reviewed; everything else is re-derived from the stored request,
 * the opening entry and the ledger, and the posting engine proves it again. One approval path: nothing else posts this event.
 */
export const approveRecognition = mutation({
  args: {
    orgId: v.id("organizations"), recognitionId: v.id("openingPreSystemRecognitions"),
    expectedSalesMinor: v.optional(v.number()), expectedCostMinor: v.optional(v.number()), expectedNetResultMinor: v.optional(v.number()), expectedWindowStart: v.number(), expectedWindowEnd: v.number(),
  },
  returns: v.object({ eventId: v.id("accountingEvents"), journalEntryId: v.id("journalEntries") }),
  handler: async (ctx, args) => preSystemBoundary(async () => {
    const auth = await requireTenantAuth(ctx, args.orgId, [PERMISSIONS.MANAGE_FINANCE]);
    const row = await requireOwnedRow(ctx, args.orgId, "openingPreSystemRecognitions", args.recognitionId);
    if (auth.membership.impersonationGrantId) refusePreSystem(AppErrorCode.PRE_SYSTEM_AUTHORITY);
    if (row.requestedBy === auth.user._id) refusePreSystem(AppErrorCode.PRE_SYSTEM_SECOND_PERSON);
    // A second approval of a posted request returns the stored result and posts nothing.
    if (row.eventId && row.journalEntryId && ["APPROVED", "UNDO_PENDING", "UNDONE"].includes(row.status)) return { eventId: row.eventId, journalEntryId: row.journalEntryId };
    if (row.status !== "PENDING") refusePreSystem(AppErrorCode.PRE_SYSTEM_STATE);
    if (!sameReviewedFigures(row, args)) refusePreSystem(AppErrorCode.PRE_SYSTEM_FIGURES_CHANGED);
    const loaded = await loadPreSystemBasis(ctx, args.orgId, row._id);
    if (!loaded.ok) refusePreSystem(loaded.code);
    const { basis } = loaded;
    if (basis.draft._id !== row.openingDraftId) refusePreSystem(AppErrorCode.PRE_SYSTEM_NO_OPENING);
    const result = preSystemResult(row);
    if (result === null) refusePreSystem(AppErrorCode.PRE_SYSTEM_FIGURES);
    const blocked = blockingCode(basis, result.mode);
    if (blocked) refusePreSystem(blocked);
    if (basis.windowStart !== row.windowStart || basis.windowEnd !== row.windowEnd) refusePreSystem(AppErrorCode.PRE_SYSTEM_FIGURES_CHANGED);
    if (!withinCeiling(basis, result.marginMinor)) refusePreSystem(AppErrorCode.PRE_SYSTEM_CEILING);
    if (result.mode === "NET_ONLY") {
      await ensureSystemAccount(ctx, args.orgId, auth.user._id, SYSTEM_KEYS.PRE_SYSTEM_NET_RESULT, PRE_SYSTEM_NET_RESULT_CODE);
    } else {
      await ensureSystemAccount(ctx, args.orgId, auth.user._id, SYSTEM_KEYS.PRE_SYSTEM_SALES, PRE_SYSTEM_SALES_CODE);
      await ensureSystemAccount(ctx, args.orgId, auth.user._id, SYSTEM_KEYS.PRE_SYSTEM_COST_OF_SALES, PRE_SYSTEM_COST_CODE);
    }
    const now = Date.now();
    const posted = await postAccountingEvent(ctx, {
      orgId: args.orgId, eventType: PRE_SYSTEM_EVENT, sourceType: PRE_SYSTEM_SOURCE, sourceId: String(row._id), eventVersion: PRE_SYSTEM_VERSION,
      accountingDate: basis.openingDate, occurredAt: now, currency: basis.currency,
      payload: { recognitionId: String(row._id), openingDraftId: String(row.openingDraftId), ...storedFigures(row) },
      actorId: auth.user._id, idempotencyKey: preSystemKey(String(row._id)),
    });
    if (!posted.eventId || !posted.journalEntryId) throw new ConvexError("The recognition was not posted.");
    await ctx.db.patch(row._id, { status: "APPROVED", decidedBy: auth.user._id, decidedAt: now, eventId: posted.eventId, journalEntryId: posted.journalEntryId });
    await auditLog(ctx, { orgId: args.orgId, actorId: auth.user._id, actionType: "APPROVE_PRE_SYSTEM_RECOGNITION",
      resourceType: PRE_SYSTEM_SOURCE, resourceId: String(row._id),
      description: "Approved recognising sales and cost of sales for the days before the system started",
      after: { ...storedFigures(row), eventId: posted.eventId, journalEntryId: posted.journalEntryId } });
    return { eventId: posted.eventId, journalEntryId: posted.journalEntryId };
  }),
});
/** What a request could recognise today: the opening's own figures, the server-fixed window and the ceiling. */
export const previewRecognition = query({
  args: { orgId: v.id("organizations") },
  returns: previewValidator,
  handler: async (ctx, args) => {
    await requireTenantAuth(ctx, args.orgId, STATEMENT_PERMISSIONS);
    const loaded = await loadPreSystemBasis(ctx, args.orgId);
    if (!loaded.ok) {
      return { available: false, blockedReason: loaded.code, openingDate: null, windowStart: null, windowEnd: null, openingNetRetainedMinor: null,
        openingExpenseMinor: null, recognisedMarginMinor: null, remainingCeilingMinor: null, codeClash: false, netResultCodeClash: false };
    }
    return previewOf(loaded.basis);
  },
});

export const recognitionStatus = query({
  args: { orgId: v.id("organizations") },
  returns: v.object({ pending: v.union(viewValidator, v.null()), recognised: v.array(viewValidator) }),
  handler: async (ctx, args) => {
    const auth = await requireTenantAuth(ctx, args.orgId, STATEMENT_PERMISSIONS);
    const read = (status: Doc<"openingPreSystemRecognitions">["status"]) => ctx.db.query("openingPreSystemRecognitions")
      .withIndex("by_org_status", (q) => q.eq("orgId", args.orgId).eq("status", status)).take(PRE_SYSTEM_READ_BOUND);
    const [pending, approved, undoing, undone] = await Promise.all([read("PENDING"), read("APPROVED"), read("UNDO_PENDING"), read("UNDONE")]);
    const [first] = pending;
    return { pending: first ? toView(first, auth.user._id) : null, recognised: [...approved, ...undoing, ...undone].map((row) => toView(row, auth.user._id)) };
  },
});

import { ConvexError, v, type Infer } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import { query } from "./_generated/server";
import { internalMutation, mutation } from "./functions";
import { ensureSystemAccount } from "./accounting/chartAccountsProvision";
import { postAccountingEvent } from "./accounting/postingEngine";
import {
  blockingCode, loadPreSystemBasis, PRE_SYSTEM_EVENT, PRE_SYSTEM_SOURCE, PRE_SYSTEM_VERSION, preSystemKey, refusePreSystem, sameRecognitionRequest,
  withinCeiling, type PreSystemBasis,
} from "./accounting/preSystemRecognition";
import { SYSTEM_KEYS } from "./utils/defaultChart";
import { AppErrorCode } from "./utils/errors";
import { auditLog } from "./utils/financialAuditWriter";
import { isSystemOwnerRole, PERMISSIONS } from "./utils/permissions";
import { PRE_SYSTEM_COST_CODE, PRE_SYSTEM_SALES_CODE } from "./utils/preSystemChart";
import { PRE_SYSTEM_READ_BOUND, PRE_SYSTEM_REASON_MAX, validPreSystemMargin } from "./utils/preSystemRecognitionProof";
import { requireOwnedRow, requireTenantAuth } from "./utils/tenancy";

/** The readers see the same figures a statement shows, so they need the same two permissions. */
const STATEMENT_PERMISSIONS = [PERMISSIONS.VIEW_FINANCE, PERMISSIONS.VIEW_COST_PRICE];

/**
 * SCRUM-997 (PR A, backend only): request, dismiss and approve recognising the sales and cost of sales of the days before
 * the system started, plus the readers the screen will need. Writers need finance management; readers need what the
 * income statement needs for its cost rows. Approval is INTERNAL in this PR (clients cannot call it); PR B makes it public
 * together with the undo pair. A caught failure would still COMMIT in Convex, so every refusal throws uncaught and the
 * boundary below only translates unexpected errors.
 */
const statusValidator = v.union(v.literal("PENDING"), v.literal("APPROVED"), v.literal("DISMISSED"), v.literal("UNDO_PENDING"), v.literal("UNDONE"));
const viewValidator = v.object({
  recognitionId: v.id("openingPreSystemRecognitions"), status: statusValidator, salesMinor: v.number(), costMinor: v.number(),
  windowStart: v.number(), windowEnd: v.number(), reason: v.string(), requestedByMe: v.boolean(), journalEntryId: v.union(v.id("journalEntries"), v.null()),
});
const previewValidator = v.object({
  available: v.boolean(), blockedReason: v.union(v.string(), v.null()), openingDate: v.union(v.number(), v.null()),
  windowStart: v.union(v.number(), v.null()), windowEnd: v.union(v.number(), v.null()),
  openingNetRetainedMinor: v.union(v.number(), v.null()), openingExpenseMinor: v.union(v.number(), v.null()),
  recognisedMarginMinor: v.union(v.number(), v.null()), remainingCeilingMinor: v.union(v.number(), v.null()), codeClash: v.boolean(),
});
export type PreSystemPreview = Infer<typeof previewValidator>;
export type PreSystemView = Infer<typeof viewValidator>;

/** Domain refusals stay coded; anything else is logged and returned as one generic refusal, never as a caught partial write. */
async function boundary<T>(operation: () => Promise<T>): Promise<T> {
  try { return await operation(); }
  catch (error) {
    if (error instanceof ConvexError) throw error;
    console.error("Pre-system recognition failed", error);
    return refusePreSystem(AppErrorCode.PRE_SYSTEM_UNAVAILABLE);
  }
}

function toView(row: Doc<"openingPreSystemRecognitions">, viewer: Id<"users">): PreSystemView {
  return { recognitionId: row._id, status: row.status, salesMinor: row.salesMinor, costMinor: row.costMinor, windowStart: row.windowStart,
    windowEnd: row.windowEnd, reason: row.reason, requestedByMe: row.requestedBy === viewer, journalEntryId: row.journalEntryId ?? null };
}

function previewOf(basis: PreSystemBasis): PreSystemPreview {
  const blocked = blockingCode(basis) ?? (basis.remainingCeilingMinor <= 0 ? AppErrorCode.PRE_SYSTEM_CEILING : null);
  return { available: blocked === null, blockedReason: blocked, openingDate: basis.openingDate, windowStart: basis.windowStart, windowEnd: basis.windowEnd,
    openingNetRetainedMinor: basis.netRetainedMinor, openingExpenseMinor: basis.openingExpenseMinor, recognisedMarginMinor: basis.recognisedMarginMinor,
    remainingCeilingMinor: basis.remainingCeilingMinor, codeClash: basis.codeClash };
}

export const requestRecognition = mutation({
  args: { orgId: v.id("organizations"), salesMinor: v.number(), costMinor: v.number(), reason: v.string() },
  returns: v.object({ recognitionId: v.id("openingPreSystemRecognitions") }),
  handler: async (ctx, args) => boundary(async () => {
    const auth = await requireTenantAuth(ctx, args.orgId, [PERMISSIONS.MANAGE_FINANCE]);
    if (auth.membership.impersonationGrantId) refusePreSystem(AppErrorCode.PRE_SYSTEM_AUTHORITY);
    const reason = args.reason.trim();
    if (!reason || reason.length > PRE_SYSTEM_REASON_MAX) refusePreSystem(AppErrorCode.PRE_SYSTEM_REASON);
    const margin = validPreSystemMargin(args.salesMinor, args.costMinor);
    if (margin === null) refusePreSystem(AppErrorCode.PRE_SYSTEM_FIGURES);
    const loaded = await loadPreSystemBasis(ctx, args.orgId);
    if (!loaded.ok) refusePreSystem(loaded.code);
    const { basis } = loaded;
    // A retry after a lost response is the same request: replay it instead of refusing it as a second pending request.
    const pending = await ctx.db.query("openingPreSystemRecognitions").withIndex("by_org_status", (q) => q.eq("orgId", args.orgId).eq("status", "PENDING")).take(PRE_SYSTEM_READ_BOUND);
    const same = pending.find((row) => sameRecognitionRequest(row, auth.user._id, basis.draft._id, args.salesMinor, args.costMinor, reason));
    if (same) return { recognitionId: same._id };
    const blocked = blockingCode(basis);
    if (blocked) refusePreSystem(blocked);
    if (!withinCeiling(basis, margin)) refusePreSystem(AppErrorCode.PRE_SYSTEM_CEILING);
    const recognitionId = await ctx.db.insert("openingPreSystemRecognitions", {
      orgId: args.orgId, openingDraftId: basis.draft._id, status: "PENDING", salesMinor: args.salesMinor, costMinor: args.costMinor, currency: basis.currency,
      windowStart: basis.windowStart, windowEnd: basis.windowEnd, reason, requestedBy: auth.user._id, requestedAt: Date.now(),
    });
    await auditLog(ctx, { orgId: args.orgId, actorId: auth.user._id, actionType: "REQUEST_PRE_SYSTEM_RECOGNITION",
      resourceType: PRE_SYSTEM_SOURCE, resourceId: String(recognitionId),
      description: "Requested recognising sales and cost of sales for the days before the system started",
      after: { salesMinor: args.salesMinor, costMinor: args.costMinor, windowStart: basis.windowStart, windowEnd: basis.windowEnd, reason } });
    return { recognitionId };
  }),
});

export const dismissRecognition = mutation({
  args: { orgId: v.id("organizations"), recognitionId: v.id("openingPreSystemRecognitions") },
  returns: v.null(),
  handler: async (ctx, args) => boundary(async () => {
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
 * INTERNAL in this PR. A client cannot call it, so the approver is carried as an argument by the one trusted caller
 * and is re-proved here against the stored membership: finance management, not a support session, not the requester.
 */
export const approveRecognition = internalMutation({
  args: {
    orgId: v.id("organizations"), recognitionId: v.id("openingPreSystemRecognitions"), actorId: v.id("users"),
    expectedSalesMinor: v.number(), expectedCostMinor: v.number(), expectedWindowStart: v.number(), expectedWindowEnd: v.number(),
  },
  returns: v.object({ eventId: v.id("accountingEvents"), journalEntryId: v.id("journalEntries") }),
  handler: async (ctx, args) => boundary(async () => {
    const row = await requireOwnedRow(ctx, args.orgId, "openingPreSystemRecognitions", args.recognitionId);
    // A second approval of a posted request returns the stored result and posts nothing.
    if (row.status === "APPROVED" && row.eventId && row.journalEntryId) return { eventId: row.eventId, journalEntryId: row.journalEntryId };
    if (row.status !== "PENDING") refusePreSystem(AppErrorCode.PRE_SYSTEM_STATE);
    const membership = await ctx.db.query("memberships").withIndex("by_org_user", (q) => q.eq("orgId", args.orgId).eq("userId", args.actorId)).unique();
    const role = membership ? await ctx.db.get(membership.roleId) : null;
    if (!membership || !role || membership.offboardingStatus || membership.impersonationGrantId ||
        !(isSystemOwnerRole(role) || role.permissions.includes(PERMISSIONS.MANAGE_FINANCE))) refusePreSystem(AppErrorCode.PRE_SYSTEM_AUTHORITY);
    if (row.requestedBy === args.actorId) refusePreSystem(AppErrorCode.PRE_SYSTEM_SECOND_PERSON);
    if (args.expectedSalesMinor !== row.salesMinor || args.expectedCostMinor !== row.costMinor ||
        args.expectedWindowStart !== row.windowStart || args.expectedWindowEnd !== row.windowEnd) refusePreSystem(AppErrorCode.PRE_SYSTEM_FIGURES_CHANGED);
    const loaded = await loadPreSystemBasis(ctx, args.orgId, row._id);
    if (!loaded.ok) refusePreSystem(loaded.code);
    const { basis } = loaded;
    if (basis.draft._id !== row.openingDraftId) refusePreSystem(AppErrorCode.PRE_SYSTEM_NO_OPENING);
    const margin = validPreSystemMargin(row.salesMinor, row.costMinor);
    if (margin === null) refusePreSystem(AppErrorCode.PRE_SYSTEM_FIGURES);
    const blocked = blockingCode(basis);
    if (blocked) refusePreSystem(blocked);
    if (basis.windowStart !== row.windowStart || basis.windowEnd !== row.windowEnd) refusePreSystem(AppErrorCode.PRE_SYSTEM_FIGURES_CHANGED);
    if (!withinCeiling(basis, margin)) refusePreSystem(AppErrorCode.PRE_SYSTEM_CEILING);
    await ensureSystemAccount(ctx, args.orgId, args.actorId, SYSTEM_KEYS.PRE_SYSTEM_SALES, PRE_SYSTEM_SALES_CODE);
    await ensureSystemAccount(ctx, args.orgId, args.actorId, SYSTEM_KEYS.PRE_SYSTEM_COST_OF_SALES, PRE_SYSTEM_COST_CODE);
    const now = Date.now();
    const posted = await postAccountingEvent(ctx, {
      orgId: args.orgId, eventType: PRE_SYSTEM_EVENT, sourceType: PRE_SYSTEM_SOURCE, sourceId: String(row._id), eventVersion: PRE_SYSTEM_VERSION,
      accountingDate: basis.openingDate, occurredAt: now, currency: basis.currency,
      payload: { recognitionId: String(row._id), openingDraftId: String(row.openingDraftId), salesMinor: row.salesMinor, costMinor: row.costMinor },
      actorId: args.actorId, idempotencyKey: preSystemKey(String(row._id)),
    });
    if (!posted.eventId || !posted.journalEntryId) throw new ConvexError("The recognition was not posted.");
    await ctx.db.patch(row._id, { status: "APPROVED", decidedBy: args.actorId, decidedAt: now, eventId: posted.eventId, journalEntryId: posted.journalEntryId });
    await auditLog(ctx, { orgId: args.orgId, actorId: args.actorId, actionType: "APPROVE_PRE_SYSTEM_RECOGNITION",
      resourceType: PRE_SYSTEM_SOURCE, resourceId: String(row._id),
      description: "Approved recognising sales and cost of sales for the days before the system started",
      after: { salesMinor: row.salesMinor, costMinor: row.costMinor, eventId: posted.eventId, journalEntryId: posted.journalEntryId } });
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
        openingExpenseMinor: null, recognisedMarginMinor: null, remainingCeilingMinor: null, codeClash: false };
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
    const [pending, approved, undoing] = await Promise.all([read("PENDING"), read("APPROVED"), read("UNDO_PENDING")]);
    const [first] = pending;
    return { pending: first ? toView(first, auth.user._id) : null, recognised: [...approved, ...undoing].map((row) => toView(row, auth.user._id)) };
  },
});

import { ConvexError, v, type Infer } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import { query } from "./_generated/server";
import { mutation } from "./functions";
import {
  blockingCode, EXPENSE_PREPAID_EVENT, EXPENSE_PREPAID_SOURCE, EXPENSE_PREPAID_VERSION, expensePrepaidKey, loadCorrectionBasis, refuseExpensePrepaid,
  sameCorrectionRequest, type CorrectionBasis, type ExpensePrepaidCode,
} from "./accounting/openingExpenseCorrection";
import { postAccountingEvent } from "./accounting/postingEngine";
import { SYSTEM_KEYS } from "./utils/defaultChart";
import { AppErrorCode } from "./utils/errors";
import { auditLog } from "./utils/financialAuditWriter";
import { activeSystemAccount, EXPENSE_PREPAID_READ_BOUND, expensePrepaidRowKey, monthlyShares, validExpensePrepaidFigures } from "./utils/openingExpenseCorrectionProof";
import { assertOrgEconomicallyActive } from "./utils/orgLifecycle";
import { PERMISSIONS } from "./utils/permissions";
import { requireOwnedRow, requireTenantAuth } from "./utils/tenancy";
import { requirePlanFeature } from "./utils/subscriptionFeatures";

/** The readers see the same figures a statement shows, so they need the same two permissions. */
const STATEMENT_PERMISSIONS = [PERMISSIONS.VIEW_FINANCE, PERMISSIONS.VIEW_COST_PRICE];

/**
 * SCRUM-1054: move an amount the owner attests sits inside the posted opening entry's debit to one expense account into
 * Prepaid Expenses (1450), and spread it over its months. Request, dismiss and approve are public and session-authenticated:
 * the actor is the signed-in user, never an argument. A caught failure would still COMMIT in Convex, so every refusal throws
 * uncaught and the boundary below only translates unexpected errors.
 */
const statusValidator = v.union(v.literal("PENDING"), v.literal("APPROVED"), v.literal("DISMISSED"));
const viewValidator = v.object({
  correctionId: v.id("openingExpensePrepaidCorrections"), status: statusValidator, title: v.string(), amountMinor: v.number(), expenseSystemKey: v.string(),
  termMonths: v.number(), startYearMonth: v.string(), requestedByMe: v.boolean(), journalEntryId: v.union(v.id("journalEntries"), v.null()),
  scheduleId: v.union(v.id("prepaidExpenseSchedules"), v.null()),
});
const previewValidator = v.object({
  available: v.boolean(), blockedReason: v.union(v.string(), v.null()), openingDate: v.union(v.number(), v.null()), startYearMonth: v.union(v.string(), v.null()),
  expenseAccountCode: v.union(v.string(), v.null()), openingDebitMinor: v.union(v.number(), v.null()), approvedMinor: v.union(v.number(), v.null()),
  remainingCeilingMinor: v.union(v.number(), v.null()),
  journalLines: v.array(v.object({ accountCode: v.string(), debitMinor: v.number(), creditMinor: v.number() })), monthlyAmountsMinor: v.array(v.number()),
});
export type ExpensePrepaidPreview = Infer<typeof previewValidator>;
export type ExpensePrepaidView = Infer<typeof viewValidator>;

/** Domain refusals stay coded; anything else is logged and returned as one generic refusal, never as a caught partial write. */
async function boundary<T>(operation: () => Promise<T>): Promise<T> {
  try { return await operation(); }
  catch (error) {
    if (error instanceof ConvexError) throw error;
    console.error("Opening expense to prepaid failed", error);
    return refuseExpensePrepaid(AppErrorCode.EXP_PREPAID_UNAVAILABLE);
  }
}

function toView(row: Doc<"openingExpensePrepaidCorrections">, viewer: Id<"users">): ExpensePrepaidView {
  return { correctionId: row._id, status: row.status, title: row.title, amountMinor: row.amountMinor, expenseSystemKey: row.expenseSystemKey,
    termMonths: row.termMonths, startYearMonth: row.startYearMonth, requestedByMe: row.requestedBy === viewer, journalEntryId: row.journalEntryId ?? null,
    scheduleId: row.scheduleId ?? null };
}

const emptyPreview = (blockedReason: ExpensePrepaidCode): ExpensePrepaidPreview => ({ available: false, blockedReason, openingDate: null, startYearMonth: null,
  expenseAccountCode: null, openingDebitMinor: null, approvedMinor: null, remainingCeilingMinor: null, journalLines: [], monthlyAmountsMinor: [] });

export const requestCorrection = mutation({
  args: { orgId: v.id("organizations"), title: v.string(), amountMinor: v.number(), expenseSystemKey: v.string(), termMonths: v.number() },
  returns: v.object({ correctionId: v.id("openingExpensePrepaidCorrections") }),
  handler: async (ctx, args) => boundary(async () => {
    const auth = await requireTenantAuth(ctx, args.orgId, [PERMISSIONS.MANAGE_FINANCE]);
    await requirePlanFeature(ctx, args.orgId, "accounting");
    await assertOrgEconomicallyActive(ctx, args.orgId);
    if (auth.membership.impersonationGrantId) refuseExpensePrepaid(AppErrorCode.EXP_PREPAID_AUTHORITY);
    const title = args.title.trim();
    if (!validExpensePrepaidFigures(title, args.amountMinor, args.termMonths)) refuseExpensePrepaid(AppErrorCode.EXP_PREPAID_FIGURES);
    const loaded = await loadCorrectionBasis(ctx, args.orgId, args.expenseSystemKey);
    if (!loaded.ok) refuseExpensePrepaid(loaded.code);
    const { basis } = loaded;
    // A retry after a lost response is the same request: replay it instead of refusing it as a second pending request.
    const pending = await ctx.db.query("openingExpensePrepaidCorrections").withIndex("by_org_status", (q) => q.eq("orgId", args.orgId).eq("status", "PENDING"))
      .take(EXPENSE_PREPAID_READ_BOUND);
    const same = pending.find((row) => sameCorrectionRequest(row, auth.user._id, basis.draft._id, title, args.amountMinor, args.expenseSystemKey, args.termMonths));
    if (same) return { correctionId: same._id };
    const blocked = blockingCode(basis, args.expenseSystemKey, args.amountMinor);
    if (blocked) refuseExpensePrepaid(blocked);
    const correctionId = await ctx.db.insert("openingExpensePrepaidCorrections", {
      orgId: args.orgId, openingDraftId: basis.draft._id, status: "PENDING", title, amountMinor: args.amountMinor, currency: basis.currency,
      expenseSystemKey: args.expenseSystemKey, termMonths: args.termMonths, startYearMonth: basis.startYearMonth, openingDate: basis.openingDate,
      requestedBy: auth.user._id, requestedAt: Date.now(),
    });
    await auditLog(ctx, { orgId: args.orgId, actorId: auth.user._id, actionType: "REQUEST_OPENING_EXPENSE_PREPAID",
      resourceType: EXPENSE_PREPAID_SOURCE, resourceId: String(correctionId),
      description: "Requested moving an opening expense to prepaid expenses",
      after: { title, amountMinor: args.amountMinor, expenseSystemKey: args.expenseSystemKey, termMonths: args.termMonths, startYearMonth: basis.startYearMonth } });
    return { correctionId };
  }),
});

export const dismissCorrection = mutation({
  args: { orgId: v.id("organizations"), correctionId: v.id("openingExpensePrepaidCorrections") },
  returns: v.null(),
  handler: async (ctx, args) => boundary(async () => {
    const auth = await requireTenantAuth(ctx, args.orgId, [PERMISSIONS.MANAGE_FINANCE]);
    await requirePlanFeature(ctx, args.orgId, "accounting");
    await assertOrgEconomicallyActive(ctx, args.orgId);
    const row = await requireOwnedRow(ctx, args.orgId, "openingExpensePrepaidCorrections", args.correctionId);
    if (auth.membership.impersonationGrantId) refuseExpensePrepaid(AppErrorCode.EXP_PREPAID_AUTHORITY);
    if (row.status !== "PENDING") refuseExpensePrepaid(AppErrorCode.EXP_PREPAID_STATE);
    // The requester or any other authorised person may withdraw it, even when the period has since closed.
    await ctx.db.patch(row._id, { status: "DISMISSED", decidedBy: auth.user._id, decidedAt: Date.now() });
    await auditLog(ctx, { orgId: args.orgId, actorId: auth.user._id, actionType: "DISMISS_OPENING_EXPENSE_PREPAID",
      resourceType: EXPENSE_PREPAID_SOURCE, resourceId: String(row._id), description: "Dismissed a request to move an opening expense to prepaid expenses" });
    return null;
  }),
});

/** A different authorised person approves exactly the figures they reviewed; one journal and one schedule are written together or not at all. */
export const approveCorrection = mutation({
  args: {
    orgId: v.id("organizations"), correctionId: v.id("openingExpensePrepaidCorrections"), expectedTitle: v.string(), expectedAmountMinor: v.number(),
    expectedExpenseSystemKey: v.string(), expectedTermMonths: v.number(),
  },
  returns: v.object({ eventId: v.id("accountingEvents"), journalEntryId: v.id("journalEntries"), scheduleId: v.id("prepaidExpenseSchedules") }),
  handler: async (ctx, args) => boundary(async () => {
    const auth = await requireTenantAuth(ctx, args.orgId, [PERMISSIONS.MANAGE_FINANCE]);
    await requirePlanFeature(ctx, args.orgId, "accounting");
    await assertOrgEconomicallyActive(ctx, args.orgId);
    const row = await requireOwnedRow(ctx, args.orgId, "openingExpensePrepaidCorrections", args.correctionId);
    if (auth.membership.impersonationGrantId) refuseExpensePrepaid(AppErrorCode.EXP_PREPAID_AUTHORITY);
    // A second approval of a posted request returns the stored result and posts nothing.
    if (row.status === "APPROVED" && row.eventId && row.journalEntryId && row.scheduleId) {
      return { eventId: row.eventId, journalEntryId: row.journalEntryId, scheduleId: row.scheduleId };
    }
    if (row.status !== "PENDING") refuseExpensePrepaid(AppErrorCode.EXP_PREPAID_STATE);
    if (row.requestedBy === auth.user._id) refuseExpensePrepaid(AppErrorCode.EXP_PREPAID_SECOND_PERSON);
    if (args.expectedTitle.trim() !== row.title || args.expectedAmountMinor !== row.amountMinor || args.expectedExpenseSystemKey !== row.expenseSystemKey ||
        args.expectedTermMonths !== row.termMonths) refuseExpensePrepaid(AppErrorCode.EXP_PREPAID_FIGURES_CHANGED);
    if (!validExpensePrepaidFigures(row.title, row.amountMinor, row.termMonths)) refuseExpensePrepaid(AppErrorCode.EXP_PREPAID_FIGURES);
    const loaded = await loadCorrectionBasis(ctx, args.orgId, row.expenseSystemKey, row._id);
    if (!loaded.ok) refuseExpensePrepaid(loaded.code);
    const { basis } = loaded;
    if (basis.draft._id !== row.openingDraftId || basis.openingDate !== row.openingDate || basis.startYearMonth !== row.startYearMonth) {
      refuseExpensePrepaid(AppErrorCode.EXP_PREPAID_FIGURES_CHANGED);
    }
    const blocked = blockingCode(basis, row.expenseSystemKey, row.amountMinor);
    if (blocked) refuseExpensePrepaid(blocked);
    const now = Date.now();
    const posted = await postAccountingEvent(ctx, {
      orgId: args.orgId, eventType: EXPENSE_PREPAID_EVENT, sourceType: EXPENSE_PREPAID_SOURCE, sourceId: String(row._id), eventVersion: EXPENSE_PREPAID_VERSION,
      accountingDate: basis.openingDate, occurredAt: now, currency: basis.currency,
      payload: { correctionId: String(row._id), openingDraftId: String(row.openingDraftId), amountMinor: row.amountMinor, expenseSystemKey: row.expenseSystemKey },
      actorId: auth.user._id, idempotencyKey: expensePrepaidKey(String(row._id)),
    });
    const event = posted.eventId ? await ctx.db.get(posted.eventId) : null;
    if (!posted.eventId || !posted.journalEntryId || posted.alreadyPosted || posted.skipped || event?.status !== "POSTED") {
      throw new ConvexError("The correction was not posted.");
    }
    const scheduleId = await ctx.db.insert("prepaidExpenseSchedules", {
      kind: "OPENING", orgId: args.orgId, openingBalanceDraftId: row.openingDraftId, openingRowKey: expensePrepaidRowKey(String(row._id)), correctionId: row._id,
      title: row.title, attestedUnexpiredBenefit: true, openingBalanceDate: row.openingDate, currency: row.currency, totalMinor: row.amountMinor,
      termMonths: row.termMonths, expenseSystemKey: row.expenseSystemKey, startYearMonth: row.startYearMonth, recognizedMinor: 0, monthsRecognized: 0,
      status: "ACTIVE", createdAt: now,
    });
    await ctx.db.patch(row._id, { status: "APPROVED", decidedBy: auth.user._id, decidedAt: now, eventId: posted.eventId, journalEntryId: posted.journalEntryId, scheduleId });
    await auditLog(ctx, { orgId: args.orgId, actorId: auth.user._id, actionType: "APPROVE_OPENING_EXPENSE_PREPAID",
      resourceType: EXPENSE_PREPAID_SOURCE, resourceId: String(row._id), description: "Approved moving an opening expense to prepaid expenses",
      after: { amountMinor: row.amountMinor, expenseSystemKey: row.expenseSystemKey, termMonths: row.termMonths, eventId: posted.eventId,
        journalEntryId: posted.journalEntryId, scheduleId } });
    return { eventId: posted.eventId, journalEntryId: posted.journalEntryId, scheduleId };
  }),
});

function previewOf(basis: CorrectionBasis, blocked: ExpensePrepaidCode | null, amountMinor: number, termMonths: number, expenseCode: string | null, prepaidCode: string | null): ExpensePrepaidPreview {
  const lines = blocked === null && expenseCode !== null && prepaidCode !== null
    ? [{ accountCode: prepaidCode, debitMinor: amountMinor, creditMinor: 0 }, { accountCode: expenseCode, debitMinor: 0, creditMinor: amountMinor }] : [];
  return { available: blocked === null, blockedReason: blocked, openingDate: basis.openingDate, startYearMonth: basis.startYearMonth, expenseAccountCode: expenseCode,
    openingDebitMinor: basis.openingDebitMinor, approvedMinor: basis.approvedMinor, remainingCeilingMinor: basis.remainingCeilingMinor, journalLines: lines,
    monthlyAmountsMinor: blocked === null ? monthlyShares(amountMinor, termMonths) : [] };
}

/** What a request would post and spread today: the opening's own debit to the account, what was already moved, and the journal and months it would make. */
export const previewCorrection = query({
  args: { orgId: v.id("organizations"), amountMinor: v.number(), expenseSystemKey: v.string(), termMonths: v.number() },
  returns: previewValidator,
  handler: async (ctx, args) => {
    await requireTenantAuth(ctx, args.orgId, STATEMENT_PERMISSIONS);
    await requirePlanFeature(ctx, args.orgId, "accounting");
    if (!validExpensePrepaidFigures("-", args.amountMinor, args.termMonths)) return emptyPreview(AppErrorCode.EXP_PREPAID_FIGURES);
    const loaded = await loadCorrectionBasis(ctx, args.orgId, args.expenseSystemKey);
    if (!loaded.ok) return emptyPreview(loaded.code);
    const prepaid = await activeSystemAccount(ctx, args.orgId, SYSTEM_KEYS.PREPAID_EXPENSES);
    const blocked = prepaid ? blockingCode(loaded.basis, args.expenseSystemKey, args.amountMinor) : AppErrorCode.EXP_PREPAID_UNAVAILABLE;
    return previewOf(loaded.basis, blocked, args.amountMinor, args.termMonths, loaded.basis.expenseAccount?.code ?? null, prepaid?.code ?? null);
  },
});

export const correctionStatus = query({
  args: { orgId: v.id("organizations") },
  returns: v.object({ pending: v.union(viewValidator, v.null()), approved: v.array(viewValidator) }),
  handler: async (ctx, args) => {
    const auth = await requireTenantAuth(ctx, args.orgId, STATEMENT_PERMISSIONS);
    await requirePlanFeature(ctx, args.orgId, "accounting");
    const read = (status: Doc<"openingExpensePrepaidCorrections">["status"]) => ctx.db.query("openingExpensePrepaidCorrections")
      .withIndex("by_org_status", (q) => q.eq("orgId", args.orgId).eq("status", status)).take(EXPENSE_PREPAID_READ_BOUND);
    const [pending, approved] = await Promise.all([read("PENDING"), read("APPROVED")]);
    const [first] = pending;
    return { pending: first ? toView(first, auth.user._id) : null, approved: approved.map((row) => toView(row, auth.user._id)) };
  },
});

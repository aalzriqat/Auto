import { ConvexError, v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import { query, type MutationCtx, type QueryCtx } from "./_generated/server";
import { mutation } from "./functions";
import { requireOwnedRow, requireTenantAuth } from "./utils/tenancy";
import { isSystemOwnerRole, PERMISSIONS, type Permission } from "./utils/permissions";
import { assertOrgEconomicallyActive } from "./utils/orgLifecycle";
import { orgResetState } from "./utils/orgResetGeneration";
import { getOpenPeriodForDate } from "./accountingPeriods";
import { auditLog } from "./financialAudit";
import { incrementAccountSnapshot } from "./accounting/accountSnapshots";
import { openingJournalLines, openingLedgerHasActivity, verifiedOpeningVoidPair } from "./utils/openingVoidProof";
import { openingChangeBoundary, refuseOpeningChange } from "./utils/openingMaintenanceErrors";
import { prepareOpeningVoidTargets, removeOpeningVoidTargets } from "./utils/openingVoidCleanup";
import { assertNoOpeningVoidReferences } from "./utils/openingVoidReferences";
import { inTurn } from "./utils/transactionReadHeadroom";
import { assertCashBalanceTermsNotLocked } from "./utils/cashBalanceTermsLock";
import { openingAllocationValidator } from "./utils/openingAllocationValidators";
import { loadOpeningSourceIdentity } from "./utils/openingSourceIdentity";
import { canManageOpeningPayroll, containsEmployeeAdvanceControl } from "./utils/openingPayrollVisibility";
import {
  inspectSuspenseClassification,
  postSuspenseClassification,
  readClassificationReplay,
  suspenseClassificationCapability,
  suspenseClassificationCapabilityValidator,
  type OpeningVisibility,
} from "./utils/openingSuspenseClassification";

type Opening = Doc<"openingBalanceDrafts">;

async function requireOpeningMaintenanceAuthority(ctx: QueryCtx, draft: Opening) {
  const required: Permission[] = [PERMISSIONS.MANAGE_FINANCE];
  if (await containsEmployeeAdvanceControl(ctx, draft.orgId, draft)) required.push(PERMISSIONS.MANAGE_PAYROLL);
  return requireTenantAuth(ctx, draft.orgId, required);
}

/** SCRUM-968 A1: the void deletes the opening deposit rows, which are inputs of a handed-over cash deal's approved terms. */
async function assertOpeningDepositsNotLockedByApproval(ctx: QueryCtx, draft: Opening) {
  const customerIds = new Set<Id<"customers">>();
  for (const row of draft.allocations ?? []) if (row.kind === "CUSTOMER_DEPOSIT") customerIds.add(row.customerId);
  await inTurn([...customerIds], customerId => assertCashBalanceTermsNotLocked(ctx, draft.orgId, { customerId }));
}

async function inspectVoid(ctx: QueryCtx, draft: Opening) {
  await assertOrgEconomicallyActive(ctx, draft.orgId);
  await assertOpeningDepositsNotLockedByApproval(ctx, draft);
  const org = await ctx.db.get(draft.orgId);
  if (orgResetState(org).inProgress || org?.openingCleanupPayableScan || org?.openingCleanupReferenceScan) refuseOpeningChange("OPENING_VOID_CONFLICT");
  if (draft.status !== "POSTED" || !draft.journalEntryId) refuseOpeningChange("OPENING_CHANGE_STATE");
  const source = await loadOpeningSourceIdentity(ctx, draft.orgId);
  if (source.status !== "AVAILABLE" || source.parent._id !== draft._id) refuseOpeningChange("OPENING_VOID_CONFLICT");
  const original = await ctx.db.get(draft.journalEntryId);
  if (original?.status !== "POSTED" || original.reversedByJournalEntryId) refuseOpeningChange("OPENING_VOID_CONFLICT");
  const lines = await openingJournalLines(ctx, draft, original);
  if (!lines) refuseOpeningChange("OPENING_VOID_CONFLICT");
  const period = await getOpenPeriodForDate(ctx, draft.orgId, draft.asOfDate);
  if (!period || period._id !== original.periodId) refuseOpeningChange("OPENING_VOID_PERIOD");
  if (await openingLedgerHasActivity(ctx, draft.orgId, original._id)) refuseOpeningChange("OPENING_VOID_ACTIVITY");
  const [event, queued, signoff, plans] = await Promise.all([
    ctx.db.query("accountingEvents").withIndex("by_org", q => q.eq("orgId", draft.orgId)).first(),
    ctx.db.query("pendingAccountingEvents").withIndex("by_org_status", q => q.eq("orgId", draft.orgId)).first(),
    ctx.db.query("accountingCutoverSignOffs").withIndex("by_org", q => q.eq("orgId", draft.orgId)).first(),
    ctx.db.query("openingManagementSettlementPlans").withIndex("by_org_opening_status", q => q.eq("orgId", draft.orgId).eq("openingDraftId", draft._id)).first(),
  ]);
  if (event || queued) refuseOpeningChange("OPENING_VOID_ACTIVITY");
  if (signoff || plans) refuseOpeningChange("OPENING_VOID_CONFLICT");
  const targets = await prepareOpeningVoidTargets(ctx, draft);
  await assertNoOpeningVoidReferences(ctx, draft.orgId, new Set(targets.map(target => String(target.id))), new Set(lines.map(line => String(line._id))));
  return { original, lines, periodId: period._id, targets };
}

export const requestVoid = mutation({
  args: { orgId: v.id("organizations"), draftId: v.id("openingBalanceDrafts"), reason: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    await openingChangeBoundary(async () => {
      await requireTenantAuth(ctx, args.orgId, [PERMISSIONS.MANAGE_FINANCE]);
      const draft = await requireOwnedRow(ctx, args.orgId, "openingBalanceDrafts", args.draftId);
      const { user } = await requireOpeningMaintenanceAuthority(ctx, draft);
      if (draft.status === "VOIDED" && await verifiedOpeningVoidPair(ctx, draft)) return;
      const reason = args.reason.trim();
      if (!reason || reason.length > 500) refuseOpeningChange("OPENING_VOID_REASON");
      await inspectVoid(ctx, draft);
      // Stable identity is the posted draft. A retry cannot replace the requester
      // or reason behind a different approver's screen.
      if (draft.voidRequest) return;
      await ctx.db.patch(draft._id, { voidRequest: { requestedBy: user._id, requestedAt: Date.now(), reason } });
      await auditLog(ctx, { orgId: args.orgId, actorId: user._id, actionType: "REQUEST_OPENING_VOID", resourceType: "openingBalanceDrafts",
        resourceId: String(draft._id), description: "Opening balance void requested.", after: { reason, journalEntryId: draft.journalEntryId } });
    });
  },
});

async function postVoidReversal(ctx: MutationCtx, draft: Opening, plan: Awaited<ReturnType<typeof inspectVoid>>, actorId: Id<"users">) {
  const now = Date.now();
  const reversalId = await ctx.db.insert("journalEntries", {
    orgId: draft.orgId, periodId: plan.periodId, journalNumber: `OB-VOID-${String(draft._id).slice(-10).toUpperCase()}`,
    accountingDate: draft.asOfDate, sourceType: "openingBalanceVoid", sourceId: String(draft._id), category: "REVERSAL",
    memo: draft.voidRequest!.reason, status: "POSTED", currency: draft.currency, reversalOfJournalEntryId: plan.original._id,
    postedBy: actorId, postedAt: now, createdAt: now,
  });
  await inTurn(plan.lines, async line => {
    await ctx.db.insert("journalLines", { orgId: draft.orgId, journalEntryId: reversalId, lineNumber: line.lineNumber,
      accountId: line.accountId, debitMinor: line.creditMinor, creditMinor: line.debitMinor, currency: line.currency, scale: line.scale,
      accountingDate: draft.asOfDate, bankAccountId: line.bankAccountId, description: line.description });
    await incrementAccountSnapshot(ctx, { orgId: draft.orgId, accountId: line.accountId, periodId: plan.periodId,
      currency: line.currency, debitMinor: line.creditMinor, creditMinor: line.debitMinor });
  });
  await ctx.db.patch(plan.original._id, { status: "REVERSED", reversedByJournalEntryId: reversalId });
  return reversalId;
}

export const approveVoid = mutation({
  args: { orgId: v.id("organizations"), draftId: v.id("openingBalanceDrafts") },
  returns: v.object({ reversalJournalId: v.id("journalEntries") }),
  handler: async (ctx, args) => openingChangeBoundary(async () => {
    await requireTenantAuth(ctx, args.orgId, [PERMISSIONS.MANAGE_FINANCE]);
    const draft = await requireOwnedRow(ctx, args.orgId, "openingBalanceDrafts", args.draftId);
    const { user } = await requireOpeningMaintenanceAuthority(ctx, draft);
    if (!draft.voidRequest) refuseOpeningChange("OPENING_CHANGE_STATE");
    if (draft.voidRequest.requestedBy === user._id) refuseOpeningChange("OPENING_CHANGE_SECOND_PERSON");
    if (draft.status === "VOIDED") {
      const pair = await verifiedOpeningVoidPair(ctx, draft);
      if (!pair) refuseOpeningChange("OPENING_VOID_CONFLICT");
      return { reversalJournalId: pair.reversalId };
    }
    const plan = await inspectVoid(ctx, draft);
    await removeOpeningVoidTargets(ctx, plan.targets);
    const reversalJournalId = await postVoidReversal(ctx, draft, plan, user._id);
    await ctx.db.patch(draft._id, { status: "VOIDED", voidRequest: { ...draft.voidRequest,
      approvedBy: user._id, approvedAt: Date.now(), reversalJournalEntryId: reversalJournalId } });
    await auditLog(ctx, { orgId: args.orgId, actorId: user._id, actionType: "APPROVE_OPENING_VOID", resourceType: "openingBalanceDrafts",
      resourceId: String(draft._id), description: "Opening balance and its native allocations voided together.",
      after: { requestedBy: draft.voidRequest.requestedBy, reason: draft.voidRequest.reason, reversalJournalId } });
    return { reversalJournalId };
  }),
});

export const requestSuspenseClassification = mutation({
  args: {
    orgId: v.id("organizations"), draftId: v.id("openingBalanceDrafts"),
    accountId: v.id("chartOfAccounts"), reason: v.string(),
  },
  returns: v.object({ version: v.number() }),
  handler: async (ctx, args) => openingChangeBoundary(async () => {
    await requireTenantAuth(ctx, args.orgId, [PERMISSIONS.MANAGE_FINANCE]);
    const draft = await requireOwnedRow(ctx, args.orgId, "openingBalanceDrafts", args.draftId);
    const auth = await requireOpeningMaintenanceAuthority(ctx, draft);
    const target = await requireOwnedRow(ctx, args.orgId, "chartOfAccounts", args.accountId);
    if (auth.membership.impersonationGrantId) refuseOpeningChange("OPENING_SUSPENSE_INELIGIBLE");
    const reason = args.reason.trim();
    if (!reason || reason.length > 500) refuseOpeningChange("OPENING_SUSPENSE_REASON");
    const previous = draft.suspenseClassification;
    if (previous?.approval || (previous && !previous.dismissal && previous.requestedBy !== auth.user._id)) {
      refuseOpeningChange("OPENING_CHANGE_STATE");
    }
    const period = await getOpenPeriodForDate(ctx, args.orgId, draft.asOfDate);
    const { originalJournalId, sourceAccountId, targetAccountId, signedBalanceMinor } =
      await inspectSuspenseClassification(ctx, draft, target, period?._id);
    if (previous && !previous.dismissal && previous.targetAccountId === targetAccountId && previous.reason === reason &&
        previous.originalJournalId === originalJournalId && previous.signedBalanceMinor === signedBalanceMinor) {
      return { version: previous.version };
    }
    const version = (previous?.version ?? 0) + 1;
    if (!Number.isSafeInteger(version) || version < 1) refuseOpeningChange("OPENING_SUSPENSE_INELIGIBLE");
    await ctx.db.patch(draft._id, { suspenseClassification: {
      version, originalJournalId, sourceAccountId, targetAccountId, signedBalanceMinor, reason,
      requestedBy: auth.user._id, requestedAt: Date.now(),
    } });
    await auditLog(ctx, { orgId: args.orgId, actorId: auth.user._id, actionType: "REQUEST_OPENING_SUSPENSE_CLASSIFICATION",
      resourceType: "openingBalanceDrafts", resourceId: String(draft._id),
      description: "Requested independent review of the opening difference classification.", after: { version } });
    return { version };
  }),
});

export const approveSuspenseClassification = mutation({
  args: { orgId: v.id("organizations"), draftId: v.id("openingBalanceDrafts"), expectedVersion: v.number() },
  returns: v.object({ journalId: v.id("journalEntries") }),
  handler: async (ctx, args) => openingChangeBoundary(async () => {
    await requireTenantAuth(ctx, args.orgId, [PERMISSIONS.MANAGE_FINANCE]);
    const draft = await requireOwnedRow(ctx, args.orgId, "openingBalanceDrafts", args.draftId);
    const auth = await requireOpeningMaintenanceAuthority(ctx, draft);
    const request = draft.suspenseClassification;
    if (!request || request.dismissal || request.version !== args.expectedVersion) refuseOpeningChange("OPENING_DRAFT_CHANGED");
    if (request.requestedBy === auth.user._id || auth.membership.impersonationGrantId) {
      refuseOpeningChange("OPENING_SUSPENSE_SECOND_PERSON");
    }
    if (request.approval) return await readClassificationReplay(ctx, draft, request);
    const target = await requireOwnedRow(ctx, args.orgId, "chartOfAccounts", request.targetAccountId);
    const period = await getOpenPeriodForDate(ctx, args.orgId, draft.asOfDate);
    const plan = await inspectSuspenseClassification(ctx, draft, target, period?._id);
    if (plan.originalJournalId !== request.originalJournalId || plan.sourceAccountId !== request.sourceAccountId ||
        plan.signedBalanceMinor !== request.signedBalanceMinor) refuseOpeningChange("OPENING_DRAFT_CHANGED");
    const journalId = await postSuspenseClassification(ctx, draft, request, plan, auth.user._id);
    await auditLog(ctx, { orgId: args.orgId, actorId: auth.user._id, actionType: "APPROVE_OPENING_SUSPENSE_CLASSIFICATION",
      resourceType: "openingBalanceDrafts", resourceId: String(draft._id),
      description: "Approved opening difference classification.", after: { version: request.version, journalId } });
    return { journalId };
  }),
});

export const dismissSuspenseClassification = mutation({
  args: { orgId: v.id("organizations"), draftId: v.id("openingBalanceDrafts"), expectedVersion: v.number() },
  returns: v.null(),
  handler: async (ctx, args) => openingChangeBoundary(async () => {
    await requireTenantAuth(ctx, args.orgId, [PERMISSIONS.MANAGE_FINANCE]);
    const draft = await requireOwnedRow(ctx, args.orgId, "openingBalanceDrafts", args.draftId);
    const auth = await requireOpeningMaintenanceAuthority(ctx, draft);
    const request = draft.suspenseClassification;
    if (!request || request.approval || request.version !== args.expectedVersion ||
        auth.membership.impersonationGrantId) refuseOpeningChange("OPENING_DRAFT_CHANGED");
    if (request.dismissal) return null;
    await ctx.db.patch(draft._id, { suspenseClassification: {
      ...request, dismissal: { by: auth.user._id, at: Date.now() },
    } });
    await auditLog(ctx, { orgId: args.orgId, actorId: auth.user._id, actionType: "DISMISS_OPENING_SUSPENSE_CLASSIFICATION",
      resourceType: "openingBalanceDrafts", resourceId: String(draft._id),
      description: "Dismissed the pending opening difference classification.", after: { version: request.version } });
    return null;
  }),
});

async function editableOpening(ctx: QueryCtx, draft: Opening | null, visibility: OpeningVisibility) {
  if (draft?.createdBy !== visibility.userId || !visibility.canViewCosts) return null;
  if (!visibility.canManagePayroll && await containsEmployeeAdvanceControl(ctx, draft.orgId, draft)) return null;
  return { _id: draft._id, version: draft.version ?? 0, lines: draft.lines, asOfDate: draft.asOfDate, memo: draft.memo, allocations: draft.allocations, currency: draft.currency };
}

async function openingVoidCapability(ctx: QueryCtx, draft: Opening | null, visibility: OpeningVisibility) {
  const withheld = { postedDraftId: null, canRequestVoid: false, canApproveVoid: false, voidReason: null };
  if (!draft || !visibility.canViewCosts) return withheld;
  if (!visibility.canManagePayroll && await containsEmployeeAdvanceControl(ctx, draft.orgId, draft)) return withheld;
  let allowed = false;
  try { await inspectVoid(ctx, draft); allowed = true; }
  catch (error) {
    if (!(error instanceof ConvexError)) console.error("Opening void eligibility unavailable", error);
  }
  return { postedDraftId: draft._id, canRequestVoid: allowed && !draft.voidRequest,
    canApproveVoid: allowed && !!draft.voidRequest && draft.voidRequest.requestedBy !== visibility.userId,
    voidReason: draft.voidRequest?.reason ?? null };
}

/** Permission-filtered form content and capability. Commands repeat inspection. */
export const status = query({
  args: { orgId: v.id("organizations") },
  returns: v.object({
    editable: v.union(v.null(), v.object({ _id: v.id("openingBalanceDrafts"), version: v.number(), asOfDate: v.number(), memo: v.optional(v.string()),
      currency: v.optional(v.string()), allocations: v.optional(v.array(openingAllocationValidator)),
      lines: v.array(v.object({ accountId: v.id("chartOfAccounts"), debitMinor: v.number(), creditMinor: v.number(),
        description: v.optional(v.string()), bankAccountId: v.optional(v.id("bankAccounts")) })) })),
    postedDraftId: v.union(v.null(), v.id("openingBalanceDrafts")), canRequestVoid: v.boolean(), canApproveVoid: v.boolean(),
    voidReason: v.union(v.null(), v.string()),
    suspenseClassification: suspenseClassificationCapabilityValidator,
  }),
  handler: async (ctx, args) => openingChangeBoundary(async () => {
    const { user, role, membership } = await requireTenantAuth(ctx, args.orgId, [PERMISSIONS.MANAGE_FINANCE]);
    const owner = isSystemOwnerRole(role);
    const visibility = { userId: user._id,
      canViewCosts: owner || role.permissions.includes(PERMISSIONS.VIEW_COST_PRICE),
      canManagePayroll: canManageOpeningPayroll(role) };
    const pending = await ctx.db.query("openingBalanceDrafts").withIndex("by_org_status", q => q.eq("orgId", args.orgId).eq("status", "PENDING_APPROVAL")).first();
    const posted = await ctx.db.query("openingBalanceDrafts").withIndex("by_org_status", q => q.eq("orgId", args.orgId).eq("status", "POSTED")).take(2);
    const draft = posted.length === 1 ? posted[0] : null;
    const period = draft && !membership.impersonationGrantId && visibility.canViewCosts
      ? await getOpenPeriodForDate(ctx, args.orgId, draft.asOfDate) : null;
    const suspenseClassification = membership.impersonationGrantId ? undefined
      : await suspenseClassificationCapability(ctx, draft, visibility, period?._id);
    return { editable: await editableOpening(ctx, pending, visibility), ...await openingVoidCapability(ctx, draft, visibility),
      ...(suspenseClassification === undefined ? {} : { suspenseClassification }) };
  }),
});

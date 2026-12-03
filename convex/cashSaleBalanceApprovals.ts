/**
 * SCRUM-968 (owner ruling 2026-12-02): a cash APPLICATION deal may be handed over and finalized with an unpaid balance
 * under a balance approval. See docs/adr/2026-12-02-scrum968-cash-deal-approved-balance.md.
 *
 *   request (create:finance_application)  ->  decide (approve:requests)  ->  consumed by the completing mutation
 *
 * Precedent: `retainedCreditRefunds.ts` (request / respond / cancel on a money-adjacent approval row, every write under
 * `runWithIdempotency`). It works because the row, the status change and the audit record commit in one mutation and a
 * replay returns the stored result. Not copied: its payout, ledger and bank-account steps. This door writes NO journal:
 * the balance stays in the sale invoice (accounts receivable) and revenue is recognized at completion as it is today.
 *
 * Nothing here catches a refusal: a caught exception would commit the writes before it.
 */
import { v } from "convex/values";
import { mutation } from "./functions";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx } from "./_generated/server";
import { writeAuditLog } from "./utils/auditLog";
import { applicationCashTerms, approvalVerdict } from "./utils/cashBalanceApproval";
import { getOrgCurrency } from "./accounting/workflowHooks";
import { assertOpeningCoverIndependentOfOtherApprovals } from "./utils/openingDepositSelection";
import { cashBalanceRequestVerdict } from "./utils/cashBalanceRequestEligibility";
import { CASH_BALANCE_APPROVAL_MESSAGES, type CashBalanceApprovalMessageCode } from "./utils/cashBalanceApprovalMessages";
import { AppErrorCode, throwAppError } from "./utils/errors";
import { runWithIdempotency } from "./utils/idempotency";
import { getOrgTimeZone } from "./utils/orgBusinessDay";
import { isSystemOwnerRole, PERMISSIONS } from "./utils/permissions";
import { assertCashBalanceApprovalAllowed } from "./utils/saleDebtContainment";
import { requireOwnedRow, requireTenantAuth } from "./utils/tenancy";

const REASON_MAX = 500;

function refuse(code: CashBalanceApprovalMessageCode): never {
  return throwAppError(AppErrorCode[code], CASH_BALANCE_APPROVAL_MESSAGES[code]);
}

function cleanReason(raw: string): string {
  const reason = raw.trim();
  if (reason.length === 0 || reason.length > REASON_MAX) refuse("CASH_BALANCE_APPROVAL_REASON_REQUIRED");
  return reason;
}

async function requireApplication(ctx: MutationCtx, orgId: Id<"organizations">, applicationId: Id<"financeApplications">) {
  return await requireOwnedRow(ctx, orgId, "financeApplications", applicationId, CASH_BALANCE_APPROVAL_MESSAGES.CASH_BALANCE_APPROVAL_NOT_FOUND);
}

async function requireApproval(ctx: MutationCtx, orgId: Id<"organizations">, approvalId: Id<"cashSaleBalanceApprovals">) {
  return await requireOwnedRow(ctx, orgId, "cashSaleBalanceApprovals", approvalId, CASH_BALANCE_APPROVAL_MESSAGES.CASH_BALANCE_APPROVAL_NOT_FOUND);
}

/** Only an approved application that is not yet finalized can carry a balance request. */
function assertApplicationOpen(app: Doc<"financeApplications">): void {
  if (app.status !== "APPROVED" || app.finalizedSaleId !== undefined) refuse("CASH_BALANCE_APPROVAL_OUT_OF_SCOPE");
}

export const requestBalanceApproval = mutation({
  args: {
    orgId: v.id("organizations"),
    applicationId: v.id("financeApplications"),
    reason: v.string(),
    idempotencyKey: v.string(),
  },
  returns: v.id("cashSaleBalanceApprovals"),
  handler: async (ctx, args): Promise<Id<"cashSaleBalanceApprovals">> => {
    const { user, membership } = await requireTenantAuth(ctx, args.orgId, [PERMISSIONS.CREATE_FINANCE_APPLICATION]);
    if (membership.impersonationGrantId) refuse("CASH_BALANCE_APPROVAL_SESSION_REFUSED");
    // Refused before any read or write while the pilot switch is on: an approval would let a car leave with no way to
    // finish the sale.
    assertCashBalanceApprovalAllowed();
    const reason = cleanReason(args.reason);
    return await runWithIdempotency(
      ctx,
      {
        orgId: args.orgId,
        operation: "cashSaleBalanceApprovals.request",
        economic: true,
        idempotencyKey: args.idempotencyKey,
        actorId: user._id,
        fingerprint: JSON.stringify({ applicationId: args.applicationId, reason }),
      },
      async () => {
        const app = await requireApplication(ctx, args.orgId, args.applicationId);
        assertApplicationOpen(app);
        await assertOpeningCoverIndependentOfOtherApprovals(ctx, { orgId: args.orgId, customerId: app.customerId, vehicleId: app.vehicleId, quoteId: app.quoteId, currency: await getOrgCurrency(ctx, args.orgId) });
        const terms = await applicationCashTerms(ctx, app);
        const now = Date.now();

        // One live approval per application: a new request supersedes the old one in the same mutation. The Convex OCC
        // page does not say that an index range read joins the read set, so a concurrent double request is NOT claimed
        // to be prevented here; every reader refuses two APPROVED rows (findApprovedApproval -> AMBIGUOUS) instead.
        const live: Doc<"cashSaleBalanceApprovals">[] = [];
        for (const status of ["PENDING", "APPROVED"] as const) {
          live.push(...(await ctx.db
            .query("cashSaleBalanceApprovals")
            .withIndex("by_org_application_status", (q) => q.eq("orgId", args.orgId).eq("applicationId", app._id).eq("status", status))
            .take(50)));
        }
        const verdict = cashBalanceRequestVerdict({
          app, terms, now, liveApprovalCount: live.length, timeZone: await getOrgTimeZone(ctx, args.orgId),
        });
        if (!verdict.ok) return refuse(verdict.code);
        const promisedDate = verdict.promisedDate;
        for (const old of live) await ctx.db.patch(old._id, { status: "SUPERSEDED" });

        const approvalId = await ctx.db.insert("cashSaleBalanceApprovals", {
          orgId: args.orgId,
          subjectKind: "APPLICATION",
          applicationId: app._id,
          dealId: app.dealId,
          quoteId: app.quoteId,
          customerId: app.customerId,
          vehicleId: app.vehicleId,
          currency: verdict.terms.currency,
          invoiceMinor: verdict.terms.invoiceMinor,
          quoteDepositMinor: verdict.terms.quoteDepositMinor,
          openingDepositMinor: verdict.terms.openingDepositMinor,
          appliedMinor: verdict.terms.appliedMinor,
          balanceMinor: verdict.terms.balanceMinor,
          depositTreatment: verdict.terms.treatment,
          promisedDate,
          termsFingerprint: verdict.terms.fingerprint,
          reason,
          status: "PENDING",
          requestedBy: user._id,
          requestedAt: now,
          idempotencyKey: args.idempotencyKey,
        });
        await writeAuditLog(ctx, user, {
          action: "REQUEST_CASH_SALE_BALANCE",
          orgId: args.orgId,
          targetTable: "cashSaleBalanceApprovals",
          targetId: approvalId,
          after: { applicationId: app._id, balanceMinor: verdict.terms.balanceMinor, promisedDate },
        });
        for (const old of live) {
          await writeAuditLog(ctx, user, {
            action: "SUPERSEDE_CASH_SALE_BALANCE",
            orgId: args.orgId,
            targetTable: "cashSaleBalanceApprovals",
            targetId: old._id,
            before: { status: old.status },
            after: { status: "SUPERSEDED", supersededByApprovalId: approvalId },
          });
        }
        return approvalId;
      }
    );
  },
});

export const decideBalanceApproval = mutation({
  args: {
    orgId: v.id("organizations"),
    approvalId: v.id("cashSaleBalanceApprovals"),
    status: v.union(v.literal("APPROVED"), v.literal("REJECTED")),
    decisionNotes: v.optional(v.string()),
    idempotencyKey: v.string(),
  },
  returns: v.id("cashSaleBalanceApprovals"),
  handler: async (ctx, args): Promise<Id<"cashSaleBalanceApprovals">> => {
    const { user, membership, role } = await requireTenantAuth(ctx, args.orgId, [PERMISSIONS.APPROVE_REQUESTS]);
    if (membership.impersonationGrantId) refuse("CASH_BALANCE_APPROVAL_SESSION_REFUSED");
    // Approving lets a car leave with money owed, so it is refused while the switch is on. A rejection authorizes
    // nothing and stays available as an exit.
    if (args.status === "APPROVED") assertCashBalanceApprovalAllowed();
    return await runWithIdempotency(
      ctx,
      {
        orgId: args.orgId,
        operation: "cashSaleBalanceApprovals.decide",
        economic: true,
        idempotencyKey: args.idempotencyKey,
        actorId: user._id,
        fingerprint: JSON.stringify({ approvalId: args.approvalId, status: args.status }),
      },
      async () => {
        const approval = await requireApproval(ctx, args.orgId, args.approvalId);
        if (approval.status !== "PENDING") refuse("CASH_BALANCE_APPROVAL_NOT_PENDING");
        const app = await requireApplication(ctx, args.orgId, approval.applicationId);

        // The approver differs from the requester and the salesperson; the system OWNER alone may be either, and
        // then the row and the audit log say so.
        const isOwn = user._id === approval.requestedBy || user._id === app.salespersonId;
        const selfApprovedAsOwner = args.status === "APPROVED" && isOwn;
        if (selfApprovedAsOwner && !isSystemOwnerRole(role)) refuse("CASH_BALANCE_APPROVAL_SELF_APPROVAL_REFUSED");

        if (args.status === "APPROVED") {
          assertApplicationOpen(app);
          await assertOpeningCoverIndependentOfOtherApprovals(ctx, { orgId: args.orgId, customerId: app.customerId, vehicleId: app.vehicleId, quoteId: app.quoteId, currency: await getOrgCurrency(ctx, args.orgId) });
          const now = Date.now();
          const verdict = approvalVerdict(
            { ...approval, status: "APPROVED" },
            app,
            await applicationCashTerms(ctx, app),
            now,
            await getOrgTimeZone(ctx, args.orgId)
          );
          if (!verdict.valid) {
            return refuse(verdict.reason === "PROMISE_EXPIRED" ? "CASH_BALANCE_APPROVAL_INVALID_DATE" : "CASH_BALANCE_APPROVAL_TERMS_CHANGED");
          }
        }

        await ctx.db.patch(approval._id, {
          status: args.status,
          decidedBy: user._id,
          decidedAt: Date.now(),
          decisionNotes: args.decisionNotes?.trim() || undefined,
          ...(selfApprovedAsOwner ? { selfApprovedAsOwner: true } : {}),
        });
        await writeAuditLog(ctx, user, {
          action: selfApprovedAsOwner ? "APPROVE_OWN_CASH_SALE_BALANCE" : args.status === "APPROVED" ? "APPROVE_CASH_SALE_BALANCE" : "REJECT_CASH_SALE_BALANCE",
          orgId: args.orgId,
          targetTable: "cashSaleBalanceApprovals",
          targetId: approval._id,
          before: { status: approval.status },
          after: { status: args.status, balanceMinor: approval.balanceMinor, selfApprovedAsOwner },
        });
        return approval._id;
      }
    );
  },
});

export const cancelBalanceApproval = mutation({
  args: {
    orgId: v.id("organizations"),
    approvalId: v.id("cashSaleBalanceApprovals"),
    reason: v.string(),
    idempotencyKey: v.string(),
  },
  returns: v.id("cashSaleBalanceApprovals"),
  handler: async (ctx, args): Promise<Id<"cashSaleBalanceApprovals">> => {
    const { user, membership, role } = await requireTenantAuth(ctx, args.orgId);
    if (membership.impersonationGrantId) refuse("CASH_BALANCE_APPROVAL_SESSION_REFUSED");
    const reason = cleanReason(args.reason);
    return await runWithIdempotency(
      ctx,
      {
        orgId: args.orgId,
        operation: "cashSaleBalanceApprovals.cancel",
        economic: true,
        idempotencyKey: args.idempotencyKey,
        actorId: user._id,
        fingerprint: JSON.stringify({ approvalId: args.approvalId, reason }),
      },
      async () => {
        const approval = await requireApproval(ctx, args.orgId, args.approvalId);
        // The requester withdraws their own request; an approver or the owner may withdraw any. Anyone else is told
        // the row does not exist rather than that it is someone else's.
        const mayCancel =
          user._id === approval.requestedBy || isSystemOwnerRole(role) || role.permissions.includes(PERMISSIONS.APPROVE_REQUESTS);
        if (!mayCancel) return refuse("CASH_BALANCE_APPROVAL_NOT_FOUND");
        if (approval.status !== "PENDING" && approval.status !== "APPROVED") refuse("CASH_BALANCE_APPROVAL_NOT_CANCELLABLE");
        // Once the car has left, the approved row is what lets the deal finalize; cancelling it would strand the deal.
        const app = await requireApplication(ctx, args.orgId, approval.applicationId);
        // A PENDING row authorizes nothing and does not let the deal finalize, so its exit is reject, not finalize.
        if (app.vehicleHandoverAt !== undefined) {
          refuse(approval.status === "PENDING" ? "CASH_PENDING_LOCKED_AFTER_HANDOVER" : "CASH_BALANCE_APPROVAL_LOCKED_AFTER_HANDOVER");
        }
        await ctx.db.patch(approval._id, { status: "CANCELLED", cancelledBy: user._id, cancelledAt: Date.now(), cancelledReason: reason });
        await writeAuditLog(ctx, user, {
          action: "CANCEL_CASH_SALE_BALANCE",
          orgId: args.orgId,
          targetTable: "cashSaleBalanceApprovals",
          targetId: approval._id,
          before: { status: approval.status },
          after: { status: "CANCELLED", reason },
        });
        return approval._id;
      }
    );
  },
});

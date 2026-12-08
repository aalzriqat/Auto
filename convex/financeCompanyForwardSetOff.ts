import { v } from "convex/values";
import type { Doc } from "./_generated/dataModel";
import { mutation } from "./functions";
import { requireOwnedRow, requireTenantAuth } from "./utils/tenancy";
import { PERMISSIONS } from "./utils/permissions";
import { assertNoFinancierStepOnCashDeal } from "./utils/cashDealApplication";
import { refuseSetOff } from "./utils/financeSetOffMessages";
import { auditLog } from "./utils/financialAuditWriter";
import { approveSetOff, assertSetOffEligible } from "./domains/deal";

/**
 * SCRUM-1068 (ADR 2026-12-08) - settling the payment the dealership owes the finance company by SET-OFF against
 * what the company owes the dealership, with two people: one requests (naming the company's settlement advice),
 * a different one approves and the books move in that one transaction. Voiding it later stays one person, through
 * `reverseFinanceCompanyForward`. Every refusal is a coded `FORWARD_SET_OFF_*` error and nothing here catches one:
 * a caught failure would still commit.
 */

const NEEDS_SET_OFF_PERMS = [PERMISSIONS.CONFIRM_FINANCE_DISBURSEMENT, PERMISSIONS.VIEW_FINANCE];
const APPLICATION_NOT_FOUND = "Finance application not found in this organization.";
const REQUEST_NOT_FOUND = "Set-off request not found in this organization.";
const MAX_TEXT_CHARS = 500;
const MAX_KEY_CHARS = 200;

function cleanText(raw: string, max: number): string {
  const text = raw.trim();
  if (text.length === 0 || text.length > max) refuseSetOff("FORWARD_SET_OFF_TEXT_REQUIRED");
  return text;
}

type SetOffRequest = Doc<"financeCompanyForwardSetOffRequests">;

export const requestFinanceCompanyForwardSetOff = mutation({
  args: {
    orgId: v.id("organizations"),
    applicationId: v.id("financeApplications"),
    /** The amount the requester SAW as due to the finance company; the server re-derives and compares it. */
    expectedAmountMinor: v.number(),
    /** The finance company's settlement advice that states the net funding. */
    adviceReference: v.string(),
    reason: v.string(),
    idempotencyKey: v.string(),
  },
  returns: v.id("financeCompanyForwardSetOffRequests"),
  handler: async (ctx, args) => {
    const { user } = await requireTenantAuth(ctx, args.orgId, NEEDS_SET_OFF_PERMS);
    const app = await requireOwnedRow(ctx, args.orgId, "financeApplications", args.applicationId, APPLICATION_NOT_FOUND);
    await assertNoFinancierStepOnCashDeal(ctx, app);
    const adviceReference = cleanText(args.adviceReference, MAX_TEXT_CHARS);
    const reason = cleanText(args.reason, MAX_TEXT_CHARS);
    const idempotencyKey = cleanText(args.idempotencyKey, MAX_KEY_CHARS);

    // A retried request replays; the same key for different content is not a retry.
    const replay = await ctx.db
      .query("financeCompanyForwardSetOffRequests")
      .withIndex("by_org_idempotency", (q) => q.eq("orgId", args.orgId).eq("idempotencyKey", idempotencyKey))
      .unique();
    if (replay !== null) {
      if (
        replay.applicationId !== app._id ||
        replay.requestedBy !== user._id ||
        replay.amountMinor !== args.expectedAmountMinor ||
        replay.adviceReference !== adviceReference ||
        replay.reason !== reason
      ) {
        refuseSetOff("FORWARD_SET_OFF_REQUEST_STATE");
      }
      return replay._id;
    }
    const pending = await ctx.db
      .query("financeCompanyForwardSetOffRequests")
      .withIndex("by_org_application_status", (q) => q.eq("orgId", args.orgId).eq("applicationId", app._id).eq("status", "PENDING"))
      .first();
    if (pending !== null) refuseSetOff("FORWARD_SET_OFF_REQUEST_PENDING");

    const now = Date.now();
    const facts = await assertSetOffEligible(ctx, app, now);
    if (args.expectedAmountMinor !== facts.forwardDueMinor) refuseSetOff("FORWARD_SET_OFF_STALE");
    const requestId = await ctx.db.insert("financeCompanyForwardSetOffRequests", {
      orgId: args.orgId,
      applicationId: app._id,
      status: "PENDING",
      amountMinor: facts.forwardDueMinor,
      currency: facts.receivable.currency,
      adviceReference,
      reason,
      idempotencyKey,
      requestedBy: user._id,
      requestedAt: now,
    });
    await auditLog(ctx, {
      orgId: args.orgId,
      actorId: user._id,
      actionType: "REQUEST_FINANCE_FORWARD_SET_OFF",
      resourceType: "financeApplications",
      resourceId: app._id,
      description: `Set-off of the payment to the finance company requested: ${reason}`,
      after: { requestId, amountMinor: facts.forwardDueMinor, adviceReference },
      idempotencyKey,
    });
    return requestId;
  },
});

export const approveFinanceCompanyForwardSetOff = mutation({
  args: {
    orgId: v.id("organizations"),
    requestId: v.id("financeCompanyForwardSetOffRequests"),
    /** The amount the approver REVIEWED; the server re-derives the amount due and refuses a difference. */
    expectedAmountMinor: v.number(),
  },
  returns: v.object({
    forwardId: v.id("financeCompanyForwards"),
    version: v.number(),
    paymentId: v.id("canonicalPayments"),
    allocationId: v.id("paymentAllocations"),
  }),
  handler: async (ctx, args) => {
    const auth = await requireTenantAuth(ctx, args.orgId, NEEDS_SET_OFF_PERMS);
    const request: SetOffRequest = await requireOwnedRow(ctx, args.orgId, "financeCompanyForwardSetOffRequests", args.requestId, REQUEST_NOT_FOUND);
    // Two people, no owner exemption, and never from a support (impersonation) session.
    if (auth.membership.impersonationGrantId || request.requestedBy === auth.user._id) {
      refuseSetOff("FORWARD_SET_OFF_SECOND_PERSON");
    }
    if (request.status === "APPROVED") {
      // A retried approval by the same approver replays what it did; anyone else finds a decided request.
      if (
        request.decidedBy !== auth.user._id ||
        request.amountMinor !== args.expectedAmountMinor ||
        request.forwardId === undefined ||
        request.version === undefined ||
        request.paymentId === undefined ||
        request.allocationId === undefined
      ) {
        refuseSetOff("FORWARD_SET_OFF_REQUEST_STATE");
      }
      return { forwardId: request.forwardId, version: request.version, paymentId: request.paymentId, allocationId: request.allocationId };
    }
    if (request.status !== "PENDING") refuseSetOff("FORWARD_SET_OFF_REQUEST_STATE");
    if (args.expectedAmountMinor !== request.amountMinor) refuseSetOff("FORWARD_SET_OFF_STALE");
    const approved = await approveSetOff(ctx, { request, approverId: auth.user._id });
    return { forwardId: approved.forwardId, version: approved.version, paymentId: approved.paymentId, allocationId: approved.allocationId };
  },
});

export const cancelFinanceCompanyForwardSetOffRequest = mutation({
  args: {
    orgId: v.id("organizations"),
    requestId: v.id("financeCompanyForwardSetOffRequests"),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    // The requester, or anyone holding the door's own permissions, may withdraw a pending request.
    const { user } = await requireTenantAuth(ctx, args.orgId, NEEDS_SET_OFF_PERMS);
    const request: SetOffRequest = await requireOwnedRow(ctx, args.orgId, "financeCompanyForwardSetOffRequests", args.requestId, REQUEST_NOT_FOUND);
    if (request.status !== "PENDING") refuseSetOff("FORWARD_SET_OFF_REQUEST_STATE");
    const now = Date.now();
    await ctx.db.patch(request._id, { status: "CANCELLED", decidedBy: user._id, decidedAt: now });
    await auditLog(ctx, {
      orgId: args.orgId,
      actorId: user._id,
      actionType: "CANCEL_FINANCE_FORWARD_SET_OFF_REQUEST",
      resourceType: "financeApplications",
      resourceId: request.applicationId,
      description: "Set-off request withdrawn",
      after: { requestId: request._id, amountMinor: request.amountMinor, requestedBy: request.requestedBy },
    });
    return null;
  },
});

/**
 * SCRUM-968 PR 2 (round 2): the receipts recorded against ONE sale invoice, with what the caller may do to each. READ-ONLY.
 *
 * A `collectionPayments` row carries no link to the sale (its `saleId` is not how the receipt doors tie a payment to an
 * invoice). The real link is the invoice claim: `recordPayment` with `invoiceSaleId` creates a receipt movement and an
 * `invoiceReceiptApplications` row (sale, movement, status). This reads that link through `by_org_sale_status`, then the
 * movement's payment. A void leaves the claim CANCELLED or REVERSED and the payment VOIDED, so all four statuses are read: a
 * voided receipt stays visible, not voidable. A receipt whose claim was released (payment still POSTED, no live claim) is no
 * longer against this invoice and is not listed.
 *
 * The void mode is `receiptVoidRefusal`, the same pure rule `voidSaleInvoiceReceipt` judges on, fed the same facts, plus the
 * door's own checks (manage:finance, a real session, the pilot switch, a cash sale). Display only: the mutation re-judges.
 *
 * Precedent: `listRetainedCreditRefundRequests` (retainedCreditRefunds.ts) for the finance listing and its permission.
 */
import { v } from "convex/values";
import { query } from "./_generated/server";
import type { Doc } from "./_generated/dataModel";
import { saleIsCashCompletion } from "./utils/cashSalePilotGate";
import { areSaleInvoiceReceiptDoorsDisabled } from "./utils/customerCreditPayoutContainment";
import { isSystemOwnerRole, PERMISSIONS } from "./utils/permissions";
import { loadReceiptVoidFacts, receiptVoidRefusal, RECEIPT_VOID_READ_LIMIT } from "./utils/receiptVoidEligibility";
import { receiptVoidPeriodRefusal, receiptVoidPlanRefusal } from "./utils/receiptVoidPlanning";
import { requireTenantAuth } from "./utils/tenancy";

const receiptViewValidator = v.object({
  collectionPaymentId: v.id("collectionPayments"),
  amountMinor: v.number(),
  currency: v.string(),
  receivedAt: v.number(),
  status: v.union(v.literal("POSTED"), v.literal("VOIDED")),
  voidMode: v.union(v.literal("MAY_VOID"), v.literal("OWNER_SELF"), v.literal("OWN_RECEIPT"), v.literal("NOT_VOIDABLE")),
  voidedAsOwnerSelf: v.boolean(),
  /** Additive to the screens' `SaleInvoiceReceiptView`: who recorded the receipt (a member of this organisation), or null. */
  recordedByName: v.union(v.string(), v.null()),
});
type ReceiptView = typeof receiptViewValidator.type;

const listValidator = v.object({
  receipts: v.array(receiptViewValidator),
  /** True when a status held more claims than one read returns: the list is then incomplete and no void is offered. */
  truncated: v.boolean(),
});
type ReceiptList = typeof listValidator.type;

export const listSaleInvoiceReceipts = query({
  args: { orgId: v.id("organizations"), saleId: v.id("sales") },
  returns: listValidator,
  handler: async (ctx, args): Promise<ReceiptList> => {
    const { user, membership, role } = await requireTenantAuth(ctx, args.orgId, [PERMISSIONS.VIEW_FINANCE]);
    const sale = await ctx.db.get(args.saleId);
    if (!sale || sale.orgId !== args.orgId) return { receipts: [], truncated: false };

    const movementIds = new Set<Doc<"receiptMovements">["_id"]>();
    const liveMovementIds = new Set<Doc<"receiptMovements">["_id"]>();
    const liveClaims: Doc<"invoiceReceiptApplications">[] = [];
    let truncated = false;
    let liveTruncated = false;
    for (const status of ["PENDING", "ACTIVE", "REVERSED", "CANCELLED"] as const) {
      const read = await ctx.db
        .query("invoiceReceiptApplications")
        .withIndex("by_org_sale_status", (q) => q.eq("orgId", args.orgId).eq("saleId", sale._id).eq("status", status))
        .order("desc")
        .take(RECEIPT_VOID_READ_LIMIT + 1);
      const claims = read.slice(0, RECEIPT_VOID_READ_LIMIT);
      if (read.length > RECEIPT_VOID_READ_LIMIT) {
        truncated = true;
        if (status === "PENDING" || status === "ACTIVE") liveTruncated = true;
      }
      for (const claim of claims) {
        movementIds.add(claim.receiptMovementId);
        if (status === "PENDING" || status === "ACTIVE") {
          liveMovementIds.add(claim.receiptMovementId);
          liveClaims.push(claim);
        }
      }
    }

    // The door's own checks, not the receipt's: one answer for every row. The door admits the system owner without the permission
    // (requireTenantAuth), refuses an impersonated session and a closed period (receiptVoidPeriodRefusal, the void's own check).
    const callerIsSystemOwner = isSystemOwnerRole(role);
    const mayVoid =
      (callerIsSystemOwner || role.permissions.includes(PERMISSIONS.MANAGE_FINANCE)) &&
      membership.impersonationGrantId === undefined &&
      !areSaleInvoiceReceiptDoorsDisabled() &&
      !liveTruncated &&
      (await saleIsCashCompletion(ctx, sale)) &&
      (await receiptVoidPeriodRefusal(ctx, args.orgId, Date.now())) === null;

    const rows: Array<{ createdAt: number; view: ReceiptView }> = [];
    for (const movementId of movementIds) {
      const movement = await ctx.db.get(movementId);
      if (!movement || movement.orgId !== args.orgId) continue;
      const payment = await ctx.db.get(movement.collectionPaymentId);
      if (!payment || payment.orgId !== args.orgId) continue;
      const voided = payment.status === "VOIDED";
      const posted = payment.status === "POSTED" && liveMovementIds.has(movementId);
      if (!voided && !posted) continue;

      let voidMode: ReceiptView["voidMode"] = "NOT_VOIDABLE";
      if (posted && mayVoid) {
        const { facts, movement: factsMovement } = await loadReceiptVoidFacts(ctx, {
          orgId: args.orgId, sale, payment, callerId: user._id, callerIsSystemOwner, liveClaims,
        });
        const refusal = receiptVoidRefusal(facts);
        if (refusal === null) {
          // The void also refuses a lineage it cannot unwind within its bound; offer it only when the same plan reads accept.
          const planRefusal = factsMovement ? await receiptVoidPlanRefusal(ctx, args.orgId, factsMovement, sale) : "RECEIPT_VOID_NOT_ELIGIBLE";
          if (planRefusal === null) voidMode = facts.isOwn ? "OWNER_SELF" : "MAY_VOID";
        } else if (refusal === "RECEIPT_VOID_SELF_REFUSED") voidMode = "OWN_RECEIPT";
      }
      const recorder = await ctx.db.get(payment.cashierId);
      const recorderMember = recorder
        ? await ctx.db.query("memberships").withIndex("by_org_user", (q) => q.eq("orgId", args.orgId).eq("userId", recorder._id)).first()
        : null;
      rows.push({
        createdAt: payment.createdAt,
        view: {
          collectionPaymentId: payment._id,
          // The payment amount in minor units of the receipt's own currency (the movement is the money authority).
          amountMinor: movement.receivedMinor,
          currency: movement.currency,
          receivedAt: payment.paymentDate,
          status: voided ? "VOIDED" : "POSTED",
          voidMode,
          voidedAsOwnerSelf: payment.voidedAsOwnerSelf === true,
          recordedByName: recorder && recorderMember ? (recorder.name ?? null) : null,
        },
      });
    }
    return { receipts: rows.sort((a, b) => b.createdAt - a.createdAt).map((row) => row.view), truncated };
  },
});

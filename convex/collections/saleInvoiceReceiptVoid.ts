import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";
import { planActiveInvoiceReceiptReversal, reverseActiveInvoiceReceiptApplications } from "../accounting/invoiceReceiptActivation";
import { cancelOpenRefundRequestsForMovement, cancelPendingInvoiceReceiptsForMovement } from "../accounting/invoiceReceiptReservation";
import { planReceiptRevocation, retireReceiptRevocationState } from "../accounting/receiptMovement";
import { rehydrateReceiptOccurrence } from "../accounting/receiptOccurrence";
import { getOrgCurrency, revokeReceiptApplicationOccurrence, revokeReceiptOccurrence } from "../accounting/workflowHooks";
import { getOpenPeriodForDate } from "../utils/postingPeriod";
import { writeAuditLog } from "../utils/auditLog";
import { assertSaleInvoiceReceiptSaleIsCash } from "../utils/cashSalePilotGate";
import { assertSaleInvoiceReceiptDoorsAllowed } from "../utils/customerCreditPayoutContainment";
import { runWithIdempotency } from "../utils/idempotency";
import { isSystemOwnerRole, PERMISSIONS } from "../utils/permissions";
import { refuseReceiptVoid } from "../utils/receiptVoidMessages";
import { reopenLegacyReceivableDebt } from "./receivableState";
import { requireOwnedRow, requireTenantAuth } from "../utils/tenancy";
import { reverseAllocation } from "../utils/subledgerAllocations";

const REASON_MAX = 500;
const LEGACY_ROWS_READ_LIMIT = 50;

/**
 * SCRUM-968 PR 2: voids ONE payment recorded against a cash sale's invoice and undoes everything it wrote, in the
 * `returnClearedCheque` order: open refund requests, the invoice claim or application, the receipt occurrence, the receipt's
 * own allocations, the collection payment, its canonical payment and its legacy ledger row. Net general-ledger effect is zero,
 * dated today (a closed period refuses inside the posting engine and rolls everything back).
 *
 * The commission hold needs no write: it is derived live from the invoice position, so reopening the invoice holds the
 * commission again by itself.
 */
export async function voidSaleInvoiceReceiptHandler(
  ctx: MutationCtx,
  args: {
    orgId: Id<"organizations">;
    saleId: Id<"sales">;
    collectionPaymentId: Id<"collectionPayments">;
    reason: string;
    idempotencyKey: string;
  }
): Promise<null> {
  const { user, membership, role } = await requireTenantAuth(ctx, args.orgId, [PERMISSIONS.MANAGE_FINANCE]);
  assertSaleInvoiceReceiptDoorsAllowed();
  if (membership.impersonationGrantId) refuseReceiptVoid("RECEIPT_VOID_SESSION_REFUSED");
  const reason = args.reason.trim();
  if (reason.length === 0 || reason.length > REASON_MAX) refuseReceiptVoid("RECEIPT_VOID_NOT_ELIGIBLE");
  return await runWithIdempotency(
    ctx,
    {
      orgId: args.orgId,
      operation: "collections.voidSaleInvoiceReceipt",
      economic: true,
      idempotencyKey: args.idempotencyKey,
      actorId: user._id,
      fingerprint: JSON.stringify({ saleId: args.saleId, collectionPaymentId: args.collectionPaymentId, reason }),
    },
    async () => {
      const sale = await requireOwnedRow(ctx, args.orgId, "sales", args.saleId);
      await assertSaleInvoiceReceiptSaleIsCash(ctx, sale);
      const payment = await requireOwnedRow(ctx, args.orgId, "collectionPayments", args.collectionPaymentId);
      // Only a plain customer receipt recorded against this sale's invoice: not a cheque (its own return flow), not bound to a
      // legacy receivable, and in the sale's customer.
      if (
        payment.status !== "POSTED" || payment.direction !== "IN" || payment.chequeId !== undefined ||
        payment.receivableId !== undefined || payment.customerId !== sale.customerId
      ) {
        return refuseReceiptVoid("RECEIPT_VOID_NOT_ELIGIBLE");
      }
      if (payment.reconciliationId !== undefined) return refuseReceiptVoid("RECEIPT_VOID_NOT_ELIGIBLE");

      const movement = await ctx.db
        .query("receiptMovements")
        .withIndex("by_org_payment", (q) => q.eq("orgId", args.orgId).eq("collectionPaymentId", payment._id))
        .unique();
      if (!movement) return refuseReceiptVoid("RECEIPT_VOID_NOT_ELIGIBLE");
      const claim = await ctx.db
        .query("invoiceReceiptApplications")
        .withIndex("by_org_sale_status", (q) => q.eq("orgId", args.orgId).eq("saleId", sale._id).eq("status", "PENDING"))
        .take(LEGACY_ROWS_READ_LIMIT);
      const active = await ctx.db
        .query("invoiceReceiptApplications")
        .withIndex("by_org_sale_status", (q) => q.eq("orgId", args.orgId).eq("saleId", sale._id).eq("status", "ACTIVE"))
        .take(LEGACY_ROWS_READ_LIMIT);
      if (![...claim, ...active].some((row) => row.receiptMovementId === movement._id)) {
        return refuseReceiptVoid("RECEIPT_VOID_NOT_ELIGIBLE");
      }

      // The voider differs from the cashier; only the system OWNER, in a real (non-impersonated) session, may void their own.
      const isOwn = user._id === payment.cashierId;
      if (isOwn && !isSystemOwnerRole(role)) return refuseReceiptVoid("RECEIPT_VOID_SELF_REFUSED");

      const executedRefund = await ctx.db
        .query("retainedCreditRefundRequests")
        .withIndex("by_org_movement_status", (q) => q.eq("orgId", args.orgId).eq("receiptMovementId", movement._id).eq("status", "EXECUTED"))
        .first();
      if (executedRefund) return refuseReceiptVoid("RECEIPT_VOID_AFTER_CREDIT_REFUND");

      const legacy = await findLegacyLedgerRow(ctx, args.orgId, payment);
      if (legacy === null) return refuseReceiptVoid("RECEIPT_VOID_NOT_ELIGIBLE");

      const now = Date.now();
      // The reversal must post today: with no open period the engine would only QUEUE it, leaving the receipt voided and the
      // ledger not. Refused before the first write so net GL effect is zero and dated today, or nothing happens.
      if ((await getOpenPeriodForDate(ctx, args.orgId, now)) === null) return refuseReceiptVoid("RECEIPT_VOID_PERIOD_CLOSED");
      await cancelOpenRefundRequestsForMovement(ctx, {
        orgId: args.orgId, receiptMovementId: movement._id, actorId: user._id,
        reason: "Cancelled automatically: the source receipt was voided.",
      });
      const plan = await planReceiptRevocation(ctx, { orgId: args.orgId, movement });
      const invoicePlan = await planActiveInvoiceReceiptReversal(ctx, args.orgId, movement);
      // Both plans together may not exceed what the receipt held: a lineage that does is one this void cannot prove (the
      // returned-cheque unwind enforces the same bound).
      if (
        plan.applications.length + invoicePlan.applications.length > 100 ||
        plan.totalApplicationMinor + invoicePlan.totalMinor > movement.initialUnappliedMinor
      ) {
        return refuseReceiptVoid("RECEIPT_VOID_NOT_ELIGIBLE");
      }
      const currency = await getOrgCurrency(ctx, args.orgId);
      for (const unwind of plan.applications) {
        await revokeReceiptApplicationOccurrence(ctx, {
          orgId: args.orgId, application: unwind.application, reason, actorId: user._id, reversalDate: now,
        });
        await reverseAllocation(ctx, { orgId: args.orgId, allocationId: unwind.allocationId, actorId: user._id });
        // Retained credit this receipt later spent on another debt relieved that debt's legacy row too (applyPostedPayment).
        await reopenLegacyReceivableDebt(ctx, { orgId: args.orgId, receivableId: unwind.receivableId, amountMinor: unwind.amountMinor, currency, now });
      }
      await reverseActiveInvoiceReceiptApplications(ctx, {
        orgId: args.orgId, applications: invoicePlan.applications, actorId: user._id, reason, reversalDate: now,
      });
      await revokeReceiptOccurrence(ctx, {
        identity: rehydrateReceiptOccurrence({ orgId: args.orgId, snapshot: movement.occurrence }),
        reversalDate: now, reason, actorId: user._id,
      });
      for (const allocationId of plan.initialAllocationIds) {
        await reverseAllocation(ctx, { orgId: args.orgId, allocationId, actorId: user._id });
      }
      await cancelPendingInvoiceReceiptsForMovement(ctx, args.orgId, movement._id);
      await retireReceiptRevocationState(ctx, { orgId: args.orgId, plan });

      if (payment.canonicalPaymentId) await ctx.db.patch(payment.canonicalPaymentId, { status: "VOIDED" });
      await ctx.db.patch(legacy._id, { isDeleted: true });
      await ctx.db.patch(payment._id, {
        status: "VOIDED", voidedAt: now, voidedBy: user._id, ...(isOwn ? { voidedAsOwnerSelf: true } : {}),
      });
      await writeAuditLog(ctx, user, {
        action: isOwn ? "VOID_OWN_SALE_INVOICE_RECEIPT" : "VOID_SALE_INVOICE_RECEIPT",
        orgId: args.orgId,
        targetTable: "collectionPayments",
        targetId: payment._id,
        before: { status: "POSTED", amount: payment.amount },
        after: { status: "VOIDED", saleId: sale._id, reason },
      });
      return null;
    }
  );
}

/** The legacy COLLECTION_PAYMENT ledger row this receipt wrote, found exactly (date, amount, receipt key); absent = refuse. */
async function findLegacyLedgerRow(
  ctx: MutationCtx,
  orgId: Id<"organizations">,
  payment: Doc<"collectionPayments">
): Promise<Doc<"transactions"> | null> {
  if (payment.idempotencyKey === undefined) return null;
  const rows = await ctx.db
    .query("transactions")
    .withIndex("by_org_category_type_deleted_date", (q) =>
      q.eq("orgId", orgId).eq("category", "COLLECTION_PAYMENT").eq("type", "IN").eq("isDeleted", undefined).eq("date", payment.paymentDate))
    .take(LEGACY_ROWS_READ_LIMIT);
  const match = rows.filter((row) => row.idempotencyKey === payment.idempotencyKey && row.amount === payment.amount);
  return match.length === 1 ? match[0] : null;
}

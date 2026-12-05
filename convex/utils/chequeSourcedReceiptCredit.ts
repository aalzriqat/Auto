import type { Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import {
  isSaleInvoiceChequeDisabled,
  SALE_INVOICE_CHEQUE_REFUSALS,
} from "./customerCreditPayoutContainment";
import { AppErrorCode, throwAppError } from "./errors";

/**
 * SCRUM-968 PR 4 round 2: while cheque use against a sale invoice is shut, credit that came from a cheque may not
 * reserve or activate a sale-invoice claim. A cleared cheque has no bank-return exit in the pilot (`returnCheque`,
 * `returnClearedCheque` and the receipt void all refuse), so a claim on its credit could never be unwound.
 *
 * The source of a credit is read from the immutable records, never from the caller: receipt movement ->
 * its collection payment (`chequeId`, `method`) and its retained position (`sourceChequeId` lineage). Only a
 * payment that is provably not a cheque is allowed; everything else fails closed: a missing or foreign movement,
 * payment or position, a payment carrying `chequeId` or lineage, and the methods CHEQUE, DEPOSIT_APPLIED, REFUND
 * and OTHER (their origin is not a bank-confirmed cash or transfer receipt).
 */
const NON_CHEQUE_METHODS: ReadonlySet<string> = new Set(["CASH", "BANK_TRANSFER", "CARD", "PAYMENT_LINK"]);

/** True when the credit of this receipt movement came from a cheque, or its source cannot be proven not to. */
export async function isChequeSourcedReceiptCredit(
  ctx: QueryCtx | MutationCtx,
  orgId: Id<"organizations">,
  receiptMovementId: Id<"receiptMovements">
): Promise<boolean> {
  const movement = await ctx.db.get(receiptMovementId);
  if (!movement || movement.orgId !== orgId) return true;
  const payment = await ctx.db.get(movement.collectionPaymentId);
  if (!payment || payment.orgId !== orgId || payment.chequeId !== undefined || !NON_CHEQUE_METHODS.has(payment.method)) return true;
  const position = await ctx.db
    .query("receiptRetainedPositions")
    .withIndex("by_org_movement", (q) => q.eq("orgId", orgId).eq("receiptMovementId", receiptMovementId))
    .first();
  return !position || position.sourceChequeId !== undefined;
}

/** Refuses (nothing changed) a reserve or activate on cheque-sourced credit while the cheque switch is on. Call BEFORE any write. */
export async function refuseChequeSourcedReceiptCredit(
  ctx: QueryCtx | MutationCtx,
  orgId: Id<"organizations">,
  receiptMovementId: Id<"receiptMovements">,
  disabled: boolean = isSaleInvoiceChequeDisabled()
): Promise<void> {
  if (disabled && (await isChequeSourcedReceiptCredit(ctx, orgId, receiptMovementId))) {
    throwAppError(AppErrorCode.SALE_INVOICE_CHEQUE_DISABLED, SALE_INVOICE_CHEQUE_REFUSALS.SALE_INVOICE_CHEQUE_DISABLED);
  }
}
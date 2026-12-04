import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { paidCommissionBlocksInvoiceReopen } from "./commissionBalanceHold";
import type { ReceiptVoidMessageCode } from "./receiptVoidMessages";

/** Bound on every index read below; a lineage larger than this cannot be judged exactly, so it is refused. */
export const RECEIPT_VOID_READ_LIMIT = 50;

/** Everything `voidSaleInvoiceReceipt` and the receipt list judge a void on. All of it is read, none of it is assumed. */
export type ReceiptVoidFacts = {
  payment: Doc<"collectionPayments">;
  sale: Doc<"sales">;
  /** A receipt movement exists for the payment. */
  movementFound: boolean;
  /** A PENDING or ACTIVE invoice claim of this sale points at that movement. */
  liveClaimFound: boolean;
  /** The caller recorded the receipt. */
  isOwn: boolean;
  /** The caller holds the system owner role. */
  isSystemOwner: boolean;
  /** An executed customer payout already took part of this receipt back. */
  executedRefund: boolean;
  /** A commission of the sale was already paid and voiding would leave its invoice unsettled again (no clawback exists). */
  commissionPaid: boolean;
  /** The legacy ledger row this receipt wrote is found exactly. */
  legacyRowFound: boolean;
};

/** The part of the rule that needs only the payment and the sale. */
export function receiptVoidRecordRefusal(payment: Doc<"collectionPayments">, sale: Doc<"sales">): ReceiptVoidMessageCode | null {
  // Only a plain customer receipt recorded against this sale's invoice: not a cheque (its own return flow), not bound to a
  // legacy receivable, and in the sale's customer.
  if (
    payment.status !== "POSTED" || payment.direction !== "IN" || payment.chequeId !== undefined ||
    payment.receivableId !== undefined || payment.customerId !== sale.customerId
  ) {
    return "RECEIPT_VOID_NOT_ELIGIBLE";
  }
  if (payment.reconciliationId !== undefined) return "RECEIPT_VOID_NOT_ELIGIBLE";
  return null;
}

/**
 * SCRUM-968 PR 2: the one rule of "may this receipt be voided by this caller", shared by the void mutation and the receipt list so
 * the screen can never offer what the server refuses. Pure: it reads nothing. Order is the order the refusals are reported in.
 *
 * It does not judge the caller's permission, the pilot switch, impersonation or the open period: those are the door's own checks.
 */
export function receiptVoidRefusal(facts: ReceiptVoidFacts): ReceiptVoidMessageCode | null {
  const record = receiptVoidRecordRefusal(facts.payment, facts.sale);
  if (record !== null) return record;
  if (!facts.movementFound || !facts.liveClaimFound) return "RECEIPT_VOID_NOT_ELIGIBLE";
  // The voider differs from the cashier; only the system OWNER may void their own.
  if (facts.isOwn && !facts.isSystemOwner) return "RECEIPT_VOID_SELF_REFUSED";
  if (facts.executedRefund) return "RECEIPT_VOID_AFTER_CREDIT_REFUND";
  if (facts.commissionPaid) return "RECEIPT_VOID_COMMISSION_PAID";
  if (!facts.legacyRowFound) return "RECEIPT_VOID_NOT_ELIGIBLE";
  return null;
}

/** Bound on the same-day collection ledger rows read to prove one row is the only match; more than this cannot be proven, so it is refused. */
const LEGACY_ROW_SCAN_LIMIT = 200;

/** The legacy COLLECTION_PAYMENT ledger row this receipt wrote, found exactly (date, amount, receipt key); absent = refuse. */
export async function findLegacyLedgerRow(
  ctx: QueryCtx | MutationCtx,
  orgId: Id<"organizations">,
  payment: Doc<"collectionPayments">
): Promise<Doc<"transactions"> | null> {
  if (payment.idempotencyKey === undefined) return null;
  const rows = await ctx.db
    .query("transactions")
    .withIndex("by_org_category_type_deleted_date", (q) =>
      q.eq("orgId", orgId).eq("category", "COLLECTION_PAYMENT").eq("type", "IN").eq("isDeleted", undefined).eq("date", payment.paymentDate))
    .take(LEGACY_ROW_SCAN_LIMIT + 1);
  // One more than the bound is behind a full page: a second matching row could be hidden, so uniqueness cannot be proven (fail closed).
  if (rows.length > LEGACY_ROW_SCAN_LIMIT) return null;
  const match = rows.filter((row) => row.idempotencyKey === payment.idempotencyKey && row.amount === payment.amount);
  return match.length === 1 ? match[0] : null;
}

/**
 * Reads the facts for one receipt of one sale, stopping at the first fact that already decides the verdict (so a refused
 * receipt costs as few reads as the old inline checks did). `movement` and `legacy` are returned for the caller that goes on to
 * write.
 */
export async function loadReceiptVoidFacts(
  ctx: QueryCtx | MutationCtx,
  args: {
    orgId: Id<"organizations">;
    sale: Doc<"sales">;
    payment: Doc<"collectionPayments">;
    callerId: Id<"users">;
    callerIsSystemOwner: boolean;
    /** The sale's PENDING and ACTIVE invoice claims when the caller has already read them (the receipt list), so they are not read again per receipt. */
    liveClaims?: readonly Doc<"invoiceReceiptApplications">[];
  }
): Promise<{ facts: ReceiptVoidFacts; movement: Doc<"receiptMovements"> | null; legacy: Doc<"transactions"> | null }> {
  const { orgId, sale, payment } = args;
  const facts: ReceiptVoidFacts = {
    payment, sale, movementFound: false, liveClaimFound: false, executedRefund: false, commissionPaid: false, legacyRowFound: false,
    isOwn: args.callerId === payment.cashierId, isSystemOwner: args.callerIsSystemOwner,
  };
  if (receiptVoidRecordRefusal(payment, sale) !== null) return { facts, movement: null, legacy: null };

  const movement = await ctx.db
    .query("receiptMovements")
    .withIndex("by_org_payment", (q) => q.eq("orgId", orgId).eq("collectionPaymentId", payment._id))
    .unique();
  if (!movement) return { facts, movement: null, legacy: null };
  facts.movementFound = true;
  if (args.liveClaims !== undefined) {
    facts.liveClaimFound = args.liveClaims.some((row) => row.receiptMovementId === movement._id);
  } else {
    for (const status of ["PENDING", "ACTIVE"] as const) {
      const claims = await ctx.db
        .query("invoiceReceiptApplications")
        .withIndex("by_org_sale_status", (q) => q.eq("orgId", orgId).eq("saleId", sale._id).eq("status", status))
        .take(RECEIPT_VOID_READ_LIMIT);
      if (claims.some((row) => row.receiptMovementId === movement._id)) facts.liveClaimFound = true;
    }
  }
  if (!facts.liveClaimFound) return { facts, movement, legacy: null };

  const executedRefund = await ctx.db
    .query("retainedCreditRefundRequests")
    .withIndex("by_org_movement_status", (q) => q.eq("orgId", orgId).eq("receiptMovementId", movement._id).eq("status", "EXECUTED"))
    .first();
  facts.executedRefund = executedRefund !== null;
  facts.commissionPaid = await paidCommissionBlocksInvoiceReopen(ctx, sale);
  const legacy = await findLegacyLedgerRow(ctx, orgId, payment);
  facts.legacyRowFound = legacy !== null;
  return { facts, movement, legacy };
}

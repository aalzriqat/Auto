import { ConvexError } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { planActiveInvoiceReceiptReversal } from "../accounting/invoiceReceiptActivation";
import { planReceiptRevocation } from "../accounting/receiptMovement";
import { paidCommissionBlocksInvoiceReopen } from "./commissionBalanceHold";
import { getOpenPeriodForDate } from "./postingPeriod";
import type { ReceiptVoidMessageCode } from "./receiptVoidMessages";

/** The most applications one void may unwind in a single transaction (both plans together). */
export const RECEIPT_VOID_MAX_APPLICATIONS = 100;

type Ctx = QueryCtx | MutationCtx;

/**
 * SCRUM-968 flip blocker 4: the two checks of `voidSaleInvoiceReceipt` that are not facts of the receipt, written once so the
 * receipt list judges them with the very same code and can never offer a void the server refuses.
 */

/** The reversal must post today: with no open period the engine would only QUEUE it, leaving the receipt voided and the ledger not. */
export async function receiptVoidPeriodRefusal(ctx: Ctx, orgId: Id<"organizations">, now: number): Promise<ReceiptVoidMessageCode | null> {
  return (await getOpenPeriodForDate(ctx, orgId, now)) === null ? "RECEIPT_VOID_PERIOD_CLOSED" : null;
}

/** The read-only unwind plans of one receipt, as the void reads them. Writes nothing; throws a ConvexError for a lineage it cannot prove. */
export async function readReceiptVoidPlans(ctx: Ctx, orgId: Id<"organizations">, movement: Doc<"receiptMovements">) {
  const plan = await planReceiptRevocation(ctx, { orgId, movement });
  const invoicePlan = await planActiveInvoiceReceiptReversal(ctx, orgId, movement);
  return { plan, invoicePlan };
}

/**
 * What the void judges on the lineage it has read, before its first write, and what the receipt list asks with the same code:
 * both plans together may not exceed what the receipt held (the returned-cheque unwind enforces the same bound), and no invoice
 * the void REOPENS may have a commission already paid. The void reverses every active invoice application of the movement, so
 * the sales judged are all the sales of the plan, not only the one the caller named (SCRUM-968 seat-2 B1).
 */
export async function receiptVoidPlansRefusal(
  ctx: Ctx,
  orgId: Id<"organizations">,
  movement: Doc<"receiptMovements">,
  namedSale: Doc<"sales">,
  plans: Awaited<ReturnType<typeof readReceiptVoidPlans>>
): Promise<ReceiptVoidMessageCode | null> {
  if (
    plans.plan.applications.length + plans.invoicePlan.applications.length > RECEIPT_VOID_MAX_APPLICATIONS ||
    plans.plan.totalApplicationMinor + plans.invoicePlan.totalMinor > movement.initialUnappliedMinor
  ) {
    return "RECEIPT_VOID_NOT_ELIGIBLE";
  }
  const judged = new Set<Id<"sales">>([namedSale._id]); // the named sale's commission is already a fact of the receipt
  for (const { application } of plans.invoicePlan.applications) {
    if (judged.has(application.saleId)) continue;
    judged.add(application.saleId);
    const sale = await ctx.db.get(application.saleId);
    // A reopened invoice that cannot be loaded, or is another organisation's, cannot be proven free of a paid commission.
    if (sale === null || sale.orgId !== orgId) return "RECEIPT_VOID_NOT_ELIGIBLE";
    if (await paidCommissionBlocksInvoiceReopen(ctx, sale)) return "RECEIPT_VOID_COMMISSION_PAID";
  }
  return null;
}

/** What the receipt list asks: would the void's plan reads refuse this receipt? A lineage the plan cannot prove is a refusal. */
export async function receiptVoidPlanRefusal(
  ctx: Ctx,
  orgId: Id<"organizations">,
  movement: Doc<"receiptMovements">,
  namedSale: Doc<"sales">
): Promise<ReceiptVoidMessageCode | null> {
  try {
    return await receiptVoidPlansRefusal(ctx, orgId, movement, namedSale, await readReceiptVoidPlans(ctx, orgId, movement));
  } catch (error) {
    if (error instanceof ConvexError) return "RECEIPT_VOID_NOT_ELIGIBLE";
    throw error;
  }
}

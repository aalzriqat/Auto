import { ConvexError } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { planActiveInvoiceReceiptReversal } from "../accounting/invoiceReceiptActivation";
import { planReceiptRevocation } from "../accounting/receiptMovement";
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
 * Both plans together may not exceed what the receipt held: a lineage that does is one this void cannot prove (the returned-cheque
 * unwind enforces the same bound).
 */
export function receiptVoidPlansTooLarge(
  plans: Awaited<ReturnType<typeof readReceiptVoidPlans>>,
  movement: Pick<Doc<"receiptMovements">, "initialUnappliedMinor">
): boolean {
  return (
    plans.plan.applications.length + plans.invoicePlan.applications.length > RECEIPT_VOID_MAX_APPLICATIONS ||
    plans.plan.totalApplicationMinor + plans.invoicePlan.totalMinor > movement.initialUnappliedMinor
  );
}

/** What the receipt list asks: would the void's plan reads refuse this receipt? A lineage the plan cannot prove is a refusal. */
export async function receiptVoidPlanRefusal(
  ctx: Ctx,
  orgId: Id<"organizations">,
  movement: Doc<"receiptMovements">
): Promise<ReceiptVoidMessageCode | null> {
  try {
    return receiptVoidPlansTooLarge(await readReceiptVoidPlans(ctx, orgId, movement), movement) ? "RECEIPT_VOID_NOT_ELIGIBLE" : null;
  } catch (error) {
    if (error instanceof ConvexError) return "RECEIPT_VOID_NOT_ELIGIBLE";
    throw error;
  }
}

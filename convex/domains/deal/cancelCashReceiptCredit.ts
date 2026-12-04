import type { Doc, Id } from "../../_generated/dataModel";
import type { MutationCtx } from "../../_generated/server";
import { planSaleInvoiceReceiptReversal } from "../../accounting/invoiceReceiptActivation";
import { disposeActiveSaleInvoiceReceipts } from "../../accounting/invoiceReceiptDisposition";
import { PERMISSIONS } from "../../utils/permissions";
import { requireTenantAuth } from "../../utils/tenancy";

/**
 * SCRUM-968 PR 2, Part B4: cancelling a CLOSED cash application whose sale invoice holds ACTIVE customer receipts.
 *
 * The money is never paid out here. Each applied receipt is taken back out of the invoice and returns to the customer's credit
 * (the existing RETAIN_CREDIT disposition, the same one `sales.update` and the deal unwind use); a refund of that credit goes
 * only through the existing approved-refund doors, which stay dark behind CUSTOMER_CREDIT_PAYOUT_PILOT_DISABLED. No payout
 * detail is passed, so `disposeActiveSaleInvoiceReceipts` cannot reach its payout branch.
 *
 * Runs after every refusal of the cancel and before the sale teardown, in the same transaction, so a later refusal rolls the
 * credit restoration back with the rest. The teardown then finds no live allocation on the invoice.
 *
 * Applied receipts exist only after the invoice doors were enabled, so while they are dark this reads nothing and writes nothing.
 */
export async function retainCashApplicationReceiptCredit(
  ctx: MutationCtx,
  args: { app: Doc<"financeApplications">; actorId: Id<"users">; now: number }
): Promise<void> {
  const { app } = args;
  if (app.finalizedSaleId === undefined) return;
  const sale = await ctx.db.get(app.finalizedSaleId);
  // `planSaleInvoiceReceiptReversal` refuses a sale outside the application's organization; a sale that never completed has no applied receipts.
  if (!sale) return;
  const plan = await planSaleInvoiceReceiptReversal(ctx, app.orgId, sale);
  if (plan.totalMinor === 0) return;
  // Moving customer money between the invoice and the customer's credit is a finance act, as it is at `sales.update`.
  await requireTenantAuth(ctx, app.orgId, [PERMISSIONS.MANAGE_FINANCE]);
  await disposeActiveSaleInvoiceReceipts(ctx, {
    orgId: app.orgId,
    applications: plan.applications,
    disposition: "RETAIN_CREDIT",
    actorId: args.actorId,
    reason: "Deal cancelled: customer invoice credit retained",
    now: args.now,
  });
}

import type { Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";

/** Bounded read: the table is empty while the invoice receipt doors are dark, and a pilot holds few claims. */
const PENDING_RECEIPT_SCAN_LIMIT = 1000;

/**
 * SCRUM-968 PR 2: payments recorded against a sale invoice wait as PENDING claims until a finance user activates them.
 * A claim created on or before the period end that is still PENDING means money is held as customer credit and the invoice
 * still shows unpaid. This is a WARNING only: it never activates a claim and never blocks the close. It fires only when
 * such a claim exists (a warning that must be acknowledged verbatim on every close teaches people to click through).
 */
export async function pendingInvoiceReceiptWarnings(
  ctx: QueryCtx | MutationCtx,
  orgId: Id<"organizations">,
  periodEndDate: number
): Promise<string[]> {
  // Only PENDING claims created on or before the period end are read (status index with a createdAt range), so settled
  // claims of any age never use up the bound.
  const rows = await ctx.db
    .query("invoiceReceiptApplications")
    .withIndex("by_org_status_created", (q) => q.eq("orgId", orgId).eq("status", "PENDING").lte("createdAt", periodEndDate))
    .take(PENDING_RECEIPT_SCAN_LIMIT + 1);
  const truncated = rows.length > PENDING_RECEIPT_SCAN_LIMIT;
  const pending = rows.slice(0, PENDING_RECEIPT_SCAN_LIMIT);
  if (pending.length === 0) return [];
  const atLeast = truncated ? "At least " : "";
  return [
    `${atLeast}${pending.length} payment(s) recorded against a sale invoice are still PENDING and not yet applied to it. The money is held as customer credit and the invoice still shows unpaid. Apply or void each one before relying on this period's receivables. Closing does not apply them.`,
  ];
}

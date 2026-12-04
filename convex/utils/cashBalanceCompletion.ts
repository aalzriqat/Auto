import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";
import { approvalVerdict, consumeApproval, findApprovedApproval } from "./cashBalanceApproval";
import { refuseCashBalanceApproval } from "./cashBalanceApprovalMessages";
import { cashCompletionTerms } from "./cashCompletionTerms";
import { fromMinorUnits, toMinorUnits } from "./money";
import { getOrgTimeZone } from "./orgBusinessDay";
import { CASH_SALE_FULL_PAYMENT_PILOT_REQUIRED } from "./saleDebtContainment";

/** SCRUM-968: a cash application deal that closes with an unpaid balance under exactly one valid, unconsumed approval. */
export type ApprovedBalance = {
  approval: Doc<"cashSaleBalanceApprovals">;
  balanceMinor: number;
  promisedDate: number;
};

/** What the completion sized and saw, so the pay-first refusal and this gate judge the identical terms. */
export type CashBalanceGateInput = Parameters<typeof cashCompletionTerms>[1];

/**
 * SCRUM-968: the legacy IN row's amount for a sale that closes under an approved balance: the price, less what the deposits
 * already booked as their own rows, less the balance the customer still owes. Never negative: a negative figure would mean the
 * approval covers more than the sale left unpaid, so the completion stops and rolls back.
 */
export function amountExcludingApprovedBalance(
  salePrice: number,
  previouslyCollected: number,
  approved: ApprovedBalance,
  currency: string
): number {
  const netMinor = toMinorUnits(salePrice, currency) - toMinorUnits(previouslyCollected, currency) - approved.balanceMinor;
  if (netMinor < 0) refuseCashBalanceApproval("CASH_BALANCE_APPROVAL_INVALID");
  return fromMinorUnits(netMinor, currency);
}

/**
 * SCRUM-968 G1/G2: judges the same server-derived terms the pay-first refusal judges; a balance passes only under exactly one
 * valid approval, and only on a single-vehicle completion. Returns undefined when there is no balance to approve.
 */
export async function approvedBalanceForCompletion(
  ctx: MutationCtx,
  args: { orgId: Id<"organizations">; customerId: Id<"customers">; vehicleId: Id<"vehicles">; quoteId?: Id<"quotes">; applicationId: Id<"financeApplications"> },
  termsInput: CashBalanceGateInput,
  multiLine: boolean
): Promise<ApprovedBalance | undefined> {
  const terms = await cashCompletionTerms(ctx, termsInput);
  if (terms.kind !== "CASH" || terms.balanceMinor <= 0) return undefined;
  if (!CASH_SALE_FULL_PAYMENT_PILOT_REQUIRED) return undefined; // the pay-first rule is off: nothing to approve
  // G2: one vehicle only; a balance on any line of a several-vehicle completion is refused.
  if (multiLine) refuseCashBalanceApproval("CASH_BALANCE_SINGLE_VEHICLE_ONLY");

  const app = await ctx.db.get(args.applicationId);
  if (
    !app || app.orgId !== args.orgId || app.quoteId !== args.quoteId || app.vehicleId !== args.vehicleId ||
    app.customerId !== args.customerId
  ) {
    return refuseCashBalanceApproval("CASH_BALANCE_APPROVAL_INVALID");
  }
  const live = await findApprovedApproval(ctx, args.orgId, app._id);
  if (live.kind !== "ONE") return refuseCashBalanceApproval("CASH_BALANCE_APPROVAL_INVALID");
  const approval = live.approval;
  if (approval.quoteId !== app.quoteId || approval.vehicleId !== app.vehicleId || approval.customerId !== app.customerId) {
    return refuseCashBalanceApproval("CASH_BALANCE_APPROVAL_INVALID");
  }
  const verdict = approvalVerdict(approval, app, terms, Date.now(), await getOrgTimeZone(ctx, args.orgId));
  if (!verdict.valid) {
    return refuseCashBalanceApproval(verdict.reason === "PROMISE_EXPIRED" ? "CASH_BALANCE_APPROVAL_INVALID_DATE" : "CASH_BALANCE_APPROVAL_INVALID");
  }
  return { approval, balanceMinor: terms.balanceMinor, promisedDate: approval.promisedDate };
}

/**
 * Used exactly once, in the mutation that created the sale, after the backstop has proven the invoice carries exactly the
 * approved balance. A throw anywhere above rolls this back with everything else.
 */
export async function settleApprovedBalance(ctx: MutationCtx, approved: ApprovedBalance, saleId: Id<"sales">): Promise<void> {
  await consumeApproval(ctx, approved.approval, saleId);
  await ctx.db.patch(saleId, { cashBalanceApprovalId: approved.approval._id });
}
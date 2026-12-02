import type { Doc } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { reasonOf, type ClosingReadinessReason } from "../../lib/closingReadinessReasonCodes";
import { applicationCashTerms, approvalVerdict, findApprovedApproval } from "./cashBalanceApproval";
import { getOrgTimeZone } from "./orgBusinessDay";
import { CASH_SALE_FULL_PAYMENT_PILOT_REQUIRED, isCashBalanceApprovalDisabled } from "./saleDebtContainment";

export interface CashBalanceReadiness {
  status: "READY" | "BLOCKED" | "NOT_APPLICABLE";
  reason: ClosingReadinessReason | null;
}

/**
 * SCRUM-968: the CUSTOMER_BALANCE_COVERED closing check for a cash deal. A deal may close with an unpaid balance only under a
 * valid approval. A balance that cannot be derived (out of scope, undecidable) is left to the completion's own refusals:
 * NOT_APPLICABLE, never a new refusal here.
 */
export async function cashBalanceReadiness(
  ctx: QueryCtx | MutationCtx,
  app: Doc<"financeApplications">
): Promise<CashBalanceReadiness> {
  // The pay-first rule is off (the completion gate's own first line): no unpaid balance needs an approval.
  if (!CASH_SALE_FULL_PAYMENT_PILOT_REQUIRED) return { status: "NOT_APPLICABLE", reason: null };
  const terms = await applicationCashTerms(ctx, app);
  if (terms.kind !== "CASH") return { status: "NOT_APPLICABLE", reason: null };
  if (terms.balanceMinor <= 0) return { status: "READY", reason: null };
  const live = await findApprovedApproval(ctx, app.orgId, app._id);
  const covered =
    !isCashBalanceApprovalDisabled() &&
    live.kind === "ONE" &&
    approvalVerdict(live.approval, app, terms, Date.now(), await getOrgTimeZone(ctx, app.orgId)).valid;
  if (covered) return { status: "READY", reason: null };
  // The car has left: a deposit is refused now, so the unmet balance can be closed only by an approval.
  if (app.vehicleHandoverAt !== undefined) {
    return {
      status: "BLOCKED",
      reason: reasonOf(
        "CUSTOMER_BALANCE_NOT_COVERED_AFTER_HANDOVER",
        "The vehicle was already handed over with an unpaid balance, so the payment can no longer be recorded before closing. This deal can close only under a valid balance approval, and none covers it now."
      ),
    };
  }
  return {
    status: "BLOCKED",
    reason: reasonOf(
      "CUSTOMER_BALANCE_NOT_COVERED",
      "This cash deal still has an unpaid balance with no valid approval. Record the payment as a deposit, or get the balance approved, before closing."
    ),
  };
}
import type { Doc } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import { getOrgCurrency } from "../accounting/workflowHooks";
import { resolveCustomerInvoicePosition } from "./customerInvoiceObligation";

/**
 * SCRUM-968: a balance sale's commission accrues at completion (earned-time recognition is unchanged) but is PAYABLE only
 * once the customer has paid the invoice.
 *
 * Held means: the sale carries a balance approval AND its customer invoice position is not CLOSED. An invoice that cannot
 * be proven (UNKNOWN) therefore holds too: a hold must fail closed, because the alternative is paying a salesperson from a
 * sale the customer has not paid for.
 *
 * Deliberately a SEPARATE predicate and never folded into `isCommissionOwed` (convex/utils/commission.ts): that rule also
 * feeds the Commission Payable reconciliation, and the accrual of a held commission IS on the ledger, so the subledger must
 * keep counting it as owed or the two would stop matching.
 *
 * It reads the same single judgement the cockpit uses (`resolveCustomerInvoicePosition`), so no surface can call a sale
 * settled while payroll still holds it, or the reverse. It is async, so every payroll step that decides what is paid
 * re-asks it at the moment money moves, not from a snapshot taken when the run was drafted.
 */
export async function commissionHeldForUnsettledBalance(ctx: QueryCtx, sale: Doc<"sales">): Promise<boolean> {
  return (await commissionHoldOf(ctx, sale)) !== null;
}

/** Why a held commission is held: the invoice still has a balance, or its position cannot be proven (a hold fails closed). */
export type CommissionHold = { reason: "INVOICE_UNSETTLED" | "INVOICE_UNPROVABLE"; outstandingMinor: number | null };

/**
 * The single place the hold is decided: `commissionHeldForUnsettledBalance` and the held-commission listing both read it, so the
 * list can never name a sale payroll pays, nor omit one payroll holds.
 */
export async function commissionHoldOf(ctx: QueryCtx, sale: Doc<"sales">): Promise<CommissionHold | null> {
  if (sale.cashBalanceApprovalId === undefined) return null;
  const currency = await getOrgCurrency(ctx, sale.orgId);
  const position = await resolveCustomerInvoicePosition(ctx, sale, { orgId: sale.orgId, currency });
  if (position.state === "CLOSED") return null;
  return position.state === "OPEN"
    ? { reason: "INVOICE_UNSETTLED", outstandingMinor: position.outstandingMinor }
    : { reason: "INVOICE_UNPROVABLE", outstandingMinor: null };
}

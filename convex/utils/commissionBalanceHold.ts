import type { Doc } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import { getOrgCurrency } from "../accounting/workflowHooks";
import { resolveCustomerInvoicePosition } from "./customerInvoiceObligation";
import { allLinesForSale } from "./dealCommissionLineReads";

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

/**
 * SCRUM-968 flip blocker 1: voiding a receipt of a balance sale's invoice is refused when a commission of that sale was already
 * PAID and the void would leave the invoice unsettled again (the position is not already OPEN; an unprovable position fails
 * closed). Payroll pays such a commission only while the invoice is settled, and nothing claws a paid commission back, so the
 * void would strand it on a sale the customer has not paid for. Precedent: `assertCommissionNotPaid` (saleCancellation.ts) and
 * `DEAL_UNWIND_COMMISSION_PAID` refuse the other reversals the same way and send the case to a manual accounting correction.
 *
 * Paid means the sale's own commission or a live extra commission line that payroll paid. A sale without a balance approval
 * is not tied to its invoice by the hold, so it is not judged here.
 */
export async function paidCommissionBlocksInvoiceReopen(ctx: QueryCtx, sale: Doc<"sales">): Promise<boolean> {
  if (sale.cashBalanceApprovalId === undefined) return false;
  const paid =
    sale.commissionPaidAt != null ||
    (await allLinesForSale(ctx, sale.orgId, sale._id)).some((line) => line.removedAt === undefined && line.paidAt !== undefined);
  if (!paid) return false;
  const currency = await getOrgCurrency(ctx, sale.orgId);
  const position = await resolveCustomerInvoicePosition(ctx, sale, { orgId: sale.orgId, currency });
  return position.state !== "OPEN";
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

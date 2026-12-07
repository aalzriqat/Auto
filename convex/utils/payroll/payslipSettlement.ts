import type { Doc, Id } from "../../_generated/dataModel";
import type { MutationCtx } from "../../_generated/server";
import { hookPayrollPaid } from "../../accounting/workflowHooks";
import { toMinorUnits } from "../money";
import type { PaymentMethod } from "../paymentMethods";
import { isCommissionOwed } from "../commission";
import { saleHasActiveDealUnwind } from "../dealUnwindGuard";
import { commissionHeldForUnsettledBalance } from "../commissionBalanceHold";
import { openingCommissionsForItem } from "../openingCommissionBasis";
import type { OpeningSettlementReader } from "../openingSettlementBasis";
import { outstandingAdvanceMinor, recoverItemAdvances } from "./advanceBalances";
import { isDealLineOwed } from "./payrollRunSources";

// Settling one payslip: live commission re-derivation, drift preview and payment. Moved verbatim out of convex/payroll.ts (SCRUM-1112 size split); behavior unchanged.

/**
 * Re-derives the commission actually payable for a payslip from CURRENT sale
 * state, not the draft snapshot: a sale paid by another period's run, cancelled,
 * or deleted since drafting is skipped, so a commission is never paid twice and
 * a dead sale never clears a payable that no longer exists.
 */
export async function settleItemCommissions(
  ctx: MutationCtx,
  item: Doc<"payrollItems">
): Promise<{ commissionMinor: number; saleIdsToSettle: Id<"sales">[]; lineIdsToSettle: Id<"dealCommissionLines">[] }> {
  let commissionMinor = 0;
  const saleIdsToSettle: Id<"sales">[] = [];
  const lineIdsToSettle: Id<"dealCommissionLines">[] = [];
  for (const lineId of item.commissionLineIds ?? []) {
    const line = await ctx.db.get(lineId);
    if (!line || line.employeeId !== item.userId || !(await isDealLineOwed(ctx, item.orgId, line, item.currency))) continue;
    commissionMinor += line.amountMinor;
    lineIdsToSettle.push(lineId);
  }
  for (const saleId of item.commissionSaleIds) {
    const sale = await ctx.db.get(saleId);
    // The same shared rule the sweep uses. These two paths decide what is
    // accrued and what is paid, so an inline copy here is where a future change
    // to the rule would silently produce the disagreement the shared predicate
    // exists to prevent.
    if (!sale || !isCommissionOwed(sale)) continue;
    // SCRUM-693 D1: nor paid while it is being unwound. The live payable then
    // differs from the approved snapshot, so payRun's drift check sends the run
    // back for re-approval instead of silently dropping the line.
    if (await saleHasActiveDealUnwind(ctx, sale.orgId, sale._id)) continue;
    // SCRUM-968: nor paid while the balance sale's customer invoice is unsettled; same drift handling as an unwind.
    if (await commissionHeldForUnsettledBalance(ctx, sale)) continue;
    commissionMinor += toMinorUnits(sale.commissionAmount, item.currency);
    saleIdsToSettle.push(saleId);
  }
  return { commissionMinor, saleIdsToSettle, lineIdsToSettle };
}

/**
 * Read-only preview of what a payslip WOULD pay right now (same figures payItem
 * derives, without mutating): salary is the frozen accrued amount, commission is
 * re-derived from live sales, and the advance deduction is capped at gross. Used
 * by payRun's drift check to compare the live payable against the approved
 * snapshot before any money moves.
 */
export async function computeCurrentPayable(
  ctx: MutationCtx,
  orgId: Id<"organizations">,
  item: Doc<"payrollItems">,
  openingReader: OpeningSettlementReader
): Promise<{ grossMinor: number; netMinor: number }> {
  const { commissionMinor } = await settleItemCommissions(ctx, item);
  const opening = await openingCommissionsForItem(ctx, { ...item, orgId }, openingReader);
  const grossMinor = item.baseSalaryMinor + commissionMinor + opening.minor;
  const advanceDeductionMinor = Math.min(
    await outstandingAdvanceMinor(ctx, orgId, item.userId, item.currency),
    grossMinor
  );
  return { grossMinor, netMinor: grossMinor - advanceDeductionMinor };
}

/**
 * Pays one payslip: settles its still-valid commissions, recovers advances,
 * posts the GL payment (skipping an all-zero payslip), marks the commissions
 * paid, and rewrites the item to what was ACTUALLY paid. Returns the paid gross
 * and net for the run totals.
 */
export async function payItem(
  ctx: MutationCtx,
  payment: Readonly<{
    orgId: Id<"organizations">;
    item: Doc<"payrollItems">;
    method: PaymentMethod;
    bankAccountId: Id<"bankAccounts"> | undefined;
    actorId: Id<"users">;
    now: number;
    openingReader: OpeningSettlementReader;
  }>,
): Promise<{ grossMinor: number; netMinor: number }> {
  const { orgId, item, method, bankAccountId, actorId, now, openingReader } = payment;
  const { commissionMinor, saleIdsToSettle, lineIdsToSettle } = await settleItemCommissions(ctx, item);
  const opening = await openingCommissionsForItem(ctx, { ...item, orgId }, openingReader);
  const salaryMinor = item.baseSalaryMinor;
  const grossMinor = salaryMinor + commissionMinor + opening.minor;
  const advanceRecoveredMinor = await recoverItemAdvances(
    ctx,
    orgId,
    item.userId,
    item.currency,
    grossMinor,
    item._id,
    actorId,
    now,
  );
  const netMinor = grossMinor - advanceRecoveredMinor;

  // Nothing left to pay (e.g. the only commission was settled by another run and
  // there's no salary) → skip the GL post (an all-zero entry) but still zero the
  // item below so reports don't show a phantom.
  for (const settlement of opening.settlements) {
    await ctx.db.patch(settlement.liabilityId, {
      paidMinor: settlement.amountMinor,
      paidAt: now,
      paidBy: actorId,
      paidPayrollItemId: item._id,
    });
  }
  if (grossMinor > 0) {
    await hookPayrollPaid(
      ctx,
      {
        orgId,
        itemId: item._id,
        userId: item.userId,
        salaryMinor,
        commissionMinor,
        ...(opening.settlements.length ? { openingCommissionSettlements: opening.settlements } : {}),
        advanceRecoveredMinor,
        netMinor,
        currency: item.currency,
        paymentMethod: method,
        bankAccountId,
        actorId,
        occurredAt: now,
      },
      openingReader,
    );
  }

  for (const saleId of saleIdsToSettle) {
    await ctx.db.patch(saleId, {
      commissionPaidAt: now,
      commissionPaidBy: actorId,
      commissionPaymentMethod: method,
      commissionBankAccountId: bankAccountId,
    });
  }

  for (const lineId of lineIdsToSettle) {
    await ctx.db.patch(lineId, { paidAt: now, paidBy: actorId, payrollItemId: item._id });
  }

  await ctx.db.patch(item._id, {
    commissionMinor,
    ...(item.openingCommissionLiabilityIds !== undefined
      ? {
          openingCommissionMinor: opening.minor,
          openingCommissionLiabilityIds: opening.settlements.map((row) => row.liabilityId),
        }
      : {}),
    advanceDeductionMinor: advanceRecoveredMinor,
    grossMinor,
    netMinor,
    commissionSaleIds: saleIdsToSettle,
    commissionLineIds: lineIdsToSettle,
  });
  return { grossMinor, netMinor };
}

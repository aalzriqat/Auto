import type { Doc } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import { addMinor, isValidMinorAmount, toMinorUnits } from "./money";
import { dealershipCollectsGross, type ConsignedSettlementRoute } from "./vehicleOwnership";

// Sale billing lines and sale-time credits, moved verbatim out of saleCompletion.ts (SCRUM-963 size ceiling).
/**
 * What the customer is billed BY THE DEALERSHIP for one sale, line by line, in
 * minor units. This is the single billing rule: completion sums it into the
 * receivable's `originalAmountMinor`, and the Bill of Sale (SCRUM-258) reads the
 * same lines back from the stored sale row, so the printed itemisation cannot
 * be a different derivation from the one that produced the receivable.
 *
 * On a consigned sale settled DIRECT_TO_SUPPLIER the vehicle itself is NOT
 * billed by the dealership: the buyer paid the supplier, the dealership issued
 * no invoice for the car, and the customer owes it nothing for it
 * (`vehicleSettledWithSupplier`). With a financed settlement plan the financing
 * company is the legal buyer of the car, so the vehicle line is only what the
 * plan says the customer independently owes. Sales tax is billed ON TOP of the
 * price (SCRUM-22) and so is part of the receivable.
 */
export type CustomerBilledLinesMinor = {
  vehicle: number;
  taxes: number;
  dealerFees: number;
  warranty: number;
  gap: number;
  /** True when the car was paid for outside the dealership's receivable. */
  vehicleSettledWithSupplier: boolean;
};

export function customerBilledLinesMinor(input: {
  salePrice: number;
  taxAmount?: number | null;
  dealerFees?: number | null;
  warrantySold?: number | null;
  gapSold?: number | null;
  currency: string;
  isSourced: boolean;
  settlementRoute: ConsignedSettlementRoute;
  financedSalePlan?: { customerReceivableMinor: number } | null;
}): CustomerBilledLinesMinor {
  const positiveMinor = (amount: number | null | undefined): number =>
    amount != null && amount > 0 ? toMinorUnits(amount, input.currency) : 0;

  const vehicleSettledWithSupplier =
    !input.financedSalePlan && input.isSourced && !dealershipCollectsGross(input.settlementRoute);
  const vehicle = input.financedSalePlan
    ? input.financedSalePlan.customerReceivableMinor
    : vehicleSettledWithSupplier
      ? 0
      : toMinorUnits(input.salePrice, input.currency);

  return {
    vehicle,
    taxes: positiveMinor(input.taxAmount),
    dealerFees: positiveMinor(input.dealerFees),
    warranty: positiveMinor(input.warrantySold),
    gap: positiveMinor(input.gapSold),
    vehicleSettledWithSupplier,
  };
}

export function sumBilledLinesMinor(lines: CustomerBilledLinesMinor): number {
  return lines.vehicle + lines.taxes + lines.dealerFees + lines.warranty + lines.gap;
}

/**
 * The credits booked against a sale's receivable AT THE POINT OF SALE, read back
 * from the LEDGER (the canonical payment allocations), never from the sale row
 * or the deposit tables: the trade-in (`trade_in_payment_<saleId>`) and each
 * applied reservation deposit (`deposit_received_<depositId>`), exactly the two
 * payments `applySaleCompletionSideEffects` books. Any other allocation is a
 * later collection payment and is not part of the position the Bill of Sale
 * states. Query-safe (reads only).
 *
 * Follow-up: `getSafelyReversiblePaymentKeys` in saleCancellation.ts classifies
 * the same two keys and should share this.
 */
export type SaleTimeCredits =
  | { ok: true; tradeInMinor: number; depositsMinor: number }
  | { ok: false; reason: "CURRENCY_MISMATCH" | "DOES_NOT_FOOT" };

export async function classifySaleTimeCredits(
  ctx: QueryCtx,
  sale: Doc<"sales">,
  receivable: Doc<"receivableDocuments">
): Promise<SaleTimeCredits> {
  const allocations = await ctx.db
    .query("paymentAllocations")
    .withIndex("by_receivable", (q) => q.eq("receivableDocumentId", receivable._id))
    .collect();

  const tradeInKey = `trade_in_payment_${sale._id}`;
  let tradeInMinor = 0;
  let tradeInFound = false;
  let depositsMinor = 0;
  try {
    for (const allocation of allocations) {
      if (allocation.status !== "ACTIVE" || allocation.orgId !== sale.orgId) continue;
      const payment = await ctx.db.get(allocation.paymentId);
      if (!payment || payment.status === "VOIDED" || payment.orgId !== sale.orgId) continue;

      const isTradeIn = payment.idempotencyKey === tradeInKey;
      const isDeposit = payment.idempotencyKey.startsWith("deposit_received_");
      if (!isTradeIn && !isDeposit) continue;

      if (allocation.currency !== receivable.currency) return { ok: false, reason: "CURRENCY_MISMATCH" };
      if (!isValidMinorAmount(allocation.amountMinor)) return { ok: false, reason: "DOES_NOT_FOOT" };
      if (isTradeIn) {
        tradeInFound = true;
        tradeInMinor = addMinor(tradeInMinor, allocation.amountMinor);
      } else {
        depositsMinor = addMinor(depositsMinor, allocation.amountMinor);
      }
    }
  } catch (error) {
    console.error(error);
    return { ok: false, reason: "DOES_NOT_FOOT" };
  }

  // The sale says a trade-in was taken but the ledger holds no live credit for
  // it (reversed, voided or never booked): the position cannot be stated.
  if (sale.tradeInVehicleId && sale.tradeInValue !== undefined && sale.tradeInValue > 0 && !tradeInFound) {
    return { ok: false, reason: "DOES_NOT_FOOT" };
  }
  return { ok: true, tradeInMinor, depositsMinor };
}

// Bill of Sale economics shapes, moved out of convex/sales.ts (SCRUM-963 size ceiling); unchanged.
/** Why the Bill of Sale cannot state its figures. A code, never a number: the document shows "unavailable". */
export type BillOfSaleUnavailableReason =
  | "NOT_COMPLETED"
  | "NO_RECEIVABLE"
  | "NO_PRICING_SNAPSHOT"
  | "SNAPSHOT_MISMATCH"
  | "LINK_MISMATCH"
  | "CURRENCY_MISMATCH"
  | "MULTI_VEHICLE"
  | "VEHICLE_MISMATCH"
  | "NEGATIVE_BALANCE"
  | "NOT_SUPPORTED"
  | "DOES_NOT_FOOT";

/**
 * Every figure is in MAJOR units. Each kind carries EXACTLY these keys and no
 * others: widening one is a decision about what the printed legal document may
 * state, never a convenience.
 */
export type BillOfSaleEconomics =
  | {
      kind: "CASH";
      currency: string;
      /** The itemisation of `totalBilled`: the completion's own billing lines, which foot to it exactly. */
      vehicle: number;
      taxes: number;
      dealerFees: number;
      warranty: number;
      gap: number;
      /** The car was paid to the supplier directly, so `vehicle` is the billed 0, not the price. */
      vehicleSettledWithSupplier: boolean;
      totalBilled: number;
      tradeInCredit: number;
      depositsApplied: number;
      balanceDue: number;
    }
  | {
      kind: "FINANCED";
      currency: string;
      vehiclePrice: number;
      downPayment: number;
      executionFees: number;
      capitalisedCommission: number;
      amountFinanced: number;
      termMonths: number;
      flatAnnualProfitRatePercent: number | null;
    }
  | { kind: "UNAVAILABLE"; reason: BillOfSaleUnavailableReason };

export const billOfSaleUnavailable = (reason: BillOfSaleUnavailableReason): BillOfSaleEconomics => ({
  kind: "UNAVAILABLE",
  reason,
});

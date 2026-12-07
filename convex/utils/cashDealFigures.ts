import type { Doc } from "../_generated/dataModel";
import { isCashCompletion } from "./cashCompletionTerms";
import { isDealerBorneFee, unreadableFeeAmounts } from "./feeSummary";
import { deriveAccountingProfit, isMinorAmount } from "./financingEconomics";
import { fromMinorUnits, toMinorSameCurrencyOrUndefined } from "./money";
import { saleEconomics, recordedConsignedMargin, recordedFinancedNetRevenue, recordedSupplierEntitlement,
  recordedSupplierGrossReceipt, recordedFinancedConsideration } from "./vehicleOwnership";
import type { DealerPreparationExpenses, VehicleCostBasis } from "./vehicleCostBasis";
import type { DealFinancialSummary } from "./dealFinancialSummary";
import { deriveDealManagementCosts, type CashDealCosts, type ProfitCommissions } from "./dealManagementNet";

/** The cash cockpit's accounting basis; management costs are composed by withDealManagementCosts. */
export function cashAccountingProfit(args: {
  sale: Doc<"sales">;
  economics: ReturnType<typeof saleEconomics>;
  currency: string;
}) {
  const { sale, economics, currency } = args;
  const minor = (value: number | null) => value === null ? null :
    (toMinorSameCurrencyOrUndefined(value, currency, currency) ?? null);
  return deriveAccountingProfit({
    dealCancelled: sale.status === "CANCELLED",
    saleCompleted: sale.status === "COMPLETED",
    financedDirectWithoutApproval: economics.isAgentSale &&
      (sale.financingType === "FINANCED" || sale.financingType === "LEASE") &&
      economics.settlementRoute === "DIRECT_TO_SUPPLIER" && !sale.applicationId,
    dealershipMarginMinor: minor(economics.dealershipMargin),
    salePriceMinor: minor(sale.salePrice),
    recognizedCostMinor: minor(economics.recognizedCost),
    supplierEntitlementMinor: economics.isAgentSale ? minor(economics.supplierSettlement) : null,
    currency,
  });
}

/**
 * SCRUM-455 F-1: whether a sale that carries an application was a CASH completion, so its figures are the cash basis a
 * standalone cash sale reports, not the financed derivation that needs a bank's approved purchase amount (which a cash
 * application never has).
 *
 * The question is `isCashCompletion`, the predicate `finalizeDeal` and `completeSale` themselves use, asked of the same
 * two facts they ask it of: the sale's financing type and the application's financed-sale plan marker. One further
 * condition keeps history where it was: only a sale that `finalizeDeal` stamped CASH. Finalize always writes the
 * financing type, so a row without one was not written by it and stays on the path it has always read.
 */
export function isCashDealSale(
  sale: Pick<Doc<"sales">, "financingType">,
  app: Pick<Doc<"financeApplications">, "financedSalePlanVersion"> | null,
): boolean {
  return app !== null && sale.financingType === "CASH" &&
    isCashCompletion({ financingType: sale.financingType, financedSalePlan: app.financedSalePlanVersion });
}

/** The cash route's expense operand: a STOCK car whose cost basis cannot be read withholds the profit, as the standalone report does. */
export function cashShowroomExpenses(args: {
  vehicle: Pick<Doc<"vehicles">, "sourceType"> | null;
  basis: VehicleCostBasis | null;
  preparation: DealerPreparationExpenses | null;
}) {
  const { vehicle, basis, preparation } = args;
  return vehicle?.sourceType !== "SOURCED" && basis && !basis.available
    ? { available: false as const, reason: "VehicleCostBasisUnreadable" as const }
    : preparation ?? { available: false as const };
}

/**
 * The dealer-borne costs recorded ON a cash deal (its handover cost lines), or why they cannot be stated.
 *
 * These lines post to the ledger from the cash that paid them (custody or a direct payment) and write no vehicle expense
 * row, so they are a cost the vehicle's own expenses do not already carry: each is counted here and nowhere else.
 * Same refusals, same order, as the financed derivation applies to the same lines: a dealer-borne line in another
 * currency, then an amount that is not a safe integer. A live dealer-borne line with no recorded actual is a cost nobody
 * has stated; it withholds the profit rather than reading as zero. Voided lines are not costs.
 */
export function cashDealDealerBorneCosts(fees: ReadonlyArray<Doc<"financeDealFees">>, dealCurrency: string): CashDealCosts {
  const live = fees.filter((fee) => fee.voidedAt === undefined);
  const borne = live.filter(isDealerBorneFee);
  if (borne.some((fee) => fee.currency !== dealCurrency)) return { available: false, reason: "ExpensesMixedDenomination" };
  if (unreadableFeeAmounts(live) !== null) return { available: false, reason: "ExpensesUnreadable" };
  if (borne.some((fee) => fee.actualAmountMinor === undefined)) return { available: false, reason: "ExpensesAwaitingActual" };
  const totalMinor = borne.reduce((sum, fee) => sum + (fee.actualAmountMinor ?? 0), 0);
  return isMinorAmount(totalMinor) ? { available: true, totalMinor } : { available: false, reason: "ExpensesUnreadable" };
}

/**
 * A cash sale's report row: the ledger margin, less preparation expenses, the cash deal's own handover costs (absent for a
 * standalone sale, which has none) and commissions. One function for the standalone sale and the cash deal, so the two
 * cannot be reported two ways. `base` is the row's shared fields, served as they are.
 */
export function cashReportFigures<B extends { sale: Doc<"sales">; vehicle: Doc<"vehicles"> | null; economics: ReturnType<typeof saleEconomics>; currency: string }>(args: {
  base: B;
  basis: VehicleCostBasis | null;
  preparation: DealerPreparationExpenses | null;
  commissions: ProfitCommissions;
  dealCosts?: CashDealCosts;
}) {
  const { base, basis, preparation, commissions, dealCosts } = args;
  const { sale, vehicle, economics, currency } = base;
  const management = deriveDealManagementCosts({
    profit: cashAccountingProfit({ sale, economics, currency }),
    showroomExpenses: cashShowroomExpenses({ vehicle, basis, preparation }), commissions, dealCosts,
  });
  const salePriceMinor = toMinorSameCurrencyOrUndefined(sale.salePrice, currency, currency);
  return {
    ...base, ...management,
    salePrice: salePriceMinor === undefined ? null : fromMinorUnits(salePriceMinor, currency),
    salePriceUnavailableReason: salePriceMinor === undefined ? ("UNSAFE_AMOUNT" as const) : null,
  };
}

/** The sale's economics exactly as the standalone cash cockpit and the report derive them, for a cash sale that carries an application. */
export function cashDealSaleEconomics(args: {
  sale: Doc<"sales">;
  vehicle: Doc<"vehicles"> | null;
  capitalizedCost: number;
  orgCurrency: string;
}) {
  const { sale, vehicle, capitalizedCost, orgCurrency } = args;
  return saleEconomics({
    salePrice: sale.salePrice, vehicle, capitalizedCost,
    supplierSettlementRoute: sale.supplierSettlementRoute, recordedMargin: recordedConsignedMargin(sale),
    recordedNetRevenue: recordedFinancedNetRevenue(sale, orgCurrency),
    recordedSupplierEntitlement: recordedSupplierEntitlement(sale), recordedSupplierGrossReceipt: recordedSupplierGrossReceipt(sale),
    recordedConsideration: recordedFinancedConsideration(sale), hasFinancingApplication: true, externallyFinanced: false,
  });
}

/**
 * SCRUM-455: a completed cash deal has ONE sale price, the sale's own. The application's pre-sale figures (a legal invoice,
 * a quotation, the target) can differ from it, so they must not name the price the deal page shows beside the report's.
 */
export function withCompletedSalePrice(summary: DealFinancialSummary, salePrice: number, currency: string): DealFinancialSummary {
  const amountMinor = toMinorSameCurrencyOrUndefined(salePrice, currency, currency);
  const unreadable = summary.unreadable.filter((entry) => entry.field !== "customerSalePrice");
  if (amountMinor === undefined || !isMinorAmount(amountMinor)) {
    return { ...summary, customerSalePrice: null, unreadable: [...unreadable, { field: "customerSalePrice", reason: "UNSAFE_AMOUNT" }] };
  }
  return { ...summary, customerSalePrice: { amountMinor, basis: "SALE_PRICE" }, unreadable };
}

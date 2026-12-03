import type { Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { allocatedDepositForVehicle } from "./depositAllocation";
import { selectOpeningDepositsForSale } from "./openingDepositSelection";

/**
 * SCRUM-968: the ONE function that says what a cash completion's invoice, applied deposits and unpaid balance are.
 *
 * Extracted from the SCRUM-802 pay-first gate (`assertCashSaleDepositsPayInvoiceBeforeWrites`), which now calls it, so
 * the gate, the balance request, readiness, handover and every completion gate cannot disagree. It is READ-ONLY and
 * reads no switch: whether a balance is refused or may be approved is the caller's decision. It derives, without
 * writing, the amount `resolveReservationDeposits` will apply to the customer invoice.
 *
 * LEAF MODULE: imports only deposit selection helpers, so the pilot gate, the approval module and the deal flow can all
 * import it without creating a cycle.
 */

/** A sale whose customer debt is a cash invoice: not financed, not leased, and no financed plan governs it. */
export function isCashCompletion(args: {
  financingType?: "CASH" | "FINANCED" | "LEASE";
  financedSalePlan?: unknown;
}): boolean {
  return args.financingType !== "FINANCED" && args.financingType !== "LEASE" && !args.financedSalePlan;
}

/** What the completion's deposit resolution is told to do with the held deposit (mirrors `args.depositResolution`). */
export type PayFirstDepositTreatment =
  | "APPLY_TO_DEALER_AMOUNT"
  | "APPLY_TO_TRANSACTION_SETTLEMENT"
  | "REFUND_TO_CUSTOMER"
  | "FORFEITED"
  | "OTHER";

/**
 * "No treatment stated" and the treatment the completion applies by default are ONE value. The completion's deposit
 * resolution applies a held deposit that fits the bill to the dealer amount when nothing is stated, so a request made
 * with no treatment and a finalize that passes APPLY_TO_DEALER_AMOUNT apply the same money and must carry the same
 * fingerprint. Normalised here, at the one shared function, not at its callers; any other treatment is a different
 * deal and still changes the fingerprint.
 */
export const DEFAULT_PAY_FIRST_TREATMENT = "APPLY_TO_DEALER_AMOUNT" as const satisfies PayFirstDepositTreatment;
export const effectivePayFirstTreatment = (treatment: PayFirstDepositTreatment | undefined): PayFirstDepositTreatment =>
  treatment ?? DEFAULT_PAY_FIRST_TREATMENT;

export type CashCompletionScopeReason = "SOURCED_VEHICLE" | "MULTIPLE_VEHICLES" | "TRADE_IN" | "TAX_FEES_WARRANTY_OR_GAP";

export interface CashCompletionTermsInput {
  quoteId?: Id<"quotes">;
  vehicleId: Id<"vehicles">;
  currency: string;
  invoiceMinor: number;
  financingType?: "CASH" | "FINANCED" | "LEASE";
  financedSalePlan?: unknown;
  /** The treatment the caller states for the held deposit, if any. */
  treatment?: PayFirstDepositTreatment;
  /** Consigned/agent stock settled DIRECT_TO_SUPPLIER: the deposit goes to the supplier settlement, not the invoice. */
  settlesDirectToSupplierOnSourcedStock: boolean;
  /**
   * SCRUM-858 S1: the buyer, so a named opening reservation deposit (customer-keyed, no quote) counts toward the
   * invoice exactly as `resolveReservationDeposits` will apply it. Read through the same selection the writer uses.
   */
  opening: { orgId: Id<"organizations">; customerId: Id<"customers"> };
  /** Deal shapes a balance approval does not cover. Absent for the pay-first gate, which never reads it. */
  scope?: { sourced?: boolean; vehicleCount?: number; tradeIn?: boolean; extras?: boolean };
}

export type CashCompletionTerms =
  | { kind: "NOT_CASH" }
  /** The completion refuses this case for its own reason first (unallocated deposit, deposit larger than the bill). */
  | { kind: "UNDECIDABLE" }
  | { kind: "OUT_OF_SCOPE"; reason: CashCompletionScopeReason }
  | {
      kind: "CASH";
      currency: string;
      invoiceMinor: number;
      /** What the quote-keyed held deposit pays toward the invoice. */
      quoteDepositMinor: number;
      /** What a named opening reservation deposit pays toward the invoice. */
      openingDepositMinor: number;
      /** The exact opening deposit rows behind `openingDepositMinor` (a balance approval records them). */
      openingDepositIds: Id<"deposits">[];
      /** `quoteDepositMinor + openingDepositMinor`. */
      appliedMinor: number;
      /** Invoice minus applied: what the customer still owes at completion. Never negative. */
      balanceMinor: number;
      treatment?: PayFirstDepositTreatment;
      fingerprint: string;
    };

function outOfScopeReason(scope: CashCompletionTermsInput["scope"]): CashCompletionScopeReason | null {
  if (!scope) return null;
  if (scope.sourced) return "SOURCED_VEHICLE";
  if ((scope.vehicleCount ?? 1) > 1) return "MULTIPLE_VEHICLES";
  if (scope.tradeIn) return "TRADE_IN";
  if (scope.extras) return "TAX_FEES_WARRANTY_OR_GAP";
  return null;
}

/** The exact string a balance approval stores and completion recomputes; any change in any term changes it. */
export function cashTermsFingerprint(t: {
  currency: string;
  invoiceMinor: number;
  quoteDepositMinor: number;
  openingDepositMinor: number;
  appliedMinor: number;
  balanceMinor: number;
  /** Already normalised by `cashCompletionTerms` (see `effectivePayFirstTreatment`); required so no caller can omit it. */
  treatment: PayFirstDepositTreatment;
}): string {
  return [
    "cashterms:v1", t.currency, t.invoiceMinor, t.quoteDepositMinor, t.openingDepositMinor, t.appliedMinor,
    t.balanceMinor, t.treatment,
  ].join("|");
}

/**
 * See the module comment. The deposit rules (which treatment lets the held deposit reach the invoice, the fit-the-bill
 * rule, the refusals left to the completion) are exactly those documented on
 * `assertCashSaleDepositsPayInvoiceBeforeWrites`; this function is the same derivation returning the numbers instead of
 * refusing.
 */
export async function cashCompletionTerms(
  ctx: QueryCtx | MutationCtx,
  args: CashCompletionTermsInput
): Promise<CashCompletionTerms> {
  if (!isCashCompletion(args)) return { kind: "NOT_CASH" };
  const reason = outOfScopeReason(args.scope);
  if (reason) return { kind: "OUT_OF_SCOPE", reason };
  const finish = (quoteDepositMinor: number, openingDepositMinor: number, openingDepositIds: Id<"deposits">[] = []): CashCompletionTerms => {
    const appliedMinor = quoteDepositMinor + openingDepositMinor;
    const balanceMinor = Math.max(0, args.invoiceMinor - appliedMinor);
    const parts = {
      currency: args.currency, invoiceMinor: args.invoiceMinor, quoteDepositMinor, openingDepositMinor, appliedMinor,
      balanceMinor, treatment: effectivePayFirstTreatment(args.treatment),
    };
    return { kind: "CASH", ...parts, openingDepositIds, fingerprint: cashTermsFingerprint(parts) };
  };
  if (args.invoiceMinor <= 0) return finish(0, 0);

  const openingPicks = (capMinor: number) =>
    selectOpeningDepositsForSale(ctx, {
      orgId: args.opening.orgId,
      customerId: args.opening.customerId,
      vehicleId: args.vehicleId,
      quoteId: args.quoteId,
      currency: args.currency,
      capMinor,
    });
  const openingFinish = async (quoteDepositMinor: number, capMinor: number): Promise<CashCompletionTerms> => {
    const picks = await openingPicks(capMinor);
    return finish(quoteDepositMinor, Math.min(picks.reduce((sum, pick) => sum + pick.rowMinor, 0), capMinor), picks.map((pick) => pick.deposit._id));
  };

  if (!args.quoteId) return openingFinish(0, args.invoiceMinor);

  const allocation = await allocatedDepositForVehicle(ctx, {
    quoteId: args.quoteId,
    vehicleId: args.vehicleId,
    currency: args.currency,
  });
  if (allocation.kind === "NOT_ALLOCATED") return { kind: "UNDECIDABLE" };
  const heldMinor = allocation.allocatedMinor;
  const fitsTheBill = heldMinor <= args.invoiceMinor;

  let appliedMinor: number | "LEFT_TO_COMPLETION";
  if (heldMinor === 0) {
    appliedMinor = 0; // no deposit, or a car carrying none of it
  } else {
    switch (effectivePayFirstTreatment(args.treatment)) {
      case "APPLY_TO_DEALER_AMOUNT":
        appliedMinor = fitsTheBill ? heldMinor : "LEFT_TO_COMPLETION";
        break;
      case "APPLY_TO_TRANSACTION_SETTLEMENT":
        appliedMinor = args.settlesDirectToSupplierOnSourcedStock ? 0 : fitsTheBill ? heldMinor : "LEFT_TO_COMPLETION";
        break;
      case "REFUND_TO_CUSTOMER":
      case "FORFEITED":
      case "OTHER":
        appliedMinor = 0;
        break;
    }
  }
  if (appliedMinor === "LEFT_TO_COMPLETION") return { kind: "UNDECIDABLE" };
  const stillDueMinor = args.invoiceMinor - appliedMinor;
  return stillDueMinor > 0 ? openingFinish(appliedMinor, stillDueMinor) : finish(appliedMinor, 0);
}

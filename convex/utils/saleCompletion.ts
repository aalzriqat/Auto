import {
  SUPPLIER_ERROR,
  SUPPLIER_IDENTITY_UNRESOLVED_MESSAGE,
  throwSupplierError,
  requireSupplierSnapshotForCompletion,
} from "./supplierRegistry";
import { ConvexError } from "convex/values";
import { isManualFinanceApplication } from "./manualFinancePayer";
import { dealNumberForNewSale } from "./dealNumber";
import { assertQuoteMatchesSale, commercialDealForSale, quoteLineIndexFor } from "./quotedCommercialDeal";
import { assertOpeningVehicleBasis } from "./openingVehicleBasis";
import { Doc, Id } from "../_generated/dataModel";
import { MutationCtx, QueryCtx } from "../_generated/server";
import { notifyManagers, getActorName } from "./notifications";
import { calculateCommissionFromTiers, CommissionTier } from "./commission";
import {
  markVehicleAsSold,
  createSaleTransaction,
  closeLeadsAsWon,
} from "./saleHelpers";
import {
  resolveDepositsForQuote,
  recordUnpostedDepositTreatment,
  releaseHeldDeposit,
  type DepositTreatment,
} from "./depositHelpers";
import type { DepositMethod } from "./depositRecording";
import {
  DEPOSIT_OTHER_TREATMENT_PILOT_DISABLED,
  refuseDepositOtherTreatment,
} from "./depositOtherContainment";
import { throwAppError, AppErrorCode } from "./errors";
import {
  assertCashSaleCarriesNoExtras,
  assertCashSaleDepositsPayInvoiceBeforeWrites,
  assertCashSaleInvoiceFullyPaid,
  isCashCompletion,
} from "./cashSalePilotGate";
import { requireOrgMember } from "./tenancy";
import { assertNoSaleLinkedLegacyReceivable, CASH_SALE_FULL_PAYMENT_PILOT_REQUIRED, isCashBalanceApprovalDisabled } from "./saleDebtContainment";
import { approvalVerdict, consumeApproval, findApprovedApproval } from "./cashBalanceApproval";
import { cashCompletionTerms } from "./cashCompletionTerms";
import { refuseCashBalanceApproval } from "./cashBalanceApprovalMessages";
import { IN_FLIGHT_FINANCE_STATUSES } from "./financeStatuses";
import { assertNoPendingDepositRequest } from "./depositRequestGuards";
import { assertOperatedDealMode, FINANCED_SALE_REQUIRES_DEAL_MESSAGE } from "./dealModes";
import {
  assertSaleMayCompleteForVehicle,
  consumeRootForSale,
} from "../commitments";
import {
  hookSaleCompleted,
  hookCommissionAccrued,
  hookTradeInAccepted,
  getOrgCurrency,
  commissionAccountingDate,
} from "../accounting/workflowHooks";
import {
  computeResoldProductMargin,
  planConsiderationMinor,
  planContraRevenueMinor,
  type FinancedSalePlanPayload,
} from "../accounting/postingRules";
import { isServerDerivedPlanVersion } from "./financedSalePostingPlan";
import {
  assertConcessionBuiltOnCurrentPlan,
  effectiveSupplierEntitlementMinor,
  financedConsignedNetMinor,
  resolveEffectiveEntitlementForCompletion,
  SUPPLIER_CONCESSION_REFUSALS,
} from "./supplierConcession";
import { isChartInitialized } from "../chartOfAccounts";
import { toMinorUnits, fromMinorUnits, denominationOf, isValidMinorAmount, addMinor } from "./money";
import { requireSupplierAmountMinor, requireTradeInValueMinor } from "./supplierPaymentAmounts";
import { effectiveCommissionMode } from "./commissionMode";
import { assertProfitApproved, saleRequiresMinimumProfit } from "./profitApproval";
import { assertVehicleNotDeleted, assertVehicleReadyForSale } from "./vehicleLiveness";
import { computeVehicleCapitalizedCost, vehicleHasCostBasis } from "./vehicleCost";
import { actorMayReadVehicleCost } from "./vehicleCostVisibility";
import { computeConsignedSupplierPosition } from "../../lib/financingEconomics";
import { openSupplierReceivable } from "../supplierReceivables";
import {
  allocatedDepositForVehicle,
  throwAllocationRequired,
  assertQuoteDepositConservation,
} from "./depositAllocation";
import { type DepositApplicationTreatment, recordDepositApplication } from "./depositApplications";
import { applyOpeningDepositsToSale } from "./openingDepositApplication";
import { planDepositSettlementApplication } from "./depositSettlementPlan";
import {
  consignedSettlementRoute,
  dealershipCollectsGross,
  isConsignedAgentSale,
  type ConsignedSettlementRoute,
} from "./vehicleOwnership";
import {
  allocatePaymentToReceivable,
  createCanonicalPayment,
  ensureReceivableDocument,
} from "../subledger";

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

type SaleStatus = "PENDING" | "COMPLETED" | "CANCELLED";
type FinancingType = "CASH" | "FINANCED" | "LEASE";

type SaleCompletionArgs = {
  orgId: Id<"organizations">;
  vehicleId: Id<"vehicles">;
  customerId: Id<"customers">;
  salespersonId: Id<"users">;
  salePrice: number;
  saleDate: number;
  status?: SaleStatus;
  quoteId?: Id<"quotes">;
  applicationId?: Id<"financeApplications">;
  /**
   * The frozen recognition plan for an external financed deal settled through
   * the dealership. Built and validated by the caller BEFORE this runs, because
   * a plan that cannot be built must refuse the whole finalization rather than
   * leave a sale row behind.
   */
  financedSalePlan?: FinancedSalePlanPayload;
  /**
   * SCRUM-390 (OR-5): G and C of the v2 financed-sale plan this completion
   * froze, in minor units of `currency`. Supplied ONLY by
   * `applications.finalizeDeal` and only under plan v2. It applies only to a
   * dealer-owned car (a consigned sale ignores it) and is frozen onto the sale
   * row so `recalculateCommission` never re-derives from the application.
   */
  commissionBase?: CommissionBase;
  taxRate?: number;
  taxAmount?: number;
  dealerFees?: number;
  downPayment?: number;
  tradeInVehicleId?: Id<"vehicles">;
  tradeInValue?: number;
  financingType?: FinancingType;
  loanAmount?: number;
  apr?: number;
  termMonths?: number;
  warrantySold?: number;
  warrantyCost?: number;
  warrantyTermMonths?: number;
  gapSold?: number;
  gapCost?: number;
  gapTermMonths?: number;
  idempotencyKey?: string;
  actorId: Id<"users">;
  // Where the buyer's money went, on a consigned (SOURCED) sale only. Omitted
  // means THROUGH_DEALERSHIP — see consignedSettlementRoute(). Ignored for
  // dealer-owned stock, which has no supplier to settle with.
  supplierSettlementRoute?: ConsignedSettlementRoute;
  /**
   * What the third party pays the supplier DIRECTLY, in minor units, on the
   * direct route only. Omitted means "the buyer pays him the sale price", which
   * is the cash direct case and stays exactly as it was.
   *
   * A FINANCED direct deal must pass the finance company's approved purchase
   * amount here, because that — not the sale price — is what reaches him. The
   * two differ whenever the company approves below the quotation, and deriving
   * the dealership's claim from the sale price in that case made the supplier
   * debtor for money that never passed through his hands. See
   * `computeConsignedSupplierPosition`.
   */
  supplierGrossReceiptMinor?: number;
  /**
   * The currency `supplierGrossReceiptMinor` is denominated in — the
   * application's pinned `economicsCurrency`, which is NOT always the org's.
   *
   * Required whenever the amount is supplied. Completion refuses rather than
   * converting when the two disagree; see the check in `completeSale`.
   */
  supplierGrossReceiptCurrency?: string;
  // What happens to the customer's reservation deposit. Required on a consigned
  // sale that has one — see resolveReservationDeposits.
  depositResolution?: {
    treatment: DepositTreatment;
    reason?: string;
    /** Required for REFUND_TO_CUSTOMER — the deposit's own method may be OTHER, which cannot be paid out. */
    refundMethod?: DepositMethod;
    bankAccountId?: Id<"bankAccounts">;
  };
  // MANUAL commission mode carries the manager-entered amount through
  // completion untouched. Populated from the existing sale when completing a
  // draft; undefined for freshly-created sales.
  existingCommissionAmount?: number;
};

export type CommissionBase = { approvedMinor: number; contributionMinor: number; currency: string };

/**
 * SCRUM-390 (OR-5): the frozen G and C, still in integer MINOR units of the sale
 * currency, or null when the recorded pair cannot be trusted - a currency other
 * than the organization's, an unsupported currency, or an amount that is not a
 * non-negative safe integer. They stay minor so the margin subtraction is exact
 * and a tier threshold is never straddled by float error. One check for
 * completion and recalculation, so neither can accept what the other refuses;
 * each caller words its own refusal.
 */
export function financedMarginOf(
  base: CommissionBase,
  orgCurrency: string
): CommissionBase | null {
  if (base.currency !== orgCurrency || !denominationOf(base.currency)) return null;
  if (!isValidMinorAmount(base.approvedMinor) || !isValidMinorAmount(base.contributionMinor)) return null;
  return base;
}

type PreparedSaleCompletion = {
  vehicle: Doc<"vehicles">;
  customer: Doc<"customers">;
  quote: Doc<"quotes"> | null;
  financeApplication: Doc<"financeApplications"> | null;
  leadId?: Id<"leads">;
  commissionAmount?: number;
  /** The frozen OR-5 operands, present only when they apply to this completion. */
  commissionBase?: CommissionBase;
  currency: string;
  /**
   * SCRUM-766 PR-C: the supplier's concession S on a sourced vehicle, read from the finalizing
   * application (0 when none). Apply subtracts it from the cost basis so everything downstream
   * (payable, claim, margin, GL) inherits E_eff = E - S.
   */
  supplierConcessionMinor: number;
  /** M = K - E_eff - contra, signed, when the commission basis was derived at prepare time. */
  consignedFinancedNetMinor?: number;
  // True when the commission amount is already known at completion, in EITHER
  // mode. MANUAL used to defer accrual to payment time so the amount stayed
  // editable; it no longer does — recognition follows measurability, and a
  // wrong amount is corrected by a signed adjusting entry rather than by being
  // left unposted. Both branches below now set this from `commissionAmount`
  // alone, so the mode no longer decides it.
  accrueAtCompletion: boolean;
  resolvedSupplierId?: Id<"suppliers">;
  /** The master's display name and version, from the SAME read as `resolvedSupplierId` (N3). */
  supplierSnapshotName?: string;
  supplierSnapshotVersion?: number;
};

/**
 * Why a financed sale settled directly with the supplier cannot be recorded as
 * a plain sale. Shared so the refusal reads identically wherever it fires, and
 * so the two places that enforce it cannot drift into describing it differently.
 */
/**
 * SCRUM-886 round 10: what a caller WITHOUT `view:cost_price` is told when a consigned sale is refused
 * because of the supplier terms recorded on the car (no supplier amount, or the supplier would be paid
 * less than his entitlement). It names no amount and does not say which reason applied, so the answer
 * is the same whatever the stored cost or the submitted price. English text equal to
 * `ServerError_CONSIGNED_SALE_NEEDS_COST_ACCESS` in lib/i18n/domains/common.ts.
 */
export const CONSIGNED_SALE_NEEDS_COST_ACCESS_MESSAGE =
  "This sale cannot be completed as entered because of the supplier terms recorded on the car. Ask someone who can see vehicle costs to review them. Nothing has been changed.";

export const FINANCED_DIRECT_NEEDS_APPROVED_AMOUNT =
  "This is a financed sale of the supplier's car settled directly with him, so what the finance company approved is what he actually receives — and the dealership's claim on him is measured from it. That amount lives on the finance application, so this deal has to be completed through the financing workflow rather than recorded as a sale directly.";

/** SCRUM-390: `ConvexError.data.code` of a finalize refused for an unusable commission base. */
export const COMMISSION_BASE_UNUSABLE_CODE = "COMMISSION_BASE_UNUSABLE";
/** SCRUM-390: `ConvexError.data.code` of a commission recalculation refused for an unusable frozen base. */
export const COMMISSION_BASE_UNUSABLE_RECALC_CODE = "COMMISSION_BASE_UNUSABLE_RECALC";

/**
 * Why a commission cannot be recalculated on an already-completed financed
 * direct sale that has no usable record of what it earned.
 *
 * Deliberately NOT `FINANCED_DIRECT_NEEDS_APPROVED_AMOUNT`, which tells the
 * operator to complete the deal through the financing workflow. That is right
 * advice when the sale is being created and useless when it was completed
 * months ago — the sale exists, the ledger has moved, and the missing thing is
 * the sale's own recorded earning. Pointing a manager at the wrong remedy on a
 * refusal that concerns somebody's pay is worse than saying less.
 */
export const CONSIGNED_RECALC_NEEDS_FROZEN_MARGIN =
  "This sale is the supplier's car, financed, and settled directly with him, but it carries no usable record of what the dealership earned on it — so a commission cannot be worked out. Its recorded margin is missing, unreadable, or in a different currency from the organization's. Have the deal's figures corrected before recalculating; the existing commission has been left untouched.";

/**
 * What this preparation is FOR. Passed explicitly rather than inferred from
 * `args.status`, because the canonical commitment check below is the whole
 * difference between the two and a derived answer is exactly the distributed
 * inference SCRUM-195 exists to remove. Required, so a future caller has to
 * decide rather than inherit somebody else's default.
 */
type SalePreparationIntent = "DRAFT" | "COMPLETION";

/**
 * SCRUM-69 / SCRUM-532. The one door that may complete a car held by a finance
 * application. It is a SEPARATE positional parameter of `completeSale`, never a
 * field of `SaleCompletionArgs`: `sales.create` spreads its validated args into
 * `completeSale`, so a field there would be caller-presentable.
 */
type CompletionDoor = {
  kind: "FINANCE_FINALIZATION";
  applicationId: Id<"financeApplications">;
};

/** SCRUM-69. Must equal `ServerError_SALE_COMPLETES_THROUGH_FINANCE_APPLICATION` (en) in lib/i18n/domains/sales.ts. */
const SALE_COMPLETES_THROUGH_FINANCE_APPLICATION_MESSAGE =
  "This car has a finance application in progress. Complete the sale from the deal page.";

/**
 * Stale ACTIVE FINANCE claims accumulate (nothing transitions a claim), but only one per finance
 * application on that car, so the bound is generous. RESERVATION and DEPOSIT history is not
 * counted: the scan is kind-scoped by index.
 */
const FINANCE_CLAIM_SCAN_LIMIT = 256;

/**
 * INVARIANT: while a vehicle carries a LIVE finance claim (an ACTIVE FINANCE claim whose
 * application is DRAFT, PENDING_DOCS, UNDER_REVIEW or APPROVED), it becomes SOLD only through
 * `applications.finalizeDeal` for that application. Liveness is judged by the application's
 * status, the same way `resolveCanonicalBinding` does, because a claim row is never
 * transitioned after a rejection or cancellation. Fail closed: a claim with no application, a
 * missing or foreign-org application, or more rows than the bound refuses.
 */
async function assertFinanceHeldVehicleCompletesThroughDeal(
  ctx: MutationCtx,
  args: { orgId: Id<"organizations">; vehicleId: Id<"vehicles">; door?: CompletionDoor }
): Promise<void> {
  const claims = await ctx.db
    .query("vehicleCommitmentClaims")
    .withIndex("by_org_vehicle_kind_status", (q) =>
      q
        .eq("orgId", args.orgId)
        .eq("vehicleId", args.vehicleId)
        .eq("evidenceKind", "FINANCE")
        .eq("status", "ACTIVE")
    )
    .take(FINANCE_CLAIM_SCAN_LIMIT + 1);
  const refuse = (): never =>
    throwAppError(
      AppErrorCode.SALE_COMPLETES_THROUGH_FINANCE_APPLICATION,
      SALE_COMPLETES_THROUGH_FINANCE_APPLICATION_MESSAGE
    );
  if (claims.length > FINANCE_CLAIM_SCAN_LIMIT) {
    console.error("assertFinanceHeldVehicleCompletesThroughDeal: claim scan bound exceeded", args.vehicleId);
    refuse();
  }
  // The door's own application is exempt; every other FINANCE claim is judged below.
  const others = claims.filter(
    (claim) =>
      !(
        args.door !== undefined &&
        args.door.kind === "FINANCE_FINALIZATION" &&
        claim.applicationId === args.door.applicationId
      )
  );
  // A claim with no application cannot be shown dead: fail closed.
  if (others.some((claim) => !claim.applicationId)) refuse();
  const uniqueIds = [...new Set(others.map((claim) => claim.applicationId!))];
  const applications = await Promise.all(uniqueIds.map((id) => ctx.db.get(id)));
  for (const application of applications) {
    const holdsCar =
      !application ||
      application.orgId !== args.orgId ||
      IN_FLIGHT_FINANCE_STATUSES.includes(application.status);
    if (holdsCar) refuse();
  }
}

async function prepareSaleCompletion(
  ctx: MutationCtx,
  args: SaleCompletionArgs,
  intent: SalePreparationIntent,
  door?: CompletionDoor
): Promise<PreparedSaleCompletion> {
  // SCRUM-495 (OR-7): every sale creation and completion path passes here, so a LEASE draft
  // cannot be completed; it can still be edited or cancelled via `sales.update`.
  assertOperatedDealMode(args.financingType);
  // SCRUM-504 / SCRUM-415 (D-33): a FINANCED sale completes ONLY through finalizeDeal's
  // FINANCE_FINALIZATION door, and only for the sale's own application. A present applicationId
  // on a stored row (legacy or drifted) is not authority: createDraft, create, completeDraft (via
  // completeExistingSale) and completeSalesForLineItems pass no door and are refused here, before
  // any write. Same code and message as the SCRUM-504 absent-application refusal.
  if (
    args.financingType === "FINANCED" &&
    !(
      door?.kind === "FINANCE_FINALIZATION" &&
      args.applicationId !== undefined &&
      door.applicationId === args.applicationId
    )
  ) {
    throwAppError(AppErrorCode.FINANCED_SALE_REQUIRES_DEAL, FINANCED_SALE_REQUIRES_DEAL_MESSAGE);
  }

  const vehicle = await ctx.db.get(args.vehicleId);
  if (vehicle?.orgId !== args.orgId) {
    throwAppError(AppErrorCode.VEHICLE_NOT_FOUND, "Vehicle not found in this organization.");
  }
  if (vehicle.status === "SOLD") {
    throwAppError(AppErrorCode.VEHICLE_ALREADY_SOLD, "This vehicle has already been sold.");
  }
  if (vehicle.status === "ARCHIVED") {
    throwAppError(AppErrorCode.VEHICLE_ARCHIVED, "Cannot sell an archived vehicle. Restore it first.");
  }
  // SCRUM-641 (D-35): a soft-deleted car is never sold or drafted. AFTER the SOLD and ARCHIVED
  // checks so a car that was sold and then flagged deleted still reports SOLD, and for BOTH
  // intents (a DRAFT is the first step of a sale). Replay of an already-completed command never
  // reaches here: `runWithIdempotency` answers it before the body, and `finalizeDeal` returns an
  // already-closed sale early.
  assertVehicleNotDeleted(vehicle);
  // SCRUM-693 PR-B F1: a car parked in inspection or repair (an unwound deal's returned car) is
  // not sold or drafted until an authorized edit clears it. AFTER the deleted check, both intents.
  assertVehicleReadyForSale(vehicle);
  if (intent === "COMPLETION" && vehicle.sourceType !== "SOURCED") {
    await assertOpeningVehicleBasis(ctx, args.orgId, args.vehicleId, args.saleDate);
  }
  let supplierSnapshotVersion: number | undefined;
  let supplierSnapshotName: string | undefined;
  let resolvedSupplierId: Id<"suppliers"> | undefined;
  if (intent === "COMPLETION" && vehicle.sourceType === "SOURCED") {
    const rawName = vehicle.sourcedFromName?.trim();
    if (!rawName || rawName === "Unknown supplier") {
      throwSupplierError(
        SUPPLIER_ERROR.IDENTITY_UNRESOLVED,
        SUPPLIER_IDENTITY_UNRESOLVED_MESSAGE,
      );
    }
    // The id, not the name, is the identity (N5/N6): a SOURCED car with no id, a missing supplier or
    // another organization's supplier refuses HERE, before any write, so no obligation is created
    // that the settlement doors would later refuse for good.
    const snap = await requireSupplierSnapshotForCompletion(ctx, args.orgId, vehicle.sourcedSupplierId);
    resolvedSupplierId = snap.supplierId;
    supplierSnapshotName = snap.supplierSnapshotName;
    supplierSnapshotVersion = snap.supplierSnapshotVersion;
  }

  const customer = await ctx.db.get(args.customerId);
  if (customer?.orgId !== args.orgId) {
    throwAppError(AppErrorCode.CUSTOMER_NOT_FOUND, "Customer not found in this organization.");
  }

  if (args.tradeInVehicleId) {
    const tradeInVehicle = await ctx.db.get(args.tradeInVehicleId);
    if (tradeInVehicle?.orgId !== args.orgId) {
      throw new ConvexError("Trade-in vehicle not found in this organization.");
    }
  }

  let leadId: Id<"leads"> | undefined;
  let quote: Doc<"quotes"> | null = null;
  if (args.quoteId) {
    quote = await ctx.db.get(args.quoteId);
    if (quote?.orgId !== args.orgId) {
      throwAppError(AppErrorCode.QUOTE_NOT_FOUND, "Quote not found in this organization.");
    }
    assertQuoteMatchesSale(quote, args);
    // SCRUM-495 (OR-6 / OR-7): a quote left in a retired mode does not become a
    // sale, whatever financing type the caller names.
    assertOperatedDealMode(quote.mode);
    leadId = quote.leadId;

    // SCRUM-444 DA-03: the shared boundary of `sales.create`,
    // `sales.completeFromQuote`, `sales.completeDraft` and
    // `applications.finalizeDeal`. A deposit request still waiting on this deal
    // would be orphaned by the sale closing it, so completion refuses first —
    // before any write. A DRAFT commits nothing and is not gated, and carries no quote (SCRUM-425), so completeDraft reaches this guard only through the other doors' lineage.
    if (intent === "COMPLETION") {
      await assertNoPendingDepositRequest(ctx, {
        orgId: args.orgId,
        quoteId: args.quoteId,
        action: "complete the sale",
      });
    }
  }

  // SCRUM-766 PR-C: the application this sale finalizes, kept for the supplier concession.
  let financeApplication: Doc<"financeApplications"> | null = null;
  if (args.applicationId) {
    const app = await ctx.db.get(args.applicationId);
    if (app?.orgId !== args.orgId) {
      throw new ConvexError("Finance application not found in this organization.");
    }
    if (
      app.customerId !== args.customerId ||
      app.vehicleId !== args.vehicleId ||
      (args.quoteId && app.quoteId !== args.quoteId)
    ) {
      throw new ConvexError("Finance application does not match the sale source records.");
    }
    financeApplication = app;
    // SCRUM-495: the mode the application froze at submission is the one its
    // deal reads everywhere, so it is refused on the same footing as the quote.
    assertOperatedDealMode(app.quoteModeAtSubmission);
  }

  const membership = await requireOrgMember(ctx, args.orgId, args.salespersonId);

  const orgSettings = await ctx.db
    .query("orgSettings")
    .withIndex("by_org", (q) => q.eq("orgId", args.orgId))
    .unique();

  // SCRUM-778: an automatic commission requires an explicit stored AUTO opt-in.
  const commissionMode = effectiveCommissionMode(orgSettings);

  let commissionAmount: number | undefined;
  // Commission expense is recognized once the obligation is both probable (the
  // sale completed) and measurable (an amount exists) — dated to the sale, so it
  // lands in the same period as the revenue it was earned against.
  //
  // AUTO modes derive the amount here, so they are measurable at completion.
  // MANUAL is measurable at completion only when a manager already entered an
  // amount on the draft; otherwise nothing accrues until one is set, and
  // sales.setCommissionAmount accrues it then. Deferring MANUAL accrual to
  // PAYMENT (the previous behavior) recognized the expense on a cash basis
  // inside an accrual ledger: a car sold in July with its commission paid in
  // August showed full margin in July and a naked expense in August.
  // Resolved before the commission block, which needs it to read the supplier
  // receipt: that amount arrives in MINOR units and this calculator works in
  // major ones, and converting with the wrong scale is the exact class of
  // defect this change exists to remove.
  const currency = await getOrgCurrency(ctx, args.orgId);

  // Legacy entitlements must refuse before concession or commission calculations round them.
  if (intent === "COMPLETION" && isConsignedAgentSale(vehicle) && vehicle.sourceCost !== undefined) {
    requireSupplierAmountMinor(vehicle.sourceCost, currency);
  }

  // Refused BEFORE the commission is worked out, not after.
  //
  // Both this and the commission calculator refuse the same missing fact, and
  // the commission block runs first — so without this the operator recording a
  // financed direct sale was told his salesperson's commission could not be
  // calculated, when the real answer is that this deal does not belong in this
  // form at all. The specific refusal has to reach him first, and it applies to
  // a draft as much as to a completion: a draft that can never be completed is
  // not a useful thing to have created.
  if (
    isConsignedAgentSale(vehicle) &&
    !dealershipCollectsGross(
      consignedSettlementRoute({ supplierSettlementRoute: args.supplierSettlementRoute })
    ) &&
    (args.financingType === "FINANCED" || args.financingType === "LEASE") &&
    args.supplierGrossReceiptMinor === undefined
  ) {
    throw new ConvexError(FINANCED_DIRECT_NEEDS_APPROVED_AMOUNT);
  }

  // SCRUM-766 PR-C: the supplier's concession, read from the APPLICATION row (never a client
  // argument) and applied only if the vehicle is still the contract it was agreed against.
  // A deal with no concession gets 0 and the entitlement untouched.
  const supplierTerms =
    intent === "COMPLETION" && financeApplication !== null
      ? resolveEffectiveEntitlementForCompletion({ app: financeApplication, vehicle, currency })
      : { concessionMinor: 0, contractEntitlementMinor: undefined };
  const supplierConcessionMinor = supplierTerms.concessionMinor;
  // A stored concession is applied only on a v3 plan (the one that carries the commission basis below);
  // a sale built without one refuses before any write rather than lowering the payable alone.
  assertConcessionBuiltOnCurrentPlan({ concessionMinor: supplierConcessionMinor, plan: args.financedSalePlan });

  // The ONE commission basis of a financed consigned deal: M = K - E_eff - contra
  // (owner c22421: whoever covers the gap, the margin is the same). Computed here from the
  // plan and the effective entitlement, frozen on the sale at apply time (where it is asserted
  // equal), and read back by recalculation. This replaces the earlier basis for ALL consigned
  // financed completions on a server-derived plan, not only those with a concession.
  let consignedFinancedNet: { netMinor: number; currency: string } | undefined;
  if (
    intent === "COMPLETION" &&
    isConsignedAgentSale(vehicle) &&
    args.financedSalePlan &&
    isServerDerivedPlanVersion(args.financedSalePlan.version) &&
    vehicleHasCostBasis(vehicle)
  ) {
    const capitalizedCost = await computeVehicleCapitalizedCost(ctx, vehicle);
    if (capitalizedCost > 0) {
      const entitlementMinor = toMinorUnits(capitalizedCost, currency);
      if (supplierConcessionMinor > 0 && supplierTerms.contractEntitlementMinor !== entitlementMinor) {
        throw new ConvexError(SUPPLIER_CONCESSION_REFUSALS.BASIS_STALE);
      }
      consignedFinancedNet = {
        netMinor: financedConsignedNetMinor({
          considerationMinor: planConsiderationMinor(args.financedSalePlan),
          entitlementMinor: effectiveSupplierEntitlementMinor({
            entitlementMinor,
            concessionMinor: supplierConcessionMinor,
          }),
          contraMinor: planContraRevenueMinor(args.financedSalePlan),
        }),
        currency,
      };
    }
  }

  // SCRUM-390 (OR-5): applies to a completion of a dealer-owned car only; a consigned
  // sale keeps its frozen-margin basis and a draft commits nothing.
  let commissionBase: CommissionBase | undefined;
  let financedMargin: CommissionBase | undefined;
  if (intent === "COMPLETION" && args.commissionBase && !isConsignedAgentSale(vehicle)) {
    const margin = financedMarginOf(args.commissionBase, currency);
    if (!margin) {
      // Coded so an Arabic screen can translate it (lib/errors.ts getLocalizedErrorMessage);
      // `message` stays the English text every existing caller already shows.
      throw new ConvexError({
        code: COMMISSION_BASE_UNUSABLE_CODE,
        message: `This deal's financing figures (recorded in ${args.commissionBase.currency}) cannot be used to work out the commissionable vehicle margin in the dealership's currency (${currency}). Settle the deal's currency and figures before completing it.`,
        baseCurrency: args.commissionBase.currency,
        orgCurrency: currency,
      });
    }
    commissionBase = args.commissionBase;
    financedMargin = margin;
  }

  let accrueAtCompletion = false;
  if (commissionMode === "MANUAL") {
    commissionAmount = args.existingCommissionAmount;
    accrueAtCompletion = commissionAmount != null;
  } else {
    commissionAmount = await computeAutoCommissionAmount(ctx, {
      salePrice: args.salePrice,
      vehicle,
      commissionMode,
      memberCommissionRate: membership.commissionRate,
      commissionTiers: orgSettings?.commissionTiers ?? [],
      // The same settlement facts the claim and the journal are built from, so
      // payroll cannot be measured on a spread the ledger never recognized.
      // In MAJOR units here because this calculator works in them; the amount
      // itself is validated against the currency further down.
      supplierGrossReceipt:
        args.supplierGrossReceiptMinor !== undefined
          ? fromMinorUnits(args.supplierGrossReceiptMinor, currency)
          : undefined,
      settlementRoute: args.supplierSettlementRoute,
      externallyFinanced: args.financingType === "FINANCED" || args.financingType === "LEASE",
      financedMargin,
      consignedFinancedNet,
    });
    accrueAtCompletion = commissionAmount != null;
  }

  if (intent === "COMPLETION") {
    // Amounts first — pure input validation, in the position it already
    // occupied (both completion callers ran it immediately after this
    // function returned and before their first write).
    assertCompletableSaleAmounts(args, currency);

    // SCRUM-69 / SCRUM-532: a car held by a finance application in flight completes only
    // through finalizeDeal for that application. Read-only, and ahead of anything that
    // consumes or releases a claim.
    await assertFinanceHeldVehicleCompletesThroughDeal(ctx, {
      orgId: args.orgId,
      vehicleId: args.vehicleId,
      door,
    });

    // === SCRUM-195 M3 — THE CANONICAL COMMITMENT CHECK ===================
    //
    // ONE boundary for all four public completion doors: sales.create,
    // sales.completeFromQuote, sales.completeDraft and
    // applications.finalizeDeal. Each of them used to carry its own copy,
    // which is the caller-drift defect this program exists to eliminate — a
    // fifth caller of `completeSale` would have inherited nothing at all.
    // Here it cannot be bypassed: every completion path reaches this
    // function, and `intent` is a required argument.
    //
    // ⚠️ POSITION IS LOAD-BEARING, AND NOT ONLY FOR SAFETY. Everything above
    // is authorization, input validation and quote/org/mismatch validation;
    // everything below is the first irreversible business write. Placed any
    // EARLIER it answered "committed to another deal" for a deal whose quote
    // simply did not exist or did not match — replacing a precise validation
    // failure with a misleading one and hiding the real defect. Placed any
    // LATER a refused sale would already have written a row.
    //
    // A FREE vehicle passes: a walk-in sale is ordinary business. A sale with
    // NO lineage on a committed car refuses, because naming no evidence
    // against a held car proves nothing.
    await assertSaleMayCompleteForVehicle(ctx, {
      orgId: args.orgId,
      vehicleId: args.vehicleId,
      lineage: { quoteId: args.quoteId },
      actingCustomerId: args.customerId,
      vehicle,
    });

    // SCRUM-260: the minimum-profit approval, judged here for the same reason
    // as the check above — every completion door reaches this line — and
    // against the price this sale is about to persist, not a figure a door or
    // client derived. After the commitment check so its refusal order holds;
    // a DRAFT is not a sale and is not gated.
    if (saleRequiresMinimumProfit({ financingType: args.financingType, quote })) {
      await assertProfitApproved(ctx, {
        orgId: args.orgId,
        vehicle,
        salePrice: args.salePrice,
        currency,
        subject: "sale",
      });
    }
  }

  return {
    vehicle,
    customer,
    quote,
    financeApplication,
    leadId,
    commissionAmount,
    commissionBase,
    currency,
    accrueAtCompletion,
    supplierConcessionMinor,
    consignedFinancedNetMinor: consignedFinancedNet?.netMinor,
    resolvedSupplierId,
    supplierSnapshotName,
    supplierSnapshotVersion,
  };
}

/**
 * The single source of the automatic-commission calculation, shared by sale
 * completion and by sales.recalculateCommission (the manager's fix-up after a
 * missing vehicle cost is corrected).
 *
 * Returns `undefined` when the vehicle has no trustworthy cost basis (C3: the
 * capitalized cost would be ~zero, so commissioning would pay on ~the full
 * sale price — instead the sale is flagged for a manager). When a cost basis
 * IS present it always returns a number, including an explicit 0, so that a
 * stored `commissionAmount == null` on a completed AUTO sale unambiguously
 * means "never computed" rather than "computed as zero".
 */
export async function computeAutoCommissionAmount(
  ctx: MutationCtx,
  args: {
    salePrice: number;
    vehicle: Doc<"vehicles">;
    commissionMode: string;
    memberCommissionRate: number | undefined;
    commissionTiers: CommissionTier[];
    /**
     * What actually reaches the supplier on a consigned DIRECT sale, in major
     * units. Omitted means "the sale price", which is the cash direct case and
     * every owned sale.
     *
     * Required on a financed direct deal, where it is the approved purchase
     * amount. See `commissionableEarnings` below for why it may not be inferred.
     */
    supplierGrossReceipt?: number;
    /** The route this sale settles on; absent reads as THROUGH_DEALERSHIP. */
    settlementRoute?: ConsignedSettlementRoute;
    /**
     * Whether a third party financed this sale (FINANCED or LEASE). It decides
     * whether an absent `supplierGrossReceipt` is the ordinary cash-direct case
     * or missing evidence that must be refused — see `commissionableEarnings`.
     */
    externallyFinanced: boolean;
    /**
     * What a COMPLETED consigned sale already recorded as its recognized
     * earning, in major units. When given it is used verbatim and nothing is
     * read from the vehicle.
     *
     * Only recalculation supplies this, and only for a sale that has one.
     * Completion cannot: it is the thing computing the figure in the first
     * place. The distinction matters because the two operands age differently
     * — the supplier receipt is frozen on the sale, while the vehicle's
     * capitalized cost is a live row that a later correction can move. Deriving
     * a commission from one frozen and one live operand produced a payable the
     * GL, the supplier claim and every report disagreed with.
     */
    frozenRecognizedEarnings?: number;
    /**
     * SCRUM-390 (OR-5): G and C, in integer minor units, of a dealer-owned financed sale
     * completed under a v2 plan. When given, the base is the "Commissionable
     * vehicle margin" G - C - cost (never below 0) instead of salePrice - cost.
     * Completion and recalculation feed it from the SAME frozen sale-row
     * values; nothing is read from the application.
     */
    financedMargin?: CommissionBase;
    /**
     * SCRUM-766 PR-C: M = K - E_eff - contra of a financed CONSIGNED deal on a server-derived
     * plan, signed, in integer minor units. When given it is the commissionable earning (never
     * below 0), whichever way the supplier is settled. Completion derives it from the plan and
     * the effective entitlement; recalculation passes the frozen figure as
     * `frozenRecognizedEarnings` instead.
     */
    consignedFinancedNet?: { netMinor: number; currency: string };
  }
): Promise<number | undefined> {
  let grossProfit: number;
  if (args.consignedFinancedNet !== undefined && args.frozenRecognizedEarnings === undefined) {
    if (!vehicleHasCostBasis(args.vehicle)) return undefined;
    grossProfit = fromMinorUnits(
      Math.max(0, args.consignedFinancedNet.netMinor),
      args.consignedFinancedNet.currency
    );
  } else if (args.frozenRecognizedEarnings !== undefined) {
    // The sale already recorded what it earned, and that figure is what the
    // ledger booked. Nothing is re-derived from the vehicle here — not even
    // its cost — because the vehicle is a live row and the earning is not.
    grossProfit = args.frozenRecognizedEarnings;
  } else {
    if (!vehicleHasCostBasis(args.vehicle)) return undefined;
    // Same cost basis the GL uses for COGS (purchase + landed costs +
    // capitalized reconditioning expenses) so commission, the GL, and the
    // operational reports all show the same margin for a sale.
    const vehicleCost = await computeVehicleCapitalizedCost(ctx, args.vehicle);
    grossProfit = commissionableEarnings({
      salePrice: args.salePrice,
      vehicleCost,
      vehicle: args.vehicle,
      supplierGrossReceipt: args.supplierGrossReceipt,
      settlementRoute: args.settlementRoute,
      externallyFinanced: args.externallyFinanced,
      financedMargin: args.financedMargin,
    });
  }
  if (args.commissionMode === "AUTO_TIERS") {
    return calculateCommissionFromTiers(grossProfit, args.commissionTiers);
  }
  const rate = args.memberCommissionRate ?? 0;
  return rate > 0 ? grossProfit * (rate / 100) : 0;
}

/**
 * The base automatic salesperson commission is calculated on.
 *
 * **Dealership ruling (SCRUM-30):** commission is measured on *recognized,
 * realized dealership earnings* — never on `salePrice − cost` merely because
 * that happens to equal the commercial spread.
 *
 * On a financed DIRECT deal those are not the same number. With a sale at
 * 20,000, a supplier entitlement of 15,000 and an approved purchase amount of
 * 18,000, the dealership recognizes 3,000 of agency revenue. The remaining
 * 2,000 is `salePrice − approved`: per SCRUM-23 it appears on no invoice and no
 * receipt, and it is a management figure. Commissioning it would pay real
 * payroll money — an accrued expense and an employee payable — against an
 * earning the ledger never recognized.
 *
 * It stays out of the base even when the customer pays that 2,000 directly to
 * the dealership. Such a payment must first be explicitly recorded and
 * classified as dealership income belonging to this sale; if the commission
 * plan then marks that component commission-eligible, the base becomes the SUM
 * of two recognized components. It must never be reached by falling back to
 * `salePrice − cost`, because that route also moves payroll whenever an
 * internal quotation or sale-price figure changes with no money attached to it.
 *
 * Every other case is unchanged and deliberately so:
 *   - an owned sale — the dealership sells its own car and the whole spread is
 *     its earning. Except (SCRUM-390, OR-5) an owned sale completed under a
 *     financed-sale plan v2, whose realized basis is G - C: the finance
 *     company's approved amount less the dealership's forward contribution,
 *     both frozen on the sale row. Never below 0 after cost;
 *   - a consigned THROUGH_DEALERSHIP sale — the dealership collects the gross
 *     and the customer is contractually liable for the full sale price, so the
 *     spread over the entitlement is genuinely recognized;
 *   - a cash DIRECT sale — the buyer pays the supplier the sale price, so the
 *     basis IS the sale price.
 *
 * **Missing evidence is not a cash sale.** On a financed DIRECT deal the
 * supplier receipt is the approved purchase amount, and it is the only thing
 * that distinguishes the recognized 3,000 from the commercial 5,000. Reading an
 * absent value as "then use the sale price" would restore the exact basis this
 * ruling removed, silently, on the one path that pays real payroll money — and
 * it is reachable: `/admin`'s raw-JSON record editor can clear the field on a
 * completed sale, and rows written before this branch never carried it. So the
 * calculator refuses instead. In `recalculateCommission` the throw rolls the
 * mutation back, which is precisely the required outcome: the existing
 * commission is left exactly as it was rather than being replaced by a number
 * nobody can substantiate.
 */
function commissionableEarnings(args: {
  salePrice: number;
  vehicleCost: number;
  vehicle: Doc<"vehicles">;
  supplierGrossReceipt?: number;
  settlementRoute?: ConsignedSettlementRoute;
  externallyFinanced: boolean;
  /** OR-5: G and C in minor units; owned sales only (a consigned sale never receives it). */
  financedMargin?: CommissionBase;
}): number {
  const settlesDirect = !dealershipCollectsGross(
    consignedSettlementRoute({ supplierSettlementRoute: args.settlementRoute })
  );
  const consignedDirect = isConsignedAgentSale(args.vehicle) && settlesDirect;
  if (consignedDirect && args.externallyFinanced && args.supplierGrossReceipt === undefined) {
    throw new ConvexError(
      "This sale is the supplier's car, financed, and settled directly with him, but the amount the finance company actually paid him was not recorded on it. Commission is earned on what the dealership recognized over the supplier's entitlement, and without that amount it cannot be worked out. Record the approved purchase amount on the deal first."
    );
  }
  if (!consignedDirect && args.financedMargin) {
    // OR-5: G - C - cost in integer minor units, converted once, so no tier
    // threshold is straddled by float error; cost rounds as the ledger's COGS does.
    const { approvedMinor, contributionMinor, currency } = args.financedMargin;
    const marginMinor = approvedMinor - contributionMinor - toMinorUnits(args.vehicleCost, currency);
    return fromMinorUnits(Math.max(0, marginMinor), currency);
  }
  const realizedBasis = consignedDirect ? (args.supplierGrossReceipt ?? args.salePrice) : args.salePrice;
  return Math.max(0, realizedBasis - args.vehicleCost);
}

async function insertSaleRecord(
  ctx: MutationCtx,
  args: SaleCompletionArgs,
  prepared: PreparedSaleCompletion,
  status: "PENDING" | "COMPLETED",
  commissionAmount?: number
) {
  // SCRUM-808: allocated in this transaction, so a creation that rolls back hands out no number.
  const dealNumber = await dealNumberForNewSale(ctx, { orgId: args.orgId, applicationId: args.applicationId });
  const dealId = await commercialDealForSale(ctx, args, prepared, { dealNumber });
  return await ctx.db.insert("sales", {
    orgId: args.orgId,
    dealNumber,
    dealId,
    branchId: prepared.vehicle.branchId,
    vehicleId: args.vehicleId,
    customerId: args.customerId,
    salespersonId: args.salespersonId,
    salePrice: args.salePrice,
    saleDate: args.saleDate,
    status,
    taxRate: args.taxRate,
    taxAmount: args.taxAmount,
    dealerFees: args.dealerFees,
    downPayment: args.downPayment,
    tradeInVehicleId: args.tradeInVehicleId,
    tradeInValue: args.tradeInValue,
    financingType: args.financingType,
    loanAmount: args.loanAmount,
    apr: args.apr,
    termMonths: args.termMonths,
    warrantySold: args.warrantySold,
    warrantyCost: args.warrantyCost,
    warrantyTermMonths: args.warrantyTermMonths,
    gapSold: args.gapSold,
    gapCost: args.gapCost,
    gapTermMonths: args.gapTermMonths,
    commissionAmount,
    // SCRUM-390 (OR-5): set only by a COMPLETION that used the margin base
    // (prepareSaleCompletion leaves it undefined for a draft).
    commissionBase: prepared.commissionBase,
    quoteId: args.quoteId,
    applicationId: args.applicationId,
    leadId: prepared.leadId,
    idempotencyKey: args.idempotencyKey,
    // Only meaningful for a consigned sale. Writing it on dealer-owned stock
    // would claim a supplier settlement arrangement that does not exist.
    supplierSettlementRoute:
      prepared.vehicle.sourceType === "SOURCED" ? args.supplierSettlementRoute : undefined,
  });
}

type ResolvedReservationDeposits = {
  /**
   * Applied against what the CUSTOMER owes the dealership. Only this reduces
   * the sale's outstanding balance; a deposit that went to the supplier
   * settlement, was refunded, or awaits a manual journal did not.
   */
  previouslyCollected: number;
  appliedDeposits: Array<{ depositId: Id<"deposits">; customerId: Id<"customers">; amount: number }>;
  /**
   * Applied against the supplier's settlement instead. The GL credit for this
   * already reduced Receivable from Suppliers, so the claim opened below has to
   * open net of it or the subledger and the ledger disagree from the outset.
   */
  appliedToSupplierSettlement: number;
  /**
   * SCRUM-886 round 12: the text of a COST-derived refusal of `planDepositSettlementApplication` (no recorded supplier cost, or a
   * deposit larger than the margin). Recorded instead of thrown, and thrown by `passSupplierCostGate` once every caller-controlled
   * refusal of the whole command has been decided. Never set on a path that completes: the gate always throws it.
   */
  deferredCostRefusal?: string;
};

/**
 * Decides what happens to the reservation deposit (عربون) when a sale
 * completes.
 *
 * The reservation deposit is money paid to the DEALERSHIP against its own
 * receipt voucher. It is not the financing down payment, which the customer
 * pays to the finance company; nothing here may move one into the other.
 *
 * On a dealer-owned sale the answer has never been ambiguous — the customer
 * owes the dealership the whole price, so the deposit comes off that — and it
 * stays implicit. A consigned sale settled THROUGH_DEALERSHIP is the same
 * situation for the same reason: the dealership collected the gross and holds
 * the customer's receivable for it, so "applied" can only mean one thing there
 * too, and it stays implicit as well.
 *
 * The trigger is the DEPOSIT BALANCE, not the settlement route. A reservation
 * deposit is the dealership's own arrangement with its customer and has nothing
 * to do with whether the supplier was settled through the dealership or paid
 * directly — tying the two together made an unrelated field decide whether a
 * customer's money needed a decision.
 *
 * What actually decides it is whether the deposit's disposition follows from
 * the settlement. It does exactly when the dealership billed the customer at
 * least as much as it is holding: the deposit comes off that bill, there is
 * nowhere else for it to go, and no human needs to be asked. Whenever a balance
 * would be left over — the whole deposit on a direct-settled consigned sale
 * that carried no dealer fees, or simply a deposit larger than the invoice on
 * any sale — the remainder is undetermined and has to be stated.
 *
 * REFUND_TO_CUSTOMER and FORFEITED are available here, but they run through
 * `releaseHeldDeposit`, the same path the deposits screen uses. That keeps the
 * approval permission, the refusal to let the person who took a deposit be the
 * one who keeps it, the refund-method check, and the cashflow and payment-
 * subledger rows attached to the decision rather than to the screen it is made
 * on.
 */
async function resolveReservationDeposits(
  ctx: MutationCtx,
  opts: Parameters<typeof resolveQuoteReservationDeposits>[1]
): Promise<ResolvedReservationDeposits> {
  const quoteKeyed = await resolveQuoteReservationDeposits(ctx, opts);
  // SCRUM-858 S1. A financed sale recognised from a settlement plan takes its deposit as
  // consideration the plan has already counted, and the plan reads quote-keyed rows only; an
  // opening deposit stays HELD there rather than being consumed behind the plan's back.
  if (opts.args.financedSalePlan) return quoteKeyed;
  const { args, prepared, saleId } = opts;
  const currency = prepared.currency;
  const capMinor =
    opts.customerBillableMinor -
    toMinorUnits(quoteKeyed.previouslyCollected, currency) -
    toMinorUnits(quoteKeyed.appliedToSupplierSettlement, currency);
  const opening = await applyOpeningDepositsToSale(ctx, {
    orgId: args.orgId,
    customerId: args.customerId,
    vehicleId: args.vehicleId,
    saleId,
    quoteId: args.quoteId,
    quoteLineIndex: await quoteLineIndexFor(ctx, args.quoteId, args.vehicleId),
    currency,
    capMinor,
    actorId: args.actorId,
    occurredAt: args.saleDate,
  });
  if (opening.length === 0) return quoteKeyed;
  const openingMinor = opening.reduce((sum, row) => sum + toMinorUnits(row.amount, currency), 0);
  return {
    ...quoteKeyed,
    previouslyCollected: fromMinorUnits(toMinorUnits(quoteKeyed.previouslyCollected, currency) + openingMinor, currency),
    appliedDeposits: [...quoteKeyed.appliedDeposits, ...opening],
  };
}

async function resolveQuoteReservationDeposits(
  ctx: MutationCtx,
  opts: {
    args: SaleCompletionArgs;
    prepared: PreparedSaleCompletion;
    saleId: Id<"sales">;
    isSourced: boolean;
    settlementRoute: ConsignedSettlementRoute;
    customerBillableMinor: number;
    /** The dealership's spread, or null when no supplier cost is recorded. */
    marginMinor: number | null;
  }
): Promise<ResolvedReservationDeposits> {
  const { args, prepared, saleId, isSourced, settlementRoute, customerBillableMinor } = opts;
  const empty: ResolvedReservationDeposits = {
    previouslyCollected: 0,
    appliedDeposits: [],
    appliedToSupplierSettlement: 0,
  };
  if (!args.quoteId) return empty;

  const currency = prepared.currency;

  // THIS car's share of the quote's deposit, and nothing else.
  //
  // A quote can carry several cars against one عربون paid on one receipt
  // voucher, so the deposit row is quote-scoped by design. How much of it
  // belongs to each car is a decision somebody made and stored — see
  // convex/utils/depositAllocation.ts. Comparing the whole quote's deposit
  // against one line item's bill made a two-car quote demand a treatment on
  // the first completion and then refuse every treatment offered.
  const allocation = await allocatedDepositForVehicle(ctx, {
    quoteId: args.quoteId,
    vehicleId: args.vehicleId,
    currency,
  });
  if (allocation.kind === "NO_DEPOSIT") return empty;
  if (allocation.kind === "NOT_ALLOCATED") throwAllocationRequired();

  const heldTotalMinor = allocation.allocatedMinor;
  if (heldTotalMinor === 0) {
    // Zero is a decision — this car carries none of the deposit — and its hold
    // still has to be consumed by its sale. Returning early left the hold
    // ALLOCATED and active on a car that was now SOLD, and everything
    // downstream reads an active hold as money that can still be moved: a
    // further 3,000 could be allocated to that completed sale, or another car's
    // released share re-allocated onto it, both accepted by the server and both
    // offered on screen. It also kept the row's face value counted as an
    // outstanding deposit liability for good.
    await resolveDepositsForQuote(ctx, {
      quoteId: args.quoteId!,
      vehicleId: args.vehicleId,
      currency,
      resolution: "APPLIED",
      actorId: args.actorId,
      saleId,
    });
    return empty;
  }
  const allocationHoldId = allocation.kind === "ALLOCATED" ? allocation.holdId : undefined;

  const stated = args.depositResolution?.treatment;

  // A financed sale recognised from a settlement plan takes its deposit as
  // consideration for the car, and the plan has already counted it: the
  // financing company is asked for the settlement MINUS this amount.
  //
  // Only when the deposit is actually applied to this purchase. A refund, a
  // forfeiture, an approved other treatment, or an offset against something the
  // customer separately owes are each their own disposition, and none of them
  // reduces what the financing company owes — so they fall through to the paths
  // that have always handled them. Applying every held deposit regardless would
  // silently consume money an operator had asked to give back.
  //
  // "Falls through" is about WHICH balance it discharges, not about the money
  // sitting still: a refund debits the deposit liability and credits cash, a
  // forfeiture credits forfeiture income, and each posts exactly once through
  // its own rule. What they share is only that they do not become part of the
  // settlement and do not reduce the finance company's receivable.
  //
  // Ahead of the absorbed-by-the-bill test below, which measures the deposit
  // against what the CUSTOMER was billed. On these deals the customer is billed
  // nothing for the car, so that test reads every deposit as unabsorbed and
  // refuses a deal that is in fact fully accounted for.
  if (
    args.financedSalePlan &&
    (stated === undefined || stated === "APPLY_TO_TRANSACTION_SETTLEMENT")
  ) {
    return await applyHeldDeposits(ctx, opts, undefined, "FINANCED_SALE_CONSIDERATION");
  }

  // Determined exactly when the dealership billed the customer at least what it
  // is holding: the deposit comes off that bill and nothing is left over. Note
  // this is a statement about amounts, not about the settlement route — a
  // direct-settled consigned sale carrying enough dealer fees is just as
  // determined as an ordinary owned sale, and an owned sale whose deposit
  // exceeds its invoice is just as undetermined as a bare consigned one.
  const fullyAbsorbedByCustomerBill = heldTotalMinor <= customerBillableMinor;

  if (!stated) {
    if (fullyAbsorbedByCustomerBill) {
      // Unchanged behaviour, and the overwhelmingly common case. A treatment is
      // recorded on consigned sales so an auditor can see which of several
      // possible dispositions applied; on owned stock APPLIED has only ever
      // meant one thing, so nothing is recorded and old rows stay comparable.
      return await applyHeldDeposits(
        ctx,
        opts,
        isSourced ? "APPLY_TO_DEALER_AMOUNT" : undefined
      );
    }
    throw new ConvexError(
      DEPOSIT_OTHER_TREATMENT_PILOT_DISABLED
        ? "The reservation deposit held on this vehicle is larger than what the dealership billed the customer for it, so part of it would be left unapplied. Record what happens to that money: applied to what they owe the dealership, applied to the supplier settlement, refunded, or forfeited."
        : "The reservation deposit held on this vehicle is larger than what the dealership billed the customer for it, so part of it would be left unapplied. Record what happens to that money: applied to what they owe the dealership, applied to the supplier settlement, refunded, forfeited, or an approved other treatment with a reason."
    );
  }

  const treatment = stated;

  switch (treatment) {
    case "APPLY_TO_DEALER_AMOUNT": {
      // Capped at what the dealership actually billed. Applying more would
      // credit a receivable past zero and show the customer in credit for money
      // nobody billed them.
      if (!fullyAbsorbedByCustomerBill) {
        throw new ConvexError(
          "The reservation deposit exceeds what the dealership billed this customer on this sale, so it cannot all be applied against it. Refund, forfeit, or apply the excess to the supplier settlement instead."
        );
      }
      return await applyHeldDeposits(ctx, opts, treatment);
    }

    case "APPLY_TO_TRANSACTION_SETTLEMENT": {
      // The operator states one thing — that this عربون forms part of the final
      // settlement of this deal — and the server derives where that lands. The
      // rule is shared with `sales.consignedSalePreview` so the figure shown
      // before confirming is the figure that posts; see depositSettlementPlan.
      const plan = planDepositSettlementApplication({
        isSourced,
        settlementRoute,
        depositMinor: heldTotalMinor,
        customerBillableMinor,
        marginMinor: opts.marginMinor,
      });
      // SCRUM-886 round 10: a refusal built from the stored supplier cost (its absence, or the margin) confirms a
      // COST-tier value, so a caller without view:cost_price gets the same coded, amount-free refusal as the shortfall.
      // Round 12: that decision is a COST-tier decision, so it is not made here. It is recorded, the deposit is applied exactly as
      // the supplier-settlement destination would (a cost-derived refusal only exists on that destination), and
      // `passSupplierCostGate` throws it after every line's caller-controlled refusals. The mutation rolls back, so the
      // application is never committed; what matters is that every later step sees the state it would see at any price.
      let deferredCostRefusal: string | undefined;
      if (!plan.ok) {
        if (!plan.costDerived) throw new ConvexError(plan.reason);
        deferredCostRefusal = plan.reason;
      } else if (plan.destination === "CUSTOMER_RECEIVABLE") {
        // THROUGH_DEALERSHIP: the dealership collected the gross, so the
        // supplier's entitlement is already credited to AP-Suppliers in full
        // and crediting it again would inflate the debt by the deposit. What
        // the customer paid the dealership comes off what the dealership
        // billed them — which is `APPLY_TO_DEALER_AMOUNT`, recorded as such
        // because that is what the money actually did. The application row
        // carries `CUSTOMER_RECEIVABLE`, so a later cancellation reverses the
        // entry that was really posted rather than a settlement entry that
        // never was.
        return await applyHeldDeposits(ctx, opts, "APPLY_TO_DEALER_AMOUNT");
      }

      const resolved = await resolveDepositsForQuote(ctx, {
        quoteId: args.quoteId,
        vehicleId: args.vehicleId,
        currency,
        resolution: "APPLIED",
        actorId: args.actorId,
        treatment,
        saleId,
      });
      // The slices this call actually consumed. Re-reading the deposits table
      // and filtering on `deposit.vehicleId` reported the quote's FIRST line
      // item, which on a multi-vehicle quote is not the car being sold.
      for (const { depositId, customerId, amount, holdId } of resolved.consumedSlices) {
        await recordDepositApplication(ctx, {
          orgId: args.orgId,
          depositId,
          quoteId: args.quoteId,
          quoteLineIndex: await quoteLineIndexFor(ctx, args.quoteId, args.vehicleId),
          vehicleId: args.vehicleId,
          saleId,
          customerId,
          holdId,
          amountMinor: toMinorUnits(amount, currency),
          currency,
          treatment: "SUPPLIER_SETTLEMENT",
          supplierName: prepared.vehicle.sourcedFromName,
          actorId: args.actorId,
          occurredAt: args.saleDate,
        });
      }
      // Not collected against the customer's balance — it settled the
      // supplier's claim instead, which the claim below must open net of.
      //
      // Summed from the slices actually consumed, NOT from the allocated cap.
      //
      // This is a structural guarantee, not a fix for a reproducible bug, and
      // the distinction is worth stating precisely: the cap `heldTotalMinor`
      // and `consumedSlices` are computed from THE SAME hold rows under THE
      // SAME predicate (this vehicle ∧ active ∧ an allocated amount), so they
      // are EQUAL — not merely ordered. Saying "≤ always", as this comment
      // first did, asserts an ordering the code does not actually guarantee and
      // would quietly stop being true if quotes ever became mutable: a quote
      // carrying both hold-bearing and hold-less deposits would let the
      // resolution consume more than the cap authorised. Quotes are
      // insert-only today, so that shape is not constructible.
      //
      // What it removes is the possibility. The GL debits/credits iterate
      // `consumedSlices` (just above); the claim's `alreadyReceivedAmount` used
      // to take the cap. Since the cap can only ever be the LARGER of the two,
      // a divergence would tell the subledger MORE had been received than the
      // GL credited — the claim would read as more settled than it is and the
      // dealership would stop short of collecting its own margin from the
      // supplier. Both books balance while it happens. Deriving both sides from
      // one array means the question cannot arise.
      const appliedMinor = resolved.consumedSlices.reduce(
        (sum, slice) => sum + toMinorUnits(slice.amount, currency),
        0
      );
      return {
        ...empty,
        appliedToSupplierSettlement: fromMinorUnits(appliedMinor, currency),
        ...(deferredCostRefusal !== undefined ? { deferredCostRefusal } : {}),
      };
    }

    case "REFUND_TO_CUSTOMER":
    case "FORFEITED": {
      // Only where the deposit belongs to this car alone. `releaseHeldDeposit`
      // resolves the WHOLE deposit row — refunds it, posts it, closes it — and
      // on a multi-vehicle quote that row is also holding the other cars'
      // money. Refunding one car's share through it would pay out the rest of
      // the deal by accident.
      //
      // The partial case has its own path: reduce this car's allocation, then
      // resolve the released slice explicitly (deposits.resolveReleasedAllocation).
      if (allocationHoldId !== undefined) {
        throw new ConvexError(
          "This deposit is shared with other vehicles on the same quote, so it cannot be refunded or forfeited from here — doing so would resolve the whole deposit and take the other vehicles' share with it. Re-allocate this vehicle's share to zero first, then decide what happens to the released amount."
        );
      }
      // Routed through the shared release path so the approval permission, the
      // segregation-of-duties refusal and the cashflow/payment-subledger rows
      // travel with the decision. Completing a sale authorizes `create:sales`;
      // keeping or returning a customer's deposit is a different authority.
      for (const row of await heldDepositRowsForVehicle(ctx, args.quoteId, args.vehicleId)) {
        await releaseHeldDeposit(ctx, {
          orgId: args.orgId,
          depositId: row.depositId,
          resolution: treatment === "REFUND_TO_CUSTOMER" ? "REFUNDED" : "FORFEITED",
          actorId: args.actorId,
          refundMethod: args.depositResolution?.refundMethod,
          bankAccountId: args.depositResolution?.bankAccountId,
          occurredAt: args.saleDate,
          saleId,
          treatment,
        });
      }
      // Neither reduces what the customer owes on this sale.
      return empty;
    }

    case "OTHER":
      // SCRUM-801: a backstop. completeSale and completeExistingSale already refuse OTHER on entry, so nothing
      // reaches this today; it stays so a new caller of the side effects cannot record OTHER. Ahead of the
      // shared-deposit and missing-reason refusals so the pilot reason wins.
      if (DEPOSIT_OTHER_TREATMENT_PILOT_DISABLED) refuseDepositOtherTreatment();
      return await recordOtherTreatment(ctx, {
        ...opts,
        isSharedDeposit: allocationHoldId !== undefined,
      });
  }
}

/**
 * The OTHER treatment: a human approved something the system has no rule for.
 * Nothing is posted, because there is no account to credit — the liability
 * stays on the books for a manual journal and only the vehicle hold is
 * released.
 */
async function recordOtherTreatment(
  ctx: MutationCtx,
  opts: { args: SaleCompletionArgs; saleId: Id<"sales">; isSharedDeposit: boolean }
): Promise<ResolvedReservationDeposits> {
  if (opts.isSharedDeposit) {
    throw new ConvexError(
      "This deposit is shared with other vehicles on the same quote, so an 'other' treatment cannot be recorded against it from here — it would release the whole deposit. Re-allocate this vehicle's share to zero first, then record the treatment against the released amount."
    );
  }
  const reason = opts.args.depositResolution?.reason?.trim();
  if (!reason) {
    throw new ConvexError(
      "An 'other' deposit treatment has to say what it is. Record the approved treatment and the reason for it."
    );
  }
  await recordUnpostedDepositTreatment(ctx, {
    quoteId: opts.args.quoteId!,
    vehicleId: opts.args.vehicleId,
    actorId: opts.args.actorId,
    reason,
    saleId: opts.saleId,
  });
  return { previouslyCollected: 0, appliedDeposits: [], appliedToSupplierSettlement: 0 };
}

/**
 * The reservation deposits still holding THIS car under this quote.
 *
 * Scoped to the vehicle, not the quote. A quote can cover several cars
 * (`quotes.vehicleItems`), each completed on its own sale, so summing the
 * whole quote compared one car's invoice against every car's deposits — which
 * made a two-vehicle quote demand a deposit treatment on the first completion
 * and then refuse every one of them.
 *
 * ⚠️ `deposit.vehicleId` is NOT an allocation. `depositAllocation.ts` is the
 * authority on this: it is "the quote's FIRST line item, nothing more. Reading
 * it as an allocation assigns the entire deposit to whichever car was listed
 * first, and leaves the others looking undeposited." This reader is therefore
 * correct ONLY where the quote carries one car — which is also the only shape
 * where `resolveDepositsForQuote` consumes on the same predicate, the deposit
 * having no hold rows. On a multi-vehicle quote the allocation lives on
 * `depositVehicleHolds` and `allocatedDepositForVehicle` is the reader to use.
 *
 * Every caller must therefore establish single-vehicle-ness itself. The
 * refund/forfeit path does it by refusing a shared allocation outright;
 * `resolveFinancedSalePlan` does it with its own explicit guard rather than
 * relying on `createFromQuote` continuing to reject multi-vehicle deals.
 */
// Exported so the settlement plan reads the SAME slice completion will consume.
// The plan is built before the first write and decides what the financing
// company still owes; completion then applies exactly those rows. Two
// derivations of "which deposits does this sale take" would be free to disagree,
// and the disagreement would land as a difference between the journal and the
// receivable.
export async function heldDepositRowsForVehicle(
  ctx: MutationCtx,
  quoteId: Id<"quotes">,
  vehicleId: Id<"vehicles">
): Promise<
  Array<{
    depositId: Id<"deposits">;
    customerId: Id<"customers">;
    amount: number;
    method?: string;
    // Carried so a caller can prove the slice belongs to this deal rather than
    // assuming it: the quote index scopes the query, but org, customer and
    // currency are separate facts and a mismatch in any of them means the row
    // is somebody else's money.
    orgId: Id<"organizations">;
    currency?: string;
  }>
> {
  const deposits = await ctx.db
    .query("deposits")
    .withIndex("by_quote", (q) => q.eq("quoteId", quoteId))
    .collect();
  return deposits
    .filter((d) => d.holdActive && d.isDeleted !== true && d.vehicleId === vehicleId)
    .map((d) => ({
      depositId: d._id,
      customerId: d.customerId,
      amount: d.amount,
      method: d.method,
      orgId: d.orgId,
      currency: d.currency,
    }));
}

export async function heldDepositTotalForVehicle(
  ctx: MutationCtx,
  quoteId: Id<"quotes">,
  vehicleId: Id<"vehicles">
): Promise<number> {
  const rows = await heldDepositRowsForVehicle(ctx, quoteId, vehicleId);
  return rows.reduce((sum, r) => sum + r.amount, 0);
}


/** The long-standing behaviour: the deposit comes off what the customer owes. */
async function applyHeldDeposits(
  ctx: MutationCtx,
  opts: {
    args: SaleCompletionArgs;
    prepared: PreparedSaleCompletion;
    saleId: Id<"sales">;
  },
  treatment: "APPLY_TO_DEALER_AMOUNT" | undefined,
  /**
   * Which balance the deposit discharges.
   *
   * CUSTOMER_RECEIVABLE for an ordinary sale, where the customer is the debtor.
   * FINANCED_SALE_CONSIDERATION where the car is invoiced to a financing company
   * and there is no customer receivable for the deposit to reduce.
   */
  applicationTreatment: DepositApplicationTreatment = "CUSTOMER_RECEIVABLE"
): Promise<ResolvedReservationDeposits> {
  const { args, prepared, saleId } = opts;
  const resolved = await resolveDepositsForQuote(ctx, {
    quoteId: args.quoteId!,
    vehicleId: args.vehicleId,
    currency: prepared.currency,
    resolution: "APPLIED",
    actorId: args.actorId,
    treatment,
    saleId,
  });
  // One immutable record per application, carrying the accounting identity it
  // posts under. A cancellation reverses THAT record, so backing out one car
  // can never disturb another car's live credit.
  for (const { depositId, customerId, amount, vehicleId, holdId } of resolved.appliedDeposits) {
    await recordDepositApplication(ctx, {
      orgId: args.orgId,
      depositId,
      quoteId: args.quoteId,
      quoteLineIndex: await quoteLineIndexFor(ctx, args.quoteId, vehicleId),
      vehicleId,
      saleId,
      customerId,
      holdId,
      amountMinor: toMinorUnits(amount, prepared.currency),
      currency: prepared.currency,
      treatment: applicationTreatment,
      actorId: args.actorId,
      occurredAt: args.saleDate,
    });
  }
  return {
    previouslyCollected: resolved.total,
    appliedDeposits: resolved.appliedDeposits,
    appliedToSupplierSettlement: 0,
  };
}

/**
 * SCRUM-886 round 11 (OWASP API3:2023), STAGE 1 of the order in which `applySaleCompletionSideEffects` may refuse.
 *
 * The consigned cost gate further down (the shortfall / no-cost refusal and the cost-derived deposit refusal) compares the
 * caller's price with the stored supplier entitlement, a COST-tier value. A caller without `view:cost_price` gets the same
 * coded, amount-free refusal for both (round 10), but that only hides the AMOUNT: whether the gate fires at all is still a
 * response, and every refusal that can come before or after it tells the caller which side of the entitlement the price is
 * on. Binary search recovers the entitlement to the fils in about 25 refused calls, each of which writes nothing.
 *
 * The closing rule is an order, not a text: every refusal the caller can trigger at will, from the arguments alone, is
 * decided here, BEFORE the gate, so the response does not depend on the price. After the gate the only refusals left are
 * server-state or invariant refusals the caller cannot aim (see the table in docs/architecture/scrum486-certification-oracle.md,
 * "(8) Round 11"). Run as the first statement, so it precedes the gate on every entry path (`completeSale`,
 * `completeExistingSale`), and so it also precedes the deposit-plan refusal inside `resolveReservationDeposits`.
 *
 * Trade-in is the only caller-aimable family: `sales.create` and a draft carry it, `finalizeDeal` and the quote door pass none,
 * and a FINANCED or LEASE sale cannot reach it. The texts are unchanged and the checks are in their original order.
 */
async function refuseUnacceptableTradeIn(
  ctx: MutationCtx,
  args: SaleCompletionArgs,
  prepared: PreparedSaleCompletion
): Promise<void> {
  if (!(args.tradeInVehicleId && args.tradeInValue && args.tradeInValue > 0)) return;
  if (args.tradeInVehicleId === args.vehicleId) {
    throw new ConvexError("A vehicle cannot be traded in against its own sale.");
  }
  const tradeInVehicle = await ctx.db.get(args.tradeInVehicleId);
  // `isDeleted` is the only term this second check owns that the guard in
  // `prepareSaleCompletion` does not — that one already refused a missing or
  // foreign trade-in long before the side effects run. Keep it.
  if (tradeInVehicle?.orgId !== args.orgId || tradeInVehicle.isDeleted) {
    throw new ConvexError("Trade-in vehicle not found in this organization.");
  }
  if (tradeInVehicle.status === "SOLD" || tradeInVehicle.status === "ARCHIVED") {
    throw new ConvexError(`This trade-in vehicle is ${tradeInVehicle.status.toLowerCase()} and cannot be accepted as a trade-in.`);
  }
  // Sourced/drop-ship vehicles cost-basis from sourceCost, not purchasePrice
  // (see computeVehicleCapitalizedCost) — patching purchasePrice below would
  // silently never establish a cost basis for this vehicle if it's later resold.
  if (tradeInVehicle.sourceType === "SOURCED") {
    throw new ConvexError("A sourced/drop-ship vehicle record cannot be used as a trade-in.");
  }
  // A trade-in vehicle must be brand new to inventory — if it already has a
  // purchase price, it was already capitalized via the normal acquisition
  // flow (postVehicleAcquisitionIfOwned), and capitalizing it again here
  // would double-count Vehicle Inventory.
  if (tradeInVehicle.purchasePrice && tradeInVehicle.purchasePrice > 0) {
    throw new ConvexError(
      "This trade-in vehicle already has a purchase price recorded. Clear it before completing this sale, or the trade-in value won't be capitalized correctly."
    );
  }
  const tradeInValueMinor = requireTradeInValueMinor(args.tradeInValue, prepared.currency);
  // While the SCRUM-802 pay-first containment is on, a CASH sale reaches its trade-in with the invoice already settled to
  // nil by deposits (the pre-write check refuses it otherwise, and a trade-in never counts), so the trade-in allocation
  // below always fails with the allocation overflow. That refusal used to be the LAST thing a consigned sale could say, after
  // the cost gate, which made it the other half of the price oracle. It is stated here, with the same text, for a consigned
  // car (the only car with a cost gate in front of it). Lifting the containment removes this line with it.
  if (CASH_SALE_FULL_PAYMENT_PILOT_REQUIRED && prepared.vehicle.sourceType === "SOURCED" && isCashCompletion(args)) {
    throw new ConvexError(`Allocation amount ${tradeInValueMinor} exceeds receivable outstanding balance 0.`);
  }
}

/**
 * SCRUM-886 round 12 (OWASP API3:2023): what the first stage of a completion's side effects hands to the cost gate and to the
 * last stage. A completion is three stages, always in this order:
 *
 *   1. `beginSaleCompletionSideEffects`: everything that decides from the arguments and from server state that does not
 *      depend on a vehicle's stored COST (the trade-in refusals, the deposit stage, the sale and receivable bookkeeping).
 *   2. `passSupplierCostGate`: the ONLY place a consigned car's stored supplier entitlement is compared with the caller's
 *      price, and the cost-derived deposit refusal that stage 1 recorded instead of throwing.
 *   3. `finishSaleCompletionSideEffects`: the journal hook, the receivable, the payments, the supplier documents.
 *
 * A single sale runs the three back to back (`applySaleCompletionSideEffects`), which is the order the code always had. A
 * multi-line completion (`completeSalesForLineItems`) runs stage 1 for EVERY line, then stage 2 for every line, then stage 3 for
 * every line. So no line's cost gate runs before every caller-controlled refusal of every line has been decided, and the
 * response a caller who cannot read cost sees does not depend on the price of any line. See "(9) Round 12" in
 * docs/architecture/scrum486-certification-oracle.md.
 */
type SaleCompletionPreGate = {
  isSourced: boolean;
  settlementRoute: ConsignedSettlementRoute;
  customerBillableMinor: number;
  dealerFeesMinor: number | undefined;
  warrantySoldMinor: number | undefined;
  warrantyCostMinor: number | undefined;
  gapSoldMinor: number | undefined;
  gapCostMinor: number | undefined;
  costAmount: number;
  costMinor: number | undefined;
  marginMinor: number | null;
  supplierGrossReceiptMinor: number;
  appliedDeposits: ResolvedReservationDeposits["appliedDeposits"];
  appliedToSupplierSettlement: number;
  /** A cost-derived deposit refusal, recorded by the deposit stage and thrown by the cost gate (see `passSupplierCostGate`). */
  deferredDepositCostRefusal: string | undefined;
  financedByConfiguredCompany: boolean;
  /** SCRUM-968: the consumed-at-the-end balance approval of a cash application deal that closes with an unpaid balance. */
  approvedBalance: ApprovedBalance | undefined;
};

/** A completion whose first stage has run: its sale row exists and its cost gate has not been judged. */
type StagedSaleCompletion = {
  args: SaleCompletionArgs;
  prepared: PreparedSaleCompletion;
  saleId: Id<"sales">;
  pre: SaleCompletionPreGate;
};

async function applySaleCompletionSideEffects(
  ctx: MutationCtx,
  args: SaleCompletionArgs,
  prepared: PreparedSaleCompletion,
  saleId: Id<"sales">
) {
  const staged: StagedSaleCompletion = {
    args, prepared, saleId, pre: await beginSaleCompletionSideEffects(ctx, args, prepared, saleId),
  };
  const consignment = await passSupplierCostGate(ctx, staged);
  await finishSaleCompletionSideEffects(ctx, staged, consignment);
}

async function beginSaleCompletionSideEffects(
  ctx: MutationCtx,
  args: SaleCompletionArgs,
  prepared: PreparedSaleCompletion,
  saleId: Id<"sales">,
  approvedBalance?: ApprovedBalance
): Promise<SaleCompletionPreGate> {
  // SCRUM-886 round 11, Stage 1: the refusals the caller aims with its own arguments, before anything that depends on the price.
  await refuseUnacceptableTradeIn(ctx, args, prepared);

  // SCRUM-195 M3 — OPEN -> CONSUMED, beside the vehicle status change it
  // belongs with. This function has exactly two callers, `completeSale` and
  // `completeExistingSale`, and they are the only two ways a sale becomes
  // COMPLETED — so stamping the root here is reached by every door for the
  // same reason the check is, and a per-caller copy could drift.
  //
  // The root is stamped with the sale produced by THIS call, so a
  // multi-vehicle completion cannot cross-stamp one car's root with another
  // car's sale. `consumedBySaleId` carries the precise provenance; the reason
  // string is deliberately uniform rather than re-derived from the args.
  await consumeRootForSale(ctx, {
    orgId: args.orgId,
    vehicleId: args.vehicleId,
    saleId,
    reason: "sale completed",
    decisionNow: Date.now(),
  });

  await markVehicleAsSold(ctx, args.vehicleId, saleId);

  const isSourced = prepared.vehicle.sourceType === "SOURCED";
  const settlementRoute = consignedSettlementRoute(args);

  // Amounts the customer is actually billed by the DEALERSHIP. Computed before
  // deposits are resolved because a reservation deposit may only be applied
  // against something the customer genuinely owes it, and that cap has to be
  // known first.
  //
  // Warranty/GAP: the dealer resells these (collects the full premium, owes
  // most of it to the underwriter, keeps a margin) — a term is required
  // whenever there's a premium to defer, since it drives the recognition
  // schedule (see dealerProductDeferrals / recognizeDeferredCommissionForMonth).
  const dealerFeesMinor = args.dealerFees && args.dealerFees > 0 ? toMinorUnits(args.dealerFees, prepared.currency) : undefined;
  const warrantySoldMinor = args.warrantySold && args.warrantySold > 0 ? toMinorUnits(args.warrantySold, prepared.currency) : undefined;
  if (warrantySoldMinor && (!args.warrantyTermMonths || args.warrantyTermMonths <= 0)) {
    throw new ConvexError("A warranty term (in months) is required when a warranty premium is charged.");
  }
  const warrantyCostMinor = args.warrantyCost && args.warrantyCost > 0 ? toMinorUnits(args.warrantyCost, prepared.currency) : undefined;
  const gapSoldMinor = args.gapSold && args.gapSold > 0 ? toMinorUnits(args.gapSold, prepared.currency) : undefined;
  if (gapSoldMinor && (!args.gapTermMonths || args.gapTermMonths <= 0)) {
    throw new ConvexError("A GAP term (in months) is required when a GAP premium is charged.");
  }
  const gapCostMinor = args.gapCost && args.gapCost > 0 ? toMinorUnits(args.gapCost, prepared.currency) : undefined;

  // On a consigned sale settled DIRECT_TO_SUPPLIER the vehicle itself is NOT
  // billed by the dealership: the buyer paid the supplier, the dealership
  // issued no invoice for the car, and the customer owes it nothing for it.
  // With a financed settlement plan the financing company is the legal buyer of
  // the car, so what the CUSTOMER owes for it is only what the plan says they
  // independently owe — usually nothing. `ruleSaleCompleted` debits AR-Customers
  // from the same figure, so the canonical document and the GL cannot disagree
  // about what this customer was billed.
  //
  // SCRUM-258: the rule itself is `customerBilledLinesMinor`, shared with the
  // Bill of Sale query so the printed itemisation is the very derivation that
  // produced the receivable.
  const billedLines = customerBilledLinesMinor({
    salePrice: args.salePrice,
    taxAmount: args.taxAmount,
    dealerFees: args.dealerFees,
    warrantySold: args.warrantySold,
    gapSold: args.gapSold,
    currency: prepared.currency,
    isSourced,
    settlementRoute,
    financedSalePlan: args.financedSalePlan,
  });
  const customerBillableMinor = sumBilledLinesMinor(billedLines);

  // Hoisted above the deposit resolution because the settlement treatment is
  // capped at the margin, and the margin cannot be known without the cost.
  const costAmount = await computeVehicleCapitalizedCost(ctx, prepared.vehicle);
  const contractCostMinor = costAmount > 0 ? toMinorUnits(costAmount, prepared.currency) : undefined;
  // SCRUM-766 PR-C: on a sourced vehicle the supplier is owed E - S, not E. This is the single
  // choke point: the payable, the claim, the margin, the frozen net and the GL below all read
  // `costMinor`, so subtracting here lets them inherit the effective entitlement. S comes from
  // `prepared` (read from the application row), never from an argument; it is 0 for stock cars
  // and for deals with no concession, so those paths are byte-identical.
  const costMinor =
    contractCostMinor !== undefined && prepared.supplierConcessionMinor > 0
      ? effectiveSupplierEntitlementMinor({
          entitlementMinor: contractCostMinor,
          concessionMinor: prepared.supplierConcessionMinor,
        })
      : contractCostMinor;

  // The ONE derivation of this deal's supplier economics. Everything downstream
  // — the recognized revenue, the margin recorded on the sale, the supplier
  // claim, the GL entry and the cockpit — consumes it. It used to be computed
  // twice from two different quantities, and the two disagreed on exactly the
  // deals where it mattered.
  //
  // What the dealership's margin is measured AGAINST is the amount that reaches
  // the supplier, and that is not always the sale price:
  //
  //   THROUGH_DEALERSHIP — the dealership collects the gross and owes him his
  //     entitlement, so its spread is over the SALE PRICE. Unchanged, and
  //     correct: the customer is contractually liable for the whole price, and
  //     that liability is on the books as a receivable.
  //   DIRECT, cash — the BUYER pays him, and what he pays is the sale price.
  //     Also unchanged.
  //   DIRECT, financed — the FINANCE COMPANY pays him its APPROVED amount, and
  //     `finalizeDeal` passes it. `salePrice − approved` never reaches him; it
  //     is either paid to the dealership directly by the customer or collected
  //     by nobody, and per SCRUM-23 it is a management figure on no invoice.
  //     Measuring his debt against the sale price billed him for it anyway.
  const salePriceMinor = toMinorUnits(args.salePrice, prepared.currency);
  const settlesDirectToSupplier = !dealershipCollectsGross(settlementRoute);
  // A financed deal on the direct route MUST arrive with the approved amount.
  //
  // The fallback below is right for a cash direct sale — the buyer pays the
  // supplier, and what he pays is the sale price. It is wrong for a financed
  // one, where the FINANCE COMPANY pays him whatever it approved, and that can
  // be less than the sale price.
  //
  // `sales.create` and the draft-completion path both accept
  // `financingType: "FINANCED"` alongside `DIRECT_TO_SUPPLIER` and have no field
  // for the approved amount — they cannot have one, because it lives on the
  // application. Left to the fallback they recorded the sale price as the
  // supplier's receipt and opened a claim for `salePrice − entitlement`: the
  // exact defect this redesign closes, reached through a door that does not go
  // near `finalizeDeal`.
  //
  // So it refuses. A financed direct sale is only constructible through the
  // application workflow, because only that workflow knows what the financier
  // approved — and the approval must be a server-side fact, never an amount the
  // caller supplies alongside the sale.
  // Asserted here as well as in `prepareSaleCompletion`, which reaches it first
  // and is where the refusal actually fires. Kept because this is the function
  // that goes on to USE the amount: a later caller that reaches the posting
  // without going through prepare would otherwise reintroduce the fallback
  // silently, and this is the line that must not be quietly true.
  if (
    isSourced &&
    settlesDirectToSupplier &&
    (args.financingType === "FINANCED" || args.financingType === "LEASE") &&
    args.supplierGrossReceiptMinor === undefined
  ) {
    throw new ConvexError(FINANCED_DIRECT_NEEDS_APPROVED_AMOUNT);
  }
  // The supplied amount is denominated in the APPLICATION's pinned currency,
  // and this sale's currency comes from the ORG. They are not always the same:
  // `orgSettings` does not count `financeApplications` among the rows that lock
  // an org's currency, so a deal pinned in JOD can be finalized under an org
  // that now reports in USD.
  //
  // Refused rather than converted. Subtracting an entitlement in cents from an
  // approval in fils does not produce a slightly wrong claim — at a 20,000 sale
  // with a 15,000 entitlement and an 18,000 approval it produces 16,500,000
  // cents against a supplier holding 3,000 dinars, and the GL and the subledger
  // agree with each other on that figure, so nothing reconciles them. There is
  // no exchange rate anywhere in this model, and inventing one to keep the deal
  // moving would be a worse answer than stopping.
  if (
    args.supplierGrossReceiptMinor !== undefined &&
    args.supplierGrossReceiptCurrency !== undefined &&
    args.supplierGrossReceiptCurrency !== prepared.currency
  ) {
    throw new ConvexError(
      `This deal's financing figures are recorded in ${args.supplierGrossReceiptCurrency} but the dealership now reports in ${prepared.currency}, so what the finance company pays the supplier cannot be compared with what he is owed. Settle the deal's currency before completing it — the amounts cannot be converted here without an exchange rate nobody has recorded.`
    );
  }
  // Plan v3 (SCRUM-411): the through-dealership consideration is the server's
  // A + R, not the quote's operational price, so the margin, the supplier
  // position and the recognized revenue below are measured from it - the same
  // figure the journal's commission is posted from.
  const serverConsiderationMinor =
    args.financedSalePlan && isServerDerivedPlanVersion(args.financedSalePlan.version)
      ? planConsiderationMinor(args.financedSalePlan)
      : undefined;
  const supplierGrossReceiptMinor = settlesDirectToSupplier
    ? (args.supplierGrossReceiptMinor ?? salePriceMinor)
    : (serverConsiderationMinor ?? salePriceMinor);
  // The same quantity `computeConsignedSupplierPosition` calls
  // `dealershipClaimMinor`, and deliberately still spelled out here rather than
  // taken from it: that function REFUSES a receipt below the entitlement, and it
  // is called further down inside the consignment block, after the checks that
  // decide whether a shortfall is even possible. Calling it here would move that
  // refusal ahead of them and change which error an operator sees. The shared
  // derivation stays the authority on whether this number is legal.
  const marginMinor =
    isSourced && costMinor !== undefined
      ? supplierGrossReceiptMinor - costMinor
      : null;
  // Plan v3: the revenue the ledger NETS for the vehicle leg - the consideration
  // (less the supplier's entitlement on a consigned car) less the contra-revenue
  // the plan posts against it, from the same lines the journal is built from. It
  // is frozen on the sale below so the reports read the books' figure, not the
  // gross; signed, because a contribution above a consigned commission is a real
  // loss and flooring it would make the report disagree with the ledger.
  const frozenNetRevenueMinor =
    serverConsiderationMinor !== undefined && args.financedSalePlan && (!isSourced || costMinor !== undefined)
      ? serverConsiderationMinor -
        (isSourced ? (costMinor ?? 0) : 0) -
        planContraRevenueMinor(args.financedSalePlan) +
        (args.financedSalePlan.approvalExcessMinor ?? 0)
      : undefined;

  // SCRUM-766 PR-C: the commission basis prepare derived and the net revenue frozen here are
  // the same quantity (M = K - E_eff - contra). They are computed in two places because the
  // commission is needed before any write; a disagreement would pay payroll on a figure the
  // books do not carry, so it stops the completion.
  if (
    prepared.consignedFinancedNetMinor !== undefined &&
    frozenNetRevenueMinor !== undefined &&
    prepared.consignedFinancedNetMinor !== frozenNetRevenueMinor
  ) {
    throw new ConvexError(SUPPLIER_CONCESSION_REFUSALS.BASIS_STALE);
  }

  const { previouslyCollected, appliedDeposits, appliedToSupplierSettlement, deferredCostRefusal } =
    await resolveReservationDeposits(ctx, {
    args,
    prepared,
    saleId,
    isSourced,
    settlementRoute,
    customerBillableMinor,
      marginMinor,
    });


  // Every dinar of the quote's deposit must still be in exactly one bucket.
  // A mutation is one transaction, so a mismatch here rolls the whole
  // completion back rather than leaving the customer's money half-counted.
  if (args.quoteId) {
    await assertQuoteDepositConservation(ctx, {
      quoteId: args.quoteId,
      currency: prepared.currency,
    });
  }

  await createSaleTransaction(ctx, {
    orgId: args.orgId,
    vehicleId: args.vehicleId,
    salePrice: args.salePrice,
    saleDate: args.saleDate,
    vehicle: prepared.vehicle,
    customer: prepared.customer,
    saleId,
    previouslyCollected,
    // SCRUM-968: the legacy IN row carries what the customer actually paid, never the approved unpaid balance.
    ...(approvedBalance ? { amountOverride: amountExcludingApprovedBalance(args.salePrice, previouslyCollected, approvedBalance, prepared.currency) } : {}),
    // Agent basis recognizes the margin only; the gross stays on the row as
    // `amount`. Computed from the same cost basis the GL and commissions use.
    //
    // NOT reduced by `previouslyCollected`. It was, and that made recognized
    // revenue depend on when the customer paid rather than on when the
    // dealership earned it: a 3,000 margin with a 300 عربون taken the previous
    // month recognized 2,700 in the month of the sale, and the missing 300 had
    // been booked as revenue in the month the deposit arrived — against a car
    // that had not been sold. Recognition is an accrual question; the cash
    // movement is already recorded on `amount`.
    //
    // Nothing is deducted here at all. A عربون already counted as revenue
    // under the old rule is handled where it was counted — at report read
    // time, in getProfitAndLoss — because deducting it here would have kept
    // BOTH periods wrong: the deposit's month keeps revenue for a car nobody
    // had sold, and the sale's month recognizes less than it earned.
    // Derived from `marginMinor`, the same integer the journal posts from —
    // never recomputed in major units. `salePrice - costAmount` is a float
    // subtraction, and at three decimals 12,500.7 − 9,500.5 is
    // 3000.2000000000007 while the ledger credits 3000.2. The report could
    // then never tie to the journal, off by an amount too small to chase and
    // too persistent to ignore.
    //
    // A v3 financed sale recognizes the frozen net figure above instead: its
    // ledger revenue is NET of the showroom's contribution, so the cashflow row
    // the dashboard falls back to must carry the same number.
    recognizedRevenue:
      frozenNetRevenueMinor !== undefined
        ? fromMinorUnits(frozenNetRevenueMinor, prepared.currency)
        : isSourced && marginMinor !== null
          ? fromMinorUnits(Math.max(0, marginMinor), prepared.currency)
          : args.salePrice,
    idempotencyKey: args.idempotencyKey,
  });
  if (frozenNetRevenueMinor !== undefined) {
    if (!Number.isSafeInteger(frozenNetRevenueMinor)) {
      throw new ConvexError(
        "This financed sale's net revenue is not a representable amount, so it cannot be recorded. Re-derive the deal's settlement before completing it."
      );
    }
    await ctx.db.patch(saleId, {
      financedNetRevenue: {
        minor: frozenNetRevenueMinor,
        currency: prepared.currency,
        // K, frozen beside the net so the readers bound the entitlement by what completion did.
        considerationMinor: serverConsiderationMinor,
      },
    });
  }

  await closeLeadsAsWon(ctx, {
    orgId: args.orgId,
    customerId: args.customerId,
    vehicleId: args.vehicleId,
    leadId: prepared.leadId,
  });

  // A sourced vehicle is legally the supplier's, so this sale is an agency
  // sale: the dealership may recognize the spread over his entitlement and
  // nothing more. `sourceCost` IS that entitlement — it is the figure the
  // dealership agreed he gets, and the same figure the old principal posting
  // was already crediting to AP-Suppliers.
  //
  // Absent, there is no entitlement to net against and therefore no margin.
  // Posting anyway would either claim the whole transaction as the
  // dealership's or invent a cost; both misstate revenue on a car it never
  // owned, so the sale stops here rather than guessing.
  // Whether a CONFIGURED finance company is on this deal.
  //
  // Read from the application rather than inferred from `financingType`. That
  // field is equally true of a LEASE, and `quotes.saveQuote` refuses a lease a
  // `companyId` — so a lease has no settlement plan and no finance-company
  // receivable, and its gross genuinely is the customer's debt. Keying the
  // posting rule's fail-closed guard on the wider fact refused every lease.
  //
  // Resolved here rather than inside the builder below, which is synchronous.
  const financedByConfiguredCompany = args.applicationId
    ? await (async () => {
        const financingApp = await ctx.db.get(args.applicationId!);
        // SCRUM-27: a manual company is a financier too - without a plan the
        // consignment guard must refuse it exactly as it does a configured one.
        return financingApp !== null && (financingApp.companyId !== undefined || isManualFinanceApplication(financingApp));
      })()
    : false;

  return {
    isSourced,
    settlementRoute,
    customerBillableMinor,
    dealerFeesMinor,
    warrantySoldMinor,
    warrantyCostMinor,
    gapSoldMinor,
    gapCostMinor,
    costAmount,
    costMinor,
    marginMinor,
    supplierGrossReceiptMinor,
    appliedDeposits,
    appliedToSupplierSettlement,
    deferredDepositCostRefusal: deferredCostRefusal,
    financedByConfiguredCompany,
    approvedBalance,
  };
}

/**
 * SCRUM-886 round 13 (owner ruling SCRUM-886 comment 24358, OWASP API3:2023 and API5:2023): completing or finalizing a sale of a
 * SOURCED (consigned) vehicle needs `view:cost_price`, on every completion door.
 *
 * Rounds 10-12 closed the cost oracle channel by channel (refusal text, refusal order, order across quote lines). The class is closed
 * here by PERMISSION: an actor who cannot read vehicle cost is refused before any decision that could depend on it, so there is no
 * channel left to close. Each door (`sales.create`, `sales.completeDraft`, `sales.completeFromQuote`, `applications.finalizeDeal`)
 * calls this as its FIRST decision after authentication, ahead of every refusal that reads server state and ahead of the begin stage.
 *
 * The decision depends only on the vehicle's `sourceType` (an OPEN-tier field) and the actor's role, never on a cost value, and it
 * reuses `actorMayReadVehicleCost`, which fails closed (no actor, no membership, offboarding, a role from another org). A vehicle
 * that does not exist, or that belongs to another organization, is left to the door's own refusal: this function must not say
 * anything about another tenant's rows. The refusal is the existing coded `CONSIGNED_SALE_NEEDS_COST_ACCESS`, whose EN/AR text names
 * no amount.
 */
export async function assertActorMayCompleteConsignedSale(
  ctx: QueryCtx,
  args: { orgId: Id<"organizations">; actorId: Id<"users"> | undefined; vehicleIds: ReadonlyArray<Id<"vehicles">> }
): Promise<void> {
  let carriesConsignedCar = false;
  for (const vehicleId of args.vehicleIds) {
    const vehicle = await ctx.db.get(vehicleId);
    if (vehicle && vehicle.orgId === args.orgId && vehicle.sourceType === "SOURCED") {
      carriesConsignedCar = true;
      break;
    }
  }
  if (!carriesConsignedCar) return;
  if (await actorMayReadVehicleCost(ctx, args.orgId, args.actorId)) return;
  throwAppError(AppErrorCode.CONSIGNED_SALE_NEEDS_COST_ACCESS, CONSIGNED_SALE_NEEDS_COST_ACCESS_MESSAGE);
}

/**
 * SCRUM-886 round 12, STAGE 2 of a completion's side effects: the consigned cost gate.
 *
 * This is the only place a consigned car's stored supplier entitlement (a COST-tier value) is compared with the caller's price,
 * and the only place the cost-derived deposit refusal is thrown. Both used to fire in the middle of a line's side effects, so in a
 * multi-line completion line 1's gate ran before line 2 had been prepared. The deposit refusal is therefore recorded by stage 1
 * (`deferredDepositCostRefusal`, with the deposit applied as the supplier-settlement path would have applied it, because the
 * mutation rolls back anyway) and thrown here, in its original place ahead of the shortfall / no-cost / agency refusals.
 *
 * A caller without `view:cost_price` gets one coded, amount-free refusal for every reason in this function (round 10).
 */
async function passSupplierCostGate(ctx: MutationCtx, staged: StagedSaleCompletion) {
  const { args, prepared, pre } = staged;
  const { isSourced, costMinor, supplierGrossReceiptMinor, settlementRoute, financedByConfiguredCompany } = pre;

  // SCRUM-886 round 10: the two refusals below state, or depend on, the supplier's entitlement (the
  // vehicle's frozen COST-tier `sourceCost`), and a ConvexError reaches the client unredacted. Who may
  // read it is decided here from the authenticated actor's membership (never a client argument), once,
  // and only for a consigned car. A caller who may not read vehicle cost gets one amount-free coded
  // refusal for both reasons; a reader and the system owner keep the specific sentence.
  const callerMayReadCost = isSourced
    ? await actorMayReadVehicleCost(ctx, args.orgId, args.actorId)
    : true;
  const refuseConsignedTerms = (specificSentence: () => string): never => {
    if (callerMayReadCost) throw new ConvexError(specificSentence());
    throwAppError(AppErrorCode.CONSIGNED_SALE_NEEDS_COST_ACCESS, CONSIGNED_SALE_NEEDS_COST_ACCESS_MESSAGE);
  };

  // SCRUM-886 round 13: backstop behind the door check (`assertActorMayCompleteConsignedSale`). A completion of a consigned car by an
  // actor who cannot read vehicle cost never gets past the doors; if a future caller of `completeSale` forgets that check, this
  // refuses the same way, before any cost-derived decision, instead of committing a sale the actor could probe.
  if (isSourced && !callerMayReadCost) {
    throwAppError(AppErrorCode.CONSIGNED_SALE_NEEDS_COST_ACCESS, CONSIGNED_SALE_NEEDS_COST_ACCESS_MESSAGE);
  }

  // The deposit stage's cost-derived refusal (the missing cost or the margin built from it), first, as it always was.
  if (pre.deferredDepositCostRefusal !== undefined) {
    const reason = pre.deferredDepositCostRefusal;
    refuseConsignedTerms(() => reason);
  }

  const consignment = isSourced
    ? (() => {
        if (costMinor === undefined || costMinor <= 0) {
          return refuseConsignedTerms(
            () =>
              "This vehicle is sourced, so it belongs to the supplier and the sale is an agency sale — but no supplier cost is recorded, so the dealership's margin cannot be determined. Record the agreed supplier amount, or convert the vehicle to dealer-owned stock first."
          );
        }
        // Both agency refusals are made HERE, not only in the posting rule.
        //
        // `consignedAgentSaleLines` throws on each of these, but that rule is
        // only evaluated when the event posts immediately. `postOrEnqueue`
        // posts only when a chart exists AND an open period covers the sale's
        // date; otherwise it enqueues the raw payload and no rule sees it
        // until the outbox drains. That is not just an org still setting
        // accounting up — it is any BACKDATED sale into a closed month. In
        // those cases the sale was fully recorded — vehicle SOLD, cashflow
        // row, receivable, commission, supplier payable — and the journal
        // failed later, out of sight of whoever sold the car.
        //
        // A refusal that depends on the accounting calendar is not a refusal.
        // Same boundary, same reasoning, as the missing supplier cost above.
        //
        // The shortfall case is the more dangerous of the two, because it does
        // not merely skip a journal: the payable below is written for the FULL
        // entitlement, so the dealership owes the supplier more than the deal
        // collected with nothing on the books saying so. Paying it later
        // debits an AP that the sale never credited.
        //
        // Measured against what actually REACHES him, not against the sale
        // price. On a financed direct deal the finance company's approved
        // amount is what he is paid, and it can fall below his entitlement
        // while the sale price stays comfortably above it — so the sale-price
        // form of this check passed on precisely the deals where the supplier
        // ends up short. `computeConsignedSupplierPosition` is the shared
        // derivation that refuses it, and it refuses rather than clamping to
        // zero: a shortfall means somebody has to fund the difference, and
        // silently treating it as "no claim" makes that somebody the supplier
        // without anyone deciding so.
        try {
          computeConsignedSupplierPosition({
            supplierEntitlementMinor: costMinor,
            supplierGrossReceiptMinor,
          });
        } catch (error) {
          // Rethrown as a ConvexError: Convex redacts a plain Error's message
          // from a production deployment, and the operator would meet this as
          // "An unexpected error occurred" on a form whose only fix is a number
          // they have no reason to suspect.
          console.error(error);
          const paidLabel = fromMinorUnits(supplierGrossReceiptMinor, prepared.currency);
          return refuseConsignedTerms(
            () =>
              `This car is ${prepared.vehicle.sourcedFromName ?? "the supplier"}'s and the dealership sells it as his agent, but he is only being paid ${paidLabel} against an entitlement of ${fromMinorUnits(costMinor, prepared.currency)} — the amount he is owed for it. The deal would leave him short by money somebody has to fund, which is a real situation but not one that can be assumed. Record the shortfall against the supplier agreement, or agree a lower supplier amount, before completing the sale.`
          );
        }
        // A financed deal settled directly with the supplier used to be refused
        // here, because the finance company's side of the settlement had no way
        // to record it. It does now, so the refusal is gone rather than
        // weakened — but what it was protecting against is worth keeping in
        // view, because none of it is enforced by this function.
        //
        // The hazard was never the journal. This rule posts from
        // `settlementRoute` and always has: on the direct route it debits the
        // supplier claim and credits commission, and nothing about financing
        // changes that. The hazard was everything `finalizeDeal` does AFTER the
        // sale — a finance-company receivable for the principal, a
        // customer-receivable transfer, and a DR AR-Finance / CR AR-Customers
        // posting — all of which describe money coming to the dealership on a
        // deal where it comes to the supplier. Those are now skipped on this
        // route, in `applications.settlesDirectToSupplier`.
        //
        // The other half was that the route could not be expressed at all:
        // `finalizeDeal` called `completeSale` with no `supplierSettlementRoute`,
        // so an absent route read as THROUGH_DEALERSHIP and posted the deal the
        // opposite way from what was agreed. It is now recorded on the
        // application and carried through.
        //
        // Everything else in this block still refuses, and deliberately: a
        // missing supplier entitlement, a sale below it, and a taxed agency
        // sale are unchanged by who financed the buyer.
        if (args.taxAmount != null && args.taxAmount > 0) {
          throw new ConvexError(
            `This is an agency sale — the dealership sells this car as ${prepared.vehicle.sourcedFromName ?? "the supplier"}'s agent — and agency sales have no agreed tax treatment yet, so whether the tax is his liability or the dealership's changes who owes the money. Record the tax against the supplier agreement, or sell the car as dealership stock, before completing the sale.`
          );
        }
        return {
          supplierEntitlementMinor: costMinor,
          // Carried so the posting rule consumes this deal's actual settlement
          // basis rather than recomputing one from the sale price. The GL and
          // the subledger disagreeing about the size of the same claim is the
          // defect being closed here, and the only way they cannot is if
          // exactly one place decides it.
          supplierGrossReceiptMinor,
          // So a drained outbox event can tell a pre-field CASH direct sale
          // (where the sale price genuinely is what the supplier received) from
          // a financed one (where it is not). Only the current emitter sets it.
          externallyFinanced:
            args.financingType === "FINANCED" || args.financingType === "LEASE",
          // The narrower fact: is there a CONFIGURED company, the only shape
          // whose settlement is recognised from a plan and whose receivable is
          // opened in the finance-company subledger. A lease is externally
          // financed and has no such company.
          financedByConfiguredCompany,
          supplierName: prepared.vehicle.sourcedFromName,
          settlementRoute,
        };
      })()
    : undefined;
  return consignment;
}

/**
 * SCRUM-886 round 12, STAGE 3 of a completion's side effects: everything after the cost gate. The refusals left here are
 * server-state or invariant refusals a caller cannot aim with its own arguments (see the table in
 * docs/architecture/scrum486-certification-oracle.md, "(8) Round 11" and "(9) Round 12"). Unchanged except that its inputs
 * arrive in `staged` and `consignment`.
 */
async function finishSaleCompletionSideEffects(
  ctx: MutationCtx,
  staged: StagedSaleCompletion,
  consignment: Awaited<ReturnType<typeof passSupplierCostGate>>
) {
  const { args, prepared, saleId, pre } = staged;
  const {
    isSourced, settlementRoute, customerBillableMinor, dealerFeesMinor, warrantySoldMinor, warrantyCostMinor, gapSoldMinor,
    gapCostMinor, costAmount, costMinor, marginMinor, supplierGrossReceiptMinor, appliedDeposits, appliedToSupplierSettlement,
  } = pre;

  // SCRUM-571 (D-48): snapshot, BEFORE the hook runs, whether the books were owed this
  // sale. The chart only, not the open period: a chart-ready org whose sale-date period
  // is closed still owes the posting and stays unproven until the queued event posts.
  const glPostingRequired = await isChartInitialized(ctx, args.orgId);

  await hookSaleCompleted(ctx, {
    orgId: args.orgId,
    saleId,
    customerId: args.customerId,
    vehicleId: args.vehicleId,
    salespersonId: args.salespersonId,
    saleAmountMinor: toMinorUnits(args.salePrice, prepared.currency),
    costMinor,
    currency: prepared.currency,
    taxMinor: args.taxAmount != null ? toMinorUnits(args.taxAmount, prepared.currency) : undefined,
    actorId: args.actorId,
    occurredAt: args.saleDate,
    isSourced,
    consignment,
    // Agent basis relieves no inventory and books no COGS — the dealership
    // never held this car. Passing the cost through would post both.
    ...(consignment ? { costMinor: undefined } : {}),
    dealerFeesMinor,
    warrantySoldMinor,
    warrantyCostMinor,
    gapSoldMinor,
    gapCostMinor,
    financedSalePlan: args.financedSalePlan,
  });

  for (const deferral of [
    { productType: "WARRANTY" as const, soldMinor: warrantySoldMinor, costMinor: warrantyCostMinor, termMonths: args.warrantyTermMonths },
    { productType: "GAP" as const, soldMinor: gapSoldMinor, costMinor: gapCostMinor, termMonths: args.gapTermMonths },
  ]) {
    if (!deferral.soldMinor) continue;
    const { marginMinor } = computeResoldProductMargin(deferral.soldMinor, deferral.costMinor ?? 0);
    if (marginMinor <= 0) continue;
    await ctx.db.insert("dealerProductDeferrals", {
      orgId: args.orgId,
      saleId,
      productType: deferral.productType,
      totalMarginMinor: marginMinor,
      currency: prepared.currency,
      termMonths: deferral.termMonths!,
      recognizedMinor: 0,
      monthsRecognized: 0,
      status: "ACTIVE",
      createdAt: Date.now(),
    });
  }

  // The receivable's total must match what the AR debit in hookSaleCompleted
  // actually posted (salePrice + sales tax + dealerFees + warranty/GAP
  // premiums) — not just salePrice — or the subledger and GL diverge by that
  // amount. The tax belongs in that list as of SCRUM-22, and this comment is
  // the one place naming the invariant, so leaving it out here is how the next
  // reader concludes the tax was deliberately excluded. That is
  // exactly `customerBillableMinor`, computed above so the deposit cap and this
  // document cannot disagree about what the customer was billed.
  const saleReceivableId = await ensureReceivableDocument(ctx, {
    orgId: args.orgId,
    branchId: prepared.vehicle.branchId,
    documentType: "INVOICE",
    payerType: "CUSTOMER",
    customerId: args.customerId,
    sourceType: "sales",
    sourceId: saleId,
    originalAmountMinor: customerBillableMinor,
    currency: prepared.currency,
    issueDate: args.saleDate,
    // SCRUM-968: an approved balance is due on the day the customer promised; every other sale keeps its sale date.
    dueDate: pre.approvedBalance ? pre.approvedBalance.promisedDate : args.saleDate,
    actorId: args.actorId,
  });
  if (customerBillableMinor === 0) {
    // The finance company can owe the full sale while the sale still needs its
    // canonical customer document for later lifecycle checks. A zero balance
    // must not remain an OPEN, collectible customer claim.
    const customerDocument = await ctx.db.get(saleReceivableId);
    if (
      !customerDocument || customerDocument.orgId !== args.orgId ||
      customerDocument.payerType !== "CUSTOMER" ||
      customerDocument.originalAmountMinor !== 0 ||
      (customerDocument.status !== "OPEN" && customerDocument.status !== "PAID")
    ) {
      throw new ConvexError("Unable to complete the sale because its customer balance is inconsistent.");
    }
    if (customerDocument.status === "OPEN") {
      await ctx.db.patch(saleReceivableId, { status: "PAID" });
    }
  }
  await ctx.db.patch(saleId, { canonicalReceivableDocumentId: saleReceivableId, glPostingRequired });

  // Skipped entirely when a settlement plan governs the sale. There the deposit is
  // consideration for a car invoiced to the financing company, so there is no
  // customer receivable for it to pay down — booking a CUSTOMER payment and
  // allocating it would assert the customer settled a debt they never had, and the
  // allocation refuses outright against a zero balance.
  //
  // Its discharge is already recorded twice over: the sale journal debits the
  // deposit liability for exactly this amount, and the depositApplications row
  // carries the deposit, hold, quote, vehicle and sale provenance.
  for (const { depositId, amount } of (args.financedSalePlan ? [] : appliedDeposits)) {
    const depositPaymentId = await createCanonicalPayment(ctx, {
      orgId: args.orgId,
      branchId: prepared.vehicle.branchId,
      direction: "IN",
      payerType: "CUSTOMER",
      customerId: args.customerId,
      method: "OTHER",
      amountMinor: toMinorUnits(amount, prepared.currency),
      currency: prepared.currency,
      idempotencyKey: `deposit_received_${depositId}`,
      actorId: args.actorId,
      status: "SETTLED",
      externalReference: `Deposit ${depositId}`,
      receivedAt: args.saleDate,
    });
    await allocatePaymentToReceivable(ctx, {
      orgId: args.orgId,
      paymentId: depositPaymentId,
      receivableDocumentId: saleReceivableId,
      amountMinor: toMinorUnits(amount, prepared.currency),
      actorId: args.actorId,
    });
  }

  // What a trade-in allocated to the invoice in this completion; the pay-first rule reads it (owner: deposit only).
  let tradeInAppliedMinor = 0;
  if (args.tradeInVehicleId && args.tradeInValue && args.tradeInValue > 0) {
    // Every refusal about WHICH vehicle is traded in, and its value's precision, was made in Stage 1
    // (`refuseUnacceptableTradeIn`, first statement of this function) before the cost gate. Pure; it cannot throw again.
    const tradeInValueMinor = requireTradeInValueMinor(args.tradeInValue, prepared.currency);
    tradeInAppliedMinor = tradeInValueMinor;
    const tradeInPaymentId = await createCanonicalPayment(ctx, {
      orgId: args.orgId,
      branchId: prepared.vehicle.branchId,
      direction: "IN",
      payerType: "CUSTOMER",
      customerId: args.customerId,
      method: "TRADE_IN",
      amountMinor: tradeInValueMinor,
      currency: prepared.currency,
      idempotencyKey: `trade_in_payment_${saleId}`,
      actorId: args.actorId,
      status: "SETTLED",
      externalReference: `Trade-in vehicle ${args.tradeInVehicleId}`,
      receivedAt: args.saleDate,
    });
    await allocatePaymentToReceivable(ctx, {
      orgId: args.orgId,
      paymentId: tradeInPaymentId,
      receivableDocumentId: saleReceivableId,
      amountMinor: tradeInValueMinor,
      actorId: args.actorId,
    });

    await hookTradeInAccepted(ctx, {
      orgId: args.orgId,
      vehicleId: args.tradeInVehicleId,
      saleId,
      customerId: args.customerId,
      tradeInValueMinor,
      currency: prepared.currency,
      actorId: args.actorId,
      occurredAt: args.saleDate,
    });

    // Sets the trade-in vehicle's cost basis to the trade-in value, so
    // computeVehicleCapitalizedCost picks it up correctly if/when it's later resold.
    await ctx.db.patch(args.tradeInVehicleId, { purchasePrice: args.tradeInValue });
  }

  // SCRUM-802: until the invoice receipt resolver exists, a cash sale completes
  // only when deposits have already paid its invoice in full.
  await assertCashSaleInvoiceFullyPaid(ctx, {
    financingType: args.financingType,
    financedSalePlan: args.financedSalePlan,
    saleReceivableId,
    tradeInAppliedMinor,
    approvedBalanceMinor: pre.approvedBalance?.balanceMinor,
  });
  if (pre.approvedBalance) {
    // SCRUM-968: used exactly once, in the mutation that created the sale, after the backstop has proven the invoice
    // carries exactly the approved balance. A throw anywhere above rolls this back with everything else.
    await consumeApproval(ctx, pre.approvedBalance.approval, saleId);
    await ctx.db.patch(saleId, { cashBalanceApprovalId: pre.approvedBalance.approval._id });
  }

  // For sourced vehicles the dealership owes the supplier his entitlement out
  // of the gross it collected — but only on the route where it actually
  // collected the gross. On DIRECT_TO_SUPPLIER the buyer paid him, so nothing
  // is owed to him at all; the claim runs the other way and lives in
  // Receivable from Suppliers (see consignedAgentSaleLines). Creating a payable
  // there would invent a debt and leave it permanently unsettleable, because no
  // payment will ever be made against it.
  // On DIRECT_TO_SUPPLIER the claim runs the other way: the buyer paid him the
  // gross, so he is holding the dealership's margin. Debiting Receivable from
  // Suppliers records that it is owed; this records which deal it is owed on,
  // and is the only thing `supplierReceivables.recordReceipt` can settle
  // against. Without it the GL account would accrete every margin ever earned
  // this way with nothing able to discharge it.
  //
  // A zero margin opens nothing. The supplier owes the dealership nothing on
  // this car, and a receivable for nothing is an OPEN row that can never be
  // collected, never be closed by a receipt, and shows on the aging report
  // forever.
  //
  // Rounded to the currency before it becomes a claim total. `salePrice` and
  // the capitalized cost are both decimals, and their difference carries float
  // error that would otherwise be stored as the amount a supplier owes — a
  // receivable of 2999.9999999999995 can never be settled to zero.
  // The SAME integer the journal posts from, not a second rounding of the float
  // difference. `marginMinor` is `round(salePrice) - round(cost)`; this was
  // `round(salePrice - cost)`, and where either amount carries more decimals
  // than the currency scale those two disagree by a minor unit. The GL debit on
  // the direct route comes from `marginMinor`, so the claim was raised for an
  // amount its own posting never matched — unsettleable by one fils, forever on
  // the aging report. Same defect as `recognizedRevenue` above; this is its
  // sibling. `marginMinor` is non-null on every path that reaches here: a
  // sourced sale without a positive `costMinor` throws further up.
  const marginMinorForClaim = Math.max(0, marginMinor ?? 0);
  const supplierOwesMargin = marginMinorForClaim > 0;
  // Recorded on the sale itself, including when it is zero.
  //
  // A zero margin opens no claim below, and the cockpit used to read that
  // absence as proof the deal earned nothing. Absence proves no such thing: it
  // is also what a sale predating the claims table looks like, and what a
  // `hardDeleteOrg` that fails between removing receivables and removing sales
  // leaves behind. Both would have shown the deal as fully settled with the
  // margin still uncollected. Writing the fact costs one patch; deducing it
  // from a gap cost three review rounds and two wrong answers.
  if (isSourced && marginMinor !== null) {
    await ctx.db.patch(saleId, {
      consignedMarginMinor: marginMinor,
      // Denominated, not assumed: the reader resolves its currency from the
      // application, which can differ from the org's.
      consignedMarginCurrency: prepared.currency,
      // The supplier's own side of the same settlement, recorded rather than
      // left to be re-derived. `costMinor` is non-undefined wherever
      // `marginMinor` is non-null on a sourced sale — the consignment block
      // above throws otherwise — but it is read defensively because a future
      // edit to that block must not silently start writing `undefined` here.
      //
      // The cockpit renders the entitlement as the supplier's settlement line
      // and cancellation reverses against it, and both would otherwise have to
      // recompute it from a vehicle cost that is editable after the sale.
      ...(costMinor !== undefined ? { consignedSupplierEntitlementMinor: costMinor } : {}),
      // The concession that produced that effective entitlement, frozen beside it so the
      // contract entitlement stays derivable (E = entitlement + concession). Absent = none.
      // FINANCE tier: withheld from view:sales callers by `projectSaleRow`.
      ...(prepared.supplierConcessionMinor > 0
        ? { consignedSupplierConcessionMinor: prepared.supplierConcessionMinor }
        : {}),
      // Only on the direct route: on THROUGH_DEALERSHIP nobody pays him
      // directly, and writing the sale price here would assert a receipt that
      // never happened.
      ...(!dealershipCollectsGross(settlementRoute)
        ? { consignedSupplierGrossReceiptMinor: supplierGrossReceiptMinor }
        : {}),
    });
  }
  if (isSourced && costAmount > 0 && supplierOwesMargin && !dealershipCollectsGross(settlementRoute)) {
    const marginAmount = fromMinorUnits(marginMinorForClaim, prepared.currency);
    await openSupplierReceivable(ctx, {
      orgId: args.orgId,
      vehicleId: args.vehicleId,
      saleId,
      supplierId: prepared.resolvedSupplierId,
      supplierSnapshotVersion: prepared.supplierSnapshotVersion,
      sourcedFromName: prepared.supplierSnapshotName ?? "",
      amountDue: marginAmount,
      currency: prepared.currency,
      alreadyReceivedAmount: appliedToSupplierSettlement,
      actorId: args.actorId,
    });
  }

  if (isSourced && costMinor !== undefined && dealershipCollectsGross(settlementRoute)) {
    const now = Date.now();
    await ctx.db.insert("vehicleSupplierPayables", {
      orgId: args.orgId,
      vehicleId: args.vehicleId,
      saleId,
      supplierId: prepared.resolvedSupplierId,
      supplierSnapshotVersion: prepared.supplierSnapshotVersion,
      sourcedFromName: prepared.supplierSnapshotName ?? "",
      // At the currency's scale, mirroring the receivable side. `sourceCost` is
      // a decimal a person typed and the capitalized cost is a sum of them, so
      // stored raw this becomes a payable no payment can close: `recordPayment`
      // refuses to overpay, which leaves the last fraction of a fils unpayable
      // and the row permanently short of PAID.
      // E_eff = E - S on a deal with a supplier concession (SCRUM-766 PR-C); E otherwise.
      amountDue: fromMinorUnits(costMinor, prepared.currency),
      currency: prepared.currency,
      status: "PENDING",
      createdBy: args.actorId,
      createdAt: now,
      updatedAt: now,
    });
  }

  if (prepared.accrueAtCompletion && prepared.commissionAmount != null && prepared.commissionAmount > 0) {
    await hookCommissionAccrued(ctx, {
      orgId: args.orgId,
      saleId,
      salespersonId: args.salespersonId,
      amountMinor: toMinorUnits(prepared.commissionAmount, prepared.currency),
      currency: prepared.currency,
      actorId: args.actorId,
      // The same rule every other commission entry uses. Dating this one at the
      // raw saleDate let a backdated completion queue its accrual behind a
      // closed period while a later correction or payment — which DO use the
      // rule — posted into an open one, leaving Commission Payable negative.
      occurredAt: await commissionAccountingDate(ctx, args.orgId, saleId, args.saleDate),
    });
  }

  const actorName = await getActorName(ctx);
  await notifyManagers(
    ctx,
    args.orgId,
    "sale.created",
    { actorName, vehicleLabel: `${prepared.vehicle.year} ${prepared.vehicle.make} ${prepared.vehicle.model}` },
    { link: `/${args.orgId}/sales?highlightId=${saleId}` }
  );
}

/**
 * The monetary invariants a sale must satisfy to become COMPLETED (SCRUM-22).
 *
 * THREE things about where this lives, each of which was learned the hard way:
 *
 * 1. **Completion only.** A PENDING draft is a deal in progress and may carry no
 *    agreed price yet — `CreateDraftSaleSchema` permits zero and the sale form
 *    submits a zero default. Putting these rules in `prepareSaleCompletion`,
 *    which draft creation also passes through, refused a state the backend
 *    explicitly supports. So they are asserted from the completion doors only.
 *
 * 2. **Canonical minor units.** The caller's major-unit number is not the number
 *    the journal is built from. `toMinorUnits` rounds, so `0.0004` JOD is
 *    positive to a major-unit check and `0` to the ledger — and a zero-minor
 *    price with any other credit (a dealer fee) posts a balanced entry that
 *    relieves full inventory into COGS against no revenue and marks the vehicle
 *    SOLD. The guard has to speak the same units as the posting it protects, so
 *    it runs after the currency is resolved and uses the same money authority.
 *
 * 3. **Before any write.** Not in the posting rule. Accounting is deferred to
 *    the outbox whenever the chart is uninitialized or no period is open
 *    (`postOrEnqueue`), so a rule-time refusal can arrive long after the sale
 *    row, the vehicle status and the receivable have been committed. A control
 *    that only fires when accounting happens to post immediately is not a
 *    control. This runs before the insert/patch, so the refusal is total.
 */
function assertCompletableSaleAmounts(args: SaleCompletionArgs, currency: string): void {
  // `toMinorUnits` refuses NaN/Infinity by way of its safe-integer check, so a
  // non-finite price fails closed here rather than reaching the ledger.
  const salePriceMinor = toMinorUnits(args.salePrice, currency);
  if (salePriceMinor <= 0) {
    throw new ConvexError(
      `A sale cannot be completed for ${args.salePrice} ${currency} — it rounds to nothing in ${currency}. Enter a price the currency can represent before completing the sale.`
    );
  }

  // The tax ceiling, compared in the same canonical units for the same reason.
  // Equal to the price stays allowed — this is a ceiling, not a ban — and only
  // a tax ABOVE the price after rounding is refused. No tax-rate policy is
  // invented here; this only bounds what was entered.
  const taxMinor = args.taxAmount != null ? toMinorUnits(args.taxAmount, currency) : 0;
  if (taxMinor > salePriceMinor) {
    throw new ConvexError(
      "The sales tax cannot be more than the sale price. Check the tax amount before completing the sale."
    );
  }
}

export async function createDraftSale(
  ctx: MutationCtx,
  args: SaleCompletionArgs
): Promise<Id<"sales">> {
  if (args.status !== undefined && args.status !== "PENDING") {
    throwAppError(AppErrorCode.VALIDATION_FAILED, "Draft sales must be created with PENDING status.");
  }
  // A draft commits nothing and reserves nothing, so it is NOT gated on the
  // commitment authority. `sales.completeDraft` is, at the moment it completes.
  const prepared = await prepareSaleCompletion(ctx, args, "DRAFT");
  return await insertSaleRecord(ctx, args, prepared, "PENDING");
}

/**
 * SCRUM-802: the pay-first refusal, read-only and BEFORE the first write of a completion (see
 * `assertCashSaleDepositsPayInvoiceBeforeWrites`). Sizes the invoice with the same `customerBilledLinesMinor` the completion
 * bills with, so a consigned sale the customer is not billed for is not misjudged.
 */
/** SCRUM-968: a cash application deal that closes with an unpaid balance under exactly one valid, unconsumed approval. */
type ApprovedBalance = {
  approval: Doc<"cashSaleBalanceApprovals">;
  balanceMinor: number;
  promisedDate: number;
};

/**
 * SCRUM-968: the legacy IN row's amount for a sale that closes under an approved balance: the price, less what the deposits
 * already booked as their own rows, less the balance the customer still owes. Never negative: a negative figure would mean the
 * approval covers more than the sale left unpaid, so the completion stops and rolls back.
 */
function amountExcludingApprovedBalance(
  salePrice: number,
  previouslyCollected: number,
  approved: ApprovedBalance,
  currency: string
): number {
  const netMinor = toMinorUnits(salePrice, currency) - toMinorUnits(previouslyCollected, currency) - approved.balanceMinor;
  if (netMinor < 0) refuseCashBalanceApproval("CASH_BALANCE_APPROVAL_INVALID");
  return fromMinorUnits(netMinor, currency);
}

async function assertCashPayFirstBeforeWrites(
  ctx: MutationCtx,
  args: Pick<
    SaleCompletionArgs,
    | "orgId" | "customerId" | "vehicleId" | "salePrice" | "taxAmount" | "dealerFees" | "warrantySold" | "gapSold"
    | "quoteId" | "financingType" | "financedSalePlan" | "supplierSettlementRoute" | "depositResolution" | "applicationId"
  >,
  /** `multiLine`: one of several vehicles (G2). `draft`: `completeDraft` (G3), which stays refused in PR 1 and keeps its own refusal. */
  options?: { multiLine?: boolean; draft?: boolean }
): Promise<ApprovedBalance | undefined> {
  if (!isCashCompletion(args)) return undefined;
  const vehicle = await ctx.db.get(args.vehicleId);
  if (!vehicle) return undefined; // the completion's own vehicle refusals come first
  const currency = await getOrgCurrency(ctx, args.orgId);
  const invoiceMinor = sumBilledLinesMinor(
    customerBilledLinesMinor({
      salePrice: args.salePrice,
      taxAmount: args.taxAmount,
      dealerFees: args.dealerFees,
      warrantySold: args.warrantySold,
      gapSold: args.gapSold,
      currency,
      isSourced: vehicle.sourceType === "SOURCED",
      settlementRoute: consignedSettlementRoute(args),
      financedSalePlan: args.financedSalePlan,
    })
  );
  const termsInput = {
    quoteId: args.quoteId,
    vehicleId: args.vehicleId,
    currency,
    invoiceMinor,
    financingType: args.financingType,
    financedSalePlan: args.financedSalePlan,
    treatment: args.depositResolution?.treatment,
    settlesDirectToSupplierOnSourcedStock:
      vehicle.sourceType === "SOURCED" && !dealershipCollectsGross(consignedSettlementRoute(args)),
    opening: { orgId: args.orgId, customerId: args.customerId },
  };
  // The shipped state, and every completion that is not an application: unchanged (SCRUM-802 pay-first).
  if (isCashBalanceApprovalDisabled() || args.applicationId === undefined || options?.draft) {
    await assertCashSaleDepositsPayInvoiceBeforeWrites(ctx, termsInput);
    return undefined;
  }

  // SCRUM-968 G1: the same server-derived terms the pay-first refusal judges; a balance passes only under an approval.
  const terms = await cashCompletionTerms(ctx, termsInput);
  if (terms.kind !== "CASH" || terms.balanceMinor <= 0) return undefined;
  if (!CASH_SALE_FULL_PAYMENT_PILOT_REQUIRED) return undefined; // the pay-first rule is off: nothing to approve
  // G2: one vehicle only; a balance on any line of a several-vehicle completion is refused.
  if (options?.multiLine) refuseCashBalanceApproval("CASH_BALANCE_SINGLE_VEHICLE_ONLY");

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
  const verdict = approvalVerdict(approval, app, terms, Date.now());
  if (!verdict.valid) {
    return refuseCashBalanceApproval(verdict.reason === "PROMISE_EXPIRED" ? "CASH_BALANCE_APPROVAL_INVALID_DATE" : "CASH_BALANCE_APPROVAL_INVALID");
  }
  return { approval, balanceMinor: terms.balanceMinor, promisedDate: approval.promisedDate };
}
/**
 * Runs a completion up to, and not including, its consigned cost gate: every check that depends on the arguments or on server
 * state, the sale row, and the side effects that precede the gate (`beginSaleCompletionSideEffects`). The caller must follow it
 * with `passSupplierCostGate` and `finishSaleCompletionSideEffects` (see `completeSale` and `completeSalesForLineItems`).
 */
async function beginSaleCompletion(
  ctx: MutationCtx,
  args: SaleCompletionArgs,
  door?: CompletionDoor
): Promise<StagedSaleCompletion> {
  if (args.status !== "COMPLETED") {
    throwAppError(
      AppErrorCode.VALIDATION_FAILED,
      "Sales completion must be explicit. Use createDraft for PENDING sales."
    );
  }
  // SCRUM-802: the choke point behind every door's own early check; nothing below has written yet.
  assertCashSaleCarriesNoExtras(args);

  // Amounts and the canonical commitment check both run inside this call,
  // before the insert, so a refusal leaves no sale row, no vehicle status
  // change, no receivable and no queued accounting event behind.
  // SCRUM-801: OTHER is refused before the first read of the completion, so no door can write ahead of it.
  // The guard in resolveReservationDeposits is a backstop behind this one (pinned by consignedDepositResolution.test.ts).
  if (args.depositResolution?.treatment === "OTHER" && DEPOSIT_OTHER_TREATMENT_PILOT_DISABLED) {
    refuseDepositOtherTreatment();
  }
  const prepared = await prepareSaleCompletion(ctx, args, "COMPLETION", door);
  // SCRUM-802: still no write has happened; refuse an unpayable cash sale here (trade-in does not count).
  const approvedBalance = await assertCashPayFirstBeforeWrites(ctx, args);
  const saleId = await insertSaleRecord(ctx, args, prepared, "COMPLETED", prepared.commissionAmount);
  return { args, prepared, saleId, pre: await beginSaleCompletionSideEffects(ctx, args, prepared, saleId, approvedBalance) };
}

export async function completeSale(
  ctx: MutationCtx,
  args: SaleCompletionArgs,
  door?: CompletionDoor
): Promise<Id<"sales">> {
  const staged = await beginSaleCompletion(ctx, args, door);
  const consignment = await passSupplierCostGate(ctx, staged);
  await finishSaleCompletionSideEffects(ctx, staged, consignment);
  return staged.saleId;
}

/**
 * Completes one sale per vehicle on a (possibly multi-vehicle) quote/application,
 * all sharing the same quoteId — inventory is tracked per-VIN, so a single sale
 * row can't span multiple vehicles. Down payment/tax are split proportionally
 * by each vehicle's share of the total price so every sale row's own numbers
 * stay reconcilable rather than double-counting the deal-level totals.
 */
export async function completeSalesForLineItems(
  ctx: MutationCtx,
  args: {
    orgId: Id<"organizations">;
    quoteId: Id<"quotes">;
    applicationId?: Id<"financeApplications">;
    vehicleItems: Array<{ vehicleId: Id<"vehicles">; unitPrice: number }>;
    customerId: Id<"customers">;
    salespersonId: Id<"users">;
    saleDate: number;
    downPayment?: number;
    taxRate?: number;
    financingType?: FinancingType;
    supplierSettlementRoute?: ConsignedSettlementRoute;
    depositResolution?: {
    treatment: DepositTreatment;
    reason?: string;
    /** Required for REFUND_TO_CUSTOMER — the deposit's own method may be OTHER, which cannot be paid out. */
    refundMethod?: DepositMethod;
    bankAccountId?: Id<"bankAccounts">;
  };
    idempotencyKey?: string;
    actorId: Id<"users">;
  }
): Promise<Id<"sales">[]> {
  if (args.vehicleItems.length === 0) {
    throw new ConvexError("Cannot complete a sale without at least one vehicle line item.");
  }
  if (args.vehicleItems.some((item) => item.unitPrice <= 0)) {
    throw new ConvexError("Vehicle line item prices must be greater than zero.");
  }

  const total = args.vehicleItems.reduce((sum, item) => sum + item.unitPrice, 0);
  const saleIds: Id<"sales">[] = [];

  const completionArgsFor = (item: { vehicleId: Id<"vehicles">; unitPrice: number }): SaleCompletionArgs => {
    const share = total > 0 ? item.unitPrice / total : 1 / args.vehicleItems.length;
    return {
      orgId: args.orgId,
      vehicleId: item.vehicleId,
      customerId: args.customerId,
      salespersonId: args.salespersonId,
      salePrice: item.unitPrice,
      saleDate: args.saleDate,
      status: "COMPLETED",
      quoteId: args.quoteId,
      applicationId: args.applicationId,
      downPayment: args.downPayment !== undefined ? args.downPayment * share : undefined,
      taxRate: args.taxRate,
      taxAmount: args.taxRate !== undefined ? item.unitPrice * (args.taxRate / 100) : undefined,
      financingType: args.financingType,
      supplierSettlementRoute: args.supplierSettlementRoute,
      depositResolution: args.depositResolution,
      idempotencyKey: args.idempotencyKey ? `${args.idempotencyKey}:${item.vehicleId}` : undefined,
      actorId: args.actorId,
    };
  };

  // SCRUM-802: judge EVERY car's pay-first before the first car writes, so a funded first car and a short second car
  // leave nothing behind for either (the loop below would otherwise write the first car's sale before refusing).
  for (const item of args.vehicleItems) {
    const itemArgs = completionArgsFor(item);
    // The extras refusal keeps its precedence over the pay-first one (as in `completeSale`).
    assertCashSaleCarriesNoExtras(itemArgs);
    try {
      await assertCashPayFirstBeforeWrites(ctx, itemArgs, { multiLine: args.vehicleItems.length > 1 });
    } catch (refusal) {
      // Only on this refusal path: let the completion's own earlier checks (a deposit request still waiting, a quote
      // that does not match, ...) speak first, exactly as `completeSale` would have ordered them. Reads only.
      await prepareSaleCompletion(ctx, itemArgs, "COMPLETION");
      throw refusal;
    }
  }

  // SCRUM-886 round 12 (OWASP API3:2023): three phases over ALL lines, never one line after another.
  //
  // A line's consigned cost gate compares the caller's price with a stored supplier entitlement, a COST-tier value. If line 1
  // were completed in full before line 2 began, every refusal line 2 can raise (archived, in inspection, deleted, the same car
  // twice, held by another deal, the deposit stage) would come back only when line 1's price cleared its gate, so a caller
  // without `view:cost_price` could read the entitlement off which of the two answers came back. So:
  //   1. begin every line: all checks that depend on the arguments or on server state, the sale row, the deposit stage;
  //   2. judge every line's cost gate;
  //   3. finish every line.
  // The mutation is one transaction, so a refusal in any phase rolls all of it back, and a line's begin sees exactly the writes
  // the lines before it made (the car marked sold, the deposit slices consumed), which is what makes a repeated car or a shared
  // deposit refuse the same way it did when the lines ran one after another.
  const staged: StagedSaleCompletion[] = [];
  for (const item of args.vehicleItems) {
    staged.push(await beginSaleCompletion(ctx, completionArgsFor(item)));
  }
  const consignments: Array<Awaited<ReturnType<typeof passSupplierCostGate>>> = [];
  for (const line of staged) {
    consignments.push(await passSupplierCostGate(ctx, line));
  }
  for (const [index, line] of staged.entries()) {
    await finishSaleCompletionSideEffects(ctx, line, consignments[index]);
    saleIds.push(line.saleId);
  }

  return saleIds;
}

export async function completeExistingSale(
  ctx: MutationCtx,
  args: {
    orgId: Id<"organizations">;
    saleId: Id<"sales">;
    actorId: Id<"users">;
    depositResolution?: {
    treatment: DepositTreatment;
    reason?: string;
    /** Required for REFUND_TO_CUSTOMER — the deposit's own method may be OTHER, which cannot be paid out. */
    refundMethod?: DepositMethod;
    bankAccountId?: Id<"bankAccounts">;
  };
    idempotencyKey?: string;
  }
): Promise<Id<"sales">> {
  // SCRUM-801: OTHER is refused before the first read of the completion, so no door can write ahead of it.
  // The guard in resolveReservationDeposits is a backstop behind this one (pinned by consignedDepositResolution.test.ts).
  if (args.depositResolution?.treatment === "OTHER" && DEPOSIT_OTHER_TREATMENT_PILOT_DISABLED) {
    refuseDepositOtherTreatment();
  }
  const sale = await ctx.db.get(args.saleId);
  if (!sale || sale.isDeleted || sale.orgId !== args.orgId) {
    throwAppError(AppErrorCode.SALE_NOT_FOUND, "Sale not found in this organization.");
  }
  if (sale.status === "COMPLETED") {
    throwAppError(AppErrorCode.SALE_ALREADY_COMPLETED, "Sale has already been completed.");
  }
  if (sale.status === "CANCELLED") {
    throwAppError(AppErrorCode.VALIDATION_FAILED, "Cancelled sales cannot be completed.");
  }
  // SCRUM-571 S1 (D-20) T1: the only way an EXISTING sale becomes COMPLETED
  // (`completeSale` inserts a brand-new row, which cannot have a legacy
  // receivable yet). Refuses before `prepareSaleCompletion` and before the
  // status patch, so a refusal writes nothing.
  await assertNoSaleLinkedLegacyReceivable(ctx, args.orgId, args.saleId);

  const completionArgs: SaleCompletionArgs = {
    orgId: sale.orgId,
    vehicleId: sale.vehicleId,
    customerId: sale.customerId,
    salespersonId: sale.salespersonId,
    salePrice: sale.salePrice,
    saleDate: sale.saleDate,
    status: "COMPLETED",
    quoteId: sale.quoteId,
    applicationId: sale.applicationId,
    taxRate: sale.taxRate,
    taxAmount: sale.taxAmount,
    dealerFees: sale.dealerFees,
    downPayment: sale.downPayment,
    tradeInVehicleId: sale.tradeInVehicleId,
    tradeInValue: sale.tradeInValue,
    financingType: sale.financingType,
    loanAmount: sale.loanAmount,
    apr: sale.apr,
    termMonths: sale.termMonths,
    warrantySold: sale.warrantySold,
    warrantyCost: sale.warrantyCost,
    warrantyTermMonths: sale.warrantyTermMonths,
    gapSold: sale.gapSold,
    gapCost: sale.gapCost,
    gapTermMonths: sale.gapTermMonths,
    idempotencyKey: args.idempotencyKey ?? sale.idempotencyKey,
    actorId: args.actorId,
    // Carried from the draft, so completing it posts the route the deal was
    // actually structured under rather than silently reverting to the default.
    supplierSettlementRoute: sale.supplierSettlementRoute,
    // Stated at completion, not on the draft: it is a decision about money that
    // is only made when the deal actually closes.
    depositResolution: args.depositResolution,
    // Preserve a manager-entered MANUAL commission across completion.
    existingCommissionAmount: sale.commissionAmount,
  };

  // SCRUM-802: as `completeSale`; the draft's own money terms, before any write.
  assertCashSaleCarriesNoExtras(completionArgs);

  // Same authority, same position: before the status patch, so a draft that
  // cannot legally complete stays a draft rather than becoming a COMPLETED sale
  // whose accounting is refused afterwards.
  const prepared = await prepareSaleCompletion(ctx, completionArgs, "COMPLETION");
  // SCRUM-802: before the status patch, as `completeSale`.
  await assertCashPayFirstBeforeWrites(ctx, completionArgs, { draft: true });
  const dealNumber = sale.dealNumber ?? (prepared.quote || prepared.financeApplication
    ? undefined
    : await dealNumberForNewSale(ctx, completionArgs));
  const dealId = await commercialDealForSale(ctx, completionArgs, prepared, { dealId: sale.dealId, dealNumber });
  await ctx.db.patch(args.saleId, {
    status: "COMPLETED",
    dealId,
    dealNumber,
    commissionAmount: prepared.commissionAmount,
    leadId: prepared.leadId,
    idempotencyKey: completionArgs.idempotencyKey,
  });
  await applySaleCompletionSideEffects(ctx, completionArgs, prepared, args.saleId);

  return args.saleId;
}

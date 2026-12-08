import type { Doc, Id } from "../../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../../_generated/server";
import { requireOwnedRow } from "../../utils/tenancy";
import { assertNoActiveDealUnwind } from "../../utils/dealUnwindGuard";
import { assertNoFinancierStepOnCashDeal } from "../../utils/cashDealApplication";
import { isServerDerivedPlanVersion, planVersionOf } from "../../utils/financedSalePostingPlan";
import { MAX_FORWARD_VERSIONS, deriveForwardState, forwardPostKey } from "../../utils/financeCompanyForward";
import { SET_OFF_EVENT, SET_OFF_PAYMENT_METHOD, setOffPaymentKey } from "../../utils/financeSetOffKeys";
import { refuseSetOff } from "../../utils/financeSetOffMessages";
import { MAX_RECEIVABLE_ALLOCATIONS } from "../../utils/financeSetOffRead";
import { chequesForApplication, isLiveFcCheque } from "../../utils/fcCheque";
import { manualPayerOf } from "../../utils/manualFinancePayer";
import { isMinorAmount } from "../../utils/financingEconomics";
import { getOpenPeriodForDate } from "../../utils/postingPeriod";
import { createCanonicalPayment } from "../../utils/canonicalPaymentWriter";
import { allocatePaymentToReceivable } from "../../utils/subledgerAllocations";
import { SYSTEM_KEYS } from "../../utils/defaultChart";
import { isChartInitialized, isSystemAccountMapped } from "../../accounting/chartAccountsRead";
import { ensureFinancedSettlementAccounts } from "../../accounting/chartAccountsProvision";
import { hookFinanceCompanyForwardSetOff } from "../../accounting/workflowHooks";
import { auditLog } from "../../utils/financialAuditWriter";
import { closedDealSettlesDirectToSupplier } from "./settlementRouting";
import { FINANCE_APP_RECEIVABLE_SOURCE } from "./financeReceivables";

/**
 * SCRUM-1068 (ADR 2026-12-08): settling the finance-company forward by SET-OFF. Every refusal here is a coded
 * `FORWARD_SET_OFF_*` error and sits BEFORE the first write: a thrown error rolls the whole mutation back, and
 * a caught one would still commit, so nothing in this module catches.
 */

export interface SetOffFacts {
  /** F: what the dealership owes the finance company (the frozen forward due). */
  forwardDueMinor: number;
  /** G: what the finance company owes the dealership. */
  recognisedMinor: number;
  receivable: Doc<"receivableDocuments">;
  /** The version number the set-off would take. */
  nextVersion: number;
}

const isTransferConfirmed = (app: Doc<"financeApplications">): boolean =>
  app.disbursedAt !== undefined ||
  app.disbursedAmountMinor !== undefined ||
  app.supplierDisbursementConfirmedAt !== undefined ||
  app.supplierDisbursedAmountMinor !== undefined;

/**
 * D4. Every precondition that can be judged by reading, in the ADR's order. Shared by the request (so a
 * set-off that could never be approved is not requested) and the approval (which judges them again at the
 * instant of approval, because a request outlives the deal state it was made against).
 */
export async function assertSetOffEligible(ctx: QueryCtx, app: Doc<"financeApplications">, now: number): Promise<SetOffFacts> {
  await assertNoActiveDealUnwind(ctx, app.orgId, app._id);
  if (app.status !== "CLOSED") refuseSetOff("FORWARD_SET_OFF_NOT_CLOSED");
  if (!isServerDerivedPlanVersion(planVersionOf(app)) || (await closedDealSettlesDirectToSupplier(ctx, app))) {
    refuseSetOff("FORWARD_SET_OFF_PLAN_UNSUPPORTED");
  }
  const forwardDueMinor = app.financeCompanyForwardDueMinor ?? 0;
  if (!isMinorAmount(forwardDueMinor) || forwardDueMinor <= 0) refuseSetOff("FORWARD_SET_OFF_NOT_DUE");
  const recognisedMinor = app.financedSaleNetReceivableMinor;
  if (recognisedMinor === undefined || !isMinorAmount(recognisedMinor) || forwardDueMinor >= recognisedMinor) {
    refuseSetOff("FORWARD_SET_OFF_AMOUNT_TOO_LARGE");
  }
  const proof = await deriveForwardState(ctx, app);
  if (proof.state !== "DUE" || proof.dueMinor !== forwardDueMinor) refuseSetOff("FORWARD_SET_OFF_FORWARD_NOT_DUE");
  const nextVersion = proof.versions.length + 1;
  if (nextVersion > MAX_FORWARD_VERSIONS) refuseSetOff("FORWARD_SET_OFF_VERSION_LIMIT");
  if (isTransferConfirmed(app)) refuseSetOff("FORWARD_SET_OFF_DISBURSED");

  const receivable = await ctx.db
    .query("receivableDocuments")
    .withIndex("by_org_source", (q) =>
      q.eq("orgId", app.orgId).eq("sourceType", FINANCE_APP_RECEIVABLE_SOURCE).eq("sourceId", app._id)
    )
    .unique();
  // Every allocation is read, reversed ones included, so an active one cannot hide behind them; too many to read is refused.
  const read =
    receivable === null
      ? []
      : await ctx.db
          .query("paymentAllocations")
          .withIndex("by_receivable", (q) => q.eq("receivableDocumentId", receivable._id))
          .take(MAX_RECEIVABLE_ALLOCATIONS + 1);
  const allocations = read.filter((allocation) => allocation.status === "ACTIVE");
  if (
    read.length > MAX_RECEIVABLE_ALLOCATIONS ||
    receivable === null ||
    receivable.status !== "OPEN" ||
    receivable.originalAmountMinor !== recognisedMinor ||
    allocations.length > 0
  ) {
    refuseSetOff("FORWARD_SET_OFF_RECEIVABLE_NOT_OPEN");
  }
  if ((await getOpenPeriodForDate(ctx, app.orgId, now)) === null) refuseSetOff("FORWARD_SET_OFF_PERIOD_CLOSED");

  // The company will pay G - F. A cheque on file for any other face would clear into a refused receipt.
  if (app.expectedPaymentMethod === "CHEQUE") {
    const live = (await chequesForApplication(ctx, app._id)).filter(isLiveFcCheque);
    if (live.length !== 1 || live[0].amountMinor !== recognisedMinor - forwardDueMinor || live[0].currency !== receivable.currency) {
      refuseSetOff("FORWARD_SET_OFF_CHEQUE_FACE");
    }
  }
  return { forwardDueMinor, recognisedMinor, receivable, nextVersion };
}

export interface ApprovedSetOff {
  forwardId: Id<"financeCompanyForwards">;
  version: number;
  paymentId: Id<"canonicalPayments">;
  allocationId: Id<"paymentAllocations">;
  eventId: Id<"accountingEvents">;
}

/**
 * D3. One transaction: the forward version, the journal (Dr 2220 F / Cr 1210 F, no cash), the canonical
 * non-cash payment and its allocation to the finance receivable. The journal is READ BACK as POSTED; a set-off
 * that merely queued would leave a SETTLED payment and an allocation with nothing on the books, so it throws.
 */
export async function approveSetOff(
  ctx: MutationCtx,
  args: { request: Doc<"financeCompanyForwardSetOffRequests">; approverId: Id<"users"> }
): Promise<ApprovedSetOff> {
  const { request, approverId } = args;
  const app = await requireOwnedRow(ctx, request.orgId, "financeApplications", request.applicationId, "Finance application not found in this organization.");
  await assertNoFinancierStepOnCashDeal(ctx, app);
  const now = Date.now();
  const facts = await assertSetOffEligible(ctx, app, now);
  if (request.status !== "PENDING" || request.amountMinor !== facts.forwardDueMinor || request.currency !== facts.receivable.currency) {
    refuseSetOff("FORWARD_SET_OFF_STALE");
  }
  const manualPayer = manualPayerOf(app);
  if (app.companyId === undefined && manualPayer === null) refuseSetOff("FORWARD_SET_OFF_NOT_DUE");
  const payerIdentity =
    app.companyId !== undefined ? { financeCompanyId: app.companyId } : { payerNameSnapshot: manualPayer!.name };

  // The books must be able to post both lines now. Provisioning 2220 is a write, but a refusal below rolls it back.
  if (!(await isChartInitialized(ctx, app.orgId))) refuseSetOff("FORWARD_SET_OFF_NOT_POSTABLE");
  await ensureFinancedSettlementAccounts(ctx, app.orgId, approverId);
  if (
    !(await isSystemAccountMapped(ctx, app.orgId, SYSTEM_KEYS.ACCOUNTS_PAYABLE_FINANCE_COMPANIES)) ||
    !(await isSystemAccountMapped(ctx, app.orgId, SYSTEM_KEYS.ACCOUNTS_RECEIVABLE_FINANCE_COMPANIES))
  ) {
    refuseSetOff("FORWARD_SET_OFF_NOT_POSTABLE");
  }

  const { forwardDueMinor: amountMinor, nextVersion: version, receivable } = facts;
  const currency = receivable.currency;
  const forwardId = await ctx.db.insert("financeCompanyForwards", {
    orgId: app.orgId,
    applicationId: app._id,
    ...payerIdentity,
    version,
    amountMinor,
    depositPortionMinor: app.forwardDepositPortionMinor ?? 0,
    contributionPortionMinor: app.forwardContributionPortionMinor ?? 0,
    ...(app.financedSaleRecognitionFingerprint === undefined ? {} : { planFingerprint: app.financedSaleRecognitionFingerprint }),
    currency,
    method: "SET_OFF",
    paidAt: now,
    reference: request.adviceReference,
    actorId: approverId,
    createdAt: now,
  });
  await hookFinanceCompanyForwardSetOff(ctx, {
    orgId: app.orgId,
    applicationId: app._id,
    forwardId,
    ...payerIdentity,
    customerId: app.customerId,
    version,
    amountMinor,
    currency,
    actorId: approverId,
    occurredAt: now,
  });
  const events = await ctx.db
    .query("accountingEvents")
    .withIndex("by_org_idempotency", (q) => q.eq("orgId", app.orgId).eq("idempotencyKey", forwardPostKey(app._id, version)))
    .take(2);
  const event = events.length === 1 ? events[0] : undefined;
  if (event === undefined || event.status !== "POSTED" || event.eventType !== SET_OFF_EVENT) refuseSetOff("FORWARD_SET_OFF_NOT_POSTED");

  const paymentKey = setOffPaymentKey(app._id, version);
  const paymentId = await createCanonicalPayment(ctx, {
    orgId: app.orgId,
    direction: "IN",
    payerType: app.companyId === undefined ? "MANUAL_FINANCE_COMPANY" : "FINANCE_COMPANY",
    ...payerIdentity,
    method: SET_OFF_PAYMENT_METHOD,
    amountMinor,
    currency,
    idempotencyKey: paymentKey,
    actorId: approverId,
    status: "SETTLED",
    externalReference: request.adviceReference,
    receivedAt: now,
  });
  const payment = await ctx.db.get(paymentId);
  // A key that already named a payment must name THIS one (settled, this amount), or the allocation would attach to a stranger.
  if (payment === null || payment.status !== "SETTLED" || payment.amountMinor !== amountMinor || payment.method !== SET_OFF_PAYMENT_METHOD) {
    refuseSetOff("FORWARD_SET_OFF_NOT_POSTED");
  }
  const allocationId = await allocatePaymentToReceivable(ctx, {
    orgId: app.orgId,
    paymentId,
    receivableDocumentId: receivable._id,
    amountMinor,
    actorId: approverId,
  });
  await ctx.db.patch(request._id, {
    status: "APPROVED",
    decidedBy: approverId,
    decidedAt: now,
    forwardId,
    version,
    paymentId,
    allocationId,
    eventId: event._id,
  });
  await auditLog(ctx, {
    orgId: app.orgId,
    actorId: approverId,
    actionType: "APPROVE_FINANCE_FORWARD_SET_OFF",
    resourceType: "financeApplications",
    resourceId: app._id,
    description: "The payment to the finance company was settled by set-off against what it owes the dealership",
    after: { requestId: request._id, forwardId, version, paymentId, allocationId, eventId: event._id, amountMinor, requestedBy: request.requestedBy },
  });
  return { forwardId, version, paymentId, allocationId, eventId: event._id };
}

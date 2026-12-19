import { ConvexError } from "convex/values";
import { z } from "zod";
import type { QueryCtx } from "../_generated/server";
import { env } from "../_generated/server";
import { RECOVERY_CURRENCY, requireRecoveryJournal } from "./cashDepositRecoveryLedger";
import { requireRecoveryCutoff } from "./cashDepositRecoveryBalances";
import { beginUserRun, requireDecisionContext } from "./commitmentKernel";
import { requireOwnedRow, requireOwner } from "./tenancy";
import { requireCommercialVehicle } from "./vehicleLiveness";
import { fromMinorUnits } from "./money";
import type { AppErrorData } from "./errors";

const recordId = z.string().min(8).max(128);
const safePositive = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
const recoverySpec = z
  .object({
    org: recordId,
    app: recordId,
    deposit: recordId,
    root: recordId,
    payment: recordId,
    collection: recordId,
    voucherId: recordId,
    dealNumber: safePositive,
    cancelledAt: safePositive,
    amountMinor: safePositive,
    historicalDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    voucher: z.string().min(1).max(64),
    receiptJournal: z.string().min(1).max(64),
    forfeitureJournal: z.string().min(1).max(64),
  })
  .strict();

export type RecoverySpec = z.infer<typeof recoverySpec>;

export function readConfiguredRecovery(): RecoverySpec {
  const setting = env.SCRUM1170_RECOVERY_CASE;
  if (!setting) throw new RecoveryConfigurationError();
  requireCase(setting.length <= 4096);
  let manifest: unknown;
  try {
    manifest = JSON.parse(setting);
  } catch {
    throw new RecoveryEvidenceError("The cash deposit recovery has no approved case configuration.");
  }
  const parsed = recoverySpec.safeParse(manifest);
  requireCase(parsed.success);
  return parsed.data;
}

const CASH = { code: "1100", systemKey: "CASH_ON_HAND" };
export const LIABILITY = { code: "2100", systemKey: "CUSTOMER_DEPOSITS_LIABILITY" };
export const INCOME = { code: "4200", systemKey: "DEPOSIT_FORFEITURE_INCOME" };

class RecoveryEvidenceError extends Error {}
class RecoveryConfigurationError extends Error {}

export function requireCase(condition: unknown): asserts condition {
  if (!condition)
    throw new RecoveryEvidenceError("This deal's recovery evidence has changed or could not be verified.");
}

export function refuseRecovery(error: unknown): never {
  if (error instanceof RecoveryConfigurationError) {
    throw new ConvexError<AppErrorData<"RECOVERY_CASE_NOT_CONFIGURED">>({
      code: "RECOVERY_CASE_NOT_CONFIGURED",
      message: "This recovery is unavailable. Nothing has been changed.",
    });
  }
  if (error instanceof RecoveryEvidenceError) {
    throw new ConvexError(error.message);
  }
  console.error("SCRUM-1170 recovery failed", error);
  throw new ConvexError("The recovery could not be completed. No changes were saved.");
}

export async function readCase(ctx: QueryCtx, spec: RecoverySpec, now: number) {
  const majorAmount = fromMinorUnits(spec.amountMinor, RECOVERY_CURRENCY);
  const orgId = ctx.db.normalizeId("organizations", spec.org);
  const appId = ctx.db.normalizeId("financeApplications", spec.app);
  const depositId = ctx.db.normalizeId("deposits", spec.deposit);
  const rootId = ctx.db.normalizeId("commitmentRoots", spec.root);
  requireCase(orgId && appId && depositId && rootId);
  const auth = await requireOwner(ctx, orgId);
  requireCase(auth.role.orgId === orgId && !auth.membership.impersonationGrantId);
  requireRecoveryCutoff(spec.historicalDate, now);

  const [app, deposit, root] = await Promise.all([
    requireOwnedRow(ctx, orgId, "financeApplications", appId),
    requireOwnedRow(ctx, orgId, "deposits", depositId),
    requireOwnedRow(ctx, orgId, "commitmentRoots", rootId),
  ]);
  requireCase(
    app.dealNumber === spec.dealNumber &&
      app.quoteModeAtSubmission === "CASH" &&
      !app.companyId &&
      !app.finalizedSaleId &&
      !app.vehicleHandoverAt &&
      !app.disbursedAt &&
      !app.expectedPaymentRegisteredAt &&
      !app.pendingFirstPaymentEvidenceCorrectionId,
  );
  const [quote, vehicle, customer, org] = await Promise.all([
    requireOwnedRow(ctx, orgId, "quotes", app.quoteId),
    requireOwnedRow(ctx, orgId, "vehicles", app.vehicleId),
    requireOwnedRow(ctx, orgId, "customers", app.customerId),
    ctx.db.get(orgId),
  ]);
  requireCase(
    !customer.isDeleted &&
      org &&
      (org.financialResetGeneration ?? 0) === (org.financialResetCompletedGeneration ?? 0),
  );
  requireCommercialVehicle(vehicle, orgId);
  requireCase(
    !quote.companyId &&
      quote.mode === "CASH" &&
      quote.status === "DRAFT" &&
      quote.vehicleId === app.vehicleId &&
      quote.customerId === app.customerId &&
      !deposit.isDeleted &&
      deposit.usesVehicleHoldRows === false &&
      !deposit.reservationId &&
      deposit.quoteId === quote._id &&
      deposit.vehicleId === vehicle._id &&
      deposit.customerId === app.customerId &&
      deposit.currency === RECOVERY_CURRENCY &&
      deposit.amountMinor === spec.amountMinor &&
      deposit.amount === majorAmount &&
      deposit.method === "CASH" &&
      deposit.releaseCount === 1 &&
      !deposit.refundedAmountMinor &&
      deposit.canonicalPaymentId &&
      root.status === "RELEASED" &&
      root.closedAt === spec.cancelledAt &&
      root.closedReason === "finance application cancelled" &&
      root.headQuoteId === quote._id &&
      root.vehicleId === vehicle._id &&
      root.customerId === app.customerId &&
      root.lineageRootId,
  );

  const paymentId = deposit.canonicalPaymentId;
  const collectionId = ctx.db.normalizeId("collectionPayments", spec.collection);
  requireCase(paymentId === spec.payment && collectionId);
  const postingKey = `deposit_received_${depositId}`;
  const [
    mirror,
    matchingPayments,
    vouchers,
    quoteDeposits,
    events,
    journals,
    pending,
    allocations,
    applied,
    sales,
    costs,
    custody,
  ] = await Promise.all([
    requireOwnedRow(ctx, orgId, "collectionPayments", collectionId),
    ctx.db
      .query("canonicalPayments")
      .withIndex("by_org_idempotency", (q) => q.eq("orgId", orgId).eq("idempotencyKey", postingKey))
      .take(2),
    ctx.db
      .query("paymentVouchers")
      .withIndex("by_deposit", (q) => q.eq("depositId", depositId))
      .take(2),
    ctx.db
      .query("deposits")
      .withIndex("by_quote", (q) => q.eq("quoteId", quote._id))
      .take(2),
    ctx.db
      .query("accountingEvents")
      .withIndex("by_org_source", (q) =>
        q.eq("orgId", orgId).eq("sourceType", "deposits").eq("sourceId", depositId),
      )
      .take(4),
    ctx.db
      .query("journalEntries")
      .withIndex("by_org_source", (q) =>
        q.eq("orgId", orgId).eq("sourceType", "deposits").eq("sourceId", depositId),
      )
      .take(4),
    ctx.db
      .query("pendingAccountingEvents")
      .withIndex("by_org_source", (q) =>
        q.eq("orgId", orgId).eq("sourceType", "deposits").eq("sourceId", depositId),
      )
      .first(),
    ctx.db
      .query("paymentAllocations")
      .withIndex("by_payment", (q) => q.eq("paymentId", paymentId))
      .first(),
    ctx.db
      .query("depositApplications")
      .withIndex("by_deposit", (q) => q.eq("depositId", depositId))
      .first(),
    ctx.db
      .query("sales")
      .withIndex("by_quote", (q) => q.eq("quoteId", quote._id))
      .first(),
    ctx.db
      .query("financeDealFees")
      .withIndex("by_application", (q) => q.eq("applicationId", appId))
      .first(),
    ctx.db
      .query("financeDealCustody")
      .withIndex("by_application", (q) => q.eq("applicationId", appId))
      .first(),
  ]);
  const voucher = vouchers[0];
  const payment = matchingPayments[0];
  requireCase(
    vouchers.length === 1 &&
      voucher?.orgId === orgId &&
      voucher._id === spec.voucherId &&
      !voucher.isDeleted &&
      voucher.voucherNumber === spec.voucher &&
      voucher.customerId === app.customerId &&
      voucher.currency === RECOVERY_CURRENCY &&
      voucher.amountMinor === spec.amountMinor &&
      voucher.amount === majorAmount &&
      quoteDeposits.length === 1 &&
      quoteDeposits[0]?._id === depositId &&
      !pending &&
      !allocations &&
      !applied &&
      !sales &&
      !costs &&
      !custody,
  );
  requireCase(
    payment?.customerId === app.customerId &&
      payment.status === "SETTLED" &&
      payment.method === "CASH" &&
      payment.direction === "IN" &&
      payment.scale === 3 &&
      payment.amountMinor === spec.amountMinor &&
      payment.currency === RECOVERY_CURRENCY &&
      payment.payerType === "CUSTOMER" &&
      payment.idempotencyKey === postingKey &&
      matchingPayments.length === 1 &&
      matchingPayments[0]?._id === paymentId &&
      payment.receivedAt === deposit.createdAt &&
      deposit.createdAt <= now &&
      mirror.canonicalPaymentId === paymentId &&
      mirror.reference === `Deposit ${depositId}` &&
      mirror.customerId === app.customerId &&
      mirror.vehicleId === vehicle._id &&
      mirror.direction === "IN" &&
      mirror.method === "CASH" &&
      mirror.status === "POSTED" &&
      mirror.amount === majorAmount &&
      !payment.reversalPaymentId &&
      !payment.originalPaymentId,
  );
  const received = events.find((event) => event.eventType === "DEPOSIT_RECEIVED");
  const forfeited = events.find((event) => event.eventType === "DEPOSIT_FORFEITED");
  const reversal = events.find((event) => event.eventType === "JOURNAL_REVERSAL");
  const matchesPayload = (payload: unknown) =>
    typeof payload === "object" &&
    payload !== null &&
    "amountMinor" in payload &&
    payload.amountMinor === spec.amountMinor &&
    "customerId" in payload &&
    payload.customerId === app.customerId &&
    "depositId" in payload &&
    payload.depositId === depositId &&
    "currency" in payload &&
    payload.currency === RECOVERY_CURRENCY;
  requireCase(
    received &&
      forfeited &&
      events.length === (reversal ? 3 : 2) &&
      journals.length === events.length &&
      events.every((event) =>
        journals.some(
          (journal) => journal._id === event.journalEntryId && journal.accountingEventId === event._id,
        ),
      ) &&
      !received.reversedByEventId &&
      !received.reversalOfEventId &&
      received.idempotencyKey === postingKey &&
      received.occurredAt === deposit.createdAt &&
      matchesPayload(received.payload) &&
      forfeited.idempotencyKey === `deposit_forfeited_${depositId}` &&
      matchesPayload(forfeited.payload) &&
      !forfeited.reversalOfEventId &&
      (!payment.accountingEventId || payment.accountingEventId === received._id),
  );
  const receiptJournal = await requireRecoveryJournal(ctx, orgId, received, {
    type: "DEPOSIT_RECEIVED",
    status: "POSTED",
    number: spec.receiptJournal,
    amountMinor: spec.amountMinor,
    customerId: app.customerId,
    vehicleId: vehicle._id,
    debit: CASH,
    credit: LIABILITY,
  });
  const forfeitureJournal = await requireRecoveryJournal(ctx, orgId, forfeited, {
    type: "DEPOSIT_FORFEITED",
    status: reversal ? "REVERSED" : "POSTED",
    number: spec.forfeitureJournal,
    amountMinor: spec.amountMinor,
    customerId: app.customerId,
    vehicleId: vehicle._id,
    debit: LIABILITY,
    credit: INCOME,
  });
  requireCase(
    receiptJournal.category === "SYSTEM" &&
      forfeitureJournal.category === "SYSTEM" &&
      !receiptJournal.reversedByJournalEntryId &&
      !receiptJournal.reversalOfJournalEntryId &&
      !forfeitureJournal.reversalOfJournalEntryId,
  );
  const decision = await requireDecisionContext(ctx, beginUserRun(auth.user._id, now), orgId);
  return {
    orgId,
    auth,
    app,
    deposit,
    root,
    voucher,
    payment,
    vehicle,
    forfeited,
    forfeitureJournal,
    reversal,
    decision,
    spec,
  };
}

export type RecoveryCase = Awaited<ReturnType<typeof readCase>>;

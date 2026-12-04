// NON-PILOT-CERTIFYING: turns the balance switch off and the opening bank-refund containment off through vi.mock to exercise the doors; every other switch keeps its shipped value.
/**
 * SCRUM-968 flip blocker 3: the doors that could change the terms of a handed-over cash deal under a live APPROVED balance approval
 * were not all proven locked. Each door below is either routed through `assertCashBalanceTermsNotLocked` (refusal test) or proven unable to
 * change an input of `cashCompletionTerms` (trace test). Every refusal leaves finalize reachable.
 *
 *  cancelOpeningRefundReservation   un-reserves an opening deposit, so it re-enters the applied deposits       -> LOCKED
 *  recordBankReturn                 a returned bank refund turns REFUNDED back into HELD, same effect          -> LOCKED
 *  openingBalanceMaintenance void   deletes the opening deposit rows of the customer                           -> LOCKED
 *  recoverOpeningRefundCustody      rewrites the reservation key and holder only; the deposit stays reserved   -> cannot change terms
 *  deliveredDealIdentityCorrection  clears vehicleHandoverAt, but only for a finance-company deal             -> already refuses a cash deal
 *
 * Money literals are minor units (JOD, 3 decimals). Evidence boundary: convex-test (serialized; proves rules, not OCC).
 */
import { beforeEach, describe, expect, test, vi } from "vitest";
import { seedCashApplicationDeal, type SeededCashApplicationDeal } from "../test-utils/cashApplicationDealFixture";
import { refusalDataOf } from "../test-utils/financedDealFixture";
import { api } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { openingRefundTransferPaymentKey, OPENING_DEPOSIT_REFUND_SOURCE } from "./utils/openingDepositRefundPosting";
import { economicsStamp } from "./utils/financingEconomics";

const pilot = vi.hoisted(() => ({ balanceDisabled: false }));
vi.mock("./utils/saleDebtContainment", async (importOriginal) =>
  (await import("../test-utils/pilotSwitchMock")).saleDebtSwitchModule(await importOriginal(), pilot));
vi.mock("./utils/pilotSwitches", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./utils/pilotSwitches")>()),
  OPENING_REFUND_BANK_PILOT_DISABLED: false,
}));
vi.mock("./rateLimit", () => ({
  rateLimiter: { limit: vi.fn().mockResolvedValue({ ok: true }), check: vi.fn().mockResolvedValue({ ok: true, retryAfter: 0 }) },
  checkTenantWriteLimit: vi.fn().mockResolvedValue({ ok: true, retryAfter: 0 }),
}));

const MODULES = import.meta.glob("./**/*.*s");
const DAY = 86_400_000;
const BLOCKED = "CASH_TERMS_LOCKED_AFTER_HANDOVER";
let counter = 0;
const key = () => `k968h-${++counter}`;

beforeEach(() => { pilot.balanceDisabled = false; });

const codeOf = async (p: Promise<unknown>) => (await refusalDataOf(p))?.code;
const request = (s: SeededCashApplicationDeal) =>
  s.salesperson.as.mutation(api.cashSaleBalanceApprovals.requestBalanceApproval, {
    orgId: s.orgId, applicationId: s.applicationId, reason: "Customer pays the balance on delivery", idempotencyKey: key(),
  });
const decide = (s: SeededCashApplicationDeal, approvalId: Id<"cashSaleBalanceApprovals">) =>
  s.approver.as.mutation(api.cashSaleBalanceApprovals.decideBalanceApproval, { orgId: s.orgId, approvalId, status: "APPROVED", idempotencyKey: key() });
const handover = async (s: SeededCashApplicationDeal) => {
  const stamp = await s.owner.as.query(api.applications.handoverStamp, { orgId: s.orgId, applicationId: s.applicationId });
  return s.salesperson.as.mutation(api.applications.registerVehicleHandover, {
    orgId: s.orgId, applicationId: s.applicationId, economicsStamp: stamp ?? undefined,
  });
};
const finalize = (s: SeededCashApplicationDeal) =>
  s.owner.as.mutation(api.applications.finalizeDeal, { orgId: s.orgId, applicationId: s.applicationId, idempotencyKey: key() });
async function declareNoCosts(s: SeededCashApplicationDeal) {
  const args = { orgId: s.orgId, applicationId: s.applicationId };
  const expectedVersion = await s.salesperson.as.mutation(api.cashDealCloseout.declareNoCosts, args);
  await s.approver.as.mutation(api.cashDealCloseout.confirmNoCosts, { ...args, expectedVersion });
}
const approvalStatus = (s: SeededCashApplicationDeal, id: Id<"cashSaleBalanceApprovals">) => s.t.run(async (ctx) => (await ctx.db.get(id))?.status);

/** A customer opening reservation that is reserved for refund before the approval, so the approved terms exclude it. */
async function reservedOpeningDeposit(s: SeededCashApplicationDeal, reservedBy: Id<"users">): Promise<Id<"deposits">> {
  return s.t.run(async (ctx) => {
    const period = (await ctx.db.query("accountingPeriods").first())!;
    return ctx.db.insert("deposits", {
      orgId: s.orgId, customerId: s.customerId, amount: 1000, amountMinor: 1_000_000, currency: "JOD", status: "HELD",
      holdActive: false, usesVehicleHoldRows: false, origin: "OPENING", openingDepositKind: "RESERVATION",
      openingRefundReservation: { key: "reservation-1", reservedBy, reservedAt: Date.now(), periodId: period._id, method: "CASH" },
      createdBy: s.owner.userId, createdAt: Date.now(),
    });
  });
}

/** A deal with the opening deposit reserved, then a requested and approved balance. */
async function approvedDealWithReservedOpening(tag: string, reservedByOf: (s: SeededCashApplicationDeal) => Id<"users">) {
  const s = await seedCashApplicationDeal(tag, MODULES);
  const openingId = await reservedOpeningDeposit(s, reservedByOf(s));
  await s.t.run((ctx) => ctx.db.patch(s.applicationId, { expectedPaymentDate: Date.now() + 14 * DAY, expectedPaymentMethod: "CASH" }));
  const id = await request(s);
  await decide(s, id);
  return { s, id, openingId };
}

describe("door: cancelOpeningRefundReservation", () => {
  const cancel = (s: SeededCashApplicationDeal, depositId: Id<"deposits">) =>
    s.owner.as.mutation(api.openingDepositRefunds.cancelOpeningRefundReservation, {
      orgId: s.orgId, depositId, reservationKey: "reservation-1", confirmedUnpaid: true, reason: "payout never happened",
    });

  test("after handover the reservation cannot be cancelled (it would add the deposit to the approved terms); nothing is written; finalize closes", async () => {
    const { s, id, openingId } = await approvedDealWithReservedOpening("d_cancel", (x) => x.owner.userId);
    await handover(s);
    await declareNoCosts(s);
    const before = await s.t.run((ctx) => ctx.db.get(openingId));
    expect(await codeOf(cancel(s, openingId))).toBe(BLOCKED);
    expect(await s.t.run((ctx) => ctx.db.get(openingId))).toEqual(before);
    await finalize(s);
    expect(await approvalStatus(s, id)).toBe("CONSUMED");
  });

  test("before handover the same cancellation is allowed (the lock begins at handover)", async () => {
    const { s, openingId } = await approvedDealWithReservedOpening("d_cancel_before", (x) => x.owner.userId);
    await cancel(s, openingId);
    expect((await s.t.run((ctx) => ctx.db.get(openingId)))?.openingRefundReservation).toBeUndefined();
  });
});

describe("door: recordBankReturn", () => {
  const REF = "Transfer/H968";
  /** Raw rows that satisfy everything recordBankReturn reads before it reaches its first write. */
  async function refundedByBank(s: SeededCashApplicationDeal) {
    return s.t.run(async (ctx) => {
      const now = Date.now();
      const bankAccountId = await ctx.db.insert("bankAccounts", {
        orgId: s.orgId, name: "Refund bank", currency: "JOD", openingBalanceMinor: 0, openingBalanceDate: now, isActive: true,
        isReconciliationTarget: true, createdBy: s.owner.userId, createdAt: now, updatedAt: now,
      });
      const depositId = await ctx.db.insert("deposits", {
        orgId: s.orgId, customerId: s.customerId, amount: 1000, amountMinor: 1_000_000, currency: "JOD", status: "REFUNDED",
        holdActive: false, usesVehicleHoldRows: false, origin: "OPENING", openingDepositKind: "RESERVATION",
        releasedAmountMinor: 1_000_000, refundedAmountMinor: 1_000_000, releaseCount: 1, createdBy: s.owner.userId, createdAt: now,
      });
      const eventId = await ctx.db.insert("accountingEvents", {
        orgId: s.orgId, eventType: "DEPOSIT_REFUNDED", sourceType: OPENING_DEPOSIT_REFUND_SOURCE, sourceId: String(depositId), eventVersion: 1,
        idempotencyKey: `refund-${depositId}`, occurredAt: now, accountingDate: now, currency: "JOD", payload: { bankAccountId, payoutReference: REF },
        status: "POSTED", createdBy: s.owner.userId, createdAt: now,
      });
      await ctx.db.insert("canonicalPayments", {
        orgId: s.orgId, direction: "OUT", payerType: "CUSTOMER", customerId: s.customerId, method: "BANK_TRANSFER", amountMinor: 1_000_000,
        currency: "JOD", scale: 3, status: "SETTLED", externalReference: REF, idempotencyKey: openingRefundTransferPaymentKey(bankAccountId, REF),
        accountingEventId: eventId, createdBy: s.owner.userId, createdAt: now,
      });
      const statementLineId = await ctx.db.insert("bankStatementLines", {
        orgId: s.orgId, bankAccountId, importBatchId: "batch-1", statementDate: now - 1000, description: `Returned ${REF}. Bank credit Return/968.`,
        amountMinor: 1_000_000, status: "UNMATCHED", createdAt: now, createdBy: s.approver.userId,
      });
      return { depositId, statementLineId };
    });
  }
  const bankReturn = (s: SeededCashApplicationDeal, statementLineId: Id<"bankStatementLines">) =>
    s.owner.as.mutation(api.openingRefundReturns.recordBankReturn, {
      orgId: s.orgId, statementLineId, originalRefundReference: REF, bankReturnReference: "Return/968",
      confirmedIndependentBankEvidence: true, bankEvidenceReference: "BANK-VAULT-968", idempotencyKey: key(),
    });

  test("after handover a returned bank refund cannot put the deposit back to HELD (it would change the approved terms); nothing is written; finalize closes", async () => {
    const { s, id } = await approvedDealWithReservedOpening("d_return", (x) => x.owner.userId);
    const { depositId, statementLineId } = await refundedByBank(s);
    await handover(s);
    await declareNoCosts(s);
    const before = await s.t.run(async (ctx) => ({
      deposit: await ctx.db.get(depositId), statement: await ctx.db.get(statementLineId), journals: (await ctx.db.query("journalEntries").collect()).length,
    }));
    expect(await refusalDataOf(bankReturn(s, statementLineId))).toMatchObject({ code: BLOCKED });
    expect(await s.t.run(async (ctx) => ({
      deposit: await ctx.db.get(depositId), statement: await ctx.db.get(statementLineId), journals: (await ctx.db.query("journalEntries").collect()).length,
    }))).toEqual(before);
    await finalize(s);
    expect(await approvalStatus(s, id)).toBe("CONSUMED");
  });

  test("before handover the lock does not fire (the same call fails on its own later checks, not on the lock)", async () => {
    const { s } = await approvedDealWithReservedOpening("d_return_before", (x) => x.owner.userId);
    const { statementLineId } = await refundedByBank(s);
    expect(await codeOf(bankReturn(s, statementLineId))).not.toBe(BLOCKED);
  });
});

describe("door: opening balance void", () => {
  /** A POSTED opening draft whose allocation row names the customer's deposit. Only the fields the void reads first are real. */
  async function openingDraftForCustomer(s: SeededCashApplicationDeal) {
    return s.t.run(async (ctx) => {
      const account = (await ctx.db.query("chartOfAccounts").first())!;
      return ctx.db.insert("openingBalanceDrafts", {
        orgId: s.orgId, status: "POSTED", lines: [], asOfDate: Date.now(), createdBy: s.owner.userId, createdAt: Date.now(), currency: "JOD",
        allocations: [{
          kind: "CUSTOMER_DEPOSIT", rowKey: "row-1", accountId: account._id, amountMinor: 1_000_000, customerId: s.customerId,
          depositKind: "RESERVATION", title: "Opening reservation",
        }],
      });
    });
  }
  const requestVoid = (s: SeededCashApplicationDeal, draftId: Id<"openingBalanceDrafts">) =>
    s.owner.as.mutation(api.openingBalanceMaintenance.requestVoid, { orgId: s.orgId, draftId, reason: "posted in error" });

  test("after handover the opening of a customer with a live approval cannot be voided (it would delete the deposits the terms were fingerprinted on); nothing is written", async () => {
    const { s, id } = await approvedDealWithReservedOpening("d_void", (x) => x.owner.userId);
    const draftId = await openingDraftForCustomer(s);
    await handover(s);
    await declareNoCosts(s);
    const before = await s.t.run((ctx) => ctx.db.get(draftId));
    expect(await codeOf(requestVoid(s, draftId))).toBe(BLOCKED);
    expect(await s.t.run((ctx) => ctx.db.get(draftId))).toEqual(before);
    await finalize(s);
    expect(await approvalStatus(s, id)).toBe("CONSUMED");
  });

  test("before handover the lock does not fire (the void fails on its own later checks, not on the lock)", async () => {
    const { s } = await approvedDealWithReservedOpening("d_void_before", (x) => x.owner.userId);
    const draftId = await openingDraftForCustomer(s);
    expect(await codeOf(requestVoid(s, draftId))).not.toBe(BLOCKED);
  });
});

describe("door: recoverOpeningRefundCustody cannot change the terms (trace test)", () => {
  test("after handover custody moves to the owner, the deposit stays reserved, the approval is untouched and finalize closes", async () => {
    // The reserving approver is the salesperson, whose role holds no refund authority, so custody is recoverable.
    const { s, id, openingId } = await approvedDealWithReservedOpening("d_custody", (x) => x.salesperson.userId);
    await handover(s);
    await declareNoCosts(s);
    const approvalBefore = await s.t.run((ctx) => ctx.db.get(id));
    await s.owner.as.mutation(api.openingRefundCustody.recoverOpeningRefundCustody, {
      orgId: s.orgId, depositId: openingId, expectedReservationKey: "reservation-1", idempotencyKey: "reservation-2",
      confirmedPaymentControlTransferred: true, reason: "the reserving approver left",
    });
    const moved = await s.t.run((ctx) => ctx.db.get(openingId));
    expect(moved).toMatchObject({ status: "HELD", amountMinor: 1_000_000, openingRefundReservation: { key: "reservation-2", reservedBy: s.owner.userId } });
    expect(await s.t.run((ctx) => ctx.db.get(id))).toEqual(approvalBefore);
    await finalize(s);
    expect(await approvalStatus(s, id)).toBe("CONSUMED");
  });
});

describe("door: deliveredDealIdentityCorrection already refuses a handed-over cash deal", () => {
  test("a cash application with a live approval cannot request the correction that clears vehicleHandoverAt; nothing is written", async () => {
    const { s, id } = await approvedDealWithReservedOpening("d_identity", (x) => x.owner.userId);
    await handover(s);
    const app = (await s.t.run((ctx) => ctx.db.get(s.applicationId)))!;
    expect(app.vehicleHandoverAt).toBeDefined();
    const before = await s.t.run(async (ctx) => ({
      app: await ctx.db.get(s.applicationId), corrections: await ctx.db.query("deliveredDealIdentityCorrections").collect(),
    }));
    const attempt = s.owner.as.mutation(api.deliveredDealIdentityCorrections.request, {
      orgId: s.orgId, applicationId: s.applicationId, replacementQuoteId: s.quoteId, expectedHandoverAt: app.vehicleHandoverAt!,
      expectedEconomicsStamp: economicsStamp(app), reason: "wrong buyer", idempotencyKey: key(),
    });
    expect((await refusalDataOf(attempt))?.message).toMatch(/Review the delivered deal before requesting this correction/);
    expect(await s.t.run(async (ctx) => ({
      app: await ctx.db.get(s.applicationId), corrections: await ctx.db.query("deliveredDealIdentityCorrections").collect(),
    }))).toEqual(before);
    expect(await approvalStatus(s, id)).toBe("APPROVED");
  });
});

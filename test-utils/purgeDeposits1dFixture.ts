import type { Doc, Id } from "../convex/_generated/dataModel";
import { cloneEntry, dealEvents, openOctober, reverseDeal } from "./purgePreview";
import { OCT_20, type World } from "./scrum987Fixture";

/**
 * Shared world builders of the SCRUM-1023 phase 1d tests: a fully REFUNDED deposit root of the first deal's customer
 * (receipt and refund events with journals, one SETTLED IN and one SETTLED OUT canonical payment), plus builders for the
 * trace rows (voucher, confirmed request, collection payment) and legacy `transactions` rows that belong to it.
 * `seedWorld` is passed in because the module glob it needs must be taken from the calling test file's own directory.
 */
export interface DepositWorld {
  w: World;
  depositId: Id<"deposits">;
  customerId: Id<"customers">;
  vehicleId: Id<"vehicles">;
  quoteId: Id<"quotes"> | undefined;
  receipt: { eventId: Id<"accountingEvents">; journalId: Id<"journalEntries"> };
  refund: { eventId: Id<"accountingEvents">; journalId: Id<"journalEntries"> };
  inPaymentId: Id<"canonicalPayments">;
  outPaymentId: Id<"canonicalPayments">;
}

export const DEPOSIT_MINOR = 50_000;

export function makeDepositFixture(seedWorld: (suffix: string) => Promise<World>) {
  /** Deal 0 fully reversed (so a refusal comes from the one fact a test adds), one REFUNDED deposit with its ledger and payments. */
  async function world(suffix: string, depositExtra: Partial<Doc<"deposits">> = {}): Promise<DepositWorld> {
    const w = await seedWorld(suffix);
    await reverseDeal(w, 0);
    await openOctober(w);
    const app = (await w.t.run((ctx) => ctx.db.get(w.targets[0].applicationId as Id<"financeApplications">)))!;
    const depositId = await w.t.run((ctx) => ctx.db.insert("deposits", {
      orgId: w.orgId, customerId: app.customerId, vehicleId: app.vehicleId, quoteId: app.quoteId, amount: 50, amountMinor: DEPOSIT_MINOR, currency: "JOD",
      status: "REFUNDED", holdActive: false, refundedAmountMinor: DEPOSIT_MINOR, releasedAmountMinor: DEPOSIT_MINOR, releaseCount: 1, createdBy: w.actorId, createdAt: 1,
      ...depositExtra,
    }));
    const source = (await dealEvents(w, 1))[0];
    const receipt = await cloneEntry(w, source._id, `dep-receipt-${suffix}`, false, { depositId, amountMinor: DEPOSIT_MINOR }, "DEPOSIT_RECEIVED");
    const refund = await cloneEntry(w, source._id, `dep-refund-${suffix}`, true, { depositId, amountMinor: DEPOSIT_MINOR }, "DEPOSIT_REFUNDED");
    // The writers' real shape (depositRecording.ts, depositHelpers.ts via createCanonicalPayment): NO accountingEventId on a deposit
    // payment, a `deposit_received_<id>` / `deposit_refund_<id>` key and an `externalReference` that names the deposit.
    // A test that needs the ledger link passes `accountingEventId` in `extra`.
    const payment = (direction: "IN" | "OUT", extra: Partial<Doc<"canonicalPayments">> = {}) =>
      w.t.run((ctx) => ctx.db.insert("canonicalPayments", {
        orgId: w.orgId, direction, payerType: "CUSTOMER", customerId: app.customerId, method: "CASH", amountMinor: DEPOSIT_MINOR, currency: "JOD", scale: 3, status: "SETTLED",
        idempotencyKey: direction === "IN" ? `deposit_received_${depositId}` : `deposit_refund_${depositId}`,
        externalReference: direction === "IN" ? `Deposit ${depositId}` : `Deposit refund ${depositId}`,
        receivedAt: 1, createdBy: w.actorId, createdAt: 1, ...extra,
      } as never));
    const inPaymentId = await payment("IN");
    const outPaymentId = await payment("OUT");
    await w.t.run((ctx) => ctx.db.patch(depositId, { canonicalPaymentId: inPaymentId }));
    return { w, depositId, customerId: app.customerId, vehicleId: app.vehicleId, quoteId: app.quoteId, receipt, refund, inPaymentId, outPaymentId };
  }

  const voucher = (d: DepositWorld, extra: Record<string, unknown> = {}): Promise<Id<"paymentVouchers">> =>
    d.w.t.run((ctx) => ctx.db.insert("paymentVouchers", {
      orgId: d.w.orgId, depositId: d.depositId, voucherNumber: "RV-2026-000123", customerId: d.customerId, customerNameSnapshot: "Customer",
      descriptionAr: "عربون", amount: 50, amountMinor: DEPOSIT_MINOR, currency: "JOD", issuedAt: 1, issuedBy: d.w.actorId, ...extra,
    } as never));

  const request = (d: DepositWorld, extra: Record<string, unknown> = {}): Promise<Id<"depositRequests">> =>
    d.w.t.run((ctx) => ctx.db.insert("depositRequests", {
      orgId: d.w.orgId, quoteId: d.quoteId, customerId: d.customerId, vehicleId: d.vehicleId, amount: 50, amountMinor: DEPOSIT_MINOR, currency: "JOD",
      status: "CONFIRMED", requestedBy: d.w.actorId, requestedAt: 1, idempotencyKey: `req-${d.depositId}`, resolvedBy: d.w.actorId, resolvedAt: 2,
      confirmedDepositId: d.depositId, ...extra,
    } as never));

  const collection = (d: DepositWorld, extra: Record<string, unknown> = {}): Promise<Id<"collectionPayments">> =>
    d.w.t.run((ctx) => ctx.db.insert("collectionPayments", {
      orgId: d.w.orgId, customerId: d.customerId, canonicalPaymentId: d.inPaymentId, direction: "IN", method: "CASH", amount: 50, paymentDate: 1, paymentDateKind: "instant", status: "POSTED", idempotencyKey: `col-${d.depositId}`,
      reference: `Deposit ${d.depositId}`, cashierId: d.w.actorId, createdAt: 1, ...extra,
    } as never));

  /** A legacy cashflow row of the deposit, dated inside October (an OPEN period in these worlds). */
  const txn = (d: DepositWorld, type: "IN" | "OUT", amount: number, extra: Record<string, unknown> = {}): Promise<Id<"transactions">> =>
    d.w.t.run((ctx) => ctx.db.insert("transactions", {
      orgId: d.w.orgId, type, amount, date: OCT_20, category: "DEPOSIT", description: "legacy deposit", depositId: d.depositId, isDeleted: true,
      // writers: the IN receipt is `excludedFromRevenue: true`; the OUT refund row carries no such flag (depositRecording.ts, depositHelpers.ts)
      ...(type === "IN" ? { excludedFromRevenue: true } : {}), idempotencyKey: `txn-${type}-${d.depositId}`, ...extra,
    } as never));

  /** A real row of the table a trace row's id field points at (the row is kept: only the field's rule is under test). */
  async function foreign(d: DepositWorld, field: "receivableId" | "reconciliationId" | "saleId" | "chequeId" | "bankAccountId"): Promise<string> {
    const { w, customerId, vehicleId } = d;
    return await w.t.run(async (ctx) => {
      if (field === "receivableId") {
        return await ctx.db.insert("receivables", { orgId: w.orgId, customerId, sourceType: "OTHER", title: "t", originalAmount: 1, outstandingAmount: 1, dueDate: 1, status: "OPEN", createdBy: w.actorId, createdAt: 1, updatedAt: 1 } as never);
      }
      if (field === "reconciliationId") {
        return await ctx.db.insert("cashierReconciliations", {
          orgId: w.orgId, cashierId: w.actorId, businessDate: 1, expectedCash: 0, countedCash: 0, difference: 0, status: "OPEN", createdAt: 1, updatedAt: 1,
        } as never);
      }
      if (field === "saleId") {
        return await ctx.db.insert("sales", { orgId: w.orgId, vehicleId, customerId, salespersonId: w.actorId, salePrice: 1, saleDate: 1, status: "COMPLETED" } as never);
      }
      if (field === "chequeId") {
        return await ctx.db.insert("postDatedCheques", { orgId: w.orgId, customerId, bank: "b", chequeNumber: "1", chequeDate: 1, amount: 1, status: "HELD", createdBy: w.actorId, createdAt: 1, updatedAt: 1 } as never);
      }
      return await ctx.db.insert("bankAccounts", {
        orgId: w.orgId, name: "b", currency: "JOD", openingBalanceMinor: 0, openingBalanceDate: 1, isActive: true, isReconciliationTarget: false, createdBy: w.actorId, createdAt: 1, updatedAt: 1,
      } as never);
    });
  }

  return { world, voucher, request, collection, txn, foreign };
}

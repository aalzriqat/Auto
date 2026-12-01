import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { seedWorld as seedWorldWith, OCT_20 } from "../test-utils/scrum987Fixture";
import { makeDepositFixture, DEPOSIT_MINOR, type DepositWorld } from "../test-utils/purgeDeposits1dFixture";
import { cloneEntry, dealEvents, preview, type Manifest } from "../test-utils/purgePreview";
import type { Id } from "./_generated/dataModel";

/**
 * SCRUM-1023 Phase 1d, REVIEW ROUND 3, mutation pass: the ownership allow-list from every side. Each test pins one clause of
 * `purgePaymentOwnership.ts` or of the transaction ownership in `purgeLegacyProofs.ts` (the mutant it kills is named in the title). Read-only.
 */

const MODULES = import.meta.glob("./**/*.*s");
const seedWorld = (suffix: string) => seedWorldWith(MODULES, suffix, {});
const { world } = makeDepositFixture(seedWorld);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(OCT_20));
});
afterEach(() => { vi.useRealTimers(); });

interface Roots { depositIds?: string[]; saleIds?: string[]; expenseIds?: string[]; applicationIds?: string[] }
const runWith = (d: DepositWorld, live: string[], roots: Roots): Promise<Manifest> => preview(d.w, roots, [], live, [], { approvedTraceIds: [], protectedIds: [] });
const run = (d: DepositWorld, live: string[], more: Roots = {}): Promise<Manifest> => runWith(d, live, { depositIds: [d.depositId], ...more });
const base = (d: DepositWorld): string[] => [d.inPaymentId, d.outPaymentId];
const tableCodes = (m: Manifest, table: string): string[] => m.refusals.filter((r) => r.table === table).map((r) => r.code);
const paymentRefused = (m: Manifest): boolean => tableCodes(m, "canonicalPayments").includes("DEPOSIT_TRACE_PROOF");
const txnRefused = (m: Manifest): boolean => tableCodes(m, "transactions").includes("DEPOSIT_TRACE_PROOF");
const joinedIn = (m: Manifest, table: string, id: string): boolean => (m.idsByTable[table] ?? []).includes(id);

const otherCustomer = async (d: DepositWorld): Promise<Id<"customers">> =>
  (await d.w.t.run((ctx) => ctx.db.get(d.w.targets[1].applicationId as Id<"financeApplications">)))!.customerId;

const insertDeposit = (d: DepositWorld, over: Record<string, unknown> = {}): Promise<Id<"deposits">> => d.w.t.run((ctx) => ctx.db.insert("deposits", {
  orgId: d.w.orgId, customerId: d.customerId, vehicleId: d.vehicleId, amount: 50, amountMinor: DEPOSIT_MINOR, currency: "JOD", status: "REFUNDED", holdActive: false, createdBy: d.w.actorId, createdAt: 1, ...over,
} as never));
const insertHold = (d: DepositWorld, depositId: Id<"deposits">): Promise<Id<"depositVehicleHolds">> => d.w.t.run((ctx) => ctx.db.insert("depositVehicleHolds", {
  orgId: d.w.orgId, depositId, vehicleId: d.vehicleId, active: false, createdAt: 1, allocatedAmountMinor: 0, allocationStatus: "RESOLVED", resolutionTreatment: "REFUND_TO_CUSTOMER",
} as never));
const insertPayment = (d: DepositWorld, key: string, over: Record<string, unknown> = {}): Promise<Id<"canonicalPayments">> => d.w.t.run((ctx) => ctx.db.insert("canonicalPayments", {
  orgId: d.w.orgId, direction: "OUT", payerType: "CUSTOMER", customerId: d.customerId, method: "CASH", amountMinor: 1_000, currency: "JOD", scale: 3, status: "SETTLED",
  idempotencyKey: key, externalReference: `Deposit refund ${d.depositId}`, receivedAt: 1, createdBy: d.w.actorId, createdAt: 1, ...over,
} as never));
/** The deposit's own OUT is lowered so a 1 000 minor owned extra OUT balances the amount: the ONLY refusal left can be the extra payment's ownership. */
const balanceOut = (d: DepositWorld): Promise<unknown> => d.w.t.run((ctx) => ctx.db.patch(d.outPaymentId, { amountMinor: DEPOSIT_MINOR - 1_000 }));
/** A second PURGED deposit (same customer) with its own refund event, which names it by `sourceId` and `payload.depositId`. */
async function secondDeposit(d: DepositWorld, key: string): Promise<{ depositId: Id<"deposits">; eventId: Id<"accountingEvents"> }> {
  const depositId = await insertDeposit(d);
  const source = (await dealEvents(d.w, 1))[0];
  const { eventId } = await cloneEntry(d.w, source._id, `second-${key}`, true, { depositId, amountMinor: DEPOSIT_MINOR }, "DEPOSIT_REFUNDED");
  await d.w.t.run((ctx) => ctx.db.patch(eventId, { sourceId: depositId }));
  return { depositId, eventId };
}

describe("payments: one root, and only one, claims a purged payment", () => {
  test("O1: a payment claimed by deposit A (reference) and deposit B (event) is ambiguous and refuses", async () => {
    const d = await world("b3b-o1");
    const second = await secondDeposit(d, "o1");
    await d.w.t.run((ctx) => ctx.db.patch(d.outPaymentId, { accountingEventId: second.eventId }));
    const m = await run(d, base(d), { depositIds: [d.depositId, second.depositId] });
    expect(paymentRefused(m)).toBe(true);
  });

  test("O17: a payment owned by A that also NAMES the other purged deposit B in another field refuses", async () => {
    const d = await world("b3b-o17");
    const second = await secondDeposit(d, "o17");
    await d.w.t.run((ctx) => ctx.db.patch(d.outPaymentId, { providerTransactionId: second.depositId }));
    const m = await run(d, base(d), { depositIds: [d.depositId, second.depositId] });
    expect(paymentRefused(m)).toBe(true);
  });

  test("O5: the deposit's own canonicalPaymentId is a binding by itself (plain reference)", async () => {
    const d = await world("b3b-o5");
    await d.w.t.run((ctx) => ctx.db.patch(d.inPaymentId, { externalReference: "plain receipt" }));
    const m = await run(d, base(d));
    expect(paymentRefused(m)).toBe(false);
    expect(m.ok).toBe(true);
  });

  test("O15: an event whose only link to the deposit is `sourceId` (no payload id) binds the payment", async () => {
    const d = await world("b3b-o15");
    await d.w.t.run((ctx) => ctx.db.patch(d.outPaymentId, { externalReference: "plain refund", accountingEventId: d.refund.eventId }));
    await d.w.t.run((ctx) => ctx.db.patch(d.refund.eventId, { sourceId: d.depositId, payload: {} }));
    const m = await run(d, base(d));
    expect(paymentRefused(m)).toBe(false);
  });

  test("O22: `Deposit slice refund <unknown id>` is NOT a binding (the hold must resolve to the deposit), even when the sum balances", async () => {
    const d = await world("b3b-o22");
    await balanceOut(d);
    const extra = await insertPayment(d, "b3b-o22-extra", { externalReference: "Deposit slice refund notarealholdid12345", originalPaymentId: d.outPaymentId });
    const m = await run(d, [...base(d), extra]);
    expect(paymentRefused(m)).toBe(true);
  });

  test("O3: a slice refund whose hold belongs to the purged deposit is owned (control)", async () => {
    const d = await world("b3b-o3");
    await balanceOut(d);
    const h = await insertHold(d, d.depositId);
    const extra = await insertPayment(d, `deposit_slice_refund_${h}`, { externalReference: `Deposit slice refund ${h}` });
    const m = await run(d, [...base(d), extra]);
    expect(joinedIn(m, "canonicalPayments", extra)).toBe(true);
    expect(paymentRefused(m)).toBe(false);
  });
});

describe("payments: what an owned payment may carry", () => {
  const owned = async (d: DepositWorld, key: string, over: Record<string, unknown>): Promise<Id<"canonicalPayments">> => {
    await balanceOut(d);
    return await insertPayment(d, key, { originalPaymentId: d.outPaymentId, ...over });
  };

  test("O8: an original link to a payment id that no longer resolves is not inside the purge and refuses", async () => {
    const d = await world("b3b-o8");
    const gone = await insertPayment(d, "b3b-o8-gone");
    await d.w.t.run((ctx) => ctx.db.delete(gone));
    const extra = await owned(d, "b3b-o8-extra", { reversalPaymentId: gone });
    const m = await run(d, [...base(d), extra]);
    expect(paymentRefused(m)).toBe(true);
  });

  test("O19: a payment that also names a KEPT payment (originalPaymentId) refuses", async () => {
    const d = await world("b3b-o19");
    const kept = await insertPayment(d, "b3b-o19-kept", { externalReference: "kept", customerId: await otherCustomer(d) });
    const extra = await owned(d, "b3b-o19-extra", { providerTransactionId: kept });
    const m = await run(d, [...base(d), extra]);
    expect(paymentRefused(m)).toBe(true);
  });

  test("O18: a payment owned by the deposit that names a HOLD of a KEPT deposit in another field refuses", async () => {
    const d = await world("b3b-o18");
    const kept = await insertDeposit(d);
    const h = await insertHold(d, kept);
    const extra = await owned(d, "b3b-o18-extra", { providerTransactionId: h });
    const m = await run(d, [...base(d), extra]);
    expect(paymentRefused(m)).toBe(true);
  });

  test("O18: a payment owned by deposit A that names a hold of the other PURGED deposit B refuses (a hold must be its owner's own)", async () => {
    const d = await world("b3b-o18b");
    const second = await secondDeposit(d, "o18b");
    const h = await insertHold(d, second.depositId);
    await d.w.t.run((ctx) => ctx.db.patch(d.outPaymentId, { providerTransactionId: h }));
    const m = await run(d, base(d), { depositIds: [d.depositId, second.depositId] });
    expect(paymentRefused(m)).toBe(true);
  });

  test("O9: a purged event that also names a hold of a KEPT deposit cannot be a payment's event", async () => {
    const d = await world("b3b-o9");
    const kept = await insertDeposit(d);
    const h = await insertHold(d, kept);
    await d.w.t.run((ctx) => ctx.db.patch(d.refund.eventId, { payload: { depositId: d.depositId, amountMinor: DEPOSIT_MINOR, holdId: h } }));
    await d.w.t.run((ctx) => ctx.db.patch(d.outPaymentId, { accountingEventId: d.refund.eventId }));
    const m = await run(d, base(d));
    expect(paymentRefused(m)).toBe(true);
  });

  test("O6: another customer's payment that the deposit's reference claims refuses on its customer alone", async () => {
    const d = await world("b3b-o6");
    const extra = await owned(d, "b3b-o6-extra", { customerId: await otherCustomer(d) });
    const m = await run(d, [...base(d), extra]);
    expect(paymentRefused(m)).toBe(true);
  });
});

describe("payments: finance disbursement (application) and trade-in (sale) roots", () => {
  const app = (d: DepositWorld): string => d.w.targets[0].applicationId as string;
  const disbursement = (d: DepositWorld, key: string, over: Record<string, unknown> = {}): Promise<Id<"canonicalPayments">> => insertPayment(d, key, {
    direction: "IN", payerType: "MANUAL_FINANCE_COMPANY", customerId: undefined, method: "BANK_TRANSFER", status: "VOIDED", externalReference: `Finance disbursement for application ${app(d)}`, ...over,
  });

  test("O11: an OUT payment with the disbursement reference is not the application's (the writer records an IN) and refuses", async () => {
    const d = await world("b3b-o11");
    const extra = await disbursement(d, "b3b-o11-extra", { direction: "OUT" });
    const m = await run(d, [...base(d), extra], { applicationIds: [app(d)] });
    expect(joinedIn(m, "canonicalPayments", extra)).toBe(true);
    expect(paymentRefused(m)).toBe(true);
  });

  const sale = (d: DepositWorld, customerId: Id<"customers">): Promise<Id<"sales">> => d.w.t.run((ctx) => ctx.db.insert("sales", {
    orgId: d.w.orgId, vehicleId: d.vehicleId, customerId, salespersonId: d.w.actorId, salePrice: 1, saleDate: 1, status: "CANCELLED", isDeleted: true,
  } as never));
  const tradeIn = (d: DepositWorld, saleId: string, over: Record<string, unknown> = {}): Promise<Id<"canonicalPayments">> => insertPayment(d, `trade_in_payment_${saleId}`, {
    direction: "IN", method: "TRADE_IN", externalReference: `Trade-in vehicle ${d.vehicleId}`, ...over,
  });

  test("O13: the trade-in payment of a purged sale (`trade_in_payment_<saleId>`) is owned by that sale", async () => {
    const d = await world("b3b-o13");
    const s = await sale(d, d.customerId);
    const extra = await tradeIn(d, s);
    const m = await runWith(d, [extra], { saleIds: [s] });
    expect(joinedIn(m, "canonicalPayments", extra)).toBe(true);
    expect(paymentRefused(m)).toBe(false);
  });

  test("the trade-in payment of ANOTHER customer is not the sale's and refuses", async () => {
    const d = await world("b3b-o13-other");
    const s = await sale(d, d.customerId);
    const extra = await tradeIn(d, s, { customerId: await otherCustomer(d) });
    const m = await runWith(d, [extra], { saleIds: [s] });
    expect(paymentRefused(m)).toBe(true);
  });
});

describe("legacy transactions: the typed binding, the customer and what the row names", () => {
  const txn = (d: DepositWorld, key: string, over: Record<string, unknown>): Promise<Id<"transactions">> => d.w.t.run((ctx) => ctx.db.insert("transactions", {
    orgId: d.w.orgId, type: "IN", amount: 50, date: OCT_20, category: "DEPOSIT", description: "legacy", isDeleted: true, idempotencyKey: key, ...over,
  } as never));
  const sale = (d: DepositWorld, customerId: Id<"customers">): Promise<Id<"sales">> => d.w.t.run((ctx) => ctx.db.insert("sales", {
    orgId: d.w.orgId, vehicleId: d.vehicleId, customerId, salespersonId: d.w.actorId, salePrice: 1, saleDate: 1, status: "CANCELLED", isDeleted: true,
  } as never));

  test("X1: a transaction with NO typed binding that joins by naming a purged payment is unowned and refuses", async () => {
    const d = await world("b3b-x1");
    const t = await txn(d, "b3b-x1", { description: `paid ${d.outPaymentId}` });
    const m = await run(d, base(d));
    expect(joinedIn(m, "transactions", t)).toBe(true);
    expect(txnRefused(m)).toBe(true);
  });

  test("X3/X7: a transaction of the deposit that carries ANOTHER customer refuses", async () => {
    const d = await world("b3b-x3");
    await txn(d, "b3b-x3", { depositId: d.depositId, excludedFromRevenue: true, customerId: await otherCustomer(d) });
    const m = await run(d, base(d));
    expect(txnRefused(m)).toBe(true);
  });

  test("X6: a transaction bound by `saleId` to a purged sale with the sale's customer is owned (control)", async () => {
    const d = await world("b3b-x6");
    const s = await sale(d, d.customerId);
    const t = await txn(d, "b3b-x6", { category: "VEHICLE_SALE", saleId: s, customerId: d.customerId });
    const m = await runWith(d, [], { saleIds: [s] });
    expect(joinedIn(m, "transactions", t)).toBe(true);
    expect(txnRefused(m)).toBe(false);
  });

  test("a sale-bound transaction with ANOTHER customer than the sale refuses", async () => {
    const d = await world("b3b-x6-other");
    const s = await sale(d, d.customerId);
    await txn(d, "b3b-x6o", { category: "VEHICLE_SALE", saleId: s, customerId: await otherCustomer(d) });
    const m = await runWith(d, [], { saleIds: [s] });
    expect(txnRefused(m)).toBe(true);
  });

  test("X5: a transaction bound by `expenseId` to a purged expense (no customer) is owned (control)", async () => {
    const d = await world("b3b-x5");
    const e = await d.w.t.run((ctx) => ctx.db.insert("expenses", { orgId: d.w.orgId, title: "t", amount: 1, date: 1, category: "OTHER", isDeleted: true } as never));
    const t = await txn(d, "b3b-x5", { type: "OUT", category: "EXPENSE", expenseId: e });
    const m = await runWith(d, [], { expenseIds: [e] });
    expect(joinedIn(m, "transactions", t)).toBe(true);
    expect(txnRefused(m)).toBe(false);
  });

  test("X9: a sale-bound transaction that names a hold of the purged deposit refuses (only a deposit's own row may name its hold)", async () => {
    const d = await world("b3b-x9");
    const s = await sale(d, d.customerId);
    const h = await insertHold(d, d.depositId);
    await txn(d, "b3b-x9", { category: "VEHICLE_SALE", saleId: s, customerId: d.customerId, description: `hold ${h}` });
    const m = await runWith(d, base(d), { saleIds: [s], depositIds: [d.depositId] });
    expect(txnRefused(m)).toBe(true);
  });

  test("X11: a deposit transaction that also names a KEPT payment refuses", async () => {
    const d = await world("b3b-x11");
    const kept = await insertPayment(d, "b3b-x11-kept", { externalReference: "kept", customerId: await otherCustomer(d) });
    await txn(d, "b3b-x11", { depositId: d.depositId, excludedFromRevenue: true, description: `see ${kept}` });
    const m = await run(d, base(d));
    expect(txnRefused(m)).toBe(true);
  });
});

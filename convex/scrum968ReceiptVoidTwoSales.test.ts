// NON-PILOT-CERTIFYING: turns the balance and sale-invoice receipt switches off through test-utils/pilotSwitchMock.ts to exercise the dark paths; the customer payout switch keeps its shipped value (on).
/**
 * SCRUM-968 flip blocker 1, Seat 2 finding B1 (c26604): one receipt can settle the invoices of TWO sales (5,000 on sale A, the
 * retained 10,000 on sale B). Voiding it through A reverses every active invoice application of the movement, so it reopens B too.
 * The void must refuse when ANY invoice it reopens has a paid commission, not only the sale the caller named, and the receipt
 * list must judge the same way. Precedent: `assertCommissionNotPaid` / `DEAL_UNWIND_COMMISSION_PAID` (refuse, manual correction).
 *
 * Evidence boundary: convex-test (serialized; proves rules, not OCC).
 */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { activateReceipts, addBalanceSale, fixtureKey, recordReceipt, seedBalanceSale, voidReceipt } from "../test-utils/cashBalanceSaleFixture";
import { refusalDataOf } from "../test-utils/financedDealFixture";
import { api } from "./_generated/api";

const pilot = vi.hoisted(() => ({ balanceDisabled: false, payoutDisabled: true, invoiceDoorsDisabled: false }));
vi.mock("./utils/saleDebtContainment", async (importOriginal) =>
  (await import("../test-utils/pilotSwitchMock")).saleDebtSwitchModule(await importOriginal(), pilot));
vi.mock("./utils/customerCreditPayoutContainment", async (importOriginal) =>
  (await import("../test-utils/pilotSwitchMock")).pilotSwitchModule(await importOriginal(), pilot));
vi.mock("./rateLimit", () => ({
  rateLimiter: { limit: vi.fn().mockResolvedValue({ ok: true }), check: vi.fn().mockResolvedValue({ ok: true, retryAfter: 0 }) },
  checkTenantWriteLimit: vi.fn().mockResolvedValue({ ok: true, retryAfter: 0 }),
}));
beforeEach(() => { pilot.balanceDisabled = false; pilot.invoiceDoorsDisabled = false; });
afterEach(() => { pilot.balanceDisabled = true; pilot.invoiceDoorsDisabled = true; });

const MODULES = import.meta.glob("./**/*.*s");

/** 15,000 received once: 5,000 settles part of A (15,000 invoice), the rest is released and the retained 10,000 settles B (10,000 invoice). */
async function twoSaleReceipt(tag: string) {
  const { s, saleId: saleA } = await seedBalanceSale(tag, MODULES);
  const { saleId: saleB } = await addBalanceSale(s, `${tag}b`, { priceJod: 15_000 });
  const paymentId = await recordReceipt(s, saleA, 15_000);
  const claim = (await s.t.run((ctx) => ctx.db.query("invoiceReceiptApplications").collect()))[0];
  await s.owner.as.mutation(api.collections.activateSaleInvoiceReceipt, {
    orgId: s.orgId, applicationId: claim._id, amountMinor: 5_000_000, idempotencyKey: fixtureKey(),
  });
  const rows = await s.t.run((ctx) => ctx.db.query("invoiceReceiptApplications").collect());
  for (const row of rows) {
    if (row.status === "PENDING") await s.owner.as.mutation(api.collections.releaseSaleInvoiceReceipt, { orgId: s.orgId, saleId: saleA, applicationId: row._id });
  }
  const movementId = (await s.t.run((ctx) => ctx.db.query("receiptMovements").collect()))[0]._id;
  await s.owner.as.mutation(api.collections.reserveSaleInvoiceReceipt, {
    orgId: s.orgId, saleId: saleB, receiptMovementId: movementId, amountMinor: 10_000_000, idempotencyKey: fixtureKey(),
  });
  for (const row of await s.t.run((ctx) => ctx.db.query("invoiceReceiptApplications").collect())) {
    if (row.status === "PENDING") {
      await s.owner.as.mutation(api.collections.activateSaleInvoiceReceipt, {
        orgId: s.orgId, applicationId: row._id, amountMinor: row.amountMinor, idempotencyKey: fixtureKey(),
      });
    }
  }
  return { s, saleA, saleB, paymentId };
}
type Seeded = Awaited<ReturnType<typeof twoSaleReceipt>>["s"];
const snapshot = (s: Seeded) => s.t.run(async (ctx) => ({
  payments: await ctx.db.query("collectionPayments").collect(),
  applications: await ctx.db.query("invoiceReceiptApplications").collect(),
  allocations: await ctx.db.query("paymentAllocations").collect(),
  requests: await ctx.db.query("retainedCreditRefundRequests").collect(),
  journals: (await ctx.db.query("journalEntries").collect()).length,
}));
const voidModeOf = async (s: Seeded, saleId: Parameters<typeof voidReceipt>[1]) =>
  (await s.owner.as.query(api.saleInvoiceReceiptViews.listSaleInvoiceReceipts, { orgId: s.orgId, saleId })).receipts[0]?.voidMode;

describe("SCRUM-968 receipt void reopens every sale the receipt settled (B1)", () => {
  test("the fixture really settles B and leaves A open (the repro's premise)", async () => {
    const { s, saleA, saleB } = await twoSaleReceipt("ts_premise");
    const active = (await snapshot(s)).applications.filter((row) => row.status === "ACTIVE");
    expect(active.map((row) => row.saleId).sort()).toEqual([saleA, saleB].sort());
  });

  test("a paid commission on the OTHER sale blocks the void through A; nothing is written; the list agrees", async () => {
    const { s, saleA, saleB, paymentId } = await twoSaleReceipt("ts_base");
    await s.t.run((ctx) => ctx.db.patch(saleB, { commissionPaidAt: Date.now() }));
    const before = await snapshot(s);
    expect((await refusalDataOf(voidReceipt(s, saleA, paymentId)))?.code).toBe("RECEIPT_VOID_COMMISSION_PAID");
    expect(await snapshot(s)).toEqual(before);
    expect(await voidModeOf(s, saleA)).toBe("NOT_VOIDABLE");
    expect(await voidModeOf(s, saleB)).toBe("NOT_VOIDABLE");
  });

  test("a paid EXTRA commission line on the other sale blocks it the same way", async () => {
    const { s, saleA, saleB, paymentId } = await twoSaleReceipt("ts_line");
    await s.t.run((ctx) => ctx.db.insert("dealCommissionLines", {
      orgId: s.orgId, saleId: saleB, kind: "EXECUTION", employeeId: s.salesperson.userId, amountMinor: 50_000, currency: "JOD",
      createdBy: s.owner.userId, paidAt: Date.now(),
    }));
    const before = await snapshot(s);
    expect((await refusalDataOf(voidReceipt(s, saleA, paymentId)))?.code).toBe("RECEIPT_VOID_COMMISSION_PAID");
    expect(await snapshot(s)).toEqual(before);
    expect(await voidModeOf(s, saleA)).toBe("NOT_VOIDABLE");
  });

  test("a paid commission on the named sale A is still judged (A's invoice is open, so it does not block): control", async () => {
    const { s, saleA, paymentId } = await twoSaleReceipt("ts_named");
    await s.t.run((ctx) => ctx.db.patch(saleA, { commissionPaidAt: Date.now() }));
    await voidReceipt(s, saleA, paymentId);
    expect((await s.t.run((ctx) => ctx.db.get(paymentId)))?.status).toBe("VOIDED");
  });

  test("with no commission paid on either sale the void goes through and holds B's commission again (control)", async () => {
    const { s, saleA, saleB, paymentId } = await twoSaleReceipt("ts_unpaid");
    expect(await voidModeOf(s, saleA)).toBe("MAY_VOID");
    await voidReceipt(s, saleA, paymentId);
    expect((await s.t.run((ctx) => ctx.db.get(paymentId)))?.status).toBe("VOIDED");
    const held = (await s.owner.as.query(api.commissionHolds.listHeldCommissions, { orgId: s.orgId })).held;
    expect(held.map((row: { saleId: string }) => row.saleId)).toContain(saleB);
  });
});
describe("the legacy ledger row is proven unique past 50 same-day rows (sweep)", () => {
  async function settled(tag: string) {
    const { s, saleId } = await seedBalanceSale(tag, MODULES);
    const paymentId = await recordReceipt(s, saleId, 15_000);
    await activateReceipts(s);
    return { s, saleId, paymentId };
  }
  /** Same-day COLLECTION_PAYMENT rows copied from the receipt's own row: `distinct` get another key, `duplicates` keep the receipt's key and amount. */
  const copies = (s: Awaited<ReturnType<typeof settled>>["s"], distinct: number, duplicates: number) => s.t.run(async (ctx) => {
    const row = (await ctx.db.query("transactions").collect()).find((r) => r.category === "COLLECTION_PAYMENT")!;
    const { _id, _creationTime, ...copy } = row;
    for (let i = 0; i < distinct; i++) await ctx.db.insert("transactions", { ...copy, idempotencyKey: `filler-${i}` });
    for (let i = 0; i < duplicates; i++) await ctx.db.insert("transactions", { ...copy });
  });

  test("a second matching row hidden behind 60 other rows still refuses the void (uniqueness is proven over the whole day)", async () => {
    const { s, saleId, paymentId } = await settled("lg_dup");
    await copies(s, 60, 1);
    const before = await snapshot(s);
    expect((await refusalDataOf(voidReceipt(s, saleId, paymentId)))?.code).toBe("RECEIPT_VOID_NOT_ELIGIBLE");
    expect(await snapshot(s)).toEqual(before);
  });

  test("more same-day rows than can be read refuse the void (fail closed), and the list agrees", async () => {
    const { s, saleId, paymentId } = await settled("lg_over");
    await copies(s, 210, 0);
    expect((await refusalDataOf(voidReceipt(s, saleId, paymentId)))?.code).toBe("RECEIPT_VOID_NOT_ELIGIBLE");
    expect(await voidModeOf(s, saleId)).toBe("NOT_VOIDABLE");
  });

  test("control: 60 other same-day rows and no duplicate do not stop the void", async () => {
    const { s, saleId, paymentId } = await settled("lg_ok");
    await copies(s, 60, 0);
    await voidReceipt(s, saleId, paymentId);
    expect((await s.t.run((ctx) => ctx.db.get(paymentId)))?.status).toBe("VOIDED");
  });
});
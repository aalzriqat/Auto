// NON-PILOT-CERTIFYING: turns the sale-invoice receipt door switch off through test-utils/pilotSwitchMock.ts to exercise the dark path; every other switch keeps its shipped value.
/**
 * SCRUM-968 PR 2, Part B: `collections.voidSaleInvoiceReceipt` and the cash-only restriction on the sale-invoice receipt doors.
 *
 * Money literals are minor units (JOD, 3 decimals); `3_000` JOD is `3_000_000` minor. Evidence boundary: convex-test
 * (serialized; proves rules and the ledger arithmetic, not OCC).
 */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { convexTestWithComponents } from "../test-utils/convexTest";
import { refusalDataOf } from "../test-utils/financedDealFixture";
import schema from "./schema";
import { api } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { ALL_PERMISSIONS } from "./utils/permissions";
import { getReceivableOutstandingMinor } from "./subledger";

// The pay-first rule is off here: this suite needs an OPEN cash invoice, the shape the receipt doors serve once the
// balance switch flips (the same opt-out as scrum571s2CashSettlement.test.ts).
// SCRUM-802 legacy-cash-lifecycle opt-out: the pay-first rule is off here so the suite can hold an OPEN cash invoice.
vi.mock("./utils/saleDebtContainment", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./utils/saleDebtContainment")>()),
  CASH_SALE_FULL_PAYMENT_PILOT_REQUIRED: false,
}));
const pilot = vi.hoisted(() => ({ payoutDisabled: true, invoiceDoorsDisabled: false }));
vi.mock("./utils/customerCreditPayoutContainment", async (importOriginal) =>
  (await import("../test-utils/pilotSwitchMock")).pilotSwitchModule(await importOriginal(), pilot));
beforeEach(() => { pilot.invoiceDoorsDisabled = false; });
afterEach(() => { pilot.invoiceDoorsDisabled = true; });
vi.mock("./rateLimit", () => ({
  rateLimiter: { limit: vi.fn().mockResolvedValue({ ok: true }), check: vi.fn().mockResolvedValue({ ok: true, retryAfter: 0 }) },
  checkTenantWriteLimit: vi.fn().mockResolvedValue({ ok: true, retryAfter: 0 }),
}));

const MODULES = import.meta.glob("./**/*.*s");
const FINANCE = ["manage:finance", "view:finance", "view:sales"];
let counter = 0;
const key = () => `k968v-${++counter}`;

async function member(t: ReturnType<typeof convexTestWithComponents>, orgId: Id<"organizations">, tag: string, permissions: string[]) {
  return await t.run(async (ctx) => {
    const userId = await ctx.db.insert("users", { clerkId: `${tag}_u`, email: `${tag}@e.com`, name: tag });
    const roleId = await ctx.db.insert("roles", { orgId, name: tag, permissions });
    const membershipId = await ctx.db.insert("memberships", { orgId, userId, roleId });
    return { userId, membershipId, clerkId: `${tag}_u` };
  });
}

async function seed(tag: string) {
  const t = convexTestWithComponents(schema, MODULES);
  const now = Date.now();
  const orgId = await t.run((ctx) => ctx.db.insert("organizations", { name: `S968 void ${tag}`, createdAt: now }));
  await t.run((ctx) => ctx.db.insert("subscriptions", { orgId, plan: "professional", status: "active", createdAt: now, updatedAt: now }));
  await t.run((ctx) => ctx.db.insert("orgSettings", { orgId, currency: "JOD", currencySymbol: "JD", enabledPaymentTypes: ["CASH", "BANK_TRANSFER"] }));
  const ownerUserId = await t.run((ctx) => ctx.db.insert("users", { clerkId: `${tag}_o`, email: `${tag}_o@e.com`, name: "Owner" }));
  const roleId = await t.run((ctx) => ctx.db.insert("roles", { orgId, name: "OWNER", permissions: ALL_PERMISSIONS, isSystemOwnerRole: true }));
  const ownerMembershipId = await t.run((ctx) => ctx.db.insert("memberships", { orgId, userId: ownerUserId, roleId }));
  const owner = t.withIdentity({ subject: `${tag}_o`, clerkId: `${tag}_o` });
  await owner.mutation(api.chartOfAccounts.initialize, { orgId });
  const year = new Date().getUTCFullYear();
  await owner.mutation(api.accountingPeriods.create, {
    orgId, startDate: Date.UTC(year, 0, 1), endDate: Date.UTC(year, 11, 31, 23, 59, 59, 999), fiscalYear: year, periodNumber: 1,
  });
  const period = (await owner.query(api.accountingPeriods.list, { orgId }))[0];
  await owner.mutation(api.accountingPeriods.open, { orgId, periodId: period._id });
  const cashier = await member(t, orgId, `${tag}_c`, FINANCE);
  const peer = await member(t, orgId, `${tag}_p`, FINANCE);
  const clerk = await member(t, orgId, `${tag}_k`, ["view:sales"]);
  const asOf = (m: { clerkId: string }) => t.withIdentity({ subject: m.clerkId, clerkId: m.clerkId });
  const customerId = await t.run((ctx) => ctx.db.insert("customers", { orgId, firstName: "Buyer", lastName: tag }));
  const vehicleId = await t.run((ctx) => ctx.db.insert("vehicles", {
    orgId, vin: `VINVOID${tag}`, make: "Kia", model: "Sportage", year: 2024, mileage: 10, color: "Blue", fuelType: "Gasoline",
    transmission: "Automatic", sellingPrice: 13_000, status: "AVAILABLE", sourceType: "STOCK" as const, purchasePrice: 10_000,
  }));
  const saleId = await owner.mutation(api.sales.create, {
    idempotencyKey: crypto.randomUUID(), orgId, vehicleId, customerId, salespersonId: ownerUserId,
    salePrice: 13_000, saleDate: Date.now(), status: "COMPLETED", financingType: "CASH",
  });
  return { t, orgId, owner, ownerUserId, ownerMembershipId, cashier, cashierAs: asOf(cashier), peer, peerAs: asOf(peer), clerk, clerkAs: asOf(clerk), customerId, saleId, tag };
}
type Seed = Awaited<ReturnType<typeof seed>>;

const record = (s: Seed, as: Seed["owner"] = s.cashierAs, amount = 3_000) => as.mutation(api.collections.recordPayment, {
  orgId: s.orgId, customerId: s.customerId, amount, method: "CASH", paymentDate: Date.now(), idempotencyKey: key(), invoiceSaleId: s.saleId,
});
const claimOf = (s: Seed) => s.t.run(async (ctx) => (await ctx.db.query("invoiceReceiptApplications").collect())[0]);
const activate = async (s: Seed) => {
  const claim = await claimOf(s);
  await s.owner.mutation(api.collections.activateSaleInvoiceReceipt, {
    orgId: s.orgId, applicationId: claim._id, amountMinor: claim.amountMinor, idempotencyKey: key(),
  });
};
const voidIt = (s: Seed, paymentId: Id<"collectionPayments">, as: Seed["owner"] = s.peerAs, idempotencyKey = key(), saleId = s.saleId) =>
  as.mutation(api.collections.voidSaleInvoiceReceipt, { orgId: s.orgId, saleId, collectionPaymentId: paymentId, reason: "Entered against the wrong deal", idempotencyKey });
const codeOf = async (p: Promise<unknown>) => (await refusalDataOf(p))?.code;
const outstanding = (s: Seed) => s.t.run(async (ctx) => getReceivableOutstandingMinor(ctx, (await ctx.db.get(s.saleId))!.canonicalReceivableDocumentId!));
/** Net debit minus credit per account over every ledger line: a void must leave it exactly as it was. */
const ledger = (s: Seed) => s.t.run(async (ctx) => {
  const net: Record<string, number> = {};
  for (const line of await ctx.db.query("journalLines").collect()) {
    net[line.accountId] = (net[line.accountId] ?? 0) + line.debitMinor - line.creditMinor;
  }
  return Object.fromEntries(Object.entries(net).filter(([, v]) => v !== 0));
});
const snapshot = (s: Seed) => s.t.run(async (ctx) => ({
  payments: await ctx.db.query("collectionPayments").collect(),
  movements: await ctx.db.query("receiptMovements").collect(),
  applications: await ctx.db.query("invoiceReceiptApplications").collect(),
  transactions: await ctx.db.query("transactions").collect(),
  journals: (await ctx.db.query("journalEntries").collect()).length,
}));

describe("SCRUM-968 receipt void: what it undoes", () => {
  test("voiding a pending receipt cancels the claim, voids every row it wrote and leaves the ledger net unchanged", async () => {
    const s = await seed("v_pending");
    const before = await ledger(s);
    const paymentId = await record(s);
    expect(await ledger(s)).not.toEqual(before);
    await voidIt(s, paymentId);
    expect(await ledger(s)).toEqual(before);
    const after = await snapshot(s);
    expect(after.payments[0]).toMatchObject({ status: "VOIDED", voidedBy: s.peer.userId });
    expect(after.payments[0].voidedAsOwnerSelf).toBeUndefined();
    expect(after.applications[0].status).toBe("CANCELLED");
    expect(after.transactions.filter((row) => row.category === "COLLECTION_PAYMENT").every((row) => row.isDeleted === true)).toBe(true);
    expect(await s.t.run((ctx) => ctx.db.get(after.payments[0].canonicalPaymentId!))).toMatchObject({ status: "VOIDED" });
    expect(await outstanding(s)).toBe(13_000_000);
  });

  test("voiding an applied receipt reverses the application and reopens the invoice in full", async () => {
    const s = await seed("v_applied");
    const before = await ledger(s);
    const paymentId = await record(s);
    await activate(s);
    expect(await outstanding(s)).toBe(10_000_000);
    await voidIt(s, paymentId);
    expect(await outstanding(s)).toBe(13_000_000);
    expect(await ledger(s)).toEqual(before);
    expect((await claimOf(s)).status).toBe("REVERSED");
    const allocations = await s.t.run((ctx) => ctx.db.query("paymentAllocations").collect());
    expect(allocations.every((row) => row.status !== "ACTIVE")).toBe(true);
  });

  test("a replay with the same key changes nothing, and a second void under a new key is refused", async () => {
    const s = await seed("v_replay");
    const paymentId = await record(s);
    const first = key();
    await voidIt(s, paymentId, s.peerAs, first);
    const done = await snapshot(s);
    await voidIt(s, paymentId, s.peerAs, first);
    expect(await snapshot(s)).toEqual(done);
    expect(await codeOf(voidIt(s, paymentId))).toBe("RECEIPT_VOID_NOT_ELIGIBLE");
    expect(await snapshot(s)).toEqual(done);
  });

  test("the same key with a different reason is refused and a replay leaves the ledger net exactly where the first void put it", async () => {
    const s = await seed("v_replay_scope");
    const paymentId = await record(s);
    const first = key();
    await voidIt(s, paymentId, s.peerAs, first);
    const done = await snapshot(s);
    const ledgerDone = await ledger(s);
    await voidIt(s, paymentId, s.peerAs, first);
    expect(await ledger(s)).toEqual(ledgerDone);
    await expect(s.peerAs.mutation(api.collections.voidSaleInvoiceReceipt, {
      orgId: s.orgId, saleId: s.saleId, collectionPaymentId: paymentId, reason: "A different reason", idempotencyKey: first,
    })).rejects.toThrow(/Idempotency key reused with different request content/);
    expect(await snapshot(s)).toEqual(done);
    expect(await ledger(s)).toEqual(ledgerDone);
  });
});

describe("SCRUM-968 receipt void: who may void", () => {
  test("the cashier cannot void their own receipt, nothing is written, and another finance manager can", async () => {
    const s = await seed("v_self");
    const paymentId = await record(s);
    const before = await snapshot(s);
    expect(await codeOf(voidIt(s, paymentId, s.cashierAs))).toBe("RECEIPT_VOID_SELF_REFUSED");
    expect(await snapshot(s)).toEqual(before);
    await voidIt(s, paymentId, s.peerAs);
    expect((await snapshot(s)).payments[0].status).toBe("VOIDED");
  });

  test("the system owner may void a receipt he recorded himself, and the row and the audit log say so", async () => {
    const s = await seed("v_owner");
    const paymentId = await record(s, s.owner);
    await voidIt(s, paymentId, s.owner);
    const { payments } = await snapshot(s);
    expect(payments[0]).toMatchObject({ status: "VOIDED", voidedAsOwnerSelf: true, voidedBy: s.ownerUserId });
    const audit = await s.t.run((ctx) => ctx.db.query("adminAuditLog").collect());
    expect(audit.map((row) => row.action)).toContain("VOID_OWN_SALE_INVOICE_RECEIPT");
  });

  test("a member without manage finance, and a member of another organisation, cannot void", async () => {
    const s = await seed("v_auth");
    const paymentId = await record(s);
    const before = await snapshot(s);
    expect(await codeOf(voidIt(s, paymentId, s.clerkAs))).toBe("FORBIDDEN");
    const intruder = await s.t.run(async (ctx) => {
      const orgId = await ctx.db.insert("organizations", { name: "Other org", createdAt: Date.now() });
      await ctx.db.insert("subscriptions", { orgId, plan: "professional", status: "active", createdAt: Date.now(), updatedAt: Date.now() });
      const userId = await ctx.db.insert("users", { clerkId: "intruder_u", email: "intruder@e.com", name: "Intruder" });
      const roleId = await ctx.db.insert("roles", { orgId, name: "Finance", permissions: FINANCE });
      await ctx.db.insert("memberships", { orgId, userId, roleId });
      return orgId;
    });
    const asIntruder = s.t.withIdentity({ subject: "intruder_u", clerkId: "intruder_u" });
    const args = { saleId: s.saleId, collectionPaymentId: paymentId, reason: "x", idempotencyKey: key() };
    // This organisation's id: not a member. Their own organisation's id with this organisation's rows: not found.
    expect(await codeOf(asIntruder.mutation(api.collections.voidSaleInvoiceReceipt, { orgId: s.orgId, ...args }))).toBe("UNAUTHORIZED");
    await expect(asIntruder.mutation(api.collections.voidSaleInvoiceReceipt, { orgId: intruder, ...args })).rejects.toThrow();
    expect((await snapshot(s)).payments[0].status).toBe("POSTED");    expect(await snapshot(s)).toEqual(before);
  });

  test("an impersonation session is refused", async () => {
    const s = await seed("v_session");
    const paymentId = await record(s);
    await s.t.run(async (ctx) => {
      const grantId = await ctx.db.insert("impersonationGrants", {
        actorUserId: s.peer.userId, targetUserId: s.peer.userId, orgId: s.orgId, membershipId: s.peer.membershipId,
        reason: "SCRUM-968 regression", grantedAt: Date.now(), expiresAt: Date.now() + 60_000,
      });
      await ctx.db.patch(s.peer.membershipId, { impersonationGrantId: grantId });
    });
    expect(await codeOf(voidIt(s, paymentId))).toBe("RECEIPT_VOID_SESSION_REFUSED");
    expect((await snapshot(s)).payments[0].status).toBe("POSTED");
  });
});

describe("SCRUM-968 receipt void: what it refuses", () => {
  test("it is dark while the switch is on, before it reads anything", async () => {
    const s = await seed("v_dark");
    const paymentId = await record(s);
    pilot.invoiceDoorsDisabled = true;
    expect(await codeOf(voidIt(s, paymentId))).toBe("SALE_INVOICE_RECEIPT_DOORS_DISABLED");
    expect((await snapshot(s)).payments[0].status).toBe("POSTED");
  });

  test("a receipt already in a reconciled cashier day is refused with nothing changed", async () => {
    const s = await seed("v_reconciled");
    const paymentId = await record(s);
    const reconciliationId = await s.t.run(async (ctx) => (await ctx.db.query("cashierReconciliations").first())?._id ?? null);
    expect(reconciliationId).toBeNull();
    await s.t.run(async (ctx) => {
      const id = await ctx.db.insert("cashierReconciliations", {
        orgId: s.orgId, cashierId: s.cashier.userId, businessDate: Date.now(), expectedCash: 3_000, countedCash: 3_000,
        difference: 0, status: "APPROVED", createdAt: Date.now(), updatedAt: Date.now(),
      });
      await ctx.db.patch(paymentId, { reconciliationId: id });
    });
    const before = await snapshot(s);
    expect(await codeOf(voidIt(s, paymentId))).toBe("RECEIPT_VOID_NOT_ELIGIBLE");
    expect(await snapshot(s)).toEqual(before);
  });

  test("a receipt with an executed customer payout is refused with nothing changed", async () => {
    const s = await seed("v_refunded");
    const paymentId = await record(s);
    await s.t.run(async (ctx) => {
      const movement = (await ctx.db.query("receiptMovements").first())!;
      const position = (await ctx.db.query("receiptRetainedPositions").first())!;
      await ctx.db.insert("retainedCreditRefundRequests", {
        orgId: s.orgId, receiptMovementId: movement._id, positionId: position._id, customerId: s.customerId, currency: "JOD",
        amountMinor: 1_000_000, method: "BANK_TRANSFER", reason: "refund", status: "EXECUTED", requestedBy: s.ownerUserId,
        createdAt: Date.now(), updatedAt: Date.now(),
      });
    });
    const before = await snapshot(s);
    expect(await codeOf(voidIt(s, paymentId))).toBe("RECEIPT_VOID_AFTER_CREDIT_REFUND");
    expect(await snapshot(s)).toEqual(before);
  });

  test("a receipt of a financed sale is refused at every receipt door", async () => {
    const s = await seed("v_financed");
    const paymentId = await record(s);
    await s.t.run((ctx) => ctx.db.patch(s.saleId, { financingType: "FINANCED" }));
    expect(await codeOf(voidIt(s, paymentId))).toBe("SALE_INVOICE_RECEIPT_CASH_ONLY");
    expect(await codeOf(record(s))).toBe("SALE_INVOICE_RECEIPT_CASH_ONLY");
    const claim = await claimOf(s);
    expect(await codeOf(s.owner.mutation(api.collections.reserveSaleInvoiceReceipt, {
      orgId: s.orgId, saleId: s.saleId, receiptMovementId: claim.receiptMovementId, amountMinor: 1_000, idempotencyKey: key(),
    }))).toBe("SALE_INVOICE_RECEIPT_CASH_ONLY");
    expect(await codeOf(s.owner.mutation(api.collections.activateSaleInvoiceReceipt, {
      orgId: s.orgId, applicationId: claim._id, amountMinor: claim.amountMinor, idempotencyKey: key(),
    }))).toBe("SALE_INVOICE_RECEIPT_CASH_ONLY");
    expect(await codeOf(s.owner.mutation(api.collections.registerSaleInvoiceCheque, {
      orgId: s.orgId, saleId: s.saleId, bank: "B", chequeNumber: "1", chequeDate: Date.now() + 86_400_000, amountMinor: 1_000,
    }))).toBe("SALE_INVOICE_RECEIPT_CASH_ONLY");
    expect((await snapshot(s)).payments[0].status).toBe("POSTED");
  });

  test("a receipt whose legacy ledger row cannot be found exactly is refused with nothing changed", async () => {
    const s = await seed("v_nolegacy");
    const paymentId = await record(s);
    await s.t.run(async (ctx) => {
      for (const row of await ctx.db.query("transactions").collect()) if (row.category === "COLLECTION_PAYMENT") await ctx.db.delete(row._id);
    });
    const before = await snapshot(s);
    expect(await codeOf(voidIt(s, paymentId))).toBe("RECEIPT_VOID_NOT_ELIGIBLE");
    expect(await snapshot(s)).toEqual(before);
  });

  test("a payment that is not a posted incoming receipt of the sale's own customer is refused", async () => {
    const s = await seed("v_shape");
    const paymentId = await record(s);
    const stranger = await s.t.run((ctx) => ctx.db.insert("customers", { orgId: s.orgId, firstName: "Other", lastName: "Buyer" }));
    const cases: Array<[string, Record<string, unknown>]> = [
      ["not posted", { status: "PENDING_CLEARANCE" }],
      ["outgoing", { direction: "OUT" }],
      ["another customer", { customerId: stranger }],
    ];
    for (const [label, patch] of cases) {
      const original = (await snapshot(s)).payments[0];
      await s.t.run((ctx) => ctx.db.patch(paymentId, patch as never));
      expect([label, await codeOf(voidIt(s, paymentId))]).toEqual([label, "RECEIPT_VOID_NOT_ELIGIBLE"]);
      await s.t.run((ctx) => ctx.db.replace(paymentId, (({ _id, _creationTime, ...rest }) => rest)(original)));
    }
    expect((await snapshot(s)).payments[0].status).toBe("POSTED");
  });
  test("a receipt of the same customer that carries no claim on this sale is refused", async () => {
    const s = await seed("v_noclaim");
    const paymentId = await record(s);
    await s.t.run(async (ctx) => {
      for (const row of await ctx.db.query("invoiceReceiptApplications").collect()) await ctx.db.patch(row._id, { status: "CANCELLED" });
    });
    expect(await codeOf(voidIt(s, paymentId))).toBe("RECEIPT_VOID_NOT_ELIGIBLE");
  });
  test("with no open period the void is refused before the first write, so no ledger reversal is left queued", async () => {
    const s = await seed("v_closed");
    const paymentId = await record(s);
    const before = await snapshot(s);
    await s.t.run(async (ctx) => {
      for (const period of await ctx.db.query("accountingPeriods").collect()) await ctx.db.patch(period._id, { status: "CLOSED" });
    });
    expect(await codeOf(voidIt(s, paymentId))).toBe("RECEIPT_VOID_PERIOD_CLOSED");
    expect(await snapshot(s)).toEqual(before);
  });
});

describe("SCRUM-968 receipt void: credit the receipt later spent elsewhere", () => {
  test("voiding a receipt whose leftover credit relieved another debt gives that debt back, so the debt row, the allocation and the ledger agree", async () => {
    const s = await seed("v_spent");
    const other = await s.owner.mutation(api.collections.createReceivable, {
      idempotencyKey: crypto.randomUUID(), orgId: s.orgId, customerId: s.customerId, sourceType: "OTHER",
      creditSystemKey: "MISCELLANEOUS_INCOME", title: "Other debt", amount: 1_000, dueDate: Date.now() + 86_400_000,
    }) as Id<"receivables">;    const before = await ledger(s);
    const paymentId = await record(s);
    const claim = await claimOf(s);
    await s.owner.mutation(api.collections.activateSaleInvoiceReceipt, {
      orgId: s.orgId, applicationId: claim._id, amountMinor: 2_000_000, idempotencyKey: key(),
    });
    const remainder = await s.t.run(async (ctx) => (await ctx.db.query("invoiceReceiptApplications").collect()).find((row) => row.status === "PENDING")!);
    await s.owner.mutation(api.collections.releaseSaleInvoiceReceipt, { orgId: s.orgId, saleId: s.saleId, applicationId: remainder._id });

    const movement = (await s.t.run((ctx) => ctx.db.query("receiptMovements").collect()))[0];
    await s.owner.mutation(api.collections.applyRetainedCredit, {
      idempotencyKey: crypto.randomUUID(), orgId: s.orgId, receiptMovementId: movement._id, receivableId: other, requestedAmount: 1_000,
    });
    expect(await s.t.run((ctx) => ctx.db.get(other))).toMatchObject({ outstandingAmount: 0, status: "PAID" });

    await voidIt(s, paymentId);

    expect(await s.t.run((ctx) => ctx.db.get(other))).toMatchObject({ outstandingAmount: 1_000, status: "OPEN" });
    const allocations = await s.t.run((ctx) => ctx.db.query("paymentAllocations").collect());
    expect(allocations.every((row) => row.status !== "ACTIVE")).toBe(true);
    expect(await outstanding(s)).toBe(13_000_000);
    expect(await ledger(s)).toEqual(before);
  });
});
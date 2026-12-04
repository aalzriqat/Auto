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

// Ruling: SCRUM-968#c26604. The pay-first rule is off here: this suite needs an OPEN cash invoice, the shape the receipt doors serve once the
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
const key = () => `k968r-${++counter}`;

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
  const orgId = await t.run((ctx) => ctx.db.insert("organizations", { name: `S968 list ${tag}`, createdAt: now }));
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

describe("SCRUM-968 receipt list: listSaleInvoiceReceipts", () => {
  const list = async (s: Seed, as: Seed["owner"] = s.cashierAs) =>
    (await as.query(api.saleInvoiceReceiptViews.listSaleInvoiceReceipts, { orgId: s.orgId, saleId: s.saleId })).receipts;
  const viewOnly = async (s: Seed) => {
    const m = await member(s.t, s.orgId, `${s.tag}_vo`, ["view:finance"]);
    return s.t.withIdentity({ subject: m.clerkId, clerkId: m.clerkId });
  };

  test("needs view:finance: a sales-only member and a stranger are refused", async () => {
    const s = await seed("l_auth");
    await record(s);
    await expect(list(s, s.clerkAs)).rejects.toThrow();
    await expect(list(s, s.t.withIdentity({ subject: "stranger" }))).rejects.toThrow();
  });

  test("a receipt is found through the invoice claim: amount, date, status, who recorded it and each viewer's void mode", async () => {
    const s = await seed("l_modes");
    const paymentId = await record(s);
    const forCashier = await list(s, s.cashierAs);
    expect(forCashier).toHaveLength(1);
    expect(forCashier[0]).toMatchObject({
      collectionPaymentId: paymentId, amountMinor: 3_000_000, currency: "JOD", status: "POSTED",
      voidMode: "OWN_RECEIPT", voidedAsOwnerSelf: false,
    });
    expect(forCashier[0].recordedByName).toEqual(expect.any(String));
    expect(forCashier[0].receivedAt).toEqual(expect.any(Number));
    expect((await list(s, s.peerAs))[0].voidMode).toBe("MAY_VOID");
    expect((await list(s, s.owner))[0].voidMode).toBe("MAY_VOID");
    expect((await list(s, await viewOnly(s)))[0].voidMode).toBe("NOT_VOIDABLE");
  });

  test("the owner's own receipt is OWNER_SELF for him; the cashier's own is OWN_RECEIPT", async () => {
    const s = await seed("l_owner");
    await record(s, s.owner);
    expect((await list(s, s.owner))[0].voidMode).toBe("OWNER_SELF");
    expect((await list(s, s.peerAs))[0].voidMode).toBe("MAY_VOID");
  });

  test("a voided receipt stays listed as VOIDED, not voidable, and says when the owner voided his own", async () => {
    const s = await seed("l_voided");
    const mine = await record(s, s.owner);
    const other = await record(s);
    await voidIt(s, other);
    await voidIt(s, mine, s.owner);
    const rows = await list(s, s.peerAs);
    expect(rows).toHaveLength(2);
    expect(rows.every((row) => row.status === "VOIDED" && row.voidMode === "NOT_VOIDABLE")).toBe(true);
    expect(rows.find((row) => row.collectionPaymentId === mine)?.voidedAsOwnerSelf).toBe(true);
    expect(rows.find((row) => row.collectionPaymentId === other)?.voidedAsOwnerSelf).toBe(false);
  });

  test("an applied receipt is still voidable, and a released claim leaves the invoice's list", async () => {
    const s = await seed("l_applied");
    await record(s);
    await activate(s);
    expect((await list(s, s.peerAs))[0]).toMatchObject({ status: "POSTED", voidMode: "MAY_VOID" });
    const released = await seed("l_released");
    await record(released);
    const claim = await claimOf(released);
    await released.owner.mutation(api.collections.releaseSaleInvoiceReceipt, { orgId: released.orgId, saleId: released.saleId, applicationId: claim._id });
    expect(await list(released, released.peerAs)).toEqual([]);
  });

  test("the void mode is the void's own rule: a receipt whose legacy ledger row is gone is not voidable, and the void agrees", async () => {
    const s = await seed("l_legacy");
    const paymentId = await record(s);
    await s.t.run(async (ctx) => {
      for (const row of await ctx.db.query("transactions").collect()) {
        if (row.category === "COLLECTION_PAYMENT") await ctx.db.patch(row._id, { isDeleted: true });
      }
    });
    expect((await list(s, s.peerAs))[0].voidMode).toBe("NOT_VOIDABLE");
    expect(await codeOf(voidIt(s, paymentId))).toBe("RECEIPT_VOID_NOT_ELIGIBLE");
  });

  test("while the receipt doors are disabled nothing is voidable, and a non-cash sale lists nothing", async () => {
    const s = await seed("l_dark");
    await record(s);
    pilot.invoiceDoorsDisabled = true;
    expect((await list(s, s.peerAs))[0].voidMode).toBe("NOT_VOIDABLE");
    pilot.invoiceDoorsDisabled = false;
    await s.t.run(async (ctx) => { await ctx.db.patch(s.saleId, { financingType: "FINANCED" }); });
    expect((await list(s, s.peerAs)).every((row) => row.voidMode === "NOT_VOIDABLE")).toBe(true);
  });

  test("another organisation sees nothing of this sale, and the newest receipt is first", async () => {
    const s = await seed("l_cross");
    const first = await record(s);
    const second = await record(s);
    await s.t.run((ctx) => ctx.db.patch(second, { createdAt: Date.now() + 1000 }));
    const rows = await list(s, s.peerAs);
    expect(rows.map((row) => row.collectionPaymentId)).toEqual([second, first]);
    const orgB = await s.t.run(async (ctx) => {
      const orgId = await ctx.db.insert("organizations", { name: "Other org", createdAt: Date.now() });
      const roleId = await ctx.db.insert("roles", { orgId, name: "R", permissions: ["view:finance", "manage:finance"] });
      await ctx.db.insert("memberships", { orgId, userId: s.peer.userId, roleId });
      return orgId;
    });
    expect(await s.peerAs.query(api.saleInvoiceReceiptViews.listSaleInvoiceReceipts, { orgId: orgB, saleId: s.saleId })).toEqual({ receipts: [], truncated: false });
  });

  // SCRUM-968 flip blocker 4 (SCRUM-968#c26604): the list may not offer a void the server refuses.
  test("with no open period the list offers no void, and the void refuses the same way", async () => {
    const s = await seed("l_closed");
    const paymentId = await record(s);
    expect((await list(s, s.peerAs))[0].voidMode).toBe("MAY_VOID");
    await s.t.run(async (ctx) => {
      for (const period of await ctx.db.query("accountingPeriods").collect()) await ctx.db.patch(period._id, { status: "CLOSED" });
    });
    expect((await list(s, s.peerAs))[0].voidMode).toBe("NOT_VOIDABLE");
    expect(await codeOf(voidIt(s, paymentId))).toBe("RECEIPT_VOID_PERIOD_CLOSED");
  });

  test("a lineage larger than the void may unwind is not offered, and the void refuses it too", async () => {
    const s = await seed("l_limit");
    const paymentId = await record(s);
    await activate(s);
    expect((await list(s, s.peerAs))[0].voidMode).toBe("MAY_VOID");
    // The unwind may not exceed what the receipt held: shrink what it held below what was applied.
    await s.t.run(async (ctx) => {
      const movement = (await ctx.db.query("receiptMovements").collect())[0];
      await ctx.db.patch(movement._id, { initialUnappliedMinor: 1 });
    });
    expect((await list(s, s.peerAs))[0].voidMode).toBe("NOT_VOIDABLE");
    // The plan reader itself proves the lineage broken here ("Active invoice credit exceeds the receipt's retained amount").
    await expect(voidIt(s, paymentId)).rejects.toThrow(/exceeds the receipt's retained amount/);
  });

  test("an impersonated session is offered no void", async () => {
    const s = await seed("l_imp");
    await record(s);
    await s.t.run(async (ctx) => {
      const grantId = await ctx.db.insert("impersonationGrants", {
        actorUserId: s.peer.userId, targetUserId: s.peer.userId, orgId: s.orgId, membershipId: s.peer.membershipId,
        reason: "SCRUM-968 regression", grantedAt: Date.now(), expiresAt: Date.now() + 60_000,
      });
      await ctx.db.patch(s.peer.membershipId, { impersonationGrantId: grantId });
    });
    expect((await list(s, s.peerAs))[0].voidMode).toBe("NOT_VOIDABLE");
  });

  test("a system owner without the finance permission on his role is still offered the void, as the door admits him", async () => {
    const s = await seed("l_sysowner");
    await record(s);
    await s.t.run(async (ctx) => {
      const membership = (await ctx.db.query("memberships").collect()).find((m) => m._id === s.ownerMembershipId)!;
      await ctx.db.patch(membership.roleId, { permissions: ["view:finance"] });
    });
    expect((await list(s, s.owner))[0].voidMode).toBe("MAY_VOID");
  });

  test("the list says when it is cut off, and then offers no void (it cannot prove the receipt is live)", async () => {
    const s = await seed("l_trunc");
    await record(s);
    expect((await list(s, s.peerAs)).length).toBe(1);
    await s.t.run(async (ctx) => {
      const claim = (await ctx.db.query("invoiceReceiptApplications").collect())[0];
      const { _id, _creationTime, ...copy } = claim;
      for (let i = 0; i < 50; i += 1) await ctx.db.insert("invoiceReceiptApplications", { ...copy, status: "PENDING" });
    });
    const full = await s.peerAs.query(api.saleInvoiceReceiptViews.listSaleInvoiceReceipts, { orgId: s.orgId, saleId: s.saleId });
    expect(full.truncated).toBe(true);
    expect(full.receipts.every((row) => row.voidMode === "NOT_VOIDABLE")).toBe(true);
  });
});
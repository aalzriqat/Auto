// NON-PILOT-CERTIFYING: turns the sale-invoice receipt door switch off through test-utils/pilotSwitchMock.ts to exercise the dark path; every other switch keeps its shipped value.
/**
 * SCRUM-968 PR 2, Part B3: the period-close checklist lists payments recorded against a sale invoice that are still PENDING.
 * It is a warning only: it never blocks the close and never applies a claim. It is silent when nothing is pending.
 * Evidence boundary: convex-test (serialized; no Convex runtime limits).
 */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { convexTestWithComponents } from "../test-utils/convexTest";
import schema from "./schema";
import { api } from "./_generated/api";
import { ALL_PERMISSIONS } from "./utils/permissions";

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
const WARNING_START = "1 payment(s) recorded against a sale invoice are still PENDING";
let counter = 0;
const key = () => `k968c-${++counter}`;

async function seed(tag: string) {
  const t = convexTestWithComponents(schema, MODULES);
  const now = Date.now();
  const orgId = await t.run((ctx) => ctx.db.insert("organizations", { name: `S968 close ${tag}`, createdAt: now }));
  await t.run((ctx) => ctx.db.insert("subscriptions", { orgId, plan: "professional", status: "active", createdAt: now, updatedAt: now }));
  await t.run((ctx) => ctx.db.insert("orgSettings", { orgId, currency: "JOD", currencySymbol: "JD", enabledPaymentTypes: ["CASH", "BANK_TRANSFER"] }));
  const ownerUserId = await t.run((ctx) => ctx.db.insert("users", { clerkId: `${tag}_o`, email: `${tag}_o@e.com`, name: "Owner" }));
  const roleId = await t.run((ctx) => ctx.db.insert("roles", { orgId, name: "OWNER", permissions: ALL_PERMISSIONS, isSystemOwnerRole: true }));
  await t.run((ctx) => ctx.db.insert("memberships", { orgId, userId: ownerUserId, roleId }));
  const owner = t.withIdentity({ subject: `${tag}_o`, clerkId: `${tag}_o` });
  await owner.mutation(api.chartOfAccounts.initialize, { orgId });
  const year = new Date().getUTCFullYear();
  await owner.mutation(api.accountingPeriods.create, {
    orgId, startDate: Date.UTC(year, 0, 1), endDate: Date.UTC(year, 11, 31, 23, 59, 59, 999), fiscalYear: year, periodNumber: 1,
  });
  const period = (await owner.query(api.accountingPeriods.list, { orgId }))[0];
  await owner.mutation(api.accountingPeriods.open, { orgId, periodId: period._id });
  const customerId = await t.run((ctx) => ctx.db.insert("customers", { orgId, firstName: "Buyer", lastName: tag }));
  const vehicleId = await t.run((ctx) => ctx.db.insert("vehicles", {
    orgId, vin: `VINCLOSE${tag}`, make: "Kia", model: "Sportage", year: 2024, mileage: 10, color: "Blue", fuelType: "Gasoline",
    transmission: "Automatic", sellingPrice: 13_000, status: "AVAILABLE", sourceType: "STOCK" as const, purchasePrice: 10_000,
  }));
  const saleId = await owner.mutation(api.sales.create, {
    idempotencyKey: crypto.randomUUID(), orgId, vehicleId, customerId, salespersonId: ownerUserId,
    salePrice: 13_000, saleDate: Date.now(), status: "COMPLETED", financingType: "CASH",
  });
  return { t, orgId, owner, period, customerId, saleId };
}
type Seed = Awaited<ReturnType<typeof seed>>;

const record = (s: Seed) => s.owner.mutation(api.collections.recordPayment, {
  orgId: s.orgId, customerId: s.customerId, amount: 3_000, method: "CASH", paymentDate: Date.now(), idempotencyKey: key(), invoiceSaleId: s.saleId,
});
const checklist = (s: Seed) => s.owner.query(api.accountingPeriods.closeChecklist, { orgId: s.orgId, periodId: s.period._id });
const pendingWarnings = async (s: Seed) => (await checklist(s)).warnings.filter((text) => text.includes("still PENDING and not yet applied"));

describe("SCRUM-968 close checklist: receipts still PENDING", () => {
  test("silent when nothing is pending", async () => {
    const s = await seed("c_none");
    expect(await pendingWarnings(s)).toEqual([]);
  });

  test("a PENDING receipt is named as a warning and is not a blocker; the claim is left untouched", async () => {
    const s = await seed("c_pending");
    await record(s);
    const out = await checklist(s);
    expect(out.warnings.filter((text) => text.startsWith(WARNING_START))).toHaveLength(1);
    expect(out.blockers.filter((text) => text.includes("PENDING and not yet applied"))).toEqual([]);
    const claims = await s.t.run((ctx) => ctx.db.query("invoiceReceiptApplications").collect());
    expect(claims.map((row) => row.status)).toEqual(["PENDING"]);
  });

  test("an applied receipt and a voided receipt are not listed", async () => {
    const s = await seed("c_done");
    const paymentId = await record(s);
    const claim = (await s.t.run((ctx) => ctx.db.query("invoiceReceiptApplications").collect()))[0];
    await s.owner.mutation(api.collections.activateSaleInvoiceReceipt, {
      orgId: s.orgId, applicationId: claim._id, amountMinor: claim.amountMinor, idempotencyKey: key(),
    });
    expect(await pendingWarnings(s)).toEqual([]);
    const second = await record(s);
    expect(await pendingWarnings(s)).toHaveLength(1);
    // The owner may void a receipt they recorded themselves (owner ruling c26609).
    await s.owner.mutation(api.collections.voidSaleInvoiceReceipt, {
      orgId: s.orgId, saleId: s.saleId, collectionPaymentId: second, reason: "Entered twice", idempotencyKey: key(),
    });
    expect(await pendingWarnings(s)).toEqual([]);
    expect(paymentId).not.toBe(second);
  });

  test("a claim created after the period end is not listed for that period", async () => {
    const s = await seed("c_later");
    await record(s);
    await s.t.run(async (ctx) => {
      const claim = (await ctx.db.query("invoiceReceiptApplications").collect())[0];
      await ctx.db.patch(claim._id, { createdAt: s.period.endDate + 86_400_000 });
    });
    expect(await pendingWarnings(s)).toEqual([]);
  });

  // SCRUM-968 (SCRUM-1091, SCRUM-968#c26604): settled claims of any number may not use up the bounded read of PENDING ones.
  test("a thousand settled claims ahead of the pending one do not hide it", async () => {
    const s = await seed("c_pile");
    await record(s);
    await s.t.run(async (ctx) => {
      const claim = (await ctx.db.query("invoiceReceiptApplications").collect())[0];
      const { _id, _creationTime, ...copy } = claim;
      await ctx.db.patch(_id, { status: "CANCELLED" });
      for (let i = 0; i < 1001; i += 1) await ctx.db.insert("invoiceReceiptApplications", { ...copy, status: "CANCELLED" });
      // The one PENDING claim is the newest row of the organization.
      await ctx.db.insert("invoiceReceiptApplications", copy);
    });
    const warnings = await pendingWarnings(s);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("1 payment(s)");
    expect(warnings[0]).not.toContain("At least");
  });

  test("another organization's pending claim is never counted", async () => {
    const s = await seed("c_mine");
    await record(s);
    expect(await pendingWarnings(s)).toHaveLength(1);
    // Move the claim to a second organization in the same database: this one must stop seeing it.
    await s.t.run(async (ctx) => {
      const otherOrg = await ctx.db.insert("organizations", { name: "Other dealer", createdAt: Date.now() });
      const claim = (await ctx.db.query("invoiceReceiptApplications").collect())[0];
      await ctx.db.patch(claim._id, { orgId: otherOrg });
    });
    expect(await pendingWarnings(s)).toEqual([]);
  });
});

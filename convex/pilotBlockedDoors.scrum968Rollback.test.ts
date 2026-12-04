// NON-PILOT-CERTIFYING: injects the sale-invoice receipt switch back ON through test-utils/pilotSwitchMock.ts. The shipped value is OFF
// (SCRUM-968 PR 4, owner pre-approval 2026-12-02); these cells prove only the ROLLBACK: set the switch back to `true` and every
// receipt door refuses again, before any write. The payout switch keeps its shipped value (ON). The shipped behaviour of these doors
// is proven, with no mock, in scrum968CashSwitchEnabled.test.ts.
import { afterEach, expect, test, vi } from "vitest";
import { pilotSwitchModule } from "../test-utils/pilotSwitchMock";
import { convexTestWithComponents, registerRateLimiter } from "../test-utils/convexTest";
import { dbSnapshot } from "../test-utils/dbSnapshot";
import { refusalDataOf } from "../test-utils/financedDealFixture";
import schema from "./schema";
import { api } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { ALL_PERMISSIONS } from "./utils/permissions";
import { dictionaries } from "../lib/i18n/dictionaries";

const pilot = vi.hoisted(() => ({ payoutDisabled: true, invoiceDoorsDisabled: true }));
vi.mock("./utils/customerCreditPayoutContainment", async (importOriginal) => pilotSwitchModule(await importOriginal(), pilot));

// Same harness as pilotBlockedDoors.scrum795.test.ts: a coded refusal with English and Arabic text, and the full table and
// scheduler snapshot unchanged. The doors that take an id are called with ids that name no row, so a guard moved below the
// first lookup answers not-found and fails the code assertion.
type Seed = Awaited<ReturnType<typeof seed>>;

async function seed() {
  vi.useFakeTimers();
  const t = convexTestWithComponents(schema, import.meta.glob("./**/*.*s"));
  registerRateLimiter(t);
  const ids = await t.run(async (ctx) => {
    const orgId = await ctx.db.insert("organizations", { name: "Rollback doors dealer", createdAt: Date.now() });
    const userId = await ctx.db.insert("users", { clerkId: "rollback_doors_owner", email: "owner@example.com" });
    const roleId = await ctx.db.insert("roles", { orgId, name: "OWNER", permissions: ALL_PERMISSIONS, isSystemOwnerRole: true });
    await ctx.db.insert("memberships", { orgId, userId, roleId });
    await ctx.db.insert("subscriptions", { orgId, plan: "professional", status: "active", createdAt: Date.now(), updatedAt: Date.now() });
    const vehicleId = await ctx.db.insert("vehicles", {
      orgId, vin: "ROLLBACKVIN", make: "Toyota", model: "Camry", year: 2024, mileage: 10,
      color: "White", fuelType: "Gas", transmission: "Auto", sellingPrice: 10500,
      status: "AVAILABLE", sourceType: "STOCK",
    });
    const customerId = await ctx.db.insert("customers", { orgId, firstName: "Test", lastName: "Buyer" });
    const saleId = await ctx.db.insert("sales", {
      orgId, vehicleId, customerId, salespersonId: userId, salePrice: 10500,
      saleDate: Date.now(), status: "COMPLETED", commissionAmount: 0,
    });
    return { orgId, userId, vehicleId, customerId, saleId };
  });
  const as = t.withIdentity({ subject: "rollback_doors_owner" });
  return { t, as, ...ids };
}

afterEach(() => vi.useRealTimers());

async function snapshot(s: Seed) {
  return {
    tables: await dbSnapshot(s.t, Object.keys(schema.tables)),
    scheduled: await s.t.run((ctx) => ctx.db.system.query("_scheduled_functions").collect()),
  };
}

async function refused(s: Seed, code: string, call: () => Promise<unknown>) {
  const before = await snapshot(s);
  const result = await refusalDataOf(call());
  expect(result?.code, result?.message ?? "Mutation succeeded instead of refusing").toBe(code);
  expect(result?.message).toContain("Nothing has been changed.");
  const english = dictionaries.en as Record<string, string>;
  const arabic = dictionaries.ar as Record<string, string>;
  expect(english[`ServerError_${code}`]).toBe(result?.message);
  expect(arabic[`ServerError_${code}`]).toMatch(/[؀-ۿ]/);
  expect(await snapshot(s)).toEqual(before);
}

const missingId = <T extends "receiptMovements" | "invoiceReceiptApplications" | "sales">(table: T) => `99999${table}` as Id<T>;

test("rollback: with the receipt switch set back to ON, registerSaleInvoiceCheque refuses with the receipt code before the cheque code", async () => {
  const s = await seed();
  await refused(s, "SALE_INVOICE_RECEIPT_DOORS_DISABLED", () => s.as.mutation(api.collections.registerSaleInvoiceCheque, {
    orgId: s.orgId, saleId: missingId("sales"), bank: "Test Bank", chequeNumber: "000123", chequeDate: Date.now(), amountMinor: 1000,
  }));
});

test("rollback: reserveSaleInvoiceReceipt refuses the sale-invoice receipt without writes", async () => {
  const s = await seed();
  await refused(s, "SALE_INVOICE_RECEIPT_DOORS_DISABLED", () => s.as.mutation(api.collections.reserveSaleInvoiceReceipt, {
    orgId: s.orgId, saleId: missingId("sales"), receiptMovementId: missingId("receiptMovements"), amountMinor: 1000, idempotencyKey: crypto.randomUUID(),
  }));
});

test("rollback: activateSaleInvoiceReceipt refuses the sale-invoice receipt without writes", async () => {
  const s = await seed();
  await refused(s, "SALE_INVOICE_RECEIPT_DOORS_DISABLED", () => s.as.mutation(api.collections.activateSaleInvoiceReceipt, {
    orgId: s.orgId, applicationId: missingId("invoiceReceiptApplications"), amountMinor: 1000, idempotencyKey: crypto.randomUUID(),
  }));
});

test("rollback: releaseSaleInvoiceReceipt refuses the sale-invoice receipt without writes", async () => {
  const s = await seed();
  await refused(s, "SALE_INVOICE_RECEIPT_DOORS_DISABLED", () => s.as.mutation(api.collections.releaseSaleInvoiceReceipt, {
    orgId: s.orgId, saleId: missingId("sales"), applicationId: missingId("invoiceReceiptApplications"),
  }));
});

test("rollback: recordPayment bound to a sale invoice refuses the receipt without writes", async () => {
  const s = await seed();
  await refused(s, "SALE_INVOICE_RECEIPT_DOORS_DISABLED", () => s.as.mutation(api.collections.recordPayment, {
    orgId: s.orgId, customerId: s.customerId, invoiceSaleId: s.saleId, amount: 10, method: "CASH",
    paymentDate: Date.now(), idempotencyKey: crypto.randomUUID(),
  }));
});
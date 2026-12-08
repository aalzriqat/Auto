// NON-PILOT-CERTIFYING: the conservative census matches commission-line table-name arguments; no switch is replaced.
/**
 * SCRUM-1115: two payroll money rules that no other test pinned.
 *
 * 1. A deal commission line that a payslip has already paid is never carried by a
 *    later payroll run (otherwise the employee is paid the same commission twice).
 * 2. When a payslip only partly covers an employee's outstanding advances, the
 *    OLDEST advance is recovered first.
 *
 * Both drive the public API (createRun, approveRun, payRun, recordAdvance) and read
 * the stored rows back. Figures are worked out by hand, in minor units (JOD = 1000).
 */
import { convexTestWithComponents } from "../test-utils/convexTest";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import schema from "./schema";
import { api } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { payFullPriceByDeposit } from "../test-utils/cashDealerFixture";

vi.mock("./rateLimit", () => ({
  rateLimiter: {
    limit: vi.fn().mockResolvedValue({ ok: true }),
    check: vi.fn().mockResolvedValue({ ok: true, retryAfter: 0 }),
  },
  checkTenantWriteLimit: vi.fn().mockResolvedValue({ ok: true, retryAfter: 0 }),
}));

const MODULE_GLOB = import.meta.glob("./**/*.*s");
const DEALER_PERMISSIONS = [
  "create:sales", "view:sales", "edit:sales", "view:vehicles", "view:commissions", "manage:commissions",
  "view:finance", "manage:finance", "view:payroll", "manage:payroll", "view:reports", "confirm:finance_disbursement",
];

const PAYROLL_CLOCK = new Date("2026-07-15T12:00:00.000Z");
beforeEach(() => {
  vi.setSystemTime(PAYROLL_CLOCK);
});
afterEach(() => {
  vi.useRealTimers();
});

describe("a paid deal commission line is not paid again", () => {
  test("after a payslip paid the line, a later month's run has nothing to pay and carries no commission", async () => {
    const t = convexTestWithComponents(schema, MODULE_GLOB);
    const suffix = "paidline";
    const orgId = await t.run((ctx) => ctx.db.insert("organizations", { name: `Gap Dealer ${suffix}`, createdAt: Date.now() }));
    await t.run((ctx) =>
      ctx.db.insert("subscriptions", { orgId, plan: "professional", status: "active", createdAt: Date.now(), updatedAt: Date.now() })
    );
    const mkUser = (key: string, name: string) =>
      t.run((ctx) => ctx.db.insert("users", { clerkId: `${key}_${suffix}`, email: `${key}.${suffix}@example.com`, name }));
    const repId = await mkUser("rep", "Rep");
    const buyerId = await mkUser("buyer", "Buyer");
    const roleId = await t.run((ctx) =>
      ctx.db.insert("roles", { orgId, name: "OWNER", permissions: DEALER_PERMISSIONS, isSystemOwnerRole: true })
    );
    for (const member of [repId, buyerId]) {
      await t.run((ctx) => ctx.db.insert("memberships", { orgId, userId: member, roleId }));
    }
    await t.run((ctx) =>
      ctx.db.insert("orgSettings", { orgId, currency: "JOD", currencySymbol: "JD", enabledPaymentTypes: ["CASH"], commissionMode: "MANUAL" })
    );
    const vehicleId = await t.run((ctx) =>
      ctx.db.insert("vehicles", {
        orgId, vin: `VIN-${suffix}`, make: "Honda", model: "Accord", year: 2020, color: "Black",
        fuelType: "Gasoline", transmission: "Automatic", mileage: 50000, purchasePrice: 10000, sellingPrice: 15000, status: "AVAILABLE",
      })
    );
    const customerId = await t.run((ctx) =>
      ctx.db.insert("customers", { orgId, firstName: "John", lastName: "Doe", email: `${suffix}.c@example.com` })
    );
    const asAdmin = t.withIdentity({ subject: `rep_${suffix}`, clerkId: `rep_${suffix}` });
    await asAdmin.mutation(api.chartOfAccounts.initialize, { orgId });
    const fiscalYear = 2026;
    await asAdmin.mutation(api.accountingPeriods.create, {
      orgId, startDate: Date.UTC(fiscalYear, 0, 1), endDate: Date.UTC(fiscalYear, 11, 31, 23, 59, 59, 999), fiscalYear, periodNumber: 1,
    });
    for (const period of await asAdmin.query(api.accountingPeriods.list, { orgId })) {
      await asAdmin.mutation(api.accountingPeriods.open, { orgId, periodId: period._id });
    }

    // A completed January sale with one extra 50 JOD commission line for the buyer.
    const quoteId = await payFullPriceByDeposit(asAdmin, { orgId, customerId, vehicleId, price: 15000 });
    const saleId = await asAdmin.mutation(api.sales.create, {
      idempotencyKey: crypto.randomUUID(), orgId, vehicleId, customerId, quoteId,
      salespersonId: repId, salePrice: 15000, saleDate: Date.UTC(fiscalYear, 0, 15), status: "COMPLETED", financingType: "CASH",
    });
    const lineId = await asAdmin.mutation(api.dealCommissions.addLine, { orgId, saleId, kind: "PURCHASE", employeeId: buyerId, amount: 50 });

    // January's payslip pays it.
    const januaryRun = await asAdmin.mutation(api.payroll.createRun, { orgId, periodYear: fiscalYear, periodMonth: 1 });
    await asAdmin.mutation(api.payroll.approveRun, { orgId, runId: januaryRun });
    await asAdmin.mutation(api.payroll.payRun, { orgId, runId: januaryRun, method: "CASH" });
    const paidLine = await t.run((ctx) => ctx.db.get(lineId));
    expect(paidLine?.paidAt).toBeTypeOf("number");

    // February's run must not carry it again: the only thing that could be owed is already paid.
    await expect(
      asAdmin.mutation(api.payroll.createRun, { orgId, periodYear: fiscalYear, periodMonth: 2 })
    ).rejects.toThrow(/Nothing to pay/);
    const items = await t.run((ctx) => ctx.db.query("payrollItems").collect());
    const buyerItems = items.filter((i) => i.userId === buyerId);
    expect(buyerItems).toHaveLength(1);
    expect(buyerItems[0].commissionMinor).toBe(50_000);
  });
});

describe("a payslip that only partly covers advances recovers the oldest advance first", () => {
  test("salary 60 against advances of 40 (June 1) and 40 (June 20): the older is fully recovered, the newer 20", async () => {
    const t = convexTestWithComponents(schema, import.meta.glob("./**/*.ts"));
    const suffix = "advorder1115";
    const orgId = await t.run((ctx) => ctx.db.insert("organizations", { name: `Payroll ${suffix}`, createdAt: Date.now() }));
    const userId = await t.run((ctx) =>
      ctx.db.insert("users", { clerkId: `pay_${suffix}`, email: `${suffix}@example.com`, name: "Emp" })
    );
    const roleId = await t.run((ctx) =>
      ctx.db.insert("roles", {
        orgId, name: "Admin", isSystemOwnerRole: true,
        permissions: ["view:payroll", "manage:payroll", "view:commissions", "manage:commissions"],
      })
    );
    await t.run((ctx) => ctx.db.insert("memberships", { orgId, userId, roleId }));
    await t.run((ctx) =>
      ctx.db.insert("orgSettings", { orgId, currency: "JOD", currencySymbol: "JD", enabledPaymentTypes: [] })
    );
    const asAdmin = t.withIdentity({ subject: `pay_${suffix}`, clerkId: `pay_${suffix}` });

    await asAdmin.mutation(api.payroll.setCompensation, { orgId, userId, monthlySalary: 60 });
    // The newer advance is recorded FIRST so insertion order cannot stand in for date order.
    const newer = await asAdmin.mutation(api.payroll.recordAdvance, {
      idempotencyKey: crypto.randomUUID(), orgId, userId, amount: 40, date: Date.UTC(2026, 5, 20),
    });
    const older = await asAdmin.mutation(api.payroll.recordAdvance, {
      idempotencyKey: crypto.randomUUID(), orgId, userId, amount: 40, date: Date.UTC(2026, 5, 1),
    });

    const runId = await asAdmin.mutation(api.payroll.createRun, { orgId, periodYear: 2026, periodMonth: 7 });
    await asAdmin.mutation(api.payroll.approveRun, { orgId, runId });
    const paid = await asAdmin.mutation(api.payroll.payRun, { orgId, runId, method: "CASH" });
    expect(paid.status).toBe("PAID");

    const read = async (id: Id<"employeeAdvances">) => {
      const advance = await t.run((ctx) => ctx.db.get(id));
      return { recoveredMinor: advance?.recoveredMinor, status: advance?.status };
    };
    expect(await read(older)).toEqual({ recoveredMinor: 40_000, status: "RECOVERED" });
    expect(await read(newer)).toEqual({ recoveredMinor: 20_000, status: "OUTSTANDING" });
  });
});

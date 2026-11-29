// SCRUM-778 shared dealership seed for the commissionDefaultMode suites.
import { convexTestWithComponents } from "./convexTest";
import schema from "../convex/schema";
import { api } from "../convex/_generated/api";
import { payFullPriceByDeposit } from "./cashDealerFixture";

type ModuleGlob = Parameters<typeof convexTestWithComponents>[1];

export const PERMISSIONS = [
  "create:sales", "view:sales", "edit:sales", "view:vehicles",
  "view:commissions", "manage:commissions", "view:finance", "manage:finance",
  "view:payroll", "manage:payroll",
];

/**
 * A dealership whose salesperson carries a 10% member rate, so an automatic
 * mode WOULD produce a commission. commissionMode omitted = never chosen.
 * moduleGlob is the calling suite's own import.meta.glob, so convex-test resolves the same modules.
 */
export function makeSeedDealer(moduleGlob: ModuleGlob) {
  return async function seedDealer(suffix: string, commissionMode?: "MANUAL" | "AUTO_MEMBER" | "AUTO_TIERS", commissionRate = 10) {
    const t = convexTestWithComponents(schema, moduleGlob);
    const orgId = await t.run((ctx) => ctx.db.insert("organizations", { name: `S778 ${suffix}`, createdAt: Date.now() }));
    await t.run((ctx) =>
      ctx.db.insert("subscriptions", { orgId, plan: "professional", status: "active", createdAt: Date.now(), updatedAt: Date.now() })
    );
    const userId = await t.run((ctx) =>
      ctx.db.insert("users", { clerkId: `s778_${suffix}`, email: `s778${suffix}@example.com`, name: "Rep User" })
    );
    const roleId = await t.run((ctx) =>
      ctx.db.insert("roles", { orgId, name: "OWNER", permissions: PERMISSIONS, isSystemOwnerRole: true })
    );
    await t.run((ctx) => ctx.db.insert("memberships", { orgId, userId, roleId, commissionRate }));
    await t.run((ctx) =>
      ctx.db.insert("orgSettings", {
        orgId, currency: "USD", currencySymbol: "$", enabledPaymentTypes: ["CASH"],
        ...(commissionMode ? { commissionMode } : {}),
        ...(commissionMode === "AUTO_TIERS" ? { commissionTiers: [{ minProfitAmount: 0, commissionPct: 10 }] } : {}),
      })
    );
    const vehicleId = await t.run((ctx) =>
      ctx.db.insert("vehicles", {
        orgId, vin: `VIN-S778-${suffix}`, make: "Honda", model: "Accord", year: 2020, color: "Black",
        fuelType: "Gasoline", transmission: "Automatic", mileage: 50000,
        purchasePrice: 10000, sellingPrice: 15000, status: "AVAILABLE",
      })
    );
    const customerId = await t.run((ctx) =>
      ctx.db.insert("customers", { orgId, firstName: "John", lastName: "Doe", email: `${suffix}.c@example.com` })
    );
    const as = t.withIdentity({ subject: `s778_${suffix}`, clerkId: `s778_${suffix}` });
    await as.mutation(api.chartOfAccounts.initialize, { orgId });
    const fiscalYear = new Date().getUTCFullYear();
    await as.mutation(api.accountingPeriods.create, {
      orgId, startDate: Date.UTC(fiscalYear, 0, 1), endDate: Date.UTC(fiscalYear, 11, 31, 23, 59, 59, 999), fiscalYear, periodNumber: 1,
    });
    const period = (await as.query(api.accountingPeriods.list, { orgId }))[0];
    await as.mutation(api.accountingPeriods.open, { orgId, periodId: period._id });

    // SCRUM-802 (#526): a cash sale completes only once the deposit holds the full price, so the fixture pays first.
    const completeSale = async () =>
      as.mutation(api.sales.create, {
        quoteId: await payFullPriceByDeposit(as, { orgId, customerId, vehicleId, price: 15000 }),
        idempotencyKey: crypto.randomUUID(), orgId, vehicleId, customerId, salespersonId: userId,
        salePrice: 15000, saleDate: Date.now(), status: "COMPLETED", financingType: "CASH",
      });

    /** Net Commission Payable in minor units, straight off the GL. */
    const commissionPayableMinor = () =>
      t.run(async (ctx) => {
        const account = await ctx.db
          .query("chartOfAccounts")
          .withIndex("by_org_systemKey", (q) => q.eq("orgId", orgId).eq("systemKey", "COMMISSION_PAYABLE"))
          .unique();
        if (!account) return 0;
        const lines = await ctx.db
          .query("journalLines")
          .withIndex("by_org_account", (q) => q.eq("orgId", orgId).eq("accountId", account._id))
          .collect();
        return lines.reduce((sum, l) => sum + l.creditMinor - l.debitMinor, 0);
      });

    return { t, orgId, userId, as, completeSale, commissionPayableMinor };
  };
}

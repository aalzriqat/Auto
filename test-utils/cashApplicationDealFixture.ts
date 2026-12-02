/**
 * SCRUM-968: a CASH application deal for the balance-approval suites. One dealer (JOD, 3 decimals), a 20,000 car,
 * a held deposit on its quote, and four actors: the system OWNER (also a legitimate salesperson in the owner-self-approval
 * rulings), a SALESPERSON who owns the application, an independent APPROVER (approve:requests) and an ACCOUNTANT who
 * holds neither. `modules` is the calling suite's own `import.meta.glob("./**\/*.*s")`.
 *
 * The application is hand-seeded APPROVED with `quoteModeAtSubmission: "CASH"`, the same shape the SCRUM-567 suite
 * (`cashApplicationFinancierLeg.test.ts`) closes through the real `finalizeDeal`.
 */
import { convexTestWithComponents } from "./convexTest";
import schema from "../convex/schema";
import { api } from "../convex/_generated/api";
import type { Id } from "../convex/_generated/dataModel";
import { ALL_PERMISSIONS, PERMISSIONS } from "../convex/utils/permissions";

const SALESPERSON_PERMS = [
  PERMISSIONS.VIEW_SALES, PERMISSIONS.CREATE_FINANCE_APPLICATION, PERMISSIONS.REGISTER_VEHICLE_HANDOVER,
  PERMISSIONS.REGISTER_EXPECTED_PAYMENT, PERMISSIONS.VIEW_FINANCE,
];
const APPROVER_PERMS = [PERMISSIONS.VIEW_SALES, PERMISSIONS.APPROVE_REQUESTS, PERMISSIONS.VIEW_FINANCE];
const ACCOUNTANT_PERMS = [PERMISSIONS.VIEW_SALES, PERMISSIONS.MANAGE_FINANCE, PERMISSIONS.VIEW_FINANCE];

export async function seedCashApplicationDeal(
  tag: string,
  modules: Record<string, () => Promise<unknown>>,
  opts: { depositJod?: number; priceJod?: number; salespersonIsOwner?: boolean } = {}
) {
  const t = convexTestWithComponents(schema, modules as never);
  const now = Date.now();
  const orgId = await t.run((ctx) => ctx.db.insert("organizations", { name: `S968 ${tag}`, createdAt: now }));
  await t.run((ctx) => ctx.db.insert("subscriptions", { orgId, plan: "professional", status: "active", createdAt: now, updatedAt: now }));
  await t.run((ctx) => ctx.db.insert("orgSettings", { orgId, currency: "JOD", currencySymbol: "JD", enabledPaymentTypes: ["CASH"] }));

  const actor = async (name: string, roleName: string, permissions: string[], isSystemOwnerRole?: boolean) => {
    const userId = await t.run((ctx) => ctx.db.insert("users", { clerkId: `${tag}_${name}`, email: `${tag}.${name}@example.com`, name }));
    const roleId = await t.run((ctx) => ctx.db.insert("roles", { orgId, name: roleName, permissions, ...(isSystemOwnerRole ? { isSystemOwnerRole: true } : {}) }));
    const membershipId = await t.run((ctx) => ctx.db.insert("memberships", { orgId, userId, roleId }));
    return { userId, roleId, membershipId, as: t.withIdentity({ subject: `${tag}_${name}`, clerkId: `${tag}_${name}` }) };
  };
  const owner = await actor("owner", "OWNER", ALL_PERMISSIONS, true);
  const salesperson = opts.salespersonIsOwner ? owner : await actor("sales", "Salesperson", SALESPERSON_PERMS);
  const approver = await actor("approver", "Manager", APPROVER_PERMS);
  const accountant = await actor("accountant", "Accountant", ACCOUNTANT_PERMS);

  await owner.as.mutation(api.chartOfAccounts.initialize, { orgId });
  const fiscalYear = new Date().getUTCFullYear();
  await owner.as.mutation(api.accountingPeriods.create, {
    orgId, startDate: Date.UTC(fiscalYear, 0, 1), endDate: Date.UTC(fiscalYear, 11, 31, 23, 59, 59, 999), fiscalYear, periodNumber: 1,
  });
  const period = (await owner.as.query(api.accountingPeriods.list, { orgId }))[0];
  await owner.as.mutation(api.accountingPeriods.open, { orgId, periodId: period._id });

  const priceJod = opts.priceJod ?? 20000;
  const customerId = await t.run((ctx) => ctx.db.insert("customers", { orgId, firstName: "Cash", lastName: "Buyer" }));
  const vehicleId = await t.run((ctx) =>
    ctx.db.insert("vehicles", {
      orgId, vin: `VIN968${tag}`, make: "Toyota", model: "Camry", year: 2024, mileage: 0, color: "White", fuelType: "Petrol",
      transmission: "Automatic", sellingPrice: priceJod, status: "AVAILABLE", sourceType: "STOCK", purchasePrice: 17000, landedCostTotal: 0,
    } as never)
  );
  const quoteId = await owner.as.mutation(api.quotes.saveQuote, {
    orgId, customerId, vehicleId, vehiclePrice: priceJod, downPayment: 0, termMonths: 60,
  });
  const depositJod = opts.depositJod ?? 5000;
  let depositId: Id<"deposits"> | undefined;
  if (depositJod > 0) {
    depositId = (await owner.as.mutation(api.deposits.create, {
      orgId, quoteId, amount: depositJod, method: "CASH", idempotencyKey: crypto.randomUUID(),
    })) as Id<"deposits">;
  }
  const applicationId = await t.run(async (ctx) => {
    const quote = (await ctx.db.get(quoteId))!;
    const snapshot = {
      currency: "JOD", vehiclePrice: quote.vehiclePrice, downPayment: quote.downPayment, termMonths: quote.termMonths,
      executionFees: 0, commission: 0, profitRate: 5, insuranceRate: 0, gracePeriodMonths: 0,
      includesCommissionInDebt: false, totalFinancedAmount: quote.vehiclePrice, totalContractValue: quote.vehiclePrice,
      monthlyInstallment: quote.vehiclePrice / quote.termMonths, totalProfit: 0, takafulAmount: 0,
    };
    await ctx.db.patch(quoteId, { totalFinancedAmount: quote.vehiclePrice, customerQuotePricingSnapshot: snapshot });
    return ctx.db.insert("financeApplications", {
      orgId, quoteId, customerId, vehicleId, salespersonId: salesperson.userId, status: "APPROVED", quoteModeAtSubmission: "CASH",
      economicsCurrency: "JOD", targetSellingAmountMinor: 12_000_000, approvedDealerPurchaseAmountMinor: 11_000_000,
      financeCompanyFundedPortionMinor: 9_350_000, dealerContributionMinor: 1_650_000,
      customerQuotePricingSnapshot: snapshot, createdAt: Date.now(), updatedAt: Date.now(),
    });
  });
  return { t, orgId, owner, salesperson, approver, accountant, customerId, vehicleId, quoteId, applicationId, depositId, priceJod, depositJod };
}
export type SeededCashApplicationDeal = Awaited<ReturnType<typeof seedCashApplicationDeal>>;

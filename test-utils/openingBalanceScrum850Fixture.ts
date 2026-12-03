import { makeFunctionReference, type FunctionArgs } from "convex/server";
import { convexTestWithComponents, registerRateLimiter } from "./convexTest";
import { api } from "../convex/_generated/api";
import type { Id, TableNames } from "../convex/_generated/dataModel";
import schema from "../convex/schema";
import { inTurn } from "../convex/utils/transactionReadHeadroom";
import { supplierIdFor } from "./supplierFixture";

// Shared by the SCRUM-850 opening-balance maintenance suites (moved out of the single oversized test file).
const MODULE_GLOB = import.meta.glob("../convex/**/*.*s");
export type OpeningInput = FunctionArgs<typeof api.accountingCutover.draftOpeningBalance>;
export const requestVoid = 
makeFunctionReference<"mutation", { orgId: Id<"organizations">; draftId: Id<"openingBalanceDrafts">; reason: string }, null>("openingBalanceMaintenance:requestVoid");
export const approveVoid = 
makeFunctionReference<"mutation", { orgId: Id<"organizations">; draftId: Id<"openingBalanceDrafts"> }, { reversalJournalId: Id<"journalEntries"> }>("openingBalanceMaintenance:approveVoid");

export async function fixture(allFamilies = false) {
  const t = convexTestWithComponents(schema, MODULE_GLOB);
  registerRateLimiter(t);
  const ids = await t.run(async (ctx) => {
    const orgId = await ctx.db.insert("organizations", { name: "QA TEST SCRUM-850", createdAt: Date.now() });
    const ownerId = await ctx.db.insert("users", { clerkId: "s850-owner", email: "owner@example.test" });
    const reviewerId = await ctx.db.insert("users", { clerkId: "s850-reviewer", email: "reviewer@example.test" });
    const employeeId = await ctx.db.insert("users", { clerkId: "s850-employee", email: "employee@example.test" });
    const ownerRole = await ctx.db.insert("roles", { orgId, name: "OWNER", isSystemOwnerRole: true, permissions: [] });
    const reviewerRole = await ctx.db.insert("roles", { orgId, name: "ACCOUNTANT", permissions: ["view:finance", "manage:finance", "view:payroll", "manage:payroll", "view:cost_price", "view:reports"] });
    const employeeRole = await ctx.db.insert("roles", { orgId, name: "SALES", permissions: ["view:finance"] });
    await ctx.db.insert("memberships", { orgId, userId: ownerId, roleId: ownerRole });
    await ctx.db.insert("memberships", { orgId, userId: reviewerId, roleId: reviewerRole });
    await ctx.db.insert("memberships", { orgId, userId: employeeId, roleId: employeeRole });
    await ctx.db.insert("subscriptions", { orgId, plan: "professional", status: "active", createdAt: Date.now(), updatedAt: Date.now() });
    await ctx.db.insert("orgSettings", { orgId, currency: "JOD", currencySymbol: "JD", enabledPaymentTypes: ["CASH"] });
    const customerId = await ctx.db.insert("customers", { orgId, firstName: "Synthetic", lastName: "Customer" });
    return { orgId, ownerId, reviewerId, employeeId, reviewerRole, customerId };
  });
  const owner = t.withIdentity({ subject: "s850-owner" });
  const reviewer = t.withIdentity({ subject: "s850-reviewer" });
  const employee = t.withIdentity({ subject: "s850-employee" });
  await owner.mutation(api.chartOfAccounts.initialize, { orgId: ids.orgId });
  const year = new Date().getUTCFullYear();
  const asOfDate = Date.UTC(year, 0, 1);
  await owner.mutation(api.accountingPeriods.create, { orgId: ids.orgId, startDate: asOfDate,
    endDate: Date.UTC(year, 11, 31, 23, 59, 59, 999), fiscalYear: year, periodNumber: 1 });
  const [period] = await owner.query(api.accountingPeriods.list, { orgId: ids.orgId });
  if (!period) throw new Error("Missing period");
  await owner.mutation(api.accountingPeriods.open, { orgId: ids.orgId, periodId: period._id });
  const accounts = await owner.query(api.chartOfAccounts.list, { orgId: ids.orgId });
  function account(key: string) {
    const row = accounts.find((candidate) => candidate.systemKey === key);
    if (!row) throw new Error(`Missing system account ${key}`);
    return row._id;
  }
  const simple: OpeningInput = { orgId: ids.orgId, asOfDate, expectedCurrency: "JOD", lines: [
    { accountId: account("CASH_ON_HAND"), debitMinor: 200_003, creditMinor: 0 },
    { accountId: account("RETAINED_EARNINGS"), debitMinor: 0, creditMinor: 200_003 },
  ] };
  if (!allFamilies) return { t, owner, reviewer, employee, ...ids, period, asOfDate, account, payload: simple };

  const bankId = await owner.mutation(api.bankAccounts.create, { orgId: ids.orgId, name: "Synthetic bank", currency: "JOD", openingBalanceMinor: 0, openingBalanceDate: asOfDate, isReconciliationTarget: true });
  const partnerId = await owner.mutation(api.partnerEquity.add, { orgId: ids.orgId, partnerName: "Synthetic partner", idempotencyKey: "s850-partner" });
  await owner.mutation(api.vehicles.importBulk, { orgId: ids.orgId, acquisitionPosting: "OPENING_STOCK", importId: "s850-stock",
    vehicles: [{ rowId: 1, make: "Synthetic", model: "Opening", year: 2024, mileage: 0, color: "Gray", fuelType: "Petrol", transmission: "Automatic", sellingPrice: 2000, purchasePrice: 1000, sourceType: "STOCK", vin: "S850STOCK000001" }] });
  const vehicle = await t.run((ctx) => ctx.db.query("vehicles").withIndex("by_org", q => q.eq("orgId", ids.orgId)).unique());
  if (!vehicle) throw new Error("Missing imported stock");
  const otherAccount = await owner.mutation(api.chartOfAccounts.create, { orgId: ids.orgId, code: "S850-OTHER", name: "Synthetic other payable", type: "LIABILITY", normalBalance: "CREDIT" });
  const poolAccount = await owner.mutation(api.chartOfAccounts.create, { orgId: ids.orgId, code: "S850-POOL", name: "Synthetic unidentified pool", type: "LIABILITY", normalBalance: "CREDIT" });
  const payload: OpeningInput = { ...simple, lines: [
    { accountId: account("CASH_ON_HAND"), debitMinor: 200_003, creditMinor: 0 },
    { accountId: account("BANK_ACCOUNT"), bankAccountId: bankId, debitMinor: 300_003, creditMinor: 0 },
    { accountId: account("VEHICLE_INVENTORY"), debitMinor: 1_000_000, creditMinor: 0 },
    { accountId: account("ACCOUNTS_RECEIVABLE_CUSTOMERS"), debitMinor: 100_003, creditMinor: 0 },
    { accountId: account("EMPLOYEE_ADVANCES"), debitMinor: 110_003, creditMinor: 0 },
    { accountId: account("PREPAID_EXPENSES"), debitMinor: 120_003, creditMinor: 0 },
    { accountId: account("RECEIVABLE_FROM_SUPPLIERS"), debitMinor: 130_003, creditMinor: 0 },
    { accountId: account("ACCOUNTS_PAYABLE_SUPPLIERS"), debitMinor: 0, creditMinor: 140_003 },
    { accountId: otherAccount, debitMinor: 0, creditMinor: 150_003 },
    { accountId: account("COMMISSION_PAYABLE"), debitMinor: 0, creditMinor: 160_003 },
    { accountId: poolAccount, debitMinor: 0, creditMinor: 170_003 },
    { accountId: account("CUSTOMER_DEPOSITS_LIABILITY"), debitMinor: 0, creditMinor: 180_003 },
    { accountId: account("PARTNER_CAPITAL"), debitMinor: 0, creditMinor: 1_160_003 },
  ], allocations: [
    { kind: "VEHICLE_INVENTORY", rowKey: "stock", accountId: account("VEHICLE_INVENTORY"), vehicleId: vehicle._id, amountMinor: 1_000_000 },
    { kind: "CUSTOMER_RECEIVABLE", rowKey: "ar", accountId: account("ACCOUNTS_RECEIVABLE_CUSTOMERS"), customerId: ids.customerId, amountMinor: 100_003, title: "Synthetic receivable", dueDate: asOfDate },
    { kind: "EMPLOYEE_ADVANCE", rowKey: "advance", accountId: account("EMPLOYEE_ADVANCES"), userId: ids.employeeId, amountMinor: 110_003 },
    { kind: "PREPAID_EXPENSE", rowKey: "prepaid", accountId: account("PREPAID_EXPENSES"), amountMinor: 120_003, title: "Synthetic benefit", startYearMonth: `${year}-01`, termMonths: 12, expenseSystemKey: "RENT_EXPENSE", attestedUnexpiredBenefit: true },
    { kind: "SUPPLIER_RECOVERABLE", rowKey: "claim", accountId: account("RECEIVABLE_FROM_SUPPLIERS"), amountMinor: 130_003, counterpartyName: "Synthetic supplier", supplierId: await supplierIdFor(t, ids.orgId, "Synthetic supplier"), title: "Synthetic claim", purpose: "CLAIM" },
    { kind: "SUPPLIER_PAYABLE", rowKey: "ap", accountId: account("ACCOUNTS_PAYABLE_SUPPLIERS"), amountMinor: 140_003, counterpartyName: "Synthetic supplier", supplierId: await supplierIdFor(t, ids.orgId, "Synthetic supplier"), title: "Synthetic payable" },
    { kind: "OTHER_PAYABLE", rowKey: "other", accountId: otherAccount, amountMinor: 150_003, counterpartyName: "Synthetic creditor", title: "Synthetic other debt" },
    { kind: "EMPLOYEE_COMMISSION", rowKey: "commission", accountId: account("COMMISSION_PAYABLE"), userId: ids.employeeId, amountMinor: 160_003 },
    { kind: "UNALLOCATED_LIABILITY", rowKey: "pool", accountId: poolAccount, amountMinor: 170_003, purpose: "UNIDENTIFIED_RECEIPT", title: "Synthetic unknown pool" },
    { kind: "CUSTOMER_DEPOSIT", rowKey: "deposit", accountId: account("CUSTOMER_DEPOSITS_LIABILITY"), amountMinor: 180_003, customerId: ids.customerId, depositKind: "SECURITY", title: "Synthetic security" },
    { kind: "PARTNER_CAPITAL", rowKey: "capital", accountId: account("PARTNER_CAPITAL"), amountMinor: 1_160_003, partnerId },
  ] };
  return { t, owner, reviewer, employee, ...ids, period, asOfDate, account, payload };
}
export type Seed = Awaited<ReturnType<typeof fixture>>;

export async function entireDatabase(s: Seed) {
  return s.t.run(async (ctx) => {
    const tables: Record<string, unknown> = {};
    await inTurn(Object.keys(schema.tables) as TableNames[], async (table) => {
      tables[table] = await ctx.db.query(table).collect();
    });
    tables._scheduled_functions = await ctx.db.system.query("_scheduled_functions").collect();
    return tables;
  });
}
export async function posted(s: Seed) {
  const { draftId } = await s.owner.mutation(api.accountingCutover.draftOpeningBalance, s.payload);
  const draft = await s.t.run(async (ctx) => {
    const id = ctx.db.normalizeId("openingBalanceDrafts", draftId);
    return id ? ctx.db.get(id) : null;
  });
  if (!draft || draft._id !== draftId) throw new Error("Missing opening draft");
  await s.reviewer.mutation(api.accountingCutover.approveOpeningBalance, { expectedVersion: 0, orgId: s.orgId, draftId: draft._id });
  return draft._id;
}
export async function request(s: Seed, draftId: Id<"openingBalanceDrafts">) {
  return s.owner.mutation(requestVoid, { orgId: s.orgId, draftId, reason: "Replace documented opening error" });
}

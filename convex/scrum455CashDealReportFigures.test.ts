/**
 * SCRUM-455 F-1: a completed cash deal shows the same figures as the same car sold standalone.
 *
 * Invariant (docs/adr/2026-12-05-scrum455-cash-deal-report-figures.md): for one completed single-car cash sale of a showroom
 * car, the report row, the deal page (`dealOverview.financedDealOverview`) and the journal agree on sale price, cost, profit
 * before commissions and profit, whether the sale closed standalone or through a cash application. A cost that cannot be
 * stated withholds the profit with its reason; it never yields a partial figure. A cancelled sale shows no profit.
 *
 * The cash applications here carry NO approved dealer purchase amount, as production's do (the shared fixture seeds one
 * for other suites; `productionShaped` removes it). Every deal is closed by the REAL `finalizeDeal`.
 *
 * No pilot switch is mocked. Evidence boundary: convex-test (serialized; proves rules, not OCC or production data).
 */
import { describe, expect, test, vi } from "vitest";
import { seedCashApplicationDeal, type SeededCashApplicationDeal } from "../test-utils/cashApplicationDealFixture";
import { payFullPriceByDeposit, seedCashDealer } from "../test-utils/cashDealerFixture";
import { api } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import type { MutationCtx } from "./_generated/server";
import { completeSale } from "./utils/saleCompletion";

vi.mock("./rateLimit", () => ({
  rateLimiter: { limit: vi.fn().mockResolvedValue({ ok: true }), check: vi.fn().mockResolvedValue({ ok: true, retryAfter: 0 }) },
  checkTenantWriteLimit: vi.fn().mockResolvedValue({ ok: true, retryAfter: 0 }),
}));

const MODULES = import.meta.glob("./**/*.*s");
const DAY = 86_400_000;
const SCALE = 1_000; // JOD has three decimals
let counter = 0;
const key = () => `k455f1-${++counter}`;

/** What production's cash applications look like: no bank figures at all. */
const productionShaped = (s: SeededCashApplicationDeal) =>
  s.t.run((ctx) => ctx.db.patch(s.applicationId, {
    approvedDealerPurchaseAmountMinor: undefined, financeCompanyFundedPortionMinor: undefined, dealerContributionMinor: undefined,
  }));

/**
 * The application the product really creates: `applications.createFromQuote` writes its price fields from the quote, where the
 * shared fixture hand-seeds a 12,000 target for a 20,000 car. The fixture's own row is replaced by the real one.
 */
async function replaceWithCreateFromQuoteApplication(s: SeededCashApplicationDeal) {
  await s.t.run((ctx) => ctx.db.delete(s.applicationId));
  await s.t.run((ctx) => ctx.db.patch(s.quoteId, { mode: "CASH" })); // a cash quote: the application records it at submission
  const applicationId = await s.owner.as.mutation(api.applications.createFromQuote, { orgId: s.orgId, quoteId: s.quoteId });
  await s.t.run((ctx) => ctx.db.patch(applicationId, { status: "APPROVED", salespersonId: s.salesperson.userId }));
  s.applicationId = applicationId;
}

type Consign = (s: { t: SeededCashApplicationDeal["t"]; orgId: Id<"organizations">; vehicleId: Id<"vehicles"> }, userId: Id<"users">) => Promise<void>;
type DealOptions = { commission?: "PENDING"; cost?: "PAID"; real?: true; legalInvoiceMinor?: number; consigned?: Consign };

async function readyCashDeal(tag: string, opts: DealOptions = {}) {
  // A consigned car has no unpaid-balance approval (stock vehicles only), so it is paid in full before the handover.
  // A consigned deal models an application that existed before SCRUM-1098 (seeded directly, as legacy data): createFromQuote now refuses a cash deal for a SOURCED car.
  const s = await seedCashApplicationDeal(tag, MODULES, opts.consigned ? { depositJod: 20_000 } : {});
  if (opts.real) await replaceWithCreateFromQuoteApplication(s);
  await productionShaped(s);
  await opts.consigned?.(s, s.owner.userId);
  if (opts.commission !== "PENDING") {
    await s.t.run(async (ctx) => {
      const settings = (await ctx.db.query("orgSettings").collect())[0];
      await ctx.db.patch(settings._id, { commissionMode: "AUTO_MEMBER" });
      await ctx.db.patch(s.salesperson.membershipId, { commissionRate: 5 });
    });
  }
  await s.t.run((ctx) => ctx.db.patch(s.applicationId, { expectedPaymentDate: Date.now() + 14 * DAY, expectedPaymentMethod: "CASH" }));
  if (!opts.consigned) {
    const approvalId = await s.salesperson.as.mutation(api.cashSaleBalanceApprovals.requestBalanceApproval, {
      orgId: s.orgId, applicationId: s.applicationId, reason: "Customer pays the balance on delivery", idempotencyKey: key(),
    });
    await s.approver.as.mutation(api.cashSaleBalanceApprovals.decideBalanceApproval, {
      orgId: s.orgId, approvalId, status: "APPROVED", idempotencyKey: key(),
    });
  }
  const economicsStamp = await s.owner.as.query(api.applications.handoverStamp, { orgId: s.orgId, applicationId: s.applicationId });
  await s.salesperson.as.mutation(api.applications.registerVehicleHandover, {
    orgId: s.orgId, applicationId: s.applicationId, economicsStamp: economicsStamp ?? undefined,
  });
  const args = { orgId: s.orgId, applicationId: s.applicationId };
  if (opts.legalInvoiceMinor !== undefined) {
    await s.owner.as.mutation(api.financeDealCosts.recordLegalInvoice, {
      ...args, legalInvoiceAmountMinor: opts.legalInvoiceMinor, legalInvoiceNumber: "INV-455-1", legalInvoiceDate: Date.now() - DAY, issuedTo: "CUSTOMER",
    });
  }
  if (opts.cost === "PAID") {
    const amountMinor = 14_500;
    const feeId = await s.owner.as.mutation(api.financeDealCosts.recordDealFee, {
      ...args, feeType: "LICENSING", paidBy: "DEALER", paidTo: "GOVERNMENT", accountingTreatment: "OWNERSHIP_TRANSFER_EXPENSE",
      deductedFromSettlement: false, actualAmountMinor: amountMinor, expectedCurrency: "JOD", idempotencyKey: key(),
    });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
    try {
      await s.owner.as.mutation(api.financeDealCosts.recordDirectFeePayment, {
        orgId: s.orgId, feeId, method: "CASH", paidAt: Date.now(), expectedAmountMinor: amountMinor, idempotencyKey: key(),
      });
      await s.t.finishAllScheduledFunctions(vi.runAllTimers);
    } finally {
      vi.useRealTimers();
    }
    await s.owner.as.mutation(api.financeDealCosts.reconcileDealFee, {
      orgId: s.orgId, feeId, notes: "Matched the receipt and the posted cash payment.", expectedActualAmountMinor: amountMinor,
      expectedActualEvidenceRevision: 0,
    });
  } else {
    const expectedVersion = await s.salesperson.as.mutation(api.cashDealCloseout.declareNoCosts, args);
    await s.approver.as.mutation(api.cashDealCloseout.confirmNoCosts, { ...args, expectedVersion });
  }
  return s;
}

async function finalizedCashDeal(tag: string, opts: DealOptions = {}) {
  const s = await readyCashDeal(tag, opts);
  await s.owner.as.mutation(api.applications.finalizeDeal, { orgId: s.orgId, applicationId: s.applicationId, idempotencyKey: key() });
  const app = (await s.t.run((ctx) => ctx.db.get(s.applicationId)))!;
  return { s, saleId: app.finalizedSaleId as Id<"sales"> };
}

/** The same car, same price, same cost, completed through the standalone cash completion (no application). */
async function standaloneCashSale(tag: string, opts: { commission?: "PENDING"; consigned?: Consign } = {}) {
  const s = await seedCashDealer(tag, MODULES);
  await opts.consigned?.(s, s.userId);
  await s.t.run(async (ctx) => {
    if (opts.commission !== "PENDING") {
      await ctx.db.patch((await ctx.db.query("orgSettings").collect())[0]._id, { commissionMode: "AUTO_MEMBER" });
      await ctx.db.patch((await ctx.db.query("memberships").collect())[0]._id, { commissionRate: 5 });
    }
    const role = (await ctx.db.query("roles").collect())[0];
    await ctx.db.patch(role._id, { permissions: [...role.permissions, "view:reports", "view:cost_price", "view:commissions"] });
  });
  const quoteId = await payFullPriceByDeposit(s.asUser, { orgId: s.orgId, customerId: s.customerId, vehicleId: s.vehicleId, price: 20_000 });
  const saleId = await s.t.run((ctx) => completeSale(ctx as unknown as MutationCtx, {
    orgId: s.orgId, vehicleId: s.vehicleId, customerId: s.customerId, salespersonId: s.userId, salePrice: 20_000, saleDate: Date.now(),
    status: "COMPLETED", financingType: "CASH", actorId: s.userId, quoteId, depositResolution: { treatment: "APPLY_TO_DEALER_AMOUNT" },
  }));
  return { s, saleId };
}

/** The row `getSalesAndProfitReport` serves for one sale: only the figures the invariant names. */
async function reportRow(
  t: SeededCashApplicationDeal["t"], as: { query: SeededCashApplicationDeal["owner"]["as"]["query"] },
  orgId: Id<"organizations">, saleId: Id<"sales">,
) {
  const sale = (await t.run((ctx) => ctx.db.get(saleId)))!;
  const report = await as.query(api.reports.getSalesAndProfitReport, { orgId, startDate: sale.saleDate - 1, endDate: sale.saleDate + 1 });
  const row = report?.sales.find((candidate) => candidate._id === saleId);
  if (!row) throw new Error("The sale is not in the report");
  return {
    salePrice: row.salePrice, vehicleCost: row.vehicleCost, totalCost: row.totalCost, netProfit: row.netProfit,
    netProfitAfterCommissions: row.netProfitAfterCommissions, profitUnavailableReason: row.profitUnavailableReason,
  };
}

/** Revenue minus cost of sale and every expense the journal holds for the org, in minor units: the books' own profit. */
async function journalProfitMinor(t: SeededCashApplicationDeal["t"], orgId: Id<"organizations">) {
  return t.run(async (ctx) => {
    const accounts = new Map((await ctx.db.query("chartOfAccounts").collect()).filter((a) => a.orgId === orgId).map((a) => [a._id, a.type]));
    let profit = 0;
    for (const line of await ctx.db.query("journalLines").collect()) {
      if (line.orgId !== orgId) continue;
      const type = accounts.get(line.accountId);
      if (type === "REVENUE" || type === "OTHER_INCOME") profit += line.creditMinor - line.debitMinor;
      if (type === "COGS" || type === "EXPENSE" || type === "OTHER_EXPENSE") profit -= line.debitMinor - line.creditMinor;
    }
    return profit;
  });
}

const dealPage = async (s: SeededCashApplicationDeal) => {
  const overview = await s.owner.as.query(api.dealOverview.financedDealOverview, { orgId: s.orgId, applicationId: s.applicationId });
  return {
    profit: overview?.financialSummary?.profit, before: overview?.financialSummary?.profitBeforeCommissions,
    price: overview?.financialSummary?.customerSalePrice,
  };
};
const minorOf = (major: number | null) => Math.round((major ?? Number.NaN) * SCALE);

describe("SCRUM-455 F-1: a completed cash deal reports the figures its standalone twin reports", () => {
  test("costless: report row, deal page and journal agree with the standalone sale of the same car", async () => {
    const alone = await standaloneCashSale("par_alone");
    const aloneRow = await reportRow(alone.s.t, alone.s.asUser, alone.s.orgId, alone.saleId);
    const { s, saleId } = await finalizedCashDeal("par_deal");

    const row = await reportRow(s.t, s.owner.as, s.orgId, saleId);
    const page = await dealPage(s);

    const commission = (await s.t.run((ctx) => ctx.db.get(saleId)))!.commissionAmount!;

    expect(aloneRow).toMatchObject({ salePrice: 20_000, vehicleCost: 17_000, totalCost: 17_000, netProfit: 3_000, profitUnavailableReason: null });
    expect(commission).toBeGreaterThan(0); // the commission is deducted once, so the figure below is not vacuously the pre-commission one
    expect(aloneRow.netProfitAfterCommissions).toBe(3_000 - commission);
    expect(row).toEqual(aloneRow);
    expect(page.before).toMatchObject({ available: true, amountMinor: 3_000 * SCALE });
    expect(page.profit).toMatchObject({ available: true, amountMinor: minorOf(row.netProfitAfterCommissions) });
    expect(await journalProfitMinor(s.t, s.orgId)).toBe(minorOf(row.netProfitAfterCommissions));
  });

  test("a commission still pending shows the same on the cash deal as on the standalone sale: profit before commissions, none after", async () => {
    const alone = await standaloneCashSale("pend_alone", { commission: "PENDING" });
    const aloneRow = await reportRow(alone.s.t, alone.s.asUser, alone.s.orgId, alone.saleId);
    const { s, saleId } = await finalizedCashDeal("pend_deal", { commission: "PENDING" });

    const row = await reportRow(s.t, s.owner.as, s.orgId, saleId);
    const page = await dealPage(s);

    expect(aloneRow).toMatchObject({ netProfit: 3_000, netProfitAfterCommissions: null });
    expect(row).toEqual(aloneRow);
    expect(page.before).toMatchObject({ available: true, amountMinor: 3_000 * SCALE });
    expect(page.profit).toEqual({ available: false, reason: "CommissionsPending" });
  });

  test("one dealer-borne handover cost is counted exactly once, in the report, on the deal page and in the journal", async () => {
    const { s, saleId } = await finalizedCashDeal("par_cost", { cost: "PAID" });

    const row = await reportRow(s.t, s.owner.as, s.orgId, saleId);
    const page = await dealPage(s);
    const commission = (await s.t.run((ctx) => ctx.db.get(saleId)))!.commissionAmount!;
    const beforeMinor = 3_000 * SCALE - 14_500;
    const afterMinor = beforeMinor - minorOf(commission);

    expect(row).toMatchObject({ salePrice: 20_000, vehicleCost: 17_000, netProfit: 2_985.5, profitUnavailableReason: null });
    expect(minorOf(row.netProfitAfterCommissions)).toBe(afterMinor);
    expect(page.before).toMatchObject({ available: true, amountMinor: beforeMinor });
    expect(page.profit).toMatchObject({ available: true, amountMinor: afterMinor });
    expect(await journalProfitMinor(s.t, s.orgId)).toBe(afterMinor);
    // No vehicle expense row was written for the cost: the deal line is its only record, so it cannot be counted twice.
    expect(await s.t.run((ctx) => ctx.db.query("expenses").collect())).toHaveLength(0);
  });

  test("a dealer-borne cost still awaiting its actual withholds the profit with a reason, on both screens", async () => {
    const { s, saleId } = await finalizedCashDeal("par_awaiting");
    await s.t.run((ctx) => ctx.db.insert("financeDealFees", {
      orgId: s.orgId, applicationId: s.applicationId, feeType: "LICENSING", currency: "JOD", estimatedAmountMinor: 5_000,
      paidBy: "DEALER", paidTo: "GOVERNMENT", accountingTreatment: "OWNERSHIP_TRANSFER_EXPENSE",
      includedInQuotation: false, deductedFromSettlement: false, refundable: false, source: "MANUAL", createdBy: s.owner.userId, createdAt: Date.now(), updatedAt: Date.now(),
    } as never));

    const row = await reportRow(s.t, s.owner.as, s.orgId, saleId);
    const page = await dealPage(s);

    expect(row).toMatchObject({ netProfit: null, netProfitAfterCommissions: null, profitUnavailableReason: "ExpensesAwaitingActual" });
    expect(page.profit).toEqual({ available: false, reason: "ExpensesAwaitingActual" });
    // The deal page serves the before-commissions working only when it is a figure; the report row above names the reason.
    expect(page.before).toBeUndefined();
  });

  test("a cost in another currency withholds the profit with its reason, never a partial figure", async () => {
    const { s, saleId } = await finalizedCashDeal("par_mixed");
    await s.t.run((ctx) => ctx.db.insert("financeDealFees", {
      orgId: s.orgId, applicationId: s.applicationId, feeType: "LICENSING", currency: "USD", actualAmountMinor: 5_000,
      paidBy: "DEALER", paidTo: "GOVERNMENT", accountingTreatment: "OWNERSHIP_TRANSFER_EXPENSE",
      includedInQuotation: false, deductedFromSettlement: false, refundable: false, source: "MANUAL", createdBy: s.owner.userId, createdAt: Date.now(), updatedAt: Date.now(),
    } as never));

    const row = await reportRow(s.t, s.owner.as, s.orgId, saleId);
    const page = await dealPage(s);

    expect(row).toMatchObject({ netProfit: null, profitUnavailableReason: "ExpensesMixedDenomination" });
    expect(page.profit).toEqual({ available: false, reason: "ExpensesMixedDenomination" });
  });

  test("a cancelled sale shows no profit on the deal page", async () => {
    const { s, saleId } = await finalizedCashDeal("par_cancel");
    await s.t.run((ctx) => ctx.db.patch(saleId, { status: "CANCELLED" }));

    const page = await dealPage(s);

    expect(page.profit).toEqual({ available: false, reason: "DealCancelled" });
  });

  test("a cash deal created from its quote shows on the deal page the one sale price the sale and the report carry", async () => {
    const { s, saleId } = await finalizedCashDeal("price_real", { real: true });

    const sale = (await s.t.run((ctx) => ctx.db.get(saleId)))!;
    const row = await reportRow(s.t, s.owner.as, s.orgId, saleId);
    const page = await dealPage(s);

    expect(sale.salePrice).toBe(20_000);
    expect(row.salePrice).toBe(20_000);
    expect(page.price).toMatchObject({ amountMinor: 20_000 * SCALE });
  });

  test("a legal invoice for another amount does not give a completed cash deal a second sale price on the deal page", async () => {
    const { s, saleId } = await finalizedCashDeal("price_invoice", { real: true, legalInvoiceMinor: 20_500_000 });

    const sale = (await s.t.run((ctx) => ctx.db.get(saleId)))!;
    const row = await reportRow(s.t, s.owner.as, s.orgId, saleId);
    const page = await dealPage(s);

    expect(sale.salePrice).toBe(20_000);
    expect(row.salePrice).toBe(20_000);
    expect(page.price).toEqual({ amountMinor: 20_000 * SCALE, basis: "SALE_PRICE" });
  });

  test("a finance viewer without cost access sees the sale price on the deal page and the list row, and still no profit or cost", async () => {
    const { s } = await finalizedCashDeal("price_noncost", { real: true, legalInvoiceMinor: 20_500_000 });
    const viewer = await s.t.run(async (ctx) => {
      const userId = await ctx.db.insert("users", { clerkId: "noncost_finance", email: "noncost.finance@example.com", name: "Finance viewer" });
      const roleId = await ctx.db.insert("roles", { orgId: s.orgId, name: "Finance viewer", permissions: ["view:sales", "view:finance", "view:finance_applications"] });
      await ctx.db.insert("memberships", { orgId: s.orgId, userId, roleId });
      return userId;
    });
    expect(viewer).toBeTruthy();
    const as = s.t.withIdentity({ subject: "noncost_finance", clerkId: "noncost_finance" });

    const overview = await as.query(api.dealOverview.financedDealOverview, { orgId: s.orgId, applicationId: s.applicationId });
    const row = await as.query(api.dealListRow.figures, { orgId: s.orgId, deal: { kind: "APPLICATION", applicationId: s.applicationId } });

    expect(overview?.financialSummary?.customerSalePrice).toEqual({ amountMinor: 20_000 * SCALE, basis: "SALE_PRICE" });
    expect(overview?.financialSummary?.profit).toEqual({ available: false, reason: "CostAccessRequired" });
    expect(overview?.financialSummary?.profitBeforeCommissions).toBeUndefined();
    expect(overview?.vehicleCostBasis).toBeNull();
    expect(overview?.dealerPreparation).toBeNull();
    expect(row).toMatchObject({ sellingPriceMinor: 20_000 * SCALE, sellingPriceReason: null, netProfitMinor: null, netProfitReason: "CostAccessRequired" });
  });

  test("a cash deal on a consigned car that existed before SCRUM-1098 (created directly, as legacy data) still reports and shows the standalone figures", async () => {
    const consign: Consign = async (s, userId) => {
      await s.t.run(async (ctx) => {
        const supplierId = await ctx.db.insert("suppliers", {
          orgId: s.orgId, displayName: "Amman Importer Co", displayNameKey: "amman importer co", status: "ACTIVE", version: 1, origin: "MANUAL",
          createdBy: userId, createdAt: Date.now(), updatedBy: userId, updatedAt: Date.now(),
        });
        await ctx.db.patch(s.vehicleId, {
          sourceType: "SOURCED", sourcedSupplierId: supplierId, sourcedFromName: "Amman Importer Co", sourceCost: 17_000, purchasePrice: undefined,
        });
      });
    };
    const alone = await standaloneCashSale("cons_alone", { consigned: consign });
    const aloneRow = await reportRow(alone.s.t, alone.s.asUser, alone.s.orgId, alone.saleId);
    const { s, saleId } = await finalizedCashDeal("cons_deal", { consigned: consign });

    const row = await reportRow(s.t, s.owner.as, s.orgId, saleId);
    const page = await dealPage(s);

    expect(aloneRow.profitUnavailableReason).toBeNull();
    // Not vacuous: both cars really are consigned, and each sale opened the supplier's claim.
    for (const side of [alone.s, s]) {
      expect(await side.t.run((ctx) => ctx.db.query("vehicles").collect())).toEqual([expect.objectContaining({ sourceType: "SOURCED" })]);
      expect((await side.t.run((ctx) => ctx.db.query("vehicleSupplierPayables").collect())).length).toBeGreaterThan(0);
    }
    expect(row).toEqual(aloneRow);
    expect(page.profit).toMatchObject({ available: true, amountMinor: minorOf(row.netProfitAfterCommissions) });
    expect(page.before).toMatchObject({ available: true, amountMinor: minorOf(row.netProfit) });
  });

  async function expectNotRerouted(financingType: "FINANCED" | "LEASE") {
    const { s, saleId } = await finalizedCashDeal(`par_fin_${financingType}`);
    await s.t.run((ctx) => ctx.db.patch(saleId, { financingType }));

    const row = await reportRow(s.t, s.owner.as, s.orgId, saleId);
    const page = await dealPage(s);

    // The financed derivation still wants the bank's approved purchase amount, which this application never had.
    expect(row).toMatchObject({ netProfit: null, profitUnavailableReason: "NoApprovedPurchaseAmount" });
    expect(page.profit).toMatchObject({ available: false, reason: "NoApprovedPurchaseAmount" });
  }

  test("a FINANCED sale of the same application is not rerouted: its figures stay on the financed path", () => expectNotRerouted("FINANCED"));

  test("a LEASE sale of the same application is not rerouted: its figures stay on the financed path", () => expectNotRerouted("LEASE"));
});

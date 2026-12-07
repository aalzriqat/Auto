/**
 * SCRUM-1098: `applications.createFromQuote` refuses a CASH deal for a SOURCED (consigned) car, server-side
 * (docs/adr/2026-12-07-scrum1098-cash-deal-refuses-consigned-car.md; owner ruling SCRUM-455#c25282).
 *
 * Invariant: no cash deal exists for a SOURCED car. A cash deal is exactly `isCashDealApplication` (a quote with no finance
 * company); nothing else decides it. The refusal is coded, localized and thrown before any write. Controls: a financed deal for
 * the same SOURCED car, and a cash deal for a STOCK car, are unchanged. The three older uncoded refusals now carry codes with
 * their English text unchanged.
 *
 * Every row is built through public doors except the second car and the in-flight duplicate, which are plain inserts. No pilot
 * switch is mocked. Evidence boundary: convex-test (serialized; proves rules, not OCC or production data).
 */
import { describe, expect, test, vi } from "vitest";
import { api } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { newApplication, seedFinancedDealership } from "../test-utils/financedDealFixture";
import { addStockCar, MANAGER_PERMS, openCashDeal, refusalOf, SALES_PERMS, type CashDealership } from "../test-utils/scrum455CashDealFixture";
import { ALL_PERMISSIONS } from "./utils/permissions";

vi.mock("./rateLimit", () => ({
  rateLimiter: { limit: vi.fn().mockResolvedValue({ ok: true }), check: vi.fn().mockResolvedValue({ ok: true, retryAfter: 0 }) },
  checkTenantWriteLimit: vi.fn().mockResolvedValue({ ok: true, retryAfter: 0 }),
}));

const MODULES = import.meta.glob("./**/*.*s");
const CODE = "CASH_DEAL_SOURCED_VEHICLE_REFUSED";
const CONSIGNED_MESSAGE = "A consigned car cannot be sold through a cash deal. Use Submit Sale for this car. Nothing has been changed.";

/** An organization whose seeded car is SOURCED (consigned), with a SALES user who may open cash deals. */
async function consignmentDealership(tag: string) {
  const s = await seedFinancedDealership(tag, {
    modules: MODULES, ownerPerms: ALL_PERMISSIONS, label: "S1098", vinPrefix: "VIN1098", sourced: true, commissionMode: "AUTO_MEMBER",
    actors: { sales: SALES_PERMS, manager: MANAGER_PERMS },
  });
  const cashQuote = (vehicleId: Id<"vehicles">) =>
    s.actors.sales.as.mutation(api.quotes.saveQuote, {
      orgId: s.orgId, customerId: s.customerId, vehicleId, vehiclePrice: 12_500, downPayment: 0, termMonths: 0, mode: "CASH",
    });
  return { s, cashQuote };
}

/** Row counts of every table `createFromQuote` writes to (the application, its log and documents, the commitment and reservation). */
async function writtenRows(s: Awaited<ReturnType<typeof consignmentDealership>>["s"]) {
  return s.t.run(async (ctx) => ({
    applications: (await ctx.db.query("financeApplications").collect()).length,
    statusLog: (await ctx.db.query("applicationStatusLog").collect()).length,
    documents: (await ctx.db.query("applicationDocuments").collect()).length,
    commitmentRoots: (await ctx.db.query("commitmentRoots").collect()).length,
    commitmentClaims: (await ctx.db.query("vehicleCommitmentClaims").collect()).length,
    reservations: (await ctx.db.query("vehicleReservations").collect()).length,
  }));
}

describe("SCRUM-1098 createFromQuote: a cash deal for a consigned car", () => {
  test("A: a CASH quote for a SOURCED car is refused with its code and writes nothing", async () => {
    const { s, cashQuote } = await consignmentDealership("a");
    await s.owner.as.mutation(api.documents.addRule, { orgId: s.orgId, documentName: "National ID", isRequired: true });
    const quoteId = await cashQuote(s.vehicleId);
    const before = await writtenRows(s);

    const refused = await refusalOf(s.actors.sales.as.mutation(api.applications.createFromQuote, { orgId: s.orgId, quoteId }));

    expect(refused).toEqual({ code: CODE, message: CONSIGNED_MESSAGE });
    expect(await writtenRows(s)).toEqual(before);
    expect(before.applications).toBe(0);
  });

  test("A2: the refusal is the same for the owner (no role is exempt)", async () => {
    const { s, cashQuote } = await consignmentDealership("a2");
    const quoteId = await cashQuote(s.vehicleId);

    const refused = await refusalOf(s.owner.as.mutation(api.applications.createFromQuote, { orgId: s.orgId, quoteId }));

    expect(refused?.code).toBe(CODE);
    expect((await writtenRows(s)).applications).toBe(0);
  });

  test("control B: a FINANCED quote for the same SOURCED car still creates its application", async () => {
    const { s } = await consignmentDealership("b");

    const { applicationId } = await newApplication(s);

    const row = await s.t.run((ctx) => ctx.db.get(applicationId));
    expect(row?.vehicleId).toBe(s.vehicleId);
    expect(row?.companyId).toBe(s.companyId);
    expect((await writtenRows(s)).applications).toBe(1);
  });

  test("control C: a CASH quote for a STOCK car in the same organization still creates its cash deal", async () => {
    const { s } = await consignmentDealership("c");
    const stockCarId = await addStockCar(s, "VIN1098STOCKC");

    const { applicationId } = await openCashDeal(s as unknown as CashDealership, stockCarId);

    const row = await s.t.run((ctx) => ctx.db.get(applicationId));
    expect(row?.vehicleId).toBe(stockCarId);
    expect(row?.companyId).toBeUndefined();
    expect((await writtenRows(s)).applications).toBe(1);
  });
});

describe("SCRUM-1098 createFromQuote: the three older refusals now carry codes, English text unchanged", () => {
  test("D1: a quote with more than one vehicle", async () => {
    const { s } = await consignmentDealership("d1");
    const second = await addStockCar(s, "VIN1098STOCKD1");
    const quoteId = await s.actors.sales.as.mutation(api.quotes.saveQuote, {
      orgId: s.orgId, customerId: s.customerId, vehicleId: second, vehiclePrice: 25_000, downPayment: 0, termMonths: 0, mode: "CASH",
      vehicleItems: [{ vehicleId: second, unitPrice: 12_500 }, { vehicleId: s.vehicleId, unitPrice: 12_500 }],
    });

    const refused = await refusalOf(s.actors.sales.as.mutation(api.applications.createFromQuote, { orgId: s.orgId, quoteId }));

    expect(refused).toEqual({ code: "APPLICATION_SINGLE_VEHICLE_ONLY", message: "Finance applications currently support exactly one vehicle." });
  });

  test("D2: an application already exists for the quote", async () => {
    const { s } = await consignmentDealership("d2");
    const { quoteId } = await newApplication(s);

    const refused = await refusalOf(s.owner.as.mutation(api.applications.createFromQuote, { orgId: s.orgId, quoteId }));

    expect(refused).toEqual({ code: "APPLICATION_ALREADY_EXISTS_FOR_QUOTE", message: "An application already exists for this quote." });
  });

  test("D3: the vehicle already has an active application", async () => {
    const { s } = await consignmentDealership("d3");
    await newApplication(s);
    const secondQuoteId = await s.owner.as.mutation(api.quotes.saveQuote, {
      orgId: s.orgId, customerId: s.customerId, vehicleId: s.vehicleId, vehiclePrice: 12_500, downPayment: 0, termMonths: 48,
      mode: "CONFIGURED_FINANCE_COMPANY", companyId: s.companyId, customerEligibilityStatusIds: [s.customerStatusId], totalFinancedAmount: 12_500,
    });

    const refused = await refusalOf(s.owner.as.mutation(api.applications.createFromQuote, { orgId: s.orgId, quoteId: secondQuoteId }));

    expect(refused).toEqual({
      code: "VEHICLE_HAS_ACTIVE_APPLICATION",
      message: "This vehicle already has an active finance application. Cancel it before starting a new one.",
    });
  });
});

/**
 * SCRUM-455 PR 1 parity (B7, F-B): a single-car cash sale run as a REAL cash deal posts exactly what the same sale completed standalone posts.
 *
 * Invariant (docs/adr/2026-12-05-scrum455-cash-deal-without-finance-steps.md): for one showroom-owned car sold for cash by one
 * salesperson, the journal lines (account, amount, date), the report figures and the commission amount are the same on both paths.
 *
 * Path (a): the SALES user opens the deal with `createFromQuote`; a different MANAGER reviews and approves; the no-cost closeout is
 * declared and confirmed; the expected payment is registered; the vehicle is handed over on day D; the MANAGER finalizes on D+3,
 * across a month boundary with both periods OPEN. Path (b): the same SALES user completes the same-priced sale through
 * `sales.completeFromQuote` on day D. Only `Date` is faked (the clock); no status, stage or row is patched except splitting the
 * single seeded period into November and December. Evidence boundary: convex-test (serialized; proves rules, not OCC).
 */
import { afterEach, describe, expect, test, vi } from "vitest";
import { api } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import {
  addStockCar, approveByManager, CASH_PRICE_JOD, cashQuotePaidInFull, finalizeByManager, openCashDeal, railOf, readyToFinalize,
  seedCashDealership, type CashDealership,
} from "../test-utils/scrum455CashDealFixture";

vi.mock("./rateLimit", () => ({
  rateLimiter: { limit: vi.fn().mockResolvedValue({ ok: true }), check: vi.fn().mockResolvedValue({ ok: true, retryAfter: 0 }) },
  checkTenantWriteLimit: vi.fn().mockResolvedValue({ ok: true, retryAfter: 0 }),
}));

const MODULES = import.meta.glob("./**/*.*s");
const DAY = 86_400_000;
const D = Date.UTC(2026, 10, 29, 10, 0, 0); // 29 November 2026
const FINALIZE_DAY = D + 3 * DAY; // 2 December: the next month

afterEach(() => vi.useRealTimers());

/** Splits the one seeded year-long period into an OPEN November period and an OPEN December one. */
async function splitIntoNovemberAndDecember(s: CashDealership) {
  await s.t.run(async (ctx) => {
    const year = (await ctx.db.query("accountingPeriods").first())!;
    await ctx.db.patch(year._id, { startDate: Date.UTC(2026, 0, 1), endDate: Date.UTC(2026, 10, 30, 23, 59, 59, 999), periodNumber: 1 });
    await ctx.db.insert("accountingPeriods", {
      orgId: s.orgId, startDate: Date.UTC(2026, 11, 1), endDate: Date.UTC(2026, 11, 31, 23, 59, 59, 999), fiscalYear: year.fiscalYear,
      periodNumber: 2, status: "OPEN", createdAt: Date.now(),
    });
  });
}

const lineIds = async (s: CashDealership) =>
  new Set((await s.t.run(async (ctx) => (await ctx.db.query("journalLines").collect()).map((line) => line._id as string))));

/** The journal lines written since `before`, as comparable facts: account, amounts, accounting date. */
async function linesSince(s: CashDealership, before: Set<string>) {
  const lines = (await s.t.run((ctx) => ctx.db.query("journalLines").collect())).filter((line) => !before.has(line._id));
  return lines
    .map((line) => ({ accountId: line.accountId as string, debitMinor: line.debitMinor, creditMinor: line.creditMinor, accountingDate: line.accountingDate }))
    .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
}

async function reportRow(s: CashDealership, saleId: Id<"sales">) {
  const report = await s.owner.as.query(api.reports.getSalesAndProfitReport, { orgId: s.orgId, startDate: D - DAY, endDate: FINALIZE_DAY + DAY });
  const row = report?.sales.find((candidate) => candidate._id === saleId);
  if (!row) throw new Error("The sale is not in the report");
  return {
    salePrice: row.salePrice, vehicleCost: row.vehicleCost, totalCost: row.totalCost, netProfit: row.netProfit,
    netProfitAfterCommissions: row.netProfitAfterCommissions, profitUnavailableReason: row.profitUnavailableReason,
  };
}

describe("SCRUM-455 parity: the cash deal and the standalone cash sale of the same car are the same sale", () => {
  test("same journal lines, report figures and commission to the same salesperson; cash cockpit never shows a document", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(D);
    const s = await seedCashDealership("parity", MODULES);
    await splitIntoNovemberAndDecember(s);
    const standaloneCar = await addStockCar(s, "VIN455PAR-B");
    const dealCar = await addStockCar(s, "VIN455PAR-A");
    // A required document rule is in force org-wide: the cash deal still owes nothing.
    await s.owner.as.mutation(api.documents.addRule, { orgId: s.orgId, documentName: "National ID", isRequired: true });

    // (b) standalone, on day D.
    const standaloneQuote = await cashQuotePaidInFull(s, standaloneCar);
    const beforeStandalone = await lineIds(s);
    await s.actors.sales.as.mutation(api.sales.completeFromQuote, {
      orgId: s.orgId, quoteId: standaloneQuote, depositResolution: { treatment: "APPLY_TO_DEALER_AMOUNT" }, idempotencyKey: "parity-standalone",
    });
    const standaloneLines = await linesSince(s, beforeStandalone);
    const standaloneSale = (await s.t.run((ctx) => ctx.db.query("sales").collect()))[0]!;

    // (a) the real cash deal: open and approve on D, hand over on D, finalize on D+3.
    const { applicationId } = await openCashDeal(s, dealCar);
    const beforeDeal = await lineIds(s);
    await approveByManager(s, applicationId);
    const afterApproval = await railOf(s, applicationId);
    expect(afterApproval.live).toBe("HANDOVER");
    expect(afterApproval.view.documents).toEqual([]);
    await readyToFinalize(s, applicationId);
    vi.setSystemTime(FINALIZE_DAY);
    await finalizeByManager(s, applicationId);
    const dealLines = await linesSince(s, beforeDeal);
    const closed = (await s.t.run((ctx) => ctx.db.get(applicationId)))!;
    const dealSale = (await s.t.run((ctx) => ctx.db.get(closed.finalizedSaleId as Id<"sales">)))!;

    expect(closed.status).toBe("CLOSED");
    expect(await s.t.run((ctx) => ctx.db.query("applicationDocuments").collect())).toHaveLength(0);
    expect(dealLines.length).toBeGreaterThan(0);
    expect(dealLines.every((line) => line.accountingDate === D)).toBe(true);
    expect(standaloneLines.every((line) => line.accountingDate === D)).toBe(true);
    // The standalone window also holds the deposit's own lines (the deal's deposit posted before its window), so compare the sale's lines:
    // everything the deal wrote must appear, line for line, in the standalone window.
    const remaining = [...standaloneLines];
    for (const line of dealLines) {
      const at = remaining.findIndex((other) => JSON.stringify(other) === JSON.stringify(line));
      expect(at, `no standalone twin for ${JSON.stringify(line)}`).toBeGreaterThanOrEqual(0);
      remaining.splice(at, 1);
    }

    expect(dealSale.salespersonId).toBe(s.actors.sales.userId);
    expect(standaloneSale.salespersonId).toBe(s.actors.sales.userId);
    expect(dealSale.commissionAmount).toBeGreaterThan(0);
    expect(dealSale.commissionAmount).toBe(standaloneSale.commissionAmount);
    expect(dealSale.salePrice).toBe(CASH_PRICE_JOD);
    expect(await reportRow(s, dealSale._id)).toEqual(await reportRow(s, standaloneSale._id));
  });
});
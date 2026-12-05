/**
 * SCRUM-455: a cash deal's sale is dated at the vehicle HANDOVER, not at the moment it is finalized or at its invoice date.
 *
 * Invariant (docs/adr/2026-12-05-scrum455-cash-deal-dated-at-handover.md): a completed cash application's sale date and the
 * sale's own journal lines (revenue, cost, receivable, deposit application, commission) fall on `vehicleHandoverAt`. A deposit
 * the finalize refunds or forfeits is dated at the finalize instant, which must lie in an open period. A missing or unreal handover (not a safe integer, or after the
 * finalize instant) refuses with nothing written; so does a handover inside a period that is not open.
 *
 * No pilot switch is mocked: every switch has its shipped value. Evidence boundary: convex-test (serialized; proves rules, not OCC).
 */
import { describe, expect, test, vi } from "vitest";
import { seedCashApplicationDeal, type SeededCashApplicationDeal } from "../test-utils/cashApplicationDealFixture";
import { CASES, finalizedManualDeal, readApp, registerConvexModules } from "../test-utils/manualFinanceHarness";
import { api } from "./_generated/api";
import { cashSaleRecognitionDate } from "./utils/cashSaleRecognition";

vi.mock("./rateLimit", () => ({
  rateLimiter: { limit: vi.fn().mockResolvedValue({ ok: true }), check: vi.fn().mockResolvedValue({ ok: true, retryAfter: 0 }) },
  checkTenantWriteLimit: vi.fn().mockResolvedValue({ ok: true, retryAfter: 0 }),
}));

const MODULES = import.meta.glob("./**/*.*s");
const DAY = 86_400_000;
let counter = 0;
const key = () => `k455-${++counter}`;

/** A cash application with an approved unpaid balance, handed over and with its closeout confirmed: ready to finalize. */
const readyDeal = async (tag: string, afterHandover?: (s: SeededCashApplicationDeal) => Promise<void>) => {
  const s = await seedCashApplicationDeal(tag, MODULES);
  await s.t.run((ctx) => ctx.db.patch(s.applicationId, { expectedPaymentDate: Date.now() + 14 * DAY, expectedPaymentMethod: "CASH" }));
  const approvalId = await s.salesperson.as.mutation(api.cashSaleBalanceApprovals.requestBalanceApproval, {
    orgId: s.orgId, applicationId: s.applicationId, reason: "Customer pays the balance on delivery", idempotencyKey: key(),
  });
  await s.approver.as.mutation(api.cashSaleBalanceApprovals.decideBalanceApproval, {
    orgId: s.orgId, approvalId, status: "APPROVED", idempotencyKey: key(),
  });
  const economicsStamp = await s.owner.as.query(api.applications.handoverStamp, { orgId: s.orgId, applicationId: s.applicationId });
  await s.salesperson.as.mutation(api.applications.registerVehicleHandover, {
    orgId: s.orgId, applicationId: s.applicationId, economicsStamp: economicsStamp ?? undefined,
  });
  await afterHandover?.(s);
  const args = { orgId: s.orgId, applicationId: s.applicationId };
  const expectedVersion = await s.salesperson.as.mutation(api.cashDealCloseout.declareNoCosts, args);
  await s.approver.as.mutation(api.cashDealCloseout.confirmNoCosts, { ...args, expectedVersion });
  return s;
};

const finalize = (s: SeededCashApplicationDeal) =>
  s.owner.as.mutation(api.applications.finalizeDeal, { orgId: s.orgId, applicationId: s.applicationId, idempotencyKey: key() });

/** Two open periods: an earlier one that holds `handoverAt`, and a later one that holds the finalize instant. Returns the earlier period's id. */
async function splitIntoEarlierAndLaterPeriod(s: SeededCashApplicationDeal, handoverAt: number, earlierStatus: "OPEN" | "CLOSED" = "OPEN") {
  return s.t.run(async (ctx) => {
    const later = (await ctx.db.query("accountingPeriods").first())!;
    await ctx.db.patch(later._id, { startDate: handoverAt + DAY, endDate: Date.now() + 30 * DAY, periodNumber: 2 });
    return ctx.db.insert("accountingPeriods", {
      orgId: s.orgId, startDate: handoverAt - 10 * DAY, endDate: handoverAt + DAY - 1, fiscalYear: later.fiscalYear, periodNumber: 1,
      status: earlierStatus, createdAt: Date.now(),
    });
  });
}

const setHandover = (s: SeededCashApplicationDeal, vehicleHandoverAt: number | undefined) =>
  s.t.run((ctx) => ctx.db.patch(s.applicationId, { vehicleHandoverAt }));

/** Everything a finalize writes to, read whole, so "nothing written" is an equality and not a count. */
const written = (s: SeededCashApplicationDeal) => s.t.run(async (ctx) => ({
  sales: await ctx.db.query("sales").collect(),
  journalLines: await ctx.db.query("journalLines").collect(),
  accountingEvents: await ctx.db.query("accountingEvents").collect(),
  application: await ctx.db.get(s.applicationId),
  vehicle: await ctx.db.get(s.vehicleId),
  approvals: await ctx.db.query("cashSaleBalanceApprovals").collect(),
}));

describe("SCRUM-455: a cash application is recognised on the vehicle handover", () => {
  test("handed over in an earlier open period and finalized in a later one, the sale and every journal line it posts are dated at the handover", async () => {
    const s = await readyDeal("dated");
    const handoverAt = Date.now() - 30 * DAY;
    await splitIntoEarlierAndLaterPeriod(s, handoverAt);
    await setHandover(s, handoverAt);
    const linesBefore = new Set((await s.t.run((ctx) => ctx.db.query("journalLines").collect())).map((line) => line._id));

    await finalize(s);

    const sale = (await s.t.run((ctx) => ctx.db.query("sales").collect()))[0];
    expect(sale.status).toBe("COMPLETED");
    expect(sale.saleDate).toBe(handoverAt);
    const posted = (await s.t.run((ctx) => ctx.db.query("journalLines").collect())).filter((line) => !linesBefore.has(line._id));
    expect(posted.length).toBeGreaterThan(0);
    expect(posted.map((line) => line.accountingDate)).toEqual(posted.map(() => handoverAt));
  });

  test("the commission accrual, its journal lines, the sale and every other event the finalize posts are dated at the handover, none at the clock", async () => {
    const s = await readyDeal("commission");
    await s.t.run(async (ctx) => {
      const settings = (await ctx.db.query("orgSettings").collect())[0];
      await ctx.db.patch(settings._id, { commissionMode: "AUTO_MEMBER" });
      await ctx.db.patch(s.salesperson.membershipId, { commissionRate: 5 });
    });
    const handoverAt = Date.now() - 30 * DAY;
    await splitIntoEarlierAndLaterPeriod(s, handoverAt);
    await setHandover(s, handoverAt);
    const idsBefore = await s.t.run(async (ctx) => ({
      lines: (await ctx.db.query("journalLines").collect()).map((row) => row._id as string),
      events: (await ctx.db.query("accountingEvents").collect()).map((row) => row._id as string),
    }));
    const hadLine = new Set(idsBefore.lines);
    const hadEvent = new Set(idsBefore.events);

    await finalize(s);

    const after = await s.t.run(async (ctx) => ({
      sale: (await ctx.db.query("sales").collect())[0],
      lines: (await ctx.db.query("journalLines").collect()).filter((row) => !hadLine.has(row._id)),
      events: (await ctx.db.query("accountingEvents").collect()).filter((row) => !hadEvent.has(row._id)),
    }));
    expect(after.sale.commissionAmount).toBeGreaterThan(0);
    expect(after.sale.saleDate).toBe(handoverAt);
    const commission = after.events.filter((event) => event.eventType === "COMMISSION_ACCRUED");
    expect(commission).toHaveLength(1);
    expect(after.events.map((event) => event.accountingDate)).toEqual(after.events.map(() => handoverAt));
    expect(after.lines.map((line) => line.accountingDate)).toEqual(after.lines.map(() => handoverAt));
  });

  test("a legal invoice date on the application does not move a cash sale off the handover", async () => {
    const s = await readyDeal("invoice");
    const handoverAt = Date.now() - 30 * DAY;
    await splitIntoEarlierAndLaterPeriod(s, handoverAt);
    await s.t.run((ctx) => ctx.db.patch(s.applicationId, { vehicleHandoverAt: handoverAt, legalInvoiceDate: Date.now() - 2 * DAY }));

    await finalize(s);

    expect((await s.t.run((ctx) => ctx.db.query("sales").collect()))[0].saleDate).toBe(handoverAt);
  });

  test("a handover that is not registered refuses the finalize and writes nothing", async () => {
    const s = await readyDeal("missing");
    await setHandover(s, undefined);
    const before = await written(s);

    await expect(finalize(s)).rejects.toThrow(/Register the vehicle handover/);

    expect(await written(s)).toEqual(before);
  });

  test.each([
    ["after the finalize instant", () => Date.now() + 2 * DAY],
    ["not a whole number of milliseconds", () => 1.5],
    ["negative", () => -5],
  ])("a handover that is %s is not a real past instant: refused, nothing written", async (_label, handoverOf) => {
    const s = await readyDeal("unreal");
    await setHandover(s, handoverOf());
    const before = await written(s);

    // Closing readiness refuses an instant that lies in no open period ("handed over"); the recognition date refuses the rest ("handover time").
    await expect(finalize(s)).rejects.toThrow(/handover|handed over/i);

    expect(await written(s)).toEqual(before);
  });

  test("a handover inside a closed period refuses the finalize and writes nothing", async () => {
    const s = await readyDeal("closed");
    const handoverAt = Date.now() - 30 * DAY;
    await splitIntoEarlierAndLaterPeriod(s, handoverAt, "CLOSED");
    await setHandover(s, handoverAt);
    const before = await written(s);

    await expect(finalize(s)).rejects.toThrow(/handed over on a date that has no open accounting period/);

    expect(await written(s)).toEqual(before);
  });

  describe("closing readiness says what finalize will do", () => {
    const recognitionCheck = async (s: SeededCashApplicationDeal) => {
      const readiness = await s.owner.as.query(api.applications.getClosingReadiness, { orgId: s.orgId, applicationId: s.applicationId });
      return { state: readiness.state, check: readiness.checks.find((check) => check.key === "RECOGNITION_PERIOD_OPEN") };
    };

    test("a handover in a period that is not open is BLOCKED with the recognition reason, and the deal is not READY", async () => {
      const s = await readyDeal("ready_closed");
      const handoverAt = Date.now() - 30 * DAY;
      await splitIntoEarlierAndLaterPeriod(s, handoverAt, "CLOSED");
      await setHandover(s, handoverAt);

      const { state, check } = await recognitionCheck(s);

      expect(check).toMatchObject({ status: "BLOCKED", reasonCode: "RECOGNITION_PERIOD_NOT_OPEN" });
      expect(state).not.toBe("READY");
    });

    test("a handover in an open earlier period is READY, and finalize then succeeds", async () => {
      const s = await readyDeal("ready_open");
      const handoverAt = Date.now() - 30 * DAY;
      await splitIntoEarlierAndLaterPeriod(s, handoverAt);
      await setHandover(s, handoverAt);

      const { state, check } = await recognitionCheck(s);

      expect(check).toMatchObject({ status: "READY" });
      expect(state).toBe("READY");
      await finalize(s);
    });
  });
});

describe("SCRUM-455: closing readiness refuses a cash handover that finalize would refuse as not real", () => {
  const recognition = async (s: SeededCashApplicationDeal) => {
    const readiness = await s.owner.as.query(api.applications.getClosingReadiness, { orgId: s.orgId, applicationId: s.applicationId });
    return { state: readiness.state, check: readiness.checks.find((check) => check.key === "RECOGNITION_PERIOD_OPEN") };
  };

  test("a future handover inside an open period is BLOCKED, and finalize refuses it", async () => {
    const s = await readyDeal("inv_future");
    await setHandover(s, Date.now() + 2 * DAY);
    const { state, check } = await recognition(s);
    expect(check).toMatchObject({ status: "BLOCKED", reasonCode: "RECOGNITION_HANDOVER_INVALID" });
    expect(state).not.toBe("READY");
    await expect(finalize(s)).rejects.toThrow(/not a real past instant/);
  });

  test("a fractional handover is BLOCKED with the invalid-handover reason, not a missing period", async () => {
    const s = await readyDeal("inv_fraction");
    await setHandover(s, 1.5);
    const { state, check } = await recognition(s);
    expect(check).toMatchObject({ status: "BLOCKED", reasonCode: "RECOGNITION_HANDOVER_INVALID" });
    expect(state).not.toBe("READY");
  });

  test("a future handover in an org with no chart is BLOCKED, not NOT_APPLICABLE", async () => {
    const s = await readyDeal("inv_nochart");
    await setHandover(s, Date.now() + 2 * DAY);
    await s.t.run(async (ctx) => {
      for (const account of await ctx.db.query("chartOfAccounts").collect()) await ctx.db.delete(account._id);
    });
    const { state, check } = await recognition(s);
    expect(check).toMatchObject({ status: "BLOCKED", reasonCode: "RECOGNITION_HANDOVER_INVALID" });
    expect(state).not.toBe("READY");
  });

  test("the recognition date refuses on its own what readiness would have blocked (a race between the two reads)", async () => {
    const s = await readyDeal("inv_direct");
    const now = Date.now();
    await s.t.run(async (ctx) => {
      const app = (await ctx.db.get(s.applicationId))!;
      await expect(cashSaleRecognitionDate(ctx, { ...app, vehicleHandoverAt: now + DAY }, now)).rejects.toThrow(/not a real past instant/);
      await expect(cashSaleRecognitionDate(ctx, { ...app, vehicleHandoverAt: 1.5 }, now)).rejects.toThrow(/not a real past instant/);
      await expect(cashSaleRecognitionDate(ctx, { ...app, vehicleHandoverAt: undefined }, now)).rejects.toThrow(/not registered/);
      expect(await cashSaleRecognitionDate(ctx, { ...app, vehicleHandoverAt: now - DAY }, now)).toBe(now - DAY);
    });
  });
});

describe("SCRUM-455: which applications are recognised on the handover", () => {
  test("an application with no mode and no finance company is cash: dated at the handover", async () => {
    // The mode is dropped before the closeout is declared, so the declaration is made for the deal as it will finalize.
    const s = await readyDeal("nomode", (deal) => deal.t.run(async (ctx) => {
      const app = (await ctx.db.get(deal.applicationId))!;
      await ctx.db.patch(deal.applicationId, { quoteModeAtSubmission: undefined });
      await ctx.db.patch(app.quoteId, { mode: undefined });
    }));
    const handoverAt = Date.now() - 30 * DAY;
    await splitIntoEarlierAndLaterPeriod(s, handoverAt);
    await setHandover(s, handoverAt);

    await finalize(s);

    expect((await s.t.run((ctx) => ctx.db.query("sales").collect()))[0]).toMatchObject({ financingType: "CASH", saleDate: handoverAt });
  });

  test("a manual finance company deal keeps its own rule: the financed plan, dated at the handover it recorded", async () => {
    registerConvexModules(MODULES);
    const { s, applicationId } = await finalizedManualDeal("m455", CASES[1]);
    const app = await readApp(s, applicationId);
    const sale = (await s.t.run((ctx) => ctx.db.query("sales").collect()))[0];
    expect(sale.financingType).toBe("FINANCED");
    expect(sale.saleDate).toBe(app?.vehicleHandoverAt);
  });
});


/**
 * A cash deal that finalizes a day-old handover and states what happens to the held quote deposit. Opening reservation deposits
 * (15,000 + 5,000) pay the invoice once the quote deposit is no longer applied to it, so no balance approval is needed; the
 * quote deposit, created by the salesperson, can then be refunded or forfeited by the owner. Returns the handover instant too.
 */
async function releaseDeal(tag: string, periods: { current: "OPEN" | "CLOSED" } = { current: "OPEN" }) {
  const s = await seedCashApplicationDeal(tag, MODULES);
  await s.t.run(async (ctx) => {
    for (const amount of [15_000, 5_000]) {
      await ctx.db.insert("deposits", {
        orgId: s.orgId, customerId: s.customerId, amount, amountMinor: amount * 1000, currency: "JOD", status: "HELD",
        holdActive: false, usesVehicleHoldRows: false, origin: "OPENING", openingDepositKind: "RESERVATION",
        createdBy: s.owner.userId, createdAt: Date.now(),
      });
    }
    await ctx.db.patch(s.depositId!, { createdBy: s.salesperson.userId });
    await ctx.db.patch(s.applicationId, { expectedPaymentDate: Date.now() + 14 * DAY, expectedPaymentMethod: "CASH" });
  });
  // The handover is stamped directly: the handover door judges the unpaid balance under the default treatment, not the one stated at finalize.
  await setHandover(s, Date.now());
  const ids = { orgId: s.orgId, applicationId: s.applicationId };
  const expectedVersion = await s.salesperson.as.mutation(api.cashDealCloseout.declareNoCosts, ids);
  await s.approver.as.mutation(api.cashDealCloseout.confirmNoCosts, { ...ids, expectedVersion });
  const handoverAt = Date.now() - 30 * DAY;
  await splitIntoEarlierAndLaterPeriod(s, handoverAt);
  await setHandover(s, handoverAt);
  if (periods.current === "CLOSED") {
    await s.t.run(async (ctx) => {
      for (const period of await ctx.db.query("accountingPeriods").collect()) if (period.startDate > handoverAt) await ctx.db.patch(period._id, { status: "CLOSED" });
    });
  }
  const finalizeWith = (depositResolution: { treatment: "REFUND_TO_CUSTOMER"; refundMethod: "CASH" } | { treatment: "FORFEITED" }) =>
    s.owner.as.mutation(api.applications.finalizeDeal, { ...ids, idempotencyKey: key(), depositResolution });
  return { s, handoverAt, finalizeWith };
}

/** Every journal entry written after `had`, with its event type and the dates of the entry and of each line. */
const postedSince = (s: SeededCashApplicationDeal, had: Set<string>) => s.t.run(async (ctx) => {
  const entries = (await ctx.db.query("journalEntries").collect()).filter((entry) => !had.has(entry._id));
  return Promise.all(entries.map(async (entry) => ({
    eventType: entry.accountingEventId ? (await ctx.db.get(entry.accountingEventId))?.eventType : undefined,
    dates: [entry.accountingDate, ...(await ctx.db.query("journalLines").withIndex("by_journal_entry", (q) => q.eq("journalEntryId", entry._id)).collect()).map((line) => line.accountingDate)],
  })));
});
const entryIds = async (s: SeededCashApplicationDeal) =>
  new Set((await s.t.run((ctx) => ctx.db.query("journalEntries").collect())).map((entry) => entry._id as string));

describe("SCRUM-455: a deposit released by the finalize is dated when it is decided, not at the handover", () => {
  test("a refunded deposit: its journal lines and payment row carry the finalize instant; the sale's lines stay at the handover", async () => {
    const { s, handoverAt, finalizeWith } = await releaseDeal("refund");
    const had = await entryIds(s);
    const startedAt = Date.now();

    await finalizeWith({ treatment: "REFUND_TO_CUSTOMER", refundMethod: "CASH" });

    const finishedAt = Date.now();
    const posted = await postedSince(s, had);
    const refund = posted.filter((entry) => entry.eventType === "DEPOSIT_REFUNDED");
    expect(refund).toHaveLength(1);
    for (const date of refund[0].dates) {
      expect(date).toBeGreaterThanOrEqual(startedAt);
      expect(date).toBeLessThanOrEqual(finishedAt);
    }
    expect((await s.t.run((ctx) => ctx.db.query("sales").collect()))[0].saleDate).toBe(handoverAt);
    const saleEntries = posted.filter((entry) => entry.eventType === "SALE_COMPLETED");
    expect(saleEntries.length).toBeGreaterThan(0);
    for (const entry of saleEntries) expect(entry.dates).toEqual(entry.dates.map(() => handoverAt));
    const payment = (await s.t.run((ctx) => ctx.db.query("collectionPayments").collect())).find((row) => row.method === "REFUND");
    expect(payment).toMatchObject({ paymentDateKind: "instant" });
    expect(payment!.paymentDate).toBeGreaterThanOrEqual(startedAt);
  });

  test("a forfeited deposit: the liability release and the forfeiture income carry the finalize instant, no cash payment row is written, the sale stays at the handover", async () => {
    const { s, handoverAt, finalizeWith } = await releaseDeal("forfeit");
    const had = await entryIds(s);
    const paymentsBefore = (await s.t.run((ctx) => ctx.db.query("collectionPayments").collect())).length;
    const startedAt = Date.now();

    await finalizeWith({ treatment: "FORFEITED" });

    const finishedAt = Date.now();
    const posted = await postedSince(s, had);
    const forfeit = posted.filter((entry) => entry.eventType === "DEPOSIT_FORFEITED");
    expect(forfeit).toHaveLength(1);
    // One entry holds both legs (debit the deposits liability, credit forfeiture income): every date on it is the finalize instant.
    expect(forfeit[0].dates.length).toBeGreaterThanOrEqual(3);
    for (const date of forfeit[0].dates) {
      expect(date).toBeGreaterThanOrEqual(startedAt);
      expect(date).toBeLessThanOrEqual(finishedAt);
    }
    expect((await s.t.run((ctx) => ctx.db.query("collectionPayments").collect())).length).toBe(paymentsBefore);
    expect((await s.t.run((ctx) => ctx.db.query("sales").collect()))[0].saleDate).toBe(handoverAt);
    const saleEntries = posted.filter((entry) => entry.eventType === "SALE_COMPLETED");
    expect(saleEntries.length).toBeGreaterThan(0);
    for (const entry of saleEntries) expect(entry.dates).toEqual(entry.dates.map(() => handoverAt));
  });

  test.each([
    ["refund", { treatment: "REFUND_TO_CUSTOMER", refundMethod: "CASH" }],
    ["forfeiture", { treatment: "FORFEITED" }],
  ] as const)("a %s due while the finalize instant lies in no open period is refused before the first write", async (_label, resolution) => {
    const { s, finalizeWith } = await releaseDeal(`noperiod_${_label}`, { current: "CLOSED" });
    const before = await written(s);

    await expect(finalizeWith(resolution)).rejects.toThrow(/refund or forfeiture is dated today, and today has no open accounting period/);

    expect(await written(s)).toEqual(before);
  });
});

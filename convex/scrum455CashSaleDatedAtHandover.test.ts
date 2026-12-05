/**
 * SCRUM-455: a cash deal's sale is dated at the vehicle HANDOVER, not at the moment it is finalized or at its invoice date.
 *
 * Invariant (docs/adr/2026-12-05-scrum455-cash-deal-dated-at-handover.md): a completed cash application's sale date, and every
 * journal line its finalize posts, fall on `vehicleHandoverAt`. A missing or unreal handover (not a safe integer, or after the
 * finalize instant) refuses with nothing written; so does a handover inside a period that is not open.
 *
 * No pilot switch is mocked: every switch has its shipped value. Evidence boundary: convex-test (serialized; proves rules, not OCC).
 */
import { describe, expect, test, vi } from "vitest";
import { seedCashApplicationDeal, type SeededCashApplicationDeal } from "../test-utils/cashApplicationDealFixture";
import { api } from "./_generated/api";

vi.mock("./rateLimit", () => ({
  rateLimiter: { limit: vi.fn().mockResolvedValue({ ok: true }), check: vi.fn().mockResolvedValue({ ok: true, retryAfter: 0 }) },
  checkTenantWriteLimit: vi.fn().mockResolvedValue({ ok: true, retryAfter: 0 }),
}));

const MODULES = import.meta.glob("./**/*.*s");
const DAY = 86_400_000;
let counter = 0;
const key = () => `k455-${++counter}`;

/** A cash application with an approved unpaid balance, handed over and with its closeout confirmed: ready to finalize. */
const readyDeal = async (tag: string) => {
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

    await expect(finalize(s)).rejects.toThrow(/no open accounting period/i);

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

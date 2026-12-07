// NON-PILOT-CERTIFYING: turns the balance switch off and the opening bank-refund containment off through vi.mock to exercise the doors; every other switch keeps its shipped value.
/**
 * SCRUM-968 flip blocker 3, Seat 2 finding B2 (c26604): the approved-terms lock read a customer's or quote's first 50 applications
 * in creation order and judged only those, so a live approval on application 51 was never seen and every locked door opened.
 * No amount of history may hide a handed-over deal. The lock now reads the organisation's LIVE (APPROVED) approvals, bounded by
 * their own status, and fails closed on overflow. Precedent: a bounded read that proves absence must detect overflow and refuse
 * (`planReceiptRevocation`'s `take(cap + 1)`); Convex index ranges end in creation time, so a prefix never proves absence.
 *
 * Evidence boundary: convex-test (serialized; proves rules, not OCC).
 */
import { beforeEach, describe, expect, test, vi } from "vitest";
import { addCashApplication, seedCashApplicationDeal, type SeededCashApplicationDeal } from "../test-utils/cashApplicationDealFixture";
import { refusalDataOf } from "../test-utils/financedDealFixture";
import { api } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { assertCashBalanceTermsNotLocked, type CashBalanceTermsScope } from "./utils/cashBalanceTermsLock";

const pilot = vi.hoisted(() => ({ balanceDisabled: false }));
vi.mock("./utils/saleDebtContainment", async (importOriginal) =>
  (await import("../test-utils/pilotSwitchMock")).saleDebtSwitchModule(await importOriginal(), pilot));
vi.mock("./rateLimit", () => ({
  rateLimiter: { limit: vi.fn().mockResolvedValue({ ok: true }), check: vi.fn().mockResolvedValue({ ok: true, retryAfter: 0 }) },
  checkTenantWriteLimit: vi.fn().mockResolvedValue({ ok: true, retryAfter: 0 }),
}));
beforeEach(() => { pilot.balanceDisabled = false; });

const MODULES = import.meta.glob("./**/*.*s");
const DAY = 86_400_000;
const BLOCKED = "CASH_TERMS_LOCKED_AFTER_HANDOVER";
let counter = 0;
const key = () => `k968b2-${++counter}`;

type Seeded = SeededCashApplicationDeal;
const lock = (s: Seeded, scope: CashBalanceTermsScope, orgId: Id<"organizations"> = s.orgId) =>
  s.t.run((ctx) => assertCashBalanceTermsNotLocked(ctx, orgId, scope));
const codeOf = async (p: Promise<unknown>) => (await refusalDataOf(p))?.code;

/** `count` handover-less applications of the customer on the quote, inserted BEFORE the live application so it sorts after them. */
async function fillers(s: Seeded, count: number, quoteId?: Id<"quotes">) {
  await s.t.run(async (ctx) => {
    const base = (await ctx.db.get(s.applicationId))!;
    const { _id, _creationTime, ...copy } = base;
    for (let i = 0; i < count; i++) await ctx.db.insert("financeApplications", { ...copy, ...(quoteId ? { quoteId } : {}), vehicleHandoverAt: undefined });
  });
}

/** An approved balance on `applicationId`, then the vehicle handed over: the live approval the lock must see. */
async function approveAndHandOver(s: Seeded, applicationId: Id<"financeApplications">) {
  await s.t.run((ctx) => ctx.db.patch(applicationId, { expectedPaymentDate: Date.now() + 14 * DAY, expectedPaymentMethod: "CASH" }));
  const approvalId = await s.salesperson.as.mutation(api.cashSaleBalanceApprovals.requestBalanceApproval, {
    orgId: s.orgId, applicationId, reason: "Customer pays the balance on delivery", idempotencyKey: key(),
  });
  await s.approver.as.mutation(api.cashSaleBalanceApprovals.decideBalanceApproval, { orgId: s.orgId, approvalId, status: "APPROVED", idempotencyKey: key() });
  await s.t.run((ctx) => ctx.db.patch(applicationId, { vehicleHandoverAt: Date.now() }));
  return approvalId;
}

describe("the terms lock does not depend on how much history a customer or quote has (B2)", () => {
  // The live application is the (F+2)th of the customer (the seed application and F fillers come first) and the (F+1)th of its own quote.
  test.each([47, 48, 49])("customer scope: live approval at position %i + 2 of the customer's applications is refused", async (count) => {
    const s = await seedCashApplicationDeal(`b2c${count}`, MODULES);
    await fillers(s, count);
    const live = await addCashApplication(s, `b2c${count}x`);
    await approveAndHandOver(s, live.applicationId);
    expect(await codeOf(lock(s, { customerId: s.customerId }))).toBe(BLOCKED);
  });

  test.each([48, 49, 50])("quote scope: live approval after %i other applications of the same quote is refused", async (count) => {
    const s = await seedCashApplicationDeal(`b2q${count}`, MODULES);
    let quoteId: Id<"quotes"> | undefined;
    const live = await addCashApplication(s, `b2q${count}x`, {
      beforeApplication: async (ids) => { quoteId = ids.quoteId; await fillers(s, count, ids.quoteId); },
    });
    await approveAndHandOver(s, live.applicationId);
    expect(await codeOf(lock(s, { quoteId }))).toBe(BLOCKED);
  });

  test("the application scope is judged from its own approval, whatever else the customer has", async () => {
    const s = await seedCashApplicationDeal("b2app", MODULES);
    await fillers(s, 60);
    const live = await addCashApplication(s, "b2appx");
    await approveAndHandOver(s, live.applicationId);
    expect(await codeOf(lock(s, { applicationId: live.applicationId }))).toBe(BLOCKED);
  });

  test("control: with no live approval a customer with 120 applications is not locked", async () => {
    const s = await seedCashApplicationDeal("b2none", MODULES);
    await fillers(s, 120);
    await addCashApplication(s, "b2nonex");
    await lock(s, { customerId: s.customerId });
  });

  test("control: an approval before handover, a cancelled deal and a consumed approval do not lock", async () => {
    const s = await seedCashApplicationDeal("b2states", MODULES);
    const live = await addCashApplication(s, "b2statesx");
    const approvalId = await approveAndHandOver(s, live.applicationId);
    await s.t.run((ctx) => ctx.db.patch(live.applicationId, { vehicleHandoverAt: undefined }));
    await lock(s, { customerId: s.customerId });
    await s.t.run((ctx) => ctx.db.patch(live.applicationId, { vehicleHandoverAt: Date.now(), status: "CANCELLED" }));
    await lock(s, { customerId: s.customerId });
    await s.t.run((ctx) => ctx.db.patch(live.applicationId, { status: "APPROVED" }));
    await s.t.run((ctx) => ctx.db.patch(approvalId, { status: "CONSUMED" }));
    await lock(s, { customerId: s.customerId });
  });

  test("another organisation's live approval never locks this organisation, and is still found under its own", async () => {
    const s = await seedCashApplicationDeal("b2org", MODULES);
    const live = await addCashApplication(s, "b2orgx");
    const approvalId = await approveAndHandOver(s, live.applicationId);
    const otherOrg = await s.t.run(async (ctx) => {
      const orgId = await ctx.db.insert("organizations", { name: "Other org", createdAt: Date.now() });
      const approval = (await ctx.db.get(approvalId))!;
      const app = (await ctx.db.get(live.applicationId))!;
      const { _id: _a, _creationTime: _ac, ...appCopy } = app;
      const applicationId = await ctx.db.insert("financeApplications", { ...appCopy, orgId });
      const { _id: _p, _creationTime: _pc, ...approvalCopy } = approval;
      await ctx.db.insert("cashSaleBalanceApprovals", { ...approvalCopy, orgId, applicationId });
      await ctx.db.patch(approvalId, { status: "CONSUMED" });
      return orgId;
    });
    await lock(s, { customerId: s.customerId });
    expect(await codeOf(lock(s, { customerId: s.customerId }, otherOrg))).toBe(BLOCKED);
  });

  test("more live approvals than the bound cannot be judged: the lock refuses (fails closed), whoever the caller is", async () => {
    const s = await seedCashApplicationDeal("b2over", MODULES);
    const live = await addCashApplication(s, "b2overx");
    const approvalId = await approveAndHandOver(s, live.applicationId);
    await s.t.run(async (ctx) => {
      const { _id, _creationTime, ...copy } = (await ctx.db.get(approvalId))! as Doc<"cashSaleBalanceApprovals">;
      for (let i = 0; i < 200; i++) await ctx.db.insert("cashSaleBalanceApprovals", { ...copy, applicationId: live.applicationId, customerId: copy.customerId });
    });
    const unrelated = await s.t.run((ctx) => ctx.db.insert("customers", { orgId: s.orgId, firstName: "No", lastName: "Deal" }));
    expect(await codeOf(lock(s, { customerId: unrelated }))).toBe(BLOCKED);
  });
});
describe("the doors stay shut past 50 applications, and finalize stays reachable (B2)", () => {
  test("cancelOpeningRefundReservation is refused with the live approval as the 51st application; the deposit is unchanged; finalize still closes", async () => {
    const s = await seedCashApplicationDeal("b2door", MODULES);
    await fillers(s, 49);
    const openingId = await s.t.run(async (ctx) => {
      const period = (await ctx.db.query("accountingPeriods").first())!;
      return ctx.db.insert("deposits", {
        orgId: s.orgId, customerId: s.customerId, amount: 1000, amountMinor: 1_000_000, currency: "JOD", status: "HELD",
        holdActive: false, usesVehicleHoldRows: false, origin: "OPENING", openingDepositKind: "RESERVATION",
        openingRefundReservation: { key: "reservation-1", reservedBy: s.owner.userId, reservedAt: Date.now(), periodId: period._id, method: "CASH" },
        createdBy: s.owner.userId, createdAt: Date.now(),
      });
    });
    const live = await addCashApplication(s, "b2doorx");
    const approvalId = await approveAndHandOver(s, live.applicationId);
    const before = await s.t.run((ctx) => ctx.db.get(openingId));
    const cancel = s.owner.as.mutation(api.openingDepositRefunds.cancelOpeningRefundReservation, {
      orgId: s.orgId, depositId: openingId, reservationKey: "reservation-1", confirmedUnpaid: true, reason: "payout never happened",
    });
    expect(await codeOf(cancel)).toBe(BLOCKED);
    expect(await s.t.run((ctx) => ctx.db.get(openingId))).toEqual(before);
    const args = { orgId: s.orgId, applicationId: live.applicationId };
    const expectedVersion = await s.salesperson.as.mutation(api.cashDealCloseout.declareNoCosts, args);
    await s.approver.as.mutation(api.cashDealCloseout.confirmNoCosts, { ...args, expectedVersion });
    await s.owner.as.mutation(api.applications.finalizeDeal, { ...args, idempotencyKey: key() });
    expect((await s.t.run((ctx) => ctx.db.get(approvalId)))?.status).toBe("CONSUMED");
  });
});
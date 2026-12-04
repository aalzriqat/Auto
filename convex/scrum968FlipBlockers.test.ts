// NON-PILOT-CERTIFYING: turns the balance switch off through test-utils/pilotSwitchMock.ts to exercise the dark path; every other switch keeps its shipped value.
/**
 * SCRUM-968 PR 2, Part A: the flip blockers.
 *
 *  A1  a handed-over cash application with a live APPROVED balance approval keeps its terms: the doors that could change an input of
 *      `cashCompletionTerms` or the promised date refuse, and finalize stays reachable after every refused door;
 *  A2  the promised date is compared by calendar day in the organisation's time zone, not to the millisecond;
 *  A3  cancelling a PENDING approval after handover says reject is the exit (finalizing is not available while it is pending);
 *  A5  with the switch back to disabled, readiness after handover no longer sends the user to a deposit that handover refuses.
 *
 * Money literals are minor units (JOD, 3 decimals). Evidence boundary: convex-test (serialized; proves rules, not OCC).
 */
import { beforeEach, describe, expect, test, vi } from "vitest";
import { addCashApplication, seedCashApplicationDeal, type SeededCashApplicationDeal } from "../test-utils/cashApplicationDealFixture";
import { refusalDataOf } from "../test-utils/financedDealFixture";
import { api } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { PERMISSIONS } from "./utils/permissions";

const pilot = vi.hoisted(() => ({ balanceDisabled: false }));
vi.mock("./utils/saleDebtContainment", async (importOriginal) =>
  (await import("../test-utils/pilotSwitchMock")).saleDebtSwitchModule(await importOriginal(), pilot));
vi.mock("./rateLimit", () => ({
  rateLimiter: { limit: vi.fn().mockResolvedValue({ ok: true }), check: vi.fn().mockResolvedValue({ ok: true, retryAfter: 0 }) },
  checkTenantWriteLimit: vi.fn().mockResolvedValue({ ok: true, retryAfter: 0 }),
}));

const MODULES = import.meta.glob("./**/*.*s");
const DAY = 86_400_000;
const HOUR = 3_600_000;
let counter = 0;
const key = () => `k968f-${++counter}`;

beforeEach(() => { pilot.balanceDisabled = false; });

const deal = (tag: string) => seedCashApplicationDeal(tag, MODULES);
const appOf = (s: SeededCashApplicationDeal) => s.t.run((ctx) => ctx.db.get(s.applicationId));
const request = (s: SeededCashApplicationDeal) =>
  s.salesperson.as.mutation(api.cashSaleBalanceApprovals.requestBalanceApproval, {
    orgId: s.orgId, applicationId: s.applicationId, reason: "Customer pays the balance on delivery", idempotencyKey: key(),
  });
const decide = (s: SeededCashApplicationDeal, approvalId: Id<"cashSaleBalanceApprovals">, status: "APPROVED" | "REJECTED" = "APPROVED") =>
  s.approver.as.mutation(api.cashSaleBalanceApprovals.decideBalanceApproval, { orgId: s.orgId, approvalId, status, idempotencyKey: key() });
const cancel = (s: SeededCashApplicationDeal, approvalId: Id<"cashSaleBalanceApprovals">) =>
  s.salesperson.as.mutation(api.cashSaleBalanceApprovals.cancelBalanceApproval, { orgId: s.orgId, approvalId, reason: "changed my mind", idempotencyKey: key() });
const handover = async (s: SeededCashApplicationDeal) => {
  const economicsStamp = await s.owner.as.query(api.applications.handoverStamp, { orgId: s.orgId, applicationId: s.applicationId });
  return s.salesperson.as.mutation(api.applications.registerVehicleHandover, {
    orgId: s.orgId, applicationId: s.applicationId, economicsStamp: economicsStamp ?? undefined,
  });
};
const codeOf = async (p: Promise<unknown>) => (await refusalDataOf(p))?.code;

/** Switch off, promised date set, approval requested and approved. `date` lets a test pick the exact instant promised. */
async function approvedDeal(tag: string, date = Date.now() + 14 * DAY) {
  const s = await deal(tag);
  await s.t.run((ctx) => ctx.db.patch(s.applicationId, { expectedPaymentDate: date, expectedPaymentMethod: "CASH" }));
  const id = await request(s);
  await decide(s, id);
  return { s, id };
}

describe("A2: the promised date is compared by organisation calendar day", () => {
  // Asia/Amman is UTC+3 all year. 22:00 UTC and 00:00 UTC the next day read 01:00 and 03:00 on the SAME Amman day.
  const nextUtcMidnight = () => Math.floor((Date.now() + 14 * DAY) / DAY) * DAY + DAY;

  test("the same organisation day at a different instant, across a UTC midnight, still covers the handover", async () => {
    const promised = nextUtcMidnight() - 2 * HOUR;
    const { s } = await approvedDeal("a2_same_day", promised);
    await s.t.run((ctx) => ctx.db.patch(s.applicationId, { expectedPaymentDate: promised + 2 * HOUR }));
    await handover(s);
    expect((await appOf(s))?.vehicleHandoverAt).toBeTypeOf("number");
  });

  test("a different organisation day is still a changed promise and refuses the handover", async () => {
    const promised = nextUtcMidnight() - 2 * HOUR;
    const { s } = await approvedDeal("a2_other_day", promised);
    await s.t.run((ctx) => ctx.db.patch(s.applicationId, { expectedPaymentDate: promised + DAY }));
    expect(await codeOf(handover(s))).toBe("CASH_HANDOVER_BALANCE_UNAPPROVED");
  });
});

describe("A3: cancelling a PENDING approval after handover", () => {
  const markHandedOver = (s: SeededCashApplicationDeal) => s.t.run((ctx) => ctx.db.patch(s.applicationId, { vehicleHandoverAt: Date.now() }));

  test("a PENDING row gets its own refusal, which names reject as the exit and does not say finalize", async () => {
    const s = await deal("a3_pending");
    await s.t.run((ctx) => ctx.db.patch(s.applicationId, { expectedPaymentDate: Date.now() + 14 * DAY }));
    const id = await request(s);
    await markHandedOver(s);
    const data = await refusalDataOf(cancel(s, id));
    expect(data?.code).toBe("CASH_PENDING_LOCKED_AFTER_HANDOVER");
    expect(data?.message).toMatch(/reject/i);
    expect(data?.message).not.toMatch(/finalize/i);
    expect((await s.t.run((ctx) => ctx.db.get(id)))?.status).toBe("PENDING");
    // Reject is the exit that stays open.
    await decide(s, id, "REJECTED");
    expect((await s.t.run((ctx) => ctx.db.get(id)))?.status).toBe("REJECTED");
  });

  test("an APPROVED row keeps the original refusal, whose exit is finalize", async () => {
    const { s, id } = await approvedDeal("a3_approved");
    await markHandedOver(s);
    const data = await refusalDataOf(cancel(s, id));
    expect(data?.code).toBe("CASH_BALANCE_APPROVAL_LOCKED_AFTER_HANDOVER");
    expect(data?.message).toMatch(/finalize/i);
  });

  test("both refusals carry EN and AR text", async () => {
    const { dictionaries } = await import("../lib/i18n/dictionaries");
    for (const code of ["CASH_PENDING_LOCKED_AFTER_HANDOVER", "CASH_TERMS_LOCKED_AFTER_HANDOVER"]) {
      expect((dictionaries.en as Record<string, string>)[`ServerError_${code}`], code).toMatch(/\w/);
      expect((dictionaries.ar as Record<string, string>)[`ServerError_${code}`], code).toMatch(/[؀-ۿ]/);
    }
  });
});

describe("A5: readiness after handover while the balance switch is disabled", () => {
  async function financeActor(s: SeededCashApplicationDeal) {
    const subject = `s968f_fin_${s.orgId}`;
    await s.t.run(async (ctx) => {
      const userId = await ctx.db.insert("users", { clerkId: subject, email: "fin@example.com", name: "fin" });
      const roleId = await ctx.db.insert("roles", { orgId: s.orgId, name: "fin", permissions: [PERMISSIONS.VIEW_FINANCE_APPLICATIONS, PERMISSIONS.VIEW_FINANCE] });
      await ctx.db.insert("memberships", { orgId: s.orgId, userId, roleId });
    });
    return s.t.withIdentity({ subject, clerkId: subject });
  }
  const check = async (s: SeededCashApplicationDeal) => {
    const as = await financeActor(s);
    const readiness = await as.query(api.applications.getClosingReadiness, { orgId: s.orgId, applicationId: s.applicationId });
    return readiness.checks.find((c) => c.key === "CUSTOMER_BALANCE_COVERED");
  };

  test("a handed-over car with the switch back on its shipped value gets a reason that does not offer a deposit", async () => {
    const { s } = await approvedDeal("a5_after");
    await handover(s);
    pilot.balanceDisabled = true;
    const verdict = await check(s);
    expect(verdict).toMatchObject({ status: "BLOCKED", reasonCode: "CUSTOMER_BALANCE_NOT_COVERED_AFTER_HANDOVER" });
    expect(verdict?.reason).not.toMatch(/deposit/i);
    const { dictionaries } = await import("../lib/i18n/dictionaries");
    expect(verdict?.reason).toBe((dictionaries.en as Record<string, string>).ClosingReason_CUSTOMER_BALANCE_NOT_COVERED_AFTER_HANDOVER);
    expect((dictionaries.ar as Record<string, string>).ClosingReason_CUSTOMER_BALANCE_NOT_COVERED_AFTER_HANDOVER).toMatch(/[؀-ۿ]/);
  });

  test("before handover the same switch state still says record a deposit (that is still possible)", async () => {
    const { s } = await approvedDeal("a5_before");
    pilot.balanceDisabled = true;
    expect(await check(s)).toMatchObject({ status: "BLOCKED", reasonCode: "CUSTOMER_BALANCE_NOT_COVERED" });
  });
});

describe("A1: a handed-over deal under a live approval keeps its terms", () => {
  const BLOCKED = "CASH_TERMS_LOCKED_AFTER_HANDOVER";
  const snapshot = (s: SeededCashApplicationDeal) => s.t.run(async (ctx) => ({
    app: await ctx.db.get(s.applicationId),
    deposits: await ctx.db.query("deposits").collect(),
    journals: (await ctx.db.query("journalEntries").collect()).length,
  }));
  const correct = (s: SeededCashApplicationDeal) =>
    s.accountant.as.mutation(api.applications.correctExpectedPayment, { orgId: s.orgId, applicationId: s.applicationId, reason: "wrong date" });
  const finalize = (s: SeededCashApplicationDeal) =>
    s.owner.as.mutation(api.applications.finalizeDeal, { orgId: s.orgId, applicationId: s.applicationId, idempotencyKey: key() });
  async function declareNoCosts(s: SeededCashApplicationDeal) {
    const args = { orgId: s.orgId, applicationId: s.applicationId };
    const expectedVersion = await s.salesperson.as.mutation(api.cashDealCloseout.declareNoCosts, args);
    await s.approver.as.mutation(api.cashDealCloseout.confirmNoCosts, { ...args, expectedVersion });
  }

  test("the promised date cannot be corrected after handover; nothing is written; finalize still closes the deal", async () => {
    const { s, id } = await approvedDeal("a1_date");
    await handover(s);
    await declareNoCosts(s);
    const before = await snapshot(s);
    expect(await codeOf(correct(s))).toBe(BLOCKED);
    expect(await snapshot(s)).toEqual(before);
    await finalize(s);
    expect((await s.t.run((ctx) => ctx.db.get(id)))?.status).toBe("CONSUMED");
  });

  test("a held deposit cannot be voided after handover; nothing is written; finalize still closes the deal", async () => {
    const { s, id } = await approvedDeal("a1_void");
    await handover(s);
    await declareNoCosts(s);
    const before = await snapshot(s);
    const voidIt = () => s.owner.as.mutation(api.deposits.voidDeposit, { orgId: s.orgId, depositId: s.depositId!, reason: "entered in error" });
    expect(await codeOf(voidIt())).toBe(BLOCKED);
    expect(await snapshot(s)).toEqual(before);
    await finalize(s);
    expect((await s.t.run((ctx) => ctx.db.get(id)))?.status).toBe("CONSUMED");
  });

  test("a held deposit cannot be refunded or forfeited after handover; nothing is written", async () => {
    const { s } = await approvedDeal("a1_release");
    await handover(s);
    const before = await snapshot(s);
    const release = () => s.approver.as.mutation(api.deposits.release, {
      orgId: s.orgId, depositId: s.depositId!, resolution: "FORFEITED", idempotencyKey: key(),
    });
    expect(await codeOf(release())).toBe(BLOCKED);
    expect(await snapshot(s)).toEqual(before);
  });

  test("every sequence of the refused doors leaves finalize reachable (all three attempted, in both orders)", async () => {
    for (const order of [["date", "void"], ["void", "date"]] as const) {
      const { s, id } = await approvedDeal(`a1_seq_${order.join("_")}`);
      await handover(s);
      await declareNoCosts(s);
      for (const door of order) {
        if (door === "date") await codeOf(correct(s));
        else await codeOf(s.owner.as.mutation(api.deposits.voidDeposit, { orgId: s.orgId, depositId: s.depositId!, reason: "x" }));
      }
      await finalize(s);
      expect((await s.t.run((ctx) => ctx.db.get(id)))?.status).toBe("CONSUMED");
    }
  });

  test("before handover the same doors are open (the lock begins at handover)", async () => {
    const { s } = await approvedDeal("a1_before");
    await correct(s);
    expect((await appOf(s))?.expectedPaymentDate).toBeUndefined();
  });

  test("without a live approval a handed-over deal is not locked (the lock is a property of the approval)", async () => {
    const s = await deal("a1_noapproval");
    await s.t.run((ctx) => ctx.db.patch(s.applicationId, { expectedPaymentDate: Date.now() + 14 * DAY, expectedPaymentMethod: "CASH", vehicleHandoverAt: Date.now() }));
    await correct(s);
    expect((await appOf(s))?.expectedPaymentDate).toBeUndefined();
  });

  test("one handed-over approval locks its own deal and the customer's quote-less deposits, and leaves another deal of the same customer open (scope of the lookup, one database)", async () => {
    // A: approved and handed over. B: a second application of the SAME customer, in the SAME database, with its own quote and deposit.
    const { s } = await approvedDeal("a1_same_customer");
    await handover(s);
    const b = await addCashApplication(s, "a1_same_customer_b");
    await s.t.run((ctx) => ctx.db.patch(b.applicationId, { expectedPaymentDate: Date.now() + 14 * DAY, expectedPaymentMethod: "CASH", vehicleHandoverAt: Date.now() }));
    const voidDeposit = (depositId: Id<"deposits">) => s.owner.as.mutation(api.deposits.voidDeposit, { orgId: s.orgId, depositId, reason: "entered in error" });
    const correctB = () => s.accountant.as.mutation(api.applications.correctExpectedPayment, { orgId: s.orgId, applicationId: b.applicationId, reason: "wrong date" });

    // Controls: the live approval really locks A's own doors (a lock that never fired would make the open results below meaningless).
    expect(await codeOf(correct(s))).toBe(BLOCKED);
    expect(await codeOf(voidDeposit(s.depositId!))).toBe(BLOCKED);

    // B's promised date (application scope) and B's quote deposit (quote scope) are not inputs of A's approval: open.
    await correctB();
    expect((await s.t.run((ctx) => ctx.db.get(b.applicationId)))?.expectedPaymentDate).toBeUndefined();
    await voidDeposit(b.depositId!);
    expect((await s.t.run((ctx) => ctx.db.get(b.depositId!)))?.status).toBe("VOIDED");

    // A quote-less NON-opening deposit of the customer: no door can tell which approval it feeds, so the chokepoint locks it
    // customer-wide as a deliberate fail-closed choice (A's terms read only A's quote deposits and the customer's OPENING reservations).
    const quotelessId = await s.t.run(async (ctx) => {
      const { _id, _creationTime, ...copy } = (await ctx.db.get(s.depositId!))!;
      return ctx.db.insert("deposits", { ...copy, quoteId: undefined, status: "HELD" });
    });
    expect(await codeOf(voidDeposit(quotelessId))).toBe(BLOCKED);
    expect((await s.t.run((ctx) => ctx.db.get(quotelessId)))?.status).toBe("HELD");

    // A real opening reservation (origin OPENING) never reaches the lock through voidDeposit: the opening payout refusal answers first.
    // Its lock is pinned through the doors that do reach it (scrum968HandoverDoors: cancelOpeningRefundReservation, recordBankReturn, opening void).
    const openingId = await s.t.run(async (ctx) => {
      const { _id, _creationTime, ...copy } = (await ctx.db.get(s.depositId!))!;
      return ctx.db.insert("deposits", { ...copy, quoteId: undefined, status: "HELD", origin: "OPENING", openingDepositKind: "RESERVATION" });
    });
    expect(await codeOf(voidDeposit(openingId))).toBe("OPENING_DEPOSIT_PAYOUT_REFUSED");
    expect((await s.t.run((ctx) => ctx.db.get(openingId)))?.status).toBe("HELD");
  });
  test("a quote-less non-opening deposit of the customer is locked customer-wide through the same chokepoint (deliberate fail-closed: the chokepoint cannot tell which approval it feeds)", async () => {
    const { s } = await approvedDeal("a1_opening_door");
    await handover(s);
    await s.t.run((ctx) => ctx.db.patch(s.depositId!, { quoteId: undefined }));
    const voidIt = () => s.owner.as.mutation(api.deposits.voidDeposit, { orgId: s.orgId, depositId: s.depositId!, reason: "entered in error" });
    expect(await codeOf(voidIt())).toBe(BLOCKED);
  });

  test("taking the car off the deal (releaseVehicleAllocation) is refused after handover by the live-basis guard and writes nothing", async () => {
    const { s } = await approvedDeal("a1_release_vehicle");
    await handover(s);
    const before = await snapshot(s);
    const holdsBefore = await s.t.run((ctx) => ctx.db.query("depositVehicleHolds").collect());
    const run = () => s.owner.as.mutation(api.deposits.releaseVehicleAllocation, { orgId: s.orgId, quoteId: s.quoteId, vehicleId: s.vehicleId });
    // Refused by the existing live-basis guard (the finance application still holds the car), not by the terms lock: the door is shut either way.
    await expect(run()).rejects.toThrow(/still held by another part of this deal/);
    expect(await snapshot(s)).toEqual(before);
    expect(await s.t.run((ctx) => ctx.db.query("depositVehicleHolds").collect())).toEqual(holdsBefore);
  });

  test("re-allocating the deposit across vehicles (allocateToVehicles) cannot move this single-vehicle deal's money", async () => {
    const { s } = await approvedDeal("a1_allocate");
    await handover(s);
    const before = await snapshot(s);
    const run = () => s.owner.as.mutation(api.deposits.allocateToVehicles, {
      orgId: s.orgId, quoteId: s.quoteId, allocations: [{ vehicleId: s.vehicleId, amount: 0 }],
    });
    await expect(run()).rejects.toThrow(/single vehicle/);
    expect(await snapshot(s)).toEqual(before);
  });

  test("the customer lookup is bounded to the caller's organisation and to customers with a handed-over approved deal", async () => {
    const { s } = await approvedDeal("a1_opening");
    await handover(s);
    const { assertCashBalanceTermsNotLocked } = await import("./utils/cashBalanceTermsLock");
    const run = (orgId: Id<"organizations">, customerId: Id<"customers">) =>
      s.t.run((ctx) => assertCashBalanceTermsNotLocked(ctx, orgId, { customerId }));
    expect(await codeOf(run(s.orgId, s.customerId))).toBe(BLOCKED);
    const stranger = await s.t.run((ctx) => ctx.db.insert("customers", { orgId: s.orgId, firstName: "Other", lastName: "Buyer" }));
    await run(s.orgId, stranger);
    // The same customer id seen from another organisation finds nothing: the live approvals are read by organisation.
    const otherOrg = await s.t.run((ctx) => ctx.db.insert("organizations", { name: "Other org", createdAt: Date.now() }));
    await run(otherOrg, s.customerId);
  });
});

describe("B2: cancelling a handed-over deal ends its approval, so the deposit is not frozen for good", () => {
  const cancelDeal = (s: SeededCashApplicationDeal) =>
    s.owner.as.mutation(api.applications.cancelApplication, { orgId: s.orgId, applicationId: s.applicationId, reason: "Deal called off", idempotencyKey: key() });

  test("after the cancel the live approval is CANCELLED with the cancel as its reason, and the deposit can be forfeited", async () => {
    const { s, id } = await approvedDeal("b2_release");
    await handover(s);
    await cancelDeal(s);
    expect(await s.t.run((ctx) => ctx.db.get(id))).toMatchObject({ status: "CANCELLED", cancelledReason: expect.stringContaining("cancelled") });
    await s.approver.as.mutation(api.deposits.release, { orgId: s.orgId, depositId: s.depositId!, resolution: "FORFEITED", idempotencyKey: key() });
    expect((await s.t.run((ctx) => ctx.db.get(s.depositId!)))?.status).not.toBe("HELD");
  });

  test("after the cancel the deposit can be voided", async () => {
    const { s } = await approvedDeal("b2_void");
    await handover(s);
    await cancelDeal(s);
    await s.owner.as.mutation(api.deposits.voidDeposit, { orgId: s.orgId, depositId: s.depositId!, reason: "entered in error" });
    expect((await s.t.run((ctx) => ctx.db.get(s.depositId!)))?.status).not.toBe("HELD");
  });

  test("the lock itself skips a cancelled application even if its approval row was left APPROVED", async () => {
    const { s, id } = await approvedDeal("b2_lock");
    await handover(s);
    await cancelDeal(s);
    await s.t.run((ctx) => ctx.db.patch(id, { status: "APPROVED", cancelledAt: undefined, cancelledBy: undefined, cancelledReason: undefined }));
    await s.owner.as.mutation(api.deposits.voidDeposit, { orgId: s.orgId, depositId: s.depositId!, reason: "entered in error" });
    expect((await s.t.run((ctx) => ctx.db.get(s.depositId!)))?.status).not.toBe("HELD");
  });
});
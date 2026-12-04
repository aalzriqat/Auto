// NON-PILOT-CERTIFYING: turns the balance switch off through vi.mock to exercise the doors; every other switch keeps its shipped value.
/**
 * SCRUM-968 round 6: an unbound opening reservation deposit is customer credit, so ANY sale of the customer may take it. When it is
 * an input of another deal's live, handed-over, APPROVED balance, taking it would change that deal's approved terms
 * (TERMS_CHANGED) and strand a car that has already left. The shared selection (pay-first and the writer) therefore leaves it
 * out for every other sale: the other sale sees LESS cover, so its own pay-first refuses it (fails closed) instead of consuming it.
 *
 * Money literals are JOD. Evidence boundary: convex-test (serialized; proves rules, not OCC).
 */
import { beforeEach, describe, expect, test, vi } from "vitest";
import { addCashApplication, seedCashApplicationDeal, type SeededCashApplicationDeal } from "../test-utils/cashApplicationDealFixture";
import { refusalDataOf } from "../test-utils/financedDealFixture";
import { api } from "./_generated/api";
import type { Id } from "./_generated/dataModel";

const pilot = vi.hoisted(() => ({ balanceDisabled: false }));
vi.mock("./utils/saleDebtContainment", async (importOriginal) =>
  (await import("../test-utils/pilotSwitchMock")).saleDebtSwitchModule(await importOriginal(), pilot));
vi.mock("./rateLimit", () => ({
  rateLimiter: { limit: vi.fn().mockResolvedValue({ ok: true }), check: vi.fn().mockResolvedValue({ ok: true, retryAfter: 0 }) },
  checkTenantWriteLimit: vi.fn().mockResolvedValue({ ok: true, retryAfter: 0 }),
}));

const MODULES = import.meta.glob("./**/*.*s");
const DAY = 86_400_000;
let counter = 0;
const key = () => `k968o-${++counter}`;

beforeEach(() => { pilot.balanceDisabled = false; });

const request = (s: SeededCashApplicationDeal) =>
  s.salesperson.as.mutation(api.cashSaleBalanceApprovals.requestBalanceApproval, {
    orgId: s.orgId, applicationId: s.applicationId, reason: "Customer pays the balance on delivery", idempotencyKey: key(),
  });
const decide = (s: SeededCashApplicationDeal, approvalId: Id<"cashSaleBalanceApprovals">) =>
  s.approver.as.mutation(api.cashSaleBalanceApprovals.decideBalanceApproval, { orgId: s.orgId, approvalId, status: "APPROVED", idempotencyKey: key() });
const handover = async (s: SeededCashApplicationDeal) => {
  const stamp = await s.owner.as.query(api.applications.handoverStamp, { orgId: s.orgId, applicationId: s.applicationId });
  return s.salesperson.as.mutation(api.applications.registerVehicleHandover, {
    orgId: s.orgId, applicationId: s.applicationId, economicsStamp: stamp ?? undefined,
  });
};
const finalize = (s: SeededCashApplicationDeal) =>
  s.owner.as.mutation(api.applications.finalizeDeal, { orgId: s.orgId, applicationId: s.applicationId, idempotencyKey: key() });
async function declareNoCosts(s: SeededCashApplicationDeal) {
  const args = { orgId: s.orgId, applicationId: s.applicationId };
  const expectedVersion = await s.salesperson.as.mutation(api.cashDealCloseout.declareNoCosts, args);
  await s.approver.as.mutation(api.cashDealCloseout.confirmNoCosts, { ...args, expectedVersion });
}
const statusOf = (s: SeededCashApplicationDeal, id: Id<"cashSaleBalanceApprovals">) => s.t.run(async (ctx) => (await ctx.db.get(id))?.status);

/** An unbound (names no VIN) opening reservation of 1,000: customer credit, free to be taken by any sale of the customer. */
const unboundOpening = (s: SeededCashApplicationDeal) =>
  s.t.run((ctx) =>
    ctx.db.insert("deposits", {
      orgId: s.orgId, customerId: s.customerId, amount: 1000, amountMinor: 1_000_000, currency: "JOD", status: "HELD",
      holdActive: false, usesVehicleHoldRows: false, origin: "OPENING", openingDepositKind: "RESERVATION",
      createdBy: s.owner.userId, createdAt: Date.now(),
    }));

/** Deal A (5,000 quote deposit + the opening 1,000, 14,000 balance approved) and a second sale B of the same customer. */
async function dealAWithSecondSale(tag: string, bDepositJod: number) {
  const a = await seedCashApplicationDeal(tag, MODULES);
  const openingId = await unboundOpening(a);
  await a.t.run((ctx) => ctx.db.patch(a.applicationId, { expectedPaymentDate: Date.now() + 14 * DAY, expectedPaymentMethod: "CASH" }));
  const approvalId = await request(a);
  await decide(a, approvalId);
  const added = await addCashApplication(a, `${tag}b`, { depositJod: bDepositJod });
  await a.t.run((ctx) => ctx.db.patch(added.applicationId, { expectedPaymentDate: Date.now() + 14 * DAY, expectedPaymentMethod: "CASH" }));
  const b: SeededCashApplicationDeal = { ...a, ...added, depositId: added.depositId as never };
  return { a, b, approvalId, openingId };
}
const approvalOf = (s: SeededCashApplicationDeal, id: Id<"cashSaleBalanceApprovals">) => s.t.run((ctx) => ctx.db.get(id));
const depositStatus = (s: SeededCashApplicationDeal, id: Id<"deposits">) => s.t.run(async (ctx) => (await ctx.db.get(id))?.status);

describe("an unbound opening deposit that is an input of another deal's live handed-over approval", () => {
  test("another sale of the customer cannot take it: it sees less cover, its handover refuses (it needs its own approval), the deposit stays HELD and A still finalizes", async () => {
    const { a, b, approvalId, openingId } = await dealAWithSecondSale("o6_other", 19000);
    await handover(a);
    await declareNoCosts(a);

    // B bills 20,000 against a 19,000 quote deposit; only the opening 1,000 would cover it, and that is A's.
    const refusal = await refusalDataOf((async () => { await handover(b); await declareNoCosts(b); await finalize(b); })());
    expect(refusal?.code).toBe("CASH_HANDOVER_BALANCE_UNAPPROVED");
    expect(await depositStatus(a, openingId)).toBe("HELD");

    await finalize(a);
    expect(await statusOf(a, approvalId)).toBe("CONSUMED");
    expect(await depositStatus(a, openingId)).toBe("APPLIED");
  });

  test("the approved deal's own finalize still takes the opening deposit it was approved with", async () => {
    const { a, approvalId, openingId } = await dealAWithSecondSale("o6_own", 5000);
    await handover(a);
    await declareNoCosts(a);
    await finalize(a);
    expect(await statusOf(a, approvalId)).toBe("CONSUMED");
    expect(await depositStatus(a, openingId)).toBe("APPLIED");
  });

  test("the row is A's from the moment A is approved, handed over or not: another sale cannot take it, and A still finalizes with it (round 8)", async () => {
    const { a, b, approvalId, openingId } = await dealAWithSecondSale("o6_before", 19000);
    expect(await refusalDataOf(handover(b))).toMatchObject({ code: "CASH_HANDOVER_BALANCE_UNAPPROVED" });
    expect(await depositStatus(a, openingId)).toBe("HELD");
    await handover(a);
    await declareNoCosts(a);
    await finalize(a);
    expect(await statusOf(a, approvalId)).toBe("CONSUMED");
    expect(await depositStatus(a, openingId)).toBe("APPLIED");
  });});

/** A reservation that names the car (B's own), so only a sale of that VIN may take it. */
const boundOpening = (s: SeededCashApplicationDeal, vehicleId: Id<"vehicles">) =>
  s.t.run((ctx) =>
    ctx.db.insert("deposits", {
      orgId: s.orgId, customerId: s.customerId, vehicleId, amount: 1000, amountMinor: 1_000_000, currency: "JOD", status: "HELD",
      holdActive: false, usesVehicleHoldRows: false, origin: "OPENING", openingDepositKind: "RESERVATION",
      createdBy: s.owner.userId, createdAt: Date.now(),
    }));

describe("the exclusion hides only what the approved deal could have counted (round 7)", () => {
  test("a reservation bound to the other sale's own car stays its own: it is handed over without an approval, and finalizes after A closes", async () => {
    const { a, b, approvalId, openingId } = await dealAWithSecondSale("o7_own_car", 19000);
    const ownCarId = await boundOpening(a, b.vehicleId);
    await handover(a);
    await declareNoCosts(a);
    // B: 19,000 quote deposit + its own car's 1,000 reservation covers the invoice, so no approval is needed.
    await handover(b);
    await declareNoCosts(b);
    await finalize(a);
    expect(await statusOf(a, approvalId)).toBe("CONSUMED");
    expect(await depositStatus(a, openingId)).toBe("APPLIED");
    await finalize(b);
    expect(await depositStatus(a, ownCarId)).toBe("APPLIED");
  });

  test("a balance approval for another sale simply sees less cover while a live approval holds the row, and stays valid whatever happens to that deal (no approved deal depends on another's lifetime)", async () => {
    const { a, b, approvalId, openingId } = await dealAWithSecondSale("o7_request", 5000);
    const bApproval = await request(b);
    await decide(b, bApproval);
    expect(await approvalOf(b, bApproval)).toMatchObject({ openingDepositMinor: 0, balanceMinor: 15_000_000, openingDepositIds: [] });
    await handover(a);
    await handover(b);
    await declareNoCosts(a);
    await declareNoCosts(b);
    await finalize(a);
    expect(await depositStatus(a, openingId)).toBe("APPLIED");
    await finalize(b);
    expect(await statusOf(a, approvalId)).toBe("CONSUMED");
    expect(await statusOf(b, bApproval)).toBe("CONSUMED");
  });

  test("a pending request made before the other approval cannot be approved with the row the other approval recorded: two approvals never record the same row", async () => {
    const a = await seedCashApplicationDeal("o7_decide", MODULES);
    await a.t.run((ctx) => ctx.db.patch(a.applicationId, { expectedPaymentDate: Date.now() + 14 * DAY, expectedPaymentMethod: "CASH" }));
    const added = await addCashApplication(a, "o7_decideb", { depositJod: 5000 });
    const b: SeededCashApplicationDeal = { ...a, ...added, depositId: added.depositId as never };
    await a.t.run((ctx) => ctx.db.patch(added.applicationId, { expectedPaymentDate: Date.now() + 14 * DAY, expectedPaymentMethod: "CASH" }));
    const openingId = await unboundOpening(a);
    const pendingB = await request(b);
    const aApproval = await request(a);
    await decide(a, aApproval);
    expect(await refusalDataOf(decide(b, pendingB))).toMatchObject({ code: "CASH_BALANCE_APPROVAL_TERMS_CHANGED" });
    expect((await approvalOf(a, aApproval))?.openingDepositIds).toEqual([openingId]);
    const again = await request(b);
    await decide(b, again);
    expect((await approvalOf(b, again))?.openingDepositIds).toEqual([]);
  });
  test("unrelated live approvals elsewhere in the organisation never strand an approved deal's finalize", async () => {
    const { a, b, approvalId, openingId } = await dealAWithSecondSale("o7_org_wide", 5000);
    await handover(a);
    await declareNoCosts(a);
    const other = await a.t.run((ctx) => ctx.db.insert("customers", { orgId: a.orgId, firstName: "Other", lastName: "Buyer" }));
    await a.t.run(async (ctx) => {
      const { _id, _creationTime, ...row } = (await ctx.db.get(approvalId))!;
      for (let i = 0; i < 201; i++) {
        await ctx.db.insert("cashSaleBalanceApprovals", {
          ...row, applicationId: b.applicationId, quoteId: b.quoteId, vehicleId: b.vehicleId, customerId: other,
          status: "APPROVED", idempotencyKey: `unrelated-${i}`,
        });
      }
    });
    await finalize(a);
    expect(await statusOf(a, approvalId)).toBe("CONSUMED");
    expect(await depositStatus(a, openingId)).toBe("APPLIED");
  });
});

describe("the approved deal's own shortcut (round 7)", () => {
  test("51 live approvals of the SAME customer refuse another sale's pay-first on overflow, yet the approved deal's own finalize never reads them", async () => {
    const { a, b, approvalId, openingId } = await dealAWithSecondSale("o7_same_customer", 19000);
    await handover(a);
    await declareNoCosts(a);
    const third = await addCashApplication(a, "o7_same_customer_c", { depositJod: 5000 });
    await a.t.run(async (ctx) => {
      const { _id, _creationTime, ...row } = (await ctx.db.get(approvalId))!;
      for (let i = 0; i < 51; i++) {
        await ctx.db.insert("cashSaleBalanceApprovals", {
          ...row, applicationId: third.applicationId, quoteId: third.quoteId, vehicleId: third.vehicleId, openingDepositMinor: 0, openingDepositIds: [], idempotencyKey: `same-customer-${i}`,
        });
      }
    });
    const refusal = await refusalDataOf(handover(b));
    expect(refusal?.code).toBe("CASH_TERMS_LOCKED_AFTER_HANDOVER");
    await finalize(a);
    expect(await statusOf(a, approvalId)).toBe("CONSUMED");
    expect(await depositStatus(a, openingId)).toBe("APPLIED");
  });
});

describe("the approval owns the opening rows its terms counted (round 8)", () => {
  const cancelReservation = (s: SeededCashApplicationDeal, depositId: Id<"deposits">) =>
    s.owner.as.mutation(api.openingDepositRefunds.cancelOpeningRefundReservation, {
      orgId: s.orgId, depositId, reservationKey: "reservation-1", confirmedUnpaid: true, reason: "payout never happened",
    });
  const reservedUnbound = (s: SeededCashApplicationDeal) =>
    s.t.run(async (ctx) => {
      const period = (await ctx.db.query("accountingPeriods").first())!;
      return ctx.db.insert("deposits", {
        orgId: s.orgId, customerId: s.customerId, amount: 1000, amountMinor: 1_000_000, currency: "JOD", status: "HELD",
        holdActive: false, usesVehicleHoldRows: false, origin: "OPENING", openingDepositKind: "RESERVATION",
        openingRefundReservation: { key: "reservation-1", reservedBy: s.owner.userId, reservedAt: Date.now(), periodId: period._id, method: "CASH" },
        createdBy: s.owner.userId, createdAt: Date.now(),
      });
    });
  const setPayment = (s: SeededCashApplicationDeal) =>
    s.t.run((ctx) => ctx.db.patch(s.applicationId, { expectedPaymentDate: Date.now() + 14 * DAY, expectedPaymentMethod: "CASH" }));

  test("Seat 2's sequence: B approved without the row, the reservation cancelled, A approved with it and handed over; B can never take it and A finalizes", async () => {
    const a = await seedCashApplicationDeal("o8_seat2", MODULES);
    const added = await addCashApplication(a, "o8_seat2b", { depositJod: 19000 });
    const b: SeededCashApplicationDeal = { ...a, ...added, depositId: added.depositId as never };
    await setPayment(a);
    await setPayment(b);
    const rowId = await reservedUnbound(a);
    const bApproval = await request(b);
    await decide(b, bApproval);
    await cancelReservation(a, rowId);
    const aApproval = await request(a);
    await decide(a, aApproval);
    await handover(a);
    await handover(b);
    await declareNoCosts(a);
    await declareNoCosts(b);
    await finalize(b);
    expect(await depositStatus(a, rowId)).toBe("HELD");
    expect(await statusOf(b, bApproval)).toBe("CONSUMED");
    await finalize(a);
    expect(await statusOf(a, aApproval)).toBe("CONSUMED");
    expect(await depositStatus(a, rowId)).toBe("APPLIED");
  });

  test("a deposit added after the approval never enters the approved terms: A finalizes without it and it stays HELD", async () => {
    const { a, approvalId, openingId } = await dealAWithSecondSale("o8_added", 5000);
    const lateId = await unboundOpening(a);
    await handover(a);
    await declareNoCosts(a);
    await finalize(a);
    expect(await statusOf(a, approvalId)).toBe("CONSUMED");
    expect(await depositStatus(a, openingId)).toBe("APPLIED");
    expect(await depositStatus(a, lateId)).toBe("HELD");
  });

  test("the approval records the exact rows its terms counted", async () => {
    const { a, approvalId, openingId } = await dealAWithSecondSale("o8_records", 5000);
    expect(await approvalOf(a, approvalId)).toMatchObject({ openingDepositMinor: 1_000_000, openingDepositIds: [openingId] });
  });

  test("an approval with no recorded rows (legacy) is not an empty list: it holds every row it could count against another sale", async () => {
    const { a, b, approvalId, openingId } = await dealAWithSecondSale("o8_legacy", 19000);
    await a.t.run((ctx) => ctx.db.patch(approvalId, { openingDepositIds: undefined }));
    expect(await refusalDataOf(handover(b))).toMatchObject({ code: "CASH_HANDOVER_BALANCE_UNAPPROVED" });
    expect(await depositStatus(a, openingId)).toBe("HELD");
  });
});

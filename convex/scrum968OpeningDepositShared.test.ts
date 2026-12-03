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

  test("before A is handed over nothing is locked: another sale may still take the opening deposit", async () => {
    const { b, openingId, a } = await dealAWithSecondSale("o6_before", 19000);
    await handover(b);
    await declareNoCosts(b);
    await finalize(b);
    expect(await depositStatus(a, openingId)).toBe("APPLIED");
  });
});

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

  test("a balance approval for another sale is refused while a live approval counts a deposit that sale could count (so no approved deal depends on another's lifetime)", async () => {
    const { b } = await dealAWithSecondSale("o7_request", 5000);
    expect(await refusalDataOf(request(b))).toMatchObject({ code: "CASH_BALANCE_OPENING_DEPOSIT_IN_ANOTHER_APPROVAL" });
  });

  test("a pending request made before the other approval cannot be approved while that approval is live", async () => {
    const a = await seedCashApplicationDeal("o7_decide", MODULES);
    await a.t.run((ctx) => ctx.db.patch(a.applicationId, { expectedPaymentDate: Date.now() + 14 * DAY, expectedPaymentMethod: "CASH" }));
    const added = await addCashApplication(a, "o7_decideb", { depositJod: 5000 });
    const b: SeededCashApplicationDeal = { ...a, ...added, depositId: added.depositId as never };
    await a.t.run((ctx) => ctx.db.patch(added.applicationId, { expectedPaymentDate: Date.now() + 14 * DAY, expectedPaymentMethod: "CASH" }));
    await unboundOpening(a);
    const pendingB = await request(b);
    await decide(a, await request(a));
    expect(await refusalDataOf(decide(b, pendingB))).toMatchObject({ code: "CASH_BALANCE_OPENING_DEPOSIT_IN_ANOTHER_APPROVAL" });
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
    await a.t.run(async (ctx) => {
      const { _id, _creationTime, ...row } = (await ctx.db.get(approvalId))!;
      for (let i = 0; i < 51; i++) {
        await ctx.db.insert("cashSaleBalanceApprovals", {
          ...row, applicationId: b.applicationId, vehicleId: b.vehicleId, openingDepositMinor: 0, idempotencyKey: `same-customer-${i}`,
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

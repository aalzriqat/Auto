// NON-PILOT-CERTIFYING: turns the balance switch off through test-utils/pilotSwitchMock.ts and opens the RT11 doors (for the direct commission door) to exercise the post-pilot path.
/**
 * SCRUM-968 PR 1: the commission of a balance sale accrues at completion but is PAYABLE only once the customer invoice is
 * settled (ADR 2026-12-02; packet "Commission rule").
 *
 * Invariants:
 *  - `commissionHeldForUnsettledBalance` is true exactly when the sale carries a balance approval AND its customer invoice
 *    position is not CLOSED (an unproven invoice, UNKNOWN, holds too: fail closed);
 *  - it is enforced at every place a commission becomes payable: the payroll sweep, the extra deal commission lines,
 *    run approval, run payment and the direct commission door;
 *  - the shared owed rule `isCommissionOwed` is NOT changed: the Commission Payable reconciliation still counts a held
 *    commission as owed, because the accrual is on the books.
 *
 * The receipt doors ship in PR 2, so "the customer paid the balance" is simulated by inserting the same two rows a receipt
 * writes (a SETTLED canonical payment and an ACTIVE allocation against the sale invoice). Evidence boundary: convex-test.
 */
import { beforeEach, describe, expect, test, vi } from "vitest";
import { seedCashApplicationDeal, type SeededCashApplicationDeal } from "../test-utils/cashApplicationDealFixture";
import { api } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { isCommissionOwed } from "./utils/commission";

const pilot = vi.hoisted(() => ({ balanceDisabled: true }));
vi.mock("./utils/saleDebtContainment", async (importOriginal) =>
  (await import("../test-utils/pilotSwitchMock")).saleDebtSwitchModule(await importOriginal(), pilot));
vi.mock("./utils/rt11DoorContainment", async (importOriginal) =>
  (await import("../test-utils/rt11DoorSwitches")).openRt11Doors(
    await importOriginal<typeof import("./utils/rt11DoorContainment")>()
  ));
vi.mock("./rateLimit", () => ({
  rateLimiter: { limit: vi.fn().mockResolvedValue({ ok: true }), check: vi.fn().mockResolvedValue({ ok: true, retryAfter: 0 }) },
  checkTenantWriteLimit: vi.fn().mockResolvedValue({ ok: true, retryAfter: 0 }),
}));

const MODULES = import.meta.glob("./**/*.*s");
const DAY = 86_400_000;
const BALANCE_MINOR = 15_000_000;
let counter = 0;
const key = () => `k968c-${++counter}`;

beforeEach(() => { pilot.balanceDisabled = false; });

/** A cash application sold with a 15,000 approved balance on 20,000, completed, with a 100 JOD commission. */
async function balanceSale(tag: string) {
  const s = await seedCashApplicationDeal(tag, MODULES);
  await s.t.run((ctx) => ctx.db.patch(s.applicationId, { expectedPaymentDate: Date.now() + 14 * DAY }));
  const approvalId = await s.salesperson.as.mutation(api.cashSaleBalanceApprovals.requestBalanceApproval, {
    orgId: s.orgId, applicationId: s.applicationId, reason: "Customer pays the balance on delivery", idempotencyKey: key(),
  });
  await s.approver.as.mutation(api.cashSaleBalanceApprovals.decideBalanceApproval, {
    orgId: s.orgId, approvalId, status: "APPROVED", idempotencyKey: key(),
  });
  await s.t.run((ctx) => ctx.db.patch(s.applicationId, { vehicleHandoverAt: Date.now(), expectedPaymentMethod: "CASH" }));
  const args = { orgId: s.orgId, applicationId: s.applicationId };
  const expectedVersion = await s.salesperson.as.mutation(api.cashDealCloseout.declareNoCosts, args);
  await s.approver.as.mutation(api.cashDealCloseout.confirmNoCosts, { ...args, expectedVersion });
  await s.owner.as.mutation(api.applications.finalizeDeal, { ...args, idempotencyKey: key() });
  const sale = (await s.t.run((ctx) => ctx.db.query("sales").collect()))[0];
  await s.t.run((ctx) => ctx.db.patch(sale._id, { commissionAmount: 100 }));
  return { s, saleId: sale._id, approvalId };
}

/** What a receipt would write for the 15,000 balance; returns the allocation so a test can reopen the invoice. */
async function settleBalance(s: SeededCashApplicationDeal, saleId: Id<"sales">) {
  return await s.t.run(async (ctx) => {
    const sale = await ctx.db.get(saleId);
    const paymentId = await ctx.db.insert("canonicalPayments", {
      orgId: s.orgId, direction: "IN", payerType: "CUSTOMER", customerId: s.customerId, method: "CASH",
      amountMinor: BALANCE_MINOR, currency: "JOD", scale: 3, status: "SETTLED",
      idempotencyKey: `s968-settle-${saleId}`, createdBy: s.owner.userId, createdAt: Date.now(),
    });
    return await ctx.db.insert("paymentAllocations", {
      orgId: s.orgId, paymentId, receivableDocumentId: sale!.canonicalReceivableDocumentId!, amountMinor: BALANCE_MINOR,
      currency: "JOD", scale: 3, allocationDate: Date.now(), status: "ACTIVE", createdBy: s.owner.userId, createdAt: Date.now(),
    });
  });
}
const reopen = (s: SeededCashApplicationDeal, allocationId: Id<"paymentAllocations">) => s.t.run((ctx) => ctx.db.delete(allocationId));

const now = new Date();
const PERIOD = { periodYear: now.getUTCFullYear(), periodMonth: now.getUTCMonth() + 1 };
const createRun = (s: SeededCashApplicationDeal) => s.owner.as.mutation(api.payroll.createRun, { orgId: s.orgId, ...PERIOD });
const saleOf = (s: SeededCashApplicationDeal, saleId: Id<"sales">) => s.t.run((ctx) => ctx.db.get(saleId));

describe("SCRUM-968 commission hold: the payroll sweep", () => {
  test("a balance sale with the invoice still open is not swept into a run", async () => {
    const { s } = await balanceSale("sweep_open");
    await expect(createRun(s)).rejects.toThrow(/Nothing to pay/);
  });

  test("once the invoice is settled the same commission is swept, approved and paid exactly once", async () => {
    const { s, saleId } = await balanceSale("sweep_settled");
    await settleBalance(s, saleId);
    const runId = await createRun(s);
    const items = await s.owner.as.query(api.payroll.listRunItems, { orgId: s.orgId, runId });
    expect(items).toHaveLength(1);
    expect(items[0].commissionMinor).toBe(100_000);
    await s.owner.as.mutation(api.payroll.approveRun, { orgId: s.orgId, runId });
    await s.owner.as.mutation(api.payroll.payRun, { orgId: s.orgId, runId, method: "CASH" });
    expect((await saleOf(s, saleId))?.commissionPaidAt).toBeTypeOf("number");
  });

  test("the hold is keyed on the balance approval: the same open invoice without one is swept as before", async () => {
    const { s, saleId } = await balanceSale("sweep_nokey");
    await s.t.run((ctx) => ctx.db.patch(saleId, { cashBalanceApprovalId: undefined }));
    const runId = await createRun(s);
    expect(await s.owner.as.query(api.payroll.listRunItems, { orgId: s.orgId, runId })).toHaveLength(1);
  });

  test("an extra deal commission line on a held sale is held too, and released with it", async () => {
    const { s, saleId } = await balanceSale("sweep_line");
    await s.t.run(async (ctx) => {
      await ctx.db.patch(saleId, { commissionAmount: 0 });
      await ctx.db.insert("dealCommissionLines", {
        orgId: s.orgId, saleId, kind: "SALE", employeeId: s.salesperson.userId, amountMinor: 50_000, currency: "JOD", createdBy: s.owner.userId,
      });
    });
    await expect(createRun(s)).rejects.toThrow(/Nothing to pay/);
    await settleBalance(s, saleId);
    const runId = await createRun(s);
    const items = await s.owner.as.query(api.payroll.listRunItems, { orgId: s.orgId, runId });
    expect(items.map((i) => i.commissionMinor)).toEqual([50_000]);
  });
  test("a sale whose invoice cannot be proven (UNKNOWN) is held too: the hold fails closed", async () => {
    const { s, saleId } = await balanceSale("sweep_unknown");
    await settleBalance(s, saleId);
    await s.t.run((ctx) => ctx.db.patch(saleId, { canonicalReceivableDocumentId: undefined }));
    await expect(createRun(s)).rejects.toThrow(/Nothing to pay/);
  });
});

describe("SCRUM-968 commission hold: approval and payment re-check at the moment money moves", () => {
  test("an invoice reopened after the run was drafted is dropped at approval, and the commission stays unpaid", async () => {
    const { s, saleId } = await balanceSale("approve_reopened");
    const allocationId = await settleBalance(s, saleId);
    const runId = await createRun(s);
    await reopen(s, allocationId);
    // The held commission is the run's only payable, so approval has nothing left to authorize and is refused.
    await expect(s.owner.as.mutation(api.payroll.approveRun, { orgId: s.orgId, runId })).rejects.toThrow();
    expect((await saleOf(s, saleId))?.commissionPaidAt).toBeUndefined();
  });

  test("an invoice reopened after approval stops the payment (the live payable differs from the approved snapshot)", async () => {
    const { s, saleId } = await balanceSale("pay_reopened");
    const allocationId = await settleBalance(s, saleId);
    const runId = await createRun(s);
    await s.owner.as.mutation(api.payroll.approveRun, { orgId: s.orgId, runId });
    await reopen(s, allocationId);
    // Drift sends the run back for re-approval (returned, so the transition persists) instead of paying.
    expect(await s.owner.as.mutation(api.payroll.payRun, { orgId: s.orgId, runId, method: "CASH" })).toEqual({ status: "NEEDS_REAPPROVAL" });
    expect((await saleOf(s, saleId))?.commissionPaidAt).toBeUndefined();
  });
});

describe("SCRUM-968 commission hold: the direct commission door", () => {
  const payDirect = (s: SeededCashApplicationDeal, saleId: Id<"sales">) =>
    s.owner.as.mutation(api.sales.markCommissionPaid, { orgId: s.orgId, saleId, paymentMethod: "CASH", idempotencyKey: key() });

  test("is refused while the invoice is open, and nothing is written", async () => {
    const { s, saleId } = await balanceSale("direct_open");
    await expect(payDirect(s, saleId)).rejects.toThrow();
    expect((await saleOf(s, saleId))?.commissionPaidAt).toBeUndefined();
  });

  test("pays once the invoice is settled", async () => {
    const { s, saleId } = await balanceSale("direct_settled");
    await settleBalance(s, saleId);
    await payDirect(s, saleId);
    expect((await saleOf(s, saleId))?.commissionPaidAt).toBeTypeOf("number");
  });
});

describe("SCRUM-968 commission hold: the shared owed rule is unchanged", () => {
  test("a held commission still reads as owed, so the Commission Payable reconciliation keeps matching the ledger", async () => {
    const { s, saleId } = await balanceSale("owed_rule");
    const sale = await saleOf(s, saleId);
    expect(sale?.cashBalanceApprovalId).toBeDefined();
    expect(isCommissionOwed(sale!)).toBe(true);
  });
});

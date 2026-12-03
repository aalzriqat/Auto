// NON-PILOT-CERTIFYING: turns the balance and sale-invoice receipt switches off through test-utils/pilotSwitchMock.ts to exercise the dark paths; the customer payout switch keeps its shipped value (on).
/**
 * SCRUM-968 PR 2, Part B4: cancelling a CLOSED cash application whose sale invoice holds applied customer receipts keeps the money
 * as customer credit (RETAIN_CREDIT). It is never paid out here: a refund goes only through the existing approved-refund doors,
 * which stay dark behind CUSTOMER_CREDIT_PAYOUT_PILOT_DISABLED.
 *
 * Money literals are minor units (JOD, 3 decimals). Evidence boundary: convex-test (serialized; proves rules, not OCC).
 */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { seedCashApplicationDeal, type SeededCashApplicationDeal } from "../test-utils/cashApplicationDealFixture";
import { api } from "./_generated/api";
import { PERMISSIONS } from "./utils/permissions";

const pilot = vi.hoisted(() => ({ balanceDisabled: false, payoutDisabled: true, invoiceDoorsDisabled: false }));
vi.mock("./utils/saleDebtContainment", async (importOriginal) =>
  (await import("../test-utils/pilotSwitchMock")).saleDebtSwitchModule(await importOriginal(), pilot));
vi.mock("./utils/customerCreditPayoutContainment", async (importOriginal) =>
  (await import("../test-utils/pilotSwitchMock")).pilotSwitchModule(await importOriginal(), pilot));
vi.mock("./rateLimit", () => ({
  rateLimiter: { limit: vi.fn().mockResolvedValue({ ok: true }), check: vi.fn().mockResolvedValue({ ok: true, retryAfter: 0 }) },
  checkTenantWriteLimit: vi.fn().mockResolvedValue({ ok: true, retryAfter: 0 }),
}));
beforeEach(() => { pilot.balanceDisabled = false; pilot.payoutDisabled = true; pilot.invoiceDoorsDisabled = false; });
afterEach(() => { pilot.balanceDisabled = true; pilot.invoiceDoorsDisabled = true; });

const MODULES = import.meta.glob("./**/*.*s");
const DAY = 86_400_000;
let counter = 0;
const key = () => `k968x-${++counter}`;

/** A cash deal closed under an approved balance: the invoice stays open for 15,000 JOD. */
async function closedDeal(tag: string) {
  const s = await seedCashApplicationDeal(tag, MODULES);
  const date = Date.now() + 14 * DAY;
  await s.t.run((ctx) => ctx.db.patch(s.applicationId, { expectedPaymentDate: date, expectedPaymentMethod: "CASH" }));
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
  await s.owner.as.mutation(api.applications.finalizeDeal, { ...args, idempotencyKey: key() });
  const app = (await s.t.run((ctx) => ctx.db.get(s.applicationId)))!;
  expect(app.status).toBe("CLOSED");
  return { s, saleId: app.finalizedSaleId! };
}
type Closed = Awaited<ReturnType<typeof closedDeal>>;

const record = (c: Closed) => c.s.accountant.as.mutation(api.collections.recordPayment, {
  orgId: c.s.orgId, customerId: c.s.customerId, amount: 3_000, method: "CASH", paymentDate: Date.now(), idempotencyKey: key(), invoiceSaleId: c.saleId,
});
const claimOf = (c: Closed) => c.s.t.run(async (ctx) => (await ctx.db.query("invoiceReceiptApplications").collect())[0]);
const activate = async (c: Closed) => {
  const claim = await claimOf(c);
  await c.s.owner.as.mutation(api.collections.activateSaleInvoiceReceipt, {
    orgId: c.s.orgId, applicationId: claim._id, amountMinor: claim.amountMinor, idempotencyKey: key(),
  });
};
const cancelDeal = (s: SeededCashApplicationDeal, as = s.owner.as) =>
  as.mutation(api.applications.cancelApplication, { orgId: s.orgId, applicationId: s.applicationId, reason: "Deal called off", idempotencyKey: key() });
const state = (c: Closed) => c.s.t.run(async (ctx) => ({
  app: (await ctx.db.get(c.s.applicationId))!.status,
  sale: (await ctx.db.get(c.saleId))!.status,
  claims: (await ctx.db.query("invoiceReceiptApplications").collect()).map((row) => row.status),
  positions: (await ctx.db.query("receiptRetainedPositions").collect()).map((row) => row.remainingUnappliedMinor),
  payouts: (await ctx.db.query("canonicalPayments").collect()).filter((row) => row.direction === "OUT").length,
  refundEvents: (await ctx.db.query("accountingEvents").collect()).filter((row) => row.eventType === "RETAINED_CREDIT_REFUNDED").length,
}));

describe("SCRUM-968 cancel of a closed cash application with collections", () => {
  test("an applied receipt returns to the customer's credit; nothing is paid out", async () => {
    const c = await closedDeal("x_applied");
    await record(c);
    await activate(c);
    expect((await state(c)).positions).toEqual([0]);
    await cancelDeal(c.s);
    expect(await state(c)).toEqual({
      app: "CANCELLED", sale: "CANCELLED", claims: ["REVERSED"], positions: [3_000_000], payouts: 0, refundEvents: 0,
    });
  });

  test("a pending claim is cancelled and the money stays customer credit", async () => {
    const c = await closedDeal("x_pending");
    await record(c);
    await cancelDeal(c.s);
    expect(await state(c)).toMatchObject({ app: "CANCELLED", claims: ["CANCELLED"], positions: [3_000_000], payouts: 0 });
  });

  test("a deal with no collections cancels as before", async () => {
    const c = await closedDeal("x_none");
    await cancelDeal(c.s);
    expect(await state(c)).toMatchObject({ app: "CANCELLED", sale: "CANCELLED", claims: [], payouts: 0 });
  });

  test("applied credit is moved by a finance user only: a manager without manage:finance is refused and nothing changes", async () => {
    const c = await closedDeal("x_perm");
    await record(c);
    await activate(c);
    const manager = await c.s.t.run(async (ctx) => {
      const userId = await ctx.db.insert("users", { clerkId: "x_perm_mgr", email: "x.mgr@e.com", name: "Manager" });
      const roleId = await ctx.db.insert("roles", { orgId: c.s.orgId, name: "Closer", permissions: [PERMISSIONS.CANCEL_CLOSED_DEAL, PERMISSIONS.VIEW_SALES] });
      await ctx.db.insert("memberships", { orgId: c.s.orgId, userId, roleId });
      return { clerkId: "x_perm_mgr" };
    });
    const before = await state(c);
    await expect(cancelDeal(c.s, c.s.t.withIdentity({ subject: manager.clerkId, clerkId: manager.clerkId }))).rejects.toMatchObject({ data: { code: "FORBIDDEN" } });
    expect(await state(c)).toEqual(before);
    expect(before.app).toBe("CLOSED");
  });

  test("a non-owner holding the cancel permissions plus manage:finance cancels a deal with applied receipts and the credit moves", async () => {
    const c = await closedDeal("x_perm_pos");
    await record(c);
    await activate(c);
    const finance = await c.s.t.run(async (ctx) => {
      const userId = await ctx.db.insert("users", { clerkId: "x_perm_fin", email: "x.fin@e.com", name: "Finance closer" });
      const roleId = await ctx.db.insert("roles", { orgId: c.s.orgId, name: "Finance closer", permissions: [PERMISSIONS.CANCEL_CLOSED_DEAL, PERMISSIONS.VIEW_SALES, PERMISSIONS.MANAGE_FINANCE] });
      await ctx.db.insert("memberships", { orgId: c.s.orgId, userId, roleId });
      return { clerkId: "x_perm_fin" };
    });
    expect((await state(c)).positions).toEqual([0]);
    await cancelDeal(c.s, c.s.t.withIdentity({ subject: finance.clerkId, clerkId: finance.clerkId }));
    expect(await state(c)).toEqual({
      app: "CANCELLED", sale: "CANCELLED", claims: ["REVERSED"], positions: [3_000_000], payouts: 0, refundEvents: 0,
    });
  });
  test("a replay of the cancel with the same key changes nothing more", async () => {
    const c = await closedDeal("x_replay");
    await record(c);
    await activate(c);
    const replayKey = key();
    const run = () => c.s.owner.as.mutation(api.applications.cancelApplication, {
      orgId: c.s.orgId, applicationId: c.s.applicationId, reason: "Deal called off", idempotencyKey: replayKey,
    });
    await run();
    const done = await state(c);
    await run();
    expect(await state(c)).toEqual(done);
  });

  test("a manager without manage:finance may still cancel a deal that has no applied receipts", async () => {
    const c = await closedDeal("x_noperm_none");
    const manager = await c.s.t.run(async (ctx) => {
      const userId = await ctx.db.insert("users", { clerkId: "x_np_mgr", email: "x.np@e.com", name: "Manager" });
      const roleId = await ctx.db.insert("roles", { orgId: c.s.orgId, name: "Closer", permissions: [PERMISSIONS.CANCEL_CLOSED_DEAL, PERMISSIONS.VIEW_SALES] });
      await ctx.db.insert("memberships", { orgId: c.s.orgId, userId, roleId });
      return { clerkId: "x_np_mgr" };
    });
    await cancelDeal(c.s, c.s.t.withIdentity({ subject: manager.clerkId, clerkId: manager.clerkId }));
    expect((await state(c)).app).toBe("CANCELLED");
  });
});

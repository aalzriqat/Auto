// NON-PILOT-CERTIFYING: turns the balance and sale-invoice receipt switches off through test-utils/pilotSwitchMock.ts to exercise the dark paths; the customer payout switch keeps its shipped value (on).
/**
 * SCRUM-968 PR 2, Part C: `commissionHolds.listHeldCommissions` names the commissions payroll is holding because the sale's
 * customer invoice is unsettled or cannot be proven, with the reason. It is a read; the hold itself is PR 1's predicate, which
 * this list shares, and `isCommissionOwed` is unchanged.
 *
 * Money literals are minor units (JOD, 3 decimals). Evidence boundary: convex-test (serialized; proves rules, not OCC).
 */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { seedCashApplicationDeal, type SeededCashApplicationDeal } from "../test-utils/cashApplicationDealFixture";
import { api } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { isCommissionOwed } from "./utils/commission";
import { PERMISSIONS, type Permission } from "./utils/permissions";

const pilot = vi.hoisted(() => ({ balanceDisabled: false, payoutDisabled: true, invoiceDoorsDisabled: false }));
vi.mock("./utils/saleDebtContainment", async (importOriginal) =>
  (await import("../test-utils/pilotSwitchMock")).saleDebtSwitchModule(await importOriginal(), pilot));
vi.mock("./utils/customerCreditPayoutContainment", async (importOriginal) =>
  (await import("../test-utils/pilotSwitchMock")).pilotSwitchModule(await importOriginal(), pilot));
vi.mock("./rateLimit", () => ({
  rateLimiter: { limit: vi.fn().mockResolvedValue({ ok: true }), check: vi.fn().mockResolvedValue({ ok: true, retryAfter: 0 }) },
  checkTenantWriteLimit: vi.fn().mockResolvedValue({ ok: true, retryAfter: 0 }),
}));
beforeEach(() => { pilot.balanceDisabled = false; pilot.invoiceDoorsDisabled = false; });
afterEach(() => { pilot.balanceDisabled = true; pilot.invoiceDoorsDisabled = true; });

const MODULES = import.meta.glob("./**/*.*s");
const DAY = 86_400_000;
const BALANCE_MINOR = 15_000_000;
let counter = 0;
const key = () => `k968h-${++counter}`;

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
  return { s, saleId: sale._id };
}

const held = (s: SeededCashApplicationDeal) => s.owner.as.query(api.commissionHolds.listHeldCommissions, { orgId: s.orgId });
const payBalance = (s: SeededCashApplicationDeal, saleId: Id<"sales">) => s.accountant.as.mutation(api.collections.recordPayment, {
  orgId: s.orgId, customerId: s.customerId, amount: 15_000, method: "CASH", paymentDate: Date.now(), idempotencyKey: key(), invoiceSaleId: saleId,
});

describe("SCRUM-968 held commissions: the listing", () => {
  test("a balance sale with the invoice still open is listed with its reason, the amount owed on the invoice and its commission", async () => {
    const { s, saleId } = await balanceSale("h_open");
    const out = await held(s);
    expect(out.truncated).toBe(false);
    expect(out.held).toEqual([expect.objectContaining({
      saleId, salespersonId: s.salesperson.userId, commissionMinor: 100_000, currency: "JOD",
      reason: "INVOICE_UNSETTLED", invoiceOutstandingMinor: BALANCE_MINOR,
    })]);
  });

  // SCRUM-968 (SCRUM-1091, SCRUM-968#c26604): a pile of other approvals may not push the consumed one out of the bounded read.
  test("two hundred newer approvals that closed no sale do not hide the held commission or mark the list truncated", async () => {
    const { s, saleId } = await balanceSale("h_pile");
    await s.t.run(async (ctx) => {
      const consumed = (await ctx.db.query("cashSaleBalanceApprovals").collect()).find((row) => row.consumedBySaleId === saleId)!;
      const { _id, _creationTime, ...copy } = consumed;
      await ctx.db.delete(_id);
      // The consumed approval is now the NEWEST row: a read of the first rows of the organization would never reach it.
      for (let i = 0; i < 200; i += 1) {
        await ctx.db.insert("cashSaleBalanceApprovals", { ...copy, status: "REJECTED", consumedBySaleId: undefined, consumedAt: undefined, idempotencyKey: `pile-${i}` });
      }
      await ctx.db.insert("cashSaleBalanceApprovals", copy);
    });
    const out = await held(s);
    expect(out.truncated).toBe(false);
    expect(out.held.map((row) => row.saleId)).toEqual([saleId]);
  });

  test("a held commission is still owed in the shared rule: the list adds nothing to isCommissionOwed", async () => {
    const { s, saleId } = await balanceSale("h_owed");
    expect((await held(s)).held).toHaveLength(1);
    const sale = await s.t.run((ctx) => ctx.db.get(saleId));
    expect(isCommissionOwed(sale!)).toBe(true);
  });

  test("an invoice that cannot be proven is listed as unprovable with no amount", async () => {
    const { s, saleId } = await balanceSale("h_unprovable");
    await s.t.run((ctx) => ctx.db.patch(saleId, { canonicalReceivableDocumentId: undefined }));
    expect((await held(s)).held).toEqual([expect.objectContaining({ saleId, reason: "INVOICE_UNPROVABLE", invoiceOutstandingMinor: null })]);
  });

  test("a settled invoice releases the commission from the list; voiding that receipt holds it again", async () => {
    const { s, saleId } = await balanceSale("h_settled");
    const paymentId = await payBalance(s, saleId);
    const claim = (await s.t.run((ctx) => ctx.db.query("invoiceReceiptApplications").collect()))[0];
    await s.owner.as.mutation(api.collections.activateSaleInvoiceReceipt, {
      orgId: s.orgId, applicationId: claim._id, amountMinor: claim.amountMinor, idempotencyKey: key(),
    });
    expect((await held(s)).held).toEqual([]);
    await s.owner.as.mutation(api.collections.voidSaleInvoiceReceipt, {
      orgId: s.orgId, saleId, collectionPaymentId: paymentId, reason: "Entered against the wrong deal", idempotencyKey: key(),
    });
    expect((await held(s)).held).toEqual([expect.objectContaining({ saleId, reason: "INVOICE_UNSETTLED", invoiceOutstandingMinor: BALANCE_MINOR })]);
  });

  test("a sale without a balance approval is never listed, even with its invoice open", async () => {
    const { s, saleId } = await balanceSale("h_nokey");
    await s.t.run((ctx) => ctx.db.patch(saleId, { cashBalanceApprovalId: undefined }));
    expect((await held(s)).held).toEqual([]);
  });

  test("a commission already paid, a zero commission, a deleted sale or a cancelled sale is not listed", async () => {
    const { s, saleId } = await balanceSale("h_paid");
    const reset = { commissionPaidAt: undefined, commissionAmount: 100, isDeleted: undefined, status: "COMPLETED" as const };
    await s.t.run((ctx) => ctx.db.patch(saleId, { commissionPaidAt: Date.now() }));
    expect((await held(s)).held).toEqual([]);
    await s.t.run((ctx) => ctx.db.patch(saleId, { ...reset, commissionAmount: 0 }));
    expect((await held(s)).held).toEqual([]);
    await s.t.run((ctx) => ctx.db.patch(saleId, { ...reset, isDeleted: true }));
    expect((await held(s)).held).toEqual([]);
    await s.t.run((ctx) => ctx.db.patch(saleId, { ...reset, status: "CANCELLED" }));
    expect((await held(s)).held).toEqual([]);
    await s.t.run((ctx) => ctx.db.patch(saleId, reset));
    expect((await held(s)).held).toHaveLength(1);
  });

  test("a sale of another organization is never listed", async () => {
    const { s, saleId } = await balanceSale("h_tenant");
    expect((await held(s)).held).toHaveLength(1);
    await s.t.run(async (ctx) => {
      const otherOrg = await ctx.db.insert("organizations", { name: "Other dealer", createdAt: Date.now() });
      await ctx.db.patch(saleId, { orgId: otherOrg });
    });
    expect((await held(s)).held).toEqual([]);
  });

  test("only a user who can view payroll may read it; a stranger to the organization cannot", async () => {
    const { s } = await balanceSale("h_auth");
    await expect(s.accountant.as.query(api.commissionHolds.listHeldCommissions, { orgId: s.orgId })).rejects.toMatchObject({ data: { code: "FORBIDDEN" } });
    await expect(s.t.withIdentity({ subject: "not-a-member" }).query(api.commissionHolds.listHeldCommissions, { orgId: s.orgId })).rejects.toMatchObject({ data: { code: "USER_NOT_FOUND" } });
  });

  test("a non-owner whose role grants view:payroll but not manage:payroll reads the list; one with manage:payroll alone is refused", async () => {
    const { s, saleId } = await balanceSale("h_auth_pos");
    const member = async (clerkId: string, permissions: Permission[]) => {
      await s.t.run(async (ctx) => {
        const userId = await ctx.db.insert("users", { clerkId, email: `${clerkId}@e.com`, name: clerkId });
        const roleId = await ctx.db.insert("roles", { orgId: s.orgId, name: clerkId, permissions });
        await ctx.db.insert("memberships", { orgId: s.orgId, userId, roleId });
      });
      return s.t.withIdentity({ subject: clerkId, clerkId });
    };
    const viewer = await member("h_viewer", [PERMISSIONS.VIEW_PAYROLL]);
    const result = await viewer.query(api.commissionHolds.listHeldCommissions, { orgId: s.orgId });
    expect(result.held.map((row) => row.saleId)).toEqual([saleId]);
    const manager = await member("h_manager_only", [PERMISSIONS.MANAGE_PAYROLL]);
    await expect(manager.query(api.commissionHolds.listHeldCommissions, { orgId: s.orgId })).rejects.toMatchObject({ data: { code: "FORBIDDEN" } });
  });
});

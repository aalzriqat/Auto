// NON-PILOT-CERTIFYING: turns the balance and sale-invoice receipt switches off through test-utils/pilotSwitchMock.ts to exercise the dark paths; the customer payout switch keeps its shipped value (on).
/**
 * SCRUM-968 flip blocker 1 (c26604): a commission already PAID by payroll stays paid, so the receipt that settled the sale
 * invoice may not be voided once that would make the invoice unsettled again. Payroll pays a balance sale's commission only
 * while its invoice is settled (`commissionHoldOf`); reopening the invoice afterwards would leave a paid commission on a sale
 * the customer has not paid for, with no clawback to follow it.
 *
 * Precedent: the codebase has no commission clawback. A paid commission blocks cancelling the sale (`assertCommissionNotPaid`,
 * saleCancellation.ts) and the deal unwind (`DEAL_UNWIND_COMMISSION_PAID`); both refuse and send the case to a manual accounting
 * correction. This door follows them.
 *
 * Money literals are minor units (JOD, 3 decimals). Evidence boundary: convex-test (serialized; proves rules, not OCC).
 */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { activateReceipts, recordReceipt, seedBalanceSale, voidReceipt } from "../test-utils/cashBalanceSaleFixture";
import { refusalDataOf } from "../test-utils/financedDealFixture";
import { api } from "./_generated/api";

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

async function settledSale(tag: string, receiptJod = 15_000) {
  const { s, saleId } = await seedBalanceSale(tag, MODULES);
  const paymentId = await recordReceipt(s, saleId, receiptJod);
  await activateReceipts(s);
  return { s, saleId, paymentId };
}
const snapshot = (s: Awaited<ReturnType<typeof seedBalanceSale>>["s"]) => s.t.run(async (ctx) => ({
  payments: await ctx.db.query("collectionPayments").collect(),
  applications: await ctx.db.query("invoiceReceiptApplications").collect(),
  journals: (await ctx.db.query("journalEntries").collect()).length,
}));
const statusOf = async (s: Awaited<ReturnType<typeof seedBalanceSale>>["s"], id: Parameters<typeof voidReceipt>[2]) => (await s.t.run((ctx) => ctx.db.get(id)))?.status;
const voidModeOf = async (s: Awaited<ReturnType<typeof seedBalanceSale>>["s"], saleId: Parameters<typeof voidReceipt>[1]) =>
  (await s.owner.as.query(api.saleInvoiceReceiptViews.listSaleInvoiceReceipts, { orgId: s.orgId, saleId })).receipts[0]?.voidMode;

describe("SCRUM-968 receipt void after the commission was paid", () => {
  test("a paid sale commission blocks the void of the receipt that settled the invoice; nothing is written; the list says not voidable", async () => {
    const { s, saleId, paymentId } = await settledSale("pc_sale");
    await s.t.run((ctx) => ctx.db.patch(saleId, { commissionPaidAt: Date.now() }));
    const before = await snapshot(s);
    expect((await refusalDataOf(voidReceipt(s, saleId, paymentId)))?.code).toBe("RECEIPT_VOID_COMMISSION_PAID");
    expect(await snapshot(s)).toEqual(before);
    expect(await voidModeOf(s, saleId)).toBe("NOT_VOIDABLE");
  });

  test("a paid extra commission line blocks it the same way", async () => {
    const { s, saleId, paymentId } = await settledSale("pc_line");
    await s.t.run((ctx) => ctx.db.insert("dealCommissionLines", {
      orgId: s.orgId, saleId, kind: "EXECUTION", employeeId: s.salesperson.userId, amountMinor: 50_000, currency: "JOD",
      createdBy: s.owner.userId, paidAt: Date.now(),
    }));
    const before = await snapshot(s);
    expect((await refusalDataOf(voidReceipt(s, saleId, paymentId)))?.code).toBe("RECEIPT_VOID_COMMISSION_PAID");
    expect(await snapshot(s)).toEqual(before);
  });

  test("a REMOVED paid line does not block (it is no longer part of the sale's commission)", async () => {
    const { s, saleId, paymentId } = await settledSale("pc_removed");
    await s.t.run((ctx) => ctx.db.insert("dealCommissionLines", {
      orgId: s.orgId, saleId, kind: "EXECUTION", employeeId: s.salesperson.userId, amountMinor: 50_000, currency: "JOD",
      createdBy: s.owner.userId, paidAt: Date.now(), removedAt: Date.now(),
    }));
    await voidReceipt(s, saleId, paymentId);
    expect(await statusOf(s, paymentId)).toBe("VOIDED");
  });

  test("with the commission NOT paid the void still works and holds the commission again (the existing behaviour)", async () => {
    const { s, saleId, paymentId } = await settledSale("pc_unpaid");
    await voidReceipt(s, saleId, paymentId);
    expect(await statusOf(s, paymentId)).toBe("VOIDED");
    expect((await s.owner.as.query(api.commissionHolds.listHeldCommissions, { orgId: s.orgId })).held).toHaveLength(1);
  });

  test("a paid commission does not block a void that leaves the invoice as unsettled as it already was", async () => {
    // 5,000 of the 15,000 received: the invoice is OPEN before and after the void, so nothing is reopened.
    const { s, saleId, paymentId } = await settledSale("pc_open", 5_000);
    await s.t.run((ctx) => ctx.db.patch(saleId, { commissionPaidAt: Date.now() }));
    await voidReceipt(s, saleId, paymentId);
    expect(await statusOf(s, paymentId)).toBe("VOIDED");
  });

  test("a paid commission on a sale without a balance approval is not tied to the invoice, so it does not block", async () => {
    const { s, saleId, paymentId } = await settledSale("pc_nobalance");
    await s.t.run((ctx) => ctx.db.patch(saleId, { commissionPaidAt: Date.now(), cashBalanceApprovalId: undefined }));
    await voidReceipt(s, saleId, paymentId);
    expect(await statusOf(s, paymentId)).toBe("VOIDED");
  });

  test("the refusal has English and Arabic text", async () => {
    const { dictionaries } = await import("../lib/i18n/dictionaries");
    expect((dictionaries.en as Record<string, string>).ServerError_RECEIPT_VOID_COMMISSION_PAID).toMatch(/commission/i);
    expect((dictionaries.ar as Record<string, string>).ServerError_RECEIPT_VOID_COMMISSION_PAID).toMatch(/[؀-ۿ]/);
  });
});

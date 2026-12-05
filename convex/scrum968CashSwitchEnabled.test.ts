/**
 * SCRUM-968 PR 4 (owner pre-approval 2026-12-02, SCRUM-968): the cash-deal approved-balance feature is ON in the shipped build.
 *
 * This suite mocks NO pilot switch: every switch has its shipped value. It proves the end-to-end path a dealer walks:
 * a cash application with an unpaid balance is approved, the car is handed over through the real door, the deal is finalized
 * under the approval, and the customer's balance is received against the sale invoice and applied.
 * The refusals that do not depend on the switches (permissions) are asserted here too; the switch-dependent refusal (switch
 * back to `true`) stays in `scrum968ApprovedBalance.test.ts` and `scrum968ReceiptVoid.test.ts` through the pilotSwitchMock seam.
 *
 * Money literals are minor units (JOD, 3 decimals). Evidence boundary: convex-test (serialized; proves rules, not OCC).
 */
import { describe, expect, test, vi } from "vitest";
import { seedCashApplicationDeal, type SeededCashApplicationDeal } from "../test-utils/cashApplicationDealFixture";
import { refusalDataOf } from "../test-utils/financedDealFixture";
import { api } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { getReceivableOutstandingMinor } from "./subledger";
import { CASH_SALE_APPROVED_BALANCE_PILOT_DISABLED } from "./utils/saleDebtContainment";
import { SALE_INVOICE_RECEIPT_DOORS_PILOT_DISABLED } from "./utils/customerCreditPayoutContainment";

vi.mock("./rateLimit", () => ({
  rateLimiter: { limit: vi.fn().mockResolvedValue({ ok: true }), check: vi.fn().mockResolvedValue({ ok: true, retryAfter: 0 }) },
  checkTenantWriteLimit: vi.fn().mockResolvedValue({ ok: true, retryAfter: 0 }),
}));

const MODULES = import.meta.glob("./**/*.*s");
const DAY = 86_400_000;
const BALANCE_MINOR = 15_000_000;
let counter = 0;
const key = () => `k968e-${++counter}`;

const approvedDeal = async (tag: string) => {
  const s = await seedCashApplicationDeal(tag, MODULES);
  await s.t.run((ctx) => ctx.db.patch(s.applicationId, { expectedPaymentDate: Date.now() + 14 * DAY, expectedPaymentMethod: "CASH" }));
  const approvalId = await s.salesperson.as.mutation(api.cashSaleBalanceApprovals.requestBalanceApproval, {
    orgId: s.orgId, applicationId: s.applicationId, reason: "Customer pays the balance on delivery", idempotencyKey: key(),
  });
  await s.approver.as.mutation(api.cashSaleBalanceApprovals.decideBalanceApproval, {
    orgId: s.orgId, approvalId, status: "APPROVED", idempotencyKey: key(),
  });
  return { s, approvalId };
};

const handover = async (s: SeededCashApplicationDeal) => {
  const economicsStamp = await s.owner.as.query(api.applications.handoverStamp, { orgId: s.orgId, applicationId: s.applicationId });
  return s.salesperson.as.mutation(api.applications.registerVehicleHandover, {
    orgId: s.orgId, applicationId: s.applicationId, economicsStamp: economicsStamp ?? undefined,
  });
};

/** The sale invoice's outstanding balance, and whether every posted journal line balances (total debits equal total credits). */
const ledgerOf = (s: SeededCashApplicationDeal, saleId: Id<"sales">) => s.t.run(async (ctx) => {
  const lines = await ctx.db.query("journalLines").collect();
  return {
    outstandingMinor: await getReceivableOutstandingMinor(ctx, (await ctx.db.get(saleId))!.canonicalReceivableDocumentId!),
    debitMinor: lines.reduce((sum, line) => sum + line.debitMinor, 0),
    creditMinor: lines.reduce((sum, line) => sum + line.creditMinor, 0),
    lineCount: lines.length,
  };
});

describe("SCRUM-968 PR 4: the shipped build runs the cash deal with an approved balance", () => {
  test("the two switches ship off (the doors are open)", () => {
    expect(CASH_SALE_APPROVED_BALANCE_PILOT_DISABLED).toBe(false);
    expect(SALE_INVOICE_RECEIPT_DOORS_PILOT_DISABLED).toBe(false);
  });

  test("approved unpaid balance, handover, finalize, then a receipt on the sale invoice settles it", async () => {
    const { s, approvalId } = await approvedDeal("e2e");
    await handover(s);
    expect((await s.t.run((ctx) => ctx.db.get(s.applicationId)))?.vehicleHandoverAt).toBeTypeOf("number");

    const args = { orgId: s.orgId, applicationId: s.applicationId };
    const expectedVersion = await s.salesperson.as.mutation(api.cashDealCloseout.declareNoCosts, args);
    await s.approver.as.mutation(api.cashDealCloseout.confirmNoCosts, { ...args, expectedVersion });
    await s.owner.as.mutation(api.applications.finalizeDeal, { ...args, idempotencyKey: key() });

    const sale = (await s.t.run((ctx) => ctx.db.query("sales").collect()))[0];
    expect(sale.status).toBe("COMPLETED");
    expect(sale.cashBalanceApprovalId).toBe(approvalId);
    expect((await s.t.run((ctx) => ctx.db.get(approvalId)))?.consumedBySaleId).toBe(sale._id);

    // The customer pays the balance against the sale invoice; the claim is applied by the owner.
    expect((await ledgerOf(s, sale._id)).outstandingMinor).toBe(BALANCE_MINOR);
    await s.accountant.as.mutation(api.collections.recordPayment, {
      orgId: s.orgId, customerId: s.customerId, amount: BALANCE_MINOR / 1000, method: "CASH", paymentDate: Date.now(),
      idempotencyKey: key(), invoiceSaleId: sale._id,
    });
    const claim = (await s.t.run((ctx) => ctx.db.query("invoiceReceiptApplications").collect()))[0];
    expect(claim.amountMinor).toBe(BALANCE_MINOR);
    await s.owner.as.mutation(api.collections.activateSaleInvoiceReceipt, {
      orgId: s.orgId, applicationId: claim._id, amountMinor: claim.amountMinor, idempotencyKey: key(),
    });
    expect((await s.t.run((ctx) => ctx.db.get(claim._id)))?.status).toBe("ACTIVE");
    // The activation settles the invoice and the ledger still balances.
    const ledger = await ledgerOf(s, sale._id);
    expect(ledger.outstandingMinor).toBe(0);
    expect(ledger.lineCount).toBeGreaterThan(0);
    expect(ledger.debitMinor).toBe(ledger.creditMinor);
  });

  // Cash-only scope (coordinator 2026-12-05): the receipt doors ship open, but only for a cash sale. No mock: shipped switch values.
  test("a receipt against a financed sale's invoice is refused with the receipt doors shipped open", async () => {
    const { s } = await approvedDeal("financed");
    await handover(s);
    const args = { orgId: s.orgId, applicationId: s.applicationId };
    const expectedVersion = await s.salesperson.as.mutation(api.cashDealCloseout.declareNoCosts, args);
    await s.approver.as.mutation(api.cashDealCloseout.confirmNoCosts, { ...args, expectedVersion });
    await s.owner.as.mutation(api.applications.finalizeDeal, { ...args, idempotencyKey: key() });
    const sale = (await s.t.run((ctx) => ctx.db.query("sales").collect()))[0];
    const record = () => s.accountant.as.mutation(api.collections.recordPayment, {
      orgId: s.orgId, customerId: s.customerId, amount: BALANCE_MINOR / 1000, method: "CASH", paymentDate: Date.now(),
      idempotencyKey: key(), invoiceSaleId: sale._id,
    });
    await record();
    const claim = (await s.t.run((ctx) => ctx.db.query("invoiceReceiptApplications").collect()))[0];
    await s.t.run((ctx) => ctx.db.patch(sale._id, { financingType: "FINANCED" }));
    expect((await refusalDataOf(record()))?.code).toBe("SALE_INVOICE_RECEIPT_CASH_ONLY");
    expect((await refusalDataOf(s.owner.as.mutation(api.collections.activateSaleInvoiceReceipt, {
      orgId: s.orgId, applicationId: claim._id, amountMinor: claim.amountMinor, idempotencyKey: key(),
    })))?.code).toBe("SALE_INVOICE_RECEIPT_CASH_ONLY");
    expect((await s.t.run((ctx) => ctx.db.get(claim._id)))?.status).toBe("PENDING");
  });
  // The doors below are called here with every switch at its shipped value (no mock): this is the test that calls
  // reserve, release and void on the shipped build. Cash credit may reserve and activate; the receipt of a pending claim may be voided.
  test("shipped switches: a cash receipt is released, its credit re-reserved and activated, and the invoice settles to 0", async () => {
    const { s } = await approvedDeal("reserve");
    await handover(s);
    const args = { orgId: s.orgId, applicationId: s.applicationId };
    const expectedVersion = await s.salesperson.as.mutation(api.cashDealCloseout.declareNoCosts, args);
    await s.approver.as.mutation(api.cashDealCloseout.confirmNoCosts, { ...args, expectedVersion });
    await s.owner.as.mutation(api.applications.finalizeDeal, { ...args, idempotencyKey: key() });
    const sale = (await s.t.run((ctx) => ctx.db.query("sales").collect()))[0];
    await s.accountant.as.mutation(api.collections.recordPayment, {
      orgId: s.orgId, customerId: s.customerId, amount: BALANCE_MINOR / 1000, method: "CASH", paymentDate: Date.now(),
      idempotencyKey: key(), invoiceSaleId: sale._id,
    });
    const first = (await s.t.run((ctx) => ctx.db.query("invoiceReceiptApplications").collect()))[0];
    await s.owner.as.mutation(api.collections.releaseSaleInvoiceReceipt, { orgId: s.orgId, saleId: sale._id, applicationId: first._id });
    expect((await s.t.run((ctx) => ctx.db.get(first._id)))?.status).toBe("CANCELLED");
    const reservedId = await s.owner.as.mutation(api.collections.reserveSaleInvoiceReceipt, {
      orgId: s.orgId, saleId: sale._id, receiptMovementId: first.receiptMovementId, amountMinor: BALANCE_MINOR, idempotencyKey: key(),
    });
    await s.owner.as.mutation(api.collections.activateSaleInvoiceReceipt, {
      orgId: s.orgId, applicationId: reservedId, amountMinor: BALANCE_MINOR, idempotencyKey: key(),
    });
    const ledger = await ledgerOf(s, sale._id);
    expect(ledger.outstandingMinor).toBe(0);
    expect(ledger.debitMinor).toBe(ledger.creditMinor);
  });

  test("shipped switches: a pending cash receipt is voided by the owner and the invoice owes the balance again", async () => {
    const { s } = await approvedDeal("void");
    await handover(s);
    const args = { orgId: s.orgId, applicationId: s.applicationId };
    const expectedVersion = await s.salesperson.as.mutation(api.cashDealCloseout.declareNoCosts, args);
    await s.approver.as.mutation(api.cashDealCloseout.confirmNoCosts, { ...args, expectedVersion });
    await s.owner.as.mutation(api.applications.finalizeDeal, { ...args, idempotencyKey: key() });
    const sale = (await s.t.run((ctx) => ctx.db.query("sales").collect()))[0];
    const paymentId = await s.accountant.as.mutation(api.collections.recordPayment, {
      orgId: s.orgId, customerId: s.customerId, amount: BALANCE_MINOR / 1000, method: "CASH", paymentDate: Date.now(),
      idempotencyKey: key(), invoiceSaleId: sale._id,
    });
    await s.owner.as.mutation(api.collections.voidSaleInvoiceReceipt, {
      orgId: s.orgId, saleId: sale._id, collectionPaymentId: paymentId, reason: "Entered against the wrong deal", idempotencyKey: key(),
    });
    expect((await s.t.run((ctx) => ctx.db.get(paymentId)))?.status).toBe("VOIDED");
    const ledger = await ledgerOf(s, sale._id);
    expect(ledger.outstandingMinor).toBe(BALANCE_MINOR);
    expect(ledger.debitMinor).toBe(ledger.creditMinor);
  });

  test("permission refusals do not depend on the switch: a salesperson cannot decide their own approval", async () => {
    const s = await seedCashApplicationDeal("perm", MODULES);
    await s.t.run((ctx) => ctx.db.patch(s.applicationId, { expectedPaymentDate: Date.now() + 14 * DAY }));
    const approvalId = await s.salesperson.as.mutation(api.cashSaleBalanceApprovals.requestBalanceApproval, {
      orgId: s.orgId, applicationId: s.applicationId, reason: "Customer pays the balance on delivery", idempotencyKey: key(),
    });
    const refusal = await refusalDataOf(s.salesperson.as.mutation(api.cashSaleBalanceApprovals.decideBalanceApproval, {
      orgId: s.orgId, approvalId, status: "APPROVED", idempotencyKey: key(),
    }));
    expect(refusal?.code).toBe("FORBIDDEN");
    expect((await s.t.run((ctx) => ctx.db.get(approvalId)))?.status).toBe("PENDING");
  });
});

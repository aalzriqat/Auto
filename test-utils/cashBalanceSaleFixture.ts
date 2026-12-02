/**
 * SCRUM-968: a completed cash APPLICATION sale carrying an approved balance (15,000 unpaid of 20,000, JOD) and a 100 JOD
 * commission, plus the receipt doors that settle it. Shared by the suites that need a balance sale; it mocks nothing, so a
 * suite that uses it sets the balance and invoice-door switches itself.
 */
import { api } from "../convex/_generated/api";
import type { Id } from "../convex/_generated/dataModel";
import { seedCashApplicationDeal, type SeededCashApplicationDeal } from "./cashApplicationDealFixture";

const DAY = 86_400_000;
let counter = 0;
export const fixtureKey = () => `kbs-${++counter}`;

export const BALANCE_MINOR = 15_000_000;

export async function seedBalanceSale(tag: string, modules: Record<string, () => Promise<unknown>>) {
  const s = await seedCashApplicationDeal(tag, modules);
  await s.t.run((ctx) => ctx.db.patch(s.applicationId, { expectedPaymentDate: Date.now() + 14 * DAY }));
  const approvalId = await s.salesperson.as.mutation(api.cashSaleBalanceApprovals.requestBalanceApproval, {
    orgId: s.orgId, applicationId: s.applicationId, reason: "Customer pays the balance on delivery", idempotencyKey: fixtureKey(),
  });
  await s.approver.as.mutation(api.cashSaleBalanceApprovals.decideBalanceApproval, {
    orgId: s.orgId, approvalId, status: "APPROVED", idempotencyKey: fixtureKey(),
  });
  await s.t.run((ctx) => ctx.db.patch(s.applicationId, { vehicleHandoverAt: Date.now(), expectedPaymentMethod: "CASH" }));
  const args = { orgId: s.orgId, applicationId: s.applicationId };
  const expectedVersion = await s.salesperson.as.mutation(api.cashDealCloseout.declareNoCosts, args);
  await s.approver.as.mutation(api.cashDealCloseout.confirmNoCosts, { ...args, expectedVersion });
  await s.owner.as.mutation(api.applications.finalizeDeal, { ...args, idempotencyKey: fixtureKey() });
  const sale = (await s.t.run((ctx) => ctx.db.query("sales").collect()))[0];
  await s.t.run((ctx) => ctx.db.patch(sale._id, { commissionAmount: 100 }));
  return { s, saleId: sale._id, approvalId };
}

/** Records a receipt (JOD) against the sale's invoice as the accountant; the claim stays PENDING until activated. */
export const recordReceipt = (s: SeededCashApplicationDeal, saleId: Id<"sales">, amountJod = 15_000) =>
  s.accountant.as.mutation(api.collections.recordPayment, {
    orgId: s.orgId, customerId: s.customerId, amount: amountJod, method: "CASH", paymentDate: Date.now(),
    idempotencyKey: fixtureKey(), invoiceSaleId: saleId,
  });

/** Activates every PENDING claim of the sale in full, which is what settles the invoice. */
export async function activateReceipts(s: SeededCashApplicationDeal) {
  for (const claim of await s.t.run((ctx) => ctx.db.query("invoiceReceiptApplications").collect())) {
    if (claim.status !== "PENDING") continue;
    await s.owner.as.mutation(api.collections.activateSaleInvoiceReceipt, {
      orgId: s.orgId, applicationId: claim._id, amountMinor: claim.amountMinor, idempotencyKey: fixtureKey(),
    });
  }
}

export const voidReceipt = (s: SeededCashApplicationDeal, saleId: Id<"sales">, collectionPaymentId: Id<"collectionPayments">) =>
  s.owner.as.mutation(api.collections.voidSaleInvoiceReceipt, {
    orgId: s.orgId, saleId, collectionPaymentId, reason: "Entered against the wrong deal", idempotencyKey: fixtureKey(),
  });

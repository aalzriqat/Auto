/**
 * SCRUM-968 PR 4 review fix (both seats BLOCKED 788d4a850): the sale-invoice CHEQUE stays shut while the receipt doors are open.
 *
 * Why: a cleared cheque cannot be returned in the pilot (`returnCheque` refuses CHEQUE_NOT_RETURNABLE, `returnClearedCheque`
 * refuses CLEARED_CHEQUE_RETURN_PILOT_DISABLED, a cheque receipt cannot be voided), so a cheque that bounces after it settled
 * a cash invoice would leave the invoice settled with no way back. Cash receipts are voidable (SCRUM-968 PR 2); cheques are not.
 *
 * This suite mocks NO pilot switch: every switch has its shipped value (receipt doors open, cheque registration shut).
 * Evidence boundary: convex-test (serialized; proves rules, not OCC).
 */
import { describe, expect, test, vi } from "vitest";
import { activateReceipts, fixtureKey, recordReceipt, seedBalanceSale } from "../test-utils/cashBalanceSaleFixture";
import { refusalDataOf } from "../test-utils/financedDealFixture";
import { api } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { getReceivableOutstandingMinor } from "./subledger";
import { SALE_INVOICE_CHEQUE_PILOT_DISABLED } from "./utils/customerCreditPayoutContainment";

vi.mock("./rateLimit", () => ({
  rateLimiter: { limit: vi.fn().mockResolvedValue({ ok: true }), check: vi.fn().mockResolvedValue({ ok: true, retryAfter: 0 }) },
  checkTenantWriteLimit: vi.fn().mockResolvedValue({ ok: true, retryAfter: 0 }),
}));

const MODULES = import.meta.glob("./**/*.*s");
type Seeded = Awaited<ReturnType<typeof seedBalanceSale>>;

const outstandingOf = (seeded: Seeded) => seeded.s.t.run(async (ctx) =>
  getReceivableOutstandingMinor(ctx, (await ctx.db.get(seeded.saleId))!.canonicalReceivableDocumentId!));
const countsOf = (seeded: Seeded) => seeded.s.t.run(async (ctx) => ({
  cheques: (await ctx.db.query("postDatedCheques").collect()).length,
  claims: (await ctx.db.query("invoiceReceiptApplications").collect()).length,
  payments: (await ctx.db.query("collectionPayments").collect()).length,
  journals: (await ctx.db.query("journalEntries").collect()).length,
}));
const registerCheque = (seeded: Seeded, chequeNumber: string, amountMinor = 15_000_000) =>
  seeded.s.owner.as.mutation(api.collections.registerSaleInvoiceCheque, {
    orgId: seeded.s.orgId, saleId: seeded.saleId, bank: "Test Bank", chequeNumber, chequeDate: Date.now(), amountMinor,
  });

/** A pre-existing (legacy) customer cheque carrying the sale-invoice intent, as a row written before the cheque door shut. */
const seedLegacyInvoiceCheque = (seeded: Seeded, status: "HELD" | "DEPOSITED", chequeNumber: string) =>
  seeded.s.t.run(async (ctx) => {
    const sale = (await ctx.db.get(seeded.saleId))!;
    const now = Date.now();
    return ctx.db.insert("postDatedCheques", {
      orgId: seeded.s.orgId, customerId: sale.customerId, invoiceSaleId: seeded.saleId, bank: "Test Bank", chequeNumber,
      chequeDate: now, amount: 1_000, status, ...(status === "DEPOSITED" ? { depositedDate: now } : {}),
      createdBy: seeded.s.owner.userId, createdAt: now, updatedAt: now,
    });
  });
const addBank = (seeded: Seeded) => seeded.s.t.run((ctx) => ctx.db.insert("bankAccounts", {
  orgId: seeded.s.orgId, name: "Test Bank", currency: "JOD", openingBalanceMinor: 0, openingBalanceDate: Date.now(), isActive: true,
  isReconciliationTarget: true, createdBy: seeded.s.owner.userId, createdAt: Date.now(), updatedAt: Date.now(),
}));

describe("SCRUM-968 PR 4: sale-invoice cheque registration stays shut with the receipt doors open", () => {
  test("the cheque switch ships on while the receipt doors ship open", () => {
    expect(SALE_INVOICE_CHEQUE_PILOT_DISABLED).toBe(true);
  });

  test("registering a cheque against a cash sale's invoice is refused and nothing is written", async () => {
    const seeded = await seedBalanceSale("chq-register", MODULES);
    const before = await countsOf(seeded);
    const outstandingBefore = await outstandingOf(seeded);
    const refusal = await refusalDataOf(registerCheque(seeded, "C-001"));
    expect(refusal?.code).toBe("SALE_INVOICE_CHEQUE_DISABLED");
    expect(refusal?.message).toContain("Nothing has been changed");
    expect(await countsOf(seeded)).toEqual(before);
    expect(await outstandingOf(seeded)).toBe(outstandingBefore);
  });

  test("the Codex sequence (register, deposit, clear, activate) cannot start, so no un-returnable cheque settles the invoice", async () => {
    const seeded = await seedBalanceSale("chq-sequence", MODULES);
    expect((await refusalDataOf(registerCheque(seeded, "C-002")))?.code).toBe("SALE_INVOICE_CHEQUE_DISABLED");
    expect(await outstandingOf(seeded)).toBe(15_000_000);
    // The cash path is untouched: the same balance is recorded as a cash receipt and settles once applied.
    await recordReceipt(seeded.s, seeded.saleId);
    await activateReceipts(seeded.s);
    expect(await outstandingOf(seeded)).toBe(0);
  });

  test("replacing a held sale-invoice cheque cannot create a new sale-invoice cheque around the guard", async () => {
    const seeded = await seedBalanceSale("chq-replace", MODULES);
    const chequeId = await seedLegacyInvoiceCheque(seeded, "HELD", "C-003");
    const before = await countsOf(seeded);
    const refusal = await refusalDataOf(seeded.s.owner.as.mutation(api.collections.replaceCheque, {
      orgId: seeded.s.orgId, chequeId, bank: "Test Bank", chequeNumber: "C-003B", chequeDate: Date.now(), amount: 1_000,
    }));
    expect(refusal?.code).toBe("SALE_INVOICE_CHEQUE_DISABLED");
    expect(await countsOf(seeded)).toEqual(before);
    expect((await seeded.s.t.run((ctx) => ctx.db.get(chequeId)))?.status).toBe("HELD");
  });

  test("clearing a pre-existing invoice cheque on a financed sale books credit but reserves no claim on the invoice", async () => {
    const seeded = await seedBalanceSale("chq-clear-financed", MODULES);
    const chequeId = await seedLegacyInvoiceCheque(seeded, "DEPOSITED", "C-004");
    await seeded.s.t.run((ctx) => ctx.db.patch(seeded.saleId, { financingType: "FINANCED" }));
    const bankAccountId = await addBank(seeded);
    await seeded.s.owner.as.mutation(api.collections.clearCheque, {
      orgId: seeded.s.orgId, chequeId: chequeId as Id<"postDatedCheques">, bankAccountId, idempotencyKey: fixtureKey(),
    });
    expect((await countsOf(seeded)).claims).toBe(0);
    const status = await seeded.s.owner.as.query(api.collections.saleInvoiceReceiptStatus, {
      orgId: seeded.s.orgId, saleId: seeded.saleId, paginationOpts: { cursor: null, numItems: 20 },
    });
    expect(status.saleInvoiceDoorsAvailable).toBe(false);
    expect(status.pendingClaimReleaseAvailable).toBe(false);
    expect(status.saleInvoiceChequeAvailable).toBe(false);
  });

  test("the status query reports the receipt doors for a cash sale and none for a financed sale; the cheque action stays unavailable for both", async () => {
    const seeded = await seedBalanceSale("chq-flags", MODULES);
    const flags = async () => {
      const status = await seeded.s.owner.as.query(api.collections.saleInvoiceReceiptStatus, {
        orgId: seeded.s.orgId, saleId: seeded.saleId, paginationOpts: { cursor: null, numItems: 20 },
      });
      return {
        doors: status.saleInvoiceDoorsAvailable, release: status.pendingClaimReleaseAvailable, cheque: status.saleInvoiceChequeAvailable,
      };
    };
    expect(await flags()).toEqual({ doors: true, release: true, cheque: false });
    await seeded.s.t.run((ctx) => ctx.db.patch(seeded.saleId, { financingType: "FINANCED" }));
    expect(await flags()).toEqual({ doors: false, release: false, cheque: false });
  });

  test("clearing a pre-existing invoice cheque on a cash sale still reserves its claim", async () => {
    const seeded = await seedBalanceSale("chq-clear-cash", MODULES);
    const chequeId = await seedLegacyInvoiceCheque(seeded, "DEPOSITED", "C-005");
    const bankAccountId = await addBank(seeded);
    await seeded.s.owner.as.mutation(api.collections.clearCheque, {
      orgId: seeded.s.orgId, chequeId: chequeId as Id<"postDatedCheques">, bankAccountId, idempotencyKey: fixtureKey(),
    });
    const claims = await seeded.s.t.run((ctx) => ctx.db.query("invoiceReceiptApplications").collect());
    expect(claims).toHaveLength(1);
    expect(claims[0].status).toBe("PENDING");
  });
});

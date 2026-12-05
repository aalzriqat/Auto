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
import { refuseChequeSourcedReceiptCredit } from "./utils/chequeSourcedReceiptCredit";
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
const seedLegacyInvoiceCheque = (seeded: Seeded, status: "HELD" | "DEPOSITED", chequeNumber: string, amount = 1_000, linkInvoice = true) =>
  seeded.s.t.run(async (ctx) => {
    const sale = (await ctx.db.get(seeded.saleId))!;
    const now = Date.now();
    return ctx.db.insert("postDatedCheques", {
      orgId: seeded.s.orgId, customerId: sale.customerId, ...(linkInvoice ? { invoiceSaleId: seeded.saleId } : {}), bank: "Test Bank", chequeNumber,
      chequeDate: now, amount, status, ...(status === "DEPOSITED" ? { depositedDate: now } : {}),
      createdBy: seeded.s.owner.userId, createdAt: now, updatedAt: now,
    });
  });
const reserve = (seeded: Seeded, receiptMovementId: Id<"receiptMovements">, amountMinor = 15_000_000) =>
  seeded.s.owner.as.mutation(api.collections.reserveSaleInvoiceReceipt, {
    orgId: seeded.s.orgId, saleId: seeded.saleId, receiptMovementId, amountMinor, idempotencyKey: fixtureKey(),
  });
/** The receipt movement that clearing a cheque sealed (payment by chequeId, then its movement). */
const movementOfCheque = (seeded: Seeded, chequeId: Id<"postDatedCheques"> | string) => seeded.s.t.run(async (ctx) => {
  const payment = (await ctx.db.query("collectionPayments").collect()).find((row) => row.chequeId === chequeId)!;
  return (await ctx.db.query("receiptMovements").collect()).find((row) => row.collectionPaymentId === payment._id)!._id;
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

  test("clearing a pre-existing invoice cheque on a cash sale books the credit but reserves no claim (the sequence cannot reach ACTIVE)", async () => {
    const seeded = await seedBalanceSale("chq-clear-cash", MODULES);
    const chequeId = await seedLegacyInvoiceCheque(seeded, "DEPOSITED", "C-005", 15_000);
    const bankAccountId = await addBank(seeded);
    await seeded.s.owner.as.mutation(api.collections.clearCheque, {
      orgId: seeded.s.orgId, chequeId: chequeId as Id<"postDatedCheques">, bankAccountId, idempotencyKey: fixtureKey(),
    });
    expect(await seeded.s.t.run((ctx) => ctx.db.query("invoiceReceiptApplications").collect())).toHaveLength(0);
    await activateReceipts(seeded.s);
    expect(await outstandingOf(seeded)).toBe(15_000_000);
    const movementId = await movementOfCheque(seeded, chequeId);
    expect((await refusalDataOf(reserve(seeded, movementId)))?.code).toBe("SALE_INVOICE_CHEQUE_DISABLED");
  });
});

describe("SCRUM-968 PR 4 round 2: credit that came from a cheque cannot settle a sale invoice (no bank-return exit)", () => {
  test("a generic customer cheque cleared after the sale cannot be reserved: refused, nothing written, invoice still owes 15,000", async () => {
    const seeded = await seedBalanceSale("chq-generic", MODULES);
    const chequeId = await seedLegacyInvoiceCheque(seeded, "DEPOSITED", "G-001", 15_000, false);
    await seeded.s.owner.as.mutation(api.collections.clearCheque, {
      orgId: seeded.s.orgId, chequeId: chequeId as Id<"postDatedCheques">, bankAccountId: await addBank(seeded), idempotencyKey: fixtureKey(),
    });
    const movementId = await movementOfCheque(seeded, chequeId);
    const before = await countsOf(seeded);
    const refusal = await refusalDataOf(reserve(seeded, movementId));
    expect(refusal?.code).toBe("SALE_INVOICE_CHEQUE_DISABLED");
    expect(refusal?.message).toContain("Nothing has been changed");
    expect(await countsOf(seeded)).toEqual(before);
    expect(await seeded.s.t.run((ctx) => ctx.db.query("invoiceReceiptApplications").collect())).toHaveLength(0);
    expect(await outstandingOf(seeded)).toBe(15_000_000);
  });

  test("a PENDING claim already sitting on cheque credit cannot be activated; it can still be released", async () => {
    const seeded = await seedBalanceSale("chq-activate", MODULES);
    const chequeId = await seedLegacyInvoiceCheque(seeded, "DEPOSITED", "G-002", 15_000);
    await seeded.s.owner.as.mutation(api.collections.clearCheque, {
      orgId: seeded.s.orgId, chequeId: chequeId as Id<"postDatedCheques">, bankAccountId: await addBank(seeded), idempotencyKey: fixtureKey(),
    });
    const movementId = await movementOfCheque(seeded, chequeId);
    const claimId = await seeded.s.t.run(async (ctx) => {
      const sale = (await ctx.db.get(seeded.saleId))!;
      return ctx.db.insert("invoiceReceiptApplications", {
        orgId: seeded.s.orgId, receiptMovementId: movementId, saleId: sale._id, receivableDocumentId: sale.canonicalReceivableDocumentId!,
        customerId: sale.customerId, currency: "JOD", amountMinor: 15_000_000, status: "PENDING", createdBy: seeded.s.owner.userId, createdAt: Date.now(),
      });
    });
    const statusRow = async () => (await seeded.s.owner.as.query(api.collections.saleInvoiceReceiptStatus, {
      orgId: seeded.s.orgId, saleId: seeded.saleId, paginationOpts: { cursor: null, numItems: 20 },
    })).page[0];
    expect(await statusRow()).toMatchObject({ readiness: "REVIEW_REQUIRED", reason: "CHEQUE_SOURCED" });
    const before = await countsOf(seeded);
    const refusal = await refusalDataOf(seeded.s.owner.as.mutation(api.collections.activateSaleInvoiceReceipt, {
      orgId: seeded.s.orgId, applicationId: claimId, amountMinor: 15_000_000, idempotencyKey: fixtureKey(),
    }));
    expect(refusal?.code).toBe("SALE_INVOICE_CHEQUE_DISABLED");
    expect(await countsOf(seeded)).toEqual(before);
    expect((await seeded.s.t.run((ctx) => ctx.db.get(claimId)))?.status).toBe("PENDING");
    expect(await outstandingOf(seeded)).toBe(15_000_000);
    await seeded.s.owner.as.mutation(api.collections.releaseSaleInvoiceReceipt, { orgId: seeded.s.orgId, saleId: seeded.saleId, applicationId: claimId });
    expect((await seeded.s.t.run((ctx) => ctx.db.get(claimId)))?.status).toBe("CANCELLED");
  });

  test("the credit listing offers a cash credit for the invoice but never a cheque credit", async () => {
    const seeded = await seedBalanceSale("chq-listing", MODULES);
    const chequeId = await seedLegacyInvoiceCheque(seeded, "DEPOSITED", "G-003", 100, false);
    await seeded.s.owner.as.mutation(api.collections.clearCheque, {
      orgId: seeded.s.orgId, chequeId: chequeId as Id<"postDatedCheques">, bankAccountId: await addBank(seeded), idempotencyKey: fixtureKey(),
    });
    const chequeMovement = await movementOfCheque(seeded, chequeId);
    await recordReceipt(seeded.s, seeded.saleId, 500);
    const listed = (await seeded.s.owner.as.query(api.collections.listRetainedCredits, {
      orgId: seeded.s.orgId, paginationOpts: { cursor: null, numItems: 20 },
    })).page;
    expect(listed.find((row) => row.receiptMovementId === chequeMovement)?.invoiceReceiptEligible).toBe(false);
    const cashRows = listed.filter((row) => row.receiptMovementId !== chequeMovement);
    expect(cashRows.length).toBeGreaterThan(0);
    expect(cashRows.every((row) => row.invoiceReceiptEligible === true)).toBe(true);
  });

  test("a cash receipt and a bank-transfer receipt still activate and settle the invoice to 0", async () => {
    const cash = await seedBalanceSale("chq-cash-ok", MODULES);
    await recordReceipt(cash.s, cash.saleId);
    await activateReceipts(cash.s);
    expect(await outstandingOf(cash)).toBe(0);
    const transfer = await seedBalanceSale("chq-transfer-ok", MODULES);
    await transfer.s.accountant.as.mutation(api.collections.recordPayment, {
      orgId: transfer.s.orgId, customerId: transfer.s.customerId, amount: 15_000, method: "BANK_TRANSFER", paymentDate: Date.now(),
      idempotencyKey: fixtureKey(), invoiceSaleId: transfer.saleId, bankAccountId: await addBank(transfer),
    });
    await activateReceipts(transfer.s);
    expect(await outstandingOf(transfer)).toBe(0);
  });
});

describe("SCRUM-968 PR 4 round 3: the cheque-source check fails closed (source read from the records, never assumed)", () => {
  /** A genuine cash receipt movement; each test tampers ONE fact of its records and expects the refusal. */
  async function cashMovement(tag: string) {
    const seeded = await seedBalanceSale(tag, MODULES);
    const paymentId = await recordReceipt(seeded.s, seeded.saleId);
    const movement = await seeded.s.t.run((ctx) => ctx.db.query("receiptMovements").collect()
      .then((rows) => rows.find((row) => row.collectionPaymentId === paymentId)!));
    return { seeded, paymentId, movementId: movement._id };
  }
  const refuse = (seeded: Seeded, movementId: Id<"receiptMovements">) =>
    seeded.s.t.run((ctx) => refuseChequeSourcedReceiptCredit(ctx, seeded.s.orgId, movementId));
  const patchPayment = (seeded: Seeded, paymentId: Id<"collectionPayments">, patch: Record<string, unknown>) =>
    seeded.s.t.run((ctx) => ctx.db.patch(paymentId, patch));

  test("control: an untouched cash receipt is not cheque-sourced and is accepted", async () => {
    const { seeded, movementId } = await cashMovement("chq-fc-control");
    expect(await refusalDataOf(refuse(seeded, movementId))).toBeNull();
  });

  test("a movement with no retained position is refused (cannot prove it is not a cheque)", async () => {
    const { seeded, movementId } = await cashMovement("chq-fc-position");
    await seeded.s.t.run(async (ctx) => {
      const position = await ctx.db.query("receiptRetainedPositions")
        .withIndex("by_org_movement", (q) => q.eq("orgId", seeded.s.orgId).eq("receiptMovementId", movementId)).first();
      await ctx.db.delete(position!._id);
    });
    expect((await refusalDataOf(refuse(seeded, movementId)))?.code).toBe("SALE_INVOICE_CHEQUE_DISABLED");
  });

  test("a CASH payment that carries a chequeId is refused", async () => {
    const { seeded, paymentId, movementId } = await cashMovement("chq-fc-chequeid");
    const chequeId = await seedLegacyInvoiceCheque(seeded, "DEPOSITED", "FC-001", 15_000, false);
    await patchPayment(seeded, paymentId, { chequeId });
    expect((await seeded.s.t.run((ctx) => ctx.db.get(paymentId)))?.method).toBe("CASH");
    expect((await refusalDataOf(refuse(seeded, movementId)))?.code).toBe("SALE_INVOICE_CHEQUE_DISABLED");
  });

  test("a position with cheque lineage is refused even when the payment looks like cash", async () => {
    const { seeded, movementId } = await cashMovement("chq-fc-lineage");
    const chequeId = await seedLegacyInvoiceCheque(seeded, "DEPOSITED", "FC-002", 15_000, false);
    await seeded.s.t.run(async (ctx) => {
      const position = await ctx.db.query("receiptRetainedPositions")
        .withIndex("by_org_movement", (q) => q.eq("orgId", seeded.s.orgId).eq("receiptMovementId", movementId)).first();
      await ctx.db.patch(position!._id, { sourceChequeId: chequeId });
    });
    expect((await refusalDataOf(refuse(seeded, movementId)))?.code).toBe("SALE_INVOICE_CHEQUE_DISABLED");
  });

  test.each(["OTHER", "DEPOSIT_APPLIED", "REFUND", "CHEQUE"])("an unknown or non-bank method (%s) is refused", async (method) => {
    const { seeded, paymentId, movementId } = await cashMovement(`chq-fc-${method.toLowerCase()}`);
    await patchPayment(seeded, paymentId, { method });
    expect((await refusalDataOf(refuse(seeded, movementId)))?.code).toBe("SALE_INVOICE_CHEQUE_DISABLED");
  });
});

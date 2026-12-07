/**
 * SCRUM-968 PR 1, commit 1: the shared cash-completion terms and the new pilot switch.
 *
 * `cashCompletionTerms` is the ONE function that says what a cash completion's invoice, applied deposits and unpaid
 * balance are. The pay-first gate, the balance request, readiness, handover and every completion gate call it, so a
 * disagreement between two screens or doors cannot arise. These cells pin the numbers (literal minor units, JOD has
 * three decimals) and that the new switch ships in its safe default.
 *
 * Real switch values (nothing here mocks a switch). Evidence boundary: convex-test, not production.
 */
import { describe, expect, test, vi } from "vitest";
import { seedCashDealer } from "../test-utils/cashDealerFixture";
import { api } from "./_generated/api";
import { cashCompletionTerms } from "./utils/cashCompletionTerms";
import { CASH_SALE_APPROVED_BALANCE_PILOT_DISABLED } from "./utils/saleDebtContainment";

vi.mock("./rateLimit", () => ({
  rateLimiter: { limit: vi.fn().mockResolvedValue({ ok: true }), check: vi.fn().mockResolvedValue({ ok: true, retryAfter: 0 }) },
  checkTenantWriteLimit: vi.fn().mockResolvedValue({ ok: true, retryAfter: 0 }),
}));

const MODULES = import.meta.glob("./**/*.*s");

async function dealWithDeposit(tag: string, depositJod: number) {
  const s = await seedCashDealer(tag, MODULES);
  const quoteId = await s.asUser.mutation(api.quotes.saveQuote, {
    orgId: s.orgId, customerId: s.customerId, vehicleId: s.vehicleId, vehiclePrice: 20000, downPayment: 0, termMonths: 0,
  });
  if (depositJod > 0) {
    await s.asUser.mutation(api.deposits.create, {
      orgId: s.orgId, quoteId, amount: depositJod, method: "CASH", idempotencyKey: crypto.randomUUID(),
    });
  }
  return { s, quoteId };
}

describe("SCRUM-968 cash completion terms", () => {
  test("the balance switch ships off (the approved-balance feature is enabled; owner pre-approval 2026-12-02, SCRUM-968)", () => {
    expect(CASH_SALE_APPROVED_BALANCE_PILOT_DISABLED).toBe(false);
  });

  test("a 5,000 deposit on a 20,000 cash invoice leaves a 15,000 balance, with a stable fingerprint", async () => {
    const { s, quoteId } = await dealWithDeposit("t968a", 5000);
    const args = {
      quoteId, vehicleId: s.vehicleId, currency: "JOD", invoiceMinor: 20_000_000, financingType: "CASH" as const,
      settlesDirectToSupplierOnSourcedStock: false, opening: { orgId: s.orgId, customerId: s.customerId },
    };
    const terms = await s.t.run((ctx) => cashCompletionTerms(ctx, args));
    expect(terms).toMatchObject({
      kind: "CASH", currency: "JOD", invoiceMinor: 20_000_000, quoteDepositMinor: 5_000_000, openingDepositMinor: 0,
      appliedMinor: 5_000_000, balanceMinor: 15_000_000,
    });
    if (terms.kind !== "CASH") throw new Error("expected CASH terms");
    expect(terms.fingerprint).toBe("cashterms:v1|JOD|20000000|5000000|0|5000000|15000000|APPLY_TO_DEALER_AMOUNT");
    const again = await s.t.run((ctx) => cashCompletionTerms(ctx, args));
    expect(again).toEqual(terms);
  });

  test("F4: no treatment stated and the default treatment are ONE value; a different treatment is a different fingerprint", async () => {
    const { s, quoteId } = await dealWithDeposit("t968f4", 5000);
    const base = {
      quoteId, vehicleId: s.vehicleId, currency: "JOD", invoiceMinor: 20_000_000, financingType: "CASH" as const,
      settlesDirectToSupplierOnSourcedStock: false, opening: { orgId: s.orgId, customerId: s.customerId },
    };
    const fingerprintOf = async (treatment?: "APPLY_TO_DEALER_AMOUNT" | "REFUND_TO_CUSTOMER" | "APPLY_TO_TRANSACTION_SETTLEMENT") => {
      const terms = await s.t.run((ctx) => cashCompletionTerms(ctx, { ...base, treatment }));
      if (terms.kind !== "CASH") throw new Error("expected CASH terms");
      return terms.fingerprint;
    };
    const none = await fingerprintOf();
    expect(await fingerprintOf("APPLY_TO_DEALER_AMOUNT")).toBe(none);
    expect(await fingerprintOf("REFUND_TO_CUSTOMER")).not.toBe(none);
    expect(await fingerprintOf("APPLY_TO_TRANSACTION_SETTLEMENT")).not.toBe(none);
  });

  test("a full deposit leaves a zero balance", async () => {
    const { s, quoteId } = await dealWithDeposit("t968b", 20000);
    const terms = await s.t.run((ctx) =>
      cashCompletionTerms(ctx, {
        quoteId, vehicleId: s.vehicleId, currency: "JOD", invoiceMinor: 20_000_000, financingType: "CASH",
        settlesDirectToSupplierOnSourcedStock: false, opening: { orgId: s.orgId, customerId: s.customerId },
      })
    );
    expect(terms).toMatchObject({ kind: "CASH", appliedMinor: 20_000_000, balanceMinor: 0 });
  });

  test("a deposit stated as refunded pays nothing, so the whole invoice is the balance", async () => {
    const { s, quoteId } = await dealWithDeposit("t968c", 5000);
    const terms = await s.t.run((ctx) =>
      cashCompletionTerms(ctx, {
        quoteId, vehicleId: s.vehicleId, currency: "JOD", invoiceMinor: 20_000_000, financingType: "CASH",
        treatment: "REFUND_TO_CUSTOMER", settlesDirectToSupplierOnSourcedStock: false,
        opening: { orgId: s.orgId, customerId: s.customerId },
      })
    );
    expect(terms).toMatchObject({ kind: "CASH", appliedMinor: 0, balanceMinor: 20_000_000, treatment: "REFUND_TO_CUSTOMER" });
  });

  test("a financed sale is NOT_CASH and a deposit larger than the bill with no treatment is UNDECIDABLE", async () => {
    const { s, quoteId } = await dealWithDeposit("t968d", 5000);
    const financed = await s.t.run((ctx) =>
      cashCompletionTerms(ctx, {
        quoteId, vehicleId: s.vehicleId, currency: "JOD", invoiceMinor: 20_000_000, financingType: "FINANCED",
        settlesDirectToSupplierOnSourcedStock: false, opening: { orgId: s.orgId, customerId: s.customerId },
      })
    );
    expect(financed).toEqual({ kind: "NOT_CASH" });
    const undecidable = await s.t.run((ctx) =>
      cashCompletionTerms(ctx, {
        quoteId, vehicleId: s.vehicleId, currency: "JOD", invoiceMinor: 4_000_000, financingType: "CASH",
        settlesDirectToSupplierOnSourcedStock: false, opening: { orgId: s.orgId, customerId: s.customerId },
      })
    );
    expect(undecidable).toEqual({ kind: "UNDECIDABLE" });
  });
});

/**
 * SCRUM-724 F2: unmocked pin of the sale-invoice receipt doors switch. Other suites
 * mock this module to exercise the doors, so none of them proves the shipped value.
 * This file mocks nothing: it imports the real constant and function.
 */
import { describe, expect, test } from "vitest";
import {
  SALE_INVOICE_RECEIPT_DOORS_PILOT_DISABLED,
  assertSaleInvoiceReceiptDoorsAllowed,
} from "./customerCreditPayoutContainment";

describe("sale-invoice receipt doors containment switch", () => {
  // SCRUM-968 PR 4 (owner pre-approval 2026-12-02): the switch ships OFF, so the default guard allows the door.
  test("the switch is OFF in this build and the default guard allows the door", () => {
    expect(SALE_INVOICE_RECEIPT_DOORS_PILOT_DISABLED).toBe(false);
    expect(() => assertSaleInvoiceReceiptDoorsAllowed()).not.toThrow();
  });

  // The seam: the guard takes the constant's value as its argument, so the refusal stays proven while the shipped value is false.
  test("the guard still refuses when the constant is injected as true", () => {
    expect(() => assertSaleInvoiceReceiptDoorsAllowed(true)).toThrow();
  });
});

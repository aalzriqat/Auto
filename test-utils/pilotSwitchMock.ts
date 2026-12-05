/**
 * Test-only handle on the two pilot containment switches
 * (`convex/utils/customerCreditPayoutContainment.ts`). The shipped values are
 * `true` and no client input reaches them; a test flips these to prove both the
 * refusal (switch on) and the underlying behavior (switch off).
 *
 * Usage in a test file:
 *   const pilot = vi.hoisted(() => ({ payoutDisabled: true, invoiceDoorsDisabled: true }));
 *   vi.mock("./utils/customerCreditPayoutContainment", async (importOriginal) =>
 *     (await import("../test-utils/pilotSwitchMock")).pilotSwitchModule(await importOriginal(), pilot));
 */
/** `chequeDisabled` defaults to `invoiceDoorsDisabled`: a suite that opens the receipt doors to test the cheque lifecycle opens the cheque door with them. */
export type PilotSwitchState = { payoutDisabled: boolean; invoiceDoorsDisabled: boolean; chequeDisabled?: boolean };

type Original = typeof import("../convex/utils/customerCreditPayoutContainment");

export function pilotSwitchModule(original: Original, state: PilotSwitchState): Original {
  return {
    ...original,
    get CUSTOMER_CREDIT_PAYOUT_PILOT_DISABLED() { return state.payoutDisabled as true; },
    get SALE_INVOICE_RECEIPT_DOORS_PILOT_DISABLED() { return state.invoiceDoorsDisabled as typeof original.SALE_INVOICE_RECEIPT_DOORS_PILOT_DISABLED; },
    get SALE_INVOICE_CHEQUE_PILOT_DISABLED() { return (state.chequeDisabled ?? state.invoiceDoorsDisabled) as typeof original.SALE_INVOICE_CHEQUE_PILOT_DISABLED; },
    isSaleInvoiceChequeDisabled: (disabled: boolean = state.chequeDisabled ?? state.invoiceDoorsDisabled) =>
      original.isSaleInvoiceChequeDisabled(disabled),
    assertSaleInvoiceChequeAllowed: (disabled: boolean = state.chequeDisabled ?? state.invoiceDoorsDisabled) =>
      original.assertSaleInvoiceChequeAllowed(disabled),
    assertCustomerCreditPayoutAllowed: (disabled: boolean = state.payoutDisabled) =>
      original.assertCustomerCreditPayoutAllowed(disabled),
    isCustomerCreditPayoutDisabled: (disabled: boolean = state.payoutDisabled) =>
      original.isCustomerCreditPayoutDisabled(disabled),
    areSaleInvoiceReceiptDoorsDisabled: (disabled: boolean = state.invoiceDoorsDisabled) =>
      original.areSaleInvoiceReceiptDoorsDisabled(disabled),
    assertSaleInvoiceReceiptDoorsAllowed: (disabled: boolean = state.invoiceDoorsDisabled) =>
      original.assertSaleInvoiceReceiptDoorsAllowed(disabled),
  };
}

/**
 * SCRUM-968: test-only handle on `CASH_SALE_APPROVED_BALANCE_PILOT_DISABLED` (convex/utils/saleDebtContainment.ts).
 *   const pilot = vi.hoisted(() => ({ balanceDisabled: true }));
 *   vi.mock("./utils/saleDebtContainment", async (importOriginal) =>
 *     (await import("../test-utils/pilotSwitchMock")).saleDebtSwitchModule(await importOriginal(), pilot));
 * A suite that does this declares `NON-PILOT-CERTIFYING` in its header.
 */
type SaleDebtOriginal = typeof import("../convex/utils/saleDebtContainment");
export type SaleDebtSwitchState = { balanceDisabled: boolean };

export function saleDebtSwitchModule(original: SaleDebtOriginal, state: SaleDebtSwitchState): SaleDebtOriginal {
  return {
    ...original,
    get CASH_SALE_APPROVED_BALANCE_PILOT_DISABLED() { return state.balanceDisabled as typeof original.CASH_SALE_APPROVED_BALANCE_PILOT_DISABLED; },
    isCashBalanceApprovalDisabled: (disabled: boolean = state.balanceDisabled) => original.isCashBalanceApprovalDisabled(disabled),
    assertCashBalanceApprovalAllowed: (disabled: boolean = state.balanceDisabled) => original.assertCashBalanceApprovalAllowed(disabled),
  };
}

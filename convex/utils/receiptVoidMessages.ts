import { AppErrorCode, throwAppError } from "./errors";

/**
 * SCRUM-968 PR 2: refusals of `collections.voidSaleInvoiceReceipt`. Every message ends "Nothing has been changed." and has an
 * EN and AR dictionary entry (`ServerError_<CODE>` in lib/i18n/domains/cashBalanceApprovalErrors.ts).
 */
export const RECEIPT_VOID_MESSAGES = {
  RECEIPT_VOID_NOT_ELIGIBLE:
    "This receipt cannot be voided from here. Only a payment recorded against a cash sale's invoice, and not yet part of a bank-cleared cheque, a customer payout or a reconciled cashier day, can be voided. Nothing has been changed.",
  RECEIPT_VOID_AFTER_CREDIT_REFUND:
    "Part of this receipt was already paid back to the customer, so it cannot be voided. An accountant must recover and reconcile that payout first. Nothing has been changed.",
  RECEIPT_VOID_SELF_REFUSED:
    "A receipt cannot be voided by the person who recorded it. Ask another finance manager to void it. Nothing has been changed.",
  RECEIPT_VOID_PERIOD_CLOSED:
    "There is no open accounting period for today, so the receipt cannot be voided now. Ask an accountant to open the period first. Nothing has been changed.",
  RECEIPT_VOID_COMMISSION_PAID:
    "The commission on this sale was already paid because this receipt settled its invoice, so the receipt cannot be voided. An accountant must make a manual correction. Nothing has been changed.",
  RECEIPT_VOID_SESSION_REFUSED:
    "A receipt cannot be voided from a support or impersonation session. Nothing has been changed.",
} as const satisfies Record<string, string>;

export type ReceiptVoidMessageCode = keyof typeof RECEIPT_VOID_MESSAGES;

export function refuseReceiptVoid(code: ReceiptVoidMessageCode): never {
  return throwAppError(AppErrorCode[code], RECEIPT_VOID_MESSAGES[code]);
}

import { AppErrorCode, throwAppError } from "./errors";

/**
 * SCRUM-1068: the coded refusals of settling a finance-company forward by set-off. The English text is the server's own
 * `message`; `lib/i18n/domains/sales/financeSetOff.ts` carries the same sentence and its Arabic under `ServerError_<code>`.
 * Static on purpose: no amounts, no ids. Every refusal names who acts next and says nothing was changed.
 */
export const FINANCE_SET_OFF_MESSAGES = {
  FORWARD_SET_OFF_NOT_CLOSED:
    "A payment to the finance company can be settled by set-off only on a closed financed deal. Nothing has been changed.",
  FORWARD_SET_OFF_PLAN_UNSUPPORTED:
    "This deal was not finalized on the current sale plan through the dealership, so its payment to the finance company cannot be settled by set-off. A manager reviews the deal. Nothing has been changed.",
  FORWARD_SET_OFF_NOT_DUE:
    "Nothing is due to the finance company on this deal, so there is nothing to set off. Nothing has been changed.",
  FORWARD_SET_OFF_AMOUNT_TOO_LARGE:
    "What the dealership owes the finance company is not smaller than what the company owes the dealership, so it cannot be set off against it. An accountant reviews the deal. Nothing has been changed.",
  FORWARD_SET_OFF_FORWARD_NOT_DUE:
    "A payment to the finance company is already recorded, queued or being taken back on this deal. Resolve it first. Nothing has been changed.",
  FORWARD_SET_OFF_DISBURSED:
    "The finance company's payment to the dealership is already confirmed, so the amount owed to the company can no longer be set off. Nothing has been changed.",
  FORWARD_SET_OFF_RECEIVABLE_NOT_OPEN:
    "The finance company's receivable on this deal is not open and untouched, so the amount owed to the company cannot be set off against it. An accountant reviews the deal. Nothing has been changed.",
  FORWARD_SET_OFF_PERIOD_CLOSED:
    "The accounting period is not open today, so the set-off cannot be posted now. An accountant opens the period first. Nothing has been changed.",
  FORWARD_SET_OFF_CHEQUE_FACE:
    "The finance company's cheque on file does not match the net amount it will pay. Correct the expected payment first, then try again. Nothing has been changed.",
  FORWARD_SET_OFF_STALE:
    "This request no longer matches the deal: the amount due changed, or the request was already decided. Open the deal again. Nothing has been changed.",
  FORWARD_SET_OFF_NOT_POSTABLE:
    "The books are not ready to post this set-off: the chart of accounts is not set up or an account is not mapped. An accountant resolves it first. Nothing has been changed.",
  FORWARD_SET_OFF_NOT_POSTED:
    "The set-off could not be confirmed as posted on the books, so it was not recorded. Nothing has been changed. An accountant reviews the deal.",
  FORWARD_SET_OFF_SECOND_PERSON:
    "A set-off must be approved by a different person than the one who requested it, and not from a support session. Nothing has been changed.",
  FORWARD_SET_OFF_REQUEST_PENDING:
    "A set-off request is already waiting for approval on this deal. Approve or cancel it first. Nothing has been changed.",
  FORWARD_SET_OFF_REQUEST_STATE:
    "This set-off request is no longer waiting for a decision. Nothing has been changed.",
  FORWARD_SET_OFF_TEXT_REQUIRED:
    "Give the reference of the finance company's settlement advice and the reason, each at most 500 characters. Nothing has been changed.",
  FORWARD_SET_OFF_NOT_RETURNABLE:
    "A set-off is not money the finance company paid, so it cannot be reported as returned. Take it back instead. Nothing has been changed.",
  FORWARD_SET_OFF_REVERSAL_UNPROVEN:
    "The reversal of the set-off could not be confirmed as posted on the books now, so it was not recorded. Nothing has been changed. An accountant reviews the deal.",
  FORWARD_SET_OFF_VERSION_LIMIT:
    "This deal has been paid, settled and taken back too many times. An accountant reviews the deal. Nothing has been changed.",
  FORWARD_SET_OFF_RECEIPT_SHAPE:
    "This deal's receivable carries a settlement that is not exactly the recorded set-off, so the finance company's payment cannot be received. Nothing has been changed. An accountant reviews the deal.",
} as const;

export type FinanceSetOffCode = keyof typeof FINANCE_SET_OFF_MESSAGES;

/** Refuses with the coded, translated message. Always throws; never catch it (a caught failure would still commit). */
export function refuseSetOff(code: FinanceSetOffCode): never {
  return throwAppError(AppErrorCode[code], FINANCE_SET_OFF_MESSAGES[code]);
}

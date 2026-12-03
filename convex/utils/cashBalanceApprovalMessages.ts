import { AppErrorCode, throwAppError } from "./errors";

/**
 * SCRUM-968: operator-facing refusals for the cash-deal balance approval and the handover gate that depends on it.
 * The same text lives in `lib/i18n/domains/cashBalanceApprovalErrors.ts` as `ServerError_<code>` (EN + AR); callers throw it through
 * `throwAppError`.
 */
export const CASH_BALANCE_APPROVAL_MESSAGES = {
  CASH_BALANCE_APPROVAL_UNAVAILABLE:
    "Approving an unpaid balance on a cash deal is not available yet. Nothing has been changed.",
  CASH_BALANCE_APPROVAL_NOT_FOUND:
    "Balance approval or application not found. Nothing has been changed.",
  CASH_BALANCE_APPROVAL_NOT_PENDING:
    "This balance approval has already been decided. Nothing has been changed.",
  CASH_BALANCE_APPROVAL_NO_BALANCE:
    "This deal has no unpaid balance to approve. Nothing has been changed.",
  CASH_BALANCE_APPROVAL_OUT_OF_SCOPE:
    "An unpaid balance can be approved only for an approved cash application with one stock vehicle and no trade-in, tax, fees, warranty or GAP. Nothing has been changed.",
  CASH_BALANCE_APPROVAL_INVALID_DATE:
    "Register a promised payment date that has not passed before requesting a balance approval. Nothing has been changed.",
  CASH_BALANCE_APPROVAL_SELF_APPROVAL_REFUSED:
    "You cannot approve your own request, and the deal's salesperson cannot approve it. Another approver must decide. Nothing has been changed.",
  CASH_BALANCE_APPROVAL_SESSION_REFUSED:
    "A balance approval cannot be requested, decided or cancelled from an impersonated session. Nothing has been changed.",
  CASH_BALANCE_APPROVAL_TERMS_CHANGED:
    "The deal's amounts or promised date changed after this request. Request a new balance approval. Nothing has been changed.",
  CASH_BALANCE_APPROVAL_INVALID:
    "This deal has an unpaid balance and no valid approval for it. Get the balance approved, or record the payment as a deposit. Nothing has been changed.",
  CASH_BALANCE_APPROVAL_NOT_CANCELLABLE:
    "Only a pending or approved balance approval that has not been used can be cancelled. Nothing has been changed.",
  CASH_BALANCE_APPROVAL_LOCKED_AFTER_HANDOVER:
    "The vehicle has already been handed over, so this balance approval can no longer be cancelled or replaced. Finalize the deal. Nothing has been changed.",
  CASH_PENDING_LOCKED_AFTER_HANDOVER:
    "The vehicle has already been handed over, so this pending balance request can no longer be cancelled. Reject it instead. Nothing has been changed.",
  CASH_TERMS_LOCKED_AFTER_HANDOVER:
    "The vehicle has already been handed over under an approved balance, so the amounts and promised date it was approved for can no longer be changed. Finalize the deal, or cancel it. Nothing has been changed.",
  CASH_BALANCE_APPROVAL_REASON_REQUIRED:
    "Give a reason of at most 500 characters. Nothing has been changed.",
  CASH_BALANCE_SINGLE_VEHICLE_ONLY:
    "An unpaid balance cannot be approved on a sale with more than one vehicle. Nothing has been changed.",
  CASH_BALANCE_OPENING_DEPOSIT_IN_ANOTHER_APPROVAL:
    "Another approved balance of this customer already counts an opening deposit this sale could count. Finalize or cancel that deal first, then request this balance. Nothing has been changed.",
  CASH_HANDOVER_BALANCE_UNAPPROVED:
    "This cash deal still has an unpaid balance. Record the payment as a deposit, or get the balance approved, before handing over the vehicle. Nothing has been changed.",
} as const satisfies Partial<Record<AppErrorCode, string>>;

export type CashBalanceApprovalMessageCode = keyof typeof CASH_BALANCE_APPROVAL_MESSAGES;

/** Throws the typed, localized refusal for `code`. Shared by every door and gate that judges a balance approval. */
export function refuseCashBalanceApproval(code: CashBalanceApprovalMessageCode): never {
  return throwAppError(AppErrorCode[code], CASH_BALANCE_APPROVAL_MESSAGES[code]);
}

import { AppErrorCode } from "./errors";

/**
 * SCRUM-1067 - the coded refusals of a deal financed by a finance company the
 * dealership typed from its approval letter ("Other"). No amounts, no names:
 * each message is the English entry of `ServerError_<code>` in
 * lib/i18n/domains/sales/settlementErrors.ts, and a test pins that they are equal.
 */
export interface ManualFinanceRefusal {
  readonly code: (typeof AppErrorCode)[keyof typeof AppErrorCode];
  readonly message: string;
}

/** A manual deal has no quotation: its figures come from the approval letter. */
export const MANUAL_FINANCE_QUOTATION_REFUSAL: ManualFinanceRefusal = {
  code: AppErrorCode.MANUAL_FINANCE_QUOTATION_NOT_APPLICABLE,
  message:
    "This deal is financed by a company that is not set up in the system, so it has no calculated quotation. Its figures come from the company's approval letter. Nothing has been changed.",
};

/** The letter is entered once the finance company has approved the application, not before. */
export const MANUAL_FINANCE_LETTER_NOT_APPROVED_REFUSAL: ManualFinanceRefusal = {
  code: AppErrorCode.MANUAL_FINANCE_LETTER_NOT_APPROVED,
  message:
    "The approval letter can be entered only after the application has been approved. Approve the application first. Nothing has been changed.",
};

/** The typed name is a company that IS set up in this organisation: use it. */
export const MANUAL_FINANCIER_IS_CONFIGURED_COMPANY_REFUSAL: ManualFinanceRefusal = {
  code: AppErrorCode.MANUAL_FINANCIER_IS_CONFIGURED_COMPANY,
  message:
    "This name is a finance company that is already set up in the system. Choose that company on the deal instead of typing its name. Nothing has been changed.",
};

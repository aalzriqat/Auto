import type { Doc } from "../_generated/dataModel";
import { endOfPromisedDayMs } from "./cashBalanceApproval";
import type { CashBalanceApprovalMessageCode } from "./cashBalanceApprovalMessages";
import type { CashCompletionTerms } from "./cashCompletionTerms";

export type CashBalanceTerms = Extract<CashCompletionTerms, { kind: "CASH" }>;

export type CashBalanceRequestVerdict =
  | { ok: true; terms: CashBalanceTerms; promisedDate: number }
  | { ok: false; code: CashBalanceApprovalMessageCode };

/**
 * SCRUM-968: the one rule of "may a balance approval be requested for this application now", shared by `requestBalanceApproval`
 * and the application view so the screen offers exactly what the server accepts. Pure: the caller reads `terms`, `now` and the
 * count of live (PENDING or APPROVED) approvals. The refusals are reported in this order. It does not judge the caller's
 * permission, impersonation or the pilot switch: those belong to the door.
 */
export function cashBalanceRequestVerdict(args: {
  app: Doc<"financeApplications">;
  terms: CashCompletionTerms;
  now: number;
  liveApprovalCount: number;
  /** The organisation's IANA zone: the promised day ends at its local midnight. */
  timeZone: string;
}): CashBalanceRequestVerdict {
  const { app, terms, now } = args;
  const refuse = (code: CashBalanceApprovalMessageCode): CashBalanceRequestVerdict => ({ ok: false, code });
  // Only an approved application that is not yet finalized can carry a balance request.
  if (app.status !== "APPROVED" || app.finalizedSaleId !== undefined) return refuse("CASH_BALANCE_APPROVAL_OUT_OF_SCOPE");
  if (terms.kind !== "CASH") return refuse("CASH_BALANCE_APPROVAL_OUT_OF_SCOPE");
  if (terms.balanceMinor <= 0) return refuse("CASH_BALANCE_APPROVAL_NO_BALANCE");
  const promisedDate = app.expectedPaymentDate;
  if (promisedDate === undefined || !Number.isFinite(promisedDate) || promisedDate <= 0 || now > endOfPromisedDayMs(promisedDate, args.timeZone)) {
    return refuse("CASH_BALANCE_APPROVAL_INVALID_DATE");
  }
  // After handover the approved row is what lets the deal finish; replacing it would strand a car already gone.
  if (args.liveApprovalCount > 0 && app.vehicleHandoverAt !== undefined) return refuse("CASH_BALANCE_APPROVAL_LOCKED_AFTER_HANDOVER");
  return { ok: true, terms, promisedDate };
}

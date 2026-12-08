/**
 * SCRUM-1068 (ADR 2026-12-08): the finance-company forward settled by SET-OFF, not cash.
 * Pure naming and classification only, so the forward proof, the reversal hook, the purge and the
 * receipt authority all derive the same identity from ONE place and cannot disagree.
 */

/** The forward method that means "settled against the receivable, no cash moved". */
export const FORWARD_SET_OFF_METHOD = "SET_OFF" as const;
/** The canonical payment method of the non-cash payment that carries the set-off allocation. */
export const SET_OFF_PAYMENT_METHOD = "FINANCE_SET_OFF" as const;
/** The journal of a set-off: Dr 2220 F / Cr 1210 F, no cash line. */
export const SET_OFF_EVENT = "FINANCE_COMPANY_FORWARD_SET_OFF" as const;
/** The journal of every cash version. */
export const CASH_FORWARD_EVENT = "FINANCE_COMPANY_FORWARD_PAID" as const;
export type ForwardEventType = typeof SET_OFF_EVENT | typeof CASH_FORWARD_EVENT;

export type ForwardMethod = "CASH" | "BANK_TRANSFER" | "CHEQUE" | "CARD" | typeof FORWARD_SET_OFF_METHOD;

/**
 * The journal a forward version of this method must have posted (D5). Exhaustive: a new method
 * fails typecheck here until someone decides what journal it owns.
 */
export function forwardEventTypeFor(method: ForwardMethod): ForwardEventType {
  switch (method) {
    case "SET_OFF":
      return SET_OFF_EVENT;
    case "CASH":
    case "BANK_TRANSFER":
    case "CHEQUE":
    case "CARD":
      return CASH_FORWARD_EVENT;
    default: {
      const unreachable: never = method;
      throw new Error(`Unknown finance-company forward method: ${String(unreachable)}`);
    }
  }
}

/** Whether a version is a set-off (no cash, no deposit slices, never "returned"). */
export const isSetOffMethod = (method: ForwardMethod): boolean => method === FORWARD_SET_OFF_METHOD;

/** A set-off's payment key is VERSIONED, so a re-approval after a VOID finds no VOIDED payment (B3). */
export const setOffPaymentKeyPrefix = (applicationId: string): string => `finance_set_off_${applicationId}_v`;
export const setOffPaymentKey = (applicationId: string, version: number): string =>
  `${setOffPaymentKeyPrefix(applicationId)}${version}`;

import {
  EXPENSE_PREPAID_TERM_MAX, EXPENSE_PREPAID_TITLE_MAX, monthlyShares, validExpensePrepaidFigures,
} from "@/convex/utils/openingExpenseCorrectionProof";
import { PREPAID_EXPENSE_KEYS } from "@/convex/utils/openingPrepaidKeys";

/**
 * SCRUM-1054: the backend's own pure rules for "move an opening expense to prepaid", for the screen. Components do not
 * import convex/utils directly (guardrail components-no-convex-utils); this seam is the one place they come through, like
 * lib/preSystemRecognition.ts and lib/moneyDisplay.ts. Nothing here decides anything the backend does not decide again.
 */
export { EXPENSE_PREPAID_TERM_MAX, EXPENSE_PREPAID_TITLE_MAX, PREPAID_EXPENSE_KEYS, validExpensePrepaidFigures };

/**
 * What the monthly amortisation job recognises each month for this amount and term: the same function the backend's
 * preview uses. Used only where the preview query cannot answer: for a request that is already pending, the preview is
 * blocked by that request itself and returns no months. An invalid amount or term gives no months, never a guess.
 */
export function plannedMonthlyMinor(amountMinor: number, termMonths: number): number[] {
  if (!validExpensePrepaidFigures("-", amountMinor, termMonths)) return [];
  return monthlyShares(amountMinor, termMonths);
}

import { isManualFinanceApplication } from "@/convex/utils/manualFinancePayer";
import { denominationOf } from "@/convex/utils/money";

/**
 * SCRUM-1067: the backend's own pure rules for a deal financed by a finance company that is not set up ("Other"), for
 * the screen. Components do not import convex/utils directly (guardrail components-no-convex-utils); this seam is the
 * one place they come through, like lib/openingExpensePrepaid.ts and lib/moneyDisplay.ts. Nothing here decides anything
 * the backend does not decide again: `recordManualFinanceApproval` checks every rule on its own.
 *
 * - `isManualFinanceApplication`: no configured company AND submitted in MANUAL_FINANCE_COMPANY mode. Never `companyId`
 *   alone, which is also absent on a cash deal.
 * - `denominationOf`: the deal's canonical currency and its scale, or null when AutoFlow cannot vouch for it. The same
 *   rule the writers assert, so a figure is never parsed at a guessed scale.
 */
export { denominationOf, isManualFinanceApplication };

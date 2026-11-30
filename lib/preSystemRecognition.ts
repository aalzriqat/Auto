import { PRE_SYSTEM_COST_CODE, PRE_SYSTEM_NET_RESULT_CODE, PRE_SYSTEM_SALES_CODE } from "@/convex/utils/preSystemChart";
import { PRE_SYSTEM_REASON_MAX, preSystemResult, validPreSystemMargin, type PreSystemResult } from "@/convex/utils/preSystemRecognitionProof";

/**
 * SCRUM-997 part C: the backend's own pure rules for "sales before the system started", for the screen. Components do
 * not import convex/utils directly (guardrail components-no-convex-utils); this seam is the one place they come through,
 * like lib/moneyDisplay.ts for currency scales. Nothing here decides anything the backend does not decide again.
 */
export { PRE_SYSTEM_COST_CODE, PRE_SYSTEM_NET_RESULT_CODE, PRE_SYSTEM_REASON_MAX, PRE_SYSTEM_SALES_CODE, preSystemResult };
export type { PreSystemResult };

/** Retained Earnings in the default chart. The posting rule debits it by system key; the code is only a label here. */
export const RETAINED_EARNINGS_CODE = "3100";

/**
 * The margin the backend would post for these figures (sales minus cost, both whole positive minor units with sales
 * above cost), or null when the backend would refuse them. The same function the request, the approval and the posting
 * rule use, so the screen cannot show a margin the ledger would not post.
 */
export function preSystemMargin(salesMinor: number | null | undefined, costMinor: number | null | undefined): number | null {
  if (typeof salesMinor !== "number" || typeof costMinor !== "number") return null;
  return validPreSystemMargin(salesMinor, costMinor);
}

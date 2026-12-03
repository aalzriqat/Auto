import { ConvexError } from "convex/values";
import { SYSTEM_KEYS, type SystemKey } from "../utils/defaultChart";
import type { ClaimWrittenOffPayload, PartnerEquityMovementPayload } from "./postingPayloadTypes";
import type { LineSpec, RuleResult } from "./postingRules";

/**
 * Two small rules split out of postingRules.ts under the file-size ratchet (SCRUM-1083). Moved verbatim; `line` is the same
 * three-field constructor postingRules uses.
 */
function line(accountSystemKey: SystemKey, debitMinor: number, creditMinor: number, description?: string): LineSpec {
  return { accountSystemKey, debitMinor, creditMinor, description };
}

export function ruleProfitDistributed(p: PartnerEquityMovementPayload): RuleResult {
  // Pure equity reclassification — accumulated profit becomes partner
  // capital; no cash moves until the partner later draws it.
  if (p.paymentMethod || p.bankAccountId) {
    throw new ConvexError("A profit distribution does not move cash or bank money.");
  }
  return {
    lines: [
      line(SYSTEM_KEYS.RETAINED_EARNINGS, p.amountMinor, 0, "Profit distributed to partner"),
      line(SYSTEM_KEYS.PARTNER_CAPITAL, 0, p.amountMinor, "Partner capital increased"),
    ],
    memo: "Profit distributed to partner capital",
    category: "SYSTEM",
  };
}

export function ruleClaimWrittenOff(p: ClaimWrittenOffPayload): RuleResult {
  return {
    lines: [
      line(SYSTEM_KEYS.CLAIM_WRITE_OFF_EXPENSE, p.amountMinor, 0, "Rejected claim written off"),
      line(SYSTEM_KEYS.ACCOUNTS_RECEIVABLE_FINANCE_COMPANIES, 0, p.amountMinor, "Finance-company AR written off"),
    ],
    memo: "Rejected claim written off",
    category: "SYSTEM",
  };
}

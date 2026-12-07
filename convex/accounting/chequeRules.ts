import { SYSTEM_KEYS, type SystemKey } from "../utils/defaultChart";
import type { ChequeClearedPayload, ChequeReceivedPayload, ChequeReturnedPayload, LineSpec, RuleResult } from "./postingRules";

/** The three cheque posting rules, moved unchanged out of postingRules.ts (SCRUM-1082: that file is at its size ceiling). Pure. */
type Dims = Pick<LineSpec, "customerId">;
const line = (accountSystemKey: SystemKey, debitMinor: number, creditMinor: number, description?: string, dims?: Dims): LineSpec =>
  ({ accountSystemKey, debitMinor, creditMinor, description, ...dims });

export function ruleChequeReceived(p: ChequeReceivedPayload): RuleResult {
  return {
    lines: [
      line(SYSTEM_KEYS.CHEQUES_IN_HAND, p.amountMinor, 0, "Cheque received", { customerId: p.customerId }),
      line(SYSTEM_KEYS.ACCOUNTS_RECEIVABLE_CUSTOMERS, 0, p.amountMinor, "AR settled", { customerId: p.customerId }),
    ],
    memo: "Cheque received",
    category: "SYSTEM",
  };
}

export function ruleChequeClear(p: ChequeClearedPayload): RuleResult {
  return {
    lines: [
      line(SYSTEM_KEYS.BANK_ACCOUNT, p.amountMinor, 0, "Cheque cleared"),
      line(SYSTEM_KEYS.CHEQUES_UNDER_COLLECTION, 0, p.amountMinor, "Cheque collection settled"),
    ],
    memo: "Cheque cleared",
    category: "SYSTEM",
  };
}

export function ruleChequeReturned(p: ChequeReturnedPayload): RuleResult {
  const lines: LineSpec[] = [
    line(SYSTEM_KEYS.ACCOUNTS_RECEIVABLE_CUSTOMERS, p.amountMinor, 0, "AR reopened — cheque returned", { customerId: p.customerId }),
    line(SYSTEM_KEYS.BANK_ACCOUNT, 0, p.amountMinor, "Bank reversal", { customerId: p.customerId }),
  ];
  if (p.bankFeeMinor && p.bankFeeMinor > 0) {
    lines.push(line(SYSTEM_KEYS.GENERAL_EXPENSE, p.bankFeeMinor, 0, "Bank return fee"));
    lines.push(line(SYSTEM_KEYS.BANK_ACCOUNT, 0, p.bankFeeMinor, "Bank fee paid"));
  }
  return { lines, memo: "Cheque returned", category: "SYSTEM" };
}

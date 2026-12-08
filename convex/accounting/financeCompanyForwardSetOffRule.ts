import { SYSTEM_KEYS } from "../utils/defaultChart";
import { financePayerDims } from "./financePayerDims";
import { disbursementAccountKey, line, type LineSpec, type RuleResult } from "./postingRules";

/** SCRUM-1068: the dealership and the finance company settle the forward against the receivable. */
export interface FinanceCompanyForwardSetOffPayload {
  forwardId: string;
  applicationId: string;
  financeCompanyId?: string;
  payerNameSnapshot?: string;
  customerId: string;
  amountMinor: number;
  currency: string;
}

/**
 * Dr AP-Finance-companies (2220) F / Cr AR-Finance-companies (1210) F. There is NO cash or bank line: nothing
 * moved. Both lines carry the payer dimension and the customer, like the sale (Dr 1210) and the receipt (Cr 1210),
 * so a per-payer or per-customer report nets to zero on both accounts.
 */
export function ruleFinanceCompanyForwardSetOff(payload: Record<string, unknown>): RuleResult {
  // Narrowed from `unknown` field by field: the payload is read, not cast.
  const { amountMinor, customerId, financeCompanyId, payerNameSnapshot } = payload;
  if (typeof amountMinor !== "number" || !Number.isSafeInteger(amountMinor) || amountMinor <= 0) {
    throw new Error("FINANCE_COMPANY_FORWARD_SET_OFF needs a positive whole amount - refusing to post.");
  }
  if (typeof customerId !== "string" || customerId === "") {
    throw new Error("FINANCE_COMPANY_FORWARD_SET_OFF needs the deal's customer - refusing to post.");
  }
  if ("paymentMethod" in payload || "bankAccountId" in payload) {
    throw new Error("A finance-company set-off moves no cash and names no bank account - refusing to post.");
  }
  const dims: Pick<LineSpec, "financeCompanyId" | "payerNameSnapshot" | "customerId"> = {
    ...financePayerDims({
      ...(typeof financeCompanyId === "string" ? { financeCompanyId } : {}),
      ...(typeof payerNameSnapshot === "string" ? { payerNameSnapshot } : {}),
    }),
    customerId,
  };
  return {
    lines: [
      {
        accountSystemKey: SYSTEM_KEYS.ACCOUNTS_PAYABLE_FINANCE_COMPANIES,
        debitMinor: amountMinor,
        creditMinor: 0,
        description: "Forward settled against the finance company's receivable",
        ...dims,
      },
      {
        accountSystemKey: SYSTEM_KEYS.ACCOUNTS_RECEIVABLE_FINANCE_COMPANIES,
        debitMinor: 0,
        creditMinor: amountMinor,
        description: "Receivable reduced by the forward set off against it",
        ...dims,
      },
    ],
    memo: "Finance-company forward settled by set-off against the receivable",
    category: "SYSTEM",
  };
}

// SCRUM-1068 PURE MOVE (body and comments unchanged apart from the export keywords already present): moved out of
// postingRules.ts, next to the rule of its sibling forward event, to make room under that file's size ceiling.
/** The dealership pays the finance company what it forwards for the customer (SCRUM-435). */
export interface FinanceCompanyForwardPaidPayload {
  forwardId: string;
  applicationId: string;
  financeCompanyId?: string;
  payerNameSnapshot?: string;
  amountMinor: number;
  currency: string;
  /** How the money left: REQUIRED, never defaulted. */
  paymentMethod: string;
  /**
   * SCRUM-54: the physical bank a BANK_ACCOUNT payment left. Optional only
   * for old queued payload shapes; missing identity refuses posting.
   */
  bankAccountId?: string;
}

/**
 * Dr AP-Finance-companies (H + C) / Cr the OUTBOUND cash or bank account. The
 * amount is exactly what the v2 sale posted as owed onward, so 2220 nets to
 * zero. `disbursementAccountKey`, not `cashAccountKey`: this money LEAVES.
 */
export function ruleFinanceCompanyForwardPaid(p: FinanceCompanyForwardPaidPayload): RuleResult {
  if (!Number.isInteger(p.amountMinor) || p.amountMinor <= 0) {
    throw new Error("FINANCE_COMPANY_FORWARD_PAID needs a positive whole amount - refusing to post.");
  }
  if (
    p.paymentMethod !== "CASH" &&
    p.paymentMethod !== "BANK_TRANSFER" &&
    p.paymentMethod !== "CHEQUE" &&
    p.paymentMethod !== "CARD"
  ) {
    throw new Error(
      `FINANCE_COMPANY_FORWARD_PAID carries a payment method that is not CASH, BANK_TRANSFER, CHEQUE or CARD (${String(p.paymentMethod)}) - refusing to post.`
    );
  }
  const cashKey = disbursementAccountKey(p.paymentMethod);
  if (cashKey === SYSTEM_KEYS.BANK_ACCOUNT && !p.bankAccountId) {
    throw new Error("A physical bank account is required for a finance-company forward bank payment.");
  }
  if (cashKey !== SYSTEM_KEYS.BANK_ACCOUNT && p.bankAccountId) {
    throw new Error("A cash finance-company forward cannot name a bank account.");
  }
  return {
    lines: [
      line(SYSTEM_KEYS.ACCOUNTS_PAYABLE_FINANCE_COMPANIES, p.amountMinor, 0, "Forwarded to the finance company", financePayerDims(p)),
      line(
        cashKey,
        0,
        p.amountMinor,
        "Paid to the finance company",
        cashKey === SYSTEM_KEYS.BANK_ACCOUNT ? { bankAccountId: p.bankAccountId } : undefined
      ),
    ],
    memo: "Deposit and dealership contribution forwarded to the finance company",
    category: "SYSTEM",
  };
}

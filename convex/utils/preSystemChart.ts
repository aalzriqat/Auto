import type { DefaultAccountDef } from "./chartTypes";

/**
 * SCRUM-997: the two system accounts that carry sales and cost of sales for the days before the system started.
 * Their own codes, not 4100 / 5100, so the operational sales report (which reads the sales ledger) still agrees with
 * the ledger accounts it is compared to. Not in REQUIRED_SYSTEM_KEYS: an organisation gets them when its first
 * recognition is approved, and they are refused as opening lines (OPENING_POLICIES). Kept apart from defaultChart.ts
 * under the file-size ratchet.
 */
export const PRE_SYSTEM_KEYS = {
  PRE_SYSTEM_SALES: "PRE_SYSTEM_SALES",
  PRE_SYSTEM_COST_OF_SALES: "PRE_SYSTEM_COST_OF_SALES",
  /** The net-only mode: one revenue line for the net result of the days before the system started (no gross sales, no cost). */
  PRE_SYSTEM_NET_RESULT: "PRE_SYSTEM_NET_RESULT",
} as const;

export const PRE_SYSTEM_SALES_CODE = "4190";
export const PRE_SYSTEM_COST_CODE = "5190";
export const PRE_SYSTEM_NET_RESULT_CODE = "4191";

export const PRE_SYSTEM_CHART_ROWS: DefaultAccountDef[] = [
  {
    code: PRE_SYSTEM_SALES_CODE,
    name: "Sales Before System Start",
    nameAr: "مبيعات ما قبل بدء النظام",
    type: "REVENUE",
    normalBalance: "CREDIT",
    isControlAccount: false,
    allowManualPosting: false,
    systemKey: PRE_SYSTEM_KEYS.PRE_SYSTEM_SALES,
  },
  {
    code: PRE_SYSTEM_COST_CODE,
    name: "Cost of Sales Before System Start",
    nameAr: "تكلفة مبيعات ما قبل بدء النظام",
    type: "COGS",
    normalBalance: "DEBIT",
    isControlAccount: false,
    allowManualPosting: false,
    systemKey: PRE_SYSTEM_KEYS.PRE_SYSTEM_COST_OF_SALES,
  },
  {
    code: PRE_SYSTEM_NET_RESULT_CODE,
    name: "Net Result of Deals Before System Start",
    nameAr: "صافي نتيجة صفقات ما قبل بدء النظام",
    type: "REVENUE",
    normalBalance: "CREDIT",
    isControlAccount: false,
    allowManualPosting: false,
    systemKey: PRE_SYSTEM_KEYS.PRE_SYSTEM_NET_RESULT,
  },
];

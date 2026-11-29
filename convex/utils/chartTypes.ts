/** Chart-of-accounts definition types (moved out of defaultChart.ts under SCRUM-997; unchanged, still re-exported from there). */
export type AccountType =
  | "ASSET"
  | "LIABILITY"
  | "EQUITY"
  | "REVENUE"
  | "COGS"
  | "EXPENSE"
  | "OTHER_INCOME"
  | "OTHER_EXPENSE";

export type NormalBalance = "DEBIT" | "CREDIT";

export interface DefaultAccountDef {
  code: string;
  name: string;
  nameAr: string;
  type: AccountType;
  normalBalance: NormalBalance;
  isControlAccount: boolean;
  allowManualPosting: boolean;
  systemKey?: string;
  subtype?: string;
}

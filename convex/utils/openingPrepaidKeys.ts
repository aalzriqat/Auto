import { SYSTEM_KEYS } from "./defaultChart";

/** The expense accounts an opening prepaid schedule may release into (moved out of openingAllocations.ts under SCRUM-1054; unchanged). */
export const PREPAID_EXPENSE_KEYS: ReadonlySet<string> = new Set<string>([
  SYSTEM_KEYS.RENT_EXPENSE,
  SYSTEM_KEYS.UTILITIES_EXPENSE,
  SYSTEM_KEYS.SALARIES_EXPENSE,
  SYSTEM_KEYS.MARKETING_EXPENSE,
  SYSTEM_KEYS.OFFICE_EXPENSE,
  SYSTEM_KEYS.PROFESSIONAL_FEES_EXPENSE,
  SYSTEM_KEYS.GENERAL_EXPENSE,
]);

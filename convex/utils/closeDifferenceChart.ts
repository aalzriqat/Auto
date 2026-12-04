import type { DefaultAccountDef } from "./chartTypes";

/**
 * SCRUM-1083: account 1910, "November 2026 Close Difference (Unexplained, Owner-Approved)". It holds the part of the owner's
 * ruled November closing figure that no identified cause explains, as one visible debit balance. Its definition lives HERE,
 * not in DEFAULT_CHART or beside the SCRUM-1019 rows in correctionChart.ts: a row in DEFAULT_CHART is given to every new
 * organisation (chartOfAccounts initialize, the e2e bootstrap), and this account belongs to one organisation's close only.
 * The one-time door creates it with `ensureCloseDifferenceAccount`, which applies the same system-key / code-clash /
 * inactive checks as `ensureSystemAccount`.
 *
 * Only the KEY is part of SYSTEM_KEYS (so readers can resolve and name it); the definition is not a default account.
 * Asset rather than contra-equity: a debit-normal equity account is mis-signed by the balance sheet. Manual posting is off:
 * only the permanent close-entry event may move it.
 */
export const CLOSE_DIFFERENCE_KEY = "UNEXPLAINED_CLOSE_DIFFERENCE";
export const CLOSE_DIFFERENCE_CODE = "1910";

export const CLOSE_DIFFERENCE_KEYS = { UNEXPLAINED_CLOSE_DIFFERENCE: CLOSE_DIFFERENCE_KEY } as const;

export const CLOSE_DIFFERENCE_DEF: DefaultAccountDef = {
  code: CLOSE_DIFFERENCE_CODE,
  name: "November 2026 Close Difference (Unexplained, Owner-Approved)",
  nameAr: "فرق إقفال نوفمبر 2026 (غير مفسّر، بموافقة المالك)",
  type: "ASSET",
  normalBalance: "DEBIT",
  isControlAccount: false,
  allowManualPosting: false,
  systemKey: CLOSE_DIFFERENCE_KEY,
};

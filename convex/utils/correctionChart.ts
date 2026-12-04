import type { DefaultAccountDef } from "./chartTypes";
import { PRE_SYSTEM_CHART_ROWS, PRE_SYSTEM_KEYS } from "./preSystemChart";
import { CLOSE_DIFFERENCE_KEYS } from "./closeDifferenceChart";

/**
 * SCRUM-1019: the two liability accounts that carry cash the showroom holds for, or has borrowed from, people who are
 * not customers or suppliers. Money held for someone and money borrowed are different liabilities, so they are two
 * accounts on codes this chart has never used. Manual posting is off: only the post-cutover correction event moves
 * them. Not in REQUIRED_SYSTEM_KEYS: an organisation gets them when its first correction is applied, and an opening
 * line on them is refused (OPENING_POLICIES). Kept apart from defaultChart.ts under the file-size ratchet.
 */
export const CORRECTION_KEYS = {
  THIRD_PARTY_FUNDS_HELD: "THIRD_PARTY_FUNDS_HELD",
  LOANS_FROM_INDIVIDUALS: "LOANS_FROM_INDIVIDUALS",
} as const;

export const THIRD_PARTY_FUNDS_HELD_CODE = "2690";
export const LOANS_FROM_INDIVIDUALS_CODE = "2695";

export const CORRECTION_CHART_ROWS: DefaultAccountDef[] = [
  {
    code: THIRD_PARTY_FUNDS_HELD_CODE,
    name: "Funds Held for Third Parties",
    nameAr: "أموال محتجزة لحساب الغير",
    type: "LIABILITY",
    normalBalance: "CREDIT",
    isControlAccount: false,
    allowManualPosting: false,
    systemKey: CORRECTION_KEYS.THIRD_PARTY_FUNDS_HELD,
  },
  {
    code: LOANS_FROM_INDIVIDUALS_CODE,
    name: "Loans from Individuals",
    nameAr: "قروض من أفراد",
    type: "LIABILITY",
    normalBalance: "CREDIT",
    isControlAccount: false,
    allowManualPosting: false,
    systemKey: CORRECTION_KEYS.LOANS_FROM_INDIVIDUALS,
  },
];

/** The system accounts that are not in REQUIRED_SYSTEM_KEYS (SCRUM-997 and SCRUM-1019), as one spread for defaultChart.ts under its file-size ratchet. */
// SCRUM-1083: CLOSE_DIFFERENCE_KEYS is the KEY only; the account row is created by the one-time door, not given to every organisation.
export const CHART_ADDITION_KEYS = { ...PRE_SYSTEM_KEYS, ...CORRECTION_KEYS, ...CLOSE_DIFFERENCE_KEYS } as const;
export const CHART_ADDITION_ROWS: DefaultAccountDef[] = [...PRE_SYSTEM_CHART_ROWS, ...CORRECTION_CHART_ROWS];

import type { Id } from "../_generated/dataModel";
import { type CloseEntryPayload } from "./scrum1083CloseEntryPayload";
import { SCRUM1083_DECEMBER_DATE, SCRUM1083_ORG_ID, SCRUM1083_PAID_AT } from "./scrum1083Targets";

/**
 * SCRUM-1083 (ONE-TIME, removable): the reviewed registry of the five ledger-only close entries (E1, E6, E11, E12, E13). The
 * permanent engine hook imports `closeEntryFor` only, so removing this module makes the hook refuse every posting of the
 * event type, exactly as the SCRUM-1019 registries do. A posting payload must equal a row here exactly.
 */
export const SCRUM1083_CLOSE_ENTRIES: ReadonlyArray<CloseEntryPayload> = [
  {
    entryId: "E1", accountingDate: SCRUM1083_PAID_AT,
    lines: [
      { account: "COMMISSION_PAYABLE", side: "DEBIT", amountMinor: 1000, description: "deal-20 placeholder 1.000 commission waived (owner ruling), no cash" },
      { account: "COMMISSION_EXPENSE", side: "CREDIT", amountMinor: 1000, description: "deal-20 placeholder 1.000 commission waived (owner ruling), no cash" },
    ],
  },
  {
    entryId: "E6", accountingDate: SCRUM1083_PAID_AT,
    lines: [
      { account: "RETAINED_EARNINGS", side: "DEBIT", amountMinor: 540000, description: "Pre-system commissions paid in cash (Baker 120, Majali 100, Barbari 320)" },
      { account: "CASH_ON_HAND", side: "CREDIT", amountMinor: 540000, description: "Pre-system commissions paid in cash (Baker 120, Majali 100, Barbari 320)" },
    ],
  },
  {
    entryId: "E11", accountingDate: SCRUM1083_PAID_AT,
    lines: [
      { account: "CASH_ON_HAND", side: "DEBIT", amountMinor: 65000, description: "Duplicate 65.000 expense reversed in November" },
      { account: "GENERAL_EXPENSE", side: "CREDIT", amountMinor: 65000, description: "Duplicate 65.000 expense reversed in November" },
    ],
  },
  {
    entryId: "E12", accountingDate: SCRUM1083_PAID_AT,
    lines: [
      { account: "CASH_ON_HAND", side: "DEBIT", amountMinor: 386474, description: "November 2026 close adjustment (owner-approved): cash part" },
      { account: "UNEXPLAINED_CLOSE_DIFFERENCE", side: "DEBIT", amountMinor: 1649223, description: "November 2026 close adjustment (owner-approved): unexplained part" },
      { account: "MISCELLANEOUS_INCOME", side: "CREDIT", amountMinor: 2035697, description: "November 2026 close adjustment (owner-approved)" },
    ],
  },
  {
    entryId: "E13", accountingDate: SCRUM1083_DECEMBER_DATE,
    lines: [
      { account: "GENERAL_EXPENSE", side: "DEBIT", amountMinor: 65000, description: "Cancels the December reversal JE-41GN8K8933 of the duplicate 65.000 expense" },
      { account: "CASH_ON_HAND", side: "CREDIT", amountMinor: 65000, description: "Cancels the December reversal JE-41GN8K8933 of the duplicate 65.000 expense" },
    ],
  },
];

export const closeEntries = (): ReadonlyArray<CloseEntryPayload> => SCRUM1083_CLOSE_ENTRIES;

const sameLines = (a: CloseEntryPayload["lines"], b: CloseEntryPayload["lines"]): boolean =>
  a.length === b.length && a.every((line, i) => line.account === b[i].account && line.side === b[i].side &&
    line.amountMinor === b[i].amountMinor && line.description === b[i].description);

/** The registered entry a posting payload names, or null: wrong organisation or any difference (entry id, date, any line). */
export function closeEntryFor(orgId: Id<"organizations">, payload: CloseEntryPayload): CloseEntryPayload | null {
  if (String(orgId) !== SCRUM1083_ORG_ID) return null;
  const entry = closeEntries().find((candidate) => candidate.entryId === payload.entryId);
  if (entry === undefined || entry.accountingDate !== payload.accountingDate || !sameLines(entry.lines, payload.lines)) return null;
  return entry;
}

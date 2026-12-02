/**
 * SCRUM-1083 (ONE-TIME, removable): the pinned facts of the November 2026 close. Every id and amount is copied exactly from
 * the production read recorded for the ticket (docs/adr/2026-12-02-scrum1083-november-2026-close.md); nothing here is
 * derived. All money is in minor units (JOD, scale 3). The tests replace the organisation id and the pinned ids with live
 * getters (vi.mock), exactly as the SCRUM-1019 tests do; the constants themselves are never edited.
 */
export const SCRUM1083_ORG_ID = "pd7pw6zrrz9q9ke4sdv6xtw6tn8g8v5n";
export const SCRUM1083_CURRENCY = "JOD";

/** 2026-11-30T23:59:59.999Z, inside fiscal period 2 (2026-11). Every entry and every business date the door writes. */
export const SCRUM1083_PAID_AT = 1796083199999;
/** The December reversal JE-41GN8K8933 was dated 2026-12-01T23:00:43.640Z, in period 3 (2026-12); E13 cancels it on that date. */
export const SCRUM1083_DECEMBER_DATE = 1796166043640;

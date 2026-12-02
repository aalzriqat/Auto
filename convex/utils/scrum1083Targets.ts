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

/**
 * E9: Haymon's share is added to his EXISTING opening supplier-payable row (no new table). The row was created by the
 * opening entry OB-9A318J0VSS (draft asOf 2026-11-10); its allocation is 18,986.350 and its amountDue 18986.35. The door
 * lifts both to 20,486.350 through the registry-proven event OPENING_PAYABLE_INCREASED.
 */
export const SCRUM1083_PAYABLE_INCREASE = {
  itemId: "E9",
  payableId: "mh7mznxq8p5apj72n9q2d9pm6x8j1n4h",
  openingDraftId: "x573hte5tnd19xx0b7tjckmyx58j1cc2",
  openingRowKey: "oballoc-10",
  /** The allocation (minor units) the row carries today: 18,986.350. */
  baseAmountMinor: 18_986_350,
  /** 1,500.000 added to the row. */
  increaseMinor: 1_500_000,
  accountingDate: SCRUM1083_PAID_AT,
} as const;

/** The partners of the organisation (partnerEquity rows). */
export const SCRUM1083_PARTNERS = {
  haymon: "yd7bpxakcq7t0tg7ggpxb3asvh8hsfj1",
  thaer: "yd7cbbpy5jpa684r4603egc02d8hsqpx",
  alaa: "yd76w47b1m1d8hm0v770y66rb58hsfvc",
} as const;

export interface PartnerMovementTarget {
  itemId: string;
  partnerId: string;
  type: "PROFIT_DISTRIBUTION" | "DRAW";
  amountMinor: number;
  occurredAt: number;
}

/**
 * E8 and E10, in posting order (the draws need the distributions first). The distributions are 1,587.333 / 1,587.333 / 87.334
 * into capital (3,262.000: Haymon's other 1,500 is added to his dues by E9); the draws are 1,500 each for Thaer and Alaa, in cash.
 */
export const SCRUM1083_PARTNER_MOVEMENTS: ReadonlyArray<PartnerMovementTarget> = [
  { itemId: "M1", partnerId: SCRUM1083_PARTNERS.thaer, type: "PROFIT_DISTRIBUTION", amountMinor: 1_587_333, occurredAt: SCRUM1083_PAID_AT },
  { itemId: "M2", partnerId: SCRUM1083_PARTNERS.alaa, type: "PROFIT_DISTRIBUTION", amountMinor: 1_587_333, occurredAt: SCRUM1083_PAID_AT },
  { itemId: "M3", partnerId: SCRUM1083_PARTNERS.haymon, type: "PROFIT_DISTRIBUTION", amountMinor: 87_334, occurredAt: SCRUM1083_PAID_AT },
  { itemId: "M4", partnerId: SCRUM1083_PARTNERS.thaer, type: "DRAW", amountMinor: 1_500_000, occurredAt: SCRUM1083_PAID_AT },
  { itemId: "M5", partnerId: SCRUM1083_PARTNERS.alaa, type: "DRAW", amountMinor: 1_500_000, occurredAt: SCRUM1083_PAID_AT },
];

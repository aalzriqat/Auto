/**
 * SCRUM-1082 (ONE-TIME, removable): the pinned facts of the duplicated E-Star opening row. Every id, number and amount is copied from
 * the read-only production export recorded for the ticket (docs/adr/2026-12-07-scrum1082-estar-duplicate-opening-retired.md,
 * SCRUM-1082 c26564 and c26752); nothing here is derived. Money is in minor units (JOD, scale 3). The tests replace the pins with
 * live getters (vi.mock), exactly as the SCRUM-1019 and SCRUM-1083 tests do; the constants themselves are never edited.
 *
 * Refresh rule: the door's plan step prints the live value of every pin below. A pin that drifted from production is re-read, recorded
 * on the ticket and changed here in its own reviewed change before the apply; the door never adapts to what it finds.
 */
export const SCRUM1082_ORG_ID = "pd7pw6zrrz9q9ke4sdv6xtw6tn8g8v5n";
export const SCRUM1082_OWNER_ID = "kd7v4m3cethfff28gkt49rccq58g98nt";
export const SCRUM1082_CURRENCY = "JOD";

export interface Scrum1082Targets {
  /** Row A: the opening-stock row that leaves stock. */
  retired: {
    vehicleId: string; vin: string; purchasePrice: number; openingBalanceDraftId: string; openingStockImportId: string; openingStockRowId: number;
  };
  /** Row B: the same physical car, acquired again on 14 Nov and sold through deal 23. */
  kept: { vehicleId: string; vin: string; purchasePrice: number; soldBySaleId: string; acquisitionEventId: string; acquisitionJournalNumber: string; saleJournalNumber: string };
  /** SCRUM-1019 item A1 (Dr Cash on Hand / Cr Opening Suspense) and its apply event. */
  a1: { itemId: string; eventId: string };
  /** 2026-11-14T14:00:53.424Z: the instant of the duplicate acquisition and of A1. */
  accountingDate: number;
  amountMinor: number;
  /** 2026-11-30T23:59:59.999Z: the instant the balance pins below are read at (the end of November, period 2). */
  readAt: number;
  /** Signed (debit minus credit) balances at `readAt` before the apply: 1400 Dr 46,107.000, 1900 Cr 6,852.400. */
  before: { inventoryMinor: number; suspenseMinor: number };
}

export const SCRUM1082_TARGETS: Scrum1082Targets = {
  retired: {
    vehicleId: "mx7v752jxqb2201wjqkxp923k98j0y2r", vin: "1234567890000XXXX", purchasePrice: 9250,
    openingBalanceDraftId: "x573hte5tnd19xx0b7tjckmyx58j1cc2", openingStockImportId: "4f9741d5-18b3-4457-a80b-46bc3f3d22c0", openingStockRowId: 14,
  },
  kept: {
    vehicleId: "mx7md5swvev7hwtf0nwpcx1qph8j64be", vin: "KDDKJASDFGH12345", purchasePrice: 9250,
    soldBySaleId: "h57ykeydaxtc73t8hq4a5mp0h98jyg9b", acquisitionEventId: "jd794qp3pj91xj7fgzcryysrw98j79w0",
    acquisitionJournalNumber: "JE-2ZQN8J6R5D", saleJournalNumber: "JE-RFDH8JY408",
  },
  a1: { itemId: "A1", eventId: "jd725cdrgxzmjjbc0tcma27ke18k4gp0" },
  accountingDate: 1_794_664_853_424,
  amountMinor: 9_250_000,
  readAt: 1_796_083_199_999,
  before: { inventoryMinor: 46_107_000, suspenseMinor: -6_852_400 },
};

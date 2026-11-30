/**
 * SCRUM-1019 (ONE-TIME, removable): the opening supplier-claim correction of the Bloom Cars ledger, fixed in reviewed
 * code. Nothing here is read from a caller. Production ids and figures were read from a read-only export of production
 * on 2026-11-30, never written to it; `planScrum1019OpeningClaim` re-proves every one of them against the database before
 * anything is posted. Amounts are JOD minor units (scale 3: 2,585 JOD = 2_585_000).
 *
 * Design record: docs/adr/2026-11-30-opening-supplier-claim-correction.md. The follow-up that removes this module also
 * removes `scrum1019OpeningClaimInspection.ts` and `scrum1019OpeningClaimCorrection.ts` and makes the engine hook refuse
 * every claim correction; the event type, its payload, its proof, its readers and its reversal refusal stay.
 */
export const SCRUM1019_OPENING_CLAIM_CONFIRM = "SCRUM-1019-OC1";

export interface OpeningClaimItem {
  id: string;
  /** The claim row in the supplier sub-ledger (`supplierCostRecoveries`). */
  recoveryId: string;
  openingDraftId: string;
  openingRowKey: string;
  supplierId: string;
  /** What the opening entry holds for the row, and what the row holds before the correction. */
  allocationMinor: number;
  /** The overstatement, credited to the row's control account. Retained Earnings is debited; Opening Balance Suspense is posted on `suspenseSide`. */
  reductionMinor: number;
  retainedEarningsMinor: number;
  suspenseMinor: number;
  /** DEBIT: retained + suspense = reduction. CREDIT: retained = reduction + suspense. Balance rule: `claimPartsProblem`. */
  suspenseSide: "DEBIT" | "CREDIT";
}

/** OC1: the Alatiawi claim entered at 2,585 that is 1,481. Owner ruling: 1,686 is taken out of carried profit, 582 is credited to Opening Balance Suspense. */
export const SCRUM1019_OPENING_CLAIM_ITEMS: ReadonlyArray<OpeningClaimItem> = [
  {
    id: "OC1",
    recoveryId: "qd7ns9frt7q92ezywaz7naz7hs8j0drs",
    openingDraftId: "x573hte5tnd19xx0b7tjckmyx58j1cc2",
    openingRowKey: "oballoc-5",
    supplierId: "sx7s0055mjh6mcwdte2ce8ywy98hjf6e",
    allocationMinor: 2_585_000,
    reductionMinor: 1_104_000,
    retainedEarningsMinor: 1_686_000,
    suspenseMinor: 582_000,
    suspenseSide: "CREDIT",
  },
];

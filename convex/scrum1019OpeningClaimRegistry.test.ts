import { describe, expect, test } from "vitest";
import { claimCorrectionLegs } from "./utils/openingSupplierClaimCorrectionPayload";
import { openingClaimRegistryProblems } from "./utils/scrum1019OpeningClaimInspection";
import { SCRUM1019_OPENING_CLAIM_ITEMS } from "./utils/scrum1019OpeningClaimItems";
import { SCRUM1019_OPENING_DATE_MS, SCRUM1019_ORG_ID, SCRUM1019_OWNER_IDS } from "./utils/scrum1019Items";

/**
 * SCRUM-1019 opening supplier-claim correction: the LITERAL production registry (this file mocks nothing) against a
 * hard-coded copy of the owner-approved figures (ruling c26457). A drifting id, figure, side or date fails here, even
 * when the changed figures still balance among themselves.
 */
describe("the production opening-claim registry is the owner-approved item", () => {
  test("pinned organization, owners and opening date", () => {
    expect(SCRUM1019_ORG_ID).toBe("pd7pw6zrrz9q9ke4sdv6xtw6tn8g8v5n");
    expect([...SCRUM1019_OWNER_IDS]).toEqual(["kd7rn190vv3nkaxps66w4fx8g98eec38", "kd7v4m3cethfff28gkt49rccq58g98nt"]);
    expect(SCRUM1019_OPENING_DATE_MS).toBe(1_794_268_800_000);
    expect(new Date(SCRUM1019_OPENING_DATE_MS).toISOString()).toBe("2026-11-10T00:00:00.000Z");
  });

  test("exactly one item, OC1, with the pinned ids, row key and figures", () => {
    expect(SCRUM1019_OPENING_CLAIM_ITEMS).toEqual([{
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
    }]);
  });

  test("the registry self-check passes and the corrected amount is 1,481,000", () => {
    expect(openingClaimRegistryProblems(SCRUM1019_OPENING_CLAIM_ITEMS)).toEqual([]);
    const [item] = SCRUM1019_OPENING_CLAIM_ITEMS;
    expect(item.allocationMinor - item.reductionMinor).toBe(1_481_000);
  });

  test("the journal is Dr retained earnings 1,686,000 / Cr the claim's control 1,104,000 / Cr opening suspense 582,000", () => {
    const [item] = SCRUM1019_OPENING_CLAIM_ITEMS;
    expect(claimCorrectionLegs(item, "apply")).toEqual([
      { kind: "RETAINED", debitMinor: 1_686_000, creditMinor: 0 },
      { kind: "SUSPENSE", debitMinor: 0, creditMinor: 582_000 },
      { kind: "CONTROL", debitMinor: 0, creditMinor: 1_104_000 },
    ]);
    expect(claimCorrectionLegs(item, "undo")).toEqual([
      { kind: "RETAINED", debitMinor: 0, creditMinor: 1_686_000 },
      { kind: "SUSPENSE", debitMinor: 582_000, creditMinor: 0 },
      { kind: "CONTROL", debitMinor: 1_104_000, creditMinor: 0 },
    ]);
  });
});

import { describe, expect, test } from "vitest";
import { DEPOSIT_OTHER_TREATMENT_PILOT_DISABLED } from "./utils/depositOtherContainment";

/**
 * SCRUM-801: the deposit treatment OTHER leaves the customer-deposit liability "awaiting a manual journal".
 *
 * SCRUM-1057 c26401 (ADR D9): manual journals are no longer switched off, so this suite no longer asserts that they are. The
 * OTHER switch stands alone: it stays on in the pilot build until its own ruling and change turn it off.
 */
describe("SCRUM-801: the OTHER treatment switch", () => {
  test("DEPOSIT_OTHER_TREATMENT_PILOT_DISABLED is on in the pilot build", () => {
    expect(DEPOSIT_OTHER_TREATMENT_PILOT_DISABLED).toBe(true);
  });
});

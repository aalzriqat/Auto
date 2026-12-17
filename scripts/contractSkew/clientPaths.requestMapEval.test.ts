import { describe, test } from "vitest";
import { FULL_PROJECT_PROGRAM_TIMEOUT_MS } from "../../test-utils/contractSkew/registeredOpeningProof";
import { EVAL_CONTROL, checkControl, evalControlExtraction, indexedCases } from "../../test-utils/contractSkew/requestMapControls";

// The direct-eval control builds a full-project program of its own, so it is the second heavy cost of the
// request-map controls; a file of its own lets the two run in separate processes.
describe("SCRUM-711 native request-map proof controls", () => {
  test.each(indexedCases.filter((control) => control.name === EVAL_CONTROL))("$name preserves proof or refusal", (control) => {
    checkControl(control, evalControlExtraction(control));
  }, FULL_PROJECT_PROGRAM_TIMEOUT_MS);
});

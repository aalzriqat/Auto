import { describe, test } from "vitest";
import { extractClientCalls } from "./clientPaths.mjs";
import { CLIENT_SURFACES } from "./clientFiles.mjs";
import { assertRegisteredOpeningProof, FULL_PROJECT_PROGRAM_TIMEOUT_MS } from "../../test-utils/contractSkew/registeredOpeningProof";

// The one case that type-checks the real web project (full-project program); the declaration cases in
// clientPaths.nativeProvenance.test.ts use small virtual programs.
describe("SCRUM-711 native primitive declaration provenance", () => {
  test("both actual opening routes measure their full allocation arrays against their registered native arguments (focused)", async () => {
    const web = CLIENT_SURFACES.find((surface) => surface.name === "web");
    if (!web) throw new Error("Actual CLI web surface is unavailable");
    const files = ["components/accounting/setup/OpeningBalanceCard.tsx"];
    const extraction = extractClientCalls(files, web.tsconfig);
    await assertRegisteredOpeningProof(extraction, files, false);
  }, FULL_PROJECT_PROGRAM_TIMEOUT_MS);
});

import { describe, expect, test, vi } from "vitest";

// Type-checking a program is slow; the default 5s is for unit tests.
vi.setConfig({ testTimeout: 180_000 });
import { createClientProgram, extractClientCalls } from "./clientPaths.mjs";
import { runCensus } from "./census.mjs";

/**
 * SCRUM-178 v2, D-24 CS-1(e): an independent census reconciled to the extractor
 * BY SITE IDENTITY.
 */
describe("census reconciliation, by site identity", () => {
  // Both SCRUM-711 cases type-check the real client tree reachable from a
  // mounted screen (~50 s each locally, 3x under coverage). They share ONE
  // program (SCRUM-1128) and carry an explicit budget: the first test pays for
  // building it. Vitest per-test timeout: https://vitest.dev/api/#test-timeout
  const REAL_PICKER = "components/sales/wizard/hooks/usePickerAvailability.ts";
  const REAL_PANEL = "components/accounting/OpeningManagementSettlementPanel.tsx";
  let realProgram: ReturnType<typeof createClientProgram> | undefined;
  const realTreeProgram = () => (realProgram ??= createClientProgram([REAL_PICKER, REAL_PANEL], "tsconfig.json"));

  test("SCRUM-711: the mounted picker request map reconciles its real query and map sites", () => {
    const files = [REAL_PICKER];
    const program = realTreeProgram();
    const extraction = extractClientCalls(files, "tsconfig.json", { program });
    const calls = extraction.calls.filter((call) => call.identifier === "vehicleAvailability:pickerAvailability");
    expect(calls).toHaveLength(1);
    expect(calls[0].via).toBe("useQueries");
    expect(calls[0].siteId).not.toBe(calls[0].mapSiteId);
    expect(calls[0].payload?.kind).toBe("object");
    if (calls[0].payload?.kind !== "object") throw new Error("Picker payload was not measured");
    expect(calls[0].payload.fields.get("vehicleIds")?.node.kind).toBe("assertion");
    const census = runCensus({ program, files, extraction });
    for (const siteId of [calls[0].siteId, calls[0].mapSiteId]) {
      expect(census.candidates.filter((candidate) => candidate.siteId === siteId).map((candidate) => candidate.disposition))
        .toEqual(["TRANSMISSION"]);
    }
    expect(census.unresolved).toEqual([]);
    expect(census.unaccounted).toEqual([]);
    expect(census.orphans).toEqual([]);
  }, 600_000);

  test("SCRUM-711: both management decisions reconcile their actual invocation sites", () => {
    const files = [REAL_PANEL];
    const program = realTreeProgram();
    const extraction = extractClientCalls(files, "tsconfig.json", { program });
    for (const identifier of ["openingManagementSettlement:approve", "openingManagementSettlement:reject"]) {
      expect(extraction.calls.filter((call) => call.identifier === identifier)).toHaveLength(1);
    }
    const census = runCensus({ program, files, extraction });
    expect(census.unresolved).toEqual([]);
    expect(census.unaccounted).toEqual([]);
    expect(census.orphans).toEqual([]);
  }, 600_000);
});

import { describe, expect, test, vi } from "vitest";

// Type-checking a program is slow; the default 5s is for unit tests.
vi.setConfig({ testTimeout: 180_000 });
import { createClientProgram, extractClientCalls } from "./clientPaths.mjs";
import { CLIENT_SURFACES, listSurfaceFiles } from "./clientFiles.mjs";
import { runCensus } from "./census.mjs";
import { assertRegisteredOpeningProof } from "../../test-utils/contractSkew/registeredOpeningProof";
import type { Census } from "../../test-utils/contractSkew/censusTypes";

/**
 * SCRUM-178 v2, D-24 CS-1(e): an independent census reconciled to the extractor
 * BY SITE IDENTITY.
 */

describe("the whole tree", () => {
  test("every candidate carries exactly one disposition and every extractor record is a candidate", async () => {
    let total = 0;
    let completedWebProofs = 0;
    for (const surface of CLIENT_SURFACES) {
      const files = listSurfaceFiles(process.cwd(), surface) as string[];
      if (!files.length) continue;
      const program = createClientProgram(files, surface.tsconfig);
      const extraction = extractClientCalls(files, surface.tsconfig, { program });
      const census = runCensus({ program, files, extraction }) as unknown as Census;
      const ids = new Set(census.candidates.map((c) => c.siteId));
      expect(ids.size, "candidate site ids must be unique").toBe(census.candidates.length);
      for (const c of census.candidates) {
        expect(["TRANSMISSION", "NON_TRANSMISSION", "UNRESOLVED", "UNACCOUNTED"]).toContain(c.disposition);
      }
      // By identity, not by count: every extractor record has a census candidate.
      expect(census.orphans, `${surface.name}: extractor records with no census candidate`).toEqual([]);
      if (surface.name === "web") {
        await assertRegisteredOpeningProof(extraction, files, true);
        completedWebProofs += 1;
      }
      total += census.candidates.length;
    }
    expect(total).toBeGreaterThan(0);
    expect(completedWebProofs, "exactly one complete whole-web native proof must run").toBe(1);
  }, 600_000);
});

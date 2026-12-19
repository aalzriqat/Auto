/**
 * SCRUM-1149: the slice planner must not stack exclusive work units.
 *
 * An exclusive unit (see EXCLUSIVE_FILES) runs serially on its slice, so two of the same mode on one slice cost
 * their sum, which the cost model cannot see. The pricing tests stay green when a small weight refresh moves two of
 * them onto one slice; this test checks the placement itself, for the committed weights and for perturbed ones.
 */
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, test } from "vitest";
import { assignSlices, EXCLUSIVE_FILES, isExclusiveUnit, unitsFor } from "./coverageSlicePlan.mjs";

type Workload = {
  defaultFileSeconds: number;
  isolateAtSeconds: number;
  processSeconds: { unit: number; sonar: number };
  files: Record<string, number>;
};
type Unit = { mode: "unit" | "sonar"; files: string[]; cost: number; authority?: boolean };

const COMMITTED: Workload = JSON.parse(readFileSync(path.join(process.cwd(), "scripts", "coverageWorkload.json"), "utf8"));
const AUTHORITY = "convex/unifiedDealFeeAuthority.test.ts";
const SLICES = 24;

/** The census is the committed workload's files plus unlisted suites at the default cost, as in CI. */
function plan(workload: Workload, sliceCount = SLICES, extra: string[] = []) {
  const filler = Array.from({ length: 1800 }, (_, i) => `filler/f${String(i).padStart(4, "0")}.test.ts`);
  const files = [...new Set([...Object.keys(workload.files), ...filler, ...extra])].sort();
  const units: Unit[] = (["unit", "sonar"] as const).flatMap((mode) =>
    unitsFor({ mode, files, batchSize: mode === "unit" ? 8 : 16, workload, authorityTest: AUTHORITY, authorityBlob: "a.json" }),
  );
  return { units, ...assignSlices(units, sliceCount) };
}

function exclusivePerSlice(result: ReturnType<typeof plan>, mode: "unit" | "sonar") {
  const counts = new Map<number, number>();
  for (const unit of result.units) {
    if (unit.mode !== mode || !isExclusiveUnit(unit)) continue;
    const slice = result.owner.get(unit)!;
    counts.set(slice, (counts.get(slice) ?? 0) + 1);
  }
  return counts;
}

function expectMinimalStacking(result: ReturnType<typeof plan>, sliceCount: number) {
  for (const mode of ["unit", "sonar"] as const) {
    const exclusive = result.units.filter((unit) => unit.mode === mode && isExclusiveUnit(unit)).length;
    expect(exclusive).toBeGreaterThan(0);
    const worst = Math.max(...exclusivePerSlice(result, mode).values());
    expect(worst, `${mode}: ${exclusive} exclusive units over ${sliceCount} slices`).toBe(Math.ceil(exclusive / sliceCount));
  }
}

/** Fixed-seed generator, so a failure names a reproducible weight set. */
function mulberry32(seed: number) {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const perturbed = (seed: number, spread: number): Workload => {
  const random = mulberry32(seed);
  return {
    ...COMMITTED,
    files: Object.fromEntries(Object.entries(COMMITTED.files).map(([file, seconds]) => [file, Math.round(seconds * (1 - spread + 2 * spread * random()))])),
  };
};

describe("coverage slice plan: exclusive units", () => {
  test("the committed weights put no two exclusive units of one mode on a slice", () => {
    const result = plan(COMMITTED);
    expectMinimalStacking(result, SLICES);
    for (const unit of result.units) expect(result.owner.get(unit)).toBeGreaterThanOrEqual(1);
    expect(result.units.filter((unit) => unit.authority).map((unit) => result.owner.get(unit))).toEqual([1, 1]);
  });

  test("supplierMasterGuards runs its whole-tree child scan alone, in both modes (Tests run 49976730086, slice 7/24)", () => {
    // Its child scan has a fixed 60 s timeout. Beside renewBaselineReviewed on a Sonar coverage run it timed out
    // twice, so a unit that holds it must be exclusive (run before the pool, never paired) and hold nothing else.
    const guards = "scripts/supplierMasterGuards.test.ts";
    const result = plan(COMMITTED);
    for (const mode of ["unit", "sonar"] as const) {
      const holders = result.units.filter((unit) => unit.mode === mode && unit.files.includes(guards));
      expect(holders, `${mode}: exactly one unit holds the file`).toHaveLength(1);
      expect(isExclusiveUnit(holders[0]), `${mode}: the unit is exclusive`).toBe(true);
      expect(holders[0].files, `${mode}: the unit holds only that file`).toEqual([guards]);
    }
  });

  // Suites that write fixtures into the REAL repo tree while they run. A whole-tree scanner in the same pool can see the
  // plant (merge queue run 50004939170, slice 3/24: lib/pilotCapabilityManifest.test.ts saw hooks/reviewBarrel.ts from
  // test-utils/pilotConfigParity.test.ts). Add any new suite of this kind here and to EXCLUSIVE_FILES.
  const REAL_TREE_WRITERS = ["test-utils/pilotConfigParity.test.ts", "scripts/supplierSettlementCensus.test.ts"];

  test.each(REAL_TREE_WRITERS)("%s writes into the real tree, so it never shares a pool with a scanner", (writer) => {
    expect(existsSync(path.join(process.cwd(), writer)), "a renamed suite must be renamed here and in EXCLUSIVE_FILES").toBe(true);
    // The suite itself must be listed: a batch can be exclusive only because another listed file shares it.
    expect(EXCLUSIVE_FILES.has(writer), `${writer} is in EXCLUSIVE_FILES`).toBe(true);
    const result = plan(COMMITTED, SLICES, REAL_TREE_WRITERS);
    for (const mode of ["unit", "sonar"] as const) {
      const holders = result.units.filter((unit) => unit.mode === mode && unit.files.includes(writer));
      expect(holders, `${mode}: exactly one unit holds ${writer}`).toHaveLength(1);
      expect(isExclusiveUnit(holders[0]), `${mode}: ${writer} is exclusive`).toBe(true);
    }
  });

  test("a one-second refresh that swaps two client-path weights does not stack them (Codex M2)", () => {
    const files = { ...COMMITTED.files };
    files["scripts/contractSkew/clientPaths.nativeOpening.test.ts"] -= 1;
    files["scripts/contractSkew/clientPaths.requestMapEval.test.ts"] += 1;
    expectMinimalStacking(plan({ ...COMMITTED, files }), SLICES);
  });

  test.each([1, 2, 3, 4, 5, 6, 7, 8])("random weights within 20 percent (seed %i) never stack exclusive units", (seed) => {
    expectMinimalStacking(plan(perturbed(seed, 0.2)), SLICES);
  });

  test("with more exclusive units than slices the stacking is the minimum", () => {
    expectMinimalStacking(plan(COMMITTED, 3), 3);
  });
});

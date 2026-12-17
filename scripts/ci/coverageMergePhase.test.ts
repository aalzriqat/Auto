/**
 * SCRUM-1149: the coverage runner's `run` phase ends by merging the slice's
 * blobs into one istanbul map, and its `merge` phase reads only those maps. The
 * runner is imported in-process with its child processes replaced; each mocked
 * process leaves a minimal real-format blob (scripts/ci/coverageBlobFixture.ts).
 * The map mechanics themselves are in scripts/ci/coverageMaps.test.ts.
 */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { encodeSliceMap, unitStreamHash } from "./coverageMaps.mjs";
import { runIdentity } from "./runIdentity.mjs";

const childBoundary = vi.hoisted(() => ({
  calls: [] as Array<{ file: string; args: string[] }>,
}));

vi.mock("node:child_process", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:child_process")>();
  const { leaveBlob } = await import("./coverageBlobFixture");
  const interceptedSpawnSync = (file: string, args: readonly string[]) => {
    childBoundary.calls.push({ file, args: [...args] });
    leaveBlob(args, 0);
    return { status: 0, signal: null };
  };
  return {
    ...actual,
    default: { ...actual, spawnSync: interceptedSpawnSync },
    spawnSync: interceptedSpawnSync,
  };
});

class ExitSignal extends Error {
  constructor(readonly code: number) {
    super(`process.exit(${code})`);
  }
}

const ORIGINAL_ARGV = [...process.argv];
const ORIGINAL_ENV = { ...process.env };
const ORIGINAL_EXIT = process.exit;
const TEST_BLOB_DIR = ".vitest-reports-merge-phase-test";
const TEST_COVERAGE_DIR = ".coverage-merge-phase-test";
const TEST_MAP_DIR = ".coverage-maps-merge-phase-test";
const KEYS = [
  "VITEST_SONAR_BATCH_SIZE",
  "VITEST_COVERAGE_BATCH_SIZE",
  "VITEST_COVERAGE_CONCURRENCY",
  "AUTOFLOW_COVERAGE_DISCOVERY_ROOT",
  "AUTOFLOW_COVERAGE_PHASE",
  "AUTOFLOW_COVERAGE_SLICE",
  "AUTOFLOW_COVERAGE_SLICE_COUNT",
  "AUTOFLOW_COVERAGE_MERGE_REPORTERS",
];
const scratch: string[] = [];
let stdout: string[];
let stderr: string[];

async function run(mode: string, env: Record<string, string | undefined> = {}) {
  for (const key of KEYS) delete process.env[key];
  process.env.AUTOFLOW_COVERAGE_BLOB_DIR = TEST_BLOB_DIR;
  process.env.AUTOFLOW_COVERAGE_REPORTS_DIR = TEST_COVERAGE_DIR;
  process.env.AUTOFLOW_COVERAGE_MAP_DIR = TEST_MAP_DIR;
  process.env.AUTOFLOW_COVERAGE_LOCAL_IDENTITY = "1";
  for (const [key, value] of Object.entries(env)) if (value !== undefined) process.env[key] = value;
  process.argv = ["node", "scripts/runVitestCoverageShards.mjs", mode];
  vi.resetModules();
  return await import("../runVitestCoverageShards.mjs");
}

async function callsFor(mode: string, env: Record<string, string>) {
  childBoundary.calls.length = 0;
  await run(mode, env);
  return childBoundary.calls.map((call) => ({ ...call, args: [...call.args] }));
}

function fakeDiscoveryRoot(count: number, dir = "lib"): string {
  const directory = mkdtempSync(path.join(os.tmpdir(), "autoflow-coverage-merge-phase-"));
  scratch.push(directory);
  mkdirSync(path.join(directory, dir));
  for (let index = 1; index <= count; index += 1) {
    writeFileSync(path.join(directory, dir, `f${String(index).padStart(2, "0")}.test.ts`), "");
  }
  return directory;
}

beforeEach(() => {
  childBoundary.calls.length = 0;
  stdout = [];
  stderr = [];
  process.exit = ((code?: number) => {
    throw new ExitSignal(code ?? 0);
  }) as never;
  vi.spyOn(process.stdout, "write").mockImplementation(((chunk: string | Uint8Array) => {
    stdout.push(String(chunk));
    return true;
  }) as never);
  vi.spyOn(process.stderr, "write").mockImplementation(((chunk: string | Uint8Array) => {
    stderr.push(String(chunk));
    return true;
  }) as never);
});

afterEach(() => {
  process.argv = [...ORIGINAL_ARGV];
  process.exit = ORIGINAL_EXIT;
  for (const key of Object.keys(process.env)) if (!(key in ORIGINAL_ENV)) delete process.env[key];
  Object.assign(process.env, ORIGINAL_ENV);
  for (const directory of [TEST_BLOB_DIR, TEST_COVERAGE_DIR, TEST_MAP_DIR]) {
    rmSync(path.join(process.cwd(), directory), { recursive: true, force: true });
  }
  for (const directory of scratch.splice(0)) rmSync(directory, { recursive: true, force: true });
  vi.restoreAllMocks();
});

describe("SCRUM-1149 slice maps through the coverage runner", () => {
    const sonarRoot = () => ({
      AUTOFLOW_COVERAGE_DISCOVERY_ROOT: fakeDiscoveryRoot(4, "convex"),
      VITEST_SONAR_BATCH_SIZE: "2",
    });
    // SCRUM-1149: the merge reads one istanbul map per slice, not blobs. A
    // complete set is produced by running every slice with the mocked processes,
    // each of which leaves a real-format blob that the slice then merges.
    const mergeEnv = (sliceCount: number) => ({
      AUTOFLOW_COVERAGE_PHASE: "merge",
      AUTOFLOW_COVERAGE_SLICE_COUNT: String(sliceCount),
    });
    // Runs every slice in both modes, then lays the maps out as the downloaded
    // artifacts are: one `coverage-maps-<n>` directory per slice, never flattened.
    async function runEverySlice(_mode: string, env: Record<string, string>, sliceCount: number) {
      for (let slice = 1; slice <= sliceCount; slice += 1) {
        for (const mode of ["unit", "sonar"]) {
          await callsFor(mode, { ...env, AUTOFLOW_COVERAGE_PHASE: "run", AUTOFLOW_COVERAGE_SLICE: `${slice}/${sliceCount}` });
        }
      }
      for (let slice = 1; slice <= sliceCount; slice += 1) {
        for (const mode of ["unit", "sonar"]) {
          const target = path.join(mapDirectory(), `coverage-maps-${slice}`, mode);
          mkdirSync(target, { recursive: true });
          renameSync(path.join(mapDirectory(), mode, `slice-${slice}.json`), path.join(target, `slice-${slice}.json`));
        }
      }
      for (const mode of ["unit", "sonar"]) rmSync(path.join(mapDirectory(), mode), { recursive: true, force: true });
    }
    const sliceFile = (slice: number, mode: string) => path.join(mapDirectory(), `coverage-maps-${slice}`, mode, `slice-${slice}.json`);
    const mapDirectory = () => path.join(process.cwd(), TEST_MAP_DIR);

    test("merge requires the slice count of the plan", async () => {
      await expect(run("sonar", { ...sonarRoot(), AUTOFLOW_COVERAGE_PHASE: "merge" })).rejects.toThrow(
        "AUTOFLOW_COVERAGE_SLICE_COUNT is required",
      );
      for (const bad of ["1", "25", "x", "2.5", " 3"]) {
        await expect(run("sonar", { ...sonarRoot(), ...mergeEnv(2), AUTOFLOW_COVERAGE_SLICE_COUNT: bad })).rejects.toThrow(
          "AUTOFLOW_COVERAGE_SLICE_COUNT is required",
        );
      }
      expect(childBoundary.calls).toHaveLength(0);
    });

    test("merge refuses a missing slice-map directory without running anything", async () => {
      await expect(run("sonar", { ...sonarRoot(), ...mergeEnv(2) })).rejects.toThrow(
        /incomplete or polluted \(expected 10 entries, found 0\)[\s\S]*Missing: coverage-maps-1\//,
      );
      expect(childBoundary.calls).toHaveLength(0);
    });

    test("merge refuses a set missing one slice's map and names it", async () => {
      const env = sonarRoot();
      await runEverySlice("sonar", env, 3);
      rmSync(sliceFile(2, "sonar"));
      childBoundary.calls.length = 0;
      await expect(run("sonar", { ...env, ...mergeEnv(3) })).rejects.toThrow("Missing: coverage-maps-2/sonar/slice-2.json. Unexpected: none.");
      expect(childBoundary.calls).toHaveLength(0);
    });

    test("merge refuses a stray file in the slice-map directory, of any extension", async () => {
      const env = sonarRoot();
      await runEverySlice("sonar", env, 2);
      writeFileSync(path.join(mapDirectory(), "stray.blob"), "{}");
      await expect(run("sonar", { ...env, ...mergeEnv(2) })).rejects.toThrow("Missing: none. Unexpected: stray.blob.");
    });

    test("merge refuses a slice map that does not hold the work units the plan gave that slice", async () => {
      const env = sonarRoot();
      await runEverySlice("sonar", env, 2);
      const file = sliceFile(1, "sonar");
      const map = JSON.parse(readFileSync(file, "utf8"));
      map.units = map.units.slice(1);
      writeFileSync(file, JSON.stringify(map));
      await expect(run("sonar", { ...env, ...mergeEnv(2) })).rejects.toThrow(/coverage-maps-1\/sonar\/slice-1\.json: the slice map does not match the plan/);
    });

    test("merge refuses a slice count that differs from the one the slices ran with", async () => {
      const env = sonarRoot();
      await runEverySlice("sonar", env, 2);
      await expect(run("sonar", { ...env, ...mergeEnv(3) })).rejects.toThrow(/Missing: coverage-maps-3\//);
    });

    test.each(["unit", "sonar"])(
      "%s merge on a complete slice-map set starts no subprocess, writes the named reporters and keeps the maps",
      async (mode) => {
        const env = {
          VITEST_COVERAGE_BATCH_SIZE: "2",
          VITEST_SONAR_BATCH_SIZE: "3",
          AUTOFLOW_COVERAGE_DISCOVERY_ROOT: fakeDiscoveryRoot(5, "convex"),
          AUTOFLOW_COVERAGE_MERGE_REPORTERS: "lcov,json-summary,text-summary",
        };
        await runEverySlice(mode, env, 3);
        const before = readdirSync(mapDirectory()).sort();
        expect(before).toEqual(["coverage-maps-1", "coverage-maps-2", "coverage-maps-3"]);

        childBoundary.calls.length = 0;
        await run(mode, { ...env, ...mergeEnv(3) });
        expect(childBoundary.calls).toHaveLength(0);
        expect(readdirSync(mapDirectory()).sort()).toEqual(before);
        const reports = readdirSync(path.join(process.cwd(), TEST_COVERAGE_DIR)).sort();
        expect(reports).toEqual(["coverage-summary.json", "lcov-report", "lcov.info"]);
        expect(stdout.join("")).toContain(`Coverage slice maps complete for ${mode} merge: 3 slices,`);
      },
    );
    test("the merge writes exactly the named reporters, and the repository's configured ones when none is named", async () => {
      const env = { VITEST_COVERAGE_BATCH_SIZE: "2", AUTOFLOW_COVERAGE_DISCOVERY_ROOT: fakeDiscoveryRoot(3, "convex") };
      await runEverySlice("unit", env, 2);
      const reportsOf = () => readdirSync(path.join(process.cwd(), TEST_COVERAGE_DIR)).sort();

      await run("unit", { ...env, ...mergeEnv(2), AUTOFLOW_COVERAGE_MERGE_REPORTERS: " lcov, json-summary ,,text-summary" });
      expect(reportsOf()).toEqual(["coverage-summary.json", "lcov-report", "lcov.info"]);

      await run("unit", { ...env, ...mergeEnv(2) });
      // `html` adds its site (index.html and assets) beside the others.
      expect(reportsOf()).toEqual(expect.arrayContaining(["coverage-summary.json", "index.html", "lcov-report", "lcov.info"]));
      // The unset default is the repository configuration's list.
      const config = (await import("../../vitest.config")).default as { test?: { coverage?: { reporter?: string[] } } };
      expect(config.test?.coverage?.reporter).toEqual(["text", "lcov", "html", "json-summary"]);
    });

    test("an unknown reporter is refused before any subprocess", async () => {
      await expect(
        run("unit", { AUTOFLOW_COVERAGE_DISCOVERY_ROOT: fakeDiscoveryRoot(3), ...mergeEnv(2), AUTOFLOW_COVERAGE_MERGE_REPORTERS: "lcov,evil" }),
      ).rejects.toThrow(/unknown reporters: evil/);
      expect(childBoundary.calls).toHaveLength(0);
    });

    describe("the unit merge restores the repository thresholds, the Sonar merge keeps zero thresholds", () => {
      const covered = "/runner/work/Auto/Auto/lib/a.ts";
      const shape = { statementMap: { "0": { start: { line: 1, column: 0 }, end: { line: 1, column: 5 } } }, fnMap: {}, branchMap: {} };
      const hash = createHash("sha256").update(JSON.stringify(shape)).digest("hex");
      async function mergeWithCoverage(mode: string, hits: number) {
        const env = { VITEST_COVERAGE_BATCH_SIZE: "2", VITEST_SONAR_BATCH_SIZE: "2", AUTOFLOW_COVERAGE_DISCOVERY_ROOT: fakeDiscoveryRoot(3, "convex") };
        await runEverySlice(mode, env, 2);
        // Slice 1 now reports one file with `hits` hits for each of its work units, with a header that agrees.
        const file = sliceFile(1, mode);
        const map = JSON.parse(readFileSync(file, "utf8"));
        const units = map.units as string[];
        const data = { [covered]: { shapes: { [hash]: shape }, blobs: units.map((k) => ({ k, h: hash, s: [hits], f: [], b: [] })) } };
        const unitRecords = units.map((blob) => ({ blob, testFiles: 1, testFilePaths: ["/r/x.test.ts"], coverageFiles: 1, sha256: unitStreamHash([[covered, hash, [hits], [], []]], ["/r/x.test.ts"]) }));
        writeFileSync(file, encodeSliceMap({ mode, slice: 1, sliceCount: 2, units, unitRecords, data, run: runIdentity({ ...process.env, AUTOFLOW_COVERAGE_LOCAL_IDENTITY: "1" }) }));
        return run(mode, { ...env, ...mergeEnv(2), AUTOFLOW_COVERAGE_MERGE_REPORTERS: "text-summary" });
      }

      test("unit: a merged map under the configured thresholds exits 1 and names each missed threshold", async () => {
        await expect(mergeWithCoverage("unit", 0)).rejects.toMatchObject({ code: 1 });
        const message = stderr.join("");
        for (const [key, limit] of [["lines", 90], ["functions", 85], ["branches", 75], ["statements", 90]] as const) {
          // `functions` and `branches` have nothing to measure here: istanbul reports 100% for an empty total.
          if (key === "lines" || key === "statements") {
            expect(message).toContain(`ERROR: Coverage for ${key} (50%) does not meet global threshold (${limit}%)`);
          }
        }
      });

      test("unit: the same map with its statement covered passes (green control)", async () => {
        await mergeWithCoverage("unit", 1);
        expect(stderr.join("")).not.toContain("does not meet");
      });

      test("sonar: the same uncovered map does not fail the merge", async () => {
        await mergeWithCoverage("sonar", 0);
        expect(stderr.join("")).not.toContain("does not meet");
      });
    });
});

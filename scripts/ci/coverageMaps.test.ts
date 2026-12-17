/**
 * SCRUM-1149: the aggregator merges one istanbul map per slice instead of
 * running `vitest --merge-reports` over every raw blob. These tests pin the two
 * claims that make that safe:
 *
 *   1. EXACT: the map merge gives the same coverage as Vitest's own merge. The
 *      last describe runs the real Vitest on a tiny fixture, merges its blobs
 *      both ways and compares lcov.info and coverage-summary.json byte for byte.
 *   2. FAIL-CLOSED: a missing, extra, corrupt, foreign or mismatched input
 *      throws; nothing is ever skipped into a smaller, greener report.
 *
 * Fixtures live in temp directories only.
 */
import { afterEach, describe, expect, test } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  checkThresholds,
  installedVitestVersion,
  loadIstanbul,
  mergeSliceMaps,
  readBlobCoverage,
  readThresholds,
  writeReports,
  writeSliceMap,
} from "./coverageMaps.mjs";

const ROOT = process.cwd();
const VERSION = installedVitestVersion(ROOT);
const scratch: string[] = [];

function temp(prefix: string, parent = os.tmpdir()): string {
  const directory = mkdtempSync(path.join(parent, prefix));
  scratch.push(directory);
  return directory;
}

afterEach(() => {
  for (const directory of scratch.splice(0)) rmSync(directory, { recursive: true, force: true });
});

// ---------------------------------------------------------------------------
// Fixtures: istanbul file coverage and a `flatted`-format blob around it.
// ---------------------------------------------------------------------------

type Json = Record<string, unknown>;

/** One file with `hits.length` statements, one function and one two-way branch. */
function fileCoverage(file: string, hits: number[], fn = hits[0] ?? 0, branch: [number, number] = [hits[0] ?? 0, 0]): Json {
  const loc = (line: number) => ({ start: { line, column: 0 }, end: { line, column: 10 } });
  return {
    path: file,
    statementMap: Object.fromEntries(hits.map((_, index) => [String(index), loc(index + 1)])),
    fnMap: { "0": { name: "f", decl: loc(1), loc: loc(1), line: 1 } },
    branchMap: { "0": { loc: loc(1), type: "if", locations: [loc(1), loc(2)], line: 1 } },
    s: Object.fromEntries(hits.map((count, index) => [String(index), count])),
    f: { "0": fn },
    b: { "0": branch },
  };
}

const mapOf = (...files: Json[]): Json => Object.fromEntries(files.map((file) => [file.path as string, file]));

/** The `flatted` encoding Vitest's blob reporter uses: every object, array and string becomes an index string. */
function flatten(root: unknown): string {
  const flat: unknown[] = [];
  const known = new Map<unknown, string>();
  const add = (value: unknown): string => {
    const existing = known.get(value);
    if (existing !== undefined) return existing;
    const index = String(flat.length);
    flat.push(null);
    known.set(value, index);
    if (typeof value === "string") {
      flat[Number(index)] = value;
      return index;
    }
    const copy: Record<string, unknown> | unknown[] = Array.isArray(value) ? [] : {};
    for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
      (copy as Record<string, unknown>)[key] = (child !== null && typeof child === "object") || typeof child === "string" ? add(child) : child;
    }
    flat[Number(index)] = copy;
    return index;
  };
  add(root);
  return JSON.stringify(flat);
}

function blob(coverage: Json | null | undefined, over: { version?: string; errors?: unknown[] } = {}): string {
  // The test-task graph of a real blob is cyclic; the decoder must never walk it.
  const task: Record<string, unknown> = { id: "t", name: "task" };
  task.file = task;
  return flatten([over.version ?? VERSION, [task], over.errors ?? [], coverage, 1234.5, { project: { external: [] } }]);
}

// ---------------------------------------------------------------------------
// readBlobCoverage
// ---------------------------------------------------------------------------

describe("readBlobCoverage", () => {
  const read = (text: string) => readBlobCoverage(text, { file: "x.json", vitestVersion: VERSION });

  test("decodes the coverage map of a blob, ignoring the cyclic task graph", () => {
    const coverage = mapOf(fileCoverage("/r/a.ts", [3, 0, 2]), fileCoverage("/r/b.ts", [0]));
    expect(read(blob(coverage))).toEqual(coverage);
  });

  test.each([
    ["text that is not JSON", "{oops", /x\.json: not valid JSON/],
    ["JSON that is not a blob", "{}", /not a Vitest blob report/],
    ["a report with too few fields", JSON.stringify([["1"], "v"]), /not a Vitest blob report/],
    ["a dangling reference", JSON.stringify([["9", "9", "9", "9"]]), /dangling reference "9"/],
    ["a non-numeric reference", JSON.stringify([["a", "a", "a", "a"]]), /dangling reference "a"/],
    ["a blob written by another Vitest version", blob(mapOf(fileCoverage("/r/a.ts", [1])), { version: "0.0.1" }), /written by Vitest 0\.0\.1/],
    ["a process that recorded an unhandled error", blob(mapOf(fileCoverage("/r/a.ts", [1])), { errors: [{ message: "boom" }] }), /1 unhandled error/],
    ["a blob without coverage", blob(undefined), /holds no coverage map/],
    ["a blob whose coverage is null", blob(null), /holds no coverage map/],
  ])("refuses %s", (_label, text, message) => {
    expect(() => read(text)).toThrow(message);
  });
});

// ---------------------------------------------------------------------------
// writeSliceMap
// ---------------------------------------------------------------------------

describe("writeSliceMap", () => {
  function blobDirectory(blobs: Record<string, string>): string {
    const directory = temp("coverage-blobs-");
    for (const [name, text] of Object.entries(blobs)) writeFileSync(path.join(directory, name), text);
    return directory;
  }
  const write = (blobDir: string, expectedBlobs: string[], mapDir: string) =>
    writeSliceMap({ root: ROOT, mode: "unit", slice: 2, sliceCount: 4, blobDir, expectedBlobs, mapDir });

  test("merges the slice's blobs into one map, summing hits, and records the units it merged", () => {
    const blobDir = blobDirectory({
      "unit-batch-1.json": blob(mapOf(fileCoverage("/r/a.ts", [1, 0], 1, [1, 0]))),
      "unit-batch-2.json": blob(mapOf(fileCoverage("/r/a.ts", [2, 5], 0, [0, 3]), fileCoverage("/r/b.ts", [0]))),
    });
    const mapDir = temp("coverage-maps-");
    const result = write(blobDir, ["unit-batch-2.json", "unit-batch-1.json"], mapDir);

    expect(result).toMatchObject({ units: 2, files: 2 });
    const written = JSON.parse(readFileSync(path.join(mapDir, "unit", "slice-2.json"), "utf8"));
    expect(written).toMatchObject({ schema: 1, mode: "unit", slice: 2, sliceCount: 4, files: 2, units: ["unit-batch-1.json", "unit-batch-2.json"] });
    expect(written.coverage["/r/a.ts"].s).toEqual({ "0": 3, "1": 5 });
    expect(written.coverage["/r/a.ts"].f).toEqual({ "0": 1 });
    expect(written.coverage["/r/a.ts"].b).toEqual({ "0": [1, 3] });
    expect(written.coverage["/r/b.ts"].s).toEqual({ "0": 0 });
  });

  test("a slice that owns no work unit in this mode still writes a (empty) map", () => {
    const mapDir = temp("coverage-maps-");
    const result = write(blobDirectory({}), [], mapDir);
    expect(result).toMatchObject({ units: 0, files: 0 });
    expect(JSON.parse(readFileSync(path.join(mapDir, "unit", "slice-2.json"), "utf8"))).toMatchObject({ units: [], files: 0, coverage: {} });
  });

  test.each([
    ["a blob the plan gave this slice is missing", { "unit-batch-1.json": blob(mapOf(fileCoverage("/r/a.ts", [1]))) }, ["unit-batch-1.json", "unit-batch-2.json"]],
    ["a stray blob is present", { "unit-batch-1.json": blob(mapOf()), "stray.json": blob(mapOf()) }, ["unit-batch-1.json"]],
    ["the blob directory is missing", null, ["unit-batch-1.json"]],
  ])("refuses when %s", (_label, blobs, expected) => {
    const blobDir = blobs === null ? path.join(os.tmpdir(), "coverage-blobs-that-does-not-exist") : blobDirectory(blobs);
    expect(() => write(blobDir, expected, temp("coverage-maps-"))).toThrow(/blob set differs from the plan/);
  });

  test("a corrupt blob fails the slice instead of being skipped", () => {
    const blobDir = blobDirectory({ "unit-batch-1.json": blob(mapOf(fileCoverage("/r/a.ts", [1]))).slice(0, 40) });
    expect(() => write(blobDir, ["unit-batch-1.json"], temp("coverage-maps-"))).toThrow(/unit-batch-1\.json: not valid JSON/);
  });
});

// ---------------------------------------------------------------------------
// mergeSliceMaps
// ---------------------------------------------------------------------------

describe("mergeSliceMaps", () => {
  const unitsBySlice = new Map<number, string[]>([
    [1, ["unit-batch-1.json", "unified-deal-authority.json"]],
    [2, ["unit-batch-2.json"]],
    [3, []],
  ]);
  const slicesOf = () => ({
    1: mapOf(fileCoverage("/r/a.ts", [1, 0], 1, [1, 0])),
    2: mapOf(fileCoverage("/r/a.ts", [2, 5], 0, [0, 3]), fileCoverage("/r/b.ts", [4])),
    3: {},
  });

  /** Writes a complete, valid set of slice maps and returns the directory. */
  function completeSet(mutate?: (maps: Record<number, Json>) => void): string {
    const mapDir = temp("coverage-maps-");
    mkdirSync(path.join(mapDir, "unit"));
    const maps = slicesOf() as Record<number, Json>;
    mutate?.(maps);
    for (const slice of [1, 2, 3]) {
      writeFileSync(
        path.join(mapDir, "unit", `slice-${slice}.json`),
        JSON.stringify({
          schema: 1,
          mode: "unit",
          slice,
          sliceCount: 3,
          units: [...(unitsBySlice.get(slice) ?? [])].sort(),
          files: Object.keys(maps[slice]).length,
          coverage: maps[slice],
        }),
      );
    }
    return mapDir;
  }
  const merge = (mapDir: string, sliceCount = 3) => mergeSliceMaps({ root: ROOT, mode: "unit", sliceCount, mapDir, unitsBySlice });
  const silently = <T,>(action: () => T): T => {
    const write = process.stdout.write;
    process.stdout.write = (() => true) as never;
    try {
      return action();
    } finally {
      process.stdout.write = write;
    }
  };

  test("merges every slice map in order: hits add up per statement, function and branch", () => {
    const merged = silently(() => merge(completeSet())).toJSON() as Record<string, Json>;
    expect(Object.keys(merged).sort()).toEqual(["/r/a.ts", "/r/b.ts"]);
    expect(merged["/r/a.ts"].s).toEqual({ "0": 3, "1": 5 });
    expect(merged["/r/a.ts"].f).toEqual({ "0": 1 });
    expect(merged["/r/a.ts"].b).toEqual({ "0": [1, 3] });
  });

  test("merging in two levels equals merging flat", () => {
    const { libCoverage } = loadIstanbul(ROOT);
    const parts = [
      mapOf(fileCoverage("/r/a.ts", [1, 0, 7], 2, [1, 0])),
      mapOf(fileCoverage("/r/a.ts", [0, 4, 0], 0, [0, 9]), fileCoverage("/r/b.ts", [1, 1])),
      mapOf(fileCoverage("/r/b.ts", [0, 3]), fileCoverage("/r/c.ts", [0])),
      mapOf(fileCoverage("/r/a.ts", [5, 5, 5], 5, [5, 5])),
    ];
    // `merge` keeps the first copy of a file it has not seen and then adds into it,
    // so every merge gets its own deep copy of the inputs.
    const copy = (value: unknown) => JSON.parse(JSON.stringify(value));
    const flat = libCoverage.createCoverageMap({});
    for (const part of parts) flat.merge(copy(part));
    const first = libCoverage.createCoverageMap({});
    const second = libCoverage.createCoverageMap({});
    for (const part of parts.slice(0, 2)) first.merge(copy(part));
    for (const part of parts.slice(2)) second.merge(copy(part));
    const twoLevel = libCoverage.createCoverageMap({});
    twoLevel.merge(copy(first));
    twoLevel.merge(copy(second));
    expect(JSON.stringify(twoLevel)).toBe(JSON.stringify(flat));
  });

  test("refuses a missing slice map and names it, never merging the rest", () => {
    const mapDir = completeSet();
    rmSync(path.join(mapDir, "unit", "slice-2.json"));
    expect(() => merge(mapDir)).toThrow("Missing: slice-2.json. Unexpected: none.");
  });

  test("refuses a missing mode directory", () => {
    expect(() => merge(temp("coverage-maps-"))).toThrow(/expected 3, found 0\)\. Missing: slice-1\.json, slice-2\.json, slice-3\.json/);
  });

  test.each([
    ["a stray file", "stray.blob"],
    ["a slice map of a larger run", "slice-4.json"],
    ["a leftover raw blob", "unit-batch-1.json"],
  ])("refuses %s", (_label, name) => {
    const mapDir = completeSet();
    writeFileSync(path.join(mapDir, "unit", name), "{}");
    expect(() => merge(mapDir)).toThrow(new RegExp(`Unexpected: ${name.replace(".", "\\.")}`));
  });

  test("refuses a larger slice count than the maps hold", () => {
    expect(() => merge(completeSet(), 4)).toThrow("Missing: slice-4.json");
  });

  test("refuses a truncated slice map", () => {
    const mapDir = completeSet();
    const file = path.join(mapDir, "unit", "slice-1.json");
    writeFileSync(file, readFileSync(file, "utf8").slice(0, 80));
    expect(() => merge(mapDir)).toThrow(/unit\/slice-1\.json: unreadable slice map/);
  });

  test.each<[string, (envelope: Json, name: string) => void]>([
    ["another schema", (envelope) => void (envelope.schema = 2)],
    ["another mode", (envelope) => void (envelope.mode = "sonar")],
    ["another slice number", (envelope) => void (envelope.slice = 3)],
    ["another slice count", (envelope) => void (envelope.sliceCount = 4)],
    ["fewer work units than the plan gave it", (envelope) => void ((envelope.units as string[]).pop())],
    ["a work unit the plan gave another slice", (envelope) => void ((envelope.units as string[]).push("unit-batch-2.json"))],
    ["a different file count than it holds", (envelope) => void (envelope.files = 99)],
    ["no coverage", (envelope) => void delete envelope.coverage],
    ["an array as coverage", (envelope) => void (envelope.coverage = [])],
  ])("refuses a slice map declaring %s", (_label, change) => {
    const mapDir = completeSet();
    const file = path.join(mapDir, "unit", "slice-1.json");
    const envelope = JSON.parse(readFileSync(file, "utf8"));
    change(envelope, "slice-1.json");
    writeFileSync(file, JSON.stringify(envelope));
    expect(() => merge(mapDir)).toThrow(/unit\/slice-1\.json: the slice map does not match the plan/);
  });

  test("a work unit run by two slices is refused, not double counted", () => {
    const mapDir = completeSet();
    const file = path.join(mapDir, "unit", "slice-2.json");
    const envelope = JSON.parse(readFileSync(file, "utf8"));
    envelope.units = ["unit-batch-1.json", "unit-batch-2.json"];
    writeFileSync(file, JSON.stringify(envelope));
    expect(() => merge(mapDir)).toThrow(/unit\/slice-2\.json: the slice map does not match the plan/);
  });
});

// ---------------------------------------------------------------------------
// Thresholds
// ---------------------------------------------------------------------------

describe("thresholds", () => {
  const { libCoverage } = loadIstanbul(ROOT);
  const map = (...files: Json[]) => libCoverage.createCoverageMap(mapOf(...files));

  test("the thresholds are read from vitest.config.ts, the one place they live", async () => {
    const config = (await import("../../vitest.config")).default as {
      test?: { coverage?: { thresholds?: Record<string, number> } };
    };
    expect(readThresholds(path.join(ROOT, "vitest.config.ts"))).toEqual(config.test?.coverage?.thresholds);
  });

  test.each([
    ["a missing block", "export default {};", /no coverage thresholds block/],
    ["a missing key", "thresholds: { lines: 90, functions: 85, branches: 75 }", /"statements" is missing/],
    ["a non-numeric value", 'thresholds: { lines: "90", functions: 85, branches: 75, statements: 90 }', /"lines" is missing or not a number/],
  ])("unreadable thresholds fail closed: %s", (_label, text, message) => {
    const dir = temp("coverage-config-");
    const file = path.join(dir, "vitest.config.ts");
    writeFileSync(file, text);
    expect(() => readThresholds(file)).toThrow(message);
  });

  const limits = { lines: 90, functions: 85, branches: 75, statements: 90 };

  test("a map under a threshold fails and names the metric, the value and the limit", () => {
    // 1 of 2 statements covered: lines and statements are 50%.
    const failures = checkThresholds(map(fileCoverage("/r/a.ts", [1, 0], 1, [1, 1])), limits);
    expect(failures).toEqual([
      "ERROR: Coverage for lines (50%) does not meet global threshold (90%)",
      "ERROR: Coverage for statements (50%) does not meet global threshold (90%)",
    ]);
  });

  test("a map exactly at, or above, every threshold passes", () => {
    expect(checkThresholds(map(fileCoverage("/r/a.ts", [1, 1], 1, [1, 1])), limits)).toEqual([]);
    expect(checkThresholds(map(fileCoverage("/r/a.ts", [1, 0], 1, [1, 1])), { ...limits, lines: 50, statements: 50 })).toEqual([]);
  });

  test("a negative threshold is a maximum count of uncovered items, as in Vitest", () => {
    const one = map(fileCoverage("/r/a.ts", [1, 0, 0], 1, [1, 1]));
    expect(checkThresholds(one, { lines: -2 })).toEqual([]);
    expect(checkThresholds(one, { lines: -1 })).toEqual(["ERROR: Uncovered lines (2) exceed global threshold (1)"]);
  });

  test("an empty merged map is not a failure by itself (zero total is 100%), which is why the plan check must run first", () => {
    expect(checkThresholds(libCoverage.createCoverageMap({}), limits)).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// Exactness against Vitest's own merge, on a real Vitest run.
// ---------------------------------------------------------------------------

describe("equivalence with `vitest --merge-reports` on real blobs", () => {
  const vitestBin = path.join(ROOT, "node_modules", "vitest", "vitest.mjs");
  const cleanEnv = () => {
    const env: NodeJS.ProcessEnv = { ...process.env, NODE_ENV: "test" };
    for (const key of Object.keys(env)) if (key.startsWith("VITEST") || key === "NODE_V8_COVERAGE") delete env[key];
    return env;
  };
  const vitest = (fixture: string, args: string[]) => {
    const result = spawnSync(process.execPath, [vitestBin, ...args, "--root", fixture], { cwd: ROOT, env: cleanEnv(), encoding: "utf8" });
    expect(result.status, `${result.stdout}\n${result.stderr}`).toBe(0);
  };

  test(
    "two slices of a real run merge to the same lcov.info and coverage-summary.json as Vitest's merge",
    () => {
      // Inside the repository so the coverage provider resolves; *.spec.js, so no
      // census (`*.test.ts`) can ever pick the fixture up.
      const fixture = temp(".coverage-maps-fixture-", ROOT);
      writeFileSync(
        path.join(fixture, "a.js"),
        "export function a(x) {\n  if (x > 0) {\n    return 1;\n  }\n  return 2;\n}\nexport function neverCalled() {\n  return 3;\n}\n",
      );
      writeFileSync(path.join(fixture, "b.js"), "export function b(x) {\n  return x ? 'yes' : 'no';\n}\nexport function unusedB() {\n  return 0;\n}\n");
      // Without its own config Vitest would find the repository one and apply its thresholds.
      writeFileSync(path.join(fixture, "vitest.config.mjs"), "export default {};\n");
      writeFileSync(path.join(fixture, "one.spec.js"), "import { test, expect } from 'vitest';\nimport { a } from './a.js';\ntest('positive', () => expect(a(1)).toBe(1));\n");
      writeFileSync(
        path.join(fixture, "two.spec.js"),
        "import { test, expect } from 'vitest';\nimport { a } from './a.js';\nimport { b } from './b.js';\ntest('negative', () => expect(a(-1)).toBe(2));\ntest('b', () => expect(b(0)).toBe('no'));\n",
      );

      const blobs = [path.join(fixture, "slice-1-blobs"), path.join(fixture, "slice-2-blobs"), path.join(fixture, "all-blobs")];
      const cover = ["--coverage", "--coverage.provider=v8", "--coverage.include=*.js", "--coverage.reporter=text-summary"];
      const runOne = (spec: string, directory: string) =>
        vitest(fixture, ["run", spec, "--reporter=blob", `--outputFile.blob=${path.join(directory, `${spec}.json`)}`, `--coverage.reportsDirectory=${path.join(fixture, "cov-" + spec)}`, ...cover]);
      runOne("one.spec.js", blobs[0]);
      runOne("two.spec.js", blobs[1]);
      mkdirSync(blobs[2], { recursive: true });
      for (const directory of blobs.slice(0, 2)) {
        for (const name of readdirSync(directory)) writeFileSync(path.join(blobs[2], name), readFileSync(path.join(directory, name)));
      }

      // Vitest's own merge over both blobs.
      const vitestOut = path.join(fixture, "vitest-merge");
      vitest(fixture, ["--merge-reports=" + blobs[2], "--coverage", "--coverage.provider=v8", `--coverage.reportsDirectory=${vitestOut}`, "--coverage.include=*.js", "--coverage.reporter=lcov", "--coverage.reporter=json-summary", "--coverage.reporter=text-summary"]);

      // The slice-map merge: each blob is its own slice.
      const mapDir = path.join(fixture, "maps");
      writeSliceMap({ root: ROOT, mode: "unit", slice: 1, sliceCount: 2, blobDir: blobs[0], expectedBlobs: ["one.spec.js.json"], mapDir });
      writeSliceMap({ root: ROOT, mode: "unit", slice: 2, sliceCount: 2, blobDir: blobs[1], expectedBlobs: ["two.spec.js.json"], mapDir });
      const merged = silentMerge(mapDir);
      const ourOut = path.join(fixture, "our-merge");
      writeReports({ root: ROOT, projectRoot: fixture, coverageMap: merged, reportsDir: ourOut, reporters: ["lcov", "json-summary"] });

      const theirs = readFileSync(path.join(vitestOut, "lcov.info"), "utf8");
      expect(theirs).toContain("SF:a.js");
      expect(theirs).toContain("SF:b.js");
      // Both tests contribute: a() ran for x > 0 and x <= 0, so both branches are hit.
      expect(theirs).toMatch(/BRDA:2,\d+,0,1\nBRDA:2,\d+,1,1/);
      expect(readFileSync(path.join(ourOut, "lcov.info"), "utf8")).toBe(theirs);
      expect(readFileSync(path.join(ourOut, "coverage-summary.json"), "utf8")).toBe(readFileSync(path.join(vitestOut, "coverage-summary.json"), "utf8"));

      function silentMerge(directory: string) {
        const original = process.stdout.write;
        process.stdout.write = (() => true) as never;
        try {
          return mergeSliceMaps({
            root: ROOT,
            mode: "unit",
            sliceCount: 2,
            mapDir: directory,
            unitsBySlice: new Map([[1, ["one.spec.js.json"]], [2, ["two.spec.js.json"]]]),
          });
        } finally {
          process.stdout.write = original;
        }
      }
    },
    180_000,
  );
});

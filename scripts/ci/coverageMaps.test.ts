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
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileCoverage, mapOf, type Json } from "./coverageBlobFixture";
import {
  installedVitestVersion,
  loadIstanbul,
  mergeInto,
  mergeSliceMaps,
  readBlobCoverage,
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
  const read = (text: string) => readBlobCoverage(text, { file: "x.json", vitestVersion: VERSION }).coverage;

  test("decodes the coverage map of a blob, ignoring the cyclic task graph", () => {
    const coverage = mapOf(fileCoverage("/r/a.ts", [3, 0, 2]), fileCoverage("/r/b.ts", [0]));
    expect(read(blob(coverage))).toEqual(coverage);
  });

  test.each([
    ["text that is not JSON", "{oops", /x\.json: not valid JSON/],
    ["JSON that is not a blob", "{}", /not a Vitest blob report/],
    ["a coverage map given as an array", blob([] as unknown as Json), /holds no coverage map/],
    ["a report with too few positions", JSON.stringify([["1"], VERSION]), /the report has 1 positions, expected 6/],
    ["a report with too many positions", JSON.stringify([["1", "2", "3", "4", 1, "5", "6"], VERSION, [], [], {}, {}, {}]), /expected 6/],
    ["Codex\u0027s blob: a dangling reference and missing fields", JSON.stringify([["1", "999", "2", "3"], "4.1.9", [], {}]), /dangling reference "999"/],
    ["a dangling reference deep in the task graph, outside the coverage branch", JSON.stringify([["1", "2", "3", "4", 1, "5"], VERSION, ["6"], [], {}, {}, { parent: "999" }]), /dangling reference "999"/],
    ["a nested structure where a reference belongs", JSON.stringify([["1", "2", "3", "4", 1, "5"], VERSION, [], [], {}, { inline: { a: 1 } }]), /nested structure/],
    ["an execution time that is not a number", JSON.stringify([["1", "2", "3", "4", null, "5"], VERSION, [], [], {}, {}]), /execution time is not a number/],
    ["a test file list that is not an array", JSON.stringify([["1", "2", "3", "4", 1, "5"], VERSION, {}, [], {}, {}]), /test file list is not an array/],
    ["environment modules that are not an object", JSON.stringify([["1", "2", "3", "4", 1, "5"], VERSION, [], [], {}, []]), /environment modules are not an object/],
    ["a dangling reference", JSON.stringify([["9", "9", "9", "9"]]), /dangling reference "9"/],
    ["a non-numeric reference", JSON.stringify([["a", "a", "a", "a"]]), /dangling reference "a"/],
    ["a blob written by another Vitest version", blob(mapOf(fileCoverage("/r/a.ts", [1])), { version: "0.0.1" }), /written by Vitest 0\.0\.1/],
    ["a process that recorded an unhandled error", blob(mapOf(fileCoverage("/r/a.ts", [1])), { errors: [{ message: "boom" }] }), /1 unhandled error/],
    ["a blob without coverage", blob(undefined), /dangling reference null/],
    ["a blob whose coverage is null", blob(null), /dangling reference null/],
  ])("refuses %s", (_label, text, message) => {
    expect(() => read(text)).toThrow(message);
  });

  const valid = () => fileCoverage("/r/a.ts", [1, 0]);
  const withEntry = (change: (entry: Json) => void, key = "/r/a.ts") => {
    const entry = valid();
    change(entry);
    return blob({ [key]: entry });
  };
  test.each<[string, string]>([
    ["a file entry whose path differs from its key", withEntry((entry) => void (entry.path = "/r/other.ts"))],
    ["a file entry without branch hits", withEntry((entry) => void delete entry.b)],
    ["a file entry without a statement map", withEntry((entry) => void delete entry.statementMap)],
    ["statement map and hits that disagree on keys", withEntry((entry) => void (entry.s = { "0": 1 }))],
    ["function map and hits that disagree on keys", withEntry((entry) => void (entry.f = {}))],
    ["branch map and hits that disagree on keys", withEntry((entry) => void (entry.b = {}))],
    ["a non-numeric hit count", withEntry((entry) => void (entry.s = { "0": "1", "1": 0 }))],
    ["a hit count that is not finite", withEntry((entry) => void (entry.s = { "0": null, "1": 0 }))],
    ["a branch hit vector that is not an array", withEntry((entry) => void (entry.b = { "0": 1 }))],
    ["a branch without locations", withEntry((entry) => void (entry.branchMap = { "0": { loc: {} } }))],
    ["a function without a location", withEntry((entry) => void (entry.fnMap = { "0": { name: "f" } }))],
  ])("refuses %s", (_label, text) => {
    expect(() => read(text)).toThrow(/coverage entry "\/r\/a\.ts" is malformed/);
  });

  test("a negative hit count, which real v8 blobs contain, is carried not refused", () => {
    const entry = valid();
    entry.b = { "0": [21, -8] };
    const coverage = read(blob({ "/r/a.ts": entry })) as Record<string, Json>;
    expect(coverage["/r/a.ts"].b).toEqual({ "0": [21, -8] });
  });

  test("reports how many test files the process ran", () => {
    expect(readBlobCoverage(blob(mapOf(valid())), { file: "x.json", vitestVersion: VERSION }).testFiles).toBe(1);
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

  test("merges the slice's blobs into one map, summing hits, and records each unit with its file count and content hash", () => {
    const blobDir = blobDirectory({
      "unit-batch-1.json": blob(mapOf(fileCoverage("/r/a.ts", [1, 0], 1, [1, 0]))),
      "unit-batch-2.json": blob(mapOf(fileCoverage("/r/a.ts", [2, 5], 0, [0, 3]), fileCoverage("/r/b.ts", [0]))),
    });
    const mapDir = temp("coverage-maps-");
    const result = write(blobDir, ["unit-batch-2.json", "unit-batch-1.json"], mapDir);

    expect(result).toMatchObject({ units: 2, files: 2 });
    const written = JSON.parse(readFileSync(path.join(mapDir, "unit", "slice-2.json"), "utf8"));
    expect(written).toMatchObject({ schema: 2, mode: "unit", slice: 2, sliceCount: 4, files: 2, units: ["unit-batch-1.json", "unit-batch-2.json"] });
    expect(written.unitRecords).toEqual([
      { blob: "unit-batch-1.json", testFiles: 1, coverageFiles: 1, sha256: expect.stringMatching(/^[0-9a-f]{64}$/) },
      { blob: "unit-batch-2.json", testFiles: 1, coverageFiles: 2, sha256: expect.stringMatching(/^[0-9a-f]{64}$/) },
    ]);
    expect(written.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(written.coverage["/r/a.ts"].s).toEqual({ "0": 3, "1": 5 });
    expect(written.coverage["/r/a.ts"].f).toEqual({ "0": 1 });
    expect(written.coverage["/r/a.ts"].b).toEqual({ "0": [1, 3] });
    expect(written.coverage["/r/b.ts"].s).toEqual({ "0": 0 });
  });

  test("a slice that owns no work unit in this mode still writes a (empty) map", () => {
    const mapDir = temp("coverage-maps-");
    const result = write(blobDirectory({}), [], mapDir);
    expect(result).toMatchObject({ units: 0, files: 0 });
    expect(JSON.parse(readFileSync(path.join(mapDir, "unit", "slice-2.json"), "utf8"))).toMatchObject({ units: [], unitRecords: [], files: 0, coverage: {} });
  });

  test("a unit that ran tests but contributed no coverage file is refused, never silently merged", () => {
    const blobDir = blobDirectory({ "unit-batch-1.json": blob(mapOf()) });
    expect(() => write(blobDir, ["unit-batch-1.json"], temp("coverage-maps-"))).toThrow(
      /unit-batch-1\.json: the process ran 1 test file\(s\) and contributed no coverage file/,
    );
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
// mergeInto: shape-safe, order-independent
// ---------------------------------------------------------------------------

describe("mergeInto", () => {
  const { libCoverage } = loadIstanbul(ROOT);
  const copy = <T,>(value: T): T => JSON.parse(JSON.stringify(value));
  // Codex's case: one branch whose hit vector is two long in one blob and one long in another.
  const parts = {
    a: mapOf(fileCoverage("/r/a.ts", [1], 0, [0, 0])),
    b: mapOf(fileCoverage("/r/a.ts", [1], 0, [0])),
    c: mapOf(fileCoverage("/r/a.ts", [1], 0, [0, 1])),
  };
  const permutations = (items: string[]): string[][] =>
    items.length <= 1 ? [items] : items.flatMap((item, index) => permutations([...items.slice(0, index), ...items.slice(index + 1)]).map((rest) => [item, ...rest]));
  /** Every ordered split of an order into two consecutive groups (one group is the flat merge). */
  const splits = (order: string[]) => [0, 1, 2, 3].map((at) => [order.slice(0, at), order.slice(at)].filter((group) => group.length > 0));

  function twoLevel(groups: string[][], merge: (map: ReturnType<typeof libCoverage.createCoverageMap>, other: Json) => void) {
    const final = libCoverage.createCoverageMap({});
    for (const group of groups) {
      const level = libCoverage.createCoverageMap({});
      for (const name of group) merge(level, copy(parts[name as keyof typeof parts]));
      merge(final, copy(level.toJSON() as Json));
    }
    return (final.toJSON() as Record<string, { b: Record<string, number[]> }>)["/r/a.ts"].b;
  }
  const quiet = (map: ReturnType<typeof libCoverage.createCoverageMap>, other: Json) => mergeInto(map, other as never, () => undefined);

  test("CONTROL: istanbul alone is grouping dependent on this data (the defect being fixed)", () => {
    const raw = (map: ReturnType<typeof libCoverage.createCoverageMap>, other: Json) => map.merge(other as never);
    expect(twoLevel([["a", "b", "c"]], raw)["0"]).toEqual([0, 1]);
    expect(twoLevel([["a"], ["b", "c"]], raw)["0"]).toEqual([0, 0]);
  });

  test("every order and every grouping of a, b and c gives the branch vector [0, 1] (BRH 1)", () => {
    for (const order of permutations(["a", "b", "c"])) {
      for (const groups of splits(order)) {
        const vector = twoLevel(groups, quiet)["0"];
        expect(vector, `${JSON.stringify(groups)}`).toEqual([0, 1]);
      }
    }
  });

  test("the lcov of the merged map reports one covered branch, as the flat merge does", () => {
    const map = libCoverage.createCoverageMap({});
    for (const name of ["a", "b", "c"]) quiet(map, copy(parts[name as keyof typeof parts]));
    expect(map.getCoverageSummary().branches).toMatchObject({ total: 2, covered: 1 });
  });

  test("shapes that differ raise a ::warning naming the file; shapes that agree raise none", () => {
    const warnings: string[] = [];
    const map = libCoverage.createCoverageMap({});
    mergeInto(map, copy(parts.a) as never, (line) => warnings.push(line));
    mergeInto(map, copy(parts.a) as never, (line) => warnings.push(line));
    expect(warnings).toEqual([]);
    mergeInto(map, copy(parts.b) as never, (line) => warnings.push(line));
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatch(/^::warning::.*\/r\/a\.ts/);
  });

  test("hits of consistently shaped data add up exactly as in istanbul", () => {
    const one = mapOf(fileCoverage("/r/a.ts", [1, 2], 3, [4, 5]));
    const two = mapOf(fileCoverage("/r/a.ts", [10, 20], 30, [40, 50]));
    const ours = libCoverage.createCoverageMap({});
    const theirs = libCoverage.createCoverageMap({});
    for (const part of [one, two]) {
      mergeInto(ours, copy(part) as never, () => undefined);
      theirs.merge(copy(part) as never);
    }
    expect(JSON.stringify(ours)).toBe(JSON.stringify(theirs));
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
  const sha = (text: string) => createHash("sha256").update(text).digest("hex");
  const slicesOf = () => ({
    1: mapOf(fileCoverage("/r/a.ts", [1, 0], 1, [1, 0])),
    2: mapOf(fileCoverage("/r/a.ts", [2, 5], 0, [0, 3]), fileCoverage("/r/b.ts", [4])),
    3: {},
  });
  const sliceFile = (mapDir: string, slice: number, mode = "unit") => path.join(mapDir, `coverage-maps-${slice}`, mode, `slice-${slice}.json`);

  /** A valid envelope for `slice`; the header is derived from the coverage it holds. */
  function envelopeOf(slice: number, coverage: Json): Json {
    const units = [...(unitsBySlice.get(slice) ?? [])].sort();
    const files = Object.keys(coverage).length;
    return {
      schema: 2,
      mode: "unit",
      slice,
      sliceCount: 3,
      units,
      unitRecords: units.map((blob) => ({ blob, testFiles: 1, coverageFiles: files, sha256: sha(blob) })),
      files,
      sha256: sha(JSON.stringify(coverage)),
      coverage,
    };
  }

  /** The download tree of a complete run: one directory per artifact, never flattened. */
  function completeSet(mutate?: (envelopes: Record<number, Json>) => void): string {
    const mapDir = temp("coverage-maps-");
    const envelopes: Record<number, Json> = {};
    for (const slice of [1, 2, 3]) envelopes[slice] = envelopeOf(slice, (slicesOf() as Record<number, Json>)[slice]);
    mutate?.(envelopes);
    for (const slice of [1, 2, 3]) {
      for (const mode of ["unit", "sonar"]) {
        mkdirSync(path.dirname(sliceFile(mapDir, slice, mode)), { recursive: true });
        writeFileSync(sliceFile(mapDir, slice, mode), JSON.stringify(mode === "unit" ? envelopes[slice] : { ...envelopes[slice], mode }));
      }
    }
    return mapDir;
  }
  const edit = (mapDir: string, slice: number, change: (envelope: Json) => void) => {
    const file = sliceFile(mapDir, slice);
    const envelope = JSON.parse(readFileSync(file, "utf8"));
    change(envelope);
    writeFileSync(file, JSON.stringify(envelope));
  };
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
    for (const part of parts.slice(0, 2)) mergeInto(first, copy(part), () => undefined);
    for (const part of parts.slice(2)) mergeInto(second, copy(part), () => undefined);
    const twoLevel = libCoverage.createCoverageMap({});
    mergeInto(twoLevel, copy(first), () => undefined);
    mergeInto(twoLevel, copy(second), () => undefined);
    expect(JSON.stringify(twoLevel)).toBe(JSON.stringify(flat));
  });

  test("refuses a missing slice map and names it, never merging the rest", () => {
    const mapDir = completeSet();
    rmSync(sliceFile(mapDir, 2));
    expect(() => merge(mapDir)).toThrow(/Missing: coverage-maps-2\/unit\/slice-2\.json\. Unexpected: none\./);
  });

  test("refuses a missing download directory", () => {
    expect(() => merge(temp("coverage-maps-"))).toThrow(/Missing: coverage-maps-1\/,/);
  });

  test("refuses a missing artifact directory (a slice that uploaded nothing)", () => {
    const mapDir = completeSet();
    rmSync(path.join(mapDir, "coverage-maps-3"), { recursive: true });
    expect(() => merge(mapDir)).toThrow(/Missing: coverage-maps-3\/,/);
  });

  test("H3: an extra artifact directory is refused", () => {
    const mapDir = completeSet();
    mkdirSync(path.join(mapDir, "coverage-maps-4", "unit"), { recursive: true });
    writeFileSync(path.join(mapDir, "coverage-maps-4", "unit", "slice-1.json"), "{}");
    expect(() => merge(mapDir)).toThrow(/Unexpected: coverage-maps-4\/, coverage-maps-4\/unit\/, coverage-maps-4\/unit\/slice-1\.json/);
  });

  test("H3: an empty extra directory is refused too", () => {
    const mapDir = completeSet();
    mkdirSync(path.join(mapDir, "coverage-maps-extra"));
    expect(() => merge(mapDir)).toThrow(/Unexpected: coverage-maps-extra\//);
  });

  test("H3: a duplicate slice-1.json inside another slice's artifact is refused", () => {
    const mapDir = completeSet();
    writeFileSync(path.join(mapDir, "coverage-maps-2", "unit", "slice-1.json"), readFileSync(sliceFile(mapDir, 1)));
    expect(() => merge(mapDir)).toThrow(/Unexpected: coverage-maps-2\/unit\/slice-1\.json/);
  });

  test("H3: a stray root-level file, and a flattened (merge-multiple) layout, are refused", () => {
    const stray = completeSet();
    writeFileSync(path.join(stray, "stray.txt"), "x");
    expect(() => merge(stray)).toThrow(/Unexpected: stray\.txt/);
    const flattened = temp("coverage-maps-");
    mkdirSync(path.join(flattened, "unit"), { recursive: true });
    writeFileSync(path.join(flattened, "unit", "slice-1.json"), "{}");
    expect(() => merge(flattened)).toThrow(/Missing: coverage-maps-1\/[\s\S]*Unexpected: unit\/, unit\/slice-1\.json/);
  });

  test("refuses a larger slice count than the artifacts hold", () => {
    expect(() => merge(completeSet(), 4)).toThrow(/Missing: coverage-maps-4\//);
  });

  test("refuses a truncated slice map", () => {
    const mapDir = completeSet();
    writeFileSync(sliceFile(mapDir, 1), readFileSync(sliceFile(mapDir, 1), "utf8").slice(0, 80));
    expect(() => merge(mapDir)).toThrow(/coverage-maps-1\/unit\/slice-1\.json: unreadable slice map/);
  });

  test.each<[string, (envelope: Json) => void]>([
    ["another schema", (envelope) => void (envelope.schema = 1)],
    ["another mode", (envelope) => void (envelope.mode = "sonar")],
    ["another slice number", (envelope) => void (envelope.slice = 3)],
    ["another slice count", (envelope) => void (envelope.sliceCount = 4)],
    ["fewer work units than the plan gave it", (envelope) => void ((envelope.units as string[]).pop())],
    ["a work unit the plan gave another slice", (envelope) => void ((envelope.units as string[]).push("unit-batch-2.json"))],
    ["no unit records", (envelope) => void delete envelope.unitRecords],
    ["a unit record for another blob", (envelope) => void (((envelope.unitRecords as Json[])[0]).blob = "x.json")],
    ["a unit record that contributed no coverage file", (envelope) => void (((envelope.unitRecords as Json[])[0]).coverageFiles = 0)],
    ["a unit record with no hash", (envelope) => void delete (envelope.unitRecords as Json[])[0].sha256],
    ["no coverage", (envelope) => void delete envelope.coverage],
    ["an array as coverage", (envelope) => void (envelope.coverage = [])],
  ])("refuses a slice map declaring %s", (_label, change) => {
    const mapDir = completeSet();
    edit(mapDir, 1, change);
    expect(() => merge(mapDir)).toThrow(/coverage-maps-1\/unit\/slice-1\.json: the slice map does not match the plan/);
  });

  test("a work unit run by two slices is refused, not double counted", () => {
    const mapDir = completeSet();
    edit(mapDir, 2, (envelope) => void (envelope.units = ["unit-batch-1.json", "unit-batch-2.json"]));
    expect(() => merge(mapDir)).toThrow(/coverage-maps-2\/unit\/slice-2\.json: the slice map does not match the plan/);
  });

  test("H1: a header kept while the coverage was emptied is refused", () => {
    const mapDir = completeSet();
    edit(mapDir, 1, (envelope) => void (envelope.coverage = {}));
    expect(() => merge(mapDir)).toThrow(/disagrees with its own header[\s\S]*partial or altered/);
  });

  test("H1: emptied coverage with a consistent file count and hash is still refused while units contributed files", () => {
    const mapDir = completeSet();
    edit(mapDir, 1, (envelope) => {
      envelope.coverage = {};
      envelope.files = 0;
      envelope.sha256 = sha(JSON.stringify({}));
    });
    expect(() => merge(mapDir)).toThrow(/a unit contributed 1/);
  });

  test("H1: a file count that disagrees with the map, or a changed hit count, is refused", () => {
    const counted = completeSet();
    edit(counted, 2, (envelope) => void (envelope.files = 5));
    expect(() => merge(counted)).toThrow(/disagrees with its own header/);
    const altered = completeSet();
    edit(altered, 2, (envelope) => void (((envelope.coverage as Record<string, Json>)["/r/a.ts"].s as Record<string, number>)["0"] = 99));
    expect(() => merge(altered)).toThrow(/content hash differs/);
  });

  test("H1: a well-hashed slice map holding a malformed file entry is refused", () => {
    const mapDir = completeSet();
    edit(mapDir, 2, (envelope) => {
      const coverage = envelope.coverage as Record<string, Json>;
      delete coverage["/r/b.ts"].b;
      envelope.sha256 = sha(JSON.stringify(coverage));
    });
    expect(() => merge(mapDir)).toThrow(/coverage entry "\/r\/b\.ts" is malformed/);
  });
});

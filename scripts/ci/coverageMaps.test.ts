/**
 * SCRUM-1149: the aggregator merges per-slice maps instead of running
 * `vitest --merge-reports` over every raw blob. This file pins the decoder, the
 * slice writer and the fail-closed checks of the aggregator; the exactness proof
 * against istanbul's own merge is in coverageExactMerge.test.ts and against real
 * Vitest in coverageThresholdsAndEquivalence.test.ts.
 *
 * Fixtures live in temp directories only.
 */
import { afterEach, describe, expect, test } from "vitest";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { blobText as blob, fileCoverage, mapOf, type Json } from "./coverageBlobFixture";
import { encodeSliceMap, installedVitestVersion, mergeSliceMaps, readBlobCoverage, unitStreamHash, writeSliceMap } from "./coverageMaps.mjs";
import { createHash } from "node:crypto";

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
    ["Codex\u0027s blob: a dangling reference and missing fields", JSON.stringify([["1", "999", "2", "3"], "4.1.9", [], {}]), /dangling reference "999"/],
    ["a dangling reference deep in the task graph, outside the coverage branch", JSON.stringify([["1", "2", "3", "4", 1, "5"], VERSION, ["6"], [], {}, {}, { parent: "999" }]), /dangling reference "999"/],
    ["a nested structure where a reference belongs", JSON.stringify([["1", "2", "3", "4", 1, "5"], VERSION, [], [], {}, { inline: { a: 1 } }]), /nested structure/],
    ["a test file list that is not an array", JSON.stringify([["1", "2", "3", "4", 1, "5"], VERSION, {}, [], {}, {}]), /test file list is not an array/],
    ["environment modules that are null", JSON.stringify([["1", "2", "3", "4", 1, null], VERSION, [], [], {}]), /environment modules are null/],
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
    ["a branch hit vector shorter than its locations (Codex's [])", withEntry((entry) => void (entry.b = { "0": [] }))],
    ["a branch hit vector longer than its locations", withEntry((entry) => void (entry.b = { "0": [1, 2, 3] }))],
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

  test("keeps every blob's hit vectors per file (nothing is merged here) and records each unit with its file count and hash", () => {
    const blobDir = blobDirectory({
      "unit-batch-1.json": blob(mapOf(fileCoverage("/r/a.ts", [1, 0], 1, [1, 0]))),
      "unit-batch-2.json": blob(mapOf(fileCoverage("/r/a.ts", [2, 5], 0, [0, 3]), fileCoverage("/r/b.ts", [0]))),
    });
    const mapDir = temp("coverage-maps-");
    const result = write(blobDir, ["unit-batch-2.json", "unit-batch-1.json"], mapDir);

    expect(result).toMatchObject({ units: 2, files: 2 });
    const written = JSON.parse(readFileSync(path.join(mapDir, "unit", "slice-2.json"), "utf8"));
    expect(written).toMatchObject({ schema: 3, mode: "unit", slice: 2, sliceCount: 4, fileCount: 2, records: 3, units: ["unit-batch-1.json", "unit-batch-2.json"] });
    expect(written.unitRecords).toEqual([
      { blob: "unit-batch-1.json", testFiles: 1, testFilePaths: ["/fixture/fixture.test.ts"], coverageFiles: 1, sha256: expect.stringMatching(/^[0-9a-f]{64}$/) },
      { blob: "unit-batch-2.json", testFiles: 1, testFilePaths: ["/fixture/fixture.test.ts"], coverageFiles: 2, sha256: expect.stringMatching(/^[0-9a-f]{64}$/) },
    ]);
    expect(written.sha256).toMatch(/^[0-9a-f]{64}$/);
    const a = written.data["/r/a.ts"];
    expect(Object.keys(a.shapes)).toHaveLength(1);
    expect(a.blobs).toEqual([
      { k: "unit-batch-1.json", h: Object.keys(a.shapes)[0], s: [1, 0], f: [1], b: [[1, 0]] },
      { k: "unit-batch-2.json", h: Object.keys(a.shapes)[0], s: [2, 5], f: [0], b: [[0, 3]] },
    ]);
  });

  test("a file whose shape differs between blobs keeps both shapes", () => {
    const blobDir = blobDirectory({
      "unit-batch-1.json": blob(mapOf(fileCoverage("/r/a.ts", [1]))),
      "unit-batch-2.json": blob(mapOf(fileCoverage("/r/a.ts", [1, 1]))),
    });
    const mapDir = temp("coverage-maps-");
    write(blobDir, ["unit-batch-1.json", "unit-batch-2.json"], mapDir);
    const written = JSON.parse(readFileSync(path.join(mapDir, "unit", "slice-2.json"), "utf8"));
    expect(Object.keys(written.data["/r/a.ts"].shapes)).toHaveLength(2);
  });

  test("a slice that owns no work unit in this mode still writes a (empty) map", () => {
    const mapDir = temp("coverage-maps-");
    const result = write(blobDirectory({}), [], mapDir);
    expect(result).toMatchObject({ units: 0, files: 0 });
    expect(JSON.parse(readFileSync(path.join(mapDir, "unit", "slice-2.json"), "utf8"))).toMatchObject({ units: [], unitRecords: [], fileCount: 0, records: 0, data: {} });
  });

  test("a unit that ran tests but contributed no coverage file is refused, never silently merged", () => {
    const blobDir = blobDirectory({ "unit-batch-1.json": blob(mapOf()) });
    expect(() => write(blobDir, ["unit-batch-1.json"], temp("coverage-maps-"))).toThrow(
      /unit-batch-1\.json: the process ran 1 test file\(s\) and contributed no coverage file/,
    );
  });

  test("Codex's branch vector: two locations and an empty hit vector is refused at the slice", () => {
    const entry = fileCoverage("/r/a.ts", [1]);
    entry.b = { "0": [] };
    const blobDir = blobDirectory({ "unit-batch-1.json": blob(mapOf(entry)) });
    expect(() => write(blobDir, ["unit-batch-1.json"], temp("coverage-maps-"))).toThrow(/does not have one hit per branch location/);
  });

  test("Codex (a): a unit that kept its test files but whose coverage maps and counters were all cleared is refused", () => {
    const cleared = { path: "/r/a.ts", statementMap: {}, fnMap: {}, branchMap: {}, s: {}, f: {}, b: {} };
    const blobDir = blobDirectory({ "unit-batch-1.json": blob(mapOf(cleared, { ...cleared, path: "/r/b.ts" })) });
    expect(() => write(blobDir, ["unit-batch-1.json"], temp("coverage-maps-"))).toThrow(/no coverage file has any statement/);
  });

  test("Codex (b): a planned unit with zero test files and a non-empty map is refused", () => {
    const blobDir = blobDirectory({ "unit-batch-1.json": blob(mapOf(fileCoverage("/r/a.ts", [1])), { testFiles: 0 }) });
    expect(() => write(blobDir, ["unit-batch-1.json"], temp("coverage-maps-"))).toThrow(/the process recorded no test file/);
  });

  test("individual empty file entries stay allowed when the unit measured something", () => {
    const empty = { path: "/r/empty.ts", statementMap: {}, fnMap: {}, branchMap: {}, s: {}, f: {}, b: {} };
    const blobDir = blobDirectory({ "unit-batch-1.json": blob(mapOf(fileCoverage("/r/a.ts", [1]), empty)) });
    expect(write(blobDir, ["unit-batch-1.json"], temp("coverage-maps-"))).toMatchObject({ units: 1, files: 2 });
  });

  test("a hit count that is not a safe integer is refused at the blob", () => {
    const blobDir = blobDirectory({ "unit-batch-1.json": blob(mapOf(fileCoverage("/r/a.ts", [2 ** 53]))) });
    expect(() => write(blobDir, ["unit-batch-1.json"], temp("coverage-maps-"))).toThrow(/a hit count is not a number/);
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
// mergeSliceMaps: the fail-closed checks of the aggregator
// ---------------------------------------------------------------------------

describe("mergeSliceMaps", () => {
  const unitsBySlice = new Map<number, string[]>([
    [1, ["unit-batch-1.json", "unified-deal-authority.json"]],
    [2, ["unit-batch-2.json"]],
    [3, []],
  ]);
  const sha = (text: string) => createHash("sha256").update(text).digest("hex");
  const SHAPE = { statementMap: { "0": { start: { line: 1, column: 0 }, end: { line: 1, column: 5 } } }, fnMap: {}, branchMap: {} };
  const HASH = sha(JSON.stringify(SHAPE));
  const TEST_FILE = "/r/unit.test.ts";
  /** Files each slice holds: every unit of the slice has one record per file. */
  const filesOf: Record<number, string[]> = { 1: ["/r/a.ts"], 2: ["/r/a.ts", "/r/b.ts"], 3: [] };

  /** A consistent envelope for `slice`; header, counts and hashes are derived from the data it holds. */
  function envelopeOf(slice: number, hits = 1) {
    const units = [...(unitsBySlice.get(slice) ?? [])].sort();
    const files = units.length === 0 ? [] : filesOf[slice];
    const data: Record<string, { shapes: Record<string, unknown>; blobs: Json[] }> = {};
    for (const file of files) data[file] = { shapes: { [HASH]: SHAPE }, blobs: units.map((k) => ({ k, h: HASH, s: [hits], f: [], b: [] })) };
    const unitRecords = units.map((blobName) => ({
      blob: blobName,
      testFiles: 1,
      testFilePaths: [TEST_FILE],
      coverageFiles: files.length,
      sha256: unitStreamHash(files.map((file) => [file, HASH, [hits], [], []]), [TEST_FILE]),
    }));
    return { mode: "unit", slice, sliceCount: 3, units, unitRecords, data };
  }
  const sliceFile = (mapDir: string, slice: number, mode = "unit") => path.join(mapDir, `coverage-maps-${slice}`, mode, `slice-${slice}.json`);

  /** The download tree of a complete run: one directory per artifact, never flattened. */
  function completeSet(mutate?: (envelopes: Record<number, ReturnType<typeof envelopeOf>>) => void): string {
    const mapDir = temp("coverage-maps-");
    const envelopes: Record<number, ReturnType<typeof envelopeOf>> = { 1: envelopeOf(1), 2: envelopeOf(2), 3: envelopeOf(3) };
    mutate?.(envelopes);
    for (const slice of [1, 2, 3]) {
      for (const mode of ["unit", "sonar"]) {
        mkdirSync(path.dirname(sliceFile(mapDir, slice, mode)), { recursive: true });
        writeFileSync(sliceFile(mapDir, slice, mode), encodeSliceMap({ ...envelopes[slice], mode }));
      }
    }
    return mapDir;
  }
  /** Edits the parsed JSON of one slice map on disk (no re-hashing: the header must catch it). */
  const edit = (mapDir: string, slice: number, change: (envelope: Json) => void) => {
    const file = sliceFile(mapDir, slice);
    const envelope = JSON.parse(readFileSync(file, "utf8"));
    change(envelope);
    writeFileSync(file, JSON.stringify(envelope));
  };
  /** Edits, then repairs the content hash so that only the structural checks can catch it. */
  const editAndRehash = (mapDir: string, slice: number, change: (data: Record<string, Json>) => void) =>
    edit(mapDir, slice, (envelope) => {
      change(envelope.data as Record<string, Json>);
      envelope.sha256 = sha(JSON.stringify(envelope.data));
    });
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

  test("consistent shapes: hits add up per statement, in every file", () => {
    const merged = silently(() => merge(completeSet())).toJSON() as Record<string, Json>;
    expect(Object.keys(merged).sort()).toEqual(["/r/a.ts", "/r/b.ts"]);
    // /r/a.ts: slice 1 has two units, slice 2 has one: three records of 1 hit.
    expect(merged["/r/a.ts"].s).toEqual({ "0": 3 });
    expect(merged["/r/b.ts"].s).toEqual({ "0": 1 });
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
    ["another schema", (envelope) => void (envelope.schema = 2)],
    ["another mode", (envelope) => void (envelope.mode = "sonar")],
    ["another slice number", (envelope) => void (envelope.slice = 3)],
    ["another slice count", (envelope) => void (envelope.sliceCount = 4)],
    ["fewer work units than the plan gave it", (envelope) => void ((envelope.units as string[]).pop())],
    ["a work unit the plan gave another slice", (envelope) => void ((envelope.units as string[]).push("unit-batch-2.json"))],
    ["no unit records", (envelope) => void delete envelope.unitRecords],
    ["a unit record for another blob", (envelope) => void (((envelope.unitRecords as Json[])[0]).blob = "x.json")],
    ["a unit record that contributed no coverage file", (envelope) => void (((envelope.unitRecords as Json[])[0]).coverageFiles = 0)],
    ["a unit record with no hash", (envelope) => void delete (envelope.unitRecords as Json[])[0].sha256],
    ["no data", (envelope) => void delete envelope.data],
    ["an array as data", (envelope) => void (envelope.data = [])],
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

  test("H1: a header kept while the data was emptied is refused", () => {
    const mapDir = completeSet();
    edit(mapDir, 1, (envelope) => void (envelope.data = {}));
    expect(() => merge(mapDir)).toThrow(/disagrees with its own header[\s\S]*partial or altered/);
  });

  test("H1: emptied data with a consistent header is still refused, because the units recorded their files", () => {
    const mapDir = completeSet();
    edit(mapDir, 1, (envelope) => {
      envelope.data = {};
      envelope.fileCount = 0;
      envelope.records = 0;
      envelope.sha256 = sha(JSON.stringify({}));
    });
    expect(() => merge(mapDir)).toThrow(/unit unified-deal-authority\.json has no file entry with any statement/);
  });

  test("H1: one unit's records removed from a file, header repaired, is refused by that unit's own hash", () => {
    const mapDir = completeSet();
    edit(mapDir, 2, (envelope) => {
      const data = envelope.data as Record<string, { blobs: Json[] }>;
      data["/r/b.ts"].blobs = [];
      delete data["/r/b.ts"];
      envelope.fileCount = 1;
      envelope.records = 1;
      envelope.sha256 = sha(JSON.stringify(data));
    });
    expect(() => merge(mapDir)).toThrow(/unit unit-batch-2\.json disagrees with its own record \(1 files read, 2 recorded/);
  });

  test("H1: a unit record whose file count was altered, with its hash untouched, is refused", () => {
    const mapDir = completeSet();
    edit(mapDir, 2, (envelope) => void (((envelope.unitRecords as Json[])[0]).coverageFiles = 5));
    expect(() => merge(mapDir)).toThrow(/unit unit-batch-2\.json disagrees with its own record \(2 files read, 5 recorded/);
  });

  test("H1: a changed hit count is refused by the content hash, and by the unit hash once the content hash is repaired", () => {
    const hash = completeSet();
    edit(hash, 2, (envelope) => void (((envelope.data as Record<string, { blobs: { s: number[] }[] }>)["/r/a.ts"].blobs[0].s[0]) = 99));
    expect(() => merge(hash)).toThrow(/content hash differs/);
    const repaired = completeSet();
    editAndRehash(repaired, 2, (data) => void (((data["/r/a.ts"] as unknown as { blobs: { s: number[] }[] }).blobs[0].s[0]) = 99));
    expect(() => merge(repaired)).toThrow(/unit unit-batch-2\.json disagrees with its own record/);
  });

  test("H1: a shape that does not match its hash, and a hit vector that does not fit its shape, are refused", () => {
    const shape = completeSet();
    editAndRehash(shape, 2, (data) => void (((data["/r/b.ts"] as unknown as { shapes: Record<string, { fnMap: Json }> }).shapes[HASH].fnMap) = { "9": {} }));
    expect(() => merge(shape)).toThrow(/a shape does not match its hash/);
    const vector = completeSet();
    editAndRehash(vector, 2, (data) => void (((data["/r/b.ts"] as unknown as { blobs: { s: number[] }[] }).blobs[0].s) = [1, 2]));
    expect(() => merge(vector)).toThrow(/a hit vector does not fit its shape/);
  });

  test("a record naming a unit of another slice is refused", () => {
    const mapDir = completeSet();
    editAndRehash(mapDir, 2, (data) => void (((data["/r/b.ts"] as unknown as { blobs: { k: string }[] }).blobs[0].k) = "unit-batch-1.json"));
    expect(() => merge(mapDir)).toThrow(/a record names a shape or a unit that does not exist/);
  });

  test("Codex's branch vector at the aggregator: a shape with two branch locations and a record with an empty vector, header repaired", () => {
    const mapDir = completeSet();
    const branchShape = { ...SHAPE, branchMap: { "0": { loc: SHAPE.statementMap["0"], type: "if", locations: [SHAPE.statementMap["0"], SHAPE.statementMap["0"]], line: 1 } } };
    const branchHash = sha(JSON.stringify(branchShape));
    editAndRehash(mapDir, 2, (data) => {
      const entry = data["/r/b.ts"] as unknown as { shapes: Record<string, unknown>; blobs: { h: string; b: number[][] }[] };
      entry.shapes = { [branchHash]: branchShape };
      entry.blobs[0].h = branchHash;
      entry.blobs[0].b = [[]];
    });
    expect(() => merge(mapDir)).toThrow(/a hit vector does not fit its shape \(one hit per location\)/);
  });

  test("Codex (a) at the aggregator: every record of a unit points to an empty shape, header and unit hash repaired", () => {
    const mapDir = completeSet();
    const emptyShape = { statementMap: {}, fnMap: {}, branchMap: {} };
    const emptyHash = sha(JSON.stringify(emptyShape));
    edit(mapDir, 2, (envelope) => {
      const data = envelope.data as Record<string, { shapes: Record<string, unknown>; blobs: Json[] }>;
      for (const entry of Object.values(data)) {
        entry.shapes = { [emptyHash]: emptyShape };
        entry.blobs = entry.blobs.map((record) => ({ k: record.k, h: emptyHash, s: [], f: [], b: [] }));
      }
      envelope.sha256 = sha(JSON.stringify(data));
      const stream = Object.keys(data).map((file) => [file, emptyHash, [], [], []]);
      for (const record of envelope.unitRecords as Json[]) record.sha256 = unitStreamHash(stream, record.testFilePaths as string[]);
    });
    expect(() => merge(mapDir)).toThrow(/unit unit-batch-2\.json has no file entry with any statement/);
  });

  test("a forged test-file count is refused through the unit hash, even with the paths edited to match", () => {
    const mapDir = completeSet();
    edit(mapDir, 2, (envelope) => {
      const record = (envelope.unitRecords as Json[])[0];
      record.testFiles = 2;
      record.testFilePaths = [TEST_FILE, "/r/forged.test.ts"];
    });
    expect(() => merge(mapDir)).toThrow(/unit unit-batch-\d\.json disagrees with its own record/);
  });

  test("a test-file count that disagrees with the listed paths is refused in the header", () => {
    const mapDir = completeSet();
    edit(mapDir, 2, (envelope) => void (((envelope.unitRecords as Json[])[0]).testFiles = 3));
    expect(() => merge(mapDir)).toThrow(/the slice map does not match the plan/);
  });

  test("Codex (b) at the aggregator: a unit record with zero test files, header repaired", () => {
    const mapDir = completeSet();
    edit(mapDir, 2, (envelope) => void (((envelope.unitRecords as Json[])[0]).testFiles = 0));
    expect(() => merge(mapDir)).toThrow(/the slice map does not match the plan/);
  });

  test("an unsafe hit count in a slice map is refused", () => {
    const mapDir = completeSet();
    editAndRehash(mapDir, 2, (data) => void (((data["/r/b.ts"] as unknown as { blobs: { s: number[] }[] }).blobs[0].s) = [2 ** 53]));
    expect(() => merge(mapDir)).toThrow(/not a safe integer/);
  });
});
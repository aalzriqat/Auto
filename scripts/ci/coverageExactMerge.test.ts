/**
 * SCRUM-1149: the slice maps reproduce `vitest --merge-reports` EXACTLY, for any
 * grouping of blobs into slices and any shapes.
 *
 * istanbul's FileCoverage.merge has no fixed base: items only the right operand
 * has are added with the nearest container's hits from the accumulated map, so
 * summing same-shape blobs early is NOT equivalent to merging in blob order
 * (a first design that did so failed 1329 of 20000 random cases, see the ADR).
 * The aggregator therefore replays istanbul's merge per blob, in blob-name order.
 * These tests compare it with istanbul's own flat merge.
 */
import { afterEach, describe, expect, test } from "vitest";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { blobText, TEST_RUN, type Json } from "./coverageBlobFixture";
import { fileRecord, loadIstanbul, mergeFile, mergeSliceMaps, writeReports, writeSliceMap } from "./coverageMaps.mjs";

const ROOT = process.cwd();
const { libCoverage } = loadIstanbul(ROOT);
const scratch: string[] = [];
const temp = (prefix: string) => {
  const directory = mkdtempSync(path.join(os.tmpdir(), prefix));
  scratch.push(directory);
  return directory;
};
afterEach(() => {
  for (const directory of scratch.splice(0)) rmSync(directory, { recursive: true, force: true });
});

const copy = <T,>(value: T): T => JSON.parse(JSON.stringify(value));
const quiet = <T,>(action: () => T): T => {
  const write = process.stdout.write;
  process.stdout.write = (() => true) as never;
  try {
    return action();
  } finally {
    process.stdout.write = write;
  }
};

type CoverageMapJson = Record<string, Json>;
const loc = (startColumn: number, endColumn: number, line = 1) => ({ start: { line, column: startColumn }, end: { line, column: endColumn } });

/** A file whose statements have the given column ranges, one function and one branch. */
function file(name: string, ranges: number[][], hits: number[], extra: { fn?: number; branch?: number[] } = {}): Json {
  return {
    path: name,
    statementMap: Object.fromEntries(ranges.map(([a, b], i) => [String(i), loc(a, b)])),
    fnMap: { "0": { name: "f", decl: loc(0, 1), loc: loc(0, 9), line: 1 } },
    branchMap: { "0": { loc: loc(0, 9), type: "if", locations: [loc(0, 4), loc(5, 9)], line: 1 } },
    s: Object.fromEntries(hits.map((h, i) => [String(i), h])),
    f: { "0": extra.fn ?? 0 },
    b: { "0": extra.branch ?? [0, 0] },
  };
}

/** istanbul's own flat merge, blobs in blob-name order: what `vitest --merge-reports` does. */
function flatMerge(blobs: Record<string, CoverageMapJson>) {
  const map = libCoverage.createCoverageMap({});
  for (const name of Object.keys(blobs).sort()) map.merge(copy(blobs[name]));
  return map;
}

const seeded = (seed: number) => {
  let state = seed;
  const next = () => {
    state = (state * 1103515245 + 12345) & 0x7fffffff;
    return state / 0x7fffffff;
  };
  return { next, int: (n: number) => Math.floor(next() * n) };
};

// ---------------------------------------------------------------------------
// Pure: the per-file merge equals istanbul's flat merge for any record order.
// ---------------------------------------------------------------------------

describe("mergeFile equals istanbul's flat merge", () => {
  const POOL = [[0, 10], [1, 10], [0, 9], [2, 8], [3, 7], [2, 6], [4, 8], [5, 6], [1, 9]];

  /** Merges `blobs` (name -> one-file coverage) through the slice records, the records arriving in `order`. */
  function viaRecords(blobs: Record<string, CoverageMapJson>, order: string[]) {
    const shapes = new Map<string, unknown>();
    const records = order.map((name) => {
      const entry = Object.values(blobs[name])[0];
      const record = fileRecord(copy(entry));
      shapes.set(record.hash, record.shape);
      return { k: name, h: record.hash, s: record.s, f: record.f, b: record.b };
    });
    return mergeFile(libCoverage, "/f.js", shapes, records).toJSON();
  }

  test("the counterexample generator: 20000 seeded cases, random shapes, random record order", () => {
    const rng = seeded(12345);
    const shapes = Array.from({ length: 8 }, () => POOL.filter(() => rng.next() < 0.45).concat([[5, 5.5]]).slice(0, 5));
    let different = 0;
    for (let round = 0; round < 20000; round += 1) {
      const count = 2 + rng.int(6);
      const blobs: Record<string, CoverageMapJson> = {};
      const names = new Set<string>();
      while (names.size < count) names.add(`unit-batch-${1 + rng.int(12)}.json`);
      for (const name of names) {
        const ranges = shapes[rng.int(shapes.length)];
        const entry = file("/f.js", ranges, ranges.map(() => rng.int(3)), { fn: rng.int(3), branch: [rng.int(3), rng.int(3)] });
        blobs[name] = { "/f.js": entry };
      }
      const flat = flatMerge(blobs).toJSON();
      const order = [...names].sort(() => rng.next() - 0.5);
      const merged = viaRecords(blobs, order);
      // Compared as data (key order is irrelevant), the whole file entry.
      if (JSON.stringify(copy(merged)) !== JSON.stringify(copy(flat["/f.js"])) ) {
        expect(copy(merged), `round ${round}`).toEqual(copy(flat["/f.js"]));
        different += 1;
      }
    }
    expect(different).toBe(0);
  }, 120_000);

  test("CONTROL: merging same-shape blobs early (the refuted design) differs from the flat merge on that generator", () => {
    const rng = seeded(12345);
    const shapes = Array.from({ length: 8 }, () => POOL.filter(() => rng.next() < 0.45).concat([[5, 5.5]]).slice(0, 5));
    let differs = 0;
    for (let round = 0; round < 2000; round += 1) {
      const count = 2 + rng.int(6);
      const blobs: CoverageMapJson[] = Array.from({ length: count }, () => {
        const ranges = shapes[rng.int(shapes.length)];
        return { "/f.js": file("/f.js", ranges, ranges.map(() => rng.int(3))) };
      });
      const flat = libCoverage.createCoverageMap({});
      for (const blob of blobs) flat.merge(copy(blob));
      const groups = new Map<string, CoverageMapJson>();
      for (const blob of blobs) {
        const key = JSON.stringify((blob["/f.js"] as { statementMap: unknown }).statementMap);
        const known = groups.get(key);
        if (!known) groups.set(key, copy(blob));
        else for (const k of Object.keys((blob["/f.js"] as { s: object }).s)) ((known["/f.js"] as { s: Record<string, number> }).s[k] += (blob["/f.js"] as { s: Record<string, number> }).s[k]);
      }
      const grouped = libCoverage.createCoverageMap({});
      for (const group of groups.values()) grouped.merge(copy(group));
      if (JSON.stringify(copy(grouped.toJSON())) !== JSON.stringify(copy(flat.toJSON()))) differs += 1;
    }
    expect(differs).toBeGreaterThan(0);
  }, 60_000);

  test("same shape with two statements at one location: renumbered and collapsed exactly as a merge does", () => {
    const duplicate = (hits: number[]): CoverageMapJson => ({ "/f.js": file("/f.js", [[0, 5], [0, 5], [1, 4]], hits) });
    const blobs = { "unit-batch-1.json": duplicate([1, 2, 3]), "unit-batch-2.json": duplicate([4, 5, 6]) };
    const flat = flatMerge(blobs).toJSON();
    expect(Object.keys((flat["/f.js"] as { s: object }).s)).toHaveLength(2);
    expect(copy(viaRecords(blobs, Object.keys(blobs)))).toEqual(copy(flat["/f.js"]));
  });

  test("a file seen by one blob is that blob's coverage, unchanged", () => {
    const only = { "unit-batch-1.json": { "/f.js": file("/f.js", [[0, 5]], [3]) } };
    expect(copy(viaRecords(only, ["unit-batch-1.json"]))).toEqual(copy(flatMerge(only).toJSON()["/f.js"]));
  });
});

// ---------------------------------------------------------------------------
// Through the real slice writer and aggregator, for random partitions
// ---------------------------------------------------------------------------

/** Writes `blobs` into `partition` (one list of blob names per slice) and merges the slice maps. */
function throughSlices(blobs: Record<string, CoverageMapJson>, partition: string[][]) {
  const work = temp("coverage-exact-");
  const sliceCount = partition.length;
  const unitsBySlice = new Map<number, string[]>();
  partition.forEach((names, index) => {
    const slice = index + 1;
    const dir = path.join(work, `blobs-${slice}`);
    mkdirSync(dir, { recursive: true });
    for (const name of names) writeFileSync(path.join(dir, name), blobText(copy(blobs[name]) as Json));
    unitsBySlice.set(slice, [...names]);
    writeSliceMap({ mode: "unit", slice, sliceCount, blobDir: dir, expectedBlobs: names, mapDir: path.join(work, "maps", `coverage-maps-${slice}`), run: TEST_RUN });
    const empty = path.join(work, `empty-${slice}`);
    mkdirSync(empty);
    writeSliceMap({ mode: "sonar", slice, sliceCount, blobDir: empty, expectedBlobs: [], mapDir: path.join(work, "maps", `coverage-maps-${slice}`), run: TEST_RUN });
  });
  return quiet(() => mergeSliceMaps({ root: ROOT, mode: "unit", sliceCount, mapDir: path.join(work, "maps"), unitsBySlice, run: TEST_RUN }));
}

function reports(map: ReturnType<typeof flatMerge>) {
  const directory = temp("coverage-reports-");
  writeReports({ root: ROOT, coverageMap: map, reportsDir: directory, reporters: ["lcov", "json-summary"] });
  return [readFileSync(path.join(directory, "lcov.info"), "utf8"), readFileSync(path.join(directory, "coverage-summary.json"), "utf8")];
}

describe("slice maps equal istanbul's flat merge for any partition", () => {
  test("Codex's three-range case, (1,4,1) (2,5,0) (3,3,0), for every assignment of its blobs to two slices", () => {
    const rangeBlob = (start: number, end: number, hits: number): CoverageMapJson => ({
      "/r/a.ts": {
        path: "/r/a.ts",
        statementMap: { "0": { start: { line: start, column: 0 }, end: { line: end, column: 10 } } },
        fnMap: {},
        branchMap: {},
        s: { "0": hits },
        f: {},
        b: {},
      },
    });
    const blobs: Record<string, CoverageMapJson> = { "unit-batch-1.json": rangeBlob(1, 4, 1), "unit-batch-2.json": rangeBlob(2, 5, 0), "unit-batch-3.json": rangeBlob(3, 3, 0) };
    const names = Object.keys(blobs);
    const flat = flatMerge(blobs);
    const expected = reports(flat);
    let naiveDiffers = 0;
    for (let mask = 0; mask < 8; mask += 1) {
      const partition = [names.filter((_, i) => (mask >> i) % 2 === 0), names.filter((_, i) => (mask >> i) % 2 === 1)];
      const merged = throughSlices(blobs, partition);
      expect(copy(merged.toJSON()), `mask ${mask}`).toEqual(copy(flat.toJSON()));
      expect(reports(merged), `mask ${mask}`).toEqual(expected);
      // CONTROL: istanbul merged per slice and then across slices (the first design) diverges for some of them.
      const naive = libCoverage.createCoverageMap({});
      for (const group of partition) {
        const level = libCoverage.createCoverageMap({});
        for (const name of group) level.merge(copy(blobs[name]));
        naive.merge(copy(level.toJSON()) as never);
      }
      if (JSON.stringify(copy(naive.toJSON())) !== JSON.stringify(copy(flat.toJSON()))) naiveDiffers += 1;
    }
    expect(naiveDiffers).toBeGreaterThan(0);
  });

  test("150 seeded cases: random blobs over two files with mixed shapes, random partitions into 1-5 slices; JSON equal, and lcov and summary byte-equal", () => {
    const rng = seeded(99);
    const POOL = [[0, 10], [1, 10], [0, 9], [2, 8], [3, 7], [2, 6], [4, 8], [5, 6], [1, 9]];
    const shapes = Array.from({ length: 6 }, () => POOL.filter(() => rng.next() < 0.5).concat([[5, 5.5]]).slice(0, 5));
    for (let round = 0; round < 150; round += 1) {
      const count = 2 + rng.int(6);
      const blobs: Record<string, CoverageMapJson> = {};
      const names = new Set<string>();
      while (names.size < count) names.add(`unit-batch-${1 + rng.int(12)}.json`);
      for (const name of names) {
        const blob: CoverageMapJson = {};
        for (const target of ["/r/a.js", "/r/b.js"]) {
          if (rng.next() < 0.25 && Object.keys(blob).length === 0 && target === "/r/b.js") continue;
          if (rng.next() < 0.3 && target === "/r/b.js") continue;
          const ranges = shapes[rng.int(shapes.length)];
          blob[target] = file(target, ranges, ranges.map(() => rng.int(4)), { fn: rng.int(3), branch: [rng.int(3), rng.int(3)] });
        }
        if (Object.keys(blob).length === 0) blob["/r/a.js"] = file("/r/a.js", shapes[0], shapes[0].map(() => 1));
        blobs[name] = blob;
      }
      const sliceTotal = 1 + rng.int(5);
      const partition: string[][] = Array.from({ length: Math.max(sliceTotal, 2) }, () => []);
      for (const name of names) partition[rng.int(partition.length)].push(name);
      const flat = flatMerge(blobs);
      const merged = throughSlices(blobs, partition);
      expect(copy(merged.toJSON()), `round ${round}`).toEqual(copy(flat.toJSON()));
      if (round % 15 === 0) expect(reports(merged), `round ${round}`).toEqual(reports(flat));
    }
  }, 300_000);
});

// ---------------------------------------------------------------------------
// Safe integers
// ---------------------------------------------------------------------------

describe("a sum that is not a safe integer is refused", () => {
  const MAX = Number.MAX_SAFE_INTEGER;
  const one = (hits: number, ranges = [[0, 5]]): CoverageMapJson => ({ "/r/a.ts": file("/r/a.ts", ranges, ranges.map(() => hits)) });

  test("one shape: two blobs of 2^53 - 1 hits in different slices", () => {
    const blobs = { "unit-batch-1.json": one(MAX), "unit-batch-2.json": one(MAX) };
    expect(() => throughSlices(blobs, [["unit-batch-1.json"], ["unit-batch-2.json"]])).toThrow(/not a safe integer/);
  });

  test("several shapes: the replayed istanbul merge overflows", () => {
    const blobs = { "unit-batch-1.json": one(MAX), "unit-batch-2.json": one(1, [[0, 5], [1, 2]]), "unit-batch-3.json": one(MAX) };
    expect(() => throughSlices(blobs, [["unit-batch-1.json", "unit-batch-2.json"], ["unit-batch-3.json"]])).toThrow(/not a safe integer/);
  });

  test("a running sum that leaves the safe range and comes back is refused (9007199254740990, 3, -9007199254740990)", () => {
    const names = ["unit-batch-1.json", "unit-batch-2.json", "unit-batch-3.json"];
    const blobs: Record<string, CoverageMapJson> = { [names[0]]: one(9007199254740990), [names[1]]: one(3), [names[2]]: one(-9007199254740990) };
    expect(() => throughSlices(blobs, [[names[0]], [names[1], names[2]]])).toThrow(/running hit count is not a safe integer/);
    // The same hits where the shapes differ, so the aggregator replays istanbul's merge.
    const replay: Record<string, CoverageMapJson> = { [names[0]]: one(9007199254740990), [names[1]]: one(3, [[0, 5], [1, 2]]), [names[2]]: one(-9007199254740990) };
    expect(() => throughSlices(replay, [[names[0]], [names[1], names[2]]])).toThrow(/not a safe integer/);
  });

  test("CONTROL: the largest sum that still fits merges, and equals the flat merge", () => {
    const blobs = { "unit-batch-1.json": one(MAX - 5), "unit-batch-2.json": one(5) };
    const merged = throughSlices(blobs, [["unit-batch-1.json"], ["unit-batch-2.json"]]);
    expect(copy(merged.toJSON())).toEqual(copy(flatMerge(blobs).toJSON()));
  });

  test("consistent-shape data still merges to the plain sum", () => {
    const blobs = { "unit-batch-1.json": one(2), "unit-batch-2.json": one(3), "unit-batch-3.json": one(4) };
    const merged = throughSlices(blobs, [["unit-batch-3.json"], ["unit-batch-1.json", "unit-batch-2.json"]]);
    expect((merged.toJSON() as CoverageMapJson)["/r/a.ts"]).toMatchObject({ s: { "0": 9 } });
  });
});
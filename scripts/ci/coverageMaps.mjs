/**
 * SCRUM-1149: the aggregator's coverage merge, without a second Vitest run.
 *
 * Before, the aggregator downloaded every slice's raw blob reports (2.3 GB for 24
 * slices) and ran `vitest --merge-reports` over all of them in one process. Vitest's
 * own coverage merge (`BaseCoverageProvider.mergeReports`) is nothing more than
 * `createCoverageMap({})` merged with each blob's istanbul map, in the order
 * `readBlobs` lists the blob directory. This module reproduces that fold exactly
 * with the same library, in two steps:
 *
 *   slice (24 runners in parallel): decode this slice's own blobs and write, per
 *     file, its shapes and one hit-vector record per blob (no merging), as
 *     `<dir>/<mode>/slice-<n>.json`;
 *   aggregator: replay the merge per file in blob order (see "Why the merge is
 *     replayed per blob"), check the unit thresholds, write reports.
 *
 * The blob decode (138 s for 2.3 GB) was the cost, not the merge (22 s).
 *
 * Fail-closed: a missing, extra, unparseable, malformed, duplicated, foreign or
 * mismatched input throws; nothing here ever skips a bad input.
 */
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { mkdirSync, readFileSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import path from "node:path";
import { assertEnvironmentAccepted, assertTestFilesAccepted } from "./blobAcceptance.mjs";

export const SLICE_MAP_SCHEMA = 3;

/**
 * Istanbul is a dependency of `@vitest/coverage-v8`, which is a direct
 * dependency of the repository; pnpm does not hoist it to the root. Resolving it
 * from that package's real location uses exactly the versions the Vitest
 * coverage provider runs with, and adds no dependency of its own.
 */
export function loadIstanbul(root) {
  const provider = realpathSync(path.join(root, "node_modules", "@vitest", "coverage-v8", "package.json"));
  const require = createRequire(provider);
  return {
    libCoverage: require("istanbul-lib-coverage"),
    libReport: require("istanbul-lib-report"),
    reports: require("istanbul-reports"),
  };
}

/** The installed Vitest version: a blob written by another version is refused, as Vitest itself does. */
export function installedVitestVersion(root) {
  return JSON.parse(readFileSync(path.join(root, "node_modules", "vitest", "package.json"), "utf8")).version;
}

const isPlainObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
// A hit count is a safe integer (a sum past 2^53 rounds differently by grouping). It is NOT required to be non-negative: real v8 blobs contain
// negative branch counts (v8-to-istanbul range subtraction), and the merge must carry them as vitest does.
const isCount = (value) => Number.isSafeInteger(value);
const sameKeys = (a, b) => JSON.stringify(Object.keys(a).sort()) === JSON.stringify(Object.keys(b).sort());
const sha256 = (text) => createHash("sha256").update(text).digest("hex");

/**
 * The istanbul FileCoverage shape the merge and the reporters rely on: the seven
 * properties, `path` equal to its key, each map and its hit counts with the same
 * keys, numeric counts, branch hits as number arrays, and the locations the
 * merge keys on (`fnMap[i].loc`, `branchMap[i].locations[0]`).
 */
export function assertFileCoverage(entry, key, where) {
  const bad = (what) => {
    throw new Error(`${where}: coverage entry ${JSON.stringify(key)} is malformed (${what}).`);
  };
  if (!isPlainObject(entry)) bad("not an object");
  if (entry.path !== key) bad("path differs from its key");
  // Only these seven properties are carried into slice maps; another one (`bT`, `all`) would be dropped silently.
  // `meta` (v8-to-istanbul bookkeeping) is present in real blobs; no merge or report reads it.
  if (!Object.keys(entry).every((name) => ["b", "branchMap", "f", "fnMap", "meta", "path", "s", "statementMap"].includes(name))) bad("unexpected set of properties");
  for (const name of ["statementMap", "s", "fnMap", "f", "branchMap", "b"]) {
    if (!isPlainObject(entry[name])) bad(`${name} is not an object`);
  }
  if (!sameKeys(entry.statementMap, entry.s)) bad("statementMap and s disagree on keys");
  if (!sameKeys(entry.fnMap, entry.f)) bad("fnMap and f disagree on keys");
  if (!sameKeys(entry.branchMap, entry.b)) bad("branchMap and b disagree on keys");
  if (!Object.values(entry.s).every(isCount) || !Object.values(entry.f).every(isCount)) bad("a hit count is not a number");
  if (!Object.values(entry.b).every((hits) => Array.isArray(hits) && hits.every(isCount))) bad("a branch hit vector is not a number array");
  // One hit per branch location (true for all 2,550,740 branches of the 259 real blobs). A shorter vector would
  // read as covered by a merge that only adds what exists.
  const lengthOk = Object.entries(entry.branchMap).every(([id, branch]) => Array.isArray(branch?.locations) && entry.b[id].length === branch.locations.length);
  if (!lengthOk) bad("a branch hit vector does not have one hit per branch location");
  const isLoc = (loc) => isPlainObject(loc) && isPlainObject(loc.start) && isPlainObject(loc.end);
  if (!Object.values(entry.statementMap).every(isLoc)) bad("a statement has no location");
  if (!Object.values(entry.fnMap).every((fn) => isPlainObject(fn) && isLoc(fn.loc))) bad("a function has no location");
  if (!Object.values(entry.branchMap).every((branch) => isPlainObject(branch) && Array.isArray(branch.locations) && isLoc(branch.locations[0]))) {
    bad("a branch has no locations");
  }
}

/** A coverage map is a plain object of well-formed file entries keyed by path. */
export function assertCoverageMap(coverage, where) {
  if (!isPlainObject(coverage)) throw new Error(`${where}: the coverage is not an object.`);
  for (const [key, entry] of Object.entries(coverage)) assertFileCoverage(entry, key, where);
}

/**
 * Reads the coverage map out of one Vitest blob report, strictly (blobAcceptance.mjs
 * holds every rule for what `--merge-reports` itself reads, cited to its source).
 *
 * A blob is `flatted` JSON: a flat array whose first element is the report
 * `[version, files, errors, coverage, executionTime, environmentModules]`, where
 * every object, array and string inside a structure is replaced by the decimal
 * string of its index in the flat array, and numbers, booleans and null stay
 * inline. Refused: anything that is not exactly that report (six positions), a
 * reference that does not resolve anywhere in the reachable graph, another
 * Vitest version, a recorded unhandled error, a test file or environment record
 * `--merge-reports` would fail on, and any coverage entry that is not a
 * well-formed istanbul FileCoverage.
 *
 * @returns {{ coverage: Record<string, unknown>, testFiles: number, testFilePaths: string[] }}
 */
export function readBlobCoverage(text, { file, vitestVersion }) {
  const fail = (what) => {
    throw new Error(`${file}: ${what}.`);
  };
  let flat;
  try {
    flat = JSON.parse(text);
  } catch (error) {
    return fail(`not valid JSON (${error.message})`);
  }
  if (!Array.isArray(flat) || !Array.isArray(flat[0])) fail("not a Vitest blob report");
  const refIndex = (ref) => {
    if (typeof ref !== "string" || !/^\d+$/.test(ref) || Number(ref) >= flat.length) {
      fail(`dangling reference ${JSON.stringify(ref)}`);
    }
    return Number(ref);
  };

  // Every reference reachable from the report must resolve.
  const seen = new Set([0]);
  const queue = [0];
  while (queue.length > 0) {
    const raw = flat[queue.pop()];
    if (raw === null || typeof raw !== "object") continue;
    for (const child of Object.values(raw)) {
      if (typeof child === "string") {
        const index = refIndex(child);
        if (!seen.has(index)) {
          seen.add(index);
          queue.push(index);
        }
      } else if (child !== null && typeof child === "object") {
        fail("a nested structure where a reference was expected");
      }
    }
  }

  const report = flat[0];
  if (report.length < 6) fail(`the report has ${report.length} positions, expected 6`); // IDX:2073 destructures six and ignores any further one
  const [versionRef, filesRef, errorsRef, coverageRef, , environmentRef] = report; // position 4, the execution time, is read by nothing that merges coverage
  const version = flat[refIndex(versionRef)];
  if (version !== vitestVersion) fail(`written by Vitest ${String(version)}, installed is ${vitestVersion}`);
  if (!Array.isArray(flat[refIndex(filesRef)])) fail("the test file list is not an array");
  const errors = flat[refIndex(errorsRef)];
  if (!Array.isArray(errors)) fail("the error list is not an array");
  if (errors.length > 0) fail(`the process recorded ${errors.length} unhandled error(s)`);
  const memo = new Map();
  const resolve = (index) => {
    const raw = flat[index];
    if (raw === null || typeof raw !== "object") return raw;
    if (memo.has(index)) return memo.get(index);
    const decoded = Array.isArray(raw) ? new Array(raw.length) : {};
    memo.set(index, decoded);
    for (const key of Object.keys(raw)) {
      decoded[key] = typeof raw[key] === "string" ? resolve(refIndex(raw[key])) : raw[key];
    }
    return decoded;
  };
  assertEnvironmentAccepted(typeof environmentRef === "string" ? resolve(refIndex(environmentRef)) : environmentRef, fail);
  const testFilePaths = assertTestFilesAccepted(resolve(refIndex(filesRef)), fail);
  const coverage = resolve(refIndex(coverageRef));
  if (!isPlainObject(coverage)) fail("the blob holds no coverage map");
  assertCoverageMap(coverage, file);
  return { coverage, testFiles: testFilePaths.length, testFilePaths };
}

const compareKeys = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

const sliceMapPath = (dir, mode, slice) => path.join(dir, mode, `slice-${slice}.json`);

/**
 * Why the merge is replayed per blob (details and the measured counterexample:
 * docs/adr/2026-12-17-scrum1149-lcov-aggregate.md). istanbul's `FileCoverage.merge`
 * has no fixed base, so summing same-shape blobs early is not the same as merging
 * in blob order. A slice therefore keeps, per file, each distinct shape once
 * (keyed by hash) and one record per blob: `{ k: blob name, h: shape hash, s, f, b }`.
 * The aggregator orders a file's records by blob name, the order of `readBlobs`
 * (vitest 4.1.9, dist/chunks/index.UpGiHP7g.js:2067) over the old merged blob
 * directory, then sums (one shape) or replays istanbul's own merge (several).
 */
export function fileRecord(entry) {
  const shape = { statementMap: entry.statementMap, fnMap: entry.fnMap, branchMap: entry.branchMap };
  return {
    hash: sha256(JSON.stringify(shape)),
    shape,
    s: Object.keys(entry.statementMap).map((key) => entry.s[key]),
    f: Object.keys(entry.fnMap).map((key) => entry.f[key]),
    b: Object.keys(entry.branchMap).map((key) => entry.b[key].slice()),
  };
}

/** The bytes of a slice map: a one-line header (counts and hashes) around the per-file data. */
export function encodeSliceMap({ mode, slice, sliceCount, units, unitRecords, data }) {
  const dataJson = JSON.stringify(data);
  const fileCount = Object.keys(data).length;
  const records = Object.values(data).reduce((sum, file) => sum + file.blobs.length, 0);
  return (
    `{"schema":${SLICE_MAP_SCHEMA},"mode":${JSON.stringify(mode)},"slice":${slice},"sliceCount":${sliceCount},` +
    `"units":${JSON.stringify(units)},"unitRecords":${JSON.stringify(unitRecords)},"fileCount":${fileCount},` +
    `"records":${records},"sha256":"${sha256(dataJson)}","data":${dataJson}}`
  );
}

/**
 * The hash a unit record carries: over the unit's own records in path order, as the
 * aggregator reads them back, and over the sorted paths of the test files it ran
 * (so the recorded test-file count cannot be edited on its own).
 */
export const unitStreamHash = (stream, testFilePaths) => sha256(JSON.stringify({ testFilePaths, stream }));

/**
 * Slice side: decodes this slice's blobs for one mode and writes the per-file
 * shapes and per-blob hit vectors (no merging; see above). `expectedBlobs` is
 * the exact list of blobs this slice owns; the blob directory must hold those
 * and nothing else. Each unit is recorded with the number of test files it ran,
 * the number of coverage files it contributed and a hash of its records. A unit
 * that contributed no coverage file is refused: a process that ran tests must
 * measure files.
 */
export function writeSliceMap({ root, mode, slice, sliceCount, blobDir, expectedBlobs, mapDir }) {
  const vitestVersion = installedVitestVersion(root);
  let present = [];
  try {
    present = readdirSync(blobDir).sort();
  } catch {
    present = [];
  }
  const expected = [...expectedBlobs].sort();
  if (JSON.stringify(present) !== JSON.stringify(expected)) {
    throw new Error(
      `Slice ${slice}/${sliceCount} (${mode}) blob set differs from the plan. Expected: ${expected.join(", ") || "none"}. ` +
        `Found: ${present.join(", ") || "none"}.`,
    );
  }
  const files = new Map();
  const unitRecords = [];
  for (const name of expected) {
    const { coverage, testFiles, testFilePaths } = readBlobCoverage(readFileSync(path.join(blobDir, name), "utf8"), { file: name, vitestVersion });
    const paths = Object.keys(coverage).sort(compareKeys);
    if (paths.length === 0) {
      throw new Error(`${name}: the process ran ${testFiles} test file(s) and contributed no coverage file; refusing a silent empty unit.`);
    }
    // A unit that ran tests must have measured statements: one file entry with a non-empty statementMap.
    // Individual empty file entries are fine (649 in the real blobs; --merge-reports accepts them).
    if (testFiles < 1) throw new Error(`${name}: the process recorded no test file; refusing a unit that measured nothing it ran.`);
    if (!paths.some((file) => Object.keys(coverage[file].statementMap).length > 0)) {
      throw new Error(`${name}: no coverage file has any statement; refusing a unit whose coverage was cleared.`);
    }
    const stream = [];
    for (const file of paths) {
      const record = fileRecord(coverage[file]);
      const target = files.get(file) ?? { shapes: {}, blobs: [] };
      files.set(file, target);
      target.shapes[record.hash] ??= record.shape;
      target.blobs.push({ k: name, h: record.hash, s: record.s, f: record.f, b: record.b });
      stream.push([file, record.hash, record.s, record.f, record.b]);
    }
    unitRecords.push({ blob: name, testFiles, testFilePaths, coverageFiles: paths.length, sha256: unitStreamHash(stream, testFilePaths) });
  }
  const data = Object.fromEntries([...files.keys()].sort(compareKeys).map((file) => [file, files.get(file)]));
  const output = sliceMapPath(mapDir, mode, slice);
  mkdirSync(path.dirname(output), { recursive: true });
  writeFileSync(output, encodeSliceMap({ mode, slice, sliceCount, units: expected, unitRecords, data }));
  return { output, units: expected.length, files: files.size };
}
/** Every file and directory under `directory`, relative and `/`-separated; symlinks and other types are listed as such. */
function treeEntries(directory) {
  const entries = [];
  const walk = (current, prefix) => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        entries.push(`${relative}/`);
        walk(path.join(current, entry.name), relative);
      } else {
        entries.push(entry.isFile() ? relative : `${relative} (not a regular file)`);
      }
    }
  };
  walk(directory, "");
  return entries.sort();
}

/**
 * The downloaded artifacts must be exactly `coverage-maps-1` .. `coverage-maps-<n>`
 * (one directory per artifact, never flattened, so that no artifact can overwrite
 * another), each holding exactly `unit/slice-<k>.json` and `sonar/slice-<k>.json`.
 * Any other directory or file anywhere under the download root is refused.
 */
export function assertDownloadTree(mapDir, sliceCount) {
  let present = [];
  try {
    present = treeEntries(mapDir);
  } catch {
    present = [];
  }
  const expected = [];
  for (let slice = 1; slice <= sliceCount; slice += 1) {
    const base = `coverage-maps-${slice}`;
    expected.push(`${base}/`, `${base}/unit/`, `${base}/unit/slice-${slice}.json`, `${base}/sonar/`, `${base}/sonar/slice-${slice}.json`);
  }
  expected.sort();
  const missing = expected.filter((entry) => !present.includes(entry));
  const unexpected = present.filter((entry) => !expected.includes(entry));
  if (missing.length > 0 || unexpected.length > 0) {
    throw new Error(
      `Coverage slice maps are incomplete or polluted (expected ${expected.length} entries, found ${present.length}). ` +
        `Missing: ${missing.join(", ") || "none"}. Unexpected: ${unexpected.join(", ") || "none"}.`,
    );
  }
}

/** A FileCoverage for `file` from a shape and one record's hit vectors. */
function buildFile(libCoverage, file, shape, vectors) {
  const spread = (map, values) => Object.fromEntries(Object.keys(map).map((key, index) => [key, values[index]]));
  return libCoverage.createFileCoverage({
    path: file,
    statementMap: shape.statementMap,
    fnMap: shape.fnMap,
    branchMap: shape.branchMap,
    s: spread(shape.statementMap, vectors.s),
    f: spread(shape.fnMap, vectors.f),
    b: spread(shape.branchMap, vectors.b),
  });
}

/** Every hit of a merged file must be a safe integer: a sum past 2^53 would round differently by grouping. */
function assertSafeHits(fileCoverage, where) {
  const unsafe = [...Object.values(fileCoverage.s), ...Object.values(fileCoverage.f), ...Object.values(fileCoverage.b).flat()].some(
    (value) => !Number.isSafeInteger(value),
  );
  if (unsafe) throw new Error(`${where}: a merged hit count is not a safe integer; refusing a sum that rounds.`);
}

/**
 * One file, merged exactly as `vitest --merge-reports` merges its blobs: the
 * records in blob-name order, one shape -> element-wise sum (then the
 * renumbering a merge applies), several shapes -> istanbul's own merge replayed
 * blob by blob.
 */
export function mergeFile(libCoverage, file, shapes, records) {
  records.sort((a, b) => compareKeys(a.k, b.k));
  const sameShape = records.every((record) => record.h === records[0].h);
  if (!sameShape) {
    let acc = buildFile(libCoverage, file, shapes.get(records[0].h), records[0]);
    assertSafeHits(acc, file);
    for (const record of records.slice(1)) {
      acc.merge(buildFile(libCoverage, file, shapes.get(record.h), record));
      assertSafeHits(acc, file); // after every step: the first unsafe running value refuses
    }
    return acc;
  }
  const shape = shapes.get(records[0].h);
  const total = { s: [...records[0].s], f: [...records[0].f], b: records[0].b.map((vector) => [...vector]) };
  // Every running sum must be safe, not only the last: 2^53-2, 3, -(2^53-2) ends at 3 but rounded on the way.
  const add = (left, right) => {
    const sum = (left || 0) + (right || 0);
    if (!Number.isSafeInteger(sum)) throw new Error(`${file}: a running hit count is not a safe integer; refusing a sum that rounds.`);
    return sum;
  };
  for (const record of records.slice(1)) {
    total.s = total.s.map((value, index) => add(value, record.s[index]));
    total.f = total.f.map((value, index) => add(value, record.f[index]));
    total.b = total.b.map((vector, index) => vector.map((value, at) => add(value, record.b[index][at])));
  }
  const acc = buildFile(libCoverage, file, shape, total);
  if (records.length > 1) {
    // A merge renumbers the items and collapses items that share a location; adding zeros does just that.
    const zero = (vector) => vector.map(() => 0);
    acc.merge(buildFile(libCoverage, file, shape, { s: zero(total.s), f: zero(total.f), b: total.b.map(zero) }));
  }
  assertSafeHits(acc, file);
  return acc;
}

/** Validates one slice map against the plan and itself; returns its per-file data. */
function readSliceMap({ mapDir, mode, slice, sliceCount, expectedUnits, validatedShapes }) {
  const name = `coverage-maps-${slice}/${mode}/slice-${slice}.json`;
  let envelope;
  try {
    envelope = JSON.parse(readFileSync(path.join(mapDir, name), "utf8"));
  } catch (error) {
    throw new Error(`${name}: unreadable slice map (${error.message}).`);
  }
  const records = envelope?.unitRecords;
  const recordsOk =
    Array.isArray(records) &&
    JSON.stringify(records.map((record) => record?.blob)) === JSON.stringify(expectedUnits) &&
    records.every(
      (record) =>
        Array.isArray(record.testFilePaths) && record.testFilePaths.length >= 1 && record.testFilePaths.every((entry) => typeof entry === "string") &&
        record.testFiles === record.testFilePaths.length && Number.isInteger(record.coverageFiles) && record.coverageFiles >= 1 && /^[0-9a-f]{64}$/.test(record.sha256),
    );
  const header = [
    envelope?.schema === SLICE_MAP_SCHEMA,
    envelope?.mode === mode,
    envelope?.slice === slice,
    envelope?.sliceCount === sliceCount,
    JSON.stringify(envelope?.units) === JSON.stringify(expectedUnits),
    recordsOk,
    isPlainObject(envelope?.data),
  ];
  if (header.includes(false)) {
    throw new Error(
      `${name}: the slice map does not match the plan (schema, mode, slice, slice count, work units ` +
        `[expected ${expectedUnits.join(", ") || "none"}] and one well-formed record per unit must all agree).`,
    );
  }
  const data = envelope.data;
  const paths = Object.keys(data);
  const total = Object.values(data).reduce((sum, file) => sum + (Array.isArray(file?.blobs) ? file.blobs.length : 0), 0);
  if (envelope.fileCount !== paths.length || envelope.records !== total || sha256(JSON.stringify(data)) !== envelope.sha256) {
    throw new Error(
      `${name}: the slice map disagrees with its own header (header ${String(envelope.fileCount)} files and ${String(envelope.records)} records, ` +
        `map holds ${paths.length} and ${total}, or the content hash differs); the coverage is partial or altered.`,
    );
  }
  const streams = new Map(expectedUnits.map((blob) => [blob, []]));
  const measured = new Set(); // units with at least one file entry that has statements
  const bad = (file, what) => {
    throw new Error(`${name}: coverage entry ${JSON.stringify(file)} is malformed (${what}).`);
  };
  for (const file of paths) {
    const entry = data[file];
    if (!isPlainObject(entry) || !isPlainObject(entry.shapes) || !Array.isArray(entry.blobs) || entry.blobs.length === 0) bad(file, "no shapes or records");
    const sizes = new Map();
    for (const [hash, shape] of Object.entries(entry.shapes)) {
      if (!isPlainObject(shape) || sha256(JSON.stringify(shape)) !== hash) bad(file, "a shape does not match its hash");
      if (!validatedShapes.has(hash)) {
        const zero = (map) => Object.fromEntries(Object.keys(map ?? {}).map((key) => [key, 0]));
        assertFileCoverage(
          { path: file, ...shape, s: zero(shape.statementMap), f: zero(shape.fnMap), b: Object.fromEntries(Object.entries(shape.branchMap ?? {}).map(([key, branch]) => [key, new Array(Array.isArray(branch?.locations) ? branch.locations.length : 0).fill(0)])) },
          file,
          name,
        );
        validatedShapes.add(hash);
      }
      sizes.set(hash, [
        Object.keys(shape.statementMap).length,
        Object.keys(shape.fnMap).length,
        Object.values(shape.branchMap).map((branch) => branch.locations.length),
      ]);
    }
    for (const record of entry.blobs) {
      const size = sizes.get(record?.h);
      const stream = streams.get(record?.k);
      if (!size || !stream) bad(file, "a record names a shape or a unit that does not exist");
      const safe = (value) => Number.isSafeInteger(value);
      const vectorsOk =
        Array.isArray(record.s) && record.s.length === size[0] && record.s.every(safe) &&
        Array.isArray(record.f) && record.f.length === size[1] && record.f.every(safe) &&
        Array.isArray(record.b) && record.b.length === size[2].length && record.b.every((vector, index) => Array.isArray(vector) && vector.length === size[2][index] && vector.every(safe));
      if (!vectorsOk) bad(file, "a hit vector does not fit its shape (one hit per location) or holds a value that is not a safe integer");
      stream.push([file, record.h, record.s, record.f, record.b]);
      if (size[0] > 0) measured.add(record.k);
    }
  }
  for (const record of records) {
    if (!measured.has(record.blob)) {
      throw new Error(`${name}: unit ${record.blob} has no file entry with any statement; the unit was emptied.`);
    }
    const stream = streams.get(record.blob);
    if (stream.length !== record.coverageFiles || unitStreamHash(stream, record.testFilePaths) !== record.sha256) {
      throw new Error(
        `${name}: unit ${record.blob} disagrees with its own record (${stream.length} files read, ${record.coverageFiles} recorded, or the hash differs); the coverage is partial or altered.`,
      );
    }
  }
  return data;
}

/**
 * Aggregator side: refuses anything but the exact download tree, then each slice
 * map must declare the schema, mode, its own slice number, the slice count and
 * exactly the units the plan assigns to that slice, agree with its own header
 * (file count, record count, content hash) and with every unit record (number of
 * files and hash of that unit's records), hold shapes that match their hashes,
 * and hold hit vectors that fit their shapes. Then each file is merged in
 * `vitest --merge-reports` order (see the note above).
 *
 * @param {{ root: string, mode: string, sliceCount: number, mapDir: string, unitsBySlice: Map<number, string[]> }} options
 */
export function mergeSliceMaps({ root, mode, sliceCount, mapDir, unitsBySlice }) {
  const { libCoverage } = loadIstanbul(root);
  assertDownloadTree(mapDir, sliceCount);
  const perFile = new Map();
  const seenUnits = new Set();
  const validatedShapes = new Set();
  let unitCount = 0;
  for (let slice = 1; slice <= sliceCount; slice += 1) {
    const expectedUnits = [...(unitsBySlice.get(slice) ?? [])].sort();
    const data = readSliceMap({ mapDir, mode, slice, sliceCount, expectedUnits, validatedShapes });
    for (const unit of expectedUnits) {
      if (seenUnits.has(unit)) throw new Error(`Work unit ${unit} is owned by more than one slice; its blobs would overwrite each other.`);
      seenUnits.add(unit);
    }
    for (const [file, entry] of Object.entries(data)) {
      const target = perFile.get(file) ?? { shapes: new Map(), records: [] };
      perFile.set(file, target);
      for (const [hash, shape] of Object.entries(entry.shapes)) if (!target.shapes.has(hash)) target.shapes.set(hash, shape);
      target.records.push(...entry.blobs);
    }
    unitCount += expectedUnits.length;
  }
  const merged = libCoverage.createCoverageMap({});
  for (const file of [...perFile.keys()].sort(compareKeys)) {
    const target = perFile.get(file);
    merged.addFileCoverage(mergeFile(libCoverage, file, target.shapes, target.records));
  }
  process.stdout.write(`Coverage slice maps complete for ${mode} merge: ${sliceCount} slices, ${unitCount} work units.\n`);
  return merged;
}
/**
 * The repository's coverage thresholds, read from vitest.config.ts so the
 * numbers have one home. The block may hold ONLY the four numeric globals
 * (lines, functions, branches, statements), each once: `100`, `perFile`,
 * `autoUpdate`, glob entries, nested objects or anything else change what
 * Vitest enforces and this check does not implement, so they throw. A gate that
 * cannot read its limits exactly must not pass.
 */
export function readThresholds(configPath) {
  const source = readFileSync(configPath, "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/[^\n]*/g, "$1");
  const starts = [...source.matchAll(/\bthresholds\s*:\s*\{/g)];
  if (starts.length === 0) throw new Error(`${configPath}: no coverage thresholds block found.`);
  if (starts.length > 1) throw new Error(`${configPath}: more than one thresholds block; refusing to guess which applies.`);
  const open = starts[0].index + starts[0][0].length;
  const close = source.indexOf("}", open);
  if (close === -1) throw new Error(`${configPath}: the thresholds block is not closed.`);
  // A nested entry (glob thresholds) ends the block early at its own brace; its remains fail the entry check below.
  const inner = source.slice(open, close);
  const thresholds = {};
  for (const item of inner.split(",").map((part) => part.trim()).filter(Boolean)) {
    const match = /^["']?([\w-]+)["']?\s*:\s*(-?\d+(?:\.\d+)?)$/.exec(item);
    const key = match?.[1];
    if (!match || !["lines", "functions", "branches", "statements"].includes(key)) {
      throw new Error(`${configPath}: unsupported threshold entry ${JSON.stringify(item)}; only numeric lines, functions, branches and statements are supported.`);
    }
    if (key in thresholds) throw new Error(`${configPath}: threshold "${key}" is given twice.`);
    thresholds[key] = Number(match[2]);
  }
  for (const key of ["lines", "functions", "branches", "statements"]) {
    if (!(key in thresholds)) throw new Error(`${configPath}: coverage threshold "${key}" is missing or not a number.`);
  }
  return thresholds;
}

/**
 * Vitest's global threshold check: a positive threshold is a minimum percentage,
 * a negative one a maximum count of uncovered items. Returns the failure lines.
 */
export function checkThresholds(coverageMap, thresholds) {
  const summary = coverageMap.getCoverageSummary();
  const failures = [];
  for (const key of ["lines", "functions", "branches", "statements"]) {
    const threshold = thresholds[key];
    if (threshold === undefined) continue;
    const data = summary.data[key];
    if (threshold >= 0) {
      if (data.pct < threshold) {
        failures.push(`ERROR: Coverage for ${key} (${data.pct}%) does not meet global threshold (${threshold}%)`);
      }
    } else if (data.total - data.covered > -threshold) {
      failures.push(`ERROR: Uncovered ${key} (${data.total - data.covered}) exceed global threshold (${-threshold})`);
    }
  }
  return failures;
}

/** Vitest's default watermarks, which the repository configuration does not override. */
const WATERMARKS = {
  statements: [50, 80],
  functions: [50, 80],
  branches: [50, 80],
  lines: [50, 80],
};

/** Writes the named istanbul reports for the merged map, as Vitest's `generateReports` does. */
export function writeReports({ root, projectRoot = root, coverageMap, reportsDir, reporters }) {
  const { libReport, reports } = loadIstanbul(root);
  const context = libReport.createContext({ dir: reportsDir, coverageMap, watermarks: WATERMARKS });
  for (const reporter of reporters) {
    reports.create(reporter, { skipFull: false, projectRoot }).execute(context);
  }
}

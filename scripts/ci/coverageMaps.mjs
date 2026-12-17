/**
 * SCRUM-1149: the aggregator's coverage merge, without a second Vitest run.
 *
 * Before, the aggregator downloaded every slice's raw blob reports (2.3 GB for 24
 * slices) and ran `vitest --merge-reports` over all of them in one process: it
 * parsed every blob with a general-purpose serializer, replayed every test task
 * through the reporters and only then merged the coverage. Vitest's own coverage
 * merge (`BaseCoverageProvider.mergeReports`) is nothing more than
 *
 *     const map = libCoverage.createCoverageMap({});
 *     for (const coverage of coverages) map.merge(coverage);
 *
 * where `coverage` is the istanbul map each process wrote into its blob. This
 * module does that same merge with the same library, in two steps:
 *
 *   slice (24 runners in parallel): decode this slice's own blobs, merge them
 *     into ONE istanbul map and write it as `<dir>/<mode>/slice-<n>.json`;
 *   aggregator: merge the slice maps, check the unit thresholds, write reports.
 *
 * Istanbul's merge adds hit counts per statement, function and branch. It sizes
 * a summed branch vector from its LEFT operand, so on branch vectors of
 * different lengths a two-level merge could differ from a flat one; `mergeInto`
 * pads both operands to the longer vector first (and warns), which makes the
 * result independent of grouping and order. For data whose shapes agree, which is
 * all real data so far, the output is identical to `--merge-reports`.
 *
 * Fail-closed: a missing, extra, unparseable, malformed, duplicated, foreign or
 * mismatched input throws; nothing here ever skips a bad input.
 */
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { mkdirSync, readFileSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import path from "node:path";

export const SLICE_MAP_SCHEMA = 2;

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
// A hit count is a finite number. It is NOT required to be non-negative: real v8 blobs contain
// negative branch counts (v8-to-istanbul range subtraction), and the merge must carry them as vitest does.
const isCount = (value) => typeof value === "number" && Number.isFinite(value);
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
  for (const name of ["statementMap", "s", "fnMap", "f", "branchMap", "b"]) {
    if (!isPlainObject(entry[name])) bad(`${name} is not an object`);
  }
  if (!sameKeys(entry.statementMap, entry.s)) bad("statementMap and s disagree on keys");
  if (!sameKeys(entry.fnMap, entry.f)) bad("fnMap and f disagree on keys");
  if (!sameKeys(entry.branchMap, entry.b)) bad("branchMap and b disagree on keys");
  if (!Object.values(entry.s).every(isCount) || !Object.values(entry.f).every(isCount)) bad("a hit count is not a number");
  if (!Object.values(entry.b).every((hits) => Array.isArray(hits) && hits.every(isCount))) bad("a branch hit vector is not a number array");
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
 * Reads the coverage map out of one Vitest blob report, strictly.
 *
 * A blob is `flatted` JSON: a flat array whose first element is the report
 * `[version, files, errors, coverage, executionTime, environmentModules]`, where
 * every object, array and string inside a structure is replaced by the decimal
 * string of its index in the flat array, and numbers, booleans and null stay
 * inline. Refused: anything that is not exactly that report (six positions of
 * the right types), a reference that does not resolve ANYWHERE in the reachable
 * graph (the cyclic task graph is walked for references only, never decoded),
 * another Vitest version, a process that recorded an unhandled error, and any
 * coverage entry that is not a well-formed istanbul FileCoverage.
 *
 * @returns {{ coverage: Record<string, unknown>, testFiles: number }}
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
  if (report.length !== 6) fail(`the report has ${report.length} positions, expected 6`);
  const [versionRef, filesRef, errorsRef, coverageRef, executionTime, environmentRef] = report;
  if (typeof executionTime !== "number" || !Number.isFinite(executionTime)) fail("the execution time is not a number");
  const version = flat[refIndex(versionRef)];
  if (version !== vitestVersion) fail(`written by Vitest ${String(version)}, installed is ${vitestVersion}`);
  const files = flat[refIndex(filesRef)];
  if (!Array.isArray(files)) fail("the test file list is not an array");
  const errors = flat[refIndex(errorsRef)];
  if (!Array.isArray(errors)) fail("the error list is not an array");
  if (errors.length > 0) fail(`the process recorded ${errors.length} unhandled error(s)`);
  if (!isPlainObject(flat[refIndex(environmentRef)])) fail("the environment modules are not an object");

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
  const coverage = resolve(refIndex(coverageRef));
  if (!isPlainObject(coverage)) fail("the blob holds no coverage map");
  assertCoverageMap(coverage, file);
  return { coverage, testFiles: files.length };
}

/**
 * `istanbul-lib-coverage` sums a branch's hit vector over the LEFT operand's
 * length, so merging [0,0] with [0] then [0,1] gives [0,1] but merging the same
 * data in two levels gives [0,0]. Pad both operands of a shared branch to the
 * longer vector (missing entries are 0) before the istanbul merge, at every
 * level; the sum is then independent of grouping and order. Shapes that differ
 * are reported as a `::warning`: they mean inconsistent instrumentation.
 */
/**
 * @param {any} coverageMap an istanbul CoverageMap
 * @param {any} other plain `{ path: fileCoverageData }`
 * @param {(line: string) => unknown} [onWarning]
 */
export function mergeInto(coverageMap, other, onWarning = (line) => process.stdout.write(`${line}\n`)) {
  const branchKey = (branch) => {
    const { start, end } = branch.locations[0];
    return `${start.line}|${start.column}|${end.line}|${end.column}`;
  };
  for (const [file, incoming] of Object.entries(other)) {
    const existing = coverageMap.data[file]?.data;
    if (!existing) continue;
    const known = new Map(Object.entries(existing.branchMap).map(([id, branch]) => [branchKey(branch), id]));
    let mismatched = false;
    for (const [id, branch] of Object.entries(incoming.branchMap)) {
      const existingId = known.get(branchKey(branch));
      if (existingId === undefined) continue;
      const left = existing.b[existingId];
      const right = incoming.b[id];
      if (left.length === right.length) continue;
      mismatched = true;
      // Only the left operand needs padding: istanbul reads a missing right entry as 0.
      const length = Math.max(left.length, right.length);
      while (left.length < length) left.push(0);
    }
    if (mismatched) {
      onWarning(`::warning::branch hit vectors of different lengths were merged element-wise for ${file}; the instrumentation of that file is inconsistent across slices.`);
    }
  }
  coverageMap.merge(other);
}

const sliceMapPath = (dir, mode, slice) => path.join(dir, mode, `slice-${slice}.json`);

/**
 * Slice side: merges this slice's blobs for one mode into one istanbul map and
 * writes it. `expectedBlobs` is the exact list of blobs this slice owns; the
 * blob directory must hold those and nothing else. Each unit is recorded with
 * the number of test files it ran, the number of coverage files it contributed
 * and a hash of its decoded coverage. A unit that contributed no coverage file
 * is recorded as such and refused: a process that ran tests must measure files.
 */
export function writeSliceMap({ root, mode, slice, sliceCount, blobDir, expectedBlobs, mapDir }) {
  const { libCoverage } = loadIstanbul(root);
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
  const merged = libCoverage.createCoverageMap({});
  const unitRecords = [];
  for (const name of expected) {
    const { coverage, testFiles } = readBlobCoverage(readFileSync(path.join(blobDir, name), "utf8"), { file: name, vitestVersion });
    const coverageFiles = Object.keys(coverage).length;
    unitRecords.push({ blob: name, testFiles, coverageFiles, sha256: sha256(JSON.stringify(coverage)) });
    if (coverageFiles === 0) {
      throw new Error(`${name}: the process ran ${testFiles} test file(s) and contributed no coverage file; refusing a silent empty unit.`);
    }
    mergeInto(merged, coverage);
  }
  const coverageJson = JSON.stringify(merged);
  const files = merged.files().length;
  const output = sliceMapPath(mapDir, mode, slice);
  mkdirSync(path.dirname(output), { recursive: true });
  writeFileSync(
    output,
    `{"schema":${SLICE_MAP_SCHEMA},"mode":${JSON.stringify(mode)},"slice":${slice},"sliceCount":${sliceCount},` +
      `"units":${JSON.stringify(expected)},"unitRecords":${JSON.stringify(unitRecords)},"files":${files},` +
      `"sha256":"${sha256(coverageJson)}","coverage":${coverageJson}}`,
  );
  return { output, units: expected.length, files };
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

/**
 * Aggregator side: refuses anything but the exact download tree, then each slice
 * map must declare the schema, mode, its own slice number, the slice count and
 * exactly the units the plan assigns to that slice; carry one well-formed record
 * per unit; and agree with its own header: file count, content hash, and at
 * least as many files as any one unit contributed (so a header kept over an
 * emptied coverage fails). Then the maps are merged in slice order.
 *
 * @param {{ root: string, mode: string, sliceCount: number, mapDir: string, unitsBySlice: Map<number, string[]> }} options
 */
export function mergeSliceMaps({ root, mode, sliceCount, mapDir, unitsBySlice }) {
  const { libCoverage } = loadIstanbul(root);
  assertDownloadTree(mapDir, sliceCount);
  const merged = libCoverage.createCoverageMap({});
  let unitCount = 0;
  for (let slice = 1; slice <= sliceCount; slice += 1) {
    const name = `coverage-maps-${slice}/${mode}/slice-${slice}.json`;
    let envelope;
    try {
      envelope = JSON.parse(readFileSync(path.join(mapDir, name), "utf8"));
    } catch (error) {
      throw new Error(`${name}: unreadable slice map (${error.message}).`);
    }
    const expectedUnits = [...(unitsBySlice.get(slice) ?? [])].sort();
    const coverage = envelope?.coverage;
    const records = envelope?.unitRecords;
    const recordsOk =
      Array.isArray(records) &&
      JSON.stringify(records.map((record) => record?.blob)) === JSON.stringify(expectedUnits) &&
      records.every(
        (record) =>
          Number.isInteger(record.testFiles) && record.testFiles >= 0 && Number.isInteger(record.coverageFiles) && record.coverageFiles >= 1 && /^[0-9a-f]{64}$/.test(record.sha256),
      );
    const header = [
      envelope?.schema === SLICE_MAP_SCHEMA,
      envelope?.mode === mode,
      envelope?.slice === slice,
      envelope?.sliceCount === sliceCount,
      JSON.stringify(envelope?.units) === JSON.stringify(expectedUnits),
      recordsOk,
      isPlainObject(coverage),
    ];
    if (header.includes(false)) {
      throw new Error(
        `${name}: the slice map does not match the plan (schema, mode, slice, slice count, work units ` +
          `[expected ${expectedUnits.join(", ") || "none"}] and one well-formed record per unit must all agree).`,
      );
    }
    const files = Object.keys(coverage).length;
    const contributed = Math.max(0, ...records.map((record) => record.coverageFiles));
    if (envelope.files !== files || files < contributed || sha256(JSON.stringify(coverage)) !== envelope.sha256) {
      throw new Error(
        `${name}: the slice map disagrees with its own header (header ${String(envelope.files)} files, map holds ${files}, ` +
          `a unit contributed ${contributed}, or the content hash differs); the coverage is partial or altered.`,
      );
    }
    assertCoverageMap(coverage, name);
    mergeInto(merged, coverage);
    unitCount += expectedUnits.length;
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

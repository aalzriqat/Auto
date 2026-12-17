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
 * Istanbul's merge adds hit counts per statement, function and branch, so
 * merging in two levels equals merging flat. The equivalence on real data is
 * recorded in docs/adr/2026-12-17-scrum1149-lcov-aggregate.md.
 *
 * Fail-closed: a missing, extra, unparseable, duplicated or foreign slice map
 * throws; nothing here ever skips a bad input.
 */
import { createRequire } from "node:module";
import { mkdirSync, readFileSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import path from "node:path";

export const SLICE_MAP_SCHEMA = 1;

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

/**
 * Reads the coverage map out of one Vitest blob report.
 *
 * A blob is `flatted` JSON: a flat array whose first element is the report
 * `[version, files, errors, coverage, executionTime, environmentModules]`, where
 * every object, array and string is replaced by the decimal string of its index
 * in the flat array, and numbers, booleans and null stay inline. Only the
 * coverage branch is decoded (the test-task graph is cyclic and large, and
 * nothing downstream reads it). A reference outside the array, or a blob of
 * another Vitest version, or one that recorded an unhandled error, throws.
 */
export function readBlobCoverage(text, { file, vitestVersion }) {
  let flat;
  try {
    flat = JSON.parse(text);
  } catch (error) {
    throw new Error(`${file}: not valid JSON (${error.message}).`);
  }
  if (!Array.isArray(flat) || !Array.isArray(flat[0]) || flat[0].length < 4) {
    throw new Error(`${file}: not a Vitest blob report.`);
  }
  const memo = new Map();
  const resolve = (ref) => {
    if (typeof ref !== "string" || !/^\d+$/.test(ref) || Number(ref) >= flat.length) {
      throw new Error(`${file}: dangling reference ${JSON.stringify(ref)}.`);
    }
    const index = Number(ref);
    const raw = flat[index];
    if (raw === null || typeof raw !== "object") return raw;
    if (memo.has(index)) return memo.get(index);
    const decoded = Array.isArray(raw) ? new Array(raw.length) : {};
    memo.set(index, decoded);
    for (const key of Object.keys(raw)) {
      decoded[key] = typeof raw[key] === "string" ? resolve(raw[key]) : raw[key];
    }
    return decoded;
  };
  const [versionRef, , errorsRef, coverageRef] = flat[0];
  const version = resolve(versionRef);
  if (version !== vitestVersion) {
    throw new Error(`${file}: written by Vitest ${String(version)}, installed is ${vitestVersion}.`);
  }
  const errors = resolve(errorsRef);
  if (!Array.isArray(errors) || errors.length > 0) {
    throw new Error(`${file}: the process recorded ${Array.isArray(errors) ? errors.length : "unreadable"} unhandled error(s).`);
  }
  const coverage = typeof coverageRef === "string" ? resolve(coverageRef) : coverageRef;
  if (coverage === null || typeof coverage !== "object" || Array.isArray(coverage)) {
    throw new Error(`${file}: the blob holds no coverage map.`);
  }
  return coverage;
}

const sliceMapPath = (dir, mode, slice) => path.join(dir, mode, `slice-${slice}.json`);

/**
 * Slice side: merges this slice's blobs for one mode into one istanbul map and
 * writes it. `expectedBlobs` is the exact list of blobs this slice owns; the
 * blob directory must hold those and nothing else.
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
  for (const name of expected) {
    const file = path.join(blobDir, name);
    merged.merge(readBlobCoverage(readFileSync(file, "utf8"), { file: name, vitestVersion }));
  }
  const output = sliceMapPath(mapDir, mode, slice);
  mkdirSync(path.dirname(output), { recursive: true });
  writeFileSync(
    output,
    JSON.stringify({
      schema: SLICE_MAP_SCHEMA,
      mode,
      slice,
      sliceCount,
      units: expected,
      files: merged.files().length,
      coverage: merged,
    }),
  );
  return { output, units: expected.length, files: merged.files().length };
}

/**
 * Aggregator side: refuses anything but exactly `slice-1.json` .. `slice-<n>.json`
 * for this mode, each one declaring the mode, its own slice number, the slice
 * count and exactly the units the plan assigns to that slice, then merges them in
 * slice order.
 *
 * @param {{ root: string, mode: string, sliceCount: number, mapDir: string, unitsBySlice: Map<number, string[]> }} options
 */
export function mergeSliceMaps({ root, mode, sliceCount, mapDir, unitsBySlice }) {
  const { libCoverage } = loadIstanbul(root);
  const directory = path.join(mapDir, mode);
  let present = [];
  try {
    present = readdirSync(directory).sort();
  } catch {
    present = [];
  }
  const expectedNames = Array.from({ length: sliceCount }, (_, index) => `slice-${index + 1}.json`);
  const missing = expectedNames.filter((name) => !present.includes(name));
  const unexpected = present.filter((name) => !expectedNames.includes(name));
  if (missing.length > 0 || unexpected.length > 0) {
    throw new Error(
      `Coverage slice maps are incomplete for ${mode} merge (expected ${expectedNames.length}, found ${present.length}). ` +
        `Missing: ${missing.join(", ") || "none"}. Unexpected: ${unexpected.join(", ") || "none"}.`,
    );
  }
  const merged = libCoverage.createCoverageMap({});
  let unitCount = 0;
  for (let slice = 1; slice <= sliceCount; slice += 1) {
    const name = `slice-${slice}.json`;
    let envelope;
    try {
      envelope = JSON.parse(readFileSync(path.join(directory, name), "utf8"));
    } catch (error) {
      throw new Error(`${mode}/${name}: unreadable slice map (${error.message}).`);
    }
    const expectedUnits = [...(unitsBySlice.get(slice) ?? [])].sort();
    const coverage = envelope?.coverage;
    const header = [
      envelope?.schema === SLICE_MAP_SCHEMA,
      envelope?.mode === mode,
      envelope?.slice === slice,
      envelope?.sliceCount === sliceCount,
      JSON.stringify(envelope?.units) === JSON.stringify(expectedUnits),
      coverage !== null && typeof coverage === "object" && !Array.isArray(coverage),
      envelope?.files === Object.keys(coverage ?? {}).length,
    ];
    if (header.includes(false)) {
      throw new Error(
        `${mode}/${name}: the slice map does not match the plan (schema, mode, slice, slice count, work units ` +
          `[expected ${expectedUnits.join(", ") || "none"}] and file count must all agree).`,
      );
    }
    merged.merge(coverage);
    unitCount += expectedUnits.length;
  }
  process.stdout.write(`Coverage slice maps complete for ${mode} merge: ${sliceCount} slices, ${unitCount} work units.\n`);
  return merged;
}

/**
 * The repository's coverage thresholds, read from vitest.config.ts so the
 * numbers have one home. Unparseable thresholds throw: a gate that cannot read
 * its limits must not pass.
 */
export function readThresholds(configPath) {
  const source = readFileSync(configPath, "utf8");
  const block = /thresholds:\s*\{([^{}]*)\}/.exec(source);
  if (!block) throw new Error(`${configPath}: no coverage thresholds block found.`);
  const thresholds = {};
  for (const key of ["lines", "functions", "branches", "statements"]) {
    const match = new RegExp(`\\b${key}:\\s*(-?\\d+(?:\\.\\d+)?)`).exec(block[1]);
    if (!match) throw new Error(`${configPath}: coverage threshold "${key}" is missing or not a number.`);
    thresholds[key] = Number(match[1]);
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

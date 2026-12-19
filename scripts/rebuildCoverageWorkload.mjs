// SCRUM-752: rebuild scripts/coverageWorkload.json from measured timings.
//
//   gh run download <tests-run-id> --pattern 'coverage-timings-*' --dir <dir>
//   node scripts/rebuildCoverageWorkload.mjs <dir> [<dir> ...] [--median-of-runs | --median-processes] [--write]
//
// With --median-of-runs each <dir> is one CI run, fitted on its own, and a file
// costs the median of its per-run costs (SCRUM-1010). Without it every line of
// every directory is pooled into one fit. With --median-processes (SCRUM-1149)
// the directories are still pooled into one fit, but a process that several runs
// measured (same mode, same files) is one equation at the median of its wall
// times: robust to a slow runner like the median, yet batches that differ between
// runs still tell the fit which file of a shared batch is the heavy one, which a
// per-run fit cannot.
//
// Each slice of the Tests workflow uploads one JSON line per Vitest process
// (`coverage-timings-N/slice-N.jsonl`: mode, unit, files, wallSeconds). A line
// holds the wall time of a whole batch, not of each file, so the per-file cost
// is the non-negative solution of
//     wallSeconds(batch) - processSeconds(mode) ~= sum of the cost of its files
// over every line of every run given. Unit and Sonar batches group the same
// files differently and the single-file batches measure a file exactly, which
// is what pins down the files that dominate a batch. The solve is the
// multiplicative (EM) update for non-negative least squares, started from an
// even split of each batch, so it is deterministic and never goes negative.
//
// Only the scheduling inputs change: `defaultFileSeconds` and `files`. The
// runner still runs every file exactly once per mode whatever these numbers
// say, and `isolateAtSeconds`, `processSeconds` and every coverage threshold
// are carried over untouched. Wall times were taken with two batches
// overlapping on one runner, so they include that contention; the planner only
// needs the costs to be comparable with each other.
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// A file cheaper than this is left to `defaultFileSeconds`, which keeps the
// committed model short and diffable.
const LISTED_AT_SECONDS = 8;
const ITERATIONS = 400;

export function parseTimingLines(text) {
  return text
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line) => JSON.parse(line))
    .filter((row) => (row.mode === "unit" || row.mode === "sonar") && Array.isArray(row.files) && row.status === 0);
}

// rows: parsed timing lines, any number of runs. Returns file -> seconds.
export function fitFileSeconds(rows, processSeconds) {
  const equations = rows
    .map((row) => ({
      files: [...new Set(row.files)],
      seconds: Math.max(0, Number(row.wallSeconds) - processSeconds[row.mode]),
    }))
    .filter((equation) => equation.files.length > 0 && Number.isFinite(equation.seconds));
  const memberOf = new Map();
  equations.forEach((equation, index) => {
    for (const file of equation.files) memberOf.set(file, [...(memberOf.get(file) ?? []), index]);
  });
  const cost = new Map();
  for (const [file, indexes] of memberOf) {
    const shares = indexes.map((i) => equations[i].seconds / equations[i].files.length);
    cost.set(file, shares.reduce((a, b) => a + b, 0) / shares.length);
  }
  for (let step = 0; step < ITERATIONS; step += 1) {
    const predicted = equations.map((equation) => equation.files.reduce((sum, file) => sum + cost.get(file), 0));
    for (const [file, indexes] of memberOf) {
      const measured = indexes.reduce((sum, i) => sum + equations[i].seconds, 0);
      const modelled = indexes.reduce((sum, i) => sum + predicted[i], 0);
      if (modelled > 0) cost.set(file, (cost.get(file) * measured) / modelled);
    }
  }
  return cost;
}

// runs: one array of timing lines per CI run. Each run is fitted on its own and
// a file's cost is the median of its per-run costs (the mean of the middle two
// for an even count), so one noisy runner cannot drag a file's cost the way it
// does when every line is pooled into a single fit.
//
// A run that ran a file in a process of its own measured it exactly; a run that
// only saw it inside a shared batch split the batch's time evenly between its
// files. Plans change which files are isolated (a heavy suite hidden in an 8-file
// batch is isolated once the model names it), so when any run measured a file
// alone only those runs vote (SCRUM-1010, PR 900: 110 s modelled, 650 s real).
// Returns file -> seconds.
export function fitMedianFileSeconds(runs, processSeconds) {
  const perFile = new Map();
  for (const rows of runs) {
    const alone = new Set(rows.filter((row) => row.files.length === 1).map((row) => row.files[0]));
    for (const [file, seconds] of fitFileSeconds(rows, processSeconds)) {
      const votes = perFile.get(file) ?? { measured: [], shared: [] };
      votes[alone.has(file) ? "measured" : "shared"].push(seconds);
      perFile.set(file, votes);
    }
  }
  const cost = new Map();
  for (const [file, { measured, shared }] of perFile) {
    cost.set(file, median(measured.length > 0 ? measured : shared));
  }
  return cost;
}

// rows: parsed timing lines of any number of runs. A process measured more than
// once (same mode, same set of files) becomes one row at the median of its wall
// times (the mean of the middle two for an even count); the rest are unchanged.
// Order follows each process's first appearance, so the result is deterministic.
export function medianProcesses(rows) {
  const groups = new Map();
  for (const row of rows) {
    const key = `${row.mode}|${[...new Set(row.files)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)).join(",")}`;
    const group = groups.get(key) ?? { row, walls: [] };
    group.walls.push(Number(row.wallSeconds));
    groups.set(key, group);
  }
  return [...groups.values()].map(({ row, walls }) => ({ ...row, wallSeconds: median(walls) }));
}
function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

export function buildWorkload(previous, cost, fileExists) {
  const known = [...cost].filter(([file]) => fileExists(file));
  const small = known
    .map(([, seconds]) => seconds)
    .filter((seconds) => seconds < LISTED_AT_SECONDS);
  // The planner adds `defaultFileSeconds` once per unlisted file, so the mean is
  // what keeps their total; the costs are right-skewed and a median reads it low.
  // `defaultFileSeconds` may be fractional: the runner only needs a number.
  const mean = small.length > 0 ? small.reduce((a, b) => a + b, 0) / small.length : previous.defaultFileSeconds;
  const files = Object.fromEntries(
    known
      .map(([file, seconds]) => [file, Math.round(seconds)])
      .filter(([, seconds]) => seconds >= LISTED_AT_SECONDS)
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])),
  );
  // One decimal: rounding 1.78 s up to 2 s overstated 941 unlisted files by 207 s.
  return { ...previous, defaultFileSeconds: Math.max(1, Math.round(mean * 10) / 10), files };
}

export function timingFiles(directory) {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(directory, entry.name);
    if (entry.isDirectory()) return timingFiles(full);
    return entry.isFile() && entry.name.endsWith(".jsonl") ? [full] : [];
  });
}

/**
 * `cwd` resolves the workload path and the test-file paths the timings name.
 * @param {string[]} argv
 * @param {{ cwd?: string, env?: Record<string, string | undefined>, stdout?: { write(text: string): unknown }, stderr?: { write(text: string): unknown } }} [io]
 */
export function main(argv, { cwd = process.cwd(), env = process.env, stdout = process.stdout, stderr = process.stderr } = {}) {
  const write = argv.includes("--write");
  const medianOfRuns = argv.includes("--median-of-runs");
  const medianOfProcesses = argv.includes("--median-processes");
  if (medianOfRuns && medianOfProcesses) throw new Error("Use only one of --median-of-runs and --median-processes.");
  const directories = argv.filter((arg) => !arg.startsWith("--")).map((arg) => path.resolve(cwd, arg));
  if (directories.length === 0 || directories.some((d) => !existsSync(d) || !statSync(d).isDirectory())) {
    throw new Error("Usage: node scripts/rebuildCoverageWorkload.mjs <timings-dir> [<timings-dir> ...] [--median-of-runs | --median-processes] [--write]");
  }
  const workloadPath = path.resolve(cwd, env.AUTOFLOW_COVERAGE_WORKLOAD ?? "scripts/coverageWorkload.json");
  const previous = JSON.parse(readFileSync(workloadPath, "utf8"));
  const rowsOf = (directory) => timingFiles(directory).flatMap((file) => parseTimingLines(readFileSync(file, "utf8")));
  const runs = directories.map(rowsOf);
  const rows = runs.flat();
  if (rows.length === 0) throw new Error("No successful timing lines found.");
  const cost = medianOfRuns
    ? fitMedianFileSeconds(runs.filter((run) => run.length > 0), previous.processSeconds)
    : fitFileSeconds(medianOfProcesses ? medianProcesses(rows) : rows, previous.processSeconds);
  const next = buildWorkload(previous, cost, (file) => existsSync(path.resolve(cwd, file)));
  const text = `${JSON.stringify(next, null, 2)}\n`;
  if (write) writeFileSync(workloadPath, text);
  else stdout.write(text);
  stderr.write(`${rows.length} timing lines -> ${Object.keys(next.files).length} listed files (default ${next.defaultFileSeconds}s)\n`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main(process.argv.slice(2));

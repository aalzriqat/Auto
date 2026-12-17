/**
 * SCRUM-1149 phase 2(c): checks of the affected selection against the REAL repository tree.
 *
 *   node scripts/ci/affectedRealTreeCheck.mjs [--root <dir>]
 *
 * Run only by the non-required `affected-shadow-check` job. These checks used to be a vitest file inside the
 * required unit suite, where a change by any other pull request (a new fs-reading test, a stale manifest entry,
 * a renamed file) could fail a required check. They are annotations here: a manifest that has gone stale is a
 * warning, a selection that fails to cover a mutation is an error on this non-blocking job.
 *
 * The graph work runs in a CHILD PROCESS with a hard timeout (SIGKILL): an in-process timer cannot interrupt
 * synchronous work. A timeout, a crash or unreadable output is "No data", never a failure of anything required.
 */
import { spawnSync } from "node:child_process";
import { appendFileSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const REAL_TREE_TIMEOUT_MS = 120_000;
const MAX_BYTES = 8 * 1024 * 1024;

/** [what, status, file, the test that must be selected]: selection is by path; this checks the graph leads from the file to its test. */
export const REAL_TREE_MUTATIONS = [
  ["a convex module reached through api.<module>.<fn>", "M", "convex/payroll.ts", "convex/payroll.test.ts"],
  ["a lib file reached through a relative import", "M", "lib/commission.ts", "lib/commission.test.ts"],
  ["a second lib file", "M", "lib/colorUtils.ts", "lib/colorUtils.test.ts"],
  ["a component (.tsx)", "M", "components/accounting/AccountingSetupTab.tsx", "components/accounting/AccountingSetupTab.test.tsx"],
  ["an app route page (bracketed path)", "M", "app/(dashboard)/[orgId]/approvals/page.tsx", "app/(dashboard)/[orgId]/approvals/page.test.tsx"],
  ["a convex module in a subdirectory", "M", "convex/accounting/bankOpeningReconciliation.ts", "convex/accounting/bankOpeningReconciliation.test.ts"],
  ["a convex module referenced through a cast, not api.x.y", "M", "convex/search.ts", "convex/search.test.ts"],
  ["a hub two imports away", "M", "convex/utils/tenancy.ts", "convex/payroll.test.ts"],
  ["a .mjs script", "M", "scripts/appendMobileLcov.mjs", "scripts/appendMobileLcov.test.ts"],
  ["a JSON fixture imported by a test", "M", "convex/__fixtures__/expense-category-native.json", "convex/expenseCategories.test.ts"],
  ["a modified test selects itself", "M", "lib/vinHelpers.test.ts", "lib/vinHelpers.test.ts"],
  ["a deleted convex module still referenced by its test", "D", "convex/payroll.ts", "convex/payroll.test.ts"],
  ["a deleted lib file still imported by its test", "D", "lib/commission.ts", "lib/commission.test.ts"],
  ["a pilot-door input document", "M", "docs/pilot/blocked-server-side-doors.inventory.json", "scripts/regression/pilotDoorInventory.test.ts"],
  ["a second pilot-door input document", "M", "docs/pilot/blocked-server-side-doors.md", "scripts/regression/pilotDoorInventory.test.ts"],
  ["the certification oracle document", "M", "docs/architecture/scrum486-certification-oracle.md", "scripts/regression/pilotDoorInventory.test.ts"],
];

/**
 * Pure over a root directory (a git checkout). `errors` fail this job, `warnings` are annotations only.
 * @param {{ root: string, mutations?: typeof REAL_TREE_MUTATIONS }} input
 * @returns {Promise<{ errors: string[], warnings: string[], facts: string[] }>}
 */
export async function runChecks({ root, mutations = REAL_TREE_MUTATIONS }) {
  // Loaded here, never at the top: the parent process (which only spawns the child) must not run any graph code.
  const { buildGraph, compareCodeUnits, isCensusTest } = await import("./affectedGraph.mjs");
  const { AMBIENT_INPUTS_FILE, loadRepoFiles, loadScenarioRecords } = await import("./affectedPlan.mjs");
  const { alwaysRunScenarioFiles, censusProblems, selectAffected } = await import("./affectedSelection.mjs");
  const errors = [];
  const warnings = [];
  const facts = [];
  const config = JSON.parse(readFileSync(path.join(root, AMBIENT_INPUTS_FILE), "utf8"));
  const scenarios = alwaysRunScenarioFiles(loadScenarioRecords(root));
  if (!scenarios.ok) return { errors: [`always-run scenario set: ${scenarios.reason}`], warnings, facts };
  const graph = buildGraph(loadRepoFiles(root));
  const select = (status, file) => selectAffected({ graph, changed: [{ status, path: file }], config, scenarioFiles: scenarios.files });

  // The manifest is an optimisation: staleness costs speed or is reported, it never blocks.
  for (const problem of censusProblems({ graph, config })) warnings.push(`ambientInputs.json: ${problem}`);

  const census = new Set(graph.tests);
  for (const file of [...scenarios.files, ...(config.alwaysRun ?? [])]) {
    if (!census.has(file)) errors.push(`always-run file ${file} is not a test file in this tree`);
  }
  // The first ordinary library file stands in for "an unrelated change".
  const probe = [...graph.fileSet].sort(compareCodeUnits).find((file) => /^lib\/[^/]+\.ts$/.test(file) && !isCensusTest(file));
  const unrelated = probe ? select("M", probe) : null;
  if (!unrelated) {
    warnings.push("no lib/*.ts file to probe the always-run set with");
  } else if (unrelated.ok) {
    const selected = new Set(unrelated.tests);
    for (const file of [...scenarios.files, ...(config.alwaysRun ?? [])]) if (!selected.has(file)) errors.push(`always-run file ${file} is not selected for an unrelated change`);
    for (const test of unrelated.unlistedAmbient) if (!selected.has(test)) errors.push(`unlisted ambient test ${test} is not selected (the safe fallback failed)`);
    facts.push(`${unrelated.tests.length} of ${unrelated.total} test files for an unrelated change; ${scenarios.files.length} scenario files and ${(config.alwaysRun ?? []).length} certification suites always run`);
  } else {
    errors.push(`an unrelated change fell back to the full suite: ${unrelated.reason}`);
  }

  for (const [name, status, file, covering] of mutations) {
    if (!census.has(covering)) {
      warnings.push(`mutation table: ${covering} is not a test file in this tree (${name}); update scripts/ci/affectedRealTreeCheck.mjs`);
      continue;
    }
    const result = select(status, file);
    if (!result.ok) errors.push(`${name} (${status} ${file}): fell back to the full suite: ${result.reason}`);
    else if (!result.tests.includes(covering)) errors.push(`${name} (${status} ${file}): ${covering} is NOT selected`);
    else if (result.tests.length >= result.total) errors.push(`${name} (${status} ${file}): the selection is the whole suite`);
  }
  facts.push(`${graph.ambient.size} ambient tests, ${mutations.length} mutation checks`);
  return { errors, warnings, facts };
}

const describe = (error) => String(error instanceof Error ? error.message : error).replace(/[\r\n]+/g, " ").slice(0, 300);

/** The checks in a child process: returns the parsed result, or throws (timeout, signal, exit code, oversize or bad output). */
function runInChild(root, timeoutMs) {
  const result = spawnSync(process.execPath, [path.join(import.meta.dirname ?? path.dirname(fileURLToPath(import.meta.url)), "affectedRealTreeCheck.mjs"), "--child", "--root", root], {
    encoding: "utf8",
    timeout: timeoutMs,
    killSignal: "SIGKILL",
    maxBuffer: MAX_BYTES,
    windowsHide: true,
  });
  if (result.error) throw new Error(`census child failed: ${result.error.message}`);
  if (result.signal) throw new Error(`census child ended by ${result.signal}`);
  if (result.status !== 0) throw new Error(`census child exited ${result.status}`);
  const parsed = JSON.parse(result.stdout);
  if (!Array.isArray(parsed?.errors) || !Array.isArray(parsed?.warnings) || !Array.isArray(parsed?.facts)) throw new Error("census child answered something that is not a result");
  return parsed;
}

/**
 * @param {string[]} args
 * @param {Record<string, string | undefined>} env
 * @param {string} cwd
 * @returns {Promise<number>} exit code: 1 only for a failed check; "no data" is 0
 */
export async function main(args, env, cwd) {
  const rootIndex = args.indexOf("--root");
  const root = path.resolve(cwd, rootIndex >= 0 ? args[rootIndex + 1] : ".");
  if (args.includes("--child")) {
    process.stdout.write(JSON.stringify(await runChecks({ root })));
    return 0;
  }
  const override = Number(env.AUTOFLOW_AFFECTED_CENSUS_TIMEOUT_MS);
  const timeoutMs = Number.isInteger(override) && override > 0 && override < REAL_TREE_TIMEOUT_MS ? override : REAL_TREE_TIMEOUT_MS;
  const summary = (text) => {
    console.log(text);
    try {
      if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, `${text}\n`);
    } catch (error) {
      console.log(`::warning title=Affected census::job summary not written: ${describe(error)}`);
    }
  };
  let outcome;
  try {
    outcome = runInChild(root, timeoutMs);
  } catch (error) {
    summary(`## Affected census (real tree)\n\nNo data: ${describe(error)}. This says nothing about the selection.`);
    console.log(`::warning title=Affected census::no data: ${describe(error)}`);
    return 0;
  }
  const lines = ["## Affected census (real tree)", "", ...outcome.facts.map((f) => `- ${f}`)];
  if (outcome.warnings.length > 0) lines.push("", "Warnings (the manifest is an optimisation; these cost speed, they do not block):", ...outcome.warnings.map((w) => `- ${w}`));
  if (outcome.errors.length > 0) lines.push("", "**Errors** (the selection does not cover what it must):", ...outcome.errors.map((e) => `- ${e}`));
  if (outcome.errors.length === 0 && outcome.warnings.length === 0) lines.push("", "No problems.");
  summary(lines.join("\n"));
  for (const warning of outcome.warnings) console.log(`::warning title=Affected census::${warning.replace(/[\r\n]+/g, " ")}`);
  for (const error of outcome.errors) console.log(`::error title=Affected census::${error.replace(/[\r\n]+/g, " ")}`);
  return outcome.errors.length > 0 ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await main(process.argv.slice(2), process.env, process.cwd());
}

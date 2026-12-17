/**
 * SCRUM-1149 phase 2(c): the `affected` unit-test selection, pure part
 * (docs/adr/2026-12-17-scrum1149-affected-unit-tests.md, sections 2, 3 and 6).
 *
 * Fail-safe by construction: every function here that cannot decide returns
 * `{ ok: false, reason }`, and the caller turns that into the FULL suite. The
 * selection is never smaller than: the tests whose import closure holds a
 * changed file, the always-run set (money, permission and tenancy scenario
 * files plus the certification suites, SCRUM-760), every ambient test (a test
 * that can read the repository outside its imports) except the reviewed groups
 * whose declared triggers did not fire.
 *
 * Nothing here reads the file system or the environment, so it is unit tested
 * with plain objects. `affectedPlan.mjs` does the reading.
 */
import { compareCodeUnits, isCensusTest, isOutsideGraph } from "./affectedGraph.mjs";
import { isDocsOnlyPath } from "./unitTestSelection.mjs";

export { AFFECTED_SWITCH_VARIABLE, parseAffectedSwitch } from "./unitTestSelection.mjs";

/** Pull request label that always runs the full suite. */
export const FULL_CI_LABEL = "full-ci";

/**
 * Never affected for merge_group, push, schedule, workflow_dispatch, a fork PR or the full-ci label.
 * `payload` is the parsed `$GITHUB_EVENT_PATH` file.
 * @param {{ event: string | undefined, payload: unknown }} input
 * @returns {{ eligible: boolean, reason: string }}
 */
export function checkEligibility({ event, payload }) {
  if (event !== "pull_request") return { eligible: false, reason: `event '${String(event)}' always runs the full suite` };
  const pr = /** @type {any} */ (payload)?.pull_request;
  if (!pr || typeof pr !== "object") return { eligible: false, reason: "pull request event payload unreadable" };
  const head = pr.head?.repo?.full_name;
  const base = pr.base?.repo?.full_name;
  if (typeof head !== "string" || typeof base !== "string") return { eligible: false, reason: "pull request repositories unreadable" };
  if (head !== base || pr.head?.repo?.fork === true) return { eligible: false, reason: "pull request from a fork" };
  if (!Array.isArray(pr.labels)) return { eligible: false, reason: "pull request labels unreadable" };
  if (pr.labels.some((label) => label?.name === FULL_CI_LABEL)) return { eligible: false, reason: `label ${FULL_CI_LABEL}` };
  return { eligible: true, reason: "pull request from this repository" };
}

/**
 * A changed path that matches forces the full suite. The first nine mirror
 * vitest's `forceRerunTriggers` default (`**\/package.json`, `**\/vitest.config.*`,
 * `**\/vite.config.*`) and add this repository's harness: whatever every test or
 * the CI plan itself depends on. Pinned by affectedSelection.test.ts.
 */
export const FORCE_FULL_PATHS = [
  /(?:^|\/)package\.json$/,
  /^pnpm-lock\.yaml$/,
  /^pnpm-workspace\.yaml$/,
  /^\.npmrc$/,
  /^\.(?:nvmrc|node-version|tool-versions)$/,
  /(?:^|\/)(?:vitest|vite)\.(?:config|workspace)[^/]*$/,
  /^vitest\.setup\./,
  /(?:^|\/)tsconfig[^/]*\.json$/,
  /^convex\/_generated\//,
  /^convex\/convex\.config\.ts$/,
  /^convex\/schema\.ts$/,
  /^test-utils\//,
  /^scripts\/coverageWorkload\.json$/,
  /^scripts\/runVitestCoverageShards\.mjs$/,
  /^scripts\/ci\//,
  /^\.github\//, // every workflow, action and repository setting: tests read them, and CI itself is what runs the tests
  /^quality\//,
  /^sonar-project\.properties$/,
  /^eslint[^/]*\.m?[jt]s$/,
  /^[^/]+\.config\.[^/]+$/, // postcss.config.mjs, next.config.ts, tailwind.config.ts, ...
  /^(?!.*\.(?:tsx?|md)$)[^/]+$/, // any other file at the repository root: only root .ts/.tsx source and .md are understood
];

/** @param {string} file */
export const forcesFullSuite = (file) => FORCE_FULL_PATHS.some((re) => re.test(file));

/**
 * `*` stays inside one path segment, `**` crosses segments; nothing else is special.
 * @param {string} glob
 */
export function globToRegExp(glob) {
  let source = "";
  for (let i = 0; i < glob.length; i += 1) {
    const char = glob[i];
    if (char === "*" && glob[i + 1] === "*") {
      source += ".*";
      i += 1;
      if (glob[i + 1] === "/") i += 1;
    } else if (char === "*") source += "[^/]*";
    else source += char.replace(/[\\^$.|?+()[\]{}]/g, "\\$&");
  }
  return new RegExp(`^${source}$`);
}

/**
 * The always-run scenario files: the `impl.file` of every ACTIVE backend record whose
 * domain is money, permission or tenancy (SCRUM-760: money and permission scenarios on
 * every PR). Computed from the records, never hand-listed.
 * @param {unknown[]} records parsed `*.scenario.json` objects
 * @returns {{ ok: true, files: string[] } | { ok: false, reason: string }}
 */
export function alwaysRunScenarioFiles(records) {
  if (!Array.isArray(records) || records.length === 0) return { ok: false, reason: "no scenario records readable" };
  const files = new Set();
  for (const record of records) {
    const r = /** @type {any} */ (record);
    if (!r || typeof r !== "object") return { ok: false, reason: "a scenario record is not an object" };
    if (r.status !== "active" || r.level !== "backend" || !["money", "permission", "tenancy"].includes(r.domain)) continue;
    const file = r.impl?.file;
    if (typeof file !== "string" || file === "") return { ok: false, reason: `active scenario ${String(r.id)} binds no test file` };
    files.add(file);
  }
  if (files.size === 0) return { ok: false, reason: "no active money, permission or tenancy scenario binds a test file" };
  return { ok: true, files: [...files].sort(compareCodeUnits) };
}

/**
 * Shape check of ambientInputs.json. A returned string is a reason, not a warning.
 * @param {any} config
 * @returns {string | null}
 */
export function configProblem(config) {
  const strings = (v) => Array.isArray(v) && v.every((x) => typeof x === "string" && x !== "");
  if (!config || config.version !== 1) return "ambientInputs.json has no version 1";
  if (!strings(config.alwaysRun) || !strings(config.tierA)) return "ambientInputs.json alwaysRun or tierA is not a list of paths";
  if (!config.groups || typeof config.groups !== "object") return "ambientInputs.json has no groups";
  for (const [name, group] of Object.entries(config.groups)) {
    if (!strings(/** @type {any} */ (group)?.tests) || !strings(/** @type {any} */ (group)?.triggers) || group.triggers.length === 0) {
      return `ambient group ${name} needs tests and at least one trigger`;
    }
  }
  return null;
}

/**
 * The census guard (ADR section 2, rule 6): the manifest must name EXACTLY the tests the scan finds
 * ambient, so it can neither miss a new fs-reading test nor keep a stale entry or a dead trigger.
 * @param {{ graph: ReturnType<typeof import("./affectedGraph.mjs").buildGraph>, config: any }} input
 * @returns {string[]} one sentence per problem; empty when the manifest is exact
 */
export function censusProblems({ graph, config }) {
  const shape = configProblem(config);
  if (shape) return [shape];
  const problems = [];
  const census = new Set(graph.tests);
  const listed = new Map();
  const list = (file, where) => {
    if (listed.has(file)) problems.push(`${file} is listed twice (${listed.get(file)} and ${where})`);
    listed.set(file, where);
  };
  for (const file of config.tierA) list(file, "tierA");
  for (const [name, group] of Object.entries(config.groups)) for (const file of group.tests) list(file, `group ${name}`);
  for (const [file, where] of listed) {
    if (!census.has(file)) problems.push(`${file} (${where}) is not a test file in this tree`);
    else if (!graph.ambient.has(file)) problems.push(`${file} (${where}) no longer reads the repository outside its imports: remove it from the list`);
  }
  for (const file of graph.ambient.keys()) {
    if (!listed.has(file)) {
      problems.push(`${file} reads the repository outside its imports (${graph.ambient.get(file)?.[0]}) and is not in scripts/ci/ambientInputs.json: add it to tierA, or to a group with reviewed triggers`);
    }
  }
  for (const file of config.alwaysRun) if (!census.has(file)) problems.push(`always-run suite ${file} is not a test file in this tree`);
  for (const [name, group] of Object.entries(config.groups)) {
    for (const trigger of group.triggers) {
      const pattern = globToRegExp(trigger);
      if (![...graph.fileSet].some((file) => pattern.test(file))) problems.push(`trigger ${trigger} of group ${name} matches no tracked file`);
    }
  }
  return problems;
}

/**
 * Extensions whose readers are known: code the graph follows, JSON the tests import, and prose or assets only
 * the always-run ambient tests can read. Any other extension (or none) is not understood: full.
 */
export const UNDERSTOOD_EXTENSION = /\.(?:tsx?|mts|cts|jsx?|mjs|cjs|json|mdx?|txt|ya?ml|css|svg|png|jpe?g|gif|webp|ico|pdf|csv|html)$/;

/**
 * @typedef {{ status: string, path: string }} Change
 * @typedef {{ ok: true, tests: string[], total: number, parts: Record<string, number>, unlistedAmbient: string[] } | { ok: false, reason: string }} Selection
 */

/**
 * The affected set for one pull request.
 * @param {{ graph: ReturnType<typeof import("./affectedGraph.mjs").buildGraph>, changed: Change[], config: any, scenarioFiles: string[] }} input
 * @returns {Selection}
 */
export function selectAffected({ graph, changed, config, scenarioFiles }) {
  if (!Array.isArray(changed) || changed.length === 0) return { ok: false, reason: "changed-file list unavailable or empty" };
  const problem = configProblem(config);
  if (problem) return { ok: false, reason: problem };

  const census = new Set(graph.tests);
  const unbound = scenarioFiles.find((file) => !census.has(file));
  if (unbound) return { ok: false, reason: `always-run scenario file ${unbound} is not a test file in this tree` };
  const missingSuite = config.alwaysRun.find((file) => !census.has(file));
  if (missingSuite) return { ok: false, reason: `always-run suite ${missingSuite} is not a test file in this tree` };

  const triggerFired = new Map(Object.keys(config.groups).map((name) => [name, false]));
  const triggers = Object.entries(config.groups).map(([name, group]) => [name, group.triggers.map(globToRegExp)]);
  const statically = new Set();
  for (const change of changed) {
    const file = String(change?.path ?? "");
    const status = String(change?.status ?? "");
    if (file === "" || !/^[AMD]$/.test(status)) return { ok: false, reason: `${file || "(empty path)"} has status ${status || "(none)"}` };
    if (forcesFullSuite(file)) return { ok: false, reason: `${file} is a path that always runs the full suite` };
    if (isDocsOnlyPath(file)) continue;
    if (isOutsideGraph(file)) return { ok: false, reason: `${file} is outside the unit-test graph (apps/, packages/, .claude/)` };
    if (!UNDERSTOOD_EXTENSION.test(file)) return { ok: false, reason: `${file} has an extension the selection does not understand` };
    // A file that exists after the change must be in the graph; a deleted one only matters to its importers.
    if (status !== "D" && !graph.fileSet.has(file)) return { ok: false, reason: `${file} is not in the graph` };
    for (const test of graph.reverse.get(file) ?? []) statically.add(test);
    if (status !== "D" && isCensusTest(file)) statically.add(file);
    for (const [name, patterns] of triggers) if (patterns.some((re) => re.test(file))) triggerFired.set(name, true);
  }

  const grouped = new Set(Object.values(config.groups).flatMap((g) => g.tests));
  const tierA = new Set(config.tierA);
  const ambientTests = [...graph.ambient.keys()];
  // An ambient test the manifest does not list is tier A (always runs): a new one costs time, never safety.
  const unlisted = ambientTests.filter((t) => !tierA.has(t) && !grouped.has(t));
  const ambientA = ambientTests.filter((t) => tierA.has(t) || !grouped.has(t));
  const groupTests = Object.entries(config.groups).flatMap(([name, group]) => (triggerFired.get(name) ? group.tests : []));

  const selected = new Set([...statically, ...scenarioFiles, ...config.alwaysRun, ...ambientA, ...groupTests].filter((t) => census.has(t)));
  return {
    ok: true,
    tests: [...selected].sort(compareCodeUnits),
    total: census.size,
    unlistedAmbient: unlisted.toSorted(compareCodeUnits),
    parts: {
      static: statically.size,
      scenarioFiles: scenarioFiles.length,
      certificationSuites: config.alwaysRun.length,
      ambientAlways: ambientA.length,
      ambientGroupsTriggered: groupTests.length,
      ambientUnlisted: unlisted.length,
    },
  };
}

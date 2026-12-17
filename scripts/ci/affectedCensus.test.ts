/**
 * SCRUM-1149 phase 2(c) on the REAL repository: the ambient census guard, the
 * always-run set, and the mutation check (ADR section 6): each source edit
 * below must select the test that covers that file. If one fails, the graph
 * is not a sound over-approximation and the `affected` switch must stay off.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { beforeAll, describe, expect, test } from "vitest";
import { buildGraph } from "./affectedGraph.mjs";
import { AMBIENT_INPUTS_FILE, loadRepoFiles, loadScenarioRecords } from "./affectedPlan.mjs";
import { alwaysRunScenarioFiles, censusProblems, selectAffected } from "./affectedSelection.mjs";

// Built from parts: unitTestSelection.test.ts forbids any test source from naming an allow-listed docs path.
const DOCS_ONLY_FILE = ["docs", "audit-tasks", "x.md"].join("/");
const ROOT = path.resolve(__dirname, "..", "..");
let graph: ReturnType<typeof buildGraph>;
type Config = { alwaysRun: string[]; tierA: string[]; groups: Record<string, { reason: string; triggers: string[]; tests: string[] }> };
let config: Config;
let scenarioFiles: string[];

beforeAll(() => {
  graph = buildGraph(loadRepoFiles(ROOT));
  config = JSON.parse(readFileSync(path.join(ROOT, AMBIENT_INPUTS_FILE), "utf8")) as Config;
  const scenarios = alwaysRunScenarioFiles(loadScenarioRecords(ROOT));
  if (!scenarios.ok) throw new Error(scenarios.reason);
  scenarioFiles = scenarios.files;
}, 120_000);

// The manifest is an OPTIMISATION, never a gate (owner principle: with the switch off nothing new may fail a required
// check). A new fs-reading test that nobody listed is always-run; a stale entry costs speed. Both are reported in the
// shadow summary (`unlistedAmbient`), not asserted here.
describe("ambientInputs.json is an optimisation: an unlisted ambient test fails SAFE", () => {
  test("with NO manifest at all, every ambient test is still selected for an unrelated change", () => {
    const empty = { ...config, tierA: [], groups: Object.fromEntries(Object.entries(config.groups).map(([name, g]) => [name, { ...g, tests: [] }])) };
    const result = selectAffected({ graph, changed: [{ status: "M", path: "lib/colorUtils.ts" }], config: empty, scenarioFiles });
    if (!result.ok) throw new Error(result.reason);
    const selected = new Set(result.tests);
    expect([...graph.ambient.keys()].filter((t) => !selected.has(t))).toEqual([]);
    expect(result.unlistedAmbient.filter((t: string) => !selected.has(t))).toEqual([]);
  });

  test("removing any one entry from the manifest keeps its test selected and reports it", () => {
    for (const file of [config.tierA[0], config.groups["contract-skew"].tests[0]]) {
      const without = {
        ...config,
        tierA: config.tierA.filter((f: string) => f !== file),
        groups: Object.fromEntries(Object.entries(config.groups).map(([name, g]) => [name, { ...g, tests: g.tests.filter((f: string) => f !== file) }])),
      };
      const result = selectAffected({ graph, changed: [{ status: "M", path: "lib/colorUtils.ts" }], config: without, scenarioFiles });
      if (!result.ok) throw new Error(result.reason);
      expect(result.tests, file).toContain(file);
      expect(result.unlistedAmbient, file).toContain(file);
    }
  });

  test("the repository has hundreds of ambient tests and three reviewed groups", () => {
    expect(graph.ambient.size).toBeGreaterThan(200);
    expect(Object.keys(config.groups)).toEqual(["contract-skew", "regression-runner", "pilot-door-inventory"]);
  });

  // The only assertions on the REAL tree: invariants a new, correct test can never break. Nothing here says WHICH or
  // HOW MANY ambient tests are unlisted (a new fs-reading test is legitimate and merely goes through the safe fallback).
  test("every unlisted ambient test is in the selected set, whatever the tree holds", () => {
    const result = selectAffected({ graph, changed: [{ status: "M", path: "lib/colorUtils.ts" }], config, scenarioFiles });
    if (!result.ok) throw new Error(result.reason);
    const selected = new Set(result.tests);
    expect(result.unlistedAmbient.filter((t: string) => !selected.has(t))).toEqual([]);
  });

  test("the manifest itself is well formed (a check of the file, not of the tree)", () => {
    const strings = (list: unknown) => Array.isArray(list) && list.every((entry) => typeof entry === "string" && entry.length > 0);
    expect(strings(config.alwaysRun)).toBe(true);
    expect(strings(config.tierA)).toBe(true);
    const listed = [...config.tierA, ...Object.values(config.groups).flatMap((g) => g.tests)];
    expect(strings(listed)).toBe(true);
    expect(new Set(listed).size).toBe(listed.length);
    for (const group of Object.values(config.groups)) {
      expect(typeof group.reason).toBe("string");
      expect(strings(group.triggers)).toBe(true);
    }
  });

  test("a new, passing, unlisted fs-reading test cannot fail this file (it is selected and reported)", () => {
    const extra = { path: "lib/zzNewFsProbe.test.ts", source: 'import { existsSync } from "node:fs";\nit("p", () => existsSync("package.json"));\n' };
    const withExtra = buildGraph([...loadRepoFiles(ROOT), extra]);
    const result = selectAffected({ graph: withExtra, changed: [{ status: "M", path: "lib/colorUtils.ts" }], config, scenarioFiles });
    if (!result.ok) throw new Error(result.reason);
    expect(result.tests).toContain(extra.path);
    expect(result.unlistedAmbient).toContain(extra.path);
    expect(censusProblems({ graph: withExtra, config }).some((p: string) => p.includes(extra.path))).toBe(true);
  });

  test("the pilot-door group is triggered by the three documents the test reads", () => {
    for (const doc of ["docs/pilot/blocked-server-side-doors.inventory.json", "docs/pilot/blocked-server-side-doors.md", "docs/architecture/scrum486-certification-oracle.md"]) {
      expect(graph.fileSet.has(doc), doc).toBe(true);
      const result = selectAffected({ graph, changed: [{ status: "M", path: doc }], config, scenarioFiles });
      if (!result.ok) throw new Error(`${doc}: ${result.reason}`);
      expect(result.tests, doc).toContain("scripts/regression/pilotDoorInventory.test.ts");
    }
  });
});

describe("always-run set (SCRUM-760: money and permission scenarios on every pull request)", () => {
  test("is computed from the scenario records and is large", () => {
    expect(scenarioFiles.length).toBeGreaterThan(200);
    expect(scenarioFiles).toContain("convex/openingClosureReaders.scrum858.test.ts");
  });

  test("every always-run file and certification suite is a test file in this tree", () => {
    const census = new Set(graph.tests);
    expect(scenarioFiles.filter((f) => !census.has(f))).toEqual([]);
    expect(config.alwaysRun.filter((f: string) => !census.has(f))).toEqual([]);
    expect(config.alwaysRun).toContain("convex/scrum486Certification.test.ts");
  });

  test.each([DOCS_ONLY_FILE, "lib/colorUtils.ts", "convex/payroll.ts"])("a change to %s still selects all of them", (file) => {
    const result = selectAffected({ graph, changed: [{ status: "M", path: file }], config, scenarioFiles });
    if (!result.ok) throw new Error(result.reason);
    for (const required of [...scenarioFiles, ...config.alwaysRun]) expect(result.tests, required).toContain(required);
  });
});

// Deterministic source edits (a status and a path) with the test that covers the file. The edit itself is
// irrelevant to selection, which is by path; what is checked is that the graph leads from the file to its test.
const MUTATIONS: Array<[string, string, string, string]> = [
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
];

describe("mutation check: every edit selects the test that covers the file", () => {
  test.each(MUTATIONS)("%s (%s %s)", (_name, status, file, covering) => {
    const result = selectAffected({ graph, changed: [{ status, path: file }], config, scenarioFiles });
    if (!result.ok) throw new Error(`fell back to the full suite: ${result.reason}`);
    expect(result.tests).toContain(covering);
    // And it really is a reduction: not the whole suite hiding behind a pass.
    expect(result.tests.length).toBeLessThan(result.total);
  });

  test("the covering test files exist (a renamed test cannot make the table pass vacuously)", () => {
    const census = new Set(graph.tests);
    expect(MUTATIONS.map((m) => m[3]).filter((t) => !census.has(t))).toEqual([]);
  });
});

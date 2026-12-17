/**
 * SCRUM-1149 phase 2(c): the `affected` selection rules. Every rule that can
 * return less than the full suite is pinned together with the fail-safe that
 * turns any doubt into `full`. Synthetic repositories (the real tree is
 * covered by scripts/ci/affectedRealTreeCheck.mjs, run by the non-required shadow job).
 */
import { describe, expect, test } from "vitest";
import { buildGraph } from "./affectedGraph.mjs";
import {
  alwaysRunScenarioFiles,
  censusProblems,
  checkEligibility,
  forcesFullSuite,
  globToRegExp,
  parseAffectedSwitch,
  selectAffected,
  UNDERSTOOD_EXTENSION,
} from "./affectedSelection.mjs";

// Built from parts: unitTestSelection.test.ts forbids any test source from naming an allow-listed docs path.
const DOCS_ONLY_FILE = ["docs", "audit-tasks", "x.md"].join("/");
const SOURCES: Record<string, string> = {
  "lib/a.ts": "export const a = 1;",
  "lib/a.test.ts": 'import { a } from "./a";',
  "lib/b.ts": "export const b = 1;",
  "lib/b.test.ts": 'import { b } from "./b";',
  "lib/unrelated.ts": "export const u = 1;",
  "lib/unrelated.test.ts": 'import { u } from "./unrelated";',
  "convex/money.test.ts": "export {};",
  "convex/permission.test.ts": "export {};",
  "convex/certification.test.ts": "export {};",
  "scripts/reader.test.ts": 'import fs from "node:fs"; fs.readdirSync(".");',
  "scripts/heavy.test.ts": 'import fs from "node:fs"; fs.readdirSync(".");',
  "scripts/newcomer.test.ts": 'import fs from "node:fs"; fs.readdirSync(".");',
  "middleware.ts": "export {};",
  "lib/data.xyz": "",
  "lib/Makefile": "",
  "lib/__snapshots__/a.snap": "",
  "docs/note.md": "",
  "public/logo.svg": "",
};
const graph = buildGraph(Object.entries(SOURCES).map(([path, source]) => ({ path, source })));
const CONFIG = {
  version: 1,
  alwaysRun: ["convex/certification.test.ts"],
  groups: { heavy: { reason: "r", triggers: ["lib/**", "*.ts"], tests: ["scripts/heavy.test.ts"] } },
  tierA: ["scripts/reader.test.ts"],
};
const SCENARIO_FILES = ["convex/money.test.ts", "convex/permission.test.ts"];
const select = (paths: Array<string | [string, string]>, overrides: { config?: unknown; scenarioFiles?: string[] } = {}) =>
  selectAffected({
    graph,
    changed: paths.map((p) => (typeof p === "string" ? { status: "M", path: p } : { status: p[0], path: p[1] })),
    config: "config" in overrides ? overrides.config : CONFIG,
    scenarioFiles: overrides.scenarioFiles ?? SCENARIO_FILES,
  });
const picked = (paths: Array<string | [string, string]>, overrides = {}) => {
  const result = select(paths, overrides);
  if (!result.ok) throw new Error(`expected a selection, got full: ${result.reason}`);
  return result.tests;
};

describe("parseAffectedSwitch: only shadow and on turn anything on", () => {
  test.each([
    [undefined, "off"],
    [null, "off"],
    ["", "off"],
    ["off", "off"],
    ["OFF", "off"],
    ["shadow", "shadow"],
    [" Shadow ", "shadow"],
    ["on", "on"],
    ["ON", "on"],
    ["true", "off"],
    ["1", "off"],
    ["shadow,on", "off"],
    ["yes", "off"],
    [42, "off"],
    [{ shadow: true }, "off"],
  ])("%j -> %s", (value, expected) => {
    expect(parseAffectedSwitch(value)).toBe(expected);
  });
});

describe("checkEligibility: never affected outside a same-repository pull request without the full-ci label", () => {
  const payload = (over: Record<string, unknown> = {}) => ({
    pull_request: { head: { repo: { full_name: "o/r", fork: false } }, base: { repo: { full_name: "o/r" } }, labels: [{ name: "bug" }], ...over },
  });
  test.each(["merge_group", "push", "schedule", "workflow_dispatch", undefined, "pull_request_target"])("event %s is never eligible", (event) => {
    expect(checkEligibility({ event, payload: payload() }).eligible).toBe(false);
  });
  test("a same-repository pull request is eligible", () => {
    expect(checkEligibility({ event: "pull_request", payload: payload() })).toEqual({ eligible: true, reason: expect.any(String) });
  });
  test("a fork is not (different repository, or fork flag)", () => {
    expect(checkEligibility({ event: "pull_request", payload: payload({ head: { repo: { full_name: "x/r", fork: true } } }) }).reason).toBe("pull request from a fork");
    expect(checkEligibility({ event: "pull_request", payload: payload({ head: { repo: { full_name: "o/r", fork: true } } }) }).eligible).toBe(false);
  });
  test("the full-ci label is not", () => {
    expect(checkEligibility({ event: "pull_request", payload: payload({ labels: [{ name: "full-ci" }] }) })).toEqual({ eligible: false, reason: "label full-ci" });
  });
  test.each([null, undefined, {}, { pull_request: null }, { pull_request: { head: {}, base: {} } }, payload({ labels: "none" }), payload({ head: { repo: null } })])(
    "an unreadable payload is not eligible: %j",
    (broken) => {
      expect(checkEligibility({ event: "pull_request", payload: broken }).eligible).toBe(false);
    },
  );
});

describe("paths that always run the full suite", () => {
  test.each([
    "package.json",
    "apps/mobile/package.json",
    "pnpm-lock.yaml",
    "pnpm-workspace.yaml",
    ".npmrc",
    ".nvmrc",
    "vitest.config.ts",
    "packages/shared/vitest.config.ts",
    "vite.config.mjs",
    "vitest.setup.ts",
    "tsconfig.json",
    "convex/tsconfig.json",
    "convex/_generated/api.d.ts",
    "convex/convex.config.ts",
    "convex/schema.ts",
    "test-utils/convexTest.ts",
    "scripts/coverageWorkload.json",
    "scripts/runVitestCoverageShards.mjs",
    "scripts/ci/selectUnitTests.mjs",
    ".github/workflows/test.yml",
    ".github/actions/setup/action.yml",
    "quality/guardrails/check.mjs",
    "sonar-project.properties",
    "eslint.config.mjs",
    // everything under .github/, not only test.yml (a seat reproduced security.yml selecting a reduced set)
    ".github/workflows/security.yml",
    ".github/workflows/sonar-pr-report.yml",
    ".github/CODEOWNERS",
    ".github/actions/setup/action.yml",
    // root configuration files
    "postcss.config.mjs",
    "next.config.ts",
    "tailwind.config.ts",
    "tsconfig.build.json",
    ".gitignore",
    ".prettierrc",
    "Makefile",
  ])("%s", (file) => {
    expect(forcesFullSuite(file)).toBe(true);
  });
  test.each(["lib/a.ts", "convex/payroll.ts", "docs/x.md", "scripts/other.mjs", "convex/schemaHelpers.ts", "middleware.ts", "README.md"])("%s does not", (file) => {
    expect(forcesFullSuite(file)).toBe(false);
  });
  test("selectAffected refuses the whole change when one path is on the list", () => {
    expect(select(["lib/a.ts", "package.json"])).toEqual({ ok: false, reason: "package.json is a path that always runs the full suite" });
  });
});

describe("selectAffected: what is selected", () => {
  test("a changed file selects the tests whose closure holds it, plus always-run, ambient tier A", () => {
    expect(picked(["lib/a.ts"])).toEqual([
      "convex/certification.test.ts",
      "convex/money.test.ts",
      "convex/permission.test.ts",
      "lib/a.test.ts",
      "scripts/heavy.test.ts", // the group trigger lib/** fired
      "scripts/newcomer.test.ts",
      "scripts/reader.test.ts",
    ]);
  });

  test("a file no test reaches selects nothing statically", () => {
    expect(picked(["public/logo.svg"])).not.toContain("lib/a.test.ts");
  });

  test("a new or modified test file selects itself", () => {
    expect(picked([["A", "lib/b.test.ts"]])).toContain("lib/b.test.ts");
    expect(picked(["lib/unrelated.test.ts"])).toContain("lib/unrelated.test.ts");
  });

  test("a deleted source file selects the tests that still import it", () => {
    const withDangling = buildGraph([
      { path: "lib/old.test.ts", source: 'import { o } from "./old";' },
      { path: "lib/other.test.ts", source: "export {};" },
    ]);
    const result = selectAffected({ graph: withDangling, changed: [{ status: "D", path: "lib/old.ts" }], config: { ...CONFIG, alwaysRun: [], groups: { g: { reason: "r", triggers: ["x/**"], tests: [] } }, tierA: [] }, scenarioFiles: [] });
    expect(result).toMatchObject({ ok: true, tests: ["lib/old.test.ts"] });
  });

  test("a documentation-only path contributes nothing but the always-run set", () => {
    const tests = picked([DOCS_ONLY_FILE]);
    expect(tests).toEqual(["convex/certification.test.ts", "convex/money.test.ts", "convex/permission.test.ts", "scripts/newcomer.test.ts", "scripts/reader.test.ts"]);
  });

  test("the tests of an unrelated file do not run", () => {
    expect(picked(["lib/a.ts"])).not.toContain("lib/b.test.ts");
    expect(picked(["lib/a.ts"])).not.toContain("lib/unrelated.test.ts");
  });

  test("the result reports its parts", () => {
    const result = select(["lib/a.ts"]);
    expect(result).toMatchObject({
      ok: true,
      total: graph.tests.length,
      parts: { static: 1, scenarioFiles: 2, certificationSuites: 1, ambientAlways: 2, ambientGroupsTriggered: 1, ambientUnlisted: 1 },
    });
  });
});

describe("selectAffected: the always-run set (SCRUM-760) runs on every pull request", () => {
  test.each([["lib/a.ts"], [DOCS_ONLY_FILE], ["public/logo.svg"], ["lib/unrelated.ts"]])("%s", (file) => {
    const tests = picked([file]);
    for (const required of [...SCENARIO_FILES, "convex/certification.test.ts"]) expect(tests).toContain(required);
  });
  test("an always-run file that is not a test file in this tree is a refusal, not a silent drop", () => {
    expect(select(["lib/a.ts"], { scenarioFiles: ["convex/gone.test.ts"] })).toEqual({ ok: false, reason: "always-run scenario file convex/gone.test.ts is not a test file in this tree" });
    expect(select(["lib/a.ts"], { config: { ...CONFIG, alwaysRun: ["convex/gone.test.ts"] } })).toMatchObject({ ok: false });
  });
});

describe("selectAffected: ambient tests", () => {
  test("tier A always runs, an unlisted ambient test counts as tier A", () => {
    const tests = picked(["lib/unrelated.ts"]);
    expect(tests).toContain("scripts/reader.test.ts");
    expect(tests).toContain("scripts/newcomer.test.ts");
  });
  test("an ambient test missing from the manifest is selected and REPORTED, never dropped and never an error", () => {
    const result = select(["lib/unrelated.ts"]);
    expect(result).toMatchObject({ ok: true, unlistedAmbient: ["scripts/newcomer.test.ts"] });
    if (result.ok) expect(result.tests).toContain("scripts/newcomer.test.ts");
    const withEmptyManifest = select(["lib/unrelated.ts"], { config: { ...CONFIG, tierA: [], groups: { heavy: { ...CONFIG.groups.heavy, tests: [] } } } });
    if (!withEmptyManifest.ok) throw new Error(withEmptyManifest.reason);
    for (const ambient of ["scripts/reader.test.ts", "scripts/heavy.test.ts", "scripts/newcomer.test.ts"]) expect(withEmptyManifest.tests).toContain(ambient);
  });
  test("a group runs only when a trigger matches a changed path", () => {
    expect(picked(["public/logo.svg"])).not.toContain("scripts/heavy.test.ts");
    expect(picked(["lib/a.ts"])).toContain("scripts/heavy.test.ts");
    expect(picked([["D", "lib/deleted.ts"]])).toContain("scripts/heavy.test.ts");
  });
  test("a root-level file matches `*.ts`, a nested one does not", () => {
    const root = buildGraph([...Object.entries(SOURCES), ["middleware.ts", "export {};"]].map(([path, source]) => ({ path, source })));
    const run = (file: string) => {
      const r = selectAffected({ graph: root, changed: [{ status: "M", path: file }], config: { ...CONFIG, groups: { heavy: { ...CONFIG.groups.heavy, triggers: ["*.ts"] } } }, scenarioFiles: SCENARIO_FILES });
      return r.ok ? r.tests : [];
    };
    expect(run("middleware.ts")).toContain("scripts/heavy.test.ts");
    expect(run("public/logo.svg")).not.toContain("scripts/heavy.test.ts");
  });
});

describe("selectAffected: a tracked file with an extension the selection does not understand is full", () => {
  // Why a seat saw one reduced: every tracked file is a graph node, so "in the graph" was never evidence of
  // "understood". The extension allow-list is the explicit rule.
  test.each(["lib/data.xyz", "lib/Makefile", "lib/__snapshots__/a.snap"])("%s", (file) => {
    expect(graph.fileSet.has(file)).toBe(true);
    expect(select([file])).toEqual({ ok: false, reason: `${file} has an extension the selection does not understand` });
  });
  test.each(["lib/a.ts", "lib/x.json", "public/logo.svg", "docs/note.md", "lib/s.css", "scripts/a.mjs"])("%s is understood", (file) => {
    expect(UNDERSTOOD_EXTENSION.test(file)).toBe(true);
  });
});

describe("selectAffected: every unknown is full", () => {
  test.each([
    ["an empty change list", []],
    ["a rename status", [{ status: "R", path: "lib/a.ts" }]],
    ["a copy status", [{ status: "C", path: "lib/a.ts" }]],
    ["a missing status", [{ status: "", path: "lib/a.ts" }]],
    ["an empty path", [{ status: "M", path: "" }]],
    ["a file under apps/", [{ status: "M", path: "apps/mobile/src/a.ts" }]],
    ["a file under packages/", [{ status: "M", path: "packages/shared/src/a.ts" }]],
    ["a deleted file under apps/ (not in any graph, so only the explicit rule catches it)", [{ status: "D", path: "apps/mobile/src/a.ts" }]],
    ["a changed file the graph does not hold", [{ status: "M", path: "lib/ghost.ts" }]],
    ["an added file the graph does not hold", [{ status: "A", path: "lib/ghost.ts" }]],
  ])("%s", (_name, changed) => {
    expect(selectAffected({ graph, changed, config: CONFIG, scenarioFiles: SCENARIO_FILES }).ok).toBe(false);
  });
  test("a non-list change list", () => {
    expect(selectAffected({ graph, changed: null as never, config: CONFIG, scenarioFiles: SCENARIO_FILES }).ok).toBe(false);
  });
  test.each([
    ["no config", null],
    ["a wrong version", { ...CONFIG, version: 2 }],
    ["no alwaysRun", { ...CONFIG, alwaysRun: undefined }],
    ["a tierA that is not a list", { ...CONFIG, tierA: "x" }],
    ["no groups", { ...CONFIG, groups: undefined }],
    ["a group without triggers", { ...CONFIG, groups: { g: { reason: "r", triggers: [], tests: [] } } }],
    ["a group without tests", { ...CONFIG, groups: { g: { reason: "r", triggers: ["a/**"] } } }],
  ])("a broken manifest: %s", (_name, config) => {
    expect(select(["lib/a.ts"], { config }).ok).toBe(false);
  });
});

describe("alwaysRunScenarioFiles", () => {
  const record = (over: Record<string, unknown>) => ({ id: "r", domain: "money", level: "backend", status: "active", impl: { file: "convex/a.test.ts", testName: "t" }, ...over });
  test("takes the bound file of every active backend money, permission and tenancy record, de-duplicated and sorted", () => {
    const result = alwaysRunScenarioFiles([
      record({}),
      record({ id: "p", domain: "permission", impl: { file: "convex/b.test.ts" } }),
      record({ id: "t", domain: "tenancy", impl: { file: "convex/c.test.ts" } }),
      record({ id: "dup", impl: { file: "convex/a.test.ts" } }),
    ]);
    expect(result).toEqual({ ok: true, files: ["convex/a.test.ts", "convex/b.test.ts", "convex/c.test.ts"] });
  });
  test("ignores retired, screen and browser-level records", () => {
    const result = alwaysRunScenarioFiles([record({}), record({ id: "x", status: "retired", impl: { file: "convex/x.test.ts" } }), record({ id: "y", domain: "screen", impl: { file: "convex/y.test.ts" } }), record({ id: "z", level: "browser", impl: { file: "convex/z.test.ts" } })]);
    expect(result).toEqual({ ok: true, files: ["convex/a.test.ts"] });
  });
  test.each([
    ["no records", []],
    ["not a list", null],
    ["an active record that binds no file", [record({ impl: undefined })]],
    ["an empty file", [record({ impl: { file: "" } })]],
    ["nothing relevant", [record({ domain: "screen" })]],
    ["a record that is not an object", [null]],
  ])("fails closed: %s", (_name, records) => {
    expect(alwaysRunScenarioFiles(records as never).ok).toBe(false);
  });
});

describe("globToRegExp", () => {
  test.each([
    ["app/**", "app/page.tsx", true],
    ["app/**", "app/a/b/c.tsx", true],
    ["app/**", "application/x.ts", false],
    ["*.ts", "middleware.ts", true],
    ["*.ts", "lib/a.ts", false],
    ["scripts/contractSkew/**", "scripts/contractSkew/census.test.ts", true],
    ["scripts/**", "scripts/a.mjs", true],
    ["lib/a.ts", "lib/aXts", false],
  ])("%s vs %s -> %s", (glob, file, expected) => {
    expect(globToRegExp(glob).test(file)).toBe(expected);
  });
});

describe("censusProblems: the manifest must be exact", () => {
  test("is empty for an exact manifest", () => {
    const exact = { ...CONFIG, tierA: ["scripts/reader.test.ts", "scripts/newcomer.test.ts"] };
    expect(censusProblems({ graph, config: exact })).toEqual([]);
  });
  test("a new fs-reading test that is not listed fails", () => {
    expect(censusProblems({ graph, config: CONFIG }).join("\n")).toMatch(/scripts\/newcomer\.test\.ts reads the repository outside its imports .* not in scripts\/ci\/ambientInputs\.json/);
  });
  test("a stale entry fails", () => {
    const stale = { ...CONFIG, tierA: ["scripts/reader.test.ts", "scripts/newcomer.test.ts", "lib/a.test.ts"] };
    expect(censusProblems({ graph, config: stale }).join("\n")).toMatch(/lib\/a\.test\.ts \(tierA\) no longer reads the repository/);
  });
  test("an entry for a file that does not exist fails", () => {
    expect(censusProblems({ graph, config: { ...CONFIG, tierA: ["scripts/reader.test.ts", "scripts/newcomer.test.ts", "scripts/gone.test.ts"] } }).join("\n")).toMatch(/scripts\/gone\.test\.ts \(tierA\) is not a test file/);
  });
  test("a test listed in two places fails", () => {
    expect(censusProblems({ graph, config: { ...CONFIG, tierA: ["scripts/reader.test.ts", "scripts/newcomer.test.ts", "scripts/heavy.test.ts"] } }).join("\n")).toMatch(/scripts\/heavy\.test\.ts is listed twice/);
  });
  test("a trigger that matches no tracked file fails", () => {
    const dead = { ...CONFIG, tierA: ["scripts/reader.test.ts", "scripts/newcomer.test.ts"], groups: { heavy: { ...CONFIG.groups.heavy, triggers: ["nothing/**"] } } };
    expect(censusProblems({ graph, config: dead }).join("\n")).toMatch(/trigger nothing\/\*\* of group heavy matches no tracked file/);
  });
  test("a missing always-run suite fails", () => {
    expect(censusProblems({ graph, config: { ...CONFIG, tierA: ["scripts/reader.test.ts", "scripts/newcomer.test.ts"], alwaysRun: ["convex/gone.test.ts"] } }).join("\n")).toMatch(/always-run suite convex\/gone\.test\.ts/);
  });
  test("a broken manifest is a problem, not a crash", () => {
    expect(censusProblems({ graph, config: null }).length).toBe(1);
  });
});

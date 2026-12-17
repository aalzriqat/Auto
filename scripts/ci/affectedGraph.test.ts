/**
 * SCRUM-1149 phase 2(c): the static graph of the `affected` unit-test selection.
 * Synthetic repositories only (the real tree is covered by scripts/ci/affectedRealTreeCheck.mjs, run by the non-required shadow job).
 */
import { describe, expect, test } from "vitest";
import { buildGraph, compareCodeUnits, isCensusTest, isOutsideGraph } from "./affectedGraph.mjs";
import { alwaysRunScenarioFiles, selectAffected } from "./affectedSelection.mjs";

const repo = (files: Record<string, string>) => buildGraph(Object.entries(files).map(([path, source]) => ({ path, source })));
const testsOf = (graph: ReturnType<typeof repo>, file: string) => [...(graph.reverse.get(file) ?? [])].sort(compareCodeUnits);

describe("isCensusTest and isOutsideGraph follow vitest's include and exclude", () => {
  test.each([
    ["convex/payroll.test.ts", true],
    ["components/A.test.tsx", true],
    ["scripts/ci/x.test.mjs", false],
    ["lib/colorUtils.ts", false],
    ["apps/mobile/src/a.test.ts", false],
    ["packages/shared/src/a.test.ts", false],
    [".claude/worktrees/x/a.test.ts", false],
    ["node_modules/x/a.test.ts", false],
  ])("%s -> %s", (file, expected) => {
    expect(isCensusTest(file)).toBe(expected);
  });

  test("apps, packages and .claude are outside the graph", () => {
    expect(["apps/mobile/a.ts", "packages/shared/src/a.ts", ".claude/x.ts", "lib/a.ts"].map(isOutsideGraph)).toEqual([true, true, true, false]);
  });
});

describe("time budget", () => {
  test("a deadline in the past makes the graph build throw instead of running on", () => {
    expect(() => buildGraph([{ path: "lib/a.ts", source: "export {};" }], { deadline: Date.now() - 1 })).toThrow("affected graph exceeded its time budget");
  });
  test("no deadline, or a far one, builds normally", () => {
    expect(buildGraph([{ path: "lib/a.test.ts", source: "export {};" }], { deadline: Date.now() + 60_000 }).tests).toEqual(["lib/a.test.ts"]);
  });
});

// The scan runs in the REQUIRED census even with the switch off, so no source text may make it slow: comments are
// masked in one linear pass and the flag regexes have no nested quantifiers.
describe("pathological sources scan in linear time", () => {
  const big = (n: number) => "/**/ ".repeat(n);
  const PATHOLOGICAL: Array<[string, string]> = [
    ["the repeated-comment gap between import and the specifier", "import " + "/**/ ".repeat(24) + "sentinel"],
    ["a long run of empty block comments", `${big(200_000)}export {};`],
    ["an unterminated block comment", `import x from "./a"; /* ${"/* ".repeat(100_000)}`],
    ["an unterminated line comment, no newline", `// ${"x".repeat(500_000)}`],
    ["deeply repeated whitespace after import", `import${" \t\n".repeat(150_000)}sentinel`],
    ["repeated import( with an unterminated template", "import(`".repeat(20_000)],
    ["repeated unterminated quotes", `"'\`${"\"' ".repeat(100_000)}`],
    ["repeated require with comments", "require" + "/**/ ".repeat(50_000)],
    ["a glob call with its closing paren inside a comment, repeated (Codex round 3)", 'import.meta.glob(; /* ) */ '.repeat(20_000)],
    ["new URL( repeated with no closing paren", "new URL(".repeat(200_000)],
    ["many import.meta.glob( and no paren at all", "import.meta.glob(".repeat(200_000)],
  ];
  test.each(PATHOLOGICAL)("%s", (_name, source) => {
    const started = Date.now();
    buildGraph([{ path: "lib/p.test.ts", source }], { deadline: Date.now() + 10_000 });
    expect(Date.now() - started).toBeLessThan(1_000);
  });

  test("the deadline is honoured even by the adversarial input (it never gets that far)", () => {
    expect(() => buildGraph([{ path: "lib/p.test.ts", source: PATHOLOGICAL[0][1] }], { deadline: Date.now() - 1 })).toThrow("time budget");
  });

  test("a harness glob followed later by new URL(...) is still the harness, not an opaque loader (cursor per scan)", () => {
    const source = 'const t = convexTest(schema, import.meta.glob("./**/*.*s"));\nawait fetch(new URL(address));\nawait fetch(new URL(other));\n';
    expect(repo({ "convex/x.test.ts": source }).ambient.has("convex/x.test.ts")).toBe(false);
  });

  test("a regex literal that looks like a comment opener does not hide code (escape handling, and the raw scan still runs)", () => {
    const source = 'const re = /\\/*/;\nimport fs from "node:fs";\nexport { re, fs };\n';
    expect(repo({ "lib/a.test.ts": source }).ambient.has("lib/a.test.ts")).toBe(true);
    // A class like [/*] IS misread as a comment opener; the raw scan sees the import on the same line anyway.
    expect(repo({ "lib/b.test.ts": 'const re = /[/*]/; import fs from "node:fs"; /* end */' }).ambient.has("lib/b.test.ts")).toBe(true);
  });

  test("an unterminated block comment or template makes the file ambient: the scan does not guess", () => {
    expect(repo({ "lib/a.test.ts": "export {};\n/* never closed" }).ambient.has("lib/a.test.ts")).toBe(true);
    expect(repo({ "lib/b.test.ts": "const s = `never closed;\nexport {};" }).ambient.has("lib/b.test.ts")).toBe(true);
    expect(repo({ "lib/c.test.ts": "export {};\n// only a line comment, no newline" }).ambient.has("lib/c.test.ts")).toBe(false);
  });

  test("masking keeps the detection: a comment-spaced import is still seen, a commented-out one is not", () => {
    expect(repo({ "lib/a.test.ts": 'import /* x */ fs from /* y */ "node:fs";' }).ambient.has("lib/a.test.ts")).toBe(true);
    expect(repo({ "lib/a.test.ts": '// import fs from "node:fs";\n/* import("x") */ export {};' }).ambient.has("lib/a.test.ts")).toBe(false);
    expect(repo({ "lib/a.test.ts": 'const u = "//"; import fs from "node:fs";' }).ambient.has("lib/a.test.ts")).toBe(true);
  });
});

describe("import edges", () => {
  test("a relative import, an @/ alias, a .js specifier for a .ts file and a directory index all resolve", () => {
    const graph = repo({
      "lib/a.ts": "export const a = 1;",
      "lib/b.ts": "export const b = 1;",
      "lib/c.ts": "export const c = 1;",
      "lib/d/index.ts": "export const d = 1;",
      "lib/a.test.ts": 'import { a } from "./a"; import { b } from "@/lib/b"; import { c } from "./c.js"; import { d } from "./d";',
    });
    for (const file of ["lib/a.ts", "lib/b.ts", "lib/c.ts", "lib/d/index.ts"]) expect(testsOf(graph, file), file).toEqual(["lib/a.test.ts"]);
  });

  test("a change reaches a test through a chain of imports", () => {
    const graph = repo({
      "lib/leaf.ts": "export const x = 1;",
      "lib/mid.ts": 'import { x } from "./leaf"; export const y = x;',
      "components/Top.tsx": 'import { y } from "../lib/mid"; export const Top = y;',
      "components/Top.test.tsx": 'import { Top } from "./Top";',
      "components/Other.test.tsx": "export {};",
    });
    expect(testsOf(graph, "lib/leaf.ts")).toEqual(["components/Top.test.tsx"]);
  });

  test("vi.mock and dynamic literal imports are edges too (any quoted relative path is)", () => {
    const graph = repo({
      "lib/m.ts": "export const m = 1;",
      "lib/n.ts": "export const n = 1;",
      "lib/x.test.ts": 'vi.mock("./m"); const n = await import("./n");',
    });
    expect(testsOf(graph, "lib/m.ts")).toEqual(["lib/x.test.ts"]);
    expect(testsOf(graph, "lib/n.ts")).toEqual(["lib/x.test.ts"]);
  });

  test("an import of a file that no longer exists keeps a dangling edge, so deleting it selects the importer", () => {
    const graph = repo({ "lib/gone.test.ts": 'import { g } from "./gone";' });
    expect(testsOf(graph, "lib/gone.ts")).toEqual(["lib/gone.test.ts"]);
  });

  test("apps/ and packages/ files are not nodes", () => {
    const graph = repo({ "apps/mobile/a.ts": "export {};", "lib/a.test.ts": "export {};" });
    expect(graph.fileSet.has("apps/mobile/a.ts")).toBe(false);
  });
});

describe("convex references", () => {
  const files = {
    "convex/payroll.ts": "export const run = 1;",
    "convex/hr/leave.ts": "export const take = 1;",
    "convex/hr.ts": "export const root = 1;",
    "convex/untouched.ts": "export const u = 1;",
    "convex/http.ts": "export default {};",
  };

  test("api.<module>.<fn> and internal.<dir>.<module>.<fn> name the module files", () => {
    const graph = repo({
      ...files,
      "convex/payroll.test.ts": 'const t = convexTest(schema, import.meta.glob("./**/*.*s")); await t.mutation(api.payroll.run, {}); await t.action(internal.hr.leave.take, {});',
    });
    expect(testsOf(graph, "convex/payroll.ts")).toEqual(["convex/payroll.test.ts"]);
    expect(testsOf(graph, "convex/hr/leave.ts")).toEqual(["convex/payroll.test.ts"]);
    expect(testsOf(graph, "convex/hr.ts")).toEqual(["convex/payroll.test.ts"]);
  });

  test("the convex-test glob is NOT an edge: a module nothing references is selected by no test", () => {
    const graph = repo({ ...files, "convex/payroll.test.ts": 'convexTest(schema, import.meta.glob("./**/*.*s")); api.payroll.run;' });
    expect(testsOf(graph, "convex/untouched.ts")).toEqual([]);
  });

  test("a reference from a source file reaches every test that imports that file", () => {
    const graph = repo({
      ...files,
      "convex/orchestrator.ts": 'await ctx.scheduler.runAfter(0, internal.payroll.run, {});',
      "convex/orchestrator.test.ts": 'import { orchestrate } from "./orchestrator";',
    });
    expect(testsOf(graph, "convex/payroll.ts")).toEqual(["convex/orchestrator.test.ts"]);
  });

  test("a reference to a module that no longer exists keeps its edge, so deleting the module selects its callers", () => {
    const graph = repo({ "convex/x.test.ts": "await t.mutation(api.removed.run, {}); await t.query(api.hr.gone.list, {});" });
    expect(testsOf(graph, "convex/removed.ts")).toEqual(["convex/x.test.ts"]);
    expect(testsOf(graph, "convex/hr/gone.ts")).toEqual(["convex/x.test.ts"]);
  });

  test('a "module:fn" string names the module (function handles and scheduler paths)', () => {
    const graph = repo({ ...files, "convex/x.test.ts": 'const ref = makeFunctionReference("payroll:run");' });
    expect(testsOf(graph, "convex/payroll.ts")).toEqual(["convex/x.test.ts"]);
  });

  test("a convex-test file that calls .fetch( reaches convex/http.ts", () => {
    const graph = repo({
      ...files,
      "convex/hooks.test.ts": 'convexTest(schema, import.meta.glob("./**/*.*s")); await t.fetch("/webhook", { method: "POST" });',
      "convex/other.test.ts": 'convexTest(schema, import.meta.glob("./**/*.*s")); api.payroll.run;',
    });
    expect(testsOf(graph, "convex/http.ts")).toEqual(["convex/hooks.test.ts"]);
  });
});

describe("ambient tests: those that can reach the repository outside their imports", () => {
  const ambientReason = (source: string, extra: Record<string, string> = {}) =>
    repo({ "scripts/a.test.ts": source, "convex/seed.ts": "export {};", ...extra }).ambient.get("scripts/a.test.ts")?.[0]?.split(":")[0];

  test.each([
    ['import fs from "node:fs";', "fs-or-process"],
    ['import { readFileSync } from "fs";', "fs-or-process"],
    ['const fs = require("fs/promises");', "fs-or-process"],
    ['import { execFileSync } from "node:child_process";', "fs-or-process"],
    ['import glob from "fast-glob";', "fs-or-process"],
    ["const m = await import(modulePath);", "opaque-loader"],
    // comments between the tokens of an import must not hide it
    ["const m = await import /* hidden */ (modulePath);", "opaque-loader"],
    ["const m = await import(/* webpackIgnore: true */ modulePath);", "opaque-loader"],
    ["const m = await import(\n  // note\n  modulePath);", "opaque-loader"],
    ["const m = await import(/* c */ `./mods/${name}.ts`);", "opaque-loader"],
    ["const m = require /* c */ (modulePath);", "opaque-loader"],
    ['import fs from /* c */ "node:fs";', "fs-or-process"],
    ['const fs = require /* c */ ("fs");', "fs-or-process"],
    ["const m = await import(`./mods/${name}.ts`);", "opaque-loader"],
    ['import text from "./x.txt?raw";', "opaque-loader"],
    ['const u = new URL("./data.json", import.meta.url);', "opaque-loader"],
    ['const r = createRequire(import.meta.url);', "opaque-loader"],
    ['const all = import.meta.glob("./**/*.json", { eager: true });', "opaque-loader"],
    ['const all = import.meta.glob("../**/*.*s");', "opaque-loader"],
    ["await t.query(api[moduleName].list, {});", "computed-convex-reference"],
    ['import { api as generated } from "../convex/_generated/api";', "computed-convex-reference"],
    ["const refs = api;", "computed-convex-reference"],
  ])("%j", (source, reason) => {
    expect(ambientReason(source)).toBe(reason);
  });

  test.each([
    ['convexTest(schema, import.meta.glob("./**/*.*s"));'],
    ['const m = await import(/* a literal behind a comment */ "./x");'],
    ['import type { api as ApiRef } from "../convex/_generated/api";'],
    ["// reads fs: import fs from \"node:fs\"\nexport {};"],
    [" * import(x) in a doc comment\nexport {};"],
    ["const y = api.payroll.run;"],
  ])("not ambient: %s", (source) => {
    const graph = repo({ "convex/a.test.ts": source, "convex/payroll.ts": "export {};" });
    expect(graph.ambient.has("convex/a.test.ts")).toBe(false);
  });

  test("the convex-test glob over convex/ is the harness, not an opaque loader; a glob over the repository root is", () => {
    const harness = repo({ "convex/hr/a.test.ts": 'convexTest(schema, import.meta.glob("./../**/*.*s"));' });
    expect(harness.ambient.has("convex/hr/a.test.ts")).toBe(false);
    const wide = repo({ "convex/hr/a.test.ts": 'convexTest(schema, import.meta.glob("../../**/*.*s"));' });
    expect(wide.ambient.has("convex/hr/a.test.ts")).toBe(true);
  });

  test("a component glob over a convex package under node_modules is the harness (only the lockfile changes it)", () => {
    const graph = repo({ "test-utils/h.test.ts": 'const m = import.meta.glob(\n  "../node_modules/@convex-dev/aggregate/src/component/**/*.ts",\n);' });
    expect(graph.ambient.has("test-utils/h.test.ts")).toBe(false);
  });

  test("the flag is inherited through the import closure, not only from the test file", () => {
    const graph = repo({
      "lib/reader.ts": 'import fs from "node:fs"; export const r = () => fs.readdirSync(".");',
      "lib/x.test.ts": 'import { r } from "./reader";',
      "lib/y.test.ts": "export {};",
    });
    expect([...graph.ambient.keys()]).toEqual(["lib/x.test.ts"]);
  });

  test("the generated api file is the reference machinery, not a computed reference", () => {
    const graph = repo({
      "convex/_generated/api.js": "export const api = anyApi; export const internal = anyApi;",
      "convex/a.test.ts": 'import { api } from "./_generated/api"; api.payroll.run;',
      "convex/payroll.ts": "export {};",
    });
    expect(graph.ambient.has("convex/a.test.ts")).toBe(false);
  });
});

// Sonar S2871: every sort has an explicit comparator, and it must keep the default order EXACTLY (not localeCompare).
// An independent oracle for the default order: insertion sort with `<` (UTF-16 code units), no Array.prototype.sort.
const referenceSort = (values: string[]) => {
  const out: string[] = [];
  for (const value of values) {
    let at = out.length;
    while (at > 0 && out[at - 1] > value) at--;
    out.splice(at, 0, value);
  }
  return out;
};
// Hand-written code-unit order: upper case before lower case, non-ASCII last.
const MIXED_SORTED = ["B.test.ts", "Z.test.ts", "a.test.ts", "b.test.ts", "é.test.ts"];

describe("compareCodeUnits keeps the default sort order", () => {
  const SAMPLE = ["b", "B", "a", "A", "é", "E", "ä", "Z", "z", "10", "9", "2", "_", "~", "-", "lib/a.test.ts", "lib/B.test.ts", "lib/é.test.ts", "lib/Z.test.ts", "😀", "\uFF21", "ß", "ǅ", ""];
  test("the comparator orders a mixed-case, non-ASCII sample exactly like sort()", () => {
    expect([...SAMPLE].sort(compareCodeUnits)).toEqual(referenceSort(SAMPLE));
    expect([...SAMPLE].reverse().sort(compareCodeUnits)).toEqual(referenceSort(SAMPLE));
    expect(["a", "B"].sort(compareCodeUnits)).toEqual(["B", "a"]);
    expect(["a", "B"].sort((x, y) => x.localeCompare(y))).toEqual(["a", "B"]);
  });

  test("buildGraph lists census tests in default order", () => {
    const names = ["lib/é.test.ts", "lib/b.test.ts", "lib/B.test.ts", "lib/Z.test.ts", "lib/a.test.ts"];
    const graph = buildGraph(names.map((path) => ({ path, source: "export {};" })));
    expect(graph.tests).toEqual(MIXED_SORTED.map((f) => `lib/${f}`));
  });

  test("alwaysRunScenarioFiles lists files in default order", () => {
    const files = ["convex/é.test.ts", "convex/b.test.ts", "convex/B.test.ts", "convex/a.test.ts"];
    const records = files.map((file, i) => ({ id: `s${i}`, domain: "money", level: "backend", status: "active", impl: { file, testName: "t" } }));
    expect(alwaysRunScenarioFiles(records)).toEqual({ ok: true, files: ["convex/B.test.ts", "convex/a.test.ts", "convex/b.test.ts", "convex/é.test.ts"] });
  });

  test("selectAffected lists tests and unlisted ambient tests in default order", () => {
    const fsSource = 'import { existsSync } from "node:fs";\nexport const ok = existsSync("x");\n';
    const names = ["lib/é.test.ts", "lib/b.test.ts", "lib/B.test.ts", "lib/a.test.ts"];
    const graph = buildGraph([{ path: "lib/x.ts", source: "export {};" }, ...names.map((path) => ({ path, source: fsSource }))]);
    const config = { version: 1, alwaysRun: [], groups: {}, tierA: [] };
    const result = selectAffected({ graph, changed: [{ status: "M", path: "lib/x.ts" }], config, scenarioFiles: [] });
    if (!result.ok) throw new Error(result.reason);
    const expected = ["lib/B.test.ts", "lib/a.test.ts", "lib/b.test.ts", "lib/é.test.ts"];
    expect(result.unlistedAmbient).toEqual(expected);
    expect(result.tests).toEqual(expected);
  });
});

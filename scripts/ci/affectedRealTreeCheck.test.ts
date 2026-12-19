/**
 * SCRUM-1149 phase 2(c): the real-tree census lives in scripts/ci/affectedRealTreeCheck.mjs and runs only in the
 * non-required affected-shadow-check job. THIS file never reads the real repository: every case below builds a
 * small synthetic checkout in a temp dir, so its outcome cannot depend on what other pull requests add.
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { main, REAL_TREE_MUTATIONS, runChecks } from "./affectedRealTreeCheck.mjs";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

const SCENARIO = { id: "m", domain: "money", level: "backend", status: "active", impl: { file: "convex/money.test.ts", testName: "t" } };
const MANIFEST = { version: 1, alwaysRun: [], groups: { lib: { reason: "r", triggers: ["lib/**"], tests: [] } }, tierA: [] as string[] };
const MUTATIONS = [["a lib file", "M", "lib/a.ts", "lib/a.test.ts"]] as typeof REAL_TREE_MUTATIONS;

function fixture(extra: Record<string, string> = {}, manifest: object = MANIFEST) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "census-fixture-"));
  roots.push(root);
  const files: Record<string, string> = {
    "vitest.config.ts": "export default {};\n",
    "lib/a.ts": "export const a = 1;\n",
    "lib/a.test.ts": 'import { a } from "./a";\n',
    "lib/b.ts": "export const b = 1;\n",
    "lib/b.test.ts": 'import { b } from "./b";\n',
    "convex/money.test.ts": "export {};\n",
    "regression/scenarios/money/m.scenario.json": JSON.stringify(SCENARIO),
    "scripts/ci/ambientInputs.json": JSON.stringify(manifest),
    ...extra,
  };
  for (const [file, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), text);
  }
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", "-c", "core.autocrlf=false", ...args], { cwd: root, encoding: "utf8" });
  git("init", "-q", "-b", "main");
  git("add", ".");
  git("commit", "-q", "-m", "fixture");
  return root;
}

const FS_TEST = 'import { existsSync } from "node:fs";\nexport const ok = existsSync("package.json");\n';

describe("runChecks on a synthetic checkout", () => {
  test("a clean fixture has no errors and no warnings", async () => {
    const result = await runChecks({ root: fixture(), mutations: MUTATIONS });
    expect(result.errors).toEqual([]);
    expect(result.warnings).toEqual([]);
  });

  test("a new, unlisted, fs-reading test is a warning, never an error, and is still selected", async () => {
    const result = await runChecks({ root: fixture({ "lib/zz.test.ts": FS_TEST }), mutations: MUTATIONS });
    expect(result.errors).toEqual([]);
    expect(result.warnings.join("\n")).toContain("lib/zz.test.ts");
  });

  test("a stale manifest entry is a warning, never an error", async () => {
    const result = await runChecks({ root: fixture({}, { ...MANIFEST, tierA: ["lib/deleted.test.ts"] }), mutations: MUTATIONS });
    expect(result.errors).toEqual([]);
    expect(result.warnings.join("\n")).toContain("lib/deleted.test.ts");
  });

  test("a mutation whose covering test is not reached is an error", async () => {
    const result = await runChecks({ root: fixture(), mutations: [["wrong cover", "M", "lib/a.ts", "lib/b.test.ts"]] as typeof REAL_TREE_MUTATIONS });
    expect(result.errors.join("\n")).toContain("lib/b.test.ts is NOT selected");
  });

  test("a covering test that no longer exists is a warning about the table, not an error", async () => {
    const result = await runChecks({ root: fixture(), mutations: [["gone", "M", "lib/a.ts", "lib/gone.test.ts"]] as typeof REAL_TREE_MUTATIONS });
    expect(result.errors).toEqual([]);
    expect(result.warnings.join("\n")).toContain("lib/gone.test.ts");
  });

  test("an always-run scenario file that is not a test file in the tree is an error", async () => {
    const root = fixture({ "regression/scenarios/money/n.scenario.json": JSON.stringify({ ...SCENARIO, id: "n", impl: { file: "convex/missing.test.ts", testName: "t" } }) });
    expect((await runChecks({ root, mutations: MUTATIONS })).errors.join("\n")).toContain("convex/missing.test.ts");
  });
});

describe("the CLI runs the graph in a child process with a hard bound", () => {
  const SCRIPTS = path.resolve(__dirname, "..");
  const copyOf = (spin: boolean) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "census-copy-"));
    roots.push(dir);
    fs.mkdirSync(path.join(dir, "scripts", "ci"), { recursive: true });
    fs.copyFileSync(path.join(SCRIPTS, "trustedGit.mjs"), path.join(dir, "scripts", "trustedGit.mjs"));
    for (const name of ["affectedRealTreeCheck.mjs", "unitTestSelection.mjs", "affectedPlan.mjs", "affectedSelection.mjs", "affectedGraph.mjs"]) {
      fs.copyFileSync(path.join(SCRIPTS, "ci", name), path.join(dir, "scripts", "ci", name));
    }
    if (spin) fs.appendFileSync(path.join(dir, "scripts", "ci", "affectedGraph.mjs"), "\nwhile (true) {}\n");
    return path.join(dir, "scripts", "ci", "affectedRealTreeCheck.mjs");
  };
  const run = (script: string, root: string, timeoutMs: string) => {
    const result = execFileSync(process.execPath, [script, "--root", root], { cwd: root, encoding: "utf8", timeout: 40_000, env: { ...process.env, AUTOFLOW_AFFECTED_CENSUS_TIMEOUT_MS: timeoutMs } });
    return result;
  };

  test("a graph that spins forever is killed at the timeout and reported as no data (exit 0)", () => {
    const started = Date.now();
    const out = run(copyOf(true), fixture(), "1500");
    expect(Date.now() - started).toBeLessThan(15_000);
    expect(out).toContain("No data");
    expect(out).toContain("::warning title=Affected census::no data");
  });

  test("a healthy run reports warnings as annotations and exits 0", () => {
    const out = run(copyOf(false), fixture({ "lib/zz.test.ts": FS_TEST }), "60000");
    expect(out).toContain("::warning title=Affected census::");
    expect(out).toContain("lib/zz.test.ts");
  });

  test("the mutation table of the real tree is data in the script, not an assertion in the required suite", () => {
    expect(REAL_TREE_MUTATIONS.length).toBeGreaterThan(10);
    expect(typeof main).toBe("function");
  });
});

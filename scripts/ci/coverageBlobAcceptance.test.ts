/**
 * SCRUM-1149: a slice's blobs are accepted if and only if the real `vitest --merge-reports`
 * accepts them, because the slice runs it (scripts/ci/vitestGate.mjs) before turning the
 * blobs into a slice map. A hand-written copy of Vitest's rules was tried and replaced: it
 * missed one more field in each of four review rounds. So this file does NOT list
 * Vitest's rules; it proves (1) that a sample of malformed blobs, including every shape a
 * reviewer found, is refused because Vitest itself exits non-zero in the gate, (2) that the
 * gate fails closed, and (3) the rules that are deliberately stricter than Vitest.
 */
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { flatten, reportOf, fileCoverage, mapOf, type Json, type Report, TEST_RUN } from "./coverageBlobFixture";
import { installedVitestVersion, writeSliceMap } from "./coverageMaps.mjs";
import { assertVitestAccepts, lockedVitestVersion } from "./vitestGate.mjs";

const ROOT = process.cwd();
const scratch: string[] = [];
const temp = (prefix: string, parent = os.tmpdir()) => {
  const directory = mkdtempSync(path.join(parent, prefix));
  scratch.push(directory);
  return directory;
};
afterAll(() => {
  for (const directory of scratch.splice(0)) rmSync(directory, { recursive: true, force: true });
});

const file = (r: Report) => r[1][0];
const tasks = (r: Report) => file(r).tasks as Json[];
const test0 = (r: Report) => tasks(r)[0];
const graph = (r: Report) => ((r[5] as Json)[""] as Json).environments as Json;
const ssr = (r: Report) => graph(r).ssr as { modules: unknown[][] };

type Case = { name: string; accepted: boolean; mutate: (report: Report) => void };
const CASES: Case[] = [
  // The two shapes of the last review round.
  { name: "module graph with a null module (Codex)", accepted: false, mutate: (r) => void (ssr(r).modules = [null as never]) },
  { name: "module graph whose imported-id list is null (Codex)", accepted: false, mutate: (r) => void (ssr(r).modules[0][3] = null) },
  { name: "a suite whose tasks contain itself (Codex)", accepted: false, mutate: (r) => void (file(r).tasks = [file(r)]) },
  // A sample of the earlier shapes.
  { name: "test file list [null]", accepted: false, mutate: (r) => void (r[1] = [null as never]) },
  { name: "test file filepath is a number", accepted: false, mutate: (r) => void (file(r).filepath = 5) },
  { name: "test file meta is null", accepted: false, mutate: (r) => void (file(r).meta = null) },
  { name: "test file tasks is [null]", accepted: false, mutate: (r) => void (file(r).tasks = [null]) },
  { name: "test file itself failed", accepted: false, mutate: (r) => void (file(r).result = { state: "fail", errors: [{ message: "x" }] }) },
  { name: "test annotations is null", accepted: false, mutate: (r) => void (test0(r).annotations = null) },
  { name: "test logs [null]", accepted: false, mutate: (r) => void (test0(r).logs = [null]) },
  { name: "errors list holds a string", accepted: false, mutate: (r) => void (r[2] = ["x"]) },
  { name: "environment external entry that is a number", accepted: false, mutate: (r) => void (((r[5] as Json)[""] as Json).external = [5]) },
  { name: "version is another one", accepted: false, mutate: (r) => void (r[0] = "0.0.1") },
  // Accepted by Vitest, so accepted by the gate (and nothing else here refuses them).
  { name: "unmodified blob", accepted: true, mutate: () => undefined },
  { name: "task without id", accepted: true, mutate: (r) => void delete test0(r).id },
  { name: "a test failed inside a passed file", accepted: true, mutate: (r) => void (test0(r).result = { state: "fail", errors: [{ message: "x" }] }) },
  { name: "test logs is a string", accepted: true, mutate: (r) => void (test0(r).logs = "x") },
  { name: "execution time is a string", accepted: true, mutate: (r) => void (r[4] = "x") },
  { name: "a seventh report position", accepted: true, mutate: (r) => void r.push({}) },
];

describe("the gate is Vitest itself: a blob is accepted if and only if `vitest --merge-reports` accepts it", () => {
  const vitestBin = path.join(ROOT, "node_modules", "vitest", "vitest.mjs");
  const cleanEnv = () => {
    const env: NodeJS.ProcessEnv = { ...process.env, NODE_ENV: "test" };
    for (const key of Object.keys(env)) if (key.startsWith("VITEST") || key === "NODE_V8_COVERAGE") delete env[key];
    return env;
  };
  const run = (fixture: string, args: string[]) => spawnSync(process.execPath, [vitestBin, ...args, "--root", fixture], { cwd: ROOT, env: cleanEnv(), encoding: "utf8" });
  let fixture = "";
  let realText = "";

  /** Decodes a `flatted` blob: the report array with every reference resolved (cycles kept). */
  function decode(text: string): Report {
    const flat = JSON.parse(text) as unknown[];
    const memo = new Map<number, unknown>();
    const resolve = (index: number): unknown => {
      const raw = flat[index];
      if (raw === null || typeof raw !== "object") return raw;
      if (memo.has(index)) return memo.get(index);
      const decoded: Record<string, unknown> | unknown[] = Array.isArray(raw) ? new Array(raw.length) : {};
      memo.set(index, decoded);
      for (const key of Object.keys(raw)) {
        const child = (raw as Record<string, unknown>)[key];
        (decoded as Record<string, unknown>)[key] = typeof child === "string" ? resolve(Number(child)) : child;
      }
      return decoded;
    };
    return resolve(0) as Report;
  }

  beforeAll(() => {
    // Inside the repository so the coverage provider resolves; *.spec.js, so no census (`*.test.ts`) can pick it up.
    fixture = temp(".coverage-blob-gate-", ROOT);
    writeFileSync(path.join(fixture, "a.js"), "export function a(x) {\n  if (x > 0) {\n    return 1;\n  }\n  return 2;\n}\n");
    writeFileSync(path.join(fixture, "vitest.config.mjs"), "export default {};\n");
    writeFileSync(path.join(fixture, "one.spec.js"), "import { test, expect } from 'vitest';\nimport { a } from './a.js';\ntest('positive', () => expect(a(1)).toBe(1));\n");
    const made = run(fixture, ["run", "one.spec.js", "--reporter=blob", `--outputFile.blob=${path.join(fixture, "original", "unit-batch-1.json")}`, "--coverage", "--coverage.provider=v8", "--coverage.include=*.js", `--coverage.reportsDirectory=${path.join(fixture, "c0")}`]);
    expect(made.status, `${made.stdout}\n${made.stderr}`).toBe(0);
    realText = readFileSync(path.join(fixture, "original", readdirSync(path.join(fixture, "original"))[0]), "utf8");
  }, 120_000);

  /** Runs the gate on `report` as one blob; true when it accepts. */
  function gateAccepts(report: Report): boolean {
    const dir = path.join(fixture, "variant");
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, "unit-batch-1.json"), flatten(report));
    const quiet = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    try {
      assertVitestAccepts({ root: ROOT, blobDir: dir, project: fixture });
      return true;
    } catch {
      return false;
    } finally {
      quiet.mockRestore();
    }
  }

  test.each(CASES)("$name", ({ accepted, mutate }) => {
    const report = decode(realText);
    mutate(report);
    expect(gateAccepts(report)).toBe(accepted);
    // The same decision from real Vitest, run by hand: the gate adds nothing and removes nothing.
    const dir = path.join(fixture, "variant");
    const direct = run(fixture, [`--merge-reports=${dir}`, "--coverage.enabled=false", "--reporter=dot"]);
    expect(direct.status === 0).toBe(accepted);
  }, 60_000);

  test("the gate refuses when Vitest exits non-zero, and says why", () => {
    const report = decode(realText);
    file(report).tasks = [null];
    const dir = path.join(fixture, "variant");
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, "unit-batch-1.json"), flatten(report));
    const quiet = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    try {
      expect(() => assertVitestAccepts({ root: ROOT, blobDir: dir, project: fixture, label: "slice 7/24 (unit)" })).toThrow(/exited 1 on the blobs of slice 7\/24 \(unit\); refusing the slice/);
      expect(quiet).toHaveBeenCalled(); // Vitest's own output is printed
    } finally {
      quiet.mockRestore();
    }
  }, 60_000);

  test("fail closed: a spawn failure refuses instead of passing", () => {
    expect(() => assertVitestAccepts({ root: ROOT, blobDir: fixture, project: fixture, node: path.join(fixture, "no-such-node") })).toThrow(/could not run/);
  });

  test("fail closed: a missing Vitest refuses instead of passing", () => {
    expect(() => assertVitestAccepts({ root: temp("no-vitest-"), blobDir: fixture })).toThrow(/Vitest is not installed/);
  });

  test("fail closed: a Vitest that is not the version the lockfile pins refuses", () => {
    const root = temp("wrong-vitest-");
    mkdirSync(path.join(root, "node_modules", "vitest"), { recursive: true });
    writeFileSync(path.join(root, "node_modules", "vitest", "vitest.mjs"), "process.exit(0);\n");
    writeFileSync(path.join(root, "node_modules", "vitest", "package.json"), JSON.stringify({ version: "0.0.1" }));
    writeFileSync(path.join(root, "pnpm-lock.yaml"), "packages:\n\n  vitest@4.1.9:\n    resolution: {}\n");
    expect(() => assertVitestAccepts({ root, blobDir: fixture })).toThrow(/not the version pnpm-lock.yaml pins \(4\.1\.9\)/);
  });

  test("fail closed: a lockfile with no or several Vitest versions refuses", () => {
    const root = temp("lock-vitest-");
    writeFileSync(path.join(root, "pnpm-lock.yaml"), "packages:\n\n  vitest@4.1.9:\n    a: b\n\n  vitest@4.2.0:\n    a: b\n");
    expect(() => lockedVitestVersion(root)).toThrow(/resolves 2 Vitest versions/);
    writeFileSync(path.join(root, "pnpm-lock.yaml"), "packages: {}\n");
    expect(() => lockedVitestVersion(root)).toThrow(/resolves 0 Vitest versions/);
  });

  test("the gate runs the version the repository lockfile pins", () => {
    expect(lockedVitestVersion(ROOT)).toBe(installedVitestVersion(ROOT));
  });
});

describe("rules deliberately stricter than `vitest --merge-reports` (the writer, after the gate)", () => {
  const refuses = (report: Report) => {
    const blobDir = temp("blob-stricter-");
    writeFileSync(path.join(blobDir, "unit-batch-1.json"), flatten(report));
    try {
      writeSliceMap({ mode: "unit", slice: 1, sliceCount: 1, blobDir, expectedBlobs: ["unit-batch-1.json"], mapDir: temp("blob-stricter-maps-"), run: TEST_RUN });
      return false;
    } catch {
      return true;
    }
  };
  const covered = () => mapOf(fileCoverage("/r/a.ts", [1]));

  test("a real-shaped blob is accepted (the control)", () => {
    expect(refuses(reportOf(covered()))).toBe(false);
  });

  test.each([
    ["coverage is null", (r: Report) => void (r[3] = null)],
    ["coverage is an array", (r: Report) => void (r[3] = [])],
    ["coverage is empty", (r: Report) => void (r[3] = {})],
    ["a unit with no test file", (r: Report) => void (r[1] = [])],
    ["a unit whose files have no statement", (r: Report) => void (r[3] = mapOf({ ...fileCoverage("/r/a.ts", [1]), statementMap: {}, s: {} }))],
    ["a hit count that is not a safe integer", (r: Report) => void (r[3] = mapOf({ ...fileCoverage("/r/a.ts", [1]), s: { "0": 2 ** 53 } }))],
    ["a branch hit vector that does not fit its locations", (r: Report) => void (r[3] = mapOf({ ...fileCoverage("/r/a.ts", [1]), b: { "0": [1] } }))],
    ["a test file without a string path", (r: Report) => void (file(r).filepath = 5)],
  ])("refused although Vitest alone would not object: %s", (_name, mutate) => {
    const report = reportOf(covered());
    mutate(report);
    expect(refuses(report)).toBe(true);
  });
});

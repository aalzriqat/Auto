/**
 * SCRUM-1149: the slice writer accepts a blob if and only if `vitest --merge-reports`
 * would, for everything `--merge-reports` reads from it (rules and Vitest source
 * citations: scripts/ci/blobAcceptance.mjs). Each case breaks ONE field of a real-shaped
 * report and records the exit status the REAL `vitest --merge-reports` (4.1.9) gave on
 * it; the writer must refuse exactly those that exit 1. A subset is re-run live against
 * the installed Vitest below, which pins the table to the real behaviour.
 */
import { afterEach, describe, expect, test } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { flatten, reportOf, fileCoverage, mapOf, type Json, type Report } from "./coverageBlobFixture";
import { installedVitestVersion, writeSliceMap } from "./coverageMaps.mjs";

const ROOT = process.cwd();
const scratch: string[] = [];
const temp = (prefix: string, parent = os.tmpdir()) => {
  const directory = mkdtempSync(path.join(parent, prefix));
  scratch.push(directory);
  return directory;
};
afterEach(() => {
  for (const directory of scratch.splice(0)) rmSync(directory, { recursive: true, force: true });
});

type Mutate = (report: Report) => void;
type Case = { name: string; vitest: 0 | 1; mutate: Mutate; stricter?: string; live?: true };

const file = (r: Report) => r[1][0];
const tasks = (r: Report) => file(r).tasks as Json[];
const test0 = (r: Report) => tasks(r)[0];
/** The one test wrapped into a suite of `mode`. */
function nest(r: Report, mode: string, extra: Json = {}): { suite: Json; inner: Json } {
  const inner = test0(r);
  const suite: Json = { id: "s", name: "s", type: "suite", mode, meta: {}, file: file(r), tasks: [inner], tags: [], ...extra };
  file(r).tasks = [suite];
  return { suite, inner };
}
const loose = (value: unknown) => value as never;

const CASES: Case[] = [
  // ---- Vitest exits 1: the writer must refuse ----
  { name: "test file list [null] (Codex)", vitest: 1, live: true, mutate: (r) => void (r[1] = loose([null])) },
  { name: "test file list is empty", vitest: 1, mutate: (r) => void (r[1] = []) },
  { name: "test file list is an object", vitest: 1, mutate: (r) => void (r[1] = loose({})) },
  { name: "test file list is a string", vitest: 1, mutate: (r) => void (r[1] = loose("x")) },
  { name: "test file list is null", vitest: 1, mutate: (r) => void (r[1] = loose(null)) },
  { name: "test file without filepath", vitest: 1, mutate: (r) => void delete file(r).filepath },
  { name: "test file filepath is a number", vitest: 1, live: true, mutate: (r) => void (file(r).filepath = 5) },
  { name: "test file filepath is empty", vitest: 1, mutate: (r) => void (file(r).filepath = "") },
  { name: "test file without id", vitest: 1, mutate: (r) => void delete file(r).id },
  { name: "test file id is a number", vitest: 1, mutate: (r) => void (file(r).id = 5) },
  { name: "test file id is empty", vitest: 1, mutate: (r) => void (file(r).id = "") },
  { name: "test file without its file reference", vitest: 1, mutate: (r) => void delete file(r).file },
  { name: "test file without meta", vitest: 1, mutate: (r) => void delete file(r).meta },
  { name: "test file meta is null", vitest: 1, live: true, mutate: (r) => void (file(r).meta = null) },
  { name: "test file without tasks", vitest: 1, mutate: (r) => void delete file(r).tasks },
  { name: "test file tasks is null", vitest: 1, mutate: (r) => void (file(r).tasks = null) },
  { name: "test file tasks is [null]", vitest: 1, live: true, mutate: (r) => void (file(r).tasks = [null]) },
  { name: "test file tasks is [string]", vitest: 1, mutate: (r) => void (file(r).tasks = ["x"]) },
  { name: "test file itself failed", vitest: 1, live: true, mutate: (r) => void (file(r).result = { state: "fail", errors: [{ message: "x" }] }) },
  { name: "task without type", vitest: 1, mutate: (r) => void delete test0(r).type },
  { name: "task of an unknown type", vitest: 1, mutate: (r) => void (test0(r).type = "custom") },
  { name: "test without annotations", vitest: 1, mutate: (r) => void delete test0(r).annotations },
  { name: "test annotations is null", vitest: 1, live: true, mutate: (r) => void (test0(r).annotations = null) },
  { name: "test annotations is a string", vitest: 1, mutate: (r) => void (test0(r).annotations = "x") },
  { name: "test without artifacts", vitest: 1, mutate: (r) => void delete test0(r).artifacts },
  { name: "test without its file reference", vitest: 1, mutate: (r) => void delete test0(r).file },
  { name: "test logs [null]", vitest: 1, live: true, mutate: (r) => void (test0(r).logs = [null]) },
  { name: "test logs is a number", vitest: 1, mutate: (r) => void (test0(r).logs = 5) },
  { name: "test logs is true", vitest: 1, mutate: (r) => void (test0(r).logs = true) },
  { name: "test logs is an object", vitest: 1, mutate: (r) => void (test0(r).logs = {}) },
  { name: "test file logs [null]", vitest: 1, mutate: (r) => void (file(r).logs = [null]) },
  { name: "nested suite without a task list", vitest: 1, mutate: (r) => void delete nest(r, "run").suite.tasks },
  { name: "test annotations is null inside a running suite", vitest: 1, mutate: (r) => void (nest(r, "run").inner.annotations = null) },
  { name: "unknown task type inside a skipped suite", vitest: 1, mutate: (r) => void (nest(r, "skip").inner.type = "bogus") },
  { name: "null task inside a skipped suite", vitest: 1, mutate: (r) => void (nest(r, "skip").suite.tasks = [null]) },
  { name: "bad logs of a test inside a todo suite", vitest: 1, mutate: (r) => void (nest(r, "todo").inner.logs = 5) },
  { name: "errors list holds a string", vitest: 1, mutate: (r) => void (r[2] = ["x"]) },
  { name: "errors list holds an empty object", vitest: 1, mutate: (r) => void (r[2] = [{}]) },
  { name: "errors list holds null", vitest: 1, mutate: (r) => void (r[2] = [null]) },
  { name: "errors is null", vitest: 1, mutate: (r) => void (r[2] = null) },
  { name: "errors is an object", vitest: 1, mutate: (r) => void (r[2] = {}) },
  { name: "a coverage entry that is a number", vitest: 1, mutate: (r) => void (r[3] = { "/x.js": 1 }) },
  { name: "environment modules are null", vitest: 1, mutate: (r) => void (r[5] = null) },
  { name: "environment entry is a number", vitest: 1, mutate: (r) => void (r[5] = { "": 5 }) },
  { name: "environment entry is empty", vitest: 1, mutate: (r) => void (r[5] = { "": {} }) },
  { name: "environment entry without external", vitest: 1, mutate: (r) => void (r[5] = { "": { environments: {} } }) },
  { name: "environment entry without environments", vitest: 1, mutate: (r) => void (r[5] = { "": { external: [] } }) },
  { name: "environment external entry that is a number", vitest: 1, live: true, mutate: (r) => void (r[5] = { "": { external: [5], environments: {} } }) },
  { name: "version is a number", vitest: 1, mutate: (r) => void (r[0] = loose(5)) },
  { name: "version is null", vitest: 1, mutate: (r) => void (r[0] = loose(null)) },
  { name: "report with five positions", vitest: 1, mutate: (r) => void ((r as unknown[]).length = 5) },

  // ---- Vitest exits 0: the writer must accept (nothing here is refused unless `stricter` says why) ----
  { name: "unmodified blob", vitest: 0, live: true, mutate: () => undefined },
  { name: "task without id", vitest: 0, live: true, mutate: (r) => void delete test0(r).id },
  { name: "task id is a number", vitest: 0, mutate: (r) => void (test0(r).id = 5) },
  { name: "task without name", vitest: 0, mutate: (r) => void delete test0(r).name },
  { name: "task without mode", vitest: 0, mutate: (r) => void delete test0(r).mode },
  { name: "task without meta", vitest: 0, mutate: (r) => void delete test0(r).meta },
  { name: "task meta is null", vitest: 0, mutate: (r) => void (test0(r).meta = null) },
  { name: "task result is a string", vitest: 0, mutate: (r) => void (test0(r).result = "x") },
  { name: "task result is null", vitest: 0, mutate: (r) => void (test0(r).result = null) },
  { name: "a test failed inside a passed file", vitest: 0, live: true, mutate: (r) => void (test0(r).result = { state: "fail", errors: [{ message: "x" }] }) },
  { name: "test file without result", vitest: 0, mutate: (r) => void delete file(r).result },
  { name: "test file result is null", vitest: 0, mutate: (r) => void (file(r).result = null) },
  { name: "test file skipped", vitest: 0, mutate: (r) => void (file(r).result = { state: "skip" }) },
  { name: "test file without name", vitest: 0, mutate: (r) => void delete file(r).name },
  { name: "test file without mode", vitest: 0, mutate: (r) => void delete file(r).mode },
  { name: "test file in skip mode", vitest: 0, mutate: (r) => void (file(r).mode = "skip") },
  { name: "test file projectName is a number", vitest: 0, mutate: (r) => void (file(r).projectName = 5) },
  { name: "test file names another project", vitest: 0, mutate: (r) => void (file(r).projectName = "nope") },
  { name: "test file pool is a number", vitest: 0, mutate: (r) => void (file(r).pool = 5) },
  { name: "test file without pool", vitest: 0, mutate: (r) => void delete file(r).pool },
  { name: "test file meta is a string", vitest: 0, mutate: (r) => void (file(r).meta = "x") },
  { name: "test logs is a string", vitest: 0, live: true, mutate: (r) => void (test0(r).logs = "x") },
  { name: "test logs [string]", vitest: 0, mutate: (r) => void (test0(r).logs = ["x"]) },
  { name: "test logs [number]", vitest: 0, mutate: (r) => void (test0(r).logs = [5]) },
  { name: "test logs [{}]", vitest: 0, mutate: (r) => void (test0(r).logs = [{}]) },
  { name: "test logs is 0", vitest: 0, mutate: (r) => void (test0(r).logs = 0) },
  { name: "test logs is null", vitest: 0, mutate: (r) => void (test0(r).logs = null) },
  { name: "empty nested suite", vitest: 0, mutate: (r) => void (nest(r, "run").suite.tasks = []) },
  { name: "nested suite without id", vitest: 0, mutate: (r) => void delete nest(r, "run").suite.id },
  { name: "nested suite without meta", vitest: 0, mutate: (r) => void delete nest(r, "run").suite.meta },
  { name: "test annotations and artifacts null inside a skipped suite", vitest: 0, mutate: (r) => void Object.assign(nest(r, "skip").inner, { annotations: null, artifacts: null }) },
  { name: "execution time is a string", vitest: 0, live: true, mutate: (r) => void (r[4] = "x") },
  { name: "execution time is null", vitest: 0, mutate: (r) => void (r[4] = null) },
  { name: "errors list is empty", vitest: 0, mutate: (r) => void (r[2] = []) },
  { name: "environment modules are an empty object", vitest: 0, mutate: (r) => void (r[5] = {}) },
  { name: "environment modules are an array", vitest: 0, live: true, mutate: (r) => void (r[5] = []) },
  { name: "environment modules are a string", vitest: 0, mutate: (r) => void (r[5] = "x") },
  { name: "environment modules are a number", vitest: 0, mutate: (r) => void (r[5] = 7) },
  { name: "environment graph of an unknown environment", vitest: 0, mutate: (r) => void (r[5] = { "": { external: [], environments: { nope: { idTable: [], modules: [] } } } }) },
  { name: "a seventh report position", vitest: 0, live: true, mutate: (r) => void r.push({}) },

  // ---- Vitest exits 0 but the writer refuses on purpose ----
  { name: "coverage is null", vitest: 0, stricter: "no coverage means the unit measured nothing", mutate: (r) => void (r[3] = null) },
  { name: "coverage is an array", vitest: 0, stricter: "no coverage means the unit measured nothing", mutate: (r) => void (r[3] = []) },
  { name: "coverage is an empty object", vitest: 0, stricter: "no coverage means the unit measured nothing", mutate: (r) => void (r[3] = {}) },
  {
    name: "environment entry for a project nobody runs",
    vitest: 0,
    stricter: "the writer cannot know the aggregating run's project names, and real blobs never carry such an entry",
    mutate: (r) => void (r[5] = { zzz: 5 }),
  },
];

const refuses = (report: Report) => {
  const blobDir = temp("blob-acceptance-");
  writeFileSync(path.join(blobDir, "unit-batch-1.json"), flatten(report));
  try {
    writeSliceMap({ root: ROOT, mode: "unit", slice: 1, sliceCount: 1, blobDir, expectedBlobs: ["unit-batch-1.json"], mapDir: temp("blob-acceptance-maps-") });
    return false;
  } catch {
    return true;
  }
};

describe("the writer accepts a blob if and only if `vitest --merge-reports` does", () => {
  test("the table records, per case, the exit status of the real `vitest --merge-reports`", () => {
    expect(CASES.filter((entry) => entry.vitest === 1).length).toBeGreaterThanOrEqual(45);
    expect(CASES.filter((entry) => entry.vitest === 0 && !entry.stricter).length).toBeGreaterThanOrEqual(35);
    expect(new Set(CASES.map((entry) => entry.name)).size).toBe(CASES.length);
  });

  test.each(CASES)("$name: Vitest exit $vitest", ({ vitest, mutate, stricter }) => {
    const report = reportOf(mapOf(fileCoverage("/r/a.ts", [1])));
    mutate(report);
    expect(refuses(report)).toBe(vitest === 1 || stricter !== undefined);
  });

  test("a real-shaped blob with nothing broken is accepted (the control of every case above)", () => {
    expect(refuses(reportOf(mapOf(fileCoverage("/r/a.ts", [1]))))).toBe(false);
  });
});

describe("live: the recorded exit statuses are what the installed Vitest does", () => {
  const vitestBin = path.join(ROOT, "node_modules", "vitest", "vitest.mjs");
  const cleanEnv = () => {
    const env: NodeJS.ProcessEnv = { ...process.env, NODE_ENV: "test" };
    for (const key of Object.keys(env)) if (key.startsWith("VITEST") || key === "NODE_V8_COVERAGE") delete env[key];
    return env;
  };
  const run = (fixture: string, args: string[]) => spawnSync(process.execPath, [vitestBin, ...args, "--root", fixture], { cwd: ROOT, env: cleanEnv(), encoding: "utf8" });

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
      for (const key of Object.keys(raw)) (decoded as Record<string, unknown>)[key] = typeof (raw as Record<string, unknown>)[key] === "string" ? resolve(Number((raw as Record<string, unknown>)[key])) : (raw as Record<string, unknown>)[key];
      return decoded;
    };
    return resolve(0) as Report;
  }

  test(
    "each live case: real `--merge-reports` exits as recorded and the writer decides the same",
    () => {
      expect(installedVitestVersion(ROOT)).toBe("4.1.9");
      const fixture = temp(".coverage-blob-acceptance-", ROOT);
      writeFileSync(path.join(fixture, "a.js"), "export function a(x) {\n  if (x > 0) {\n    return 1;\n  }\n  return 2;\n}\n");
      writeFileSync(path.join(fixture, "vitest.config.mjs"), "export default {};\n");
      writeFileSync(path.join(fixture, "one.spec.js"), "import { test, expect } from 'vitest';\nimport { a } from './a.js';\ntest('positive', () => expect(a(1)).toBe(1));\n");
      const cover = ["--coverage", "--coverage.provider=v8", "--coverage.include=*.js", "--coverage.reporter=lcov"];
      const original = path.join(fixture, "original");
      const made = run(fixture, ["run", "one.spec.js", "--reporter=blob", `--outputFile.blob=${original}/unit-batch-1.json`, `--coverage.reportsDirectory=${path.join(fixture, "c0")}`, ...cover]);
      expect(made.status, `${made.stdout}\n${made.stderr}`).toBe(0);
      const text = readFileSync(path.join(original, readdirSync(original)[0]), "utf8");

      for (const entry of CASES.filter((candidate) => candidate.live)) {
        const report = decode(text);
        entry.mutate(report);
        const dir = path.join(fixture, "variant");
        rmSync(dir, { recursive: true, force: true });
        mkdirSync(dir, { recursive: true });
        writeFileSync(path.join(dir, "unit-batch-1.json"), flatten(report));
        const result = run(fixture, [`--merge-reports=${dir}`, ...cover, `--coverage.reportsDirectory=${path.join(fixture, "cv")}`]);
        expect(result.status, `${entry.name}\n${result.stdout}\n${result.stderr}`).toBe(entry.vitest);
        expect(refuses(report), entry.name).toBe(entry.vitest === 1 || entry.stricter !== undefined);
      }
    },
    280_000,
  );
});

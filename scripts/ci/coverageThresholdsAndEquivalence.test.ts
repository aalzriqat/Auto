/**
 * SCRUM-1149: the thresholds the unit merge enforces, and the exactness proof
 * against Vitest's own `--merge-reports` on a real Vitest run. Split from
 * coverageMaps.test.ts to stay under the source-size limit.
 */
import { afterEach, describe, expect, test } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileCoverage, mapOf, TEST_RUN, type Json } from "./coverageBlobFixture";
import { checkThresholds, loadIstanbul, mergeSliceMaps, readThresholds, writeReports, writeSliceMap } from "./coverageMaps.mjs";

const ROOT = process.cwd();
const scratch: string[] = [];

function temp(prefix: string, parent = os.tmpdir()): string {
  const directory = mkdtempSync(path.join(parent, prefix));
  scratch.push(directory);
  return directory;
}

afterEach(() => {
  for (const directory of scratch.splice(0)) rmSync(directory, { recursive: true, force: true });
});
// ---------------------------------------------------------------------------
// Thresholds
// ---------------------------------------------------------------------------

describe("thresholds", () => {
  const { libCoverage } = loadIstanbul(ROOT);
  const map = (...files: Json[]) => libCoverage.createCoverageMap(mapOf(...files));

  test("the thresholds are read from vitest.config.ts, the one place they live", async () => {
    const config = (await import("../../vitest.config")).default as {
      test?: { coverage?: { thresholds?: Record<string, number> } };
    };
    expect(readThresholds(path.join(ROOT, "vitest.config.ts"))).toEqual(config.test?.coverage?.thresholds);
  });

  const configWith = (block: string) => {
    const dir = temp("coverage-config-");
    const file = path.join(dir, "vitest.config.ts");
    writeFileSync(file, block);
    return file;
  };
  const four = "lines: 90, functions: 85, branches: 75, statements: 90";

  test.each([
    ["a missing block", "export default {};", /no coverage thresholds block/],
    ["a missing key", "thresholds: { lines: 90, functions: 85, branches: 75 }", /"statements" is missing/],
    ["a non-numeric value", 'thresholds: { lines: "90", functions: 85, branches: 75, statements: 90 }', /unsupported threshold entry/],
    ["a repeated key", `thresholds: { ${four}, lines: 80 }`, /"lines" is given twice/],
    ["two thresholds blocks", `a: { thresholds: { ${four} } }, b: { thresholds: { ${four} } }`, /more than one thresholds block/],
  ])("unreadable thresholds fail closed: %s", (_label, text, message) => {
    expect(() => readThresholds(configWith(text))).toThrow(message);
  });

  test.each([
    ["the 100 shorthand", `thresholds: { ${four}, 100: true }`],
    ["perFile", `thresholds: { ${four}, perFile: true }`],
    ["autoUpdate", `thresholds: { ${four}, autoUpdate: true }`],
    ["a glob entry", `thresholds: { ${four}, "src/**": { lines: 100 } }`],
    ["a glob entry before the globals", `thresholds: { "src/**": { lines: 100 }, ${four} }`],
    ["an unknown numeric key", `thresholds: { ${four}, bogus: 5 }`],
    ["a quoted unknown key", `thresholds: { ${four}, "other-key": 5 }`],
  ])("refuses a thresholds block with %s instead of ignoring it", (_label, text) => {
    expect(() => readThresholds(configWith(text))).toThrow(/unsupported threshold entry|nested entry/);
  });

  test("comments inside the block are not entries, and the four globals parse", () => {
    const file = configWith(`thresholds: {\n  // a comment, with a comma\n  lines: 90, /* block, comment */ functions: 85,\n  branches: 75,\n  statements: 90,\n}`);
    expect(readThresholds(file)).toEqual({ lines: 90, functions: 85, branches: 75, statements: 90 });
  });

  const limits = { lines: 90, functions: 85, branches: 75, statements: 90 };

  test("a map under a threshold fails and names the metric, the value and the limit", () => {
    // 1 of 2 statements covered: lines and statements are 50%.
    const failures = checkThresholds(map(fileCoverage("/r/a.ts", [1, 0], 1, [1, 1])), limits);
    expect(failures).toEqual([
      "ERROR: Coverage for lines (50%) does not meet global threshold (90%)",
      "ERROR: Coverage for statements (50%) does not meet global threshold (90%)",
    ]);
  });

  test("a map exactly at, or above, every threshold passes", () => {
    expect(checkThresholds(map(fileCoverage("/r/a.ts", [1, 1], 1, [1, 1])), limits)).toEqual([]);
    expect(checkThresholds(map(fileCoverage("/r/a.ts", [1, 0], 1, [1, 1])), { ...limits, lines: 50, statements: 50 })).toEqual([]);
  });

  test("a negative threshold is a maximum count of uncovered items, as in Vitest", () => {
    const one = map(fileCoverage("/r/a.ts", [1, 0, 0], 1, [1, 1]));
    expect(checkThresholds(one, { lines: -2 })).toEqual([]);
    expect(checkThresholds(one, { lines: -1 })).toEqual(["ERROR: Uncovered lines (2) exceed global threshold (1)"]);
  });

  test("an empty merged map is not a failure by itself (zero total is 100%), which is why the plan check must run first", () => {
    expect(checkThresholds(libCoverage.createCoverageMap({}), limits)).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// Exactness against Vitest's own merge, on a real Vitest run.
// ---------------------------------------------------------------------------

describe("equivalence with `vitest --merge-reports` on real blobs", () => {
  const vitestBin = path.join(ROOT, "node_modules", "vitest", "vitest.mjs");
  const cleanEnv = () => {
    const env: NodeJS.ProcessEnv = { ...process.env, NODE_ENV: "test" };
    for (const key of Object.keys(env)) if (key.startsWith("VITEST") || key === "NODE_V8_COVERAGE") delete env[key];
    return env;
  };
  const vitest = (fixture: string, args: string[]) => {
    const result = spawnSync(process.execPath, [vitestBin, ...args, "--root", fixture], { cwd: ROOT, env: cleanEnv(), encoding: "utf8" });
    expect(result.status, `${result.stdout}\n${result.stderr}`).toBe(0);
  };

  test(
    "two slices of a real run merge to the same lcov.info and coverage-summary.json as Vitest's merge",
    () => {
      // Inside the repository so the coverage provider resolves; *.spec.js, so no
      // census (`*.test.ts`) can ever pick the fixture up.
      const fixture = temp(".coverage-maps-fixture-", ROOT);
      writeFileSync(
        path.join(fixture, "a.js"),
        "export function a(x) {\n  if (x > 0) {\n    return 1;\n  }\n  return 2;\n}\nexport function neverCalled() {\n  return 3;\n}\n",
      );
      writeFileSync(path.join(fixture, "b.js"), "export function b(x) {\n  return x ? 'yes' : 'no';\n}\nexport function unusedB() {\n  return 0;\n}\n");
      // Without its own config Vitest would find the repository one and apply its thresholds.
      writeFileSync(path.join(fixture, "vitest.config.mjs"), "export default {};\n");
      writeFileSync(path.join(fixture, "one.spec.js"), "import { test, expect } from 'vitest';\nimport { a } from './a.js';\ntest('positive', () => expect(a(1)).toBe(1));\n");
      writeFileSync(
        path.join(fixture, "two.spec.js"),
        "import { test, expect } from 'vitest';\nimport { a } from './a.js';\nimport { b } from './b.js';\ntest('negative', () => expect(a(-1)).toBe(2));\ntest('b', () => expect(b(0)).toBe('no'));\n",
      );

      const blobs = [path.join(fixture, "slice-1-blobs"), path.join(fixture, "slice-2-blobs"), path.join(fixture, "all-blobs")];
      const cover = ["--coverage", "--coverage.provider=v8", "--coverage.include=*.js", "--coverage.reporter=text-summary"];
      const runOne = (spec: string, directory: string) =>
        vitest(fixture, ["run", spec, "--reporter=blob", `--outputFile.blob=${path.join(directory, `${spec}.json`)}`, `--coverage.reportsDirectory=${path.join(fixture, "cov-" + spec)}`, ...cover]);
      runOne("one.spec.js", blobs[0]);
      runOne("two.spec.js", blobs[1]);
      mkdirSync(blobs[2], { recursive: true });
      for (const directory of blobs.slice(0, 2)) {
        for (const name of readdirSync(directory)) writeFileSync(path.join(blobs[2], name), readFileSync(path.join(directory, name)));
      }

      // Vitest's own merge over both blobs.
      const vitestOut = path.join(fixture, "vitest-merge");
      vitest(fixture, ["--merge-reports=" + blobs[2], "--coverage", "--coverage.provider=v8", `--coverage.reportsDirectory=${vitestOut}`, "--coverage.include=*.js", "--coverage.reporter=lcov", "--coverage.reporter=json-summary", "--coverage.reporter=text-summary"]);

      // The slice-map merge: each blob is its own slice, laid out as the downloaded artifacts are.
      const mapDir = path.join(fixture, "maps");
      const blobNames = ["one.spec.js.json", "two.spec.js.json"];
      for (const slice of [1, 2]) {
        for (const mode of ["unit", "sonar"]) {
          writeSliceMap({ mode, slice, sliceCount: 2, blobDir: blobs[slice - 1], expectedBlobs: [blobNames[slice - 1]], mapDir: path.join(mapDir, `coverage-maps-${slice}`), run: TEST_RUN });
        }
      }
      const original = process.stdout.write;
      process.stdout.write = (() => true) as never;
      let merged;
      try {
        merged = mergeSliceMaps({ root: ROOT, mode: "unit", sliceCount: 2, mapDir, unitsBySlice: new Map([[1, [blobNames[0]]], [2, [blobNames[1]]]]), run: TEST_RUN });
      } finally {
        process.stdout.write = original;
      }
      const ourOut = path.join(fixture, "our-merge");
      writeReports({ root: ROOT, projectRoot: fixture, coverageMap: merged, reportsDir: ourOut, reporters: ["lcov", "json-summary"] });

      const theirs = readFileSync(path.join(vitestOut, "lcov.info"), "utf8");
      expect(theirs).toContain("SF:a.js");
      expect(theirs).toContain("SF:b.js");
      // Both tests contribute: a() ran for x > 0 and x <= 0, so both branches are hit.
      expect(theirs).toMatch(/BRDA:2,\d+,0,1\nBRDA:2,\d+,1,1/);
      expect(readFileSync(path.join(ourOut, "lcov.info"), "utf8")).toBe(theirs);
      expect(readFileSync(path.join(ourOut, "coverage-summary.json"), "utf8")).toBe(readFileSync(path.join(vitestOut, "coverage-summary.json"), "utf8"));
    },
    180_000,
  );
});

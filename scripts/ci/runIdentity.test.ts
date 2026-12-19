/**
 * SCRUM-1149: a slice map belongs to one workflow run. Its hashes travel inside the
 * artifact, so an intact map from ANOTHER run is self-consistent; only the run identity
 * written into the hashed header (scripts/ci/runIdentity.mjs) binds it to this run.
 */
import { afterEach, describe, expect, test } from "vitest";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { blobText, fileCoverage, mapOf, TEST_RUN } from "./coverageBlobFixture";
import { mergeSliceMaps, writeSliceMap } from "./coverageMaps.mjs";
import { runIdentity } from "./runIdentity.mjs";

const ROOT = process.cwd();
const scratch: string[] = [];
const temp = (prefix: string) => {
  const directory = mkdtempSync(path.join(os.tmpdir(), prefix));
  scratch.push(directory);
  return directory;
};
afterEach(() => {
  for (const directory of scratch.splice(0)) rmSync(directory, { recursive: true, force: true });
});

type Run = { runId: string; attempt: string; sha: string };
const A: Run = TEST_RUN;
const unitsBySlice = new Map([
  [1, ["unit-batch-1.json"]],
  [2, ["unit-batch-2.json"]],
]);

/** A complete two-slice download tree written by `run`; `hits` sets the coverage it measured. */
function download(run: Run, hits = 1): string {
  const out = temp("run-identity-maps-");
  for (const slice of [1, 2]) {
    const blobDir = temp("run-identity-blobs-");
    writeFileSync(path.join(blobDir, `unit-batch-${slice}.json`), blobText(mapOf(fileCoverage("/r/a.ts", [hits]))));
    const mapDir = path.join(out, `coverage-maps-${slice}`);
    writeSliceMap({ mode: "unit", slice, sliceCount: 2, blobDir, expectedBlobs: [`unit-batch-${slice}.json`], mapDir, run });
    writeSliceMap({ mode: "sonar", slice, sliceCount: 2, blobDir: temp("run-identity-empty-"), expectedBlobs: [], mapDir, run });
  }
  return out;
}
const slicePath = (dir: string, slice: number, mode = "unit", folder = slice) => path.join(dir, `coverage-maps-${folder}`, mode, `slice-${slice}.json`);
const merge = (mapDir: string, run: Run) => {
  const original = process.stdout.write;
  process.stdout.write = (() => true) as never;
  try {
    return mergeSliceMaps({ root: ROOT, mode: "unit", sliceCount: 2, mapDir, unitsBySlice, run });
  } finally {
    process.stdout.write = original;
  }
};
const REFUSED = /was not written by this run/;

describe("a slice map is bound to the run that wrote it", () => {
  test("control: this run's own complete set merges", () => {
    expect(merge(download(A), A).files()).toEqual(["/r/a.ts"]);
  });

  test("Codex: an intact artifact from another run replacing this run's is refused", () => {
    const mine = download(A, 0); // this run measured nothing covered
    const other = download({ ...A, runId: "2002" }, 5); // another run's intact, self-consistent maps
    writeFileSync(slicePath(mine, 2), readFileSync(slicePath(other, 2)));
    expect(() => merge(mine, A)).toThrow(REFUSED);
  });

  test("an intact artifact from another commit is refused", () => {
    const mine = download(A);
    writeFileSync(slicePath(mine, 1), readFileSync(slicePath(download({ ...A, sha: "b".repeat(40) }), 1)));
    expect(() => merge(mine, A)).toThrow(REFUSED);
  });

  test("a slice map written for another slice index is refused", () => {
    const mine = download(A);
    writeFileSync(slicePath(mine, 1), readFileSync(slicePath(mine, 2)));
    expect(() => merge(mine, A)).toThrow(/slice map does not match the plan|was not written by this run/);
  });

  test("a duplicate index (slice 1's map delivered as slice 2's) is refused", () => {
    const mine = download(A);
    writeFileSync(slicePath(mine, 2), readFileSync(slicePath(mine, 1)));
    expect(() => merge(mine, A)).toThrow(/slice map does not match the plan|was not written by this run/);
  });

  test("a map from the other mode's slot, or for another slice count, is refused", () => {
    const mine = download(A);
    writeFileSync(slicePath(mine, 1), readFileSync(slicePath(mine, 1, "sonar")));
    expect(() => merge(mine, A)).toThrow(/slice map does not match the plan|was not written by this run/);
  });

  test("editing the recorded identity without recomputing the hash is refused", () => {
    const mine = download(A);
    const envelope = JSON.parse(readFileSync(slicePath(mine, 1), "utf8"));
    envelope.identity.runId = "9";
    writeFileSync(slicePath(mine, 1), JSON.stringify(envelope));
    expect(() => merge(mine, { ...A, runId: "9" })).toThrow(/disagrees with its own header|content hash/);
  });

  test("a map with no identity at all is refused", () => {
    const mine = download(A);
    const envelope = JSON.parse(readFileSync(slicePath(mine, 1), "utf8"));
    delete envelope.identity;
    writeFileSync(slicePath(mine, 1), JSON.stringify(envelope));
    expect(() => merge(mine, A)).toThrow(REFUSED);
  });

  test("re-run rule: a slice written in an earlier attempt of the same run is accepted by a later aggregator attempt", () => {
    const slices = download({ ...A, attempt: "1" });
    expect(merge(slices, { ...A, attempt: "2" }).files()).toEqual(["/r/a.ts"]);
    expect(merge(slices, { ...A, attempt: "1" }).files()).toEqual(["/r/a.ts"]);
  });

  test("re-run rule: a slice from a NEWER attempt than the aggregator's is refused", () => {
    expect(() => merge(download({ ...A, attempt: "3" }), { ...A, attempt: "2" })).toThrow(REFUSED);
  });

  test("a mix of attempts of this run (one slice re-run) is accepted", () => {
    const mine = download({ ...A, attempt: "1" });
    writeFileSync(slicePath(mine, 2), readFileSync(slicePath(download({ ...A, attempt: "2" }), 2)));
    expect(merge(mine, { ...A, attempt: "2" }).files()).toEqual(["/r/a.ts"]);
  });
});

describe("the run identity comes from GitHub's environment and fails closed", () => {
  const github = { GITHUB_RUN_ID: "123456", GITHUB_RUN_ATTEMPT: "2", GITHUB_SHA: "c".repeat(40) };

  test("reads the three variables", () => {
    expect(runIdentity(github)).toEqual({ runId: "123456", attempt: "2", sha: "c".repeat(40) });
  });

  test("outside CI (no variable) it refuses without the explicit local override", () => {
    expect(() => runIdentity({})).toThrow(/not set; refusing/);
    expect(() => runIdentity({ AUTOFLOW_COVERAGE_LOCAL_IDENTITY: "0" })).toThrow(/not set; refusing/);
  });

  test("the local override gives one fixed identity for both sides", () => {
    expect(runIdentity({ AUTOFLOW_COVERAGE_LOCAL_IDENTITY: "1" })).toEqual(runIdentity({ AUTOFLOW_COVERAGE_LOCAL_IDENTITY: "1" }));
  });

  test("the override never masks a real or partial GitHub environment", () => {
    expect(runIdentity({ ...github, AUTOFLOW_COVERAGE_LOCAL_IDENTITY: "1" }).runId).toBe("123456");
    expect(() => runIdentity({ GITHUB_RUN_ID: "1", AUTOFLOW_COVERAGE_LOCAL_IDENTITY: "1" })).toThrow(/must all be set/);
  });

  test.each([
    ["a missing attempt", { ...github, GITHUB_RUN_ATTEMPT: undefined }],
    ["a missing sha", { ...github, GITHUB_SHA: undefined }],
    ["a non-numeric run id", { ...github, GITHUB_RUN_ID: "abc" }],
    ["attempt 0", { ...github, GITHUB_RUN_ATTEMPT: "0" }],
    ["a short sha", { ...github, GITHUB_SHA: "abc123" }],
  ])("refuses %s", (_label, env) => {
    expect(() => runIdentity(env as Record<string, string | undefined>)).toThrow(/must all be set/);
  });
});

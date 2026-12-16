import { describe, expect, test } from "vitest";
import { verifyQueuedExternalCheck } from "./queueExternalCheck.mjs";

const BASE = "b".repeat(40);
const HEAD = "c".repeat(40);
const PR_HEAD = "d".repeat(40);
const event = { merge_group: { head_ref: `refs/heads/gh-readonly-queue/main/pr-5-${HEAD}`, head_sha: HEAD, base_sha: BASE } };
const NAME = "SonarCloud Code Analysis";
const SLUG = "sonarqubecloud";

type File = { filename: string; sha: string; status: string; previous_filename?: string };
const f = (filename: string, sha = "1".repeat(40), status = "modified"): File => ({ filename, sha, status });

function fakeApi(over: {
  pr?: Record<string, unknown>;
  runs?: Record<string, unknown>[];
  prFiles?: File[];
  groupFiles?: File[];
  fail?: string;
} = {}) {
  const calls: string[] = [];
  const api = async (path: string) => {
    calls.push(path);
    if (over.fail && path.includes(over.fail)) return { status: 500, body: null };
    if (/\/pulls\/5$/.test(path)) {
      return { status: 200, body: { number: 5, state: "open", base: { ref: "main" }, head: { sha: PR_HEAD }, ...over.pr } };
    }
    if (path.includes(`/commits/${PR_HEAD}/check-runs`)) {
      const runs = over.runs ?? [{ name: NAME, app: { slug: SLUG }, status: "completed", conclusion: "success" }];
      return { status: 200, body: { check_runs: path.includes("page=1") ? runs : [] } };
    }
    if (/\/pulls\/5\/files/.test(path)) {
      return { status: 200, body: path.includes("page=1") ? (over.prFiles ?? [f("a.ts")]) : [] };
    }
    if (path.includes(`/compare/${BASE}...${HEAD}`)) {
      return { status: 200, body: { files: path.includes("page=1") ? (over.groupFiles ?? [f("a.ts")]) : [] } };
    }
    return { status: 404, body: null };
  };
  return { api, calls };
}

const verify = (over: Parameters<typeof fakeApi>[0] = {}, check = { name: NAME, appSlug: SLUG }) =>
  verifyQueuedExternalCheck({ api: fakeApi(over).api, event, check });

describe("a queued PR may stand in for an external check only on proof", () => {
  test("passes when the PR head has that check green from that app and the group changes exactly the PR's files", async () => {
    expect(await verify()).toEqual({ ok: true, reason: expect.stringContaining("#5") });
  });

  test.each([
    ["the check is absent", { runs: [] }, /no .* check run/i],
    ["the check is red", { runs: [{ name: NAME, app: { slug: SLUG }, status: "completed", conclusion: "failure" }] }, /not successful/i],
    ["the check is still running", { runs: [{ name: NAME, app: { slug: SLUG }, status: "in_progress", conclusion: null }] }, /not successful/i],
    ["another app reports the same name", { runs: [{ name: NAME, app: { slug: "github-actions" }, status: "completed", conclusion: "success" }] }, /no .* check run/i],
    ["the newest of two runs is red", { runs: [
      { id: 1, name: NAME, app: { slug: SLUG }, status: "completed", conclusion: "success" },
      { id: 2, name: NAME, app: { slug: SLUG }, status: "completed", conclusion: "failure" },
    ] }, /not successful/i],
    ["the PR is closed", { pr: { state: "closed" } }, /not open/i],
    ["the PR targets another branch", { pr: { base: { ref: "dev" } } }, /not open/i],
    ["the group changes a file the PR did not", { groupFiles: [f("a.ts"), f("b.ts")] }, /differ/i],
    ["the group has a different blob of the same file", { groupFiles: [f("a.ts", "2".repeat(40))] }, /differ/i],
    ["the group is missing a PR file", { prFiles: [f("a.ts"), f("b.ts")] }, /differ/i],
    ["the group renames differently", { prFiles: [{ ...f("b.ts", "1".repeat(40), "renamed"), previous_filename: "a.ts" }], groupFiles: [f("b.ts", "1".repeat(40), "added")] }, /differ/i],
    ["the PR has no changed files", { prFiles: [], groupFiles: [] }, /no changed files/i],
    ["the PR API fails", { fail: "/pulls/5" }, /could not read/i],
    ["the check-run API fails", { fail: "/check-runs" }, /could not read/i],
    ["the compare API fails", { fail: "/compare/" }, /could not read/i],
  ])("refuses when %s", async (_label, over, reason) => {
    const result = await verify(over as Parameters<typeof fakeApi>[0]);
    expect(result.ok).toBe(false);
    expect(result.reason).toMatch(reason);
  });

  test("an older cancelled run beside a newer green one passes", async () => {
    const runs = [
      { id: 9, name: NAME, app: { slug: SLUG }, status: "completed", conclusion: "success" },
      { id: 3, name: NAME, app: { slug: SLUG }, status: "completed", conclusion: "cancelled" },
    ];
    expect((await verify({ runs })).ok).toBe(true);
  });

  test("refuses a malformed merge group event without calling the API", async () => {
    const { api, calls } = fakeApi();
    const bad = { merge_group: { head_ref: "refs/heads/main", head_sha: HEAD, base_sha: BASE } };
    const result = await verifyQueuedExternalCheck({ api, event: bad, check: { name: NAME, appSlug: SLUG } });
    expect(result.ok).toBe(false);
    expect(calls).toEqual([]);
  });

  test("treats a very large diff as unprovable instead of passing a truncated comparison", async () => {
    const many = Array.from({ length: 3000 }, (_, i) => f(`f${i}.ts`));
    const api = async (path: string) => {
      if (/\/pulls\/5$/.test(path)) return { status: 200, body: { state: "open", base: { ref: "main" }, head: { sha: PR_HEAD } } };
      if (path.includes("/check-runs")) return { status: 200, body: { check_runs: path.includes("page=1") ? [{ name: NAME, app: { slug: SLUG }, status: "completed", conclusion: "success" }] : [] } };
      const page = Number(/[?&]page=(\d+)/.exec(path)?.[1] ?? 1);
      const slice = many.slice((page - 1) * 100, page * 100);
      return { status: 200, body: path.includes("/compare/") ? { files: slice } : slice };
    };
    const result = await verifyQueuedExternalCheck({ api, event, check: { name: NAME, appSlug: SLUG } });
    expect(result.ok).toBe(false);
    expect(result.reason).toMatch(/too many/i);
  });
});

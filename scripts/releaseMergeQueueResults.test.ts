/**
 * Merge queue meets the release guard. After a queue merge, main's tip is the queue's own commit, so each check name
 * exists twice at the tip: from the `merge_group` run and from the push run. The guard refuses any required identity that
 * appears more than once. `readCheckResults` therefore drops EVERY result whose check suite belongs to a `merge_group`
 * workflow run on a `gh-readonly-queue/` branch, so release evidence is the push result only: a lone queue result never
 * counts, and a hand-made `gh-readonly-queue/` branch (event push, not merge_group) is not dropped.
 */
import { describe, expect, test } from "vitest";
import { evaluateRequiredChecks } from "./releaseGuard";
import { readCheckResults } from "./releaseChecks.mjs";

const NOW = new Date("2026-12-16T00:00:00Z");
const SHA = "a".repeat(40);
const QUEUE = `gh-readonly-queue/main/pr-5-${"b".repeat(40)}`;
const REQUIRED = [{ producer: "github-actions", name: "rehearsal" }];

type Run = { id: number; suite: number; conclusion?: string; slug?: string; name?: string; url?: string };
const asRun = (r: Run) => ({
  id: r.id, name: r.name ?? "rehearsal", app: { slug: r.slug ?? "github-actions" }, details_url: r.url, status: "completed",
  conclusion: r.conclusion ?? "success", check_suite: { id: r.suite },
});

type Fake = { suites?: unknown[]; mergeGroupRuns?: unknown[]; suiteStatus?: number; runsStatus?: number };
const api = (runs: Run[], fake: Fake) => async (path: string, query?: Record<string, unknown>) => {
  const first = Number(query?.page ?? 1) === 1;
  if (path.endsWith("/check-suites")) return { status: fake.suiteStatus ?? 200, body: { check_suites: first ? fake.suites ?? [] : [] } };
  if (path === "/actions/runs") {
    expect(query).toMatchObject({ head_sha: SHA, event: "merge_group" });
    return { status: fake.runsStatus ?? 200, body: { workflow_runs: first ? fake.mergeGroupRuns ?? [] : [] } };
  }
  if (path.endsWith("/check-runs")) return { status: 200, body: { check_runs: first ? runs.map(asRun) : [] } };
  return { status: 200, body: { statuses: [] } };
};

// suite 10 and 30: push/other runs on main; suite 20: the merge_group run on the queue branch.
const SUITES = [{ id: 10, head_branch: "main" }, { id: 20, head_branch: QUEUE }, { id: 30, head_branch: "main" }];
const QUEUE_RUNS = [{ id: 900, check_suite_id: 20, head_branch: QUEUE, event: "merge_group" }];

async function verdict(runs: Run[], fake: Fake = { suites: SUITES, mergeGroupRuns: QUEUE_RUNS }) {
  const read = await readCheckResults(api(runs, fake), SHA);
  expect(read.ok).toBe(true);
  return evaluateRequiredChecks({ required: REQUIRED, results: read.results ?? [], waivers: [], now: NOW });
}

describe("merge_group results are never release evidence", () => {
  test("queue + push, both green: the push result passes and the queue result is not a duplicate", async () => {
    expect((await verdict([{ id: 1, suite: 10 }, { id: 2, suite: 20 }])).ok).toBe(true);
  });

  test("a green queue result never hides a red push result", async () => {
    expect((await verdict([{ id: 1, suite: 10, conclusion: "failure" }, { id: 2, suite: 20 }])).ok).toBe(false);
  });

  test("a lone queue result does not count: the push result is required", async () => {
    const v = await verdict([{ id: 2, suite: 20 }]);
    expect(v.ok).toBe(false);
    expect(v.failures[0]).toMatch(/no result at this commit/);
  });

  test("two non-queue results still refuse as ambiguous", async () => {
    const v = await verdict([{ id: 1, suite: 10 }, { id: 3, suite: 30 }, { id: 2, suite: 20 }]);
    expect(v.ok).toBe(false);
    expect(v.failures[0]).toMatch(/\d+ results/);
  });

  test("a hand-made gh-readonly-queue branch is not dropped: its suite is not a merge_group run", async () => {
    const fake = { suites: [{ id: 10, head_branch: "main" }, { id: 20, head_branch: QUEUE }], mergeGroupRuns: [] };
    expect((await verdict([{ id: 1, suite: 10 }, { id: 2, suite: 20 }], fake)).ok).toBe(false);
  });

  test("a merge_group run whose suite is not on a queue branch is not dropped either", async () => {
    const fake = { suites: [{ id: 10, head_branch: "main" }, { id: 20, head_branch: "main" }], mergeGroupRuns: QUEUE_RUNS };
    expect((await verdict([{ id: 1, suite: 10 }, { id: 2, suite: 20 }], fake)).ok).toBe(false);
  });

  test("unreadable suite or run lists fail closed", async () => {
    expect((await readCheckResults(api([{ id: 1, suite: 10 }], { suiteStatus: 500 }), SHA)).ok).toBe(false);
    expect((await readCheckResults(api([{ id: 1, suite: 10 }], { runsStatus: 500 }), SHA)).ok).toBe(false);
  });
});

// Live data (gh api, 2026-12-16): the main-branch analysis check run has details_url
// `https://sonarcloud.io/dashboard?id=AutoflowDealer_Auto&branch=main`; a pull request analysis has `...&pullRequest=<n>`;
// external_id is empty. On a commit that landed through the queue, GitHub puts each non-Actions app's checks in ONE suite
// whose head_branch is the queue branch (vscode's main shows this), so the suite branch cannot identify the analysis.
describe("the release binds Sonar to the main-branch analysis, from the check run alone", () => {
  const SONAR = { name: "SonarCloud Code Analysis", slug: "sonarqubecloud" };
  const url = (query: string, origin = "https://sonarcloud.io") => `${origin}/dashboard?${query}`;
  const MAIN_URL = url("id=AutoflowDealer_Auto&branch=main");
  const PR_URL = url("id=AutoflowDealer_Auto&pullRequest=5");
  const required = [{ producer: "sonarqubecloud", name: "SonarCloud Code Analysis" }];
  // one Sonar suite, on the queue branch, holds every Sonar check at the landed commit
  const suites = [{ id: 40, head_branch: QUEUE }];
  const judge = async (runs: Run[]) => {
    const read = await readCheckResults(api(runs, { suites, mergeGroupRuns: [] }), SHA);
    expect(read.ok).toBe(true);
    return evaluateRequiredChecks({ required, results: read.results ?? [], waivers: [], now: NOW });
  };
  const sonar = (id: number, details: string, conclusion = "success"): Run => ({ id, suite: 40, ...SONAR, url: details, conclusion });

  test("the main analysis in the queue-branch suite satisfies the release", async () => {
    expect((await judge([sonar(1, MAIN_URL)])).ok).toBe(true);
  });

  test("a queue-only PR-style analysis does not satisfy the release", async () => {
    const v = await judge([sonar(2, PR_URL)]);
    expect(v.ok).toBe(false);
    expect(v.failures[0]).toMatch(/no result at this commit/);
  });

  test("main analysis plus the queue's PR analysis is one result, not an ambiguity", async () => {
    expect((await judge([sonar(1, MAIN_URL), sonar(2, PR_URL)])).ok).toBe(true);
  });

  test("a red main analysis is not hidden by a green PR-style one", async () => {
    expect((await judge([sonar(1, MAIN_URL, "failure"), sonar(2, PR_URL)])).ok).toBe(false);
  });

  test.each([
    ["an unrelated host", url("id=AutoflowDealer_Auto&branch=main", "https://sonarcloud.evil.example")],
    ["a look-alike host", url("id=AutoflowDealer_Auto&branch=main", "https://evil.sonarcloud.io")],
    ["a non-https scheme", url("id=AutoflowDealer_Auto&branch=main", "http://sonarcloud.io")],
    ["a wrong project", url("id=someone_else&branch=main")],
    ["a missing project", url("branch=main")],
    ["duplicate branch parameters", url("id=AutoflowDealer_Auto&branch=feature&branch=main")],
    ["a branch other than main", url("id=AutoflowDealer_Auto&branch=develop")],
    ["a branch and a pull request together", url("id=AutoflowDealer_Auto&branch=main&pullRequest=5")],
    ["no details url", ""],
  ])("%s is not the main analysis", async (_label, details) => {
    expect((await judge([sonar(3, details)])).ok).toBe(false);
  });

  test("two main-branch analyses are still ambiguous", async () => {
    expect((await judge([sonar(1, MAIN_URL), sonar(4, MAIN_URL)])).ok).toBe(false);
  });
});
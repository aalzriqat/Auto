/**
 * Merge queue meets the release guard. After a queue merge, main's tip is the queue's own commit, so the same check
 * name exists twice at the tip: once from the `merge_group` run and once from the push run. The guard refuses any
 * required identity that appears more than once, which would refuse every release after the queue is enabled.
 * `readCheckResults` therefore sets a merge_group result aside only when a result that did NOT come from a queue
 * branch exists for the same producer and name; two non-queue results still reach the guard and still refuse.
 */
import { describe, expect, test } from "vitest";
import { evaluateRequiredChecks } from "./releaseGuard";
import { readCheckResults } from "./releaseChecks.mjs";

const NOW = new Date("2026-12-16T00:00:00Z");
const SHA = "a".repeat(40);
const QUEUE = `gh-readonly-queue/main/pr-5-${SHA}`;
const REQUIRED = [{ producer: "github-actions", name: "rehearsal" }];

type Run = { id: number; name?: string; slug?: string; suite: number; conclusion?: string };
const asRun = (r: Run) => ({
  id: r.id, name: r.name ?? "rehearsal", app: { slug: r.slug ?? "github-actions" }, status: "completed",
  conclusion: r.conclusion ?? "success", check_suite: { id: r.suite },
});

const api = (runs: Run[], suites: unknown[], suiteStatus = 200) => async (path: string, query?: Record<string, unknown>) => {
  const first = Number(query?.page ?? 1) === 1;
  if (path.endsWith("/check-suites")) return { status: suiteStatus, body: { check_suites: first ? suites : [] } };
  if (path.endsWith("/check-runs")) return { status: 200, body: { check_runs: first ? runs.map(asRun) : [] } };
  return { status: 200, body: { statuses: [] } };
};
const SUITES = [{ id: 10, head_branch: "main" }, { id: 20, head_branch: QUEUE }, { id: 30, head_branch: "main" }];

async function verdict(runs: Run[]) {
  const read = await readCheckResults(api(runs, SUITES), SHA);
  expect(read.ok).toBe(true);
  return evaluateRequiredChecks({ required: REQUIRED, results: read.results ?? [], waivers: [], now: NOW });
}

describe("the queue's run beside the push run is not a duplicate", () => {
  test("queue + push, both green: the tip passes", async () => {
    expect((await verdict([{ id: 1, suite: 10 }, { id: 2, suite: 20 }])).ok).toBe(true);
  });

  test("a green queue run never hides a red push run", async () => {
    expect((await verdict([{ id: 1, suite: 10, conclusion: "failure" }, { id: 2, suite: 20 }])).ok).toBe(false);
  });

  test("two non-queue results still refuse as ambiguous (hand-dispatched rerun, osv-scanner collision)", async () => {
    const v = await verdict([{ id: 1, suite: 10 }, { id: 2, suite: 30 }, { id: 3, suite: 20 }]);
    expect(v.ok).toBe(false);
    expect(v.failures[0]).toMatch(/\d+ results/);
  });

  test("a lone queue run still counts, green or red", async () => {
    expect((await verdict([{ id: 2, suite: 20 }])).ok).toBe(true);
    expect((await verdict([{ id: 2, suite: 20, conclusion: "failure" }])).ok).toBe(false);
  });

  test("a queue result for another producer does not stand in for the required one", async () => {
    const v = await verdict([{ id: 1, suite: 10, slug: "other-app" }, { id: 2, suite: 20 }, { id: 4, suite: 20, slug: "other-app" }]);
    expect(v.ok).toBe(true);
  });

  test("an unreadable check-suite list fails closed", async () => {
    expect((await readCheckResults(api([{ id: 1, suite: 10 }], [], 500), SHA)).ok).toBe(false);
  });
});

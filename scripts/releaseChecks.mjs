/**
 * Reading a commit's CI results, shared by the two places that need them.
 *
 * The `authorize` job asks before any credential exists. The `deploy` job asks
 * again immediately before deploying, because approval is asynchronous: a run
 * can sit waiting for a human for hours, and a check can be re-run red in that
 * window without `main` moving an inch. An earlier revision checked only main's
 * tip at that point, so "CI is green at that exact commit" was a statement about
 * authorisation time being quoted as though it were about deploy time.
 *
 * Both callers pass their own `api(path, query)` so each keeps its own refusal
 * behaviour; only the reading and the policy live here.
 */
import { readFileSync } from "node:fs";

export const POLICY_URL = new URL("../.github/release-waivers.json", import.meta.url);

/** The required-check policy, as data. */
export function loadReleasePolicy() {
  return JSON.parse(readFileSync(POLICY_URL, "utf8"));
}

/** Pages beyond this are a bug, not a busy commit. */
const MAX_PAGES = 10;
const PER_PAGE = 100;
const RELEASE_CHECK = "trusted-accounting-release-verdict";
const TRUSTED_REHEARSAL_WORKFLOW = ".github/workflows/trusted-accounting-rehearsal.yml";

async function readCheckRuns(api, sha, filter) {
  const found = [];
  for (let page = 1; page <= MAX_PAGES; page += 1) {
    const response = await api(`/commits/${sha}/check-runs`, { per_page: PER_PAGE, page, filter });
    if (response.status !== 200) {
      return { ok: false, reason: `Could not read check runs for this commit (HTTP ${response.status}).` };
    }
    const runs = response.body.check_runs ?? [];
    found.push(...runs);
    // The page length, not total_count, determines whether another page exists.
    if (runs.length < PER_PAGE) return { ok: true, runs: found };
    if (page === MAX_PAGES) {
      return {
        ok: false,
        reason: `This commit has ${MAX_PAGES * PER_PAGE} or more check runs, which is not a state this gate understands.`,
      };
    }
  }
  throw new Error("Check-run pagination ended without a final page.");
}

const SONAR = { slug: "sonarqubecloud", name: "SonarCloud Code Analysis", host: "sonarcloud.io", project: "AutoflowDealer_Auto" };
const isSonarRun = (run) => run.app?.slug === SONAR.slug && run.name === SONAR.name;

/**
 * Release evidence for Sonar is the trusted main-branch analysis, identified from the check run alone. Live data (gh api):
 * main's check run has details_url `https://sonarcloud.io/dashboard?id=<project>&branch=main`; a pull request analysis
 * has `...&pullRequest=<n>`; external_id is empty on both. The suite's head_branch cannot be used: on a commit that landed
 * through the merge queue GitHub puts every non-Actions app's checks in one suite on the queue branch. The merge queue's
 * own PR-style analysis must neither satisfy the release nor make two Sonar results ambiguous. Every part of the URL is
 * checked: https, host exactly sonarcloud.io, the project, exactly one `branch` equal to main, and no `pullRequest`.
 */
export function isMainBranchAnalysis(run) {
  try {
    const url = new URL(run.details_url);
    const only = (name, value) => url.searchParams.getAll(name).length === 1 && url.searchParams.get(name) === value;
    return url.protocol === "https:" && url.host === SONAR.host && only("id", SONAR.project) && only("branch", "main") &&
      !url.searchParams.has("pullRequest");
  } catch {
    return false;
  }
}
/** Every page of a list endpoint, or a refusal. `pick` returns the page's items from the response body. */
async function readAllPages(api, path, query, pick, what) {
  const items = [];
  for (let page = 1; page <= MAX_PAGES; page += 1) {
    const response = await api(path, { ...query, per_page: PER_PAGE, page });
    if (response.status !== 200) return { ok: false, reason: `Could not read ${what} for this commit (HTTP ${response.status}).` };
    const batch = pick(response.body) ?? [];
    items.push(...batch);
    if (batch.length < PER_PAGE) return { ok: true, items };
  }
  return { ok: false, reason: `This commit has ${MAX_PAGES * PER_PAGE} or more ${what}, which is not a state this gate understands.` };
}

/**
 * Ids of this commit's check suites that belong to a merge-queue run: a `merge_group` workflow run (the event is what a
 * hand-made `gh-readonly-queue/` branch cannot fake, since a push to it is a `push` event) whose suite is on a
 * `gh-readonly-queue/` branch. After a queue merge main's tip is the queue's commit, so these results sit beside the
 * push results of the same check name; they are never release evidence (docs/adr/2026-12-16-merge-queue-readiness.md).
 */
async function readQueueSuiteIds(api, sha) {
  const suites = await readAllPages(api, `/commits/${sha}/check-suites`, {}, (body) => body.check_suites, "check suites");
  if (!suites.ok) return suites;
  const runs = await readAllPages(api, "/actions/runs", { head_sha: sha, event: "merge_group" }, (body) => body.workflow_runs, "merge_group runs");
  if (!runs.ok) return runs;
  const mergeGroupSuites = new Set(runs.items.filter((run) => run.event === "merge_group").map((run) => run.check_suite_id));
  const ids = new Set(suites.items
    .filter((suite) => typeof suite.head_branch === "string" && suite.head_branch.startsWith("gh-readonly-queue/") && mergeGroupSuites.has(suite.id))
    .map((suite) => suite.id));
  return { ok: true, ids };
}

async function verifyReleaseCheckOrigin(api, sha, check) {
  if (!Number.isSafeInteger(check.id) || check.id <= 0) {
    return "Release verdict has no GitHub Actions job identity.";
  }
  const jobResponse = await api(`/actions/jobs/${check.id}`);
  if (jobResponse.status !== 200) return "Release verdict is not a readable GitHub Actions job.";
  const job = jobResponse.body;
  if (job.id !== check.id || job.name !== RELEASE_CHECK || job.head_sha !== sha ||
      !Number.isSafeInteger(job.run_id) || job.run_id <= 0 ||
      typeof job.check_run_url !== "string" ||
      !job.check_run_url.endsWith(`/check-runs/${check.id}`)) {
    return "Release verdict job identity does not match the check run and release SHA.";
  }
  const runResponse = await api(`/actions/runs/${job.run_id}`);
  if (runResponse.status !== 200) return "Release verdict workflow run is unavailable.";
  const workflow = runResponse.body;
  if (workflow.id !== job.run_id || workflow.path !== TRUSTED_REHEARSAL_WORKFLOW ||
      workflow.event !== "repository_dispatch" || workflow.head_sha !== sha ||
      workflow.head_branch !== "main") {
    return "Release verdict did not originate from the trusted main-only dispatch workflow.";
  }
  return null;
}

/**
 * Current ordinary check results plus every release-verdict attempt at one
 * commit, from BOTH surfaces, fully paginated.
 *
 * ⚠️ Pagination is not a nicety here. `/check-runs` defaults to 30 per page and
 * this repository already produces 25 at a single commit, so the gate was one
 * new workflow job away from silently not seeing a required check — which reads
 * as "no result at this commit" and refuses every release. Fail-closed, but
 * inoperable, and for a reason nobody would look for.
 *
 * Both surfaces are read because they are different APIs and a check present in
 * one is invisible to the other: Actions jobs are check-runs, app integrations
 * report commit statuses. The combined `/status` endpoint is used rather than
 * `/statuses` deliberately — the latter returns the full history for a context,
 * which would look like several results for one identity and refuse as
 * ambiguous.
 *
 * Ordinary checks use the existing GitHub App slug or commit-status identity.
 * The release verdict also proves the check-run ID belongs to a real Actions
 * job in this default-branch repository_dispatch workflow; a matching name
 * and GitHub Actions app slug alone are forgeable.
 */
/** Latest and all-attempt check runs plus the merge-queue suite ids, or the first read failure. */
async function readRunSources(api, sha) {
  const latest = await readCheckRuns(api, sha, "latest");
  if (!latest.ok) return { ok: false, reason: latest.reason };
  const all = await readCheckRuns(api, sha, "all");
  if (!all.ok) return { ok: false, reason: all.reason };
  const queueSuites = await readQueueSuiteIds(api, sha);
  if (!queueSuites.ok) return { ok: false, reason: queueSuites.reason };
  // Preserve the established "rerun failed jobs" policy for ordinary checks.
  // The new release verdict has a stronger rule: every same-SHA attempt counts.
  const runs = [
    ...latest.runs.filter((run) => run.name !== RELEASE_CHECK),
    ...all.runs.filter((run) => run.name === RELEASE_CHECK),
  ];
  return { ok: true, runs, queueIds: queueSuites.ids };
}

/** Whether a run is left out of the results: a merge-queue suite, or a Sonar run that is not a main-branch analysis. */
function isIgnoredRun(run, queueIds) {
  return queueIds.has(run.check_suite?.id) || (isSonarRun(run) && !isMainBranchAnalysis(run));
}

/** Result rows for the runs that count, or the first release-check origin error. */
async function runResults(api, sha, runs, queueIds) {
  const results = [];
  for (const run of runs) {
    if (run.name === RELEASE_CHECK) {
      const originError = await verifyReleaseCheckOrigin(api, sha, run);
      if (originError) return { reason: originError };
    }
    if (isIgnoredRun(run, queueIds)) continue;
    results.push({
      producer: run.app?.slug ?? "unknown",
      name: run.name,
      status: run.status,
      conclusion: run.conclusion ?? null,
    });
  }
  return { results };
}

/** Commit-status rows; a status has no queued/in-progress distinction, so `pending` is carried through as the conclusion. */
function statusResults(statuses) {
  return (statuses ?? []).map((status) => ({
    producer: "commit-status",
    name: status.context,
    status: "completed",
    conclusion: status.state === "success" ? "success" : status.state,
  }));
}

export async function readCheckResults(api, sha) {
  const sources = await readRunSources(api, sha);
  if (!sources.ok) return { ok: false, reason: sources.reason, results: [] };
  const fromRuns = await runResults(api, sha, sources.runs, sources.queueIds);
  if (fromRuns.reason) return { ok: false, reason: fromRuns.reason, results: [] };
  const statuses = await api(`/commits/${sha}/status`, { per_page: PER_PAGE });
  if (statuses.status !== 200) {
    return { ok: false, reason: `Could not read commit statuses (HTTP ${statuses.status}).`, results: [] };
  }
  return { ok: true, reason: "", results: [...fromRuns.results, ...statusResults(statuses.body.statuses)] };
}

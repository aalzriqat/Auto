/**
 * SCRUM-1149 phase 2(c): shadow-mode miss detection for the affected unit-test
 * selection. NOT a required check.
 *
 *   node scripts/ci/shadowMissCheck.mjs --plan unit-plan.json
 *
 * The full suite ran. This compares the test files that FAILED in it with the set
 * the affected selection would have run. A failing file outside that set is a
 * SELECTION MISS: the reduced run would have shown a green check for a red
 * change. Exit 1 on a miss, 0 otherwise (a failed slice whose failing files
 * cannot be read is a warning: infrastructure, not selection).
 *
 * Failing files come from the slice job logs (REST: list jobs for a workflow run
 * attempt, download a job's logs), so no slice step has to change. GitHub docs:
 * https://docs.github.com/en/rest/actions/workflow-jobs
 */
import { appendFileSync, readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

/** The default `sort()` order (UTF-16 code units) as an explicit comparator. Local on purpose: this check loads no graph code. */
const compareCodeUnits = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

const SLICE_JOB = /^unit-and-integration slice \d+\/\d+$/;
// The log is colourised: ESC [ ... m. Built from the character code so no control character sits in a regex literal.
const ANSI = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, "g");
const TIMESTAMP = /^\d{4}-\d{2}-\d{2}T[\d:.]+Z\s?/;
const FAIL_LINE = /(?:^|\s)FAIL\s+(?:\|[^|]*\|\s*)?([\w@./\\()[\]-]+\.test\.tsx?)(?=\s|$)/;

/**
 * Test files named by vitest `FAIL  <file> > <test>` and `FAIL  <file> [ <file> ]` lines.
 * @param {string} log
 * @returns {string[]}
 */
export function parseFailingTestFiles(log) {
  const files = new Set();
  for (const raw of String(log).split("\n")) {
    const line = raw.replace(ANSI, "").replace(TIMESTAMP, "").replace(/\r$/, "");
    const match = FAIL_LINE.exec(line);
    if (match) files.add(match[1].replace(/\\/g, "/").replace(/^\.\//, ""));
  }
  return [...files].sort(compareCodeUnits);
}

/**
 * @param {{ failing: string[], selected: string[] }} input
 * @returns {{ misses: string[], covered: string[] }}
 */
export function compareFailures({ failing, selected }) {
  const chosen = new Set(selected);
  return { misses: failing.filter((f) => !chosen.has(f)), covered: failing.filter((f) => chosen.has(f)) };
}

/** @typedef {(path: string) => Promise<any>} GetJson */
/** @typedef {(path: string) => Promise<string>} GetText */

/**
 * The failing test files of every failed slice job of this run attempt.
 * @param {{ repo: string, runId: string, attempt: string, getJson: GetJson, getText: GetText }} input
 */
export async function collectFailures({ repo, runId, attempt, getJson, getText }) {
  /** @type {{ id: number, name: string, conclusion: string | null }[]} */
  const jobs = [];
  for (let page = 1; page <= 10; page += 1) {
    const answer = await getJson(`repos/${repo}/actions/runs/${runId}/attempts/${attempt}/jobs?per_page=100&page=${page}`);
    const batch = answer?.jobs ?? [];
    jobs.push(...batch);
    if (batch.length < 100) break;
  }
  const slices = jobs.filter((job) => SLICE_JOB.test(job.name));
  const failedSlices = slices.filter((job) => job.conclusion !== "success" && job.conclusion !== "skipped");
  const failing = new Set();
  const unattributed = [];
  for (const job of failedSlices) {
    const files = job.conclusion === "failure" ? parseFailingTestFiles(await getText(`repos/${repo}/actions/jobs/${job.id}/logs`)) : [];
    if (files.length === 0) unattributed.push(`${job.name} (${job.conclusion})`);
    for (const file of files) failing.add(file);
  }
  return { sliceCount: slices.length, failedSlices: failedSlices.length, failing: [...failing].sort(compareCodeUnits), unattributed };
}

/** @param {string} requestPath @param {Record<string, string | undefined>} env */
async function githubGet(requestPath, env, accept) {
  if (!env.GH_TOKEN) throw new Error("GH_TOKEN is not set");
  const response = await fetch(`https://api.github.com/${requestPath}`, {
    headers: { Accept: accept, Authorization: `Bearer ${env.GH_TOKEN}`, "X-GitHub-Api-Version": "2022-11-28" },
    signal: AbortSignal.timeout(60_000),
  });
  if (!response.ok) throw new Error(`GitHub GET ${requestPath.split("?")[0]} answered ${response.status}`);
  return response;
}

/**
 * @param {string[]} args
 * @param {Record<string, string | undefined>} env
 * @param {string} cwd
 * @param {{ getJson?: GetJson, getText?: GetText }} [io]
 * @returns {Promise<number>} the exit code
 */
export async function main(args, env, cwd, io = {}) {
  const summary = (text) => {
    console.log(text);
    try {
      if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, `${text}\n`);
    } catch (error) {
      console.log(`::warning title=Shadow check::job summary not written: ${describe(error)}`);
    }
  };
  try {
    return await check(args, env, cwd, io, summary);
  } catch (error) {
    // The check is advisory: an unreadable plan or an API error (a 503 on the jobs list) is "no data", never a miss and never a crash.
    summary(`## Affected shadow check\n\nNo data: ${describe(error)}. This says nothing about whether the selection missed a failure.`);
    console.log(`::warning title=Shadow check::no data: ${describe(error)}`);
    return 0;
  }
}

const describe = (error) => String(error instanceof Error ? error.message : error).replace(/[\r\n]+/g, " ").slice(0, 300);

async function check(args, env, cwd, io, summary) {
  const planPath = args[args.indexOf("--plan") + 1];
  const plan = JSON.parse(readFileSync(path.resolve(cwd, planPath), "utf8"));
  const affected = plan?.affected;
  if (affected?.status !== "selected" || !Array.isArray(affected.selected)) {
    summary(`## Affected shadow check\n\nNo reduced selection was made for this run (${affected?.status ?? "no affected section"}: ${affected?.reason ?? "switch off"}). Nothing to compare.`);
    return 0;
  }
  const getJson = io.getJson ?? (async (p) => (await githubGet(p, env, "application/vnd.github+json")).json());
  const getText = io.getText ?? (async (p) => (await githubGet(p, env, "application/vnd.github+json")).text());
  const { sliceCount, failedSlices, failing, unattributed } = await collectFailures({
    repo: env.GITHUB_REPOSITORY ?? "",
    runId: env.GITHUB_RUN_ID ?? "",
    attempt: env.GITHUB_RUN_ATTEMPT ?? "1",
    getJson,
    getText,
  });
  if (sliceCount === 0) {
    // A re-run of only some jobs, or an attempt without slice jobs: nothing was observed, so nothing can be said.
    summary("## Affected shadow check\n\nNo data: this run attempt has no unit-and-integration slice jobs to read. Zero misses is NOT claimed.");
    console.log("::warning title=Shadow check::no data: no slice jobs in this run attempt");
    return 0;
  }
  const { misses, covered } = compareFailures({ failing, selected: affected.selected });
  const lines = [
    "## Affected shadow check",
    "",
    `The affected selection would have run ${affected.selected.length} of ${affected.total} test files. The full suite ran ${sliceCount} slices, ${failedSlices} failed.`,
    `Failing test files: ${failing.length} (${covered.length} inside the selection, ${misses.length} outside).`,
  ];
  if (unattributed.length > 0) lines.push("", `Could not read failing files from: ${unattributed.join(", ")}. A failure there is not attributed.`);
  if (misses.length > 0) lines.push("", "**SELECTION MISS.** These failed in the full run and the affected selection would not have run them:", ...misses.map((f) => `- \`${f}\``));
  summary(lines.join("\n"));
  for (const item of unattributed) console.log(`::warning title=Shadow check::${item}: failing test files could not be read`);
  // Visible, not blocking: the job has continue-on-error, so the red job and these annotations do not fail the Tests workflow.
  for (const file of misses) console.log(`::error title=SELECTION MISS::${file} failed in the full run but is not in the affected selection`);
  return misses.length > 0 ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await main(process.argv.slice(2), process.env, process.cwd());
}

/**
 * Which pull request, and which base commit, a GitHub merge-queue group was built for.
 *
 * GitHub names the group's temporary branch `gh-readonly-queue/<base branch>/pr-<number>-<sha>`. The sha is the group's
 * BASE sha, the first parent of the group's head commit, not its head sha (recorded pair from github/docs: branch
 * `.../pr-43247-156b329...`, head `50057a8...`, whose first parent is `156b329...`). A workflow_run of the queue's Tests
 * run reports the branch as `head_branch` and the group's head commit as `head_sha`; both are checked against each other
 * here, so a hand-made branch name cannot point the callers at another PR. The number is the PR the group was created
 * for; with one PR per group (ruleset max_entries_to_merge 1) it is the only PR the group adds.
 *
 * Env: HEAD_BRANCH, HEAD_SHA, REPO, GH_TOKEN, GITHUB_ENV. Appends PR_NUMBER and BASE_SHA to GITHUB_ENV.
 */
import { appendFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const QUEUE_BRANCH = /^(?:refs\/heads\/)?gh-readonly-queue\/main\/pr-([1-9]\d{0,8})-([0-9a-f]{40})$/;
const FULL_SHA = /^[0-9a-f]{40}$/;

/** @param {unknown} branch @returns {{ number: number, baseSha: string } | undefined} */
export function parseQueueBranch(branch) {
  const match = typeof branch === "string" ? QUEUE_BRANCH.exec(branch) : null;
  return match ? { number: Number(match[1]), baseSha: match[2] } : undefined;
}

/** First parent of a commit through the REST API, or undefined when unreadable. */
export async function apiParent(env, sha, fetchImpl = fetch) {
  try {
    const response = await fetchImpl(`https://api.github.com/repos/${env.REPO}/commits/${sha}`, {
      headers: { authorization: `Bearer ${env.GH_TOKEN}`, accept: "application/vnd.github+json", "x-github-api-version": "2022-11-28" },
    });
    return response.status === 200 ? (await response.json())?.parents?.[0]?.sha : undefined;
  } catch {
    return undefined;
  }
}

/**
 * @param {Record<string, string | undefined>} [env]
 * @param {(sha: string) => Promise<string | undefined>} [parentOf]
 * @param {(path: string, text: string) => void} [append]
 * @param {(line: string) => void} [err]
 * @returns {Promise<number>}
 */
export async function main(env = process.env, parentOf = (sha) => apiParent(env, sha), append = appendFileSync, err = console.error) {
  const parsed = parseQueueBranch(env.HEAD_BRANCH);
  if (!parsed || !FULL_SHA.test(env.HEAD_SHA ?? "")) {
    err("::error::This is not a merge group built for one pull request; refusing to pass.");
    return 1;
  }
  if ((await parentOf(env.HEAD_SHA)) !== parsed.baseSha) {
    err("::error::The queue branch's sha is not the parent of the group's head commit; refusing to pass.");
    return 1;
  }
  append(env.GITHUB_ENV ?? "", `PR_NUMBER=${parsed.number}\nBASE_SHA=${parsed.baseSha}\n`);
  return 0;
}

/** Runs main and turns any unexpected rejection into a failing exit code instead of an unhandled promise. */
export async function runCli(run = main, err = console.error) {
  try {
    return await run();
  } catch (error) {
    err(`::error::Merge-group check crashed: ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  process.exitCode = await runCli();
}

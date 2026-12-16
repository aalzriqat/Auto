/**
 * Which pull request a GitHub merge-queue group was built for.
 *
 * `skill-evidence` is a pull_request_target check that reads the PR body and comments. A merge_group event carries no
 * PR. GitHub names the temporary branch `gh-readonly-queue/<base>/pr-<number>-<head sha>` (merge queue docs,
 * "Managing a merge queue"; the payload's `merge_group.head_ref` is the full ref). The number is the PR this group was
 * created for; earlier entries of a longer queue were checked in their own groups. The ref must repeat the event's own
 * head sha, so a hand-made branch name cannot point the check at another PR.
 */
import { appendFileSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const QUEUE_REF = /^(?:refs\/heads\/)?gh-readonly-queue\/main\/pr-([1-9][0-9]{0,8})-([0-9a-f]{40})$/;

/** @param {unknown} headRef @param {unknown} headSha */
export function queuedPrNumber(headRef, headSha) {
  const match = typeof headRef === "string" ? QUEUE_REF.exec(headRef) : null;
  if (!match || typeof headSha !== "string" || !/^[0-9a-f]{40}$/.test(headSha) || match[2] !== headSha) return undefined;
  return Number(match[1]);
}

/**
 * Appends `PR_NUMBER=<n>` to GITHUB_ENV; exits 1 when the event is not a well-formed merge group.
 * @param {Record<string, string | undefined>} [env]
 * @param {(path: string) => string} [read]
 * @param {(path: string, text: string) => void} [append]
 * @param {(line: string) => void} [err]
 */
export function main(env = process.env, read = (p) => readFileSync(p, "utf8"), append = appendFileSync, err = console.error) {
  let group;
  try {
    group = JSON.parse(read(env.GITHUB_EVENT_PATH ?? "")).merge_group;
  } catch {
    err("::error::The event payload is missing or is not JSON; refusing to pass.");
    return 1;
  }
  const number = env.GITHUB_EVENT_NAME === "merge_group" ? queuedPrNumber(group?.head_ref, group?.head_sha) : undefined;
  if (number === undefined) {
    err("::error::This is not a merge group built for one pull request; refusing to pass.");
    return 1;
  }
  append(env.GITHUB_ENV ?? "", `PR_NUMBER=${number}\n`);
  return 0;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) process.exitCode = main();

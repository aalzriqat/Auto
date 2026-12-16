/**
 * Which commits the secret-scan job hands to gitleaks (SCRUM-753).
 *
 * A port of gitleaks/gitleaks-action at ff98106e (the commit behind the v2 pin), so that replacing the action with the
 * open-source CLI keeps its scan ranges: src/index.js (event handling) and src/gitleaks.js (Scan argument building).
 * Two deliberate, stricter differences, both fail-closed: a pull request or merge group scans the event's own
 * base..head (the action asked the API for the PR commits, first page only), and every id is validated as a full
 * 40-character lower-case hex string before it reaches git. The payload is read from the event file, never from env
 * (large pushes overflow the environment, E2BIG), exactly as the action did (src/index.js:32).
 */
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const FULL_SHA = /^[0-9a-f]{40}$/; // JS `$` without the m flag matches only at the very end, so a trailing newline is refused
const ZERO_SHA = "0".repeat(40);
const isSha = (value) => typeof value === "string" && FULL_SHA.test(value);

const scan = (logOpts) => ({ action: "scan", logOpts });
const skip = (reason) => ({ action: "skip", reason });
const fail = (reason) => ({ action: "fail", reason });

/** base..head for a pull request or merge group; an unusable pair is refused (the action had no such case). */
function explicitRange(label, base, head, isCommit) {
  if (!isSha(base) || !isSha(head) || base === ZERO_SHA || !isCommit(base) || !isCommit(head)) {
    return fail(`Cannot determine the commit range to scan for ${label}; refusing to pass.`);
  }
  return scan(`--no-merges --first-parent ${base}..${head}`);
}

/** src/index.js:152-173 (push) with src/gitleaks.js:103-112 (Scan arguments). */
function pushRange(event, isCommit) {
  const { before, after, commits } = event ?? {};
  // Repository addition: a usable `before` scans exactly the pushed commits.
  if (isSha(before) && isSha(after) && before !== ZERO_SHA && isCommit(before) && isCommit(after)) {
    return scan(`--no-merges --first-parent ${before}..${after}`);
  }
  // Otherwise the range comes from the payload's commit list, as in the action.
  if (!Array.isArray(commits)) return fail("The push payload has no commit list; refusing to pass.");
  if (commits.length === 0) return skip("No commits to scan"); // src/index.js:155-158
  const ids = commits.map((commit) => commit?.id);
  if (!ids.every(isSha)) return fail("The push payload has a commit id that is not a full SHA; refusing to pass.");
  const first = ids[0]; // src/index.js:161 baseRef = commits[0].id
  const last = ids[ids.length - 1]; // src/index.js:162 headRef = commits[last].id
  // The tip that is checked out must be what is scanned; the action never checked this, so it is added here.
  if (!isSha(after) || last !== after || !isCommit(last)) {
    return fail("The last pushed commit is not the pushed tip; refusing to pass.");
  }
  // src/gitleaks.js:104-107: one commit is scanned with `-1`, merge or root alike.
  if (first === last) return scan(`-1 ${last}`);
  // src/gitleaks.js:108-111. `<first>^` must exist; the action had no root case and git failed (src/index.js:201-203).
  if (!isCommit(first) || !isCommit(`${first}^`)) return fail("The first pushed commit has no parent to scan from; refusing to pass.");
  return scan(`--no-merges --first-parent ${first}^..${last}`);
}

/**
 * @param {{eventName: string|undefined, event: any, isCommit: (rev: string) => boolean}} input
 * @returns {{action: "scan", logOpts: string|null} | {action: "skip", reason: string} | {action: "fail", reason: string}}
 */
export function decideScanRange({ eventName, event, isCommit }) {
  switch (eventName) {
    case "push":
      return pushRange(event, isCommit);
    case "pull_request": // src/index.js:182-188 (ScanPullRequest)
      return explicitRange("pull_request", event?.pull_request?.base?.sha, event?.pull_request?.head?.sha, isCommit);
    case "merge_group": // not in the action: a merge group scans its own base..head, failing closed
      return explicitRange("merge_group", event?.merge_group?.base_sha, event?.merge_group?.head_sha, isCommit);
    case "workflow_dispatch": // src/index.js:176-181: no --log-opts, all history
    case "schedule":
      return scan(null);
    default: // src/index.js:43-46
      return fail(`The ${eventName} event is not supported; refusing to pass.`);
  }
}

const gitIsCommit = (rev) => spawnSync("git", ["cat-file", "-e", `${rev}^{commit}`], { stdio: "ignore" }).status === 0;

/**
 * Prints one line for the workflow: `--log-opts=...`, `ALL` (whole history), or `SKIP <reason>`; exits 1 on a refusal.
 * @param {Record<string, string | undefined>} [env]
 * @param {(path: string, encoding: "utf8") => string} [readFile]
 * @param {(rev: string) => boolean} [isCommit]
 * @param {(line: string) => void} [out]
 * @param {(line: string) => void} [err]
 * @returns {number} the exit code
 */
export function main(env = process.env, readFile = /** @type {(path: string, encoding: "utf8") => string} */ (readFileSync), isCommit = gitIsCommit, out = console.log, err = console.error) {
  let event;
  try {
    event = JSON.parse(readFile(env.GITHUB_EVENT_PATH ?? "", "utf8"));
  } catch {
    err("::error::The event payload file is missing or is not JSON; refusing to pass.");
    return 1;
  }
  const decision = decideScanRange({ eventName: env.GITHUB_EVENT_NAME, event, isCommit });
  if (decision.action === "fail") {
    err(`::error::${decision.reason}`);
    return 1;
  }
  out(decision.action === "skip" ? `SKIP ${decision.reason}` : decision.logOpts === null ? "ALL" : `--log-opts=${decision.logOpts}`);
  return 0;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) process.exitCode = main();

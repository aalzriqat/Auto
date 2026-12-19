/**
 * Proof that the pull request head the skill-evidence judge reads is the revision a merge group was built from.
 *
 * The judge reads the PR's CURRENT head by number. GitHub builds the group's head commit by merging the PR head onto the
 * group's base (the first parent of the group head), so a clean merge of the two has exactly the group head's tree:
 * `git merge-tree --write-tree <base> <pr head>` (git docs: git-merge-tree) prints that tree. A PR head that moved after
 * enqueue merges to a different tree and is refused; a reworded head with identical content is the same revision. A
 * conflict, a missing object or a malformed sha is a refusal.
 *
 * Env (CLI): BASE_SHA, HEAD_SHA (group head), PR_HEAD_REF (default refs/autoflow/pr-head, fetched from refs/pull/N/head).
 */
import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { resolveTrustedGitExecutable } from "../trustedGit.mjs";

const FULL_SHA = /^[0-9a-f]{40}$/;

const defaultGit = (repo) => (args) =>
  execFileSync(resolveTrustedGitExecutable(), ["-C", repo, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

/** @returns {{ ok: true } | { ok: false, reason: string }} */
export function groupBuiltFromPrHead({ baseSha, prHeadSha, groupHeadSha, repo = ".", git = defaultGit(repo) }) {
  if (![baseSha, prHeadSha, groupHeadSha].every((sha) => FULL_SHA.test(sha ?? ""))) {
    return { ok: false, reason: "The base, PR head and group head must each be a full sha." };
  }
  try {
    const mergedTree = git(["merge-tree", "--write-tree", "--no-messages", baseSha, prHeadSha]).split("\n")[0];
    const groupTree = git(["rev-parse", `${groupHeadSha}^{tree}`]);
    return mergedTree === groupTree
      ? { ok: true, prHeadSha }
      : { ok: false, reason: `The PR's current head ${prHeadSha} is not the revision this merge group was built from.` };
  } catch {
    return { ok: false, reason: "The PR head could not be merged onto the group's base, or an object is missing." };
  }
}

export function main(env = process.env, append = appendFileSync, git = defaultGit("."), err = console.error) {
  let prHeadSha;
  try {
    prHeadSha = git(["rev-parse", "--verify", `${env.PR_HEAD_REF ?? "refs/autoflow/pr-head"}^{commit}`]);
  } catch {
    err("::error::The PR head was not fetched; refusing to pass.");
    return 1;
  }
  const result = groupBuiltFromPrHead({ baseSha: env.BASE_SHA, prHeadSha, groupHeadSha: env.HEAD_SHA, git });
  if (!result.ok) {
    err(`::error::${result.reason}`);
    return 1;
  }
  // The judge must read exactly this head (EXPECTED_HEAD_SHA in checkPrSkillEvidence.mjs).
  append(env.GITHUB_ENV ?? "", `PROVEN_PR_HEAD=${result.prHeadSha}\n`);
  return 0;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) process.exitCode = main();

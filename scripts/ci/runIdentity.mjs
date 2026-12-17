/**
 * SCRUM-1149: which workflow run a slice map belongs to.
 *
 * A slice map's hashes travel inside the artifact, so they bind nothing to the run:
 * an intact `coverage-maps-N` from ANOTHER run (a run whose coverage was better)
 * would be self-consistent and replace this run's map at the download boundary. The
 * slice therefore writes the run identity into the hashed content of its header and
 * the aggregator requires it to match its own environment.
 *
 * The rule, from GitHub's documented behaviour:
 *  - GITHUB_RUN_ID is "a unique number for each workflow run"; GITHUB_RUN_ATTEMPT is
 *    "a unique number for each attempt of a particular workflow run"
 *    (docs.github.com/actions/reference/workflows-and-actions/variables).
 *  - Re-running failed jobs starts a new attempt of the SAME run id, with the same
 *    GITHUB_SHA ("The workflow will also use the same GITHUB_SHA ... of the original
 *    event"; jobs not re-run keep their outputs of the previous attempt:
 *    docs.github.com/actions/managing-workflow-runs-and-deployments/managing-workflow-runs/re-running-workflows-and-jobs).
 *    A slice that passed in attempt 1 is not re-run when only the aggregator is, so its
 *    map carries attempt 1 while the aggregator runs attempt 2. Hence: same run id,
 *    same sha, and a slice attempt NO NEWER than the aggregator's.
 *
 * The old path (`vitest --merge-reports` over `coverage-blobs-*`) had no such binding
 * in the data: the only run scoping was `actions/download-artifact` listing the
 * current run's artifacts (no `run-id` input). That scoping is still there; this is
 * a second, content-level binding on top of it.
 *
 * Fail closed: an absent or malformed variable refuses, unless the explicit local
 * override (`AUTOFLOW_COVERAGE_LOCAL_IDENTITY=1`) is set AND no GitHub variable is
 * present at all; then a fixed local identity is used on both sides.
 */
const LOCAL = Object.freeze({ runId: "local", attempt: "1", sha: "local" });

export function runIdentity(env) {
  const names = ["GITHUB_RUN_ID", "GITHUB_RUN_ATTEMPT", "GITHUB_SHA"];
  const present = names.filter((name) => env[name] !== undefined && env[name] !== "");
  if (present.length === 0) {
    if (env.AUTOFLOW_COVERAGE_LOCAL_IDENTITY === "1") return { ...LOCAL };
    throw new Error("GITHUB_RUN_ID, GITHUB_RUN_ATTEMPT and GITHUB_SHA are not set; refusing to bind coverage to no run (outside CI set AUTOFLOW_COVERAGE_LOCAL_IDENTITY=1 for a local test).");
  }
  const identity = { runId: env.GITHUB_RUN_ID, attempt: env.GITHUB_RUN_ATTEMPT, sha: env.GITHUB_SHA };
  if (present.length !== names.length || !/^[1-9]\d*$/.test(identity.runId) || !/^[1-9]\d*$/.test(identity.attempt) || !/^[0-9a-f]{40}$/.test(identity.sha)) {
    throw new Error("GITHUB_RUN_ID, GITHUB_RUN_ATTEMPT and GITHUB_SHA must all be set and well-formed (numbers and a 40-hex sha); refusing.");
  }
  return identity;
}

/** The identity object a slice writes into its hashed content. */
export const sliceIdentity = (own, { mode, slice, sliceCount }) => ({ ...own, mode, slice, sliceCount });

/** Throws unless a slice map's recorded identity belongs to this run (see the rule above). */
export function assertIdentityBelongs(found, own, { mode, slice, sliceCount }, where) {
  const same = (field, expected) => found?.[field] === expected;
  const attempt = Number(found?.attempt);
  const ok =
    same("runId", own.runId) &&
    same("sha", own.sha) &&
    same("mode", mode) &&
    same("slice", slice) &&
    same("sliceCount", sliceCount) &&
    typeof found?.attempt === "string" &&
    /^[1-9]\d*$/.test(found.attempt) &&
    attempt <= Number(own.attempt);
  if (!ok) {
    throw new Error(
      `${where}: the slice map was not written by this run (recorded ${JSON.stringify(found)}; this run is run ${own.runId} attempt ${own.attempt} ` +
        `sha ${own.sha}, ${mode} slice ${slice}/${sliceCount}; a slice may carry an attempt no newer than the aggregator's). A map from another run, commit, mode or slice is refused.`,
    );
  }
}

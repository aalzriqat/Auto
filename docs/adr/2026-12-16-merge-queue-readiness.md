# Merge queue readiness: every required gate on the exact merged tree

Status: proposed (owner approved enabling the GitHub merge queue on `main`, 2026-12-16). Nothing here is applied: the ruleset below is applied by the owner after this PR is merged by the ordinary route.

## Problem

A merge queue builds a temporary branch `gh-readonly-queue/main/pr-<N>-<sha>` and starts the `merge_group` event on it. GitHub starts no Actions workflow for a queued PR unless the workflow lists `merge_group`, and "the merge will fail because the required status check is never reported" (GitHub Docs, *Managing a merge queue*; *Events that trigger workflows: merge_group*). A rehearsal on a throwaway organisation repository confirmed that every required check must report on the queue's commit or the queue stalls. `main` has 13 required checks. Four things in this repository do not work on `merge_group` as they are:

1. Tests, Accounting Cloud Rehearsal and Skill Evidence have no `merge_group` trigger.
2. `skill-evidence` runs on `pull_request_target` and reads the PR body and comments. A merge group has no PR event.
3. `SonarCloud Code Analysis` (app 12526) and `Analyze (javascript-typescript)` (CodeQL default setup) analyse pull requests. Neither product documents merge-group analysis; the SonarSource community threads on merge queues show no supported answer, and GitHub's code-scanning page says the `merge_group` trigger must be added to the workflow, which default setup does not let us edit.
4. After a queue merge, `main`'s tip is the queue's own commit, so it carries the `merge_group` run and the push run of every check name. The release guard (`scripts/releaseGuard.ts`, read by `assertReleaseChecks.mjs` and `checkReleaseAuthority.mjs`) refuses any required identity that appears twice, which would refuse every release.

## Invariant

Nothing merges to `main` unless every required gate passed on the exact merged tree, or on a proven-equal tree.

## Options

- A. Required checks only on `pull_request` and no queue. This is today's state; the PR's merge ref is stale against `main` whenever another PR lands first, which is why branch protection needs `strict`.
- B. Queue plus `merge_group` triggers on our workflows (exact tree), with externally produced checks dropped from the queue. Drops Sonar and CodeQL from the gate: rejected.
- C. B plus a `merge_group` stand-in job per external check that proves the queued PR's head has the check green from the real app and that the group changes exactly the PR's files (path, status, blob sha). Chosen.
- D. Move CodeQL to an advanced workflow with `merge_group` and run our own Sonar scan on the queue. Exact tree, but a large, secret-bearing change to protected controllers: follow-up, not day one.

## Decision

1. `merge_group` (types `checks_requested`, branches `main`) is added to `test.yml` and `accounting-rehearsal.yml`. Every required job already runs on every event (no path filters), so each reports on the queue's commit. `scripts/ci/selectUnitTests.mjs` returns the full suite for every event except `pull_request`, so a merge group is never docs-only; the guardrails read their allowance from `origin/main`, never the candidate tree; `gitleaksScanRange.mjs` already scans a merge group's own `base_sha..head_sha`. All downstream `workflow_run` controllers (Sonar PR report, trusted accounting rehearsal, scenario completion) act only on `pull_request` or `push` runs, so a merge-group run starts no cloud rehearsal and publishes no scanner result.
2. `skill-evidence.yml` also runs on `merge_group`. It checks out `main` (not the candidate tree), `scripts/skillEnforcement/mergeGroupPr.mjs` reads the PR number from `merge_group.head_ref` (and refuses a ref whose sha is not the event's `head_sha`), and the unchanged `checkPrSkillEvidence.mjs` re-judges that PR live from the API. The ruleset sets one PR per group, so the number in the ref is the only PR the group adds; earlier entries were judged in their own groups.
3. `merge-queue-gates.yml` (merge_group only) holds two jobs named exactly `SonarCloud Code Analysis` and `Analyze (javascript-typescript)`. Each runs `scripts/ci/queueExternalCheck.mjs` from `main`: the queued PR must be open against `main`; its head must carry the named check from the expected app (`sonarqubecloud`, `github-actions`; verified on a live `main` commit), the newest such run green; and `compare base_sha...head_sha` must list the same files, statuses and blob shas as `pulls/N/files`. Unreadable, ambiguous, empty or over 3000-file results refuse. The rest of the group's tree is covered by the full Tests run on the queue's commit. A required check is matched by name and, optionally, `integration_id` (REST *Repository rules*: `integration_id` is optional). Sonar is therefore listed without an app id so the Actions job can satisfy it; the other twelve stay pinned to GitHub Actions (15368). The same trust boundary already exists for every `pull_request` job, because a PR runs its own copy of `test.yml`.
4. Release guard: `releaseChecks.mjs` marks results whose check suite ran on a `gh-readonly-queue/*` branch; `evaluateRequiredChecks` sets such a result aside only when a non-queue result exists for the same producer and name. Two non-queue results (hand dispatch, the `osv-scanner` collision) still refuse; a red push result is never hidden by a green queue result.
5. `scenario-runner.yml` is deliberately unchanged: its evidence (`hostedReplayCandidate`, the completion controller) is bound to `refs/pull/<N>/merge` and `pull_request` runs, and `local-scenarios` is not one of the 13. Queue-time scenario replays are a follow-up.

## Evidence

GitHub Docs: *Managing a merge queue* (merge_group trigger, `gh-readonly-queue/` branch, queue and PR checks coupled); *Events that trigger workflows* (`merge_group`: `checks_requested`, `GITHUB_SHA`/`GITHUB_REF` are the group's); REST *Repository rules* (`required_status_checks.integration_id` optional; `merge_queue` parameters). Tests: `scripts/skillEnforcement/mergeGroupPr.test.ts`, `scripts/ci/queueExternalCheck.test.ts`, `scripts/releaseMergeQueueResults.test.ts`, `scripts/mergeQueueWorkflows.test.ts`, each written to fail first.

## Rollout

1. Merge this PR by the ordinary route (the scripts must exist on `main` before the queue uses them).
2. Apply `docs/adr/2026-12-16-merge-queue-ruleset.json` as a repository ruleset (`POST /repos/AutoflowDealer/Auto/rulesets`) and then remove the classic protection of `main`, or leave it until the first queue merge is seen green (overlapping rules are cumulative).
3. Queue a docs-only PR first. Expect: all 13 contexts report on the queue branch; the squash commit lands; the next release dispatch passes the guard.

## Residual risk and follow-ups

- A PR can edit `merge-queue-gates.yml` or `test.yml`, which run from the queue's commit; this equals today's exposure for `test.yml`. Review stays the control.
- A group's other files differ from the tree Sonar analysed whenever `main` moved; only the PR's own diff is proven equal. Follow-up: option D.
- Other follow-ups: `local-scenarios` on the queue; `Analyze (actions)` (required by the release guard, not by the 13) is produced by the push run only.

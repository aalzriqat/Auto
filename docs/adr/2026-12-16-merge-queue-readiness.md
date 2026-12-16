# Merge queue readiness: every required gate on the exact merged tree

Status: proposed (owner approved enabling the GitHub merge queue on `main`, 2026-12-16). Nothing here is applied: the ruleset is applied by the owner after this PR is merged by the ordinary route.

## Problem

A merge queue builds a temporary branch `gh-readonly-queue/main/pr-<N>-<sha>` and starts the `merge_group` event on it. GitHub starts no Actions workflow for a queued PR unless the workflow lists `merge_group`, and the queue then waits on every required check (GitHub Docs, *Managing a merge queue*; *Events that trigger workflows: merge_group*). A rehearsal on a throwaway organisation repository confirmed it. `main` has 13 required checks, and each needs a producer on the queue's commit that the queued PR's own files cannot replace: a `merge_group` run executes the YAML in the candidate tree, so a PR could rewrite a job to pass itself.

## Invariant

Nothing merges to `main` unless every required gate passed on the exact merged tree, or on a proven-equal tree.

## Facts established

- The sha at the end of the branch name is the group's **base** sha, the first parent of its head commit (recorded pair from github/docs: `.../pr-43247-156b329...`, head `50057a8...`, parent `156b329...`; `scripts/skillEnforcement/mergeGroupPr.test.ts`). A `workflow_run` of a `merge_group` run carries `head_branch` = that branch and `head_sha` = the group's head, with an empty `pull_requests` list.
- CodeQL default setup: the GitHub pages for default setup and merge protection do not state `merge_group` support. GitHub's advanced-setup guidance says to add `merge_group` to the workflow when a merge queue is used, which default setup does not let us edit. So default setup is treated as not reporting on the queue.
- SonarQube Cloud documents pull request analysis (head commit of the source branch against the target) and nothing for `merge_group`. SonarSource staff call it unsupported and suggest passing the pull request key by hand (community threads on merge queues). Whether Sonar then posts its GitHub check on `sonar.scm.revision` is **not confirmed by its documentation**; the rollout below rehearses it.
- REST *Repository rules*: `required_status_checks[].integration_id` is optional, and a check matched without it can be produced by any app, including a PR-editable Actions job. So every producer stays pinned.

## Decision

1. **Triggers.** `merge_group` (`checks_requested`, branches `main`) is added to `test.yml` and `accounting-rehearsal.yml`; every required job there already runs on every event. `selectUnitTests.mjs` runs the full suite for any event but `pull_request`; the guardrails read `origin/main`; `gitleaksScanRange.mjs` scans a group's own range. Downstream `workflow_run` controllers act only on `pull_request` or `push` runs.
2. **CodeQL.** New `codeql.yml` (advanced setup: push, pull_request, `merge_group`, weekly) with jobs named `Analyze (javascript-typescript)` and `Analyze (actions)`, so the real check reports on the queue commit under the same pinned app (GitHub Actions, 15368). It runs the security-extended query suite, as the live default setup does (pinned by a test). **The owner must switch default setup off when this merges**, or each check is reported twice.
3. **Sonar.** App 12526 stays pinned. `sonar-merge-queue.yml` is a `workflow_run` of the queue's `Tests` run (main's YAML, with secrets): it verifies the branch against the group's head commit (`mergeGroupPr.mjs`), checks the coverage stamp equals the head sha, validates the LCOV against the commit (`validateLcovSources.cjs`), and scans the commit as a PULL REQUEST analysis (`sonar.pullrequest.key=N`, `branch=<queue branch>`, `base=main`, `sonar.scm.revision=<head sha>`), then requires an OK gate for that analysis. SonarQube Cloud posts the check itself. No stand-in job, no forged status; the candidate is data only, as in `sonar-pr-report.yml`.
4. **skill-evidence.** `skill-evidence.yml` is unchanged (`pull_request_target`). `skill-evidence-queue.yml` is a `workflow_run` (requested) of the queue's `Tests` run, running main's YAML and scripts: `mergeGroupPr.mjs` finds the PR and base, the unchanged `checkPrSkillEvidence.mjs` judges it live, and `postQueueCheck.mjs` creates a completed check run named `skill-evidence` on the group's head commit through the Checks API (REST *Create a check run*, `checks: write`). Success needs two proofs: the judge passes, and queueRevision.mjs shows the PR's CURRENT head built this group (the group head's tree equals git merge-tree --write-tree <base> <PR head>, git docs: git-merge-tree), so a PR head that moved after enqueue posts `failure`. Both queue workflows also require workflow_run.path == '.github/workflows/test.yml'. A failed or unparsable run posts `failure`. Residual exposure, equal to today's PR side: a PR can add its own Actions job named `skill-evidence`.
5. **Release guard.** `readCheckResults` drops every result whose suite belongs to a `merge_group` workflow run on a `gh-readonly-queue/` branch (event and branch both), so the tip's release evidence is the push result only. For Sonar the release also binds to the trusted main analysis (live data: main's check run has details_url `...&branch=main` on a suite whose head_branch is `main`; a PR analysis has `...&pullRequest=<n>`; external_id is empty), so the queue's PR-style analysis neither satisfies the release nor makes two Sonar results ambiguous. Otherwise: a lone queue result counts for nothing, a hand-made `gh-readonly-queue/` branch (a `push` event) is not dropped, and two non-queue results still refuse as ambiguous.
6. **Rejected:** a `merge_group` Actions job named like an external check (impersonable, and a file-set comparison does not prove tree equality; the compare API also caps files); leaving Sonar unpinned.
7. `scenario-runner.yml` is unchanged: its evidence is bound to the `pull_request` merge ref and `local-scenarios` is not one of the 13.

## Evidence

GitHub Docs: *Managing a merge queue*; *Events that trigger workflows* (`merge_group`); REST *Repository rules* and *Create a check run*; SonarQube Cloud *Pull request analysis*. Tests, each written first and run red: `mergeGroupPr.test.ts`, `postQueueCheck.test.ts`, `releaseMergeQueueResults.test.ts`, `mergeQueueWorkflows.test.ts`.

## Ruleset

`docs/adr/2026-12-16-merge-queue-ruleset.json`: all 13 checks pinned (GitHub Actions 15368; SonarQube Cloud 12526), strict policy off, one PR per group, ALLGREEN, squash, 180 minute timeout, no bypass actors.

## Rollout

1. Merge this PR the ordinary route (the `workflow_run` workflows and scripts must be on `main` first), then switch CodeQL default setup off.
2. Apply the ruleset; keep classic protection until one queue merge is seen green.
3. Rehearse with a docs-only PR: all 13 contexts report on the queue branch, **in particular that SonarQube Cloud posts `SonarCloud Code Analysis` on the group's head commit** (unconfirmed above). If it does not, the queue stalls fail-closed, not open; disable the queue rather than weaken the ruleset.
4. After the first queue merge, check the release guard at the new tip: Sonar's tip result (branch analysis by `sonar-main.yml` plus the queue's PR analysis) must read as one `sonarqubecloud` result.

## Residual risks

- Owner action at merge: switch CodeQL default setup off, or each `Analyze` check is reported twice.
- The revision proof needs `git merge-tree --write-tree` to reproduce GitHub's merge; a difference refuses (fail-closed), and the PR is re-queued.
- The release binds Sonar to the main analysis from the check run alone (https, host `sonarcloud.io`, project `AutoflowDealer_Auto`, exactly one `branch=main`, no `pullRequest`): on a landed commit GitHub puts each non-Actions app's checks in one suite on the queue branch, so the suite branch is not used. If the Sonar project key changes, the constant in `releaseChecks.mjs` must change with it.

## Follow-ups

- PRE-EXISTING, identical on today's PR side (to be filed in Jira): a PR can add its own Actions job named `Analyze (javascript-typescript)` or `skill-evidence`, and the ruleset pin (GitHub Actions, 15368) accepts it. Closing it needs a different producer identity, not a queue change.
- PRE-EXISTING, identical on today's PR side (to be filed in Jira): the LCOV for the queue's Sonar scan is candidate-supplied (produced by the queue's Tests run); it is validated against the commit as on the PR side.
- Queue-time `local-scenarios`; `Analyze (actions)` is required by the release guard but not by the 13; Sonar reuses the PR analysis key N for the group.
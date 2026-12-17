# SCRUM-1149: one trusted completion run per producer event group

Status: accepted, 2026-12-16. Epic SCRUM-1151 (PR CI in 5 minutes).

## Problem

`scenario-completion.yml` runs on `workflow_run` of "PR scenario runner" and "Trusted Browser Attack
Swarm" for `requested`, `in_progress` and `completed`, plus `pull_request_target`. It had no
concurrency group, so one producer run started three completion runs, which queued behind the
20-runner limit.

## Decision

A workflow-level concurrency group keyed to the producer run
and attempt (`github.event.workflow_run.id` plus `run_attempt`) or, for admission events, to the PR number and head sha, with
`cancel-in-progress: false`.

- GitHub's concurrency documentation: a group has at most one running and one pending run, and "any
  existing pending job or workflow in the same concurrency group will be canceled" when a newer one
  queues. The final `completed` event is the newest, so it is never dropped.
- `cancel-in-progress` stays false: a running completion may be mid-publication (it revokes an earlier
  success before publishing the new verdict). Cancelling it would only leave the check pending until
  the next run.
- The controller is stateless. `resolveScenarioCompletionContext` and `verify` re-read the live state
  of both producers on every event, and the `verify` job keeps its own per-PR group. A skipped
  intermediate event therefore loses nothing.
- The key includes `run_attempt` (seat 2 finding on #1022): without it, a late callback from attempt 1 could replace attempt 2's pending `completed` run, and attempt 1 resolves no targets, so the verdict could stay pending. GitHub keeps one run id across re-runs and increments `run_attempt` (contexts reference, `github.run_attempt`).
- Result: two runs per producer run instead of three.

Source: https://docs.github.com/en/actions/writing-workflows/choosing-what-your-workflow-does/control-the-concurrency-of-workflows-and-jobs

## Pins

`scenarioCompletionWorkflow.test.ts` pins the group and `cancel-in-progress: false`. The workflow
fingerprint in `convexCredentialBoundary.test.ts` changes with the new block.

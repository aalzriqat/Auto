# SCRUM-1149: re-weight the test slices from measured CI data, and run 24 of them

Status: accepted for review, 2026-12-17. Part of the PR CI speed-up (epic SCRUM-1151, target about 5 minutes). Which tests run does not change: every census file still runs exactly once per mode. The `unit-plan` selector is owned by another lane and is untouched.

## Decision

1. `scripts/coverageWorkload.json` is rebuilt from the per-process timings of six green `Tests` runs (below). It now names 134 files (was 70) and prices every other file at 1.3 s (was 1.9 s).
2. The `unit-and-integration-slice` matrix goes from 12 to 24 slices. The runner's slice-count ceiling goes from 16 to 24 (`MAX_SLICES` in `scripts/runVitestCoverageShards.mjs`).
3. The slice job gets `timeout-minutes: 25` (it was the 360-minute default; slices were seen `in_progress` for 3 hours or more).
4. Workflow `concurrency` cancels only pull request runs: `cancel-in-progress: ${{ github.event_name == 'pull_request' }}`. The group key is `tests-${{ github.event.pull_request.number || github.run_id }}`.

## Data source

The `coverage-timings-*` artifacts of six `Tests` runs, all with conclusion `success`, 12 slices each, two Vitest processes at once per slice, 1,466 successful process lines in total:

| Run | Event | Branch | Head |
| --- | --- | --- | --- |
| 49492254403 | push | main | b17189a30 |
| 49531982777 | push | main | f11420c52 |
| 49563498201 | push | main | e5aa0bf19 |
| 49580153579 | push | main | 2e1025e7c |
| 49638327361 | push | main | 353c76b2d |
| 49904584733 | pull_request | claude/vite-critical-advisory | 16e09b738 |

They are committed as fixtures, `scripts/fixtures/coverageTimingsRun<id>.json` (`rows`: `[mode, wallSeconds, file indexes]`). They replace the six SCRUM-1046 fixtures, which described weights that are gone. `scripts/rebuildCoverageWorkload.test.ts` pins the committed weights against them.

Runner speed differs a lot between runs. The six runs' total process wall times are 13,768, 14,626, 14,851, 15,045, 17,080 and 18,329 s for the same census (a 33% spread). A per-run total check at 10% therefore cannot hold for any single model; see "Tests".

## Statistic: the median of identical processes, then one pooled fit

A timing line is the wall time of a whole Vitest process (a batch of files), not of one file. The per-file cost is the non-negative least-squares solution of `wall(process) - processSeconds(mode) = sum of the cost of its files`, over all lines (the existing multiplicative update in `scripts/rebuildCoverageWorkload.mjs`).

New in this change: `--median-processes`. A process that several runs measured (same mode, same set of files) becomes one equation at the **median** of its wall times (the mean of the middle two for an even count), and all equations are fitted together. Reasons:

- The median of a process is robust to a slow runner or a stuck batch in one run (the 33% spread above), which a plain pooled fit is not.
- The existing `--median-of-runs` fits every run on its own and takes the median per file. A shared 8-file batch cannot say which file is heavy within one run. Batches shift between runs (files are added), and only a joint fit uses that. Example: the `convex/websites*` suites sit in 8-file batches that took 270 s and 292 s in two runs, and `--median-of-runs` left them at the default, so the "every process within 100 s" pin failed (2 processes, 141 s and 177 s off); the joint fit names them.
- Held-out check (fit on five runs, predict the sixth, mean absolute error over all processes, as a share of the run's wall time): `--median-of-runs` 32.7%, plain pool 29.0%, `--median-processes` 29.3%. The last two are equal within noise. `--median-processes` was kept because it has the pool's accuracy and the median's robustness. The error is large in every method: file costs inside a shared batch cannot be fully recovered from batch times.

Reproduce: `gh run download <id> -R AutoflowDealer/Auto -p 'coverage-timings-*' -D <dir>/<id>` for each run, then `node scripts/rebuildCoverageWorkload.mjs <dir>/<id> ... --median-processes --write`. The output is deterministic and sorted (largest first, ties by path).

## Why 24 slices, and the expected slowest slice

The job count is not the limit: the Team plan allows 60 concurrent jobs ([Actions limits](https://docs.github.com/en/actions/reference/limits)), and 24 slices plus the 9 other independent jobs is about 33 at the peak.

The wall time of a slice is the unit pool plus the Sonar pool, run one after the other. Each pool takes the exclusive suites serially (`clientPaths`, `verifyPicomatchBackport`), then the rest on two lanes: `max(largest process, rest / 2)`. With the committed weights and the planner's own assignment (`slicePlan`), priced with the same weights (a model; the script is a copy of the planner's arithmetic and was not committed):

| Slices | Slowest slice, test step | Mean slice |
| --- | --- | --- |
| 12 | 890 s (14.8 min) | 742 s |
| 16 | 796 s (13.3 min) | 579 s |
| 20 | 706 s (11.8 min) | 474 s |
| 24 | 645 s (10.8 min) | 404 s |
| 32 | 607 s (10.1 min) | 311 s |

The old plan (old weights, 12 slices), priced with the new weights, is 924 s (15.4 min). So the new weights alone gain 0.6 min at 12 slices, and the doubling of the slices gains the rest. The measured slowest test step of run 49904584733 was 19.9 min; the model does not reproduce the worst runner, so the real numbers move with the runner.

The floor is the heaviest single process, `scripts/contractSkew/census.test.ts` at 607 s in Sonar mode (597 s in unit mode). Past about 24 slices the slowest slice does not fall (32 slices: 607 s), and each extra slice costs about 55 s of setup (checkout, pnpm, Node cache, install) on a runner. 24 is therefore the point where more slices stop paying. Expected slowest slice at 24: about 645 s test step plus about 55 s setup, 11.7 minutes. This does not reach 5 minutes. The next cut is to split the files that set the floor (`census`, `clientPaths`, `openingClosureReaders.scrum858`; section 5 of `2026-12-17-scrum1149-affected-unit-tests.md`), each split being its own scenario-record change, or to run only the affected tests (that ADR). Neither is part of this change.

## Completeness of the blob set

Slice assignment never changes what a batch contains: batches come from the full sorted census and the committed weights, the same for every slice. The aggregator's merge phase (`assertCompleteBlobSet`) lists the blobs a full run would produce and refuses a missing or unexpected one, whatever the slice count; and `Require every coverage slice to succeed` fails unless the whole matrix concluded `success`. Each slice uploads its blobs with `if-no-files-found: error`. Nothing there depends on the number 12.

## Timeout

`timeout-minutes: 25` ([`jobs.<job_id>.timeout-minutes`](https://docs.github.com/en/actions/writing-workflows/workflow-syntax-for-github-actions#jobsjob_idtimeout-minutes)). The slowest healthy slice test step measured was 19.9 min with 12 slices, and 24 slices are expected to take about 12. A timed-out slice fails the aggregator closed like any other failed slice.

## Concurrency

[`concurrency`](https://docs.github.com/en/actions/writing-workflows/choosing-what-your-workflow-does/control-the-concurrency-of-workflows-and-jobs): `cancel-in-progress` accepts an expression, and "any existing pending job or workflow in the same concurrency group, if it exists, will be canceled" even without it. So the cancel flag alone is not enough; a push to main must not share a group. The group is `tests-<PR number>` for a pull request and `tests-<run_id>` for anything else (the pattern `security.yml` and `invariant-governance.yml` already use). A merge-queue run (`merge_group`) has no `pull_request` number either, so it also gets its own group. Main push runs and merge group runs are never cancelled or replaced; base coverage on main, which the docs-only path re-uses, depends on them. Cost: two quick pushes to main now both run in full.

## Tests

- `scripts/rebuildCoverageWorkload.test.ts`: new `medianProcesses` tests and a `--median-processes` command-line test (RED first: 3 new tests failed with `medianProcesses is not a function`, 4 pins failed against the new fixtures; GREEN: 32 passed).
- The per-run total check is now "within 20% of each run" plus "within 10% of the median run" (the 33% runner spread above), and the isolated-suite check compares each suite with its median measurement over the six runs, because one run's single-file measurement moves by up to 60% (`clientCoverage.test.ts`: 73 s in one run, about 115 s in others). The "every process within 100 s" pin is unchanged.
- `scripts/runVitestCoverageShards.test.ts`: `1/25` is refused, and the existing census balance test, which reads the slice count from `test.yml` and plans all 24 slices, now runs at 24 (RED first, with the ceiling at 16: it failed with "2 <= count <= 16"; GREEN at 24). The balance bounds (every slice within 12% of the mean planned load, no multi-file batch above half the mean) hold unchanged at 24 slices: planned load 669 to 687 s, mean 675 s.
- `scripts/parallelCoverageWorkflow.test.ts`, `scripts/intelligence/prWorkflowSecretBoundary.test.ts`: 24 slices, the `/24` name and env, `timeout-minutes: 25`, the concurrency expression and group (RED first: 3 failed).

## What this does not claim

- The projected minutes are a model built from the same timings; they were not measured on CI. The first CI run of this change is the measurement.
- Whether the 60 concurrent jobs are shared with other workflows is not stated by GitHub's page, so queueing at the peak is not ruled out.
- Nothing about the Sonar pass's share of the wall time changes; both passes still run on every slice.

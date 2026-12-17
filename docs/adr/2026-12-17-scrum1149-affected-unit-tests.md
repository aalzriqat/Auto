# Affected-only unit tests on pull requests (a third plan mode) and the rest of the 30-minute Tests run

Status: DRAFT for owner review. Phase 1 of SCRUM-1149 (measure and design). Nothing in `.github/workflows/` or `scripts/` changes in this commit. Every number below was measured on 2026-12-16/17 unless it says "model", "projection" or "unverified"; the last section lists what could not be verified.

## Context

Goal (owner, SCRUM-1151 step 2): a pull request's required checks finish in about 5 minutes. Measured today, PR run 49904584733 (a green run on head 16e09b738, 2026-12-16 21:05 UTC), `Tests` workflow wall time 30.75 min plus 3.1 min for the trusted Sonar PR report that starts when Tests ends:

| Phase | Measured |
| --- | --- |
| Run created to first job started (runner queue; the Free-plan limit was 20 concurrent jobs then) | 3.4 min |
| `unit-plan` | 0.2 min |
| 12 `unit-and-integration` slices, test step only | 7.5 to 19.9 min (median about 10.7), slowest slice job 20.6 min |
| `unit-and-integration` aggregator (blob merge, mobile coverage, upload) | 6.1 min (merge step 283 s) |
| Trusted Sonar PR report, after Tests (`Trusted SonarCloud scan` 142 s) | 3.1 min |
| In parallel, `PR scenario runner` / `local-scenarios` (advisory, not required) | 27.2 min (static visual 491 s, bound backend scenarios 1,036 s, serial) |

Where the slice time goes (timings artifacts of the same run, 246 batch records):

- `scripts/runVitestCoverageShards.mjs` runs every test file in the `unit` pass, then runs the `convex`, `scripts` and `quality` files a SECOND time in the `sonar` pass with a different coverage scope. In this run: unit pass 1,296 files, sonar pass 951 files. 73% of the files execute twice. Batch wall time summed: unit 7,799 s, sonar 7,246 s, so 48% of all test time is the second pass.
- The 12 slices are badly balanced: test step 7.5 to 19.9 min against a planned load of about 1,160 s each, because 11 single-file batches take 100 to 790 s and the planner's estimate for the Sonar pass is 18% low (6,160 s planned, 7,246 s measured).
- The aggregator needs 283 s because it runs two `vitest --merge-reports` over 246 blobs.

## Decision (summary)

1. Add `mode=affected` to `scripts/ci/selectUnitTests.mjs`, behind a three-state switch (off, shadow, on). The selector stays fail-safe: any doubt returns `full`.
2. Selection is NOT `vitest related`. It is a purpose-built static graph (section 1 explains why vitest's own graph cannot be used here).
3. Tests that can read the repository outside the import graph (282 files, "ambient") are handled by declared inputs, not guessed (section 2).
4. An always-run set keeps every money, permission and tenancy scenario test on every PR (section 3).
5. Sonar new-code coverage stays truthful by overlaying the affected run's lcov records onto the base commit's lcov (section 4).
6. Rebalance by measured per-file time and split the files named in section 5; run the full suite once, not twice, only after the experiment in section 4.
7. The full suite stays on push to main, nightly and `merge_group`. Affected mode ships off, then shadow, then on, and turns on only after the merge queue runs the full suite and shadow shows zero selection misses (section 6).
8. The non-test contributors (section 7) get their own cuts.

## 1. Selection method

### Options compared

| Option | What the official docs say | Verdict here |
| --- | --- | --- |
| `vitest related <files>` / `--changed [ref]` ([CLI](https://vitest.dev/guide/cli.html), [affected-tests recipe](https://vitest.dev/guide/recipes/affected-tests.html)) | "Run only tests that cover a list of source files"; follows static imports. `--changed` asks git for changed files and runs each test "when any file in its import graph is in the list". | Not usable, measured below. |
| `--since-last-run` (same recipe) | Records the files each test loaded and reruns by modification time. The recipe warns that checkouts can set mtimes in the past and that unrecorded files are not seen. | Not usable in CI: every job starts from a fresh checkout; the record cache would have to be restored and its mtimes are not reliable. |
| `coverage.changed` ([coverage config](https://vitest.dev/config/coverage.html)) | "Collect coverage only for files changed since a specified commit or branch." It filters the report, not the tests. | Not a selector. |
| Hash-based `--shard` ([CLI](https://vitest.dev/guide/cli.html)) | Splits test files into equal parts by hash. | Already replaced by the repo's own cost-based batching (SCRUM-752). |
| Own static graph (this ADR) | n/a | Chosen. |

### Measurement: `vitest related` cannot compute this repository's graph

Vitest 4.1.9 source (`cli-api`, `getTestDependencies`) follows `transformed.deps` AND `transformed.dynamicDeps`, although the CLI page says dynamic imports are not followed (docs and code disagree). 565 of the convex tests build their backend with `convexTest(schema, import.meta.glob("./**/*.*s"))`, and a glob expands to dynamic imports of every `convex/**` module. So every convex test depends on every convex module. Measured, vitest 4.1.9, Node 26.4.0, Windows, commit 12495fa7c:

| Attempt | Result |
| --- | --- |
| `vitest list --filesOnly --changed <base>` on PR 1027 | killed: JavaScript heap out of memory at 4 GB after 34 s, again at 10 GB after 88 s |
| Node API `getRelevantTestSpecifications`, related = `convex/payroll.ts`, all 1,296 tests | heap out of memory at 8 GB |
| Same call restricted to two convex test files | heap out of memory at 8 GB after 65 s |
| Same call restricted to `scripts/ci/*.test.ts` (no glob) | 3 of 5 files selected in 0.6 s |

So the graph walk works for tests with static imports only and is unusable for the convex tests that are 53% of the suite. Local runtime was Node 26; CI uses 22.21.1 (unverified whether Node changes the result).

### The graph this ADR uses (prototype, not committed; sketch in "Prototype")

Edges, deliberately over-approximate:

- static `import` / `export ... from` / `require` / literal `import()` (TypeScript `preProcessFile`), with the `@/` alias and relative resolution;
- convex function references: `api.<module>.<fn>` and `internal.<module>.<fn>` map to `convex/<module>.ts` (every prefix that is a file), and `"module:fn"` strings. This replaces the glob edge, because a convex module only runs in a test when something references one of its functions (the scheduler, `runMutation` and crons all take references);
- the convex-test glob itself is NOT an edge (it would select everything).

The graph for the whole repository (6,021 files, 1,296 tests) builds in 3.7 s with no memory problem, and needs only `typescript` from the lockfile.

A test is selected when its closure contains a changed file. A new or modified test file selects itself.

### Measured on three recent PRs (graph at the PR head; model cost = `scripts/coverageWorkload.json`, which matched the unit pass's measured wall time within 1%: 7,725 s modelled, 7,799 s measured)

| PR | Changed | Statically selected tests | Plus ambient (282) plus always-run | Model seconds (full unit pass: 5,145) |
| --- | --- | --- | --- | --- |
| 1027 `convex/payroll.ts` + handler + test + ADR + one baseline JSON | 5 files | 27 | 529 of 1,297 | 3,473 |
| 1022 workflow + ADR + 2 tests | 4 files | 2 | 517 of 1,296 | 3,442 |
| 1025 one test file | 1 file | 1 | 518 of 1,297 | 3,444 |

Reading this honestly: the static selection is tiny (27, 2, 1) but the first naive safety rule (all ambient tests plus all bound scenario tests, every PR) costs 3,400 to 3,470 model seconds, 67% of the full unit pass. The cost is concentrated: 11 ambient files named in section 5 carry about 1,500 s. Section 2 replaces "ambient always runs" with declared triggers, which brings a typical PR to about 1,900 to 2,100 model seconds (about 40% of the full pass).

How often does a PR select little? The 60 most recently merged PRs, graph at current main:

| Statically selected tests | PRs |
| --- | --- |
| 0 to 100 | 29 (48%) |
| 101 to 300 | 10 (17%) |
| 301 to 599 | 0 |
| 600 or more (a hub changed: `convex/schema.ts` 636 tests, `test-utils/convexTest.ts` 607, `convex/utils/tenancy.ts` 959) | 21 (35%) |

Median 264, p75 936, p90 1,053 of 1,296. For a source file under `convex/` the median selection is 698 tests. Affected mode therefore helps about half of PRs a lot and a third not at all; the full-suite speed-up in sections 5 and 7 matters for the rest and for the merge queue.

## 2. Blind spots and fail-safe rules

The import graph misses anything that reaches the repository another way. Found systematically (static scan of every test and every file in its closure, `git ls-files`, commit 12495fa7c), not by guesswork:

| Class | How found | Count |
| --- | --- | --- |
| Test (or a file in its closure) imports `fs`, `fs/promises`, `child_process`, `worker_threads`, `glob`, `fast-glob` | `ts.preProcessFile` import list, closure walk | 279 of 1,296 tests; 212 import them directly |
| Non-literal `import(x)`, `new URL(.., import.meta.url)`, `?raw`, `createRequire`, `require.resolve` | regex on the closure | 3 more tests (282 total "ambient"); e.g. `components/sales/SaleDialogContractSkew.test.ts` imports `../convex/${modulePath}.ts` |
| Computed convex references `api[...]` / `internal[...]` | regex | 4 tests |
| `import.meta.glob` patterns other than the convex-test harness | `git grep` | about 15 call sites, including a `?raw` eager glob in `convex/supplierReceivablesReconciliation.scrum869.test.ts` |
| Tests that name specific config files | `git grep` | 46 read `.github/workflows`, 30 `package.json` or the lockfile, 31 `vitest.config` or `tsconfig`, 21 `docs/` or `AGENTS.md` |

Of the 279 fs/process tests, a test-file-only literal scan shows 113 name bounded repo paths, 144 walk directories or call git (unbounded), and 22 have no resolvable literal. The unbounded ones are the dangerous kind: `scripts/intelligence/supplierNavigationDoors.test.ts` pins `pnpm-lock.yaml`, `package.json` and its own source by hash; `scripts/contractSkew/census.test.ts` and `clientPaths.test.ts` walk the client tree.

### Rules (all fail toward `full`)

1. Event other than `pull_request`: `full` (existing rule; also covers `merge_group` (PR 1019, merged), `push`, `schedule`).
2. Switch is not `on`: `full` (section 6).
3. Any changed path matching this list forces `full`: `package.json` (any), `pnpm-lock.yaml`, `pnpm-workspace.yaml`, `.npmrc`, `vitest.config.*`, `vitest.setup.ts`, `tsconfig*.json`, `convex/tsconfig.json`, `convex/_generated/**`, `convex/convex.config.ts`, `convex/schema.ts`, `test-utils/**`, `scripts/coverageWorkload.json`, `scripts/runVitestCoverageShards.mjs`, `scripts/ci/**`, `.github/workflows/test.yml`, `quality/**`, `sonar-project.properties`, `eslint*.mjs`. The first nine mirror vitest's own `forceRerunTriggers` default (`**/package.json`, `**/vitest.config.*`, `**/vite.config.*`; [docs](https://vitest.dev/config/forcereruntriggers.html)) and extend it with this repository's harness. `convex/schema.ts` and `test-utils/**` would select 600+ tests anyway (measured above); naming them makes the decision explicit.
4. Any status other than added, modified, deleted; any mode other than 100644; any path that is not printable ASCII; an unreadable or empty list; a graph that fails to build; a changed path that is not in the graph and not a documentation path from the existing docs-only list: all `full` (existing checks in `classifyChange`, kept).
5. Ambient tests are never silently dropped. Each ambient test is exactly one of:
   - tier A, always run: every ambient test the cost table shows under 40 model seconds (271 of 282; about 720 model seconds in total);
   - tier B, run when a declared trigger matches: the 11 heavy ones. Triggers are written next to the test as a `ciInputs` entry in a committed manifest (`scripts/ci/ambientInputs.json`), for example the contract-skew group triggers on `app/**`, `components/**`, `hooks/**`, `lib/**`, `convex/**`, `scripts/contractSkew/**`. A test file that is ambient and not in the manifest is tier A. A new ambient test therefore costs time, never safety.
6. A guard test (`scripts/ci/ambientCensus.test.ts`, phase 2) rebuilds the ambient list with the scan above and fails when a tier B entry is stale or a trigger glob matches nothing, so the manifest cannot rot.
7. Run the selector from the base commit's tree, not the candidate's (the trusted Sonar workflow already does this). Today the selector in the PR's own merge tree decides what the PR must run; rule 3 puts `scripts/ci/**` and `test.yml` on the full list, and the queue's full run is the real backstop.

## 3. Always-run set (SCRUM-760 owner rule: money and permission scenarios on EVERY PR)

Where the library lives: `regression/scenarios/**/*.scenario.json`, 2,436 records. Each active backend record binds a test through `impl.file` / `impl.testName` (validator `scripts/regression/scenarioRecord.ts`, runner `scripts/regression/prRunner.mjs`). The SCRUM-486 matrix is `convex/scrum486Certification.test.ts` and the `matrixRow` field of each record.

| Records | Count |
| --- | --- |
| money, backend, active | 1,206 |
| permission, backend, active | 673 |
| tenancy, backend, active | 61 |
| screen, backend, active | 362 |
| screen, browser, active | 109 (covered by the visual projects in `scenario-runner.yml`) |
| retired | 25 |

Always-run list, defined precisely, computed from the records at plan time (never hand-listed):

- A. the distinct `impl.file` of every active record with `level=backend` and `domain` in money, permission, tenancy: 229 files;
- B. the certification and authority suites: `convex/scrum486Certification.test.ts`, `convex/supplierSettlementCertification.test.ts`, `convex/openingExpenseToPrepaid.certification.scrum1054.test.ts`, `convex/openingPreSystemRecognition.certification.scrum997.test.ts`, `convex/openingPrepaidReclassification.certification.scrum961.test.ts`, `convex/unifiedDealFeeAuthority.test.ts`, `scripts/regression/scenarioRecord.test.ts`, `scripts/autoflowInvariantCatalog.test.ts` (5 of the 8 are already in A);
- C. tier A ambient tests (section 2).

Screen-domain backend records (29 files, 27 not already in A) are selected by the graph like any other test; the PR scenario runner still replays them.

Runtime, two measurements. Model seconds calibrated to CI (with coverage): A 1,223 (1,233 with B); tier A ambient about 720; A plus B plus C about 1,900 to 2,100. Local per-file measurement (PARTIAL: Windows laptop, no coverage, two vitest processes plus a third running at once, so absolute seconds are inflated by contention; vitest JSON reporter, commit 12495fa7c): A 229 files 1,044 s; A plus B plus C 486 files (484 measured) 2,124 s; tier A ambient alone 269 files 1,352 s, which is about twice what the workload model predicts for it (the model gives unnamed files 1.9 s), so the always-run set may cost more than the model says; the 9 measured heavy ambient files 632 s. The two files not measured were `convex/manualJournalMarkSites.scrum1057.test.ts` and `scripts/mobileQueryStringCompatibility.test.ts`; `census` and `clientPaths` were left to the CI numbers. 13 suites of this set failed locally on Windows (for example `scripts/appendMobileLcov.test.ts`, `scripts/releaseEntrypoints.test.ts`, `convex/scrum802OptOutCensus.test.ts`); their durations are included, the cause was not investigated (the repository memory notes local-only false failures on this PC), and CI passed all of them in run 49904584733.

A finding that changes the design: `PR scenario runner` / `local-scenarios` already executes every active backend record at its bound file on every PR, serially: 1,036 s (17.3 min) in run 49904584920. The same 256 files therefore run THREE times per PR: unit pass, sonar pass, scenario runner. The always-run set is not extra work if the scenario runner's verdict is derived from the slice results (one execution, JSON reporter, `prRunner` joins records to results) instead of a fourth serial run. That is a follow-up to this ADR (it touches the scenario evidence chain, which is SCRUM-760 territory) and is listed in section 7 but not assumed in the projection.

## 4. Coverage and Sonar

How it works today (read in `test.yml`, `runVitestCoverageShards.mjs`, `restampReusedCoverage.mjs`, `sonar-pr-report.yml`, `scripts/validateLcovSources.cjs`):

- Slices upload V8 blobs; the aggregator merges unit then sonar with `vitest --merge-reports`, appends mobile and shared lcov, writes `coverage/lcov.info`, `tested-merge-sha.txt` and `coverage-provenance.json`, and uploads `coverage-report`.
- Docs-only reuses the `coverage-report` of the base commit's successful push run on main (found by `findBaseCoverageRun`: exact base sha, push event, success, unexpired artifact), re-stamps it for this merge and falls back to `full` if it cannot find one.
- The trusted Sonar PR report downloads `coverage-report` as untrusted data, checks `tested-merge-sha.txt`, and runs `validateLcovSources.cjs`: every `SF:` must be under `convex/`, `scripts/`, `quality/guardrails/`, `apps/mobile/src|app/` or `packages/shared/src/` and must be an existing regular file in the candidate checkout.
- Sonar's `coverage.exclusions` already drop `app/**`, `components/**`, `lib/**`, `hooks/**`, so only convex, scripts, quality, mobile and shared coverage matters to the gate.
- The Sonar quality gate condition is "new code test coverage is greater than or equal to 80.0%", and new code on a pull request is "whatever has changed relative to the target branch" ([Sonar quality gates](https://docs.sonarsource.com/sonarqube-cloud/standards/managing-quality-gates/introduction-to-quality-gates/)).

Design for affected mode:

1. A changed file's coverage is complete when every test that can execute it ran. By construction those are exactly the tests whose closure contains it, which the selector includes. So per-file records for CHANGED files from the affected run are truthful for new-code coverage, provided the graph is a sound over-approximation (verified in shadow mode, section 6).
2. Unchanged files get partial coverage from a subset run, so they must not be taken from it. Overlay: start from the base commit's `coverage-report/lcov.info` (same artifact docs-only already uses), delete the `SF:` records of paths changed or deleted by the PR, add the affected run's records for changed and added paths. The result contains one record per file, passes `validateLcovSources.cjs` (deleted files removed, which that validator requires), and keeps overall coverage stable.
3. Repository thresholds (90/85/75/90 on 17 files in `vitest.config.ts`) are NOT enforced in affected mode, because a subset cannot reproduce them; they stay enforced on `full`. The merge queue run enforces them before merge.
4. `coverage-provenance.json` gets `mode: "affected"`, `selectedFiles`, `reusedFromSha`, `reusedFromRunId`, and the step summary says so (same pattern as docs-only).
5. If no base `coverage-report` is found: `full`.
6. Risk: `Tests` has `concurrency: cancel-in-progress: true` keyed on `github.ref`, so a push run on main is cancelled by the next push. Measured: of the last 40 main push runs 33 succeeded, 4 failed, 2 were cancelled, 1 was in progress. At 80 merges a day (one per 18 min) a 30-minute push run would be cancelled most of the time and base coverage would rarely exist. Fix: `cancel-in-progress: ${{ github.event_name == 'pull_request' }}`, plus take the nearest ancestor with a coverage artifact (stale base records for unchanged files only affect the displayed overall coverage, not the new-code gate; the overlay step drops any path that no longer exists).

Single-pass experiment (does the second pass have to exist?). Measured locally, vitest 4.1.9, three tests (`convex/orgSettings*.test.ts`), one run with the union coverage scope, blob written, then merged twice:

| Step | Result |
| --- | --- |
| Run once with `--coverage.include=convex/**/*.ts` plus two lib files, blob reporter | 30 s |
| `--merge-reports` with the Sonar scope, thresholds 0 | lcov with 804 `SF:` records |
| `--merge-reports` with the repository config (17-file include, thresholds on) | the same 804 records and the threshold errors for the whole scope: the include given at merge time did not narrow the report |

So the scope is fixed when the blob is collected, and the repository's 17-file threshold cannot be derived from a union-scope blob by merging with a different include. A single pass needs a small own filter: take the union lcov, check the 17 files' thresholds from the lcov records (a 40-line script reading the same `DA`/`BRDA`/`FN` records), and hand the whole lcov to Sonar. That removes the second pass (about 48% of test time) but it replaces vitest's threshold check, so it needs its own test and an owner decision. This ADR keeps the two-pass runner for phase 2 and lists the single pass as phase 3 (measured gain, section 5). Measured on 3 tests only (partial).

## 5. Slice balance

Source: the `coverage-timings-*` artifacts of run 49904584733 (246 batch records, CI, with coverage), and a local no-coverage per-file run (see "Measured numbers"; partial).

Facts:

- Planned load per slice 1,140 to 1,173 s; measured test step 7.5 to 19.9 min; imbalance factor 2.6.
- The planner's weights come from `scripts/coverageWorkload.json` (70 named files, 1.9 s default for the other 1,226). The unit estimate is accurate in total (7,725 vs 7,799 s), the sonar estimate 18% low (6,160 vs 7,246 s), and a single heavy file moves a whole slice.
- Largest single files, CI wall seconds (unit pass / sonar pass), each its own process:

| File | Unit | Sonar | Notes |
| --- | --- | --- | --- |
| `scripts/contractSkew/census.test.ts` | 445 | 787 | ambient; walks the client tree |
| `scripts/contractSkew/clientPaths.test.ts` | 502 | 528 | ambient; runs exclusively (compiler traversal) |
| `convex/openingClosureReaders.scrum858.test.ts` | 385 | 533 | money (bound scenarios, always-run); 52 scenarios |
| `scripts/contractSkew/renewBaselineReviewed.test.ts` | 169 | 185 | ambient |
| `scripts/regression/localExecution.test.ts` | 175 | 167 | ambient |
| `scripts/contractSkew/cliExit.test.ts` | 125 | 115 | ambient |
| `scripts/contractSkew/transmissionReachability.test.ts` | 103 | 125 | ambient |
| `scripts/regression/pilotDoorInventory.test.ts` | 108 | 125 | ambient |
| `scripts/contractSkew/clientCoverage.test.ts` | 93 | 98 | ambient |
| `scripts/contractSkew/renderCurrentSpec.test.ts` | 64 | 84 | ambient |
| `scripts/regression/prRunner.test.ts` | 74 | 58 | ambient |

To fit an affected run into 4 minutes of wall time (about 185 s of test work per slice after about 55 s of setup), no file may exceed about 150 s and no batch about 180 s. Split these, in this order: `census` (3 to 5 files by tree), `clientPaths`, `openingClosureReaders.scrum858` (52 scenarios, split by describe block), `renewBaselineReviewed`, `localExecution`. Splitting must keep each `impl.testName` bound by a scenario record in a file that exists, so each split is its own scenario-record change. Splitting is phase 3.

Slice count: the work to balance is the file list that the plan selected, so the plan decides. Rule: slices = ceil(model_seconds / (1.7 x 185)), clamped to 2..24, where 1.7 is the measured speed-up of the two-lane runner (runner-seconds per model second). Examples: always-run set only (2,000 model s): 7 slices; full suite after removing the second pass (5,145 model s): 17 slices; today's 12 slices cannot hold 4 minutes at either size, and the Team plan allows 60 concurrent jobs ([Actions limits](https://docs.github.com/en/actions/reference/limits): Free 20, Pro 40, Team 60, Enterprise 500). All slices read the same `unit-plan` artifact, so the plan, the batch composition and the merge's blob-set check stay deterministic.

## 6. Safety net and the switch

- Full suite on `push` to main, `schedule` (nightly: add a cron), and `merge_group` (PR 1019 merged 2026-12-16 23:02 UTC, `test.yml` on main now has the `merge_group` trigger; whether the ruleset is applied was not verified; the selector already returns `full` for any event other than `pull_request`, and a test pins it). The merge queue is also what actually bounds merge throughput: the ruleset in PR 1019 has `max_entries_to_build: 1`, so queue time per PR is the full suite time. At 80 PRs a day the full suite must be about 18 minutes at most (serial) or `max_entries_to_build` must rise ([merge queue docs](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/configuring-pull-request-merges/managing-a-merge-queue): build concurrency 1 to 100). Today's full suite is 31 min, which caps the queue at about 46 merges a day regardless of affected mode.
- The switch is the repository variable `AUTOFLOW_AFFECTED_UNIT_TESTS` (Settings, Actions variables; not editable from a PR), read by `unit-plan` as `vars.AUTOFLOW_AFFECTED_UNIT_TESTS`:
  - unset or `off`: mode `full` or `docs-only` exactly as today;
  - `shadow`: the selector computes the affected set and writes it to the job summary and the `unit-plan` artifact, but returns `full`. After the full run, a step compares failing test files against the set; every failing file that was not selected is a SELECTION MISS and fails a non-required check;
  - `on`: the selector may return `affected`.
- Turn-on gate (all must hold, recorded in SCRUM-1149): the merge queue ruleset applied and verified; at least 100 shadow PRs and zero selection misses (also run a mutation check: 20 random source edits, each selected set must contain the test that fails); `merge_group` runs have been green on the full suite for 3 days; owner approves.
- Kill switch: set the variable to `off`; no code change, effective for the next run. The selector also returns `full` if the variable has any other value.
- Never `affected`: `merge_group`, `push`, `schedule`, `workflow_dispatch`, a PR from a fork, a PR whose changed set contains a rule 3 path, a PR with a label `full-ci`.

## 7. Other contributors to the 30 minutes

Run 49904584733, measured step durations (steps under 4 s omitted):

| Item | Measured | Proposed cut | Expected |
| --- | --- | --- | --- |
| Queue before first job | 3.4 min | Team plan (60 concurrent jobs, owner 2026-12-16). The Free-plan page says 20; the Actions limits page says that reaching a limit cancels, not queues, "unless otherwise stated", but this run waited. Not verified why. | about 0.5 min (unverified) |
| Job setup per job (checkout 4 to 13 s, pnpm action 2 s, Node plus pnpm cache restore 12 to 22 s, install 13 to 20 s) | about 55 s, pnpm store cache HIT (key `node-cache-Linux-x64-pnpm-...`, 537 MB) | keep the cache; do not install in `unit-plan` twice (see below); consider restoring `node_modules` instead of the store only if shown to beat 20 s | 0 |
| `unit-plan` | 0.2 min, no install | the graph needs `typescript`: add setup plus install (about 35 s) or commit a dependency-free scanner | +0.6 min |
| Slices | 7.5 to 19.9 min test step | sections 3 to 5 | 3 to 4 min |
| Aggregator `Merge coverage from every slice` | 283 s (2 merges, 246 blobs) | affected: far fewer blobs; full: merge only the needed pass after phase 3, or concatenate per-slice lcov with a script | about 60 s |
| Aggregator `Mobile coverage for Sonar` | 29 s | unchanged | |
| Trusted Sonar PR report (after Tests) | 3.1 min; scan 142 s | start Sonar from the aggregator's artifact immediately (it already is), cut `Preprocessing` already done in SCRUM-1046; do not run in parallel with tests because the scan needs the lcov | 0 to 0.5 min |
| `type-check` | 3.2 min: tsc 68 s, contract-skew type check 4 s, contract-skew node tests 39 s, baseline identity 33 s, evidence 4 s | run the three contract-skew steps as a separate job in parallel | about 1.3 min |
| `convex-backend` | 6.8 min: `convex dev --once --typecheck enable` 197 s, then `pnpm typecheck:convex` 172 s | the Convex CLI's typecheck is `tsc --project convex` (read in `node_modules/convex/dist/esm/cli/lib/typecheck.js`), the same project as `typecheck:convex`; drop the second step or run it as a parallel job | about 3.9 min |
| `production-build` | 3.8 min (build 182 s) | none now | |
| `lint` | 2.5 min | none now | |
| `rehearsal` (Accounting Cloud Rehearsal) | 1.1 min | none | |
| `Analyze (javascript-typescript)` (CodeQL, required) | 5.7 min | none; it runs in parallel with Tests | |
| `PR scenario runner` / `local-scenarios` (advisory) | 27.2 min, serial | derive its verdict from the slice results (section 3), shard the visual projects | 8 min or less |
| Hung jobs | on 2026-12-17 00:57 local, 5 runs (a main push and 4 PR runs from 21:38 to 21:46 UTC the day before) still had 22 slice jobs `in_progress`, 3 hours or more | `timeout-minutes: 25` on slices; the job default is 360 | prevents a stuck check |
| Main push cancellation | `cancel-in-progress` also cancels main push runs | see section 4 point 6 | |

## Projected PR wall time

A projection, not a measurement; each line is the measured component above changed by one proposed cut.

| Stage | Typical affected PR, critical path | Full suite on `merge_group` |
| --- | --- | --- |
| Today (measured) | 30.8 min Tests plus 3.1 Sonar = 33.9 | same, 31 |
| 1. Switch plus plan job (always-run set, 7 balanced slices of about 4 min, small merge) | 0.5 queue, 1.2 plan, 4.0 slices, 1.2 aggregate, 3.1 Sonar = about 10 min | |
| 2. Add: dedupe the second pass, 17 slices, split the 5 big files, lcov concatenation instead of vitest merge, parallel contract-skew and convex jobs | about 7 to 8 min | about 8 min (slices about 4.5, aggregate 1, setup 1, queue 0.5) |
| 3. Add: Sonar scan started from per-slice lcov while the last slices finish (design needed) | about 5 to 6 min | |
| Docs-only or `.github`-only PR (already exists) | about 3 to 4 min | |

So about 8 minutes is reachable with the work in this ADR and about 5 to 6 minutes needs the Sonar restructuring. A PR that changes a hub (35% of recent PRs) runs close to the full suite, so its time is the full-suite time (about 8 minutes at 17 slices), not 5.

## Phases

- Phase 2 (one PR each, in this order): (a) `timeout-minutes` and the push-run `cancel-in-progress` fix; (b) drop the duplicate `typecheck:convex` and parallelize contract-skew; (c) `affected` selector, `ambientInputs.json`, the ambient census guard and the switch in shadow, with tests written failing first; (d) plan artifact consumed by `runVitestCoverageShards.mjs` (`AUTOFLOW_UNIT_SELECTION`), slices computed from the plan; (e) lcov overlay and `coverage-provenance.json` fields.
- Phase 3: split the five files; single-pass coverage with the own threshold check; scenario verdict from slice results; Sonar restructuring.
- Money and permission rule (SCRUM-760): changing which tests run on a PR changes a gate. Each phase 2 PR carries an ADR, seats, and the standing rule that any red full run overrides the selector.

## Measured numbers

See the final report; the table is reproduced here from the measurements above.

| Measurement | Value | Source |
| --- | --- | --- |
| Test files in census | 1,296 (1,297 with the authority suite) | `git ls-files` |
| Tests in the sonar pass (re-run) | 951 of 1,296 | timings artifacts |
| Unit / sonar batch wall time, summed | 7,799 s / 7,246 s | timings artifacts |
| Slice test step, min to max | 7.5 to 19.9 min | job steps |
| Aggregator | 6.1 min (merge 283 s, mobile 29 s) | job steps |
| Sonar after Tests | 3.1 min | run 49910753458 |
| Per-job setup | about 55 s, pnpm cache hit | job log |
| Graph build | 3.7 s, 6,021 files | prototype |
| Ambient tests | 282 (tier B 11) | prototype |
| Always-run files | 229 (A), about 234 with B, about 500 with all ambient | scenario records |
| Selected on PR 1027 / 1022 / 1025 | 27 / 2 / 1 static; 529 / 517 / 518 with ambient and always-run (before tiering) | prototype |
| Local per-file durations, 493 of 1,296 files (always-run candidates), no coverage, contended | sum 2,756 s; slowest `scripts/regression/localExecution.test.ts` 326 s, `convex/openingClosureReaders.scrum858.test.ts` 260 s, `scripts/contractSkew/cliExit.test.ts` 103 s, `scripts/preflight/sonarRules.test.ts` 99 s, `convex/websitesDoorPermissions.test.ts` 98 s; median file 1.3 s (PARTIAL) | vitest JSON reporter |
| Always-run set (A + B + tier A ambient) | 486 files, 2,124 s local; model 1,900 to 2,100 s CI (PARTIAL) | as above |
| Single-pass coverage experiment | merge-time include does not re-scope; 3 tests only (PARTIAL) | local |
| Hung slice jobs | 22 slices from 5 runs, 3 hours or more in progress | gh api |
| Recent 60 merged PRs, static selection | p50 264, p75 936, p90 1,053 | prototype |

## Prototype (not committed; kept in the working notes)

About 120 lines of Node: `git ls-files`; `ts.preProcessFile` for imports; regex for `api.x.y`, `internal.x.y` and `"x:y"` function references; a reverse map from file to tests by closure; flags for fs and process imports and opaque loaders. It reads the working tree and a list of changed paths and prints the selected tests. It becomes `scripts/ci/affectedGraph.mjs` in phase 2 with unit tests, a conformance test against a mutation set, and a ratchet like the existing census checks.

## What this ADR does not claim

See the report's list of unverified assumptions. In short: Node 22 behaviour of the vitest graph, queue behaviour of the Team plan, Sonar's treatment of files missing from lcov, the mutation-based soundness of the graph, and every projected time.

## Unverified assumptions

1. The vitest related/changed failure (heap out of memory) was measured on Node 26.4 on Windows, not on the CI's Node 22.21.1 on Linux. The conclusion for CI is likely, not shown.
2. The graph is an over-approximation by design, but its soundness is not proven. Shadow mode with a mutation check (section 6) is the proof; no PR has been run through it.
3. The convex function-reference edges use name patterns (`api.x.y`, `internal.x.y`, `"x:y"`). A reference built another way (computed, from a variable, from a database row) is only caught by the `computed-api-ref` flag, which found 4 tests; code that stores a function name in data was not searched.
4. Per-file durations are local, partial (493 of 1,296 files, two or three vitest processes at once on a laptop, no coverage, 13 suites failing locally). The full per-file run (all 1,296 files, one worker) had not finished when this was written; its numbers are not in this ADR. CI wall time per file with coverage is known only for the 70 files named in `scripts/coverageWorkload.json` and for batch totals.
5. The slice-count formula uses a 1.7 speed-up for the two-lane runner, computed as summed batch wall time against summed step time on one run. One run, not a distribution.
6. Every projected wall time (stages 1 to 3 and the full-suite 8 minutes) is arithmetic on measured parts; none was run. The 0.5 minute queue assumes the Team plan removes the 3.4 minute wait seen on the Free plan; the Actions limits page says a reached limit cancels jobs unless stated otherwise, yet the run queued, so the cause of the wait is not known.
7. Sonar's treatment of files missing from the lcov report was not found in the Sonar docs read (JS/TS coverage page, quality gate page). The overlay design avoids the question by keeping one record per file; it was not tested against a real Sonar analysis, and the trusted validator's acceptance of an overlaid file was only read, not run.
8. The base commit's `coverage-report` is assumed to exist often enough. Today 33 of 40 main push runs succeeded; at 80 merges a day that rate drops unless `cancel-in-progress` changes. Not measured at that rate.
9. That `convex dev --once --typecheck enable` and `pnpm typecheck:convex` do the same work was read in the Convex CLI source (`tsc --project convex`), not timed separately or tested by removing one.
10. The 22 hung slice jobs were seen once on 2026-12-17 00:57 local. Cause (a hung worker, a GitHub incident, the runner) was not diagnosed and no run was cancelled.
11. Whether the merge queue ruleset (`max_entries_to_build: 1`) has been applied was not checked; PR 1019 is merged and `test.yml` on main has the `merge_group` trigger.
12. The "docs say dynamic imports are not followed, code follows `dynamicDeps`" statement is from reading vitest 4.1.9 `cli-api` code, not from a vitest issue or changelog.
## Phase 2(c) as built (shadow only)

Status: implemented, SHADOW only. Nothing can turn the reduced run on: `on` behaves as `shadow`, the slices and the aggregator still accept only `full` and `docs-only` (pinned by `scripts/ci/affectedWorkflow.test.ts`).

### What exists

| File | Role |
| --- | --- |
| `scripts/ci/affectedGraph.mjs` | Dependency-free static graph (regex scan, so `unit-plan` still installs nothing). Edges: any quoted relative or `@/` path, `api.`/`internal.`/`anyApi.` references and `"module:fn"` strings (every prefix, whether or not the file exists, so a DELETED module still selects its callers), dangling import edges for the same reason, `convex/http.ts` for harness tests that call `.fetch(`. The convex-test glob is not an edge. Flags a test "ambient" when its closure imports fs, child_process, glob and the like, loads opaquely (non-literal `import()`, `?raw`, `new URL(..import.meta.url)`, `createRequire`, a glob that is not the convex harness), or builds convex references another way (`api[x]`, `api as ...`, `= api;`). Comment-only lines and `import type` are ignored for flags; `convex/_generated/` is exempt (it is the reference machinery). |
| `scripts/ci/affectedSelection.mjs` | Pure rules: `parseAffectedSwitch`, `checkEligibility`, `FORCE_FULL_PATHS`, `alwaysRunScenarioFiles`, `selectAffected`, `censusProblems`. Every doubt returns `{ ok: false }`, which the caller reports as `full`. |
| `scripts/ci/affectedPlan.mjs` | File reading and the shadow report; never throws. |
| `scripts/ci/ambientInputs.json` | Reviewed manifest: `alwaysRun` (8 certification suites), `tierA` (ambient tests that always run), three `groups` with declared triggers (contract-skew 8 tests, regression-runner 2, pilot-door-inventory 1). |
| `scripts/ci/selectUnitTests.mjs` | Reads `AUTOFLOW_AFFECTED_UNIT_TESTS` and `$GITHUB_EVENT_PATH`; adds `affected` to the decision; writes the job summary and the `affected_switch` output. The `mode` is never changed. |
| `scripts/ci/shadowMissCheck.mjs` and job `affected-shadow-check` in `test.yml` | After the slices, reads the failed slice job logs (REST: list jobs of a run attempt, download job logs), extracts vitest `FAIL <file>` lines and compares with the selected set. A failing file outside the set prints `::error title=SELECTION MISS::` and fails the job. NOT a required check; no job `needs` it (pinned). |
| `unit-plan` job | New `affected_switch` output, `vars.AUTOFLOW_AFFECTED_UNIT_TESTS` passed through `env` (never interpolated into `run`), and an `unit-plan` artifact holding `unit-plan.json`. |

### The switch

Repository variable `AUTOFLOW_AFFECTED_UNIT_TESTS`. Unset, empty, `off` or any other value: today's behaviour, byte for byte (`unit-plan.json` has no `affected` key; the only new output line is `affected_switch=off`). `shadow` and `on`: compute the affected set into the job summary and the artifact, still run the full suite. Never computed for `merge_group`, `push`, `schedule`, `workflow_dispatch`, a pull request from a fork, a PR with the `full-ci` label, a docs-only PR, or a change that matches `FORCE_FULL_PATHS` (those are reported as `ineligible` or `full` with the reason). Sources: GitHub documents that an unset configuration variable evaluates to an empty string in the `vars` context ([variables](https://docs.github.com/en/actions/how-tos/write-workflows/choose-what-workflows-do/use-variables)); passing untrusted-capable values through an intermediate environment variable is the documented injection hardening ([security hardening](https://docs.github.com/en/actions/security-for-github-actions/security-guides/security-hardening-for-github-actions#using-an-intermediate-environment-variable)); job logs and jobs per run attempt come from the [workflow jobs REST API](https://docs.github.com/en/rest/actions/workflow-jobs); the CLI entry check uses `import.meta.url` as in the [Node ESM docs](https://nodejs.org/api/esm.html#importmetaurl). Not verified: whether repository variables are passed to workflows from forks (the page is silent); the selector treats forks as ineligible regardless.

### How to read shadow results

1. Set the variable to `shadow` (owner action; not done here). Open a PR run: the `unit-plan` job summary has "Affected unit tests (shadow)": `Would run N of M test files` and a parts table (`static` closure hits, `scenarioFiles` always-run records, `certificationSuites`, `ambientAlways`, `ambientGroupsTriggered`, `ambientUnlisted`). `status` is `selected`, `full` (the selector refused, reason given) or `ineligible`. The full list is in the `unit-plan` artifact, `affected.selected`.
2. Job `affected-shadow-check`: green means every test that failed in the full run was inside the set (a green full run is trivially green). Red with SELECTION MISS means the reduced run would have reported a failing change as green: file a Jira finding, fix the graph or the manifest, and keep the variable off or at shadow. A warning "Could not read failing files" means a slice failed without a parseable `FAIL` line (infrastructure); it is not counted as a miss and not as a pass.
3. Turn-on evidence still needs: 100 shadow PRs with zero misses, the mutation check green (`scripts/ci/affectedRealTreeCheck.mjs`, run by the shadow job), the queue evidence of section 6, and the owner. Phases 2(d) and 2(e) do not exist yet.

### Measured on the three PRs (real `pull/N/merge` trees, this selector run from the CLI, 5 to 6 s each)

| PR | Changed | Selected | Full census | Static | Always-run scenario files | Ambient (always / groups triggered) |
| --- | --- | --- | --- | --- | --- | --- |
| 1027 | payroll handler, test, ADR, baseline JSON | 514 | 1,297 | 28 | 229 | 279 / 11 |
| 1022 | workflow, ADR, 2 tests | 498 | 1,302 | 2 | 229 | 283 / 3 |
| 1025 | one new test | 501 | 1,297 | 1 | 229 | 279 / 9 |

About 40% of the files, as the section 1 estimate said: the always-run and ambient sets, not the graph, set the floor. The always-run set (229 scenario files plus 8 suites) is unchanged by design (SCRUM-760).

### Soundness findings while building

- `convex/search.test.ts` reaches `convex/search.ts` through `(api as unknown as {...}).search.globalSearch`, no `api.x.y` text. It is caught only because `api as` marks the test ambient. This is exactly the class the mutation table (`affectedRealTreeCheck.mjs`) guards; more such tests may exist, and shadow is where they surface.
- A first scan flagged 1,101 of 1,302 tests ambient because `convex/_generated/api.js`, `test-utils/convexTest.ts` (component globs over `node_modules/@convex-dev/*`, only the lockfile changes them), comment lines and `import type` matched the flags. Each exemption above is pinned by a test.
- The scan sees text, so a test that merely quotes `from "node:fs"` in a string is ambient (tier A). Over-approximation only.
- New files must be tracked (or `git add -N`) before the census guard sees them: `loadRepoFiles` uses `git ls-files`.

### Still unverified for 2(c)

Node 22 behaviour of the CLI (run here on Node 26.4); the CI job log text format of `FAIL` lines (parsed from a local vitest log, not from a real Actions log); the Actions log download redirect with `fetch`; `vars` on fork PRs; the reviewed tier B triggers were set by reading imports and spawns, not by tracing file reads, so shadow misses are expected to refine them; the mutation table is 13 edits against one tree, not 20 random edits.

### Review round 1 (PR 1031): shadow code can never change a required check

Principle (coordinator, binding): with the variable unset NOTHING new may change any required check; in shadow or on, a failure of shadow code never fails a required check or the `Tests` workflow. Changes:

- `Upload the unit plan` runs only when the switch is `shadow` or `on` and has `continue-on-error: true`; an artifact-service failure can no longer fail `unit-plan`, the slices or `unit-and-integration`.
- `selectUnitTests.mjs` imports only `unitTestSelection.mjs` statically (the switch parser now lives there). `affectedPlan.mjs` and everything under it load through a dynamic `import()` inside try/catch, only for `shadow` or `on`; any failure yields no report and an unchanged plan (a warning line only). The event payload is read only then. `GITHUB_OUTPUT` is written before the job summary, and the summary is best effort. The shadow computation has a 90 s wall-clock budget (`SHADOW_BUDGET_MS`, checked per file and per test); beyond it the report says `full`.
- `affected-shadow-check` has job-level `continue-on-error: true`. GitHub's workflow syntax reference for `jobs.<job_id>.continue-on-error`: "Prevents a workflow run from failing when a job fails." `sonar-pr-report.yml` only runs for a `workflow_run` with conclusion `success`, so without it a miss would stop the required SonarCloud check from posting. A miss is still VISIBLE: a red job, an `::error title=SELECTION MISS::` annotation per file and the job summary. API errors, an unreadable plan and an attempt with zero slice jobs are "No data", never "zero misses".
- `ambientInputs.json` is an optimisation, not a gate: the census test no longer asserts exact membership. An ambient test missing from the manifest is always-run and listed in the shadow summary (`unlistedAmbient`).
- Selector holes closed: everything under `.github/` forces full; root `*.config.*` and any other root file except `.ts`, `.tsx`, `.md` force full; an extension outside an allow-list (`UNDERSTOOD_EXTENSION`) is full. Why a tracked unknown extension had been reduced: every tracked file is a graph node, so presence in the graph was never evidence that its readers were understood. The pilot-door group got its three `docs/` triggers. Comments between the tokens of an import (`import /* c */ (x)`) no longer hide it; the cost is that prose such as "import (no ..." in a test title also marks a test ambient (one test added to tierA).

### Review round 2 (PR 1031)

- The census test on the real tree asserts no more WHICH or HOW MANY ambient tests are unlisted: only invariants a new, correct test cannot break (every unlisted ambient test is in the selected set; the manifest file is well formed). A new passing fs-reading test is selected through the safe fallback and reported, never a failure with the switch off.
- The scan is linear. `maskComments` replaces comments in one left-to-right pass that respects string literals, so the import and `require` patterns separate their tokens with a single `\s*` and have no nested or overlapping quantifier. Tests cover the adversarial `import` followed by 24 `/**/` runs, long comment runs, unterminated comments, repeated whitespace and repeated unterminated quotes, each under a one-second bound.
- A shadow module that never settles (an unresolved top-level await) used to empty the event loop and make Node exit 13 before the outputs were written. The dynamic import is raced against a 10 s timer that is not unref'd and is cleared afterwards, so a hang becomes "no report" and the plan is still written. With the 90 s graph budget the shadow work is bounded at 100 s, pinned well under the job's 15-minute timeout.
- The unit-plan upload step has `timeout-minutes: 2` plus `continue-on-error: true`. GitHub workflow syntax: `steps[*].timeout-minutes` is "The maximum number of minutes to run the step before killing the process" and `steps[*].continue-on-error` "Prevents a job from failing when a step fails". A stalled artifact service therefore cannot reach the job timeout and cancel `unit-plan`.

### Review round 3 (PR 1031): the invariant, stated structurally

Invariant: shadow code can never change a required check, whatever the repository contents. Three rounds of fixing one regex at a time showed that in-process care is not a proof, so the design now holds the invariant by construction:

1. **No required test reads the real tree.** The census that used to be `scripts/ci/affectedCensus.test.ts` (a vitest file in the required unit suite, building the graph from `git ls-files`) is `scripts/ci/affectedRealTreeCheck.mjs`, run only by the non-required `affected-shadow-check` job as annotations: a stale or missing manifest entry is a warning (an optimisation that costs speed), a selection that does not cover a mutation or an always-run file is an error on a job that has `continue-on-error`. Every required vitest file under `scripts/ci` builds small synthetic trees in temp dirs or memory (`affectedRealTreeCheck.test.ts` tests the script on fixtures only), so no outcome depends on what another pull request adds to the repository. The exact-manifest assertions are gone.
2. **Hard bound by process, not by timer.** A `setTimeout` race cannot interrupt a synchronous regex or loop. With the switch at `shadow` or `on`, `selectUnitTests.mjs` runs the computation in a child process (`affectedShadowChild.mjs`, JSON on stdin and stdout) through `spawnSync` with a 60 s timeout, `SIGKILL` and an 8 MB output cap. A timeout, signal, non-zero exit, oversized output or unparsable JSON means "no report" and the plan is written unchanged. With the switch off nothing is imported or spawned. The shadow job runs its census graph the same way (120 s). Node documents `timeout` and `killSignal` for `child_process.spawnSync`; the workflow-level bound is the 15-minute job timeout.
3. **Linear scans, fail-safe masking.** The `import.meta.glob(` and `new URL(` scans are single ascending passes (no `[^)]*` per occurrence). Comment masking handles backslash escapes, and an unterminated block comment or template marks the file ambient (`unparsed-source`, always-run) instead of guessing. Flags are read from the raw source AND the masked source, so a masking mistake can only add detections.

### Review round 4 (PR 1031): the parent/child boundary

- The shadow child is spawned with an allow-listed environment (`PATH`, home, `SystemRoot`, temp variables, locale), no `GITHUB_*` variable and no token, and an explicit `cwd`. It cannot reach `$GITHUB_OUTPUT` to replace it with a directory.
- The required plan file and `$GITHUB_OUTPUT` are written BEFORE the child is spawned (`beforeShadow`), from the parent's own decision. The report is added to the plan file afterwards, best effort; if that write fails the plan stays as it was.
- The child's answer is untrusted: `affectedReportSchema.mjs` rebuilds a fresh object from an explicit allow-list (status enum, switch enum, counts as bounded non-negative integers, file lists of at most 20,000 short strings, bounded reason and summary text). An unknown field, a wrong type or an out-of-bounds value is "no report". The schema never recurses, so deeply nested values cannot overflow the stack.

### Review round 5 (PR 1031): nothing added by this PR is loaded with the switch off

With the switch off, `selectUnitTests.mjs` statically imports only Node built-ins plus the two modules `origin/main` already imported (`../trustedGit.mjs`, `./unitTestSelection.mjs`). The report schema is loaded with a dynamic `import()` inside the shadow path's try, so a load-time error in it, in the graph, the selection, the plan or the child, is "no report". A test appends a top-level `throw` to each of those five modules in turn and requires the plan and outputs to equal a healthy switch-off run with the switch unset, off or shadow. The required output block is built as one string and appended once, with the latch set first, so a partial append failure cannot be followed by a second block.

### Review round 6 (PR 1031): no awaits on shadow modules, no swallowed required writes

- The strict child-answer validator moved into `unitTestSelection.mjs` (no imports; required-path code with its own tests). `selectUnitTests.mjs` has no dynamic `import()`: its only wait is the synchronous, timeout-bounded `spawnSync`. A schema module that never settled used to make the parent exit 13 after writing `mode=full`; that module no longer exists. A test pins that the parent statically imports only Node built-ins, `../trustedGit.mjs` and `./unitTestSelection.mjs`.
- A failure to write the required plan or outputs is a `RequiredWriteError` that `main` rethrows with the same exit behaviour as origin/main for every switch value; only shadow work (the child, parsing its answer, merging the report, the summary) is caught. If merging the report damages the plan file, restoring the required plan is itself a required write and propagates. A fixture test injects an append that writes part of the block and throws, and requires the rejection for unset, empty, off, shadow and on alike.

### Review round 7 (PR 1031): the required plan is written once

The boundary is exact. REQUIRED (propagates, as on origin/main): the plan file write and the `$GITHUB_OUTPUT` append in `writeRequired`. BEST EFFORT, everything after: the shadow report, the summary. The report no longer overwrites `unit-plan.json`; it goes to its own file `unit-plan.affected.json` (the required plan plus an `affected` key), which the shadow-gated upload step ships together with the plan and `affected-shadow-check` reads. A failed write of that file is a `::warning`; nothing is restored or rewritten, because no required job reads `unit-plan.json` (the slices and the aggregator read only the job outputs). A fixture test makes every write after the required ones throw ENOSPC and requires the same plan and outputs and a normal exit for unset, empty, off, shadow and on.

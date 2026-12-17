# SCRUM-1149: the aggregator merges one coverage map per slice

Status: accepted for review, 2026-12-17. Stacked on PR 1029 (head 8aa223bd9).

## Problem

In the `unit-and-integration` aggregator, the step "Merge coverage from every slice" took
283 s of a 6.1 min job on the baseline run. It downloaded the raw Vitest blob reports of
24 slices (2.3 GB, 181 unit blobs and 78 Sonar blobs) and ran `vitest --merge-reports`
over them in one process: parse every blob, replay every test task through the
reporters, merge the coverage, write the reports.

## Invariant

The files the aggregator produces for every consumer (`coverage/lcov.info`,
`coverage/coverage-summary.json`, and the unit threshold verdict) are identical to what
`vitest --merge-reports` produced from the same blobs. A missing, extra, corrupt,
duplicated or foreign slice output fails the aggregator; it never yields a smaller
report.

## Consumers (found with `git grep` over `.github/workflows`, `scripts`, `quality`, `sonar-*`)

| Consumer | Where | Reads |
| --- | --- | --- |
| Trusted Sonar PR report | `.github/workflows/sonar-pr-report.yml:208-224` | `lcov.info`, `tested-merge-sha.txt` from `coverage-report` |
| Trusted Sonar merge queue | `.github/workflows/sonar-merge-queue.yml:86-99` | same |
| Trusted Sonar main | `.github/workflows/sonar-main.yml:167`, `scripts/validateSonarMainCoverage.mjs:547-594` | `lcov.info` bytes, sha256, SF and DA counts against the provenance manifest |
| LCOV source validator | `scripts/validateLcovSources.cjs` | `lcov.info` SF paths |
| Provenance record (lcovSha256, sfRecords, daRecords) | `.github/workflows/test.yml:364-390` | `coverage/lcov.info` after the merge and the mobile and shared appends |
| Mobile and shared append | `scripts/appendMobileLcov.mjs:37`, `scripts/appendSharedLcov.mjs:39`, `scripts/appendScopedLcov.mjs:47-54` | append to `coverage/lcov.info` |
| Coverage summary step | `.github/workflows/test.yml:440-443` | `coverage/coverage-summary.json` `.total` |
| Docs-only re-use and re-stamp | `scripts/ci/restampReusedCoverage.mjs:43-46`, `test.yml:335-352` | the `coverage-report` artifact of a base run; name and format unchanged |
| Sonar import setting | `sonar-project.properties:32` | `coverage/lcov.info` |
| Unit thresholds (90/85/75/90) | `vitest.config.ts:71` | the unit merge, as a pass or fail |
| Test results of the blob merge | none | The merge replayed test tasks to the default reporter only. No workflow reads junit or json test results from it (grep over `.github/workflows` found only Playwright outputs), and a failing test already fails its slice, which the aggregator requires. |

Unchanged by design: the slice job names, the aggregator name, `coverage-report`, and the
`coverage/` layout (`lcov.info`, `lcov-report/`, `coverage-summary.json`).

## What Vitest's merge really does

`BaseCoverageProvider.mergeReports` (vitest 4.1.9, `coverage.*.js`) is
`createCoverageMap()` then `map.merge(each blob's coverage)` and `generateReports`. A
blob's coverage is the istanbul map its process already converted from V8 data. So the
exact merge is `istanbul-lib-coverage`'s, and the 283 s was parsing and test-task replay
volume, not the merge (measured locally: parse 138 s, merge 22 s).

## Design

1. Each slice, after its own runs, decodes its blobs and merges them into ONE istanbul map,
   written as `coverage-maps/<mode>/slice-<n>.json` (`scripts/ci/coverageMaps.mjs`,
   called from `scripts/runVitestCoverageShards.mjs` in phase `run`). It runs in parallel
   on 24 runners. Blobs stay on the runner. The artifact is now `coverage-maps-<n>`
   (was `coverage-blobs-<n>`).
2. The aggregator (phase `merge`, `AUTOFLOW_COVERAGE_SLICE_COUNT=24`) downloads the
   artifacts WITHOUT `merge-multiple`, so each stays in its own `coverage-maps-<n>/`
   directory, and requires exactly the directories `coverage-maps-1..24`, each holding
   exactly `unit/slice-<n>.json` and `sonar/slice-<n>.json`; any extra directory, duplicate,
   stray or non-regular file anywhere under the download root fails (a flattened download
   would let an extra artifact overwrite a slice unseen). It recomputes the plan; each map
   declares schema 2, mode, its own number, the slice count, exactly the work units the plan
   gave that slice, one record per unit (`testFiles`, `coverageFiles >= 1`, SHA-256 of its
   decoded coverage), the file count and a SHA-256 of its own coverage; the aggregator
   verifies the count and hash against the map it reads and that the map holds at least as
   many files as any one unit contributed, so a kept header over emptied coverage fails. A
   unit that ran tests but contributed no coverage file is refused on the slice side, never
   silent. Then it merges in slice order, writes the reporters with
   `istanbul-reports` (`lcov`, `json-summary`, `text-summary`, as before), and in unit mode
   applies the thresholds read from `vitest.config.ts` (Vitest's global check, same
   messages, exit 1). `readThresholds` accepts only the four numeric globals; `100`,
   `perFile`, `autoUpdate`, glob entries, duplicates or any other key throw, because Vitest
   would enforce them and this check does not implement them.
3. `istanbul-lib-coverage`, `-lib-report` and `istanbul-reports` are resolved from the real
   path of `@vitest/coverage-v8`, so they are the versions Vitest runs with. No dependency
   added, no lockfile change. If resolution fails the step fails.
4. The blob is `flatted` JSON (bundled inside Vitest, not importable). The decoder is
   strict: the report must have exactly six positions of the right types; every reference
   reachable anywhere in the graph (the task graph is walked for references only) must
   resolve; it refuses another Vitest version or a process that recorded unhandled errors;
   and every coverage entry must be a well-formed istanbul FileCoverage (`path` equal to its
   key, `statementMap`/`s`, `fnMap`/`f`, `branchMap`/`b` with equal key sets, finite hit
   counts, branch vectors as number arrays, the locations the merge keys on). Negative hit
   counts are accepted: real v8 blobs contain them (found while validating all 259 real
   blobs). All 259 real blobs decode.
   Branch merge: istanbul sums a branch vector over its LEFT operand's length, so branch
   vectors of different lengths merge differently depending on grouping and order
   (`[0,0]` then `[0]`, `[0,1]` gives 1 covered branch flat and 0 in two levels). `mergeInto`
   pads the left vector to the longer length first, at both levels, and prints a
   `::warning` naming the file. For consistent shapes, which is all real data so far, the
   output is identical to `--merge-reports`; for mismatched shapes the result is the
   order-independent element-wise superset, whereas Vitest's own result there depends on
   blob order. Phase `all` (local
   `pnpm test:coverage`) still uses `vitest --merge-reports`, unchanged.

Rejected: the slices writing lcov and the aggregator concatenating. Concatenated lcov
would repeat a file's `SF` record per slice (how Sonar treats duplicates was not checked),
and the unit thresholds and `coverage-summary.json` need the merged map anyway.

## Equivalence on real data

Run 49944462365 (Tests, PR, head 8aa223bd9, success): its 24 `coverage-blobs-*` artifacts
were downloaded. Old: the unchanged runner at that head, `--merge-reports`. New: each
slice's blobs through `writeSliceMap` (what the slices now do), then the new `merge` phase
with the plan check at 24 slices, reporters `lcov,json-summary,text-summary`.

| Mode | Work units | lcov.info | coverage-summary.json |
| --- | --- | --- | --- |
| unit (17 files) | 181 | SHA-256 4F261122B9E1... identical, 24,258 bytes | identical (BFE283B0917F...) |
| sonar (1042 files) | 78 | SHA-256 A6A20120735E... identical, 2,764,835 bytes | identical (36E615080C60...), 321,527 bytes |

Sonar totals, both ways: statements 76118/85682 (88.83%), branches 59759/69962 (85.41%),
functions 13713/14712 (93.2%), lines 66621/72778 (91.54%). lcov records: SF 1042, DA 72778,
FN 14712, BRDA 69962. The 1077 files of `lcov-report/` are identical after removing the
istanbul generation timestamp. Unit totals: statements 730/745, branches 444/460,
functions 183/184, lines 661/668. Local merge of old and new ran on Windows with
Node 26.4 (CI is Linux, Node 22.21.1), so `SF:` paths are the same relative form on both
sides; byte equality holds because both sides do the same operation on the same data.

Also in the suite (`scripts/ci/coverageThresholdsAndEquivalence.test.ts`): real Vitest runs two
spec files to two blobs; Vitest's own `--merge-reports` and the slice-map merge give
byte-identical `lcov.info` and `coverage-summary.json`, on every CI run.

## Time

Local, same data: old sonar merge 129 s (CI baseline step 283 s); new 9 s (unit 0.4 s)
including the HTML site. Slice side adds 0.8 to 1 s per decoded blob, at most about 6 s
for the heaviest slice (measured from the real blobs), in parallel. Slice maps are about
22 MB of JSON each (compresses well in the artifact), 24 of them, instead of 2.3 GB of
blobs. Expected CI aggregator merge step: under 30 s, plus the artifact download.
Not measured on a hosted runner.

## Failure safety

Tests (`scripts/ci/coverageMaps.test.ts`, `scripts/runVitestCoverageShards.test.ts`):
missing, extra, truncated, wrong-mode, wrong-slice, wrong-count, wrong-unit-list,
wrong-file-count slice maps; a header kept over emptied coverage; a malformed blob (dangling
reference, wrong report length, malformed file entries) ; an extra artifact directory, a
duplicate `slice-1.json`, a stray root file and a flattened layout; every thresholds key
other than the four globals; a work unit in two slices; a blob missing from or stray in a
slice; another Vitest version; a recorded unhandled error; unreadable thresholds. The
first aggregator step ("Require every coverage slice to succeed") is untouched.

## Sources

- Vitest 4.1.9 installed source: `BaseCoverageProvider.mergeReports`, `generateReports`,
  `checkThresholds`, `BlobReporter`, `readBlobs` (read in `node_modules`).
- `istanbul-lib-coverage` 3.2.2, `istanbul-lib-report` 3.0.1, `istanbul-reports` 3.2.0
  installed source (merge, lcovonly, json-summary). Their online READMEs were not fetched.
- Vitest coverage guide (vitest.dev/guide/coverage): fetched; it does not describe
  `--merge-reports`, so the merge semantics come from the installed source above.
- SonarQube Cloud JS/TS coverage page: `sonar.javascript.lcov.reportPaths`, path relative to
  the project root. The lcov bytes are identical, so the import is unchanged.

## Rollback

Revert this change: `test.yml` returns to uploading `coverage-blobs-*` and merging with
`vitest --merge-reports`; phase `all` was never changed.

## Not verified

A hosted-runner run of the new workflow (expected time above is from local data); the
artifact compression ratio.

# SCRUM-1149: the aggregator replays the coverage merge from per-slice shapes and hit vectors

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

Why not sum per slice (refuted, kept as the record). The first version merged each slice's
blobs into one istanbul map and merged the slice maps; a review round then proposed adding
same-shape blobs early and replaying one group per shape. Both are wrong, because
`FileCoverage.merge` has no fixed base (istanbul-lib-coverage 3.2.2, `lib/file-coverage.js`):
`mergeProp` (lines 133-177) keeps every item of the right operand that the left one lacks
(lines 159-166), with the hits of its nearest containing range taken from the accumulated
left map, and every later blob is matched against that grown map (lines 145-157,
`findNearestContainer` 60-112). So `((A1 + B2) + A3)` differs from `((A1 + A3) + B2)` when
shapes differ. Reproduced with istanbul: random statement shapes from nested ranges,
fixed seed, 20000 cases of 2 to 7 blobs: summing blobs of identical shape first and then
merging one group per shape differs from the flat merge in 1329 (6.6%); for example five
blobs with shapes A, B, A', B, B give statement hits `[5,4,7,9,7,0,3,2]` flat and
`[5,4,7,9,7,0,3,0]` grouped. The same holds for any two-level scheme: a slice map merged
on a slice-local base diverges (Codex's three-range case `(1,4,1) (2,5,0) (3,3,0)`
gives `DA:3,1` grouped and `DA:3,0` flat).

Measured shapes on the real run 49944462365 (259 blobs, strict decoder, canonical JSON hash
of each map per file across all blobs that contain the file):

| Mode | Blobs | Files | Files with a differing map | `statementMap` | `fnMap` | `branchMap` |
| --- | --- | --- | --- | --- | --- | --- |
| unit | 181 | 17 | 0 | 0 | 0 | 0 |
| sonar | 78 | 1042 | 81 | 81 | 0 | 0 |

The 81 differ in a few statement columns by one (27 statements, 3 of them for the first
example), so the exactness problem is real on this data, not hypothetical.

Exact design:

1. Each slice, after its own runs, decodes its blobs and writes, per file, the distinct
   shapes (`statementMap`, `fnMap`, `branchMap`, keyed by the SHA-256 of their JSON) and
   one record per blob, `{ k: blob file name, h: shape hash, s, f, b }`, the hit vectors
   in the shape's key order. Nothing is merged on the slice
   (`scripts/ci/coverageMaps.mjs`, `scripts/runVitestCoverageShards.mjs`, phase `run`). It
   runs in parallel on 24 runners. Blobs stay on the runner. The artifact is now
   `coverage-maps-<n>`.
2. The aggregator (phase `merge`, `AUTOFLOW_COVERAGE_SLICE_COUNT=24`), per file, orders the
   records by blob name and merges exactly like `vitest --merge-reports`: if every record
   has one shape, the element-wise sum (what each istanbul merge does for equal shapes,
   with `addHits` semantics), followed, for two or more blobs, by a merge with an all-zero
   copy so the result is renumbered and duplicate locations collapse as a real merge does;
   otherwise istanbul's own `merge` replayed blob by blob. Files are independent in
   `CoverageMap.merge`, so each file is replayed on its own. 961 of 1042 sonar files and
   every unit file take the sum path.
3. Order. `readBlobs` (vitest 4.1.9, `dist/chunks/index.UpGiHP7g.js:2067-2085`) maps
   `readdir(blobsDirectory)` through `Promise.all`; nothing sorts, and `mergeReports`
   folds the coverages in that order. The old CI flattened every `coverage-blobs-<n>`
   artifact with `merge-multiple` into one directory (blob names are unique across slices,
   the plan guarantees it), so the order is the readdir order of that directory. On Linux
   libuv's scandir sorts by `strcmp`; that is the byte order of the names, which the key
   `k` reproduces for the ASCII names the runner writes. I did not re-verify the libuv
   ordering on a Linux host; local Windows runs, where NTFS lists sorted, gave the byte
   identical results below. If the old order were filesystem-dependent, the new one is the
   defined name order, and it is deterministic.
4. Fail-closed. The artifacts are downloaded WITHOUT `merge-multiple`; the aggregator
   requires exactly the directories `coverage-maps-1..24`, each holding exactly
   `unit/slice-<n>.json` and `sonar/slice-<n>.json`; any extra directory, duplicate, stray or
   non-regular file anywhere fails. Each slice map declares schema 3, mode, its own number,
   the slice count, exactly the work units the plan gave that slice, one record per unit
   (`testFiles` with the test-file paths, `coverageFiles >= 1` and a SHA-256 of that unit's records and paths), the file and
   record counts and a SHA-256 of its data. The aggregator verifies counts and hashes
   against what it reads: each shape against its hash, each vector against its shape, and
   each unit's file count and hash against the records that name it, so a header kept over
   emptied data fails, and so does a repaired header over removed records. A unit that ran
   tests but contributed no coverage file is refused on the slice. Every hit must be a
   safe integer, at the blob, in the map and in EVERY running sum (a blob order of
   9007199254740990, 3, -9007199254740990 ends at 3 but rounds on the way): the single-shape
   sum checks each addition, the replay checks every counter after each istanbul merge step;
   the first unsafe value refuses the merge.
   Unit completeness. Every planned unit (blob) must record at least one test file and
   contribute at least one file entry with a non-empty `statementMap`, with hit vectors of
   matching length. Measured over the 259 real blobs: 0 units with zero test files, 0 units
   without a non-empty statement map (649 individual empty file entries exist and stay
   allowed, as `--merge-reports` accepts them). The slice writer refuses a unit failing
   either test, and `readSliceMap` re-derives it per unit from the records it reads (a unit
   record with `testFiles` below 1, or a unit none of whose records points to a shape with
   statements), so a header and hashes repaired over an emptied unit still fail. A blob with
   an individual empty file entry is outside the guard and is not refused.
5. Acceptance is Vitest itself, not a copy of its rules. The invariant is: the slice
   writer accepts a blob if and only if `vitest --merge-reports` does, for everything that
   command reads. Four review rounds each found one more input a hand-written mirror
   (`blobAcceptance.mjs`, 98 table cases, cited to Vitest source lines) let through: a
   `[null]` test-file entry, then a null module in the environment graph or a null
   imported-id list (graph restore), then a suite whose `tasks` contains itself (stack
   overflow in the task walk). Each was a field nobody had listed; a mirror can only be
   as complete as its author's reading of the source, so the mirror was deleted.
   The gate (`scripts/ci/vitestGate.mjs`, called by the runner's phase `run` before
   `writeSliceMap`, only when the slice owns blobs) runs the real installed
   `vitest --merge-reports <this slice's blob dir> --coverage.enabled=false --reporter=dot`
   in the repository root, so `readBlobs`, the module-graph restore, the task replay and
   the failure rules all execute on exactly the blobs that become the slice map. A non-zero
   exit refuses the slice and prints Vitest's last 60 lines. Fail closed: Vitest not
   installed, an installed version that is not the one `pnpm-lock.yaml` resolves (exactly
   one `vitest@<version>:` package entry is required), a spawn error, a signal, or any
   non-zero status all throw. The gate adds no workflow step (it runs inside the existing
   runner process of the slice job), so `test.yml` and its pins are unchanged.
   Cost, measured on the 24 real slices of run 49944462365 (this machine, `--maxWorkers=1`
   not involved: a single Vitest process): unit slices 0.5 to 0.9 s (mean 0.7 s), sonar
   slices 2.4 to 13.1 s (mean 7.8 s); with the blob file paths mapped onto this checkout so
   Vitest really replays the tasks (instead of finding no modules, which a Windows host does
   for `/home/runner/...` paths) unit 0.8 to 0.9 s and sonar 2.9 to 9.7 s. The aggregator
   merge stays at 0.2 s (unit) and 10.9 s (sonar). The gate runs in parallel on the 24
   slices, replacing 283 s of serial aggregator work.
   What stays in this module, because it is stricter than Vitest and needed for the
   equivalence: coverage present and a well-formed FileCoverage for every entry, every
   unit with at least one test file and one file entry with statements, safe-integer hit
   counts, one hit per branch location, and the hash bindings below. The test table
   (`scripts/ci/coverageBlobAcceptance.test.ts`) no longer lists Vitest's rules: it proves
   that Codex's three shapes and a sample of the earlier ones exit non-zero in the gate (and
   in a hand-run Vitest), that blobs Vitest accepts are accepted, that the gate fails closed
   (non-zero exit, spawn failure, missing Vitest, version off the lockfile), and the
   stricter rules.
   `testFiles` is bound to a hash: each unit record carries the sorted test-file paths,
   `testFiles` must equal their number, and the unit hash covers the paths together with
   the record stream, so a forged count or path list fails at the aggregator.
   Run binding (cross-run substitution). The hashes travel inside a slice map, so an intact
   `coverage-maps-N` from another run is self-consistent and, landing in this run's download
   tree, would replace this run's map (the aggregator could report coverage another run
   measured). Each slice therefore writes `identity` = `{ runId, attempt, sha, mode, slice,
   sliceCount }` into its header, INSIDE the hashed content (`sha256` covers the identity and
   the data), from `GITHUB_RUN_ID`, `GITHUB_RUN_ATTEMPT` and `GITHUB_SHA` (the tested merge
   commit on a PR, the merge-group commit in the queue; `scripts/ci/runIdentity.mjs`). The
   aggregator requires the same run id, the same sha, its own mode, the slice number its
   directory names and the plan's count, so each index appears exactly once. Attempt rule:
   GitHub documents `GITHUB_RUN_ID` as "a unique number for each workflow run" and
   `GITHUB_RUN_ATTEMPT` as "a unique number for each attempt of a particular workflow run"
   (docs.github.com/actions/reference/workflows-and-actions/variables); re-running failed jobs
   starts a new attempt of the same run, "the same `GITHUB_SHA` ... of the original event",
   and jobs not re-run keep their previous results (docs.github.com/actions/managing-workflow-runs-and-deployments/managing-workflow-runs/re-running-workflows-and-jobs).
   A slice that passed in attempt 1 is not re-run when only the aggregator is, so its map
   carries attempt 1 under an attempt 2 aggregator: the rule is a slice attempt NO NEWER than
   the aggregator's (a newer one, or any other run id or sha, is refused). Not verified in this
   fetch: the sentence that the attempt number "begins at 1 ... and increments with each re-run".
   Outside CI (none of the three variables set) both sides refuse unless
   `AUTOFLOW_COVERAGE_LOCAL_IDENTITY=1` is set, which then gives one fixed local identity; any
   partial or malformed set of the three refuses even with the override, and a pin test
   forbids the override in `test.yml`. Compared with the old path: `vitest --merge-reports` over
   `coverage-blobs-*` had no run binding in the data; its only scoping was
   `actions/download-artifact` listing the current run's artifacts (no `run-id` input), which
   is unchanged and now pinned. The new binding is that scoping plus a content-level check, so
   it is strictly stronger. It does not defend against a party who can write a new artifact
   with a rehashed identity inside this run (that party can already run code in the slice).
6. The decoder only decodes what the merge needs: at least six report positions; every reference
   reachable in the graph resolves; a blob Vitest itself refuses never gets here (the gate);
   every coverage entry is a well-formed FileCoverage (`path` equals its key, maps and
   hit vectors with equal keys, the locations the merge keys on; `meta`, which v8-to-istanbul
   writes and no merge or report reads, is allowed and no other extra property). Each branch hit
   vector must have one hit per branch location: measured true for all 2,550,740 branches
   of the 259 real blobs (statements and functions: every map key has a numeric hit), and
   enforced in the decoder and again against each shape in the aggregator (a vector of `[]`
   over two locations would otherwise read as fully covered). Negative hit counts are
   accepted: real blobs contain them. All 259 real blobs decode.
7. `readThresholds` accepts only the four numeric globals (`100`, `perFile`, `autoUpdate`,
   glob entries or any other key throw). `istanbul-lib-coverage`, `-lib-report` and
   `istanbul-reports` are resolved from the real path of `@vitest/coverage-v8`. No
   dependency added. Phase `all` (local `pnpm test:coverage`) still uses
   `vitest --merge-reports`, unchanged.

The branch-vector padding of the previous revision is removed: with a per-blob replay the
flat semantics are reproduced exactly, including for branch vectors of different lengths,
and the measurement shows `branchMap` never differs.

Rejected: the slices writing lcov and the aggregator concatenating (duplicate `SF` records;
thresholds and `coverage-summary.json` need the merged map anyway); summing same-shape
blobs on the slice (refuted above).

## Equivalence on real data

Run 49944462365 (Tests, PR, head 8aa223bd9, success): its 24 `coverage-blobs-*` artifacts
were downloaded. Old: the unchanged runner at that head, `--merge-reports`. New: each
slice's blobs through `writeSliceMap` (what the slices now do), then the new `merge` phase
through the runner with the plan check at 24 slices (shape and record based, schema 3).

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

Strongest evidence: the 78 real sonar blobs were assigned to 24 slices at random, 20 times
(seeded; each slice written by `writeSliceMap`, merged by `mergeSliceMaps`, 22 to 24 non-empty
slices per partition). Each of the 20 partitions gives `lcov.info` and `coverage-summary.json`
byte-identical to the flat `--merge-reports` of the original run, including the 81 files
whose statement maps differ (`E:\tmp\aggr-real\partition.mjs`, seeds from 7). Property tests
in the suite (`scripts/ci/coverageExactMerge.test.ts`): the 20000-case generator that refuted
the grouped design, per-file merge from records in random order equal to istanbul's flat
merge (0 differences; the refuted design differs in the same generator, as a control); 150
seeded end-to-end cases with random partitions (JSON equal, `lcov.info` and
`coverage-summary.json` byte-equal for every 15th); Codex's three-range case for all eight
assignments to two slices. The two-level control diverges for some of them.

## Time

Local, same data: old sonar merge 129 s (CI baseline step 283 s); new 15.7 s for sonar
and 0.8 s for unit, including reading 24 slice maps and writing the HTML site. Slice side
adds about 1 s per decoded blob, a few seconds per slice, in parallel (writing all 24 sonar
slice maps locally took 110 s serially). Slice maps: 18 to 20 MB of JSON per sonar slice
(414 MB for all 48 files), against 22 MB each (about 490 MB) in the first design and 2.3 GB
of blobs before; they compress well in the artifact. Expected CI aggregator merge step:
under 30 s, plus the artifact download. Not measured on a hosted runner.

## Failure safety

Tests (`scripts/ci/coverageMaps.test.ts`, `scripts/ci/coverageMergePhase.test.ts`,
`scripts/runVitestCoverageShards.test.ts`): missing, extra, truncated, wrong-mode,
wrong-slice, wrong-count, wrong-unit-list slice maps; a header kept over emptied data;
a unit record with an altered count, hash or removed records; a changed hit count; a shape
that does not match its hash; a vector that does not fit its shape; a sum or a blob hit
count that is not a safe integer; a malformed blob (dangling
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
artifact compression ratio; the Linux readdir order of the old merge directory (libuv
`scandir` sorting by `strcmp`), which was taken from libuv's documented behavior and the
Windows result, not run on Linux here. If it were not sorted, the old CI order was not
deterministic and the defined blob-name order is the only reproducible choice.
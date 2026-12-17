# Split the two slowest single-file suites so no one file bounds a CI slice (SCRUM-1149)

Status: accepted for review. Surface: `scripts/contractSkew/census.test.ts`, `scripts/contractSkew/clientPaths.test.ts`
and the scheduler pins that name them. No product code, no assertion and no test case changed.

## Problem

Coverage slices (SCRUM-752) distribute whole test files; one file is one Vitest process and cannot be shared between
slices. After the balanced 24-slice layout (PR 1029) the slowest slice is bounded by the biggest single files. Measured
CI wall seconds, unit / Sonar: `census.test.ts` 445 / 787, `clientPaths.test.ts` 502 / 528 (it ran exclusively),
`renewBaselineReviewed.test.ts` 169 / 185, `localExecution.test.ts` 175 / 167. A slice of about 4 minutes needs files of
about 150 s or less.

## Decision

Split the first two along their existing `describe` seams. Test names and `describe` titles are unchanged, so every case
keeps its full name. Setup that two or more files need lives in non-test modules under `test-utils/contractSkew/`. Each new file still pays for the setup it needs itself (one program per file that type-checks), so a seam is only used where it does not make two files build the same program (see below).

| New file | Cases | Seam |
| --- | --- | --- |
| `census.fixtures.test.ts` | 26 | inventory, fixture reconciliation, shorthand, element access, scanned-set listing (one fixtures program) |
| `census.realTree.test.ts` | 2 | the two SCRUM-711 cases that share one real-tree program |
| `census.wholeTree.test.ts` | 1 | the whole-tree test (every surface, one registered-opening proof) |
| `clientPaths.unionBudget.test.ts` | 33 | SCRUM-920 union payloads and the 128-arm budget |
| `clientPaths.primitiveProof.test.ts` | 48 | local const primitive fallthrough |
| `clientPaths.extractor.test.ts` | 41 | extractor cases over `clientCases.tsx` and the real checker to extractor to comparator cases at a `v.id()` path: one file, so `clientCases.tsx` is extracted once |
| `clientPaths.requestMap.test.ts` | 31 | SCRUM-711 request-map controls over one shared 36-file program |
| `clientPaths.requestMapEval.test.ts` | 1 | the direct-eval control, which builds a full-project program of its own |
| `clientPaths.nativeOpening.test.ts` | 1 | the one case that type-checks the real web project |
| `clientPaths.nativeProvenance.test.ts` | 44 | native primitive declaration cases (small virtual programs) |
| `clientPaths.declarations.test.ts` | 33 | declaration-only callable returns and object-union correlations |

Shared modules: `clientPathsKit.ts` (`virtualProgram`, `isolatedCompilerOptions`), `clientPathsFixture.ts` (the fixture
extraction, `forFn`, `entryAt`, `lineOf`), `requestMapControls.ts` (the request-map case table, its program and the
per-case check, used by both request-map files) and `censusTypes.ts`.

Before: 261 cases (29 + 232). After: 261 cases (26 + 2 + 1, and 33 + 48 + 41 + 31 + 1 + 1 + 44 + 33 = 232), and the
sorted list of full test names is identical (`vitest list --json` before and after, compared name by name).

## Heavy setup is not multiplied

A type-checked program is the real cost (about 35 to 40 s locally for each program over the real client tree), so a seam
must not make two files build the same program:

- The 36-file request-map program and its 31 cases stay together. The direct-eval control, which already built a
  *second* program, moved to its own file; its redundant `controls()` warm-up call (the control never reads the shared
  program) is not run there, so it does not rebuild the shared one.
- The real-tree census pair (two cases, one program, SCRUM-1128) stays together.
- The fixtures program is built once in `census.fixtures.test.ts` and used by every fixture case. `realTree` and
  `wholeTree` never import it.
- `registeredOpeningProof` (a heavy import) is imported only by the files that need it.

Measured sums confirm it: new local total 189 s (census) and 159 s (clientPaths) against 223 s and 164 s before.

## Scheduler pins

- `scripts/coverageWorkload.json`: the two old entries are replaced by one per new file, the old weight (census 582, clientPaths 399 after PR 1029) divided by
  each part's share of the measured local time (so the sum of the parts is exactly the old weight). These are model
  estimates; refresh them with `scripts/rebuildCoverageWorkload.mjs` from the first coverage-timings artifact that
  contains the new names (the runner already states this in the file's `$comment`).
- `scripts/runVitestCoverageShards.mjs`: the exclusive list named `clientPaths.test.ts` ("limit V8 worker contention during
  compiler traversal"). The three parts that type-check the real project keep that treatment (`nativeOpening`,
  `requestMap`, `requestMapEval`); the cheap parts do not, because exclusivity would serialise their whole batch.
- `scripts/runVitestCoverageShards.test.ts`: the heavy-suite check names `census.wholeTree.test.ts`; the exclusive
  proofs are the three client-path parts plus the existing dependency proof, and the serial-phase tests count them
  instead of assuming two. File length is unchanged (1000 lines, the existing ceiling).
- `scripts/rebuildCoverageWorkload.test.ts`: the committed run fixtures were measured before the split and name the
  whole files. A `SPLIT_INTO` table prices such a file as the sum of its parts for those fixtures. The 100 s and 10 %
  tolerances and the "alone within half" rule are untouched, and fixtures measured after the split need no entry.
- `quality/guardrails/config.json`: the count-pin skip for `clientPaths.test.ts` is removed with the file (a stale entry
  is an error). The four literal 127/128-arm pins that moved to `clientPaths.unionBudget.test.ts` carry the documented
  `guardrail-4-fixture` marker with a reason, instead of a new skip-list allowance that is only effective after merge.
- Scenario records, contract-skew evidence and baselines name none of these files; the pilot-door census sees no
  `vi.spyOn` or `vi.mock` in them.

## What is not solved

`census.wholeTree.test.ts` is one test case (it loops over the three surfaces and carries the "exactly one complete
whole-web proof" assertion). It cannot be divided without changing the case count; at about 84 s locally it is the
largest file left, and `census.fixtures.test.ts` (about 63 s, 43 s of it the shared fixtures program built at
collection) follows. Splitting the whole-tree test per surface (one case becoming three) and moving the shorthand and
element-access describes into a second fixtures file (one more fixtures program) are possible follow-ups that need an
explicit decision, because the first changes the case count and the second adds work. `renewBaselineReviewed.test.ts`
and `localExecution.test.ts` were left alone: both keep large shared repository state across their `describe` blocks
and the split is not mechanical.

## Evidence

Local wall time per file with `--maxWorkers=1`, one at a time, on a quiet machine, with the CI ratio of the old file in
brackets (CI unit / local: census 2.0, clientPaths 3.1; Sonar census 3.5, clientPaths 3.2):

| File | Local s | Est. CI unit s |
| --- | --- | --- |
| `census.test.ts` (old) | 223 | 445 (measured) |
| `census.fixtures` | 63 | about 126 |
| `census.realTree` | 42 | about 84 |
| `census.wholeTree` | 84 | about 168 |
| `clientPaths.test.ts` (old) | 164 | 502 (measured) |
| `clientPaths.nativeOpening` | 45 | about 140 |
| `clientPaths.requestMap` | 43 | about 133 |
| `clientPaths.requestMapEval` | 37 | about 115 |
| `clientPaths.declarations` | 9 | about 28 |
| `clientPaths.nativeProvenance` | 9 | about 28 |
| `clientPaths.unionBudget` | 7 | about 22 |
| `clientPaths.extractor` | about 5 (start-up bound; 2 s of tests) | about 15 |
| `clientPaths.primitiveProof` | 4 | about 12 |

The CI estimates are the local time times the old file's measured ratio; they are estimates, not measurements, and the
first CI run replaces them.

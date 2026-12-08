# The vehicle commitment authority keeps its opener in commitments.ts and moves everything else to utils, unchanged

`convex/commitments.ts` is the vehicle commitment authority. It decides which root an operation acts under, opens roots and claims, restores a commitment after a reversal, and releases or consumes a root. It was 2,704 physical lines (2,927 formatted, ceiling 2,944) against the 600-line limit. It registers no Convex functions: every export is a plain helper that runs on its caller's `ctx`.

[SCRUM-1120](https://autoflowdealer.atlassian.net/browse/SCRUM-1120), part of the oversize-file program on SCRUM-963. Precedents: PR #987 (`convex/payroll.ts`) and PR #982 (`convex/expenses.ts`).

Decision. `scripts/commitmentWriteGuard.test.ts` pins several things to `commitments.ts`:
- the only `commitmentRoots` insert is `openRoot` in `commitments.ts`;
- `executeAcquisition` stays unexported there and is the only successor-opening site;
- only that file may name `SOURCE_EPISODE_REINSTATED`, which `RestorationIntent` defines.

`acquireVehicle` and `restoreCommitment` call the private executor, so they stay too. That set, with `RootOpening` and `sourceRefOfEvidence`, is what remains in `commitments.ts`.

The guard lets only `CHOKE_MODULES` write the guarded fields and tables. `attachEpisode` (the claim insert) and `releaseRootForDeliveredIdentityCorrection` (`currentCommitmentClaims`) move into `convex/utils/commitmentWriters.ts`, which is already a choke module. `consumeRootForSale` and `releaseRootIfNoLiveBasis` write root status and move there too, so every root and claim writer stays inside a choke module. The guard, its choke list and its burn-down list do not change.

The rest moves into eight modules in `convex/utils/commitments/`:
- `messages`: `COMMITMENT_MESSAGES`;
- `evidence`: the evidence union and its readers;
- `ownership`: `resolveOwnership`, the lineage and acting-root types, `reservationIsLive`;
- `actingRoot`: `resolveActingRoot` with its private proof helpers, `throwRefusal`, `assertAcquirable`;
- `restoration`: the restoration decision and outcome;
- `liveBasis`: the live-basis probe and the vehicle-committed refusals;
- `authorityOutcomes`: the deferred authority outcome and its severity order;
- `authorityAfterReversal`: settling and restoring authority after a reversal.

Importers are repointed to the new modules. There are no re-export files. The `IN_FLIGHT_FINANCE_STATUSES` re-export is dropped, and its one importer, a test, reads `utils/financeStatuses` directly.

Invariant. The authority decides, refuses, reads and writes exactly as before. Concretely:
- Every moved declaration is identical to its text at d5a9cec66. The only exceptions are `export` added to `pendingBlocksRestoration` and `openRootForFinalization`, which are now called across modules.
- No `runQuery`, `runMutation`, `runAction` or scheduler call is added. No `ctx.db` read or write is added or reordered: the diff adds 18 `ctx.db` calls and removes the same 18, all of them moved code.
- The runtime import graph has no cycle. `restoration` imports `RestorationIntent` with `import type`. `authorityAfterReversal` calls `restoreCommitment`, and `commitments.ts` does not import `authorityAfterReversal`. `messages` is a leaf, so `COMMITMENT_MESSAGES` cannot be read before it is initialised.

Role policy. Unchanged. No Convex function, validator, auth call or permission check is touched. Five door files (`accountingOutbox`, `applications`, `depositRequests`, `deposits`, `vehicleAvailability`) change only their import lines.

Evidence.
- **Body identity.** A TypeScript-compiler comparison found 48 moved declarations identical, with none missing.
- **Write guard.** `scripts/commitmentWriteGuard.test.ts` passes, 55 of 55: one root insert site, the successor topology, and the burn-down list are unchanged.
- **Tests on exports.** 52 commitment, authority, restoration, reversal, deposit and door test files, plus the guard, preflight, pilot-parity and catalog tests, ran on `git archive` exports. Base d5a9cec66 passed 1,485 and the head passed 1,484, with 0 failures on either.
  - The one fewer is a retired test. It asserted that `commitments.ts` re-exported the shared finance-status list by identity, and that re-export no longer exists.
  - Two tests that mocked `./commitments` now mock the new module paths, `utils/commitments/ownership` and `utils/commitmentWriters`.
- **Contract skew.** 52 evidence entries whose door file changed only its imports were renewed append-only. 940 entries match on identity, with 0 stale.

Consequences.
- `commitments.ts` is 596 formatted lines. A new opener, a new successor shape or a new restoration intent still belongs there, by the guard, so growth there needs another split first.
- A reader looking for "who writes `commitmentRoots.status`" now checks `commitments.ts` (`openRoot`) and `utils/commitmentWriters.ts`. Both headers say so.
- `resolveOwnership` calls from the moved modules now go through the module boundary, so a test that mocks `utils/commitments/ownership` sees them. Before, those calls were internal to `commitments.ts` and invisible to a mock.

Alternatives rejected.
- **A new choke module for the root and claim writers.** This means adding it to `CHOKE_MODULES`, a guard change that widens who may write commitment facts. The existing choke module takes them with no guard change.
- **Moving `openRoot` or `executeAcquisition` and updating the guard's pins.** The pins are the guard's evidence for "one opener", and a refactor should not edit them.
- **Re-exports from `commitments.ts`.** They cost lines that `commitments.ts` does not have, and the analyzers and guardrails would read the wrong file.

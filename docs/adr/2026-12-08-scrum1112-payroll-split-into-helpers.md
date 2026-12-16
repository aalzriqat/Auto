# Payroll moves its helpers and three handler bodies into utils, unchanged

`convex/payroll.ts` holds payroll's money paths: salary and commission runs, advances and their recovery, and paying a run. It was 1,722 physical lines (2,045 formatted, its guardrail ceiling) against the 600-line limit.

[SCRUM-1112](https://autoflowdealer.atlassian.net/browse/SCRUM-1112), part of the oversize-file program on SCRUM-963. Precedent: PR #982 (`convex/expenses.ts`).

Decision. Eight modules in `convex/utils/payroll/` take the code:
- `payrollRunSources`, `advanceBalances`, `accrualGuards`, `payslipSettlement` and `selfBeneficiary` hold helpers that were plain functions in `payroll.ts`.
- `createRunHandler`, `approveRunHandler` and `recoverAdvanceHandler` hold the bodies of `createRun`, `approveRun` and `recoverAdvance`, whole: their auth call, try/catch and idempotency wrapper included.

`payroll.ts` keeps every registration with its validator. `createRun`, `approveRun` and `recoverAdvance` delegate as `handler: (ctx, args) => xHandler(ctx, args)`, the shape the permission, tenant and economic-command analyzers already follow (`scripts/convexDelegatedHandlers.ts`). Some code stays inline in `payroll.ts`:
- `payRun`, because its `checkPostingAllowed` import from the `accountingPeriods` door module is grandfathered for `payroll.ts` only;
- `recordAdvance`, because `convex/idempotencyEconomicCommands.test.ts` reads its fingerprint from that file;
- `setCompensation`, `cancelRun` and the queries.

Invariant. Payroll computes, refuses, reads, writes and posts exactly as before. Concretely:
- Every function keeps its name, kind, validators and returns, so no `api.payroll.*` caller changes.
- The helpers run on the caller's `ctx`, as Convex recommends for splitting mutation code. No `runQuery`, `runMutation`, `runAction` or scheduler call is added, and no read, write or posting call is added or reordered.
- `recoverAdvance` still re-reads the advance inside the transaction.

Role policy. Unchanged. The auth and permission calls move whole with their handler bodies. The permission matrix and the tenant-write findings are identical before and after the split.

Evidence.
- **Body identity.** 26 items are identical at 75f287ba8 and at the head, once whitespace is ignored: 14 helpers, 9 inline registrations, and 3 handler bodies with their validators. The only differences are `export` keywords, the delegation wrappers and imports.
- **Analyzers.** 79 analyzer tests give identical results and names before and after. They cover the permission matrix, idempotency scope, tenant writes and the economic-command census. Two local-body flags flip for `recoverAdvance`, which is now a one-line wrapper: `hasCommandIdentity` and `mintsAndPostsLocally`. The local `sink` flag also moves, from the three wrappers (`createRun`, `approveRun`, `recoverAdvance`) to their handler symbols. The gates read the transitive form and the direct imported handler instead, so their results, forward and reverse, do not change.
- **Mutation run.** Each mutant ran against 8 payroll test files and 3 analyzer test files, 278 tests in all:
  - inverting the recognized-amount refusal: caught (9 failed);
  - dropping the advance cap: caught (3 failed);
  - disabling the stranded-sale skip: caught (3 failed);
  - dropping the paid-line check in `isDealLineOwed`: not caught;
  - reversing the advance recovery order: not caught.

  Both survivors also survive at main 75f287ba8, so they are gaps in the existing tests, filed as SCRUM-1115. The mutation run alone does not prove these two paths unchanged; the body-identity check does.
- **Contract-skew.** 13 evidence entries for the payroll page were renewed append-only. 940 entries match on identity, with 0 stale.

Consequences.
- `payroll.ts` is 598 formatted lines, so a future addition there must go to a helper module.
- The analyzers follow delegation one level. The three moved handlers are that level, so their checks still apply. Helpers called from inside them were already one level down before this change.

Alternatives rejected.
- **Moving only the helpers.** That leaves `payroll.ts` near 960 lines.
- **Moving `payRun` too.** It would carry the `accountingPeriods` door import into `utils`, which the `no-door-import` guardrail refuses.
- **Re-export files.** The guardrails and the analyzers would read the wrong file.

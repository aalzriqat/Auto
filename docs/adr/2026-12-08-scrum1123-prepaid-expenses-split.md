# Prepaid expenses keeps every registration in prepaidExpenses.ts and moves the bodies to utils, unchanged

`convex/prepaidExpenses.ts` is the prepaid expense schedule door. It creates and cancels a schedule when its expense is paid or reversed, recognises one calendar month at a time, corrects a schedule (refund, write-off, term change, with a maker-checker approval for a non-owner write-off), and lists schedules for the accountant. It was 1,543 physical lines, 1,837 formatted lines (ceiling 1,849), against the 600-line limit. Base: `origin/main` 69b8685ce580b5a0f3edbd29880fed0b81762ff4, after PR #990.

[SCRUM-1123](https://autoflowdealer.atlassian.net/browse/SCRUM-1123), part of the oversize-file program on SCRUM-963. Precedents: PR #982 (`convex/expenses.ts`, delegated handlers) and PR #990 (`convex/commitments.ts`, plain helpers).

Decision. Every public and internal Convex function stays registered in `convex/prepaidExpenses.ts` under the same name, with the same `args` validator, so every `api` and `internal` path is unchanged. Handlers with a large body delegate in the form PR #982 used, `handler: async (ctx, args) => xHandler(ctx, args)`. The body moves whole into `convex/utils/prepaidExpenses/`:

| Module | Formatted lines | Holds |
| --- | --- | --- |
| `scheduleLifecycle` | 85 | `createPrepaidScheduleForExpense`, `cancelPrepaidScheduleForExpense` (called by `expenses.ts`) |
| `recognition` | 198 | `amortizeScheduleForMonth`, `catchUpPrepaidSchedule` |
| `correctionGuards` | 279 | the correction refusals, date rules and input validation shared by both correction paths |
| `applyScheduleCorrection` | 186 | the one place a correction is applied, for the direct path and for approval |
| `correctionHandlers` | 440 | the seven correction doors' handlers |
| `scheduleReads` | 220 | `retryAmortizationFailure`, `listOpenFailures`, `listSchedules` |

`convex/prepaidExpenses.ts` is 571 formatted lines (482 physical). It keeps what must stay a door: the registrations, the cron-facing `catchUpScheduleMutation` and `recordAmortizationFailure`, the manual-run pair (`listActiveForManualRun`, `runAmortizationNow`), and `redriveScheduleEvents`. The last one calls `drainEntries` and `reviveFailedEntry`, which live in the door `convex/accountingOutbox.ts`, and a util may not import a door. `runAmortizationNow` is a public action whose `runQuery` and `runMutation` edges the economic census reads in place. The ceiling entry for the file is removed.

Importers are repointed. There are no re-export files. The `toYearMonth` re-export is dropped and its one importer, `prepaidExpenses.test.ts`, reads `utils/expenseAmortization` directly. `expenses.ts` and `openingAllocatedPrepaids.test.ts` read `scheduleLifecycle` and `recognition`.

Invariant. Behaviour, validators, permissions, refusals and the order of reads and writes are unchanged. Concretely:
- Every moved declaration is identical to its text at 69b8685ce, with three kinds of difference: `export` on declarations that are now called across modules, the import lines, and the identifier `requireFeature` written as `requirePlanFeature` at the 10 plan-gate calls in the moved handlers (see below). A handler body moves as the body of an exported function `xHandler(ctx, args)` with typed parameters; the registration keeps its `args` validator.
- No `runQuery`, `runMutation`, `runAction` or scheduler call is added, and no `ctx.db` read or write is added, removed or reordered: base and head both have 20 `get`, 4 `insert`, 6 `patch` calls on `ctx.db`, 1 `runQuery`, 2 `runMutation`.
- The moved bodies call `requireFeature`, `auditLog` and `getOpenPeriodForDate`. The doors that defined them re-export a util function, so the moved modules import the same function from the util (`subscriptionFeatures.requirePlanFeature`, `financialAuditWriter.auditLog`, `postingPeriod.getOpenPeriodForDate`). `subscriptions.requireFeature` is a one-line call to `requirePlanFeature`, so the moved handlers call `requirePlanFeature` by its own name; that identifier is the only token that differs from the base bodies. Three grandfathered no-door-import entries disappear from the baseline (`prepaidExpenses.ts` to `accountingPeriods` and `financialAudit`, `expenses.ts` to `prepaidExpenses`). The two that remain, `accountingOutbox` and `subscriptions`, are still imported by `prepaidExpenses.ts`.
- Runtime import closure. `prepaidExpenses.ts` goes from 246 to 241 modules: five new util modules, and ten that were reached only through the `financialAudit` door and no longer are (the door itself and nine utils). `expenses.ts` no longer loads the `prepaidExpenses` door through its import of two helpers; it loads `scheduleLifecycle`. No cycle: the util modules import only utils, `accounting/workflowHooks` and generated types.

Role policy. Unchanged. No validator, auth call, permission or feature gate is added or removed; each delegated handler still authorizes itself first, and the permission matrix reads it through the delegation.

Evidence.
- **Body identity.** A TypeScript-compiler token comparison, comments included: 14 moved declarations and 10 moved handler bodies are identical to base (measured before the /simplify rename of the plan-gate identifier; after it, the handler bodies differ from base only in that identifier), and 17 declarations that stay (registrations, helpers) are identical apart from the delegated `handler` text. 31 of 31 base declarations are accounted for.
- **Analyzers, base against head.** Permission matrix: 870 of 870 guards identical. Tenant write guard: 0 findings at both. Economic census: all 6,270 base symbols reach exactly the same set of callees, the forward and reverse censuses are identical at 194 entrypoints, and the only structural change is 10 new `xHandler` symbols and the `retryAmortizationFailure` sink moving to its handler. Controls: a removed `requireTenantAuth` in a moved handler turns `listCorrections` from `VIEW_FINANCE` to `none`; an unguarded `ctx.db.patch(args.scheduleId)` in a moved handler is reported by the tenant guard; an `accountingEvents` insert in a moved handler adds a sink and puts `rejectCorrectionRequest` into the forward census.
- **Tests on exports.** 39 prepaid, opening-prepaid, expense and report test files ran on a `git archive` export of the head: 94 suites, 575 tests, 0 failures.
- **Mutation.** Three money mutants, each applied to the moved text at head and to the same text in `prepaidExpenses.ts` at base, run against six test files (139 tests). The green control passes 139 of 139 on both trees. The moved text is covered exactly as the base was:

  | Mutant | Head failures | Base failures |
  | --- | --- | --- |
  | `Math.floor` to `Math.ceil` in the monthly fair share (`recognition.ts`) | 7 | 7, same tests |
  | refund hook books `writeOffMinor` instead of `refundMinor` (`applyScheduleCorrection.ts`) | 10 | 10, same tests |
  | `>=` to `>` in the FULLY_AMORTIZED status test (`recognition.ts`) | 5 | 5, same tests |

  Each mutated file was restored from its git blob and the blob hash was checked.
- **Full `scripts/` and `test-utils/` sets.** Both ran on `git archive` exports, base 69b8685ce and head, one after the other: 245 files, 8,614 tests each. Base and head both fail 113 tests in the same 15 files, with the same count per file, and none is a pin, census, permission, guard or contract-skew-baseline test. They are this PC's local-only failures: Windows shebang parsing, git and symlink behaviour inside an export, and release-script environment tests. Zero tests fail only at head. The pin suites (`protectedSourcePins`, the economic census, permission matrix, tenant write guard, supplier navigation pins, `pilotConfigParity`, the invariant catalog) all pass at head.
- **Contract skew.** 25 entries whose door file changed (`prepaidExpenses.ts` split, `expenses.ts` one import line) were renewed append-only with the new evidence-blobs pair. 940 entries match on identity, 0 stale.

Consequences.
- A new correction door, a new correction rule or a new recognition rule goes in the matching util module, and its registration goes in `prepaidExpenses.ts`. `prepaidExpenses.ts` has 29 lines of room before the limit.
- A reader looking for "what books a prepaid refund" starts at `correctSchedule` in `prepaidExpenses.ts`, then `correctionHandlers.ts`, then `applyScheduleCorrection.ts`.
- Mocking an import such as `./prepaidExpenses` in a test no longer intercepts the moved functions. No current test does.

Alternatives rejected.
- **Moving `redriveScheduleEvents` as well.** It needs `drainEntries` and `reviveFailedEntry` from the `accountingOutbox` door. Moving it would mean copying those or editing `accountingOutbox.ts`, which this ticket does not touch.
- **Re-exports from `prepaidExpenses.ts`.** They cost lines the file does not have, and the analyzers and guardrails would read the wrong file.
- **Aliasing `requirePlanFeature as requireFeature`.** It kept the bodies byte-verbatim, but it gave one gate two names across the door and its modules, and `subscriptions.ts` exports a different function called `requireFeature`. /simplify review chose the plain name.

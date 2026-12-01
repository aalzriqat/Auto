# SCRUM-1076: take the custody issued on cancelled deal 6 back out of the cash box, dated 30 November 2026

Status: proposed (design packet, step 1). No production code is written by this record. Nothing in it has been run against any backend.

## Context

Owner ruling 2026-12-01: custody on cancelled deals never left the cash box. Finance application deal 6 (`qs7f92tjcf14vgvn4ed7yz97c58j6f6h`, status CANCELLED, `cancelledAt` 26 Nov 2026, no `finalizedSaleId`) still carries 468.500 JOD issued to its custodian:

| Row | Id | State read from the 2026-12-01 export |
| --- | --- | --- |
| custody | `r97cajd533772vtgna8m6nhj2x8jtx5k` | RECONCILED, `issuedMinor` 468500, returned/reimbursed 0, CANONICAL, no payable or write-off fields |
| ISSUED entry | `rd7ffpajp2tjj54q41stff7q618jt1y3` | amount 468500, CASH, `occurredAt` 19 Nov; the only entry on the custody |
| fee | `rh720jw6vdfr9628ype6cadm118jvyst` | FINANCE_COMPANY_FEE, actual 468500, `custodyPosted` v1, reconciled, not voided. The deal's other fee `rh7dakxst8drf5rc415nf3z8bd8jg4vf` is already voided and has no custody |
| issue event / journal | `jd71ybm4bp2nh06547a5asggsn8jtf2e` / JE-DPVS8JTXXP | POSTED, accounting date 19 Nov; Dr 1250 468.500, Cr 1100 468.500 |
| fee event / journal | `jd74j4gg0e64x5n3p37fepsb7h8jt5wc` / JE-P8KD8JVC9C | POSTED, accounting date 19 Nov; Dr 6860 468.500 (vehicle dimension), Cr 1250 468.500 |

No accounting event has the custody row as its source. Every fact above was re-read from the export files, and the code facts were re-checked against `origin/main` at `dc35c9ab9`; the stated facts all held. Not checked (no export): outbox rows of the three sources. The coordinator read production ccountingPeriods on 2026-12-01: exactly two rows, October (1790812800000 to 1793491199999) CLOSED and November (1793491200000 to 1796083199999) OPEN, no December row; deal 6 has no cashNoCostCloseout and no inalizedSaleId.

Wanted end state, dated 30 Nov 2026 by owner approval and applied in December: fee voided first (Dr 1250 / Cr 6860 468.500), then the issuance reversed (Dr 1100 / Cr 1250 468.500). Custody stays RECONCILED with `issuedMinor` 0, gets one REVERSAL entry that names the ISSUED entry, and nothing else changes. The product doors refuse this row: custody must be OPEN (`custodyMovement.ts:137-141`), reopen is pilot-disabled (`rt11DoorContainment.ts:14`), and a fee void refuses a closed custody (`feeCustody.ts:75-78`).

## 1. Precedent, its invariant, what is dropped

Precedent: SCRUM-987 (`convex/scrum987CancelledDealReversal.ts`, `utils/scrum987Targets.ts`, `scrum987Inspection.ts`, `scrum987LedgerProof.ts`; PRs 882, 888). SCRUM-989 has **not** removed it: the module, its four test files, `test-utils/scrum987Fixture.ts` and `scrum987WrappedHarness.ts`, the ADR of 24 Nov and the `api.d.ts` entries are all on `origin/main`, and the tenant-write pin (637/431/15/191) still counts `applyScrum987`. Nothing has to be rebuilt from nothing; one thing must be built new (below).

Causal invariant of the precedent, which is why it is safe: every effect goes through the same system paths the app uses (a fee void reverses its posting, a custody reversal reverses the issuance event), so the engine, aggregates and snapshots stay true. The fee goes first, so the custody position never goes negative and no payable reclassification is posted. A read-only planner proves every pinned fact before any write, a mixed or partial state refuses, the books are read back after writing and a mismatch throws (a Convex mutation that throws commits nothing), `rehearse` does every write and rolls back, and the economics and the custody sign-off are compared byte for byte before and after.

Dropped as incidental: the three pinned deals and D-000021, the 2026-11-23/24 reason strings, the rule that "now" must be in 2026-11 (`SCRUM987_EXPECTED_UTC_MONTH`, which would refuse in December), "dated now" for both reversals, and the `finalized` flag (deal 6 was never finalized).

Built new: dating. `syncCustodyFeePosting` takes `Date.now()` itself for its reversal (`custodyPosting.ts:183,195`), so the 987 void cannot be dated. The `target === null` branch of that function (lines 177-208) is short: link proof, `hookCustodyFeeReversed(... reversalDate)`, clear `custodyPosted`, `syncCustodyPayable`. The dated batch passes the pinned date through a new optional parameter of that function (see Accepted changes, M4); nothing is copied. The entry reversal already accepts a date (`hookCustodyCashReversed.reversalDate`).

## 2. Invariant

A custody issuance on a cancelled application that the owner ruled never left cash is undone by exactly one fee void and one issuance reversal, pinned to named row ids, journal numbers and amounts, both journals dated 2026-11-30 in an OPEN period, idempotent, refused when any pinned fact differs, and it changes no other row or figure.

## 3. Impact map

1. **Writers.** One internal mutation, run by an operator with the deployment admin key. It writes: the fee's void fields and `custodyPosted` cleared; one REVERSAL row in `financeDealCustodyEntries`; custody totals (`issuedMinor` 0) through `recomputeCustodyTotals`; two JOURNAL_REVERSAL events and journals through the engine; one audit row. No public function is added.
2. **Readers.** Deal cockpit, custody card, execution-fee display and settlement-input summaries read the fee and custody rows; the P&L, trial balance, cash-flow statement (SCRUM-1045), account snapshots and bank aggregates read journals and snapshots. All keep their existing readers; none is edited.
3. **Historical data.** The original events and journals become REVERSED and stay; nothing is edited or deleted. Closed periods are untouched (the 19 Nov originals sit in November too). Other deals and the other fee of deal 6 are not touched.
4. **State transitions.** Fee: live to voided. Custody entry log: [ISSUED] to [ISSUED, REVERSAL]. Custody status stays RECONCILED (the sign-off fields are compared before and after). Application stays CANCELLED and its economics are compared byte for byte.
5. **Reversal.** This change is the reversal. Undo of the correction is not defined: the custody layer refuses to reverse a REVERSAL (`custodyLedger.ts:33-35`), and no door of ours reverses the two journal reversals. A mistake in the correction needs a new owner ruling and a new pinned change. Whether the generic `reverseAccountingEvent` refuses a JOURNAL_REVERSAL event was not verified (no refusal found in `reversals.ts`); the correction is not exposed to it, but step 2 adds a test that records what happens.
6. **Idempotency.** State-derived, as in 987: ORIGINAL runs, APPLIED returns "already applied" without writing, partial or mixed refuses. The two reversals also carry fixed engine keys (`custody_fee_reversal_<feeId>_v1`, `custody_entry_reversal_<reversalEntryId>`), and a second `ISSUED` reversal is refused by `assertReversalAllowed` (by_reverses index). One transaction, so no partial commit.
7. **Authorization.** `internalMutation` and `internalQuery` only, wrapped builder from `./functions` for the write door. The actor is passed explicitly and re-proven by the 987 `requireActor` (active member, not disabled, not impersonation, live role with the permissions of the bypassed handlers, owner bypass, passes `assertMayUndoReconciliation` and `assertMayPostCustody`, is not the custodian). The custodian is `kd7zsfs5...`; the row's creator and reconciler is the owner `kd7v4m3c...`, so the owner may be the actor. The ADR role policy of 987 applies unchanged: no role gains a permission.
8. **Tenant isolation.** The organization is pinned in code (`pd7pw6zrrz9q9ke4sdv6xtw6tn8g8v5n`); every pinned row must belong to it or the run refuses; ids are normalized per table so a mistyped id matches nothing.
9. **Ledger impact.** Journal 1 (fee void, dated 2026-11-30): Dr 1250 468.500 / Cr 6860 468.500, vehicle dimension copied from the original line. Journal 2 (issuance reversal, dated 2026-11-30): Dr 1100 468.500 / Cr 1250 468.500. Net: 1250 0, 6860 -468.500, 1100 +468.500, all in November; as of 30 Nov cash is up 468.500 and November expense is down 468.500. Both journals balance by construction (inverted copy of a balanced journal; the engine runs `validateBalance`).
10. **Audit trail.** One `writeAuditLog` row (`SCRUM-1076_CANCELLED_DEAL_REVERSAL`) with before = ids and amount, after = reversal entry id and reason; the void carries `voidedBy`, `voidReason`, the reversal events carry `createdBy`, `occurredAt` (the real day, December) and the reason; the custody REVERSAL carries `recordedBy`, `recordedAt` (December) and `occurredAt` set to 30 Nov so the card date matches the ledger.
11. **UI consistency.** After: the deal cockpit shows the fee as removed and custody issued 0.000 with the ISSUED and REVERSAL entries listed; the custody card shows RECONCILED with 0 issued; P&L and trial balance agree with the journal (same source); the cash-flow statement shows the reversal as a reversal item dated 30 Nov. Whether SCRUM-988 (execution-fee display on cancelled deals) is merged and what each screen renders is not verified here; step 2 checks it on seeded data, not on production. Screens are not changed, so no EN/AR screenshots are needed unless a render differs.
12. **E2E.** Convex-test through the real handlers and the production trigger wrapper (the 987 fixture seeds the real doors). Plus one scenario record per money invariant in `regression/scenarios/money/` (owner standard 2026-10-07 item 3) and the SCRUM-486 matrix row if the matrix lists custody reversals (to check in step 2). The Playwright rehearsal does not exercise custody (see 4c).
13. **Release/runtime.** Merge posts nothing. Backend release is manual (a deploy to the PC), then operator runs: `plan`, `rehearse`, owner reads both, `apply`, ledger read-back. Never during a release in flight. All outside this change.

## 4. Open design points

**(a) Accounting date 30 Nov 2026.**
- Date value: `Date.UTC(2026, 10, 30)` (00:00 UTC, the engine's convention: 19 Nov originals are stored at midnight UTC, shown as 03:00 local). November's period ends 2026-11-30 23:59:59.999 (see the fixture), so the date is inside it.
- Is November open in production? **Unknown.** No export holds `accountingPeriods`. Periods are closed only by the manual owner mutation `accountingPeriods.close` (no cron touches them; checked `crons.ts`). The one December-posted journal in the export (JE-WZ1H8K692B, posted 00:28 local = still 30 Nov UTC) proves nothing about December. Decision: the planner reports the period status for the date, and apply refuses unless `getOpenPeriodForDate(2026-11-30)` is OPEN.
- Back-dating: `reverseAccountingEvent` accepts any date, checks it with `assertPostingAllowed` (period must be OPEN, not CLOSED, LOCKED or FUTURE) and writes the journal, its lines and the snapshot increments at that date (`reversals.ts:301-416`). No rule forbids a reversal dated after the original and before today. If the period is not open, `reverseEventIfPosted` does not fail: it returns DEFERRED and queues the reversal in the outbox (`reversal.ts:124-147`). That is exactly the 987 F1 trap, so the pre-write check and the post-write read-back (journal POSTED, `accountingDate` equal to the pin) both stay.
- Month guard: SCRUM-987's `expectedUtcMonth` compares the month of *now* and would refuse. For the dated batch it is replaced by: accounting date pinned in the batch; `now >= accountingDate`; the month of *now* is 2026-11 or 2026-12 (fails closed later than that, so a forgotten run in January cannot post into an unknown state); the date's period OPEN. "Accounting date in November, applied in December" is therefore a property of the batch (date pinned) plus the read-back (each reversal event and journal has `accountingDate` = pin and a `periodId` equal to the November period), not of the clock.
- If the owner closes November first, the correction needs a new ruling (reopen, or date into December); the code does not fall back to December silently.

**(b) New module, extend 987, or the 1019 door.** Recommendation: **extend 987 with a third batch `deal6`** (not a new module, not 1019).
- 1019's door posts new journals through a new event type with fixed lines. It would not void the fee, not add the REVERSAL entry, not lower `issuedMinor`, and the cockpit would still show 468.500 issued and a live fee. Wrong end state. (PRs 934/935/948 are on main; checked their shape.)
- A new sibling module would copy or import 987's planner and proof and still have to be deleted with it by SCRUM-989.
- Extending 987 keeps the pinned target list, planner, rehearse, read-back, actor proof, fixture and tests. Changes: a `deal6` batch (one target, reason `SCRUM-1076 owner ruling 2026-12-01 (accounting date 2026-11-30)`, `accountingDateMs`, allowed months); `CorrectionTarget` gains optional pins (`dealNumber`, fee and issue event ids, fee and issue journal numbers); the planner's month guard and the dated void branch apply only when the batch carries `accountingDateMs`; the applied-state proof additionally compares accounting dates for a dated batch. `slice1` and `d21` take the unchanged code path, and their existing tests stay as the proof of that. `confirm` becomes a union with `"SCRUM-1076"`, required to match the batch. The 987 files are near the file-size ratchet (the header says they were split for it); the dated branch goes in a new small util file.
- Plan output for the owner: per target the pinned ids, the state, both journals the run would post (accounts, debit, credit, date), the period status, balances 1100/1250/6860 now and after, and the problems list.
- Refusal when anything differs: every pinned id and amount (existing 987 checks), plus journal numbers, event ids and deal number, plus the absence of any prior REVERSAL or reversal event (existing "log is exactly [ISSUED]" and "events are exactly one" checks).
- Cost of this choice: 987 stays on main longer, and SCRUM-989 must delete the `deal6` batch after the run and revert the pin again.

**(c) Trusted accounting rehearsal.** `trusted-accounting-rehearsal.yml` runs on `workflow_run` of a same-repo PR and on `repository_dispatch` of a release from main. The path gate (`accountingRehearsalPathGate.mjs`) skips only `app/`, `components/`, `docs/` and a few frontend prefixes, so this step's docs-only commit skips it, and a `convex/` change runs it. Neither the harness scripts (`accountingRehearsalCases.mjs`, the unwind, opening, cleanup and preview rehearsals) nor the Playwright specs mention custody, `financeDealFees` fee voids or the 987 functions (grep: no matches in the unwind rehearsal; the only custody specs are visual ones). The change adds internal functions and a batch and alters no public behavior, so it asserts nothing the harness checks. No harness-first PR is needed on this evidence. Not verified: the content of `accountingRehearsalCases.mjs` line by line, and whether the staged-backend step lists function names; both are read in step 2 before the first push.

**(d) Registrations.** For the pure-internal 987 and 1019 modules the footprint was: `convex/_generated/api.d.ts` (only for a new module file; extending 987 adds no module, so likely no change, to confirm with codegen), `scripts/tenantWriteGuard.test.ts` pin (the extension adds no mutation, so no count change expected; a new `applyScrum1076` would be +1 skippedNoOrgId: 637/431/15/191 to 638/431/15/192), scenario records, tests, the ADR. No pilot-door census, economic command census or contract-skew entry was touched by 987 or 1019 (neither mentions them; client-side files are not touched). `errors.ts` authorization hashes only moved when 1019 added `AppErrorCode` values; this change adds none. Step 2 runs, before any push: root tsc, `convex` typecheck, guardrails, `scripts/tenantWriteGuard.test.ts`, `test-utils/pilotConfigParity.test.ts`, the contract-skew `--check-evidence`, and the file-size ratchet, and reports what fails. Not run now.

## 5. Financial attack checklist

| Check | Answer | Evidence |
| --- | --- | --- |
| Debit equals credit | yes | both journals are inverted copies of balanced journals; engine `validateBalance` (`reversals.ts:322-327`); read-back compares the exact mirrored shape (`reversedProblems`) |
| No fabricated value | yes | amounts come from the rows and are pinned (468500); the module takes no amount, account or date argument |
| Undefined is not 0 | to enforce | 987 uses `custody.returnedMinor !== 0`, `(payableTargetMinor ?? 0)` where absent is deliberately zero; the new pins use `!== undefined` checks for the optional journal and event ids so a missing row refuses |
| Retry posts nothing twice | yes | APPLIED state detected from rows and ledger; engine reversal key and by_reverses index; single transaction |
| Reversal of the reversal | refused | custody layer refuses; no door of ours; engine behavior on a JOURNAL_REVERSAL not verified (test in step 2) |
| Reports from the same truth | yes | P&L, trial balance, cash flow read journals/snapshots written by the engine; cockpit reads rows written in the same transaction; read-back checks both |
| Actor, time, reference recorded | yes | `voidedBy`, `recordedBy`, event `createdBy`, `occurredAt`, reason with ticket and ruling date, audit row |
| Permission backend-first | yes | internal functions only, actor re-proven in the backend, no client call, no public mutation |
| Snapshots and bank aggregates | to prove | cash (1100) has no bank dimension; a test compares account snapshots to journal sums and bank aggregates before and after |

## 6. Five plausible ways this fix could be wrong

1. **The period is not OPEN when it runs.** The reversal is DEFERRED to the outbox, the fee row says voided, and the ledger still holds the cost. Defense: pre-write period check, post-write read-back of POSTED and `accountingDate`, rehearse first.
2. **The dated branch drifts from the product void.** An inlined copy of `syncCustodyFeePosting` could skip a step (payable sync, link proof, version proof). Defense: step 2 runs the product void on one seeded deal and the dated branch on another and compares every row except dates and ids.
3. **The dating lands in the wrong day or period.** UTC versus Jordan local time (the engine stores midnight UTC, local shows 03:00); a local-midnight date would be 29 Nov 21:00 UTC. Defense: constant `Date.UTC(2026,10,30)` asserted against the journal's `accountingDate` and the November period id.
4. **A pinned fact is stale by apply time.** Someone adds an outbox row, a second fee, a custody entry, or the deal is reopened between the export and the run. Defense: every check is re-read inside the run; refusal writes nothing. The outbox rows of the three sources were not in the export and are checked only by the planner at run time.
5. **Change to shared 987 code alters the already-run batches' behavior or a pinned guard.** `slice1` and `d21` must keep the exact path and a second run of them must still say "already applied". Defense: existing 987 tests stay unchanged and green, plus a test that a `deal6` run does not satisfy the `d21` applied-state proof, as slice 2 did for slice 1.

## 7. Test plan (failing first) and files

Failing-first, through the wrapped doors on the 987 fixture (seed deal 6 through the real handlers: ISSUED 468500, fee 468500, reconcile, cancel):

1. plan reports ORIGINAL, both journals with date 2026-11-30, the period, balances now/after.
2. apply (December clock): fee void journal and issuance reversal journal exist, both `accountingDate` 2026-11-30 and in the November period; 1250 net 0, 6860 -468500, 1100 +468500 as of 30 Nov; custody RECONCILED, `issuedMinor` 0, one REVERSAL naming the ISSUED entry with `occurredAt` 30 Nov; application document and sign-off unchanged.
3. second apply returns "already applied" and writes nothing (row counts, journal count).
4. rehearse rolls back everything.
5. refusals, each leaving the database identical: November period CLOSED; no period; clock before 30 Nov or after December; wrong journal number, event id, deal number, amount, status, org; custody not RECONCILED; extra entry; second live fee; pending outbox row; actor is the custodian, limited role, impersonation, other org; partial state.
6. `slice1` and `d21` unchanged behavior (existing suites untouched and green); a `deal6` run does not satisfy their applied-state proof and the reverse.
7. product-path equivalence of the dated fee void (risk 2).
8. snapshots equal journal sums, trial balance 0, bank aggregates unchanged; generic reversal of the resulting JOURNAL_REVERSAL events recorded (refused or not).
9. scenario records under `regression/scenarios/money/` for 2, 3 and the closed-period refusal.

Files expected to touch: `convex/scrum987CancelledDealReversal.ts`, `convex/utils/scrum987Targets.ts`, `convex/utils/scrum987Inspection.ts`, a new small `convex/utils/scrum987DatedBatch.ts` (void branch, month guard), `test-utils/scrum987Fixture.ts`, new `convex/scrum1076Deal6Correction.test.ts` and refusals test, `regression/scenarios/money/*.scenario.json`, `scripts/tenantWriteGuard.test.ts` only if a function is added, `convex/_generated/api.d.ts` only if codegen says so, and this ADR. Not touched: any screen, `errors.ts`, the engine, the product doors, the workflows.

## Sources and limits

Checked: Convex docs on internal functions (callable only by other functions, run by an operator through the dashboard or `convex run`) and mutations (all writes commit together; a throw commits none), https://docs.convex.dev/functions/internal-functions and https://docs.convex.dev/functions/mutation-functions. Accounting practice (reverse a posted entry with a dated counter-entry in an open period, never edit the original) was applied from the repository's own ledger rules and general practice; the one external page I tried (accountingtools.com) returned 404, so no external accounting source was read. Documentation supports the design; the tests above prove it.

Not verified: production period status, outbox rows of the three sources, the behavior of every screen after the change, the tooling suites listed in 4d, and the full text of the rehearsal case file.

## Accepted changes after the design attack (2026-12-01)

One reviewer attack on the packet found nothing CRITICAL or HIGH. The coordinator validated and accepted the following; they override earlier text where they differ.

**M1, the write set is an allow-list.** One apply may change only these tables, and a test snapshots every table before and after and fails on any other difference: `financeDealFees` (the one fee: void fields, `custodyPosted` cleared, `updatedAt`); `financeDealCustody` (`issuedMinor`, `updatedAt` and the fields `recomputeCustodyTotals` derives; status and sign-off fields equal); `financeDealCustodyEntries` (+1 REVERSAL); `accountingEvents` (+2 JOURNAL_REVERSAL, the 2 originals PENDING/POSTED to REVERSED with `reversedByEventId`); `journalEntries` (+2, the 2 originals REVERSED with `reversedByJournalEntryId`); `journalLines` (+4); `accountBalanceSnapshots` (increments for 1100, 1250, 6860 in the November period, `reversals.ts:409-416`); the journal report-eligibility rows written by the `reportPosted` trigger (`utils/journalReportEligibility.ts:32-43`) if the trigger fires for these journals; `financialAuditLog` (REVERSE_EVENT rows, `reversals.ts:420-445`); `adminAuditLog` (+1); and the aggregate and bank-aggregate tables that the production triggers maintain (named by the test after it measures which actually change). `cashCloseoutTriggers.ts` invalidates `cashNoCostCloseout` when it exists, so the planner reports its presence and **refuses if present** (it is absent on deal 6). The test compares against a measured, listed set; an unlisted table that changes fails it.

**M2, fixture.** Deal 6's issuance and fee are seeded on 19 Nov with November OPEN and October CLOSED. Assertions are deltas: overall net of 1100, 1250 and 6860 is 0 change from the pre-correction books to the corrected books for the originals-plus-reversals pair (cash back, expense gone), October lines and snapshots byte-identical, November lines gain exactly the two reversals.

**M3, DEFERRED path.** A test forces the write path past the planner with November CLOSED, and with no period, and shows the read-back throws and the database is identical (`accounting/workflow/reversal.ts:136-147`).

**M4, one fee-void path.** `syncCustodyFeePosting` gains an optional fifth parameter, the reversal date. When omitted the function computes exactly what it did (`Date.now()`), so `slice1` and `d21` keep identical behavior; this is preferred to a copy because a copy can drift from the product. A test runs the undated 987 path on one deal-6 fixture and the dated path on an identical one and compares every row except dates and ids.

**M5, period pin.** Fiscal year 2026, period 11, start 1793491200000, end 1796083199999. The run refuses if the date is covered by more than one period or any pin differs. The plan prints the boundaries and status. The read-back checks `accountingDate` on both events, both journals and all four lines, the period id, and the custody REVERSAL entry's `occurredAt`.

**M6, actor.** The dated batch needs the actor to be the pinned owner user id `kd7v4m3cethfff28gkt49rccq58g98nt` (the user who created and reconciled the custody; not the custodian `kd7zsfs5s9ccysz0dscnp2kyfh8g8zce`) and to hold `MANAGE_FINANCE`, on top of the 987 proof.

**M7, more pins.** `custodyPosted.version` 1; originals POSTED, accounting date 19 Nov (1795046400000), in the November period; currency JOD; no bank account on the cash line; deal number 6; the two event ids and the two journal numbers. A reversal dated before its original is refused.

**M8.** The 987 signatures and tests are unchanged; the dated policy is an optional argument. The existing 987 suites run without edits.

**L1.** The plan reports the engine-side refusals it can predict (active correction on the source, organization active) before READY. **L2.** Reversal of a custody REVERSAL is refused by the custody layer only (`custodyLedger.ts:33-35`); the generic door `accountingLedger.reverse` is internal and needs MANAGE_FINANCE. A test records what it does with a JOURNAL_REVERSAL event. **L6.** A `confirm` that does not match the batch is refused.

**Known effects (disclosed, not fixed).** L3: daily positions from 19 to 29 Nov still show the cash out; only from 30 Nov does cash read as returned, because the owner chose 30 Nov. L4: the reversal events, journals and the custody REVERSAL row carry December creation and posting times; only `accountingDate` (and the custody entry's `occurredAt`) is 30 Nov.

**Trigger firing.** The apply tests run through the registered wrapped harness (`makeFunctionReference` to an `internalMutation` from `convex/functions`), the production builder. Whether `t.run` fires the production triggers is checked by a test that compares the eligibility rows written by both paths and is stated in the evidence.
## Implementation record (2026-12-01)

- M4 chosen: an OPTIONAL fifth parameter `reversalDate` on `syncCustodyFeePosting` (default `Date.now()`, so every existing caller is byte-identical). It dates the fee reversal and the payable sync it drives; `updatedAt` stays real time. The `slice1` and `d21` 987 suites pass unedited, and a test builds the same deal twice and shows the dated path equals the undated 987 path row for row when the clock is the accounting date (only the audit label differs).
- Order of the actor checks: pinned-owner id first (no read), then the 987 `requireActor`, then MANAGE_FINANCE.
- The period is resolved (one, pinned) before the targets are read, but its STATUS is only demanded when there is work to do, so a second run on a later-closed November still answers `alreadyApplied`.
- L2, OBSERVED (not assumed): `reverseAccountingEvent` on the correction's `JOURNAL_REVERSAL` event is NOT refused by the generic engine; it re-posts the original cash and cost. Only the custody layer refuses a reversal of the REVERSAL entry. The generic door is internal and needs MANAGE_FINANCE; a test records this so a change in either direction is noticed.
- `planScrum987` for batch `deal6` returns the owner-readable report (`describeDatedPlan`): pinned ids, both journals (account code, debit/credit, date), period and status, balances of 1100, 1250 and 6860 before and after (`null` when an account has more than 8000 lines, never a guess), and every refusal as a line of `problems`.
- `t.run` and the wrapped production builder both fire the production triggers in convex-test: the eight journal lines are `reportPosted` on both paths (tested). Apply tests still run through the wrapped harness.
- `accountingRehearsalCases.mjs` was searched for custody, 987, 1076, internal function calls, fee/void, reversal and period words and the matches read in context: it reaches `syncCustodyFeePosting` only through the public fee doors with no date argument, and never calls the 987 doors. No rehearsal assertion changes. It was not read all 4708 lines.

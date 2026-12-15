# SCRUM-1057: unrestricted manual journal, available as soon as it is released

Status: design v2.1, 2026-11-30, accepted for implementation after a design attack by one reviewer seat (eleven findings; disposal at the end). No code existed when it was attacked. Facts were read on `origin/main` c99d98511; nothing was run against any backend. The owner answered both open points on 2026-11-30 (D6 changed, D7 confirmed); v2.1 records them. The D6 change removes a refusal and was not re-attacked; the final seats review it.

## Context

Manual journals exist (`convex/financialAudit.ts`: `createManualJournal`, `approveManualJournal`, `rejectManualJournal`, `listPendingManualJournals`) and are switched off for the pilot by `MANUAL_JOURNALS_PILOT_DISABLED` (`convex/utils/pilotSwitches.ts`), under owner ruling SCRUM-760 c22474 item 1 and SCRUM-795 c22479 Q1.

Because they were off, two opening-balance corrections each needed a purpose-built two-person door (SCRUM-997, SCRUM-1054). On 2026-11-30 the owner ruled (chat, verbatim, recorded in SCRUM-1057 and SCRUM-760 c26396):

> القيد اليدوي ولكن الغير المقيّد يكون بعد إقفال الشهر وإجعل session جديدة تبدأ العمل عليه الأن

Asked what "after closing the month" means (offered: release only after November is closed, and no manual journal dated before 2026-12-01), he answered the same day (chat, verbatim):

> no we can open it today before end of month if its ready in production

Asked whether one person or two posts, offered "two people, as the code does today", he answered: "accepted".

Applied meaning: the manual journal is available, with no refusal of accounts, as soon as it is ready in production; it does not wait for November to close and has no date floor. He was offered a version that refuses sub-ledger-controlled accounts and chose the unrestricted one. This ruling replaces the pilot switch for manual journals only; every other narrowed-pilot exclusion stays.

Why flipping the switch is not enough:

1. `resolveManualJournalCurrency` (financialAudit.ts:180-220) refuses the bank control account and every account with `allowManualPosting` false: in the default chart, every balance-sheet account except 1900, plus sales and cost of sales.
2. A bank-control journal line with no physical bank, or on an entry with no currency, is rejected by the bank aggregate trigger (`convex/accounting/bankAggregateTriggers.ts:101-130`). `approveManualJournal` writes neither. One unattributed bank line would also null every bank's book balance (`bankBookBalances.ts:282-301`).
3. `approveManualJournal` inserts the journal entry and lines directly, with no `accountingEvents` row. The generic reversal's only handle is an event id (`reversals.ts:38-45,111-114`), no public door reverses a general journal, and the journal register has no reverse action. A posted manual journal cannot be undone today.
4. Reconciliation readers in `convex/accountingReports.ts` do not know the `manual` source. A manual line on 1230 or 1240 makes the comparison UNAVAILABLE; one after a supplier-payables cutoff makes it UNAVAILABLE; on 1200 or 1210 it is an unexplained difference that blocks every later close; on customer deposits, partner capital and drawings it is labelled as an opening-balance difference when the organization has opening history (`accountingReports.ts:1585-1600`, `2851-2866`), which is false.
5. `ManualJournalTab.tsx` pre-fills the entry date with today and caps it at today (SCRUM-798).
6. The manual-journal doors have no accounting-feature check and do not refuse support (impersonation) sessions.

## Invariant

A manual journal is a balanced, single-currency journal on any active accounts of the organization, prepared by one finance-authorised person with a stated reason and an accounting date they chose, and posted only after approval, into a period the posting engine accepts (OPEN or CLOSING), exactly once per draft. Once posted it is never edited or deleted; it is undone only by one mirrored journal, requested and approved through the manual-journal reversal door. Every reconciliation and the close checklist name the amount manual journals put on a control account, whether or not a difference remains, and judge only what is left after it: no reader throws, turns unavailable, mislabels or hides an amount because of a manual journal.

Exemption stated: a reversal mirrors lines onto accounts that were deactivated after the original posted.

Who writes: the four draft doors, `postAccountingEvent` (post), the reversal request/approve doors → `reverseAccountingEvent` (mirror). Who reads: see the impact map. Who may modify: nobody. Old rows: legacy posted manual journals (no event row; none expected in production, to be counted read-only before release) stay valid, are counted by readers as manual by their category, and cannot be reversed; legacy dateless drafts can only be rejected. On retry: draft key + fingerprint; one post per draft; one reversal per journal.

## Decision

### D1. No account refusals (owner-fixed)

The `allowManualPosting` refusal and the bank-control refusal leave the manual-journal path. An account must exist, belong to the organization and be active. `allowManualPosting` stays on the chart; it still decides which accounts the opening-suspense classification door accepts (`openingSuspenseClassification.ts:87`, unchanged) and it drives a warning on the manual-journal screen. `chartOfAccounts.update` keeps its bank-control refusal unchanged (out of scope; the flag no longer gates manual journals).

Known consequence, recorded for the owner: the SCRUM-961/1054 suspense classification door refuses for good once any other line touches 1900 or the target account (`openingSuspenseClassification.ts:68-83`). A manual journal on those accounts closes that door. The screen warning says so.

### D2. Bank lines name their bank

A manual line gains optional `bankAccountId`. A line on the bank control account must name a bank that belongs to the organization, is active and not deleted, in the journal's currency (`requireActiveBankInCurrency`, the helper treasury transfers use); any other line must not name one. Checked at draft creation and again at approval. A bank line's currency counts as a currency restriction when the journal currency is resolved, so a foreign-currency bank can be journaled in its own currency. The bank id and each line's description join the idempotency fingerprint. This is the engine's rule for every bank posting, not a refusal of the account.

No other attribution is captured (customer, supplier, financier, vehicle); D5 handles those lines. Counterparty capture is follow-up work (SCRUM-818).

### D3. Posting goes through the posting engine

`approveManualJournal` posts one accounting event `MANUAL_JOURNAL_POSTED` through `postAccountingEvent` instead of inserting journal rows. Engine changes:

- `LineSpec` (`postingRules.ts:245-248`) gains a third shape, a line addressed by account id. The engine accepts that shape for this event type only and refuses it for every other. The resolution block (`postingEngine.ts:645-665`) proves the account belongs to the organization and is active.
- The bank attribution check (`postingEngine.ts:627`) keys on the resolved account's system key for account-id lines.
- `RuleResult.category` gains `MANUAL`.
- The event type joins the `EventType` union, `ALL_EVENT_TYPES`, both exhaustive per-event tables (classified as able to affect supplier payables and supplier receivables), `applyPostingRule`, `SOURCE_FAMILY_BY_EVENT_TYPE` in `journalDisplay.ts` (mapped to `MANUAL_JOURNAL`; the cash-flow report on PR 937 reads that table), the `JournalEvent_*` labels in English and Arabic, and the `requireEventPosting` ladder.
- The proof hook pins the whole envelope to a stored draft of that organization in `PENDING_APPROVAL`: source type `manual`, source id the draft id, event version 1, idempotency key derived from the draft id, accounting date equal to the draft's, currency equal to the resolved currency, lines (account, side, amount, bank, description) equal to the draft's in order, memo equal to the draft's, balanced, and actor not the preparer when D7 says two people (the hook's command type gains the actor). The outbox ingress refuses this event type: it is only ever posted synchronously by approval.
- Shape changes accepted: the journal number becomes the engine's `JE-` number instead of `MJ-`; each post writes the engine's `POST_EVENT` audit row beside `POST_MANUAL_JOURNAL`; `sourceId` is the draft id instead of the preparer's user id.

The reserve alternative (keep the direct insert, add an event row beside it) was judged weaker by the reviewer and by me: it keeps a second writer of journal rows (SCRUM-229).

### D4. Reversal is its own two-step door

`requestManualJournalReversal` (the journal's id; the door proves journal → event → draft itself, see "As built" below; reversal date, reason of 1 to 500 characters, idempotency key) stores a pending reversal request; `approveManualJournalReversal` posts the mirror; `dismissManualJournalReversal` drops a pending request. Requester and approver follow D7. The reversal date is not before the original's accounting date and passes the engine's period check.

`reverseAccountingEvent` gains an engine-level `requireManualJournalReversal` beside the other family refusals (`reversals.ts:214-222`): an event of type `MANUAL_JOURNAL_POSTED` is reversed only for a stored, pending, approved-now reversal request whose date and reason match, and never while any of its lines is matched to a bank statement line (the treasury rule, `treasuryTransfer.ts:122-124`). So `accountingLedger.reverse`, outbox reversal rows and any other internal caller cannot reverse a manual journal outside the door. The mirror copies each line's bank (`reversals.ts:398`), is category `REVERSAL`, and marks the original REVERSED; snapshots, report eligibility and the bank trigger already count REVERSED journals. Audit: `REQUEST_`, `APPROVE_` (`REVERSE_MANUAL_JOURNAL`) and `DISMISS_` rows.

As built in PR 1 (differences from the first draft of this section, each proven by a test and a killed mutant):

- The handle is the journal id, because that is what the journal register shows. The door refuses unless the journal is category `MANUAL` and POSTED, its event is `MANUAL_JOURNAL_POSTED`, POSTED, of this organization and points back at the journal, and the draft that produced it is of this organization and points at the same journal.
- A legacy manual journal (posted before D3, so it has no accounting event) cannot be reversed through this door; the refusal says so. Known limit: such a journal is corrected by a new opposite journal. PR 2 readers count legacy journals as manual (D5).
- The pilot switch is enforced in the engine as well as at the doors: `requireManualJournalPosting` and `requireManualJournalReversal` call `assertManualJournalsEnabled()`, so no internal caller can post or reverse a manual journal while the switch is on. PR 3 removes both calls together with the door calls.
- The engine guard authorizes only the idempotency key derived from the pending request's id, and only when exactly one pending request exists for the event, with the same date, reason and journal, and an actor who is not the requester.
- Replaying a request key returns the stored request when it is PENDING or APPROVED with the same content and the same person; a DISMISSED one is refused ("make a new request"), and the same key from another person or for another journal is refused.

### D5. One manual-amount contract for every reconciliation

One shared helper returns, per control account set, currency and cutoff: ledger balance, sub-ledger balance, `manualMinor`, and `residualMinor` = ledger − sub-ledger − manual.

- `manualMinor` sums the lines, dated at or before the reader's cutoff, of journals proven to be manual: the journal's event is `MANUAL_JOURNAL_POSTED`, or a `JOURNAL_REVERSAL` of one, or (legacy) the journal has category `MANUAL` and no event. A journal and its mirror net to zero when both fall on the same side of the cutoff. Provenance is the event type, never the free-text source type alone.
- Every ledger-versus-sub-ledger reader uses it: customer and financier receivables, vehicle inventory, prepaid, supplier payables, supplier receivables, employee advances and the other opening families, partner capital and drawings, customer deposits, commission payable.
- Labels and severity follow the residual only. The opening-difference label, the "timing" wording and today's blocker or warning apply when the residual is non-zero, exactly as today. A manual line no longer makes a reader UNAVAILABLE; a manual line after a supplier-payables cutoff is later activity the reader names, not unexplained activity, and is not counted into the at-cutoff manual amount.
- A named warning, with the amount in its text, is raised whenever manual movement on a control account in the period is non-zero, including when the difference is zero (a manual journal that offsets a real sub-ledger defect stays visible at close). The closer acknowledges it by its exact text.
- A PENDING draft on a control account keeps today's behaviour.

Accepted risk the ruling implies, written into the screen warning: a sub-ledger later re-books what a manual journal already booked (a manual inventory write-down, then the sale posts full cost; a manual debit to customer deposits, then the deposit is refunded). The named manual amount is the signal.

### D6. Availability: on when released, no month-close condition and no date floor (owner, 2026-11-30)

The owner's answer replaces the v2 state check below. There is no rule tied to November's close and no minimum accounting date. The only date rule is the posting engine's own: the accounting date (or reversal date) must fall in a period that is OPEN or CLOSING, so a journal dated in November posts while November is open and is refused once it is CLOSED or LOCKED. No new error code is needed.

Order of effect, so the screen and the server never disagree in a way that posts something:

- PR 3 removes the server refusal (`assertManualJournalsEnabled` is no longer called by the manual-journal doors). After that PR's backend release the doors work for a direct caller with the permission; the screen is still off.
- The shared constant `MANUAL_JOURNALS_PILOT_DISABLED` stays `true` only as the screen's gate until PR 4, which merges after that backend release (backend-first rule) and removes the gate. If the screen ever runs against an older backend, the server refuses with today's text; nothing posts.

**Deviation as built in PR 3 (decided in SCRUM-1057 c26480).** The pilot capability manifest binds the constant to the guarded doors, and it cannot describe a constant whose guard no longer exists. So PR 3 removes the constant `MANUAL_JOURNALS_PILOT_DISABLED` TOGETHER with the server refusal and the module `convex/utils/manualJournalContainment.ts`, instead of keeping it as the screen's gate until PR 4. The existing `ManualJournalTab` therefore works as the limited, pre-D8 screen from PR 3 on: the "turned off" notice is gone, New manual journal is enabled, and Approve is disabled only for the preparer's own draft or a draft with no accounting date. The backend-first rule still holds in the way that matters: the screen in PR 3 only calls doors that already exist, and a screen running against an older backend would meet today's refusal and nothing would post. Bank picker, reversal screen and the screen warnings (D8) stay in PR 4. `AppErrorCode.MANUAL_JOURNALS_DISABLED` and the `ServerError_MANUAL_JOURNALS_DISABLED` text stay mapped, marked retired, until after the release so that an old client still translates the code; the close-warning text that said manual journals are off has a new key (`ClosePeriodWarnOpeningSuspenseOpenManualJournal`, `OpeningBalanceSuspenseNoticeManualJournal`) and the old keys stay mapped until the release.
- No `manualJournalAvailability` query: with no state to report it would always answer true.

Superseded v2 text, kept for the record of what was attacked (F2):

Create, approve, and reversal request and approve refuse, with their own error code and English and Arabic text, unless the organization's period that contains 2026-11-30 is CLOSED or LOCKED and the accounting date (or reversal date) is at or after 2026-12-01T00:00Z. UTC, because the ledger calendar, periods and the bank trigger bucket by UTC. If November is reopened the doors refuse again until it is re-closed. The date and the rule live in one server module; single-organization assumption as the old switch recorded. Reject and dismiss stay available.

This makes availability independent of release timing: a backend release before November closes carries the doors but they refuse. The shared client/server constant `MANUAL_JOURNALS_PILOT_DISABLED` stops gating the server in the PR that introduces the state check and keeps the screen off until the screen PR, which replaces it with a public query `manualJournalAvailability` so the screen is truthful in any deploy order.

### D7. Two people (owner confirmed 2026-11-30)

The approver differs from the preparer, hardcoded, for posting and for reversal. All doors require MANAGE_FINANCE and the accounting plan feature, and refuse support (impersonation) sessions.

### D8. Reason, audit, screen

The memo is the reason and must be non-empty after trimming. Screen (last PR, after the backend release): no pre-filled date and no cap at today beyond the period check; a bank picker on bank lines; every active account listed; a warning, not a refusal, on accounts with `allowManualPosting` false; request, approve and dismiss a reversal; English and Arabic.

### D9. Records that change with the ruling

In the PR that changes the server's behaviour (state check replaces the switch): the scenario records bound to SCRUM-760#c22474 for manual journals are retired with the reason "superseded by SCRUM-1057" and replaced by records bound to this ruling's digest; the two opening-balance records under that ruling are re-bound; the two SCRUM-858#c23884 opening-journal manual-journal refusal records are retired (they only ever exercised the pilot switch; reversing the opening journal itself stays refused by the reversal door); the pilot capability manifest, parity test, door inventory and economic command classification describe the doors as state-gated; the deposit-OTHER tie test stops asserting that manual journals are off; the Playwright approve-refusal check, `assertApproveDoorRan.mjs` and the trusted-main seeding follow the new refusal. The close warning that says manual journals are off gets a new text under a new key while the old key stays mapped until the release. In the screen PR: the screen records, the manifest's UI gate and `ManualJournalTab.pilotOff.test.tsx`.

## Impact map

1. Writers: `financialAudit.createManualJournal`, `approveManualJournal`, `rejectManualJournal`; `postAccountingEvent`; the three reversal doors → `reverseAccountingEvent`; `accountingLedger.post` / `reverse` (internal) and outbox rows, refused for this event type by the hook and the reversal guard. Opening-balance doors in `accountingCutover.ts` share only the pure `validateManualJournalLines` and the audit action types; the bank check lives outside that function. Grep pass plus the reviewer's reading, not a call-graph tool: partial.
2. Readers: `accountingReports.ts` (trial balance, income statement, balance sheet; reconciliations at 741-800, 894-923, 940-960, 1315/1451-1538, 1585-1600, 1769-2069, 2111-2163, 2523-2720, 2851-2866/3036, 3086), `periodLifecycle.ts` and `accountingPeriods.close` (exact-text acknowledgement), `bankBookBalances.ts`, `journalDisplay.ts`, `financialAuditProjection.ts`, `openingSuspenseClassification.ts`, `ManualJournalTab.tsx`, `GeneralLedgerTab.tsx`, `ClosePeriodReviewDialog.tsx`, the cash-flow report on PR 937. No ledger reconciliation exists for cheques in hand, financier payables 2220 or salaries payable 2310 (reviewer's search): a manual line there is unreconciled and unnamed today and stays so; follow-up ticket. Cash drawer sums cash movements, not the ledger. Not read: payroll readers, fixed-asset register, `orgFinancialReset`.
3. Historical: counts owed read-only before release (posted manual journals, pending drafts).
4. Transitions: draft PENDING_APPROVAL → POSTED or REJECTED; reversal request PENDING → APPROVED or DISMISSED; journal POSTED → REVERSED. Close stays blocked while a draft is pending; a pending reversal request does not block close and lapses to a refusal if its date's period closes.
5. Reversal: D4.
6. Idempotency: draft key + fingerprint incl. bank; draft status guard + engine replay; reversal request key + the engine's already-reversed refusal.
7. Authorization: D7.
8. Tenant: draft, account, bank, event and request ids each proven to belong to the named organization.
9. Ledger: any account, balanced, single currency, integer minor units; category MANUAL; mirror REVERSAL.
10. Audit: draft create/post/reject and reversal request/approve/dismiss, with actor, time, ids, reason.
11. UI consistency: register and audit log show the same journal; reconciliations and close name the manual amount.
12. E2E: Playwright accounting spec (create → approve by a second user → register → reversal), in the screen PR.
13. Release: backend PRs in order below, one backend release at any time (the state check holds availability), then the screen PR. New optional fields and one new table only. Org reset registry gains the draft lines' bank reference and the new table. Mobile facade to be checked for these functions.

## Delivery

One PR in review at a time; nothing pushed until the month-end orchestrator frees the slot.

- PR 1 (doors and engine): D1, D2, D3, D4, D7 behind the unchanged pilot switch (tests mock it off, keeping the real module's other exports). No production behaviour changes.
- PR 2 (readers): D5.
- PR 3 (ruling takes effect on the server): D6 (server refusal removed), D9 server records.
- Backend release.
- PR 4 (screen): D8, D9 screen records.

## Test-plan rules (from the design attack)

Bank-line and trigger proofs go through the public mutations, not direct engine calls inside `t.run`. Switch mocks use `importOriginal` so no constant becomes undefined. Reader fixtures include an organization with opening history. Each pinned envelope field has a tampered internal post that must be refused. Close proofs go through `accountingPeriods.close`, not only the checklist builder. Double approve and double reverse are proven serially and say they rest on Convex mutations being serializable (not re-fetched from the documentation).

## Considered and rejected

- Flip the switch only; keep refusing sub-ledger-controlled accounts (the owner declined it); a per-organization setting (pilot switches are code constants by SCRUM-795 D6); require a counterparty on every control-account line (a restriction by another name); a release-timing condition plus a date floor (v1: a later unrelated backend release would have carried the feature live before November closed); downgrading a receivables difference from blocker to warning when a manual journal explains it without also naming manual movement at zero difference (v1: hides a manual offset of a real defect).

## Design attack disposal (Opus 5.5, effort high, read-only on c99d98511, no code existed)

| # | Sev | Finding | Disposal | Change |
| --- | --- | --- | --- | --- |
| F1 | HIGH | D5 missed deposits, partner capital, commission, inventory, prepaid; manual amounts get the opening-difference label | VALIDATED (functions exist at the cited lines; label logic per the reviewer's reading) | D5 rewritten as one contract for every reader |
| F2 | HIGH | Release-timing condition cannot hold; shared constant makes screen and server disagree | VALIDATED | v2: D6 server state check and availability query. v2.1: the owner removed the month-close condition, so the timing half no longer applies; the screen/server half is answered by removing the server refusal first and the screen gate only after that backend release |
| F3 | MEDIUM | Manual offset of a real defect invisible; post-cutoff payables rule wrong; provenance by free-text source | VALIDATED | D5 residual contract, named warning at zero difference, event-type provenance |
| F4 | MEDIUM | Reversal control undefined; internal reversal paths open; no statement-match guard | VALIDATED (treasury guard read at `treasuryTransfer.ts:122-124`) | D4 two-step door plus engine guard |
| F5 | MEDIUM | Hook under-specified; outbox could enqueue the event | VALIDATED (`postingHooks.ts` read) | D3 envelope pinning, outbox refusal |
| F6 | MEDIUM | Bank active state, fingerprint and currency missing | VALIDATED (fingerprint read at `financialAudit.ts:222-237`) | D2 |
| F7 | MEDIUM | No feature gate, no impersonation refusal | VALIDATED (grep of `financialAudit.ts`) | D7 |
| F8 | MEDIUM | Test plan false greens | ACCEPTED | Test-plan rules |
| F9 | LOW | D1 claim wrong; suspense classification door affected | VALIDATED (`openingSuspenseClassification.ts:87` read) | D1 corrected, consequence recorded |
| F10 | LOW | Shape changes: number prefix, audit rows, display table, labels, reset registry, warning key | ACCEPTED | D3, D9, impact map 13 |
| F11 | LOW | Sub-ledger re-books what a manual journal booked | ACCEPTED as a consequence of the ruling | D5, D8 warning |

## Evidence boundary

Read on `origin/main` c99d98511 by two read-only passes and the reviewer; file and line notes are in the session notes file `manual-journal-1057-fact-report.md`. I read `financialAudit.ts`, `pilotSwitches.ts`, `manualJournalContainment.ts`, `postingHooks.ts` and parts of `openingSuspenseClassification.ts` and `treasuryTransfer.ts` myself; the rest are those passes' reports. Production was not queried. Accounting-practice sources: two web searches gave general guidance on preparer and approver separation and on posting through sub-ledger documents; no authoritative text on control accounts was fetched, and the reviewer had no web access.

## Part 3a: the mark on lines, the manual amount on snapshot rows (2026-11-30 design, revised after attack; supersedes the lifetime-bound loader of part 2)

Invariant: a reader's manual amount is computed over exactly the rows and lines it sums for its ledger figure, so the two cannot disagree about which journals count, and no count of manual journals can make a reader unavailable.

- **R1, the mark.** Only the posting engine (a `MANUAL_JOURNAL_POSTED` event that passed its proof hook) and the reversal engine (the mirror of such an event, classified by the loaded original's event type) write `manualJournal: true` on a journal line. A payload can never carry it. The same writer adds the line's amounts to `manualDebitMinor` / `manualCreditMinor` on the balance-snapshot row it already increments, in the same mutation. A source-scan test pins these as the only write sites.
- **R2, readers.** Every reader, and the three helpers that used to excuse manual journals by journal id (supplier payables provenance, opening families, the later-activity probe of supplier receivables), decides from the mark on lines or the manual fields on rows it already holds. The load of manual journals (150 events, 300 legacy journals, 100 lines each) is gone from the reader path. The later-activity probe is one indexed read per sub-ledger account asking for a line without the mark.
- **R3, manual-only flag.** A snapshot row carries `manualOnly: true` while every increment came from a manual journal; any other increment clears it. The supplier-receivables class coverage counts evidence only from an unmarked line or a row that is not `manualOnly`, each one indexed read of one row. Rows that exist today have no flag and refuse as before. The SCRUM-869 r5 H2 protection therefore rests on the engine being the only marker and running the proof before the insert.
- **R4, close warning.** One indexed read for a marked line dated inside the period runs before the control sets are read, so an organization with no manual journal in the period pays one read and cannot be broken by the sets. A period with more marked control lines than `MANUAL_WARNING_LINE_LIMIT`, or control sets that cannot be read in full, gives one fixed warning, never silence.
- **R5, no backfill in 3a (circuit breaker, round 3).** Three rounds of review found a new defect in the backfill each time (a partial mark of one journal, a split between a journal and its mirror, then a page that cannot fit and a bank-control line that fires the bank aggregate trigger on every patch). It is removed from 3a rather than patched again. A manual journal posted before the mark existed has unmarked lines, so no reader nets it: it is a visible residual equal to its amount and can never hide another difference. A test pins that (receivables and each reader). **Release condition:** before 3a is released, the production count of legacy manual journals (category MANUAL with no event, or MANUAL_JOURNAL_POSTED written before the mark) must be 0; if it is not, the release holds. The count on 2026-11-30 was 0. **Follow-up, not in 3a:** a backfill needs the bank aggregate READY at the current generation, because patching a bank-control line fires `onBankLineChange`, and its cost measured with bank lines included (a 100-line journal cost about 2.5 times the model on the unbuilt-aggregate path); a mirror and its original are one unit.
- **Also in 3a.** A manual journal has at most 100 lines (create, approve, engine hook). A line's bank id, the reversal's `reversalOfEventId`, the reversal request's draft id and the "already reversed" comparison use the loaded row's own id, never the caller's spelling. Settling an already-posted draft refuses an organization whose purge has started.
- **The mirror's mark follows the original's lines, per line.** The reversal engine marks mirror line i, and adds it to the snapshot manual amount, only when original line i is marked (and the original's event is the manual type). Per line rather than all-or-nothing, because it keeps the invariant "a reader's manual amount is the sum of the marked lines it sums" exact even for a half-marked original; all-or-nothing would leave a marked leg unreversed in the manual amount. Reversing a legacy unmarked manual journal therefore marks nothing (it used to mark the mirror alone, which hid an unrelated 5,000 AR credit).
- **Readers that answer only as of now** (partner capital, supplier receivables, employee advances, supplier recoverables) refuse an earlier cutoff with `AS_OF_DATE_UNSUPPORTED`; a test pins that no manual amount is netted in that case.

## PR 4a: the approver can see pending reversal requests (2026-12-15)

Found while building PR 4: the reversal door returns the request id only to the requester, `approveManualJournalReversal` and `dismissManualJournalReversal` need that id, and D4/D7 require a different person to approve. No query read `manualJournalReversalRequests`, so the approver had no way to find a request. PR 4a adds one public query, `manualJournalReversal.listPendingManualJournalReversals`, and nothing else.

- Read-only; no schema or index change; no money effect, no audit row, no posting-engine path.
- Role policy: the same guard as `listPendingManualJournals` (`requireTenantAuth` with MANAGE_FINANCE), copied exactly. Unlike the three doors it does not check the accounting plan feature or refuse support sessions, because the existing pending-draft list it mirrors does neither; the three mutations still do both.
- Returns PENDING requests only (APPROVED and DISMISSED are excluded): request id, journal id, journal number and memo, the original accounting date, reversal date, reason, requester id and name, requested-at. The requester sees their own request too (the screen disables Approve for them; the server refuses regardless).
- Tenant: only rows of the named organization; a request whose journal is missing or of another organization is dropped.
- Bounds: `by_org_event_status` has the event before the status, so it cannot list "all PENDING of an organization". The query reads `by_org` newest first, at most 500 rows, and returns at most 100 pending. Requests are never deleted and a manual journal reversal is rare; a later PR should add a `by_org_status` index if the table ever grows past the scan cap.
- Records: three scenario records bound to `convex/manualJournalReversalList.scrum1057.test.ts` (refusal without finance authority; PENDING only, with the requester shown; another organization and a foreign journal are never served), all citing SCRUM-1057#c26401.

## PR 4 as built: the screen (2026-12-15)

D8 on `ManualJournalTab` (split into `ManualJournalCreateDialog`, `ManualJournalReversals`, `ManualJournalReversalAction`, `useManualJournalLookups`, under the source-size rule). The screen calls existing doors only and decides no money rule.

- Memo trimmed and required; the accounting date has no default and no `max`; the period check stays the server's.
- Every active account is offered. An account with `allowManualPosting` false gets a warning (reconciliations name the manual amount; a later system posting may book it again), never a refusal.
- A bank-control line shows a bank picker (every active bank whatever its currency, `bankAccounts.list`, which needs view:finance; a role without it is told so). The screen asks for the bank so the user is not refused after submitting; the server still checks it.
- Journal currency (seat round 2, finding 1). The screen resolves the journal currency exactly as `resolveManualJournalCurrency` does: the accounts' `currencyRestriction` and the bank on a bank-control line, else the organization currency; two different restrictions are refused in the form (the server refuses them too). Every amount is scaled with THAT currency's minor-unit scale, never the organization's, the totals show the currency, and an amount with more decimals than the currency has is refused instead of rounded. A draft card shows its own currency; a draft whose accounts or banks the screen cannot see shows no amount. The rule is a small pure function (`components/accounting/manualJournalCurrency.ts`) pinned to the server by `components/accounting/manualJournalCurrencyParity.scrum1057.test.ts`, which runs both on the same data, and by a test that the client scale table equals the server's. The foreign-currency limitation recorded earlier is removed.
- Organization currency (seat rounds 3 and 4). When no line restricts the currency the screen needs the organization currency and never guesses it: `useManualJournalLookups` reads it from `manualJournalCurrency.getManualJournalOrgCurrency` (PR 4a-2, view:finance, the server's own resolution), skipped without view:finance. While it is loading or unreadable, create and Approve are disabled with a translated reason. Shown amounts are formatted from the exact integer minor units (decimal string to `Intl.NumberFormat`), and typed amounts are parsed by string and BigInt arithmetic (`manualJournalAmount.ts`).
- Reversal: "Request reversal" sits in the ledger lines dialog of a posted manual journal that has an accounting event (a legacy one shows the known-limit text instead). Pending requests are listed on the Manual Journal tab (PR 4a query) with Approve (disabled for the requester; the server refuses regardless) and Dismiss.
- Not covered by a browser replay: create, approve by a second user and reverse on a real backend (impact-map item 12). `playwright/tests/accounting.spec.ts` documents why the trusted-main lane cannot write journals into the QA organization; this PR adds a read-only replay (empty uncapped date, reversals section) and covers the flow in component tests and the backend suites.
- Records: seven `screen` records bound to `ManualJournalTab.d8.test.tsx`. The pilot capability manifest has no manual-journal UI gate left after PR 3, and `ManualJournalTab.pilotOff.test.tsx` was replaced in PR 3 by `ManualJournalTab.available.test.tsx`.

## PR 4a-2: the screen reads the journal currency from its own query (SCRUM-1143, 2026-12-15)

Found while reviewing part 4b: the journal screen took the organization currency from `dashboard.todayForRole`, which also scans receivables and cheques. On a large receivables history that query can exceed Convex read limits and throw, taking the journal screen down, and it needed no more than one settings row. PR 4a-2 adds one public query, `manualJournalCurrency.getManualJournalOrgCurrency`, and nothing else behavioural.

- **Invariant.** The currency the screen shows for an unrestricted manual journal equals the currency the server resolves for it. There is one rule, one helper: `resolveManualJournalDefaultCurrency` in `convex/utils/manualJournalValidation.ts` (`orgSettings.currency`, else "JOD" when the organization has no settings row). `resolveManualJournalCurrency` (create, approve, engine hook) and the new query both call it, so they cannot drift. A parity test compares the query with `resolveManualJournalCurrency` for JOD, USD, AED and no settings row.
- **Role policy.** `requireTenantAuth` with VIEW_FINANCE: a finance reader who lacks view:settings can read it, a member without view:finance and a user of another organization are refused. Read-only: no schema or index change, no audit row, no posting path. It does not check the accounting plan feature or refuse support sessions, the same as the pending-draft list.
- **Bounds.** One row through the `by_org` index with `.unique()`; never a scan. A journal whose lines carry a currency restriction (account or bank) still resolves to that currency at the server; the query answers only the unrestricted case, which is the screen's default.
- **Placement.** A new small module, `convex/manualJournalCurrency.ts` (there is no `manualJournal.ts`). Not `financialAudit.ts`: touching it would stale three contract-skew renewal entries of the journal screen's `createManualJournal` calls for a change that does not alter that function.
- **Records.** Scenario records bound to `convex/manualJournalOrgCurrency.scrum1143.test.ts`, citing SCRUM-1057#c26401.

## PR 4a-3: a manual journal posts in the currency its preparer saved (SCRUM-1142, 2026-12-15)

Defect: approval re-resolved the journal currency from the live chart and organization settings instead of using the one the draft was saved with. A 12.500 JOD draft (12500 minor units) approved after the organization switched to USD, or after an account's currency restriction changed, posted as USD 125.00. Design and attack record: `docs/design/scrum1142-journal-currency-snapshot.md`.

- **Invariant.** A manual journal posts in exactly the currency, and with exactly the minor-unit amounts, that its preparer saw and saved. Approval never re-interprets a draft's amounts in another currency or scale. If what approval would resolve now differs from the saved currency, approval is REFUSED (code `MANUAL_JOURNAL_CURRENCY_CHANGED`), the draft stays PENDING_APPROVAL so a different person can reject it and it can be re-entered, and nothing is converted. A draft with no saved currency, or one that is not canonical and supported, is refused (`MANUAL_JOURNAL_CURRENCY_UNRECORDED`); production had no manual journal draft when this shipped.
- **One rule.** `canonicalCurrency` in `convex/utils/manualJournalSnapshot.ts`: trimmed, upper-case, a code `supportedCurrencyScale` can price; anything else is refused. Create, approval and the engine hook compare canonical forms only. `requireDraftCurrencyUnchanged` is the shared check; the hook (`requireManualJournalPosting`) uses it, so the internal door `accountingLedger.post` cannot post a drifted or currency-less draft either.
- **Create.** The idempotency lookup runs first: a replay returns the stored draft and compares `expectedCurrency` only with the STORED currency, never re-resolving. A fresh create saves the resolved currency in the new optional `manualJournalDrafts.currency` and refuses an optional `expectedCurrency` (the currency the caller converted its decimals with) that differs (`MANUAL_JOURNAL_CURRENCY_NOT_AS_ENTERED`). `expectedCurrency` stays optional in this backend PR so an older client still works; the screen follow-up sends the journal currency it resolved (the selected accounts' restriction, never the org currency).
- **Role policy.** Unchanged: MANAGE_FINANCE, the door guard, and the hardcoded second-person rule, which is reported before the currency refusal. The currency check sits after `settleDraftFromPostedEvent` (a draft the internal door already posted settles on its journal whatever drifted since; its audit row records the event's currency) and before any write. A refusal throws and rolls back: no journal, line, event, snapshot or audit row is written.
- **Org-currency lock.** A PENDING_APPROVAL manual journal draft, alone, refuses an organization currency change with its own coded, translated message (`ORG_CURRENCY_LOCKED_BY_MANUAL_JOURNAL_DRAFT`) that names the way out: a finance user other than the preparer rejects the draft, and an organization with one finance user needs a second one. It does not send the owner to support. Defence in depth only; the approval refusal is the control.
- **Reversal.** Unchanged: `reverseAccountingEvent` reads the posted event's currency and scale. Pinned by a test that changes a restriction between posting and reversal.
- **Records.** Scenario records (money, permission, tenancy) bound to `convex/manualJournalCurrencySnapshot.scrum1142.test.ts`, citing SCRUM-1057#c26401 (the SCRUM-1142 invariant ruling is not yet in `regression/rulings.json`; an operator refresh with the ruling text is needed to cite it). Arabic texts are for the owner's review.
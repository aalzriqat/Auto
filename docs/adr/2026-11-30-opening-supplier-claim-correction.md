# SCRUM-1019: an opening supplier claim entered too high is corrected by one posted event, never by editing the opening entry

Status: accepted for implementation, 2026-11-30, after a design attack by one reviewer seat (twelve findings; their disposal is at the end). Nothing in this record has been executed against any backend.

## Context

Bloom Cars posted its opening entry OB-9A318J0VSS on 10 November 2026 from a handwritten sheet. The owner ruled on 30 November 2026 (SCRUM-1019 comment 26457, which replaces the figures of comment 26449):

- The amount due from the supplier العطيوي at the opening is 11,481 JOD: a claim of 1,481 and a refundable deposit of 10,000. The opening entry holds the claim at 2,585, so Receivable from Suppliers (1240) is overstated by 1,104.
- The profit made before the system started is 3,707.700. The opening entry credits Retained Earnings (3100) with 5,393.700, so 1,686 of that credit is not profit.
- The remaining 582 (1,686 less 1,104) has no known source: assets known at the opening exceed liabilities, capital and profit. It stays in Opening Balance Suspense (1900) until its source is found.

Read from a read-only export of production on 30 November 2026: the claim row (`supplierCostRecoveries`, origin OPENING, purpose CLAIM, opening row `oballoc-5`) is OPEN with 2,585.000 due, nothing recovered and no receipt; 1240 stands at Dr 24,185.000 and equals its three open rows; 3100 stands at Cr 5,393.700 and no pre-system recognition has been requested.

The opening entry cannot be voided and re-entered: three opening claims have been received, cars have been sold and deposits refunded since. The existing correction event `POST_CUTOVER_CORRECTION` is fixed by its rule to two lines, one on cash, and writes no sub-ledger row; this ADR does not widen it.

## Invariant

For an opening supplier claim row, the amount due in the supplier sub-ledger always equals its opening allocation minus the reduction of its applied, not undone, claim correction. That correction credits Receivable from Suppliers by exactly the reduction in the same transaction that changes the row, so 1240 equals the sum of (due minus recovered) over its rows at every commit. The pre-system profit that can still be recognised is the opening entry's credit to Retained Earnings, minus what applied claim corrections debited to Retained Earnings, minus what is recognised or requested.

Who writes it: one internal mutation, run by an operator with the owner's written approval of the item. Who reads it: the receipt and receipt-reversal commands of the claim row, the supplier lists, the two supplier reconciliations, the pre-system recognition screen and its engine hook, and the ledger through its existing readers. Who may modify it: nobody; an applied correction is undone once by its mirror and is then finished. Old rows: only the pinned row changes; every other opening row and the opening draft keep their stored figures. On retry: the engine returns the existing journal and the row is not changed again. On cancellation of the opening (void): refused while the row differs from its allocation.

## Decision

### One permanent event type, figures pinned in code

A new event type `OPENING_SUPPLIER_CLAIM_CORRECTED`, source type `openingSupplierClaimCorrections` (a name only; no table of that name exists), category `ADJUSTMENT`, journal group "opening balance". `sourceId` is the claim row's id, so one correction per row and an indexed lookup by row. `eventVersion` 1 is the apply and 2 is the undo, each with its own idempotency key (`opening_supplier_claim_correction_<recoveryId>_<direction>`).

The payload carries everything the rule and later readers need, so none of them depends on the one-time registry: item id, direction, recovery id, opening draft id, opening row key, the reduction, the part debited to Retained Earnings, and the Opening Balance Suspense part with its side (debit or credit). The rule is pure:

- apply: Dr Retained Earnings (retained part), Opening Balance Suspense on its stated side (suspense part), Cr the control account of the row's own opening allocation (reduction), resolved through the opening basis (`openingSource`), which is Receivable from Suppliers for OC1;
- undo: the mirror.

The rule refuses unless both parts are whole and not negative, the reduction is positive and the journal balances: with a suspense debit, retained plus suspense equals the reduction; with a suspense credit, retained equals the reduction plus suspense. A zero part produces no line.

No new table. The applied state is the posted apply event with no posted undo event, read through `accountingEvents.by_org_event_source_version`, the way the reversal guard of `POST_CUTOVER_CORRECTION` reads its events. A table would add nine registration sites (schema, organisation deletion, reset references, purge map, survivor preflight, void references and their census tests) and a second place where "applied" could disagree with the ledger. This departs from the first sketch in SCRUM-1019 comment 26450 ("its own stored row"); the stored row is the accounting event.

### The item

| Item | Row | Journal, dated 10 Nov 2026 (the opening date) | Row after |
| --- | --- | --- | --- |
| OC1 | العطيوي claim, `oballoc-5` | Dr 3100 1,686.000 / Cr 1240 1,104.000 / Cr 1900 582.000 | due 1,481.000 |

After OC1: 1240 Dr 23,081.000 and its rows 11,600 + 1,481 + 10,000; 3100 Cr 3,707.700; 1900 moves by Cr 582.000 (from Cr 6,270.400 to Cr 6,852.400). The 582 stays visible in suspense because its source is unknown; leaving it in profit would state a result nobody attests.

The registry pins: organisation, the two owner ids, the recovery id, the opening draft id and row key, the supplier id, the expected row state (due 2,585,000 minor, purpose CLAIM, origin OPENING, status OPEN or PARTIALLY_RECOVERED), the three amounts and the opening date. Receipts already taken do not block the item as long as what is recovered fits under the corrected amount.

### Doors

A new one-time module beside the existing one, same shape: `planScrum1019OpeningClaim` (internal query, reads only) and `applyScrum1019OpeningClaim` (internal mutation; `mode` rehearse or apply, `direction` apply or undo, `confirm` literal). Rehearse performs every write and read-back and then throws so everything rolls back. The door inspects the item first (READY, APPLIED, UNDONE or REFUSED, from the stored events and the row). An APPLIED item returns its existing journal without reaching the engine and without touching the row; an UNDONE item is refused. For a READY item the door patches the row FIRST (`amountDueMinor` set to the absolute corrected amount, `status` recomputed by `recoveryStatusFor`, `updatedAt`) and then posts through `postAccountingEvent`; a posting that comes back `alreadyPosted` is refused. It writes one audit row and reads back: the event, its journal lines (accounts and amounts against the registry), the row, and the control account against the sum of every supplier row that posts there, computed independently. Any difference throws and rolls back. Patch-first is what makes a posting without the row change impossible: the engine hook requires the row to already hold the corrected amount (apply) or the allocation (undo), and only the door changes the row.

### Preconditions, checked at the door and again in the engine hook

Apply (door, before the patch): the registry self-check holds (the journal balances); the row equals its pinned state; the row's opening settlement basis is available and its allocation is the pinned 2,585,000; no event of this type exists for the row in any version or status; recovered is at most due minus reduction. Apply (engine hook, after the patch): payload equals the registry; versions other than 1 and 2 are refused; the row holds allocation minus reduction; the accounting date equals the opening draft's `asOfDate` exactly; the retained part is at most the opening credit to Retained Earnings minus recognised, undo-pending and pending recognitions minus other applied claim corrections of the same opening; the opening date's period is open; currency JOD.

Undo: the apply is posted and no undo exists; the row's due equals allocation minus reduction before the door restores it; the period of the opening date is open. The undo is dated at the opening date like the apply, so it exists only while that period is open; after November is closed OC1 is final unless the period is reopened. Receipts taken since the apply do not block an undo (recovered never exceeds the restored due); the status is recomputed. An undone item is not applied again, and a second correction of the same row needs a new design (the source identity is one per row).

### Readers that learn the correction

1. `openingRecoveryBasis` (`convex/utils/openingSupplierBasis.ts`): reads the row's verified reduction and compares the row with allocation minus reduction; the basis it returns carries that effective amount, so `assertOpeningRecoveryPosting` (which bounds receipts by the basis amount) and the receipt commands bound by 1,481, not 2,585. The reduction is proved both ways, as `verifiedPrepaidReduction` does for prepaid schedules: the apply event is POSTED, names this row, draft and row key, its journal is POSTED and not reversed and its lines equal the payload; no undo is POSTED. A proof that fails makes the basis unavailable (fail closed); no event means reduction 0.
2. Reconciliation source family (`convex/accounting/reconciliationSourceFamilies.ts`): the new source and event join `SUPPLIER_RECOVERABLE`; `SUPPLIER_RECEIVABLE_AFFECTING_BY_EVENT_TYPE` is true for the event.
3. `loadPreSystemBasis` (`convex/accounting/preSystemRecognition.ts`): `netRetainedMinor` stays the opening entry's own credit (the screen label "profit carried in the opening entry" stays true: 5,393.700); `remainingCeilingMinor` becomes that credit minus the retained parts of applied claim corrections of that opening minus what is recognised. The screen then reads 5,393.700 carried, 0.000 recognised and 3,707.700 recognisable with no change to any screen. Readers 1 and 3 use ONE shared derivation of "applied corrections"; a proof that fails makes the reader unavailable, never zero, and the read is a bounded indexed range so an approval and an apply running together serialise.
4. Reversal: the generic reversal refuses this event type (undone through the door only), reusing the existing refusal code `POST_CUTOVER_NOT_REVERSIBLE`, whose text already says a correction is undone through the correction itself.

## Role policy

There is no public function, no screen and no permission key. The doors are internal: only an operator holding the deployment's admin credentials can call them, and only with the owner's written approval of item OC1 recorded in SCRUM-1019. `actorId` must be one of the two pinned active owners of the pinned organisation and is the actor of the event and the audit row. A support session cannot reach an internal function. The engine hook proves the posting against the registry and against the already-changed row, and only the door changes the row, so no other internal caller (the generic `accountingLedger.post` included) can post this event type; once the one-time module is removed, the hook refuses every posting of it while the rule, the readers and the reversal refusal stay.

## Obligations this creates in existing code

- An opening void is already refused for this organisation by `inspectVoid` (any accounting event or ledger activity refuses it) before `openingVoidCleanup` compares the row with its allocation; that comparison would refuse it too. No new reference entry is added.
- Receipts on the corrected row are bounded by the corrected amount in the command and in the engine hook.
- A recognition of pre-system profit is bounded by the corrected ceiling in the request, the approval and the engine hook.
- The supplier reconciliation that proves the source family of every journal on 1240 accepts the new family.
- `updatedAt` of the row moves to the time of the apply, like a receipt does.

## Consequences

- Order against the owner's recognition of 3,707.700 does not matter: either order leaves 3100 at 0.000 and neither blocks the other. Both must post before November is closed.
- After the apply, 5,393.700 can no longer be recognised; an approval of a pending request above the corrected ceiling is refused.
- Until OC1 is applied the row still accepts receipts up to 2,585. A receipt above 1,481 before the apply would make OC1 refusable for good, because receipt reversal is switched off for the pilot. No receipt is taken on this row until the item is applied (operational instruction recorded in SCRUM-1019).
- The undo exists only while November is open. This needs the owner's acceptance together with his approval of the item.
- The correction is dated 10 November, inside the opening month, so November's opening position is the corrected one in every as-of report from that date.
- The module is one-time. Its removal is a follow-up; the event type and its readers are permanent because the ledger will hold the event.

## Verification planned at design time

Failing-first tests: the three-line journal and the row change in one transaction; retry returns the same journal; rehearse rolls back; a receipt of 1,481 is accepted and 1,481.001 refused after the apply, by the command and by the engine hook; the supplier reconciliation stays available and at zero difference; the recognition ceiling reads 3,707.700 and a request of 3,707.701 is refused; an item with a suspense debit and one with a suspense credit both post balanced and an unbalanced one is refused; undo restores row, ledger and ceiling, also after a partial receipt; apply after a receipt of 500 leaves due 1,481 and recovered 500, and apply after a receipt of 1,482 is refused; apply after undo is refused with no write; a second apply returns the same journal without reaching the engine; a posting of the event through the generic internal entry point is refused while the row is unchanged; an event whose credit line is on another account fails the proof; an undo after the period is closed is refused with row and ledger unchanged; a broken proof makes both readers unavailable; the generic reversal is refused; every pinned-state mismatch refuses. The receipt bound is also tested at engine level, past the command. Scenario records for the money scenarios cite the owner ruling of SCRUM-1019 comment 26457, which must be in `regression/rulings.json` on main first, in its own PR.

Rehearsal: plan, rehearse and apply on a fresh copy of a production backup in an isolated backend, then the same independent sums as for the first fourteen items. Production run only on the owner's approval of item OC1.

## Design attack, 2026-11-30

One reviewer seat (Opus 5.5, effort high) attacked this record at commit 089e10a75 before any code existed. Verdict: proceed with changes. No HIGH or CRITICAL. Each finding was checked against the code before disposal. The attack ran on the earlier figures (retained 1,000, suspense debit 104); the owner then ruled 3,707.700 (comment 26457), which changed the amounts and made the suspense line a credit. The mechanism and every disposal below are unchanged by that.

| # | Finding | Disposal |
| --- | --- | --- |
| F1 | The generic internal entry point `accountingLedger.post` could post the apply event without the row change, leaving 1240 below its rows with no undo | Validated (`convex/accountingLedger.ts` `post`). The door patches the row first and the hook requires the changed row. |
| F2 | The engine's replay runs before the hook and does not compare payloads, so "retry is safe" rested on the door alone; apply after undo could re-patch the row | Validated (`postingEngine.ts`, replay before `requireEventPosting`). The door inspects state first, never reaches the engine for an applied item, refuses `alreadyPosted`, and patches to an absolute amount. |
| F3 | An undo dated at the opening date is impossible after November closes | Validated. Accepted as the rule: undo only while the opening period is open; needs the owner's acceptance. Dating the undo today would make the ceiling disagree with November's reports. |
| F4 | The credit account was not tied to the row's own opening control account | Validated for the permanent event type (OC1 itself is on 1240). The credit resolves through the opening basis and the proof checks the account. |
| F5 | Pinning "recovered 0" would make OC1 refusable for good after any receipt; receipt reversal is off in the pilot | Validated (`supplierSettlementContainment.ts`). The pin is the due amount; recovered must fit under the corrected amount. Receipts on the row wait until the apply. |
| F6 | Changing "profit carried in the opening entry" to the corrected figure would make a screen label false | Validated. The carried figure stays 5,393.700; only the recognisable ceiling is reduced. A line on the screen that names the correction is a follow-up. |
| F7 | Two readers deriving "applied corrections" separately; `Math.max(…, 0)` could hide a failed proof | Validated. One shared helper, fail closed, bounded indexed read. |
| F8 | Read budgets of the supplier reconciliation and its worst-case test; the opening reader context has no `db` | Accepted into the implementation brief. |
| F9 | The reused refusal text names a post-cutover correction | Wording; not changed. Follow-up. |
| F10 | One correction per row for good; unknown versions and non-posted events must fail closed | Validated; in the preconditions. |
| F11 | The posting date must equal the opening date exactly | Validated; in the hook. |
| F12 | A "void is refused while applied" test would pass because of `inspectVoid`, not the row check; the receipt bound must be tested past the command; read-back sums must be independent | Validated (`openingBalanceMaintenance.ts`). The void test is dropped; the other two are in the test plan. |

Map gaps added to the implementation brief: the journal label file (`lib/i18n/domains/journal.ts`), `SOURCE_FAMILY_BY_EVENT_TYPE`, `AP_AFFECTING_BY_EVENT_TYPE`, `ALL_EVENT_TYPES`, the reversal refusal list, the second supplier reconciliation path, `supplierIdentityRepair` (it can change the pinned supplier id; the item is then refused). Not changed: the posted-opening read-back still shows the declared 2,585 (follow-up).

Pre-existing, outside this record: `accountingLedger.post` accepts almost any event type with an unchecked payload for an internal caller. Its own ticket.
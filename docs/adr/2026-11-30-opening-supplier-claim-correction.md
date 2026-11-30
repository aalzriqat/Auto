# SCRUM-1019: an opening supplier claim entered too high is corrected by one posted event, never by editing the opening entry

Status: proposed, 2026-11-30. Design attack pending; its findings and their disposal are recorded at the end before any code is written. Nothing in this record has been executed against any backend.

## Context

Bloom Cars posted its opening entry OB-9A318J0VSS on 10 November 2026 from a handwritten sheet. The owner ruled on 30 November 2026 (SCRUM-1019 comments 26447 to 26449):

- The amount due from the supplier العطيوي at the opening is 11,481 JOD: a claim of 1,481 and a refundable deposit of 10,000. The opening entry holds the claim at 2,585, so Receivable from Suppliers (1240) is overstated by 1,104.
- The profit made before the system started is 4,393.700. The opening entry credits Retained Earnings (3100) with 5,393.700, so 1,000 of that credit is not profit.
- The remaining 104 has no known source.

Read from a read-only export of production on 30 November 2026: the claim row (`supplierCostRecoveries`, origin OPENING, purpose CLAIM, opening row `oballoc-5`) is OPEN with 2,585.000 due, nothing recovered and no receipt; 1240 stands at Dr 24,185.000 and equals its three open rows; 3100 stands at Cr 5,393.700 and no pre-system recognition has been requested.

The opening entry cannot be voided and re-entered: three opening claims have been received, cars have been sold and deposits refunded since. The existing correction event `POST_CUTOVER_CORRECTION` is fixed by its rule to two lines, one on cash, and writes no sub-ledger row; this ADR does not widen it.

## Invariant

For an opening supplier claim row, the amount due in the supplier sub-ledger always equals its opening allocation minus the reduction of its applied, not undone, claim correction. That correction credits Receivable from Suppliers by exactly the reduction in the same transaction that changes the row, so 1240 equals the sum of (due minus recovered) over its rows at every commit. The pre-system profit that can still be recognised is the opening entry's credit to Retained Earnings, minus what applied claim corrections debited to Retained Earnings, minus what is recognised or requested.

Who writes it: one internal mutation, run by an operator with the owner's written approval of the item. Who reads it: the receipt and receipt-reversal commands of the claim row, the supplier lists, the two supplier reconciliations, the pre-system recognition screen and its engine hook, and the ledger through its existing readers. Who may modify it: nobody; an applied correction is undone once by its mirror and is then finished. Old rows: only the pinned row changes; every other opening row and the opening draft keep their stored figures. On retry: the engine returns the existing journal and the row is not changed again. On cancellation of the opening (void): refused while the row differs from its allocation.

## Decision

### One permanent event type, figures pinned in code

A new event type `OPENING_SUPPLIER_CLAIM_CORRECTED`, source type `openingSupplierClaimCorrections` (a name only; no table of that name exists), category `ADJUSTMENT`, journal group "opening balance". `sourceId` is the claim row's id, so one correction per row and an indexed lookup by row. `eventVersion` 1 is the apply and 2 is the undo, each with its own idempotency key (`opening_supplier_claim_correction_<recoveryId>_<direction>`).

The payload carries everything the rule and later readers need, so none of them depends on the one-time registry: item id, direction, recovery id, opening draft id, opening row key, the reduction, the part debited to Retained Earnings and the part debited to Opening Balance Suspense. The rule is pure:

- apply: Dr Retained Earnings (retained part), Dr Opening Balance Suspense (suspense part), Cr Receivable from Suppliers (reduction);
- undo: the mirror.

The rule refuses unless both parts are whole and not negative, their sum equals the reduction and the reduction is positive. A zero part produces no line.

No new table. The applied state is the posted apply event with no posted undo event, read through `accountingEvents.by_org_event_source_version`, the way the reversal guard of `POST_CUTOVER_CORRECTION` reads its events. A table would add nine registration sites (schema, organisation deletion, reset references, purge map, survivor preflight, void references and their census tests) and a second place where "applied" could disagree with the ledger. This departs from the first sketch in SCRUM-1019 comment 26450 ("its own stored row"); the stored row is the accounting event.

### The item

| Item | Row | Journal, dated 10 Nov 2026 (the opening date) | Row after |
| --- | --- | --- | --- |
| OC1 | العطيوي claim, `oballoc-5` | Dr 3100 1,000.000 / Dr 1900 104.000 / Cr 1240 1,104.000 | due 1,481.000 |

After OC1: 1240 Dr 23,081.000 and its rows 11,600 + 1,481 + 10,000; 3100 Cr 4,393.700; 1900 moves by Dr 104.000 (from Cr 6,270.400 to Cr 6,166.400). The 104 stays visible in suspense because its source is unknown; hiding it in profit would state a result nobody attests.

The registry pins: organisation, the two owner ids, the recovery id, the opening draft id and row key, the supplier id, the expected row state (due 2,585,000 minor, recovered 0, receipt sequence 0, status OPEN, purpose CLAIM, origin OPENING), the three amounts and the opening date.

### Doors

A new one-time module beside the existing one, same shape: `planScrum1019OpeningClaim` (internal query, reads only) and `applyScrum1019OpeningClaim` (internal mutation; `mode` rehearse or apply, `direction` apply or undo, `confirm` literal). Rehearse performs every write and read-back and then throws so everything rolls back. Apply posts through `postAccountingEvent`, then patches the row (`amountDueMinor`, `status` recomputed by `recoveryStatusFor`, `updatedAt`), writes one audit row, and reads back: the event, its journal lines, the row, and 1240 against the sum of its rows. Any difference throws and rolls back.

### Preconditions, checked at the door and again in the engine hook

Apply: the registry self-check holds (parts sum to the reduction); the row equals its pinned state; the row's opening basis is available and its allocation is the pinned 2,585,000; no apply or undo event exists for the row; the reduction is at most due minus recovered; the retained part is at most the opening credit to Retained Earnings minus recognised, undo-pending and pending recognitions minus other applied claim corrections of the same opening; the opening date's period is open; currency JOD.

Undo: the apply is posted and no undo exists; the row's due equals allocation minus reduction; the period is open. Receipts taken since the apply do not block an undo (recovered never exceeds the restored due); the status is recomputed. An undone item is not applied again.

### Readers that learn the correction

1. `openingRecoveryBasis` (`convex/utils/openingSupplierBasis.ts`): reads the row's verified reduction and compares the row with allocation minus reduction; the basis it returns carries that effective amount, so `assertOpeningRecoveryPosting` (which bounds receipts by the basis amount) and the receipt commands bound by 1,481, not 2,585. The reduction is proved both ways, as `verifiedPrepaidReduction` does for prepaid schedules: the apply event is POSTED, names this row, draft and row key, its journal is POSTED and not reversed and its lines equal the payload; no undo is POSTED. A proof that fails makes the basis unavailable (fail closed); no event means reduction 0.
2. Reconciliation source family (`convex/accounting/reconciliationSourceFamilies.ts`): the new source and event join `SUPPLIER_RECOVERABLE`; `SUPPLIER_RECEIVABLE_AFFECTING_BY_EVENT_TYPE` is true for the event.
3. `loadPreSystemBasis` (`convex/accounting/preSystemRecognition.ts`): `netRetainedMinor` becomes the opening credit minus the retained parts of applied claim corrections of that opening (bounded read, fail closed when full). The screen then reads 4,393.700 carried and 4,393.700 recognisable with no frontend change.
4. Reversal: the generic reversal refuses this event type (undone through the door only), reusing the existing refusal code `POST_CUTOVER_NOT_REVERSIBLE`, whose text already says a correction is undone through the correction itself.

## Role policy

There is no public function, no screen and no permission key. The doors are internal: only an operator holding the deployment's admin credentials can call them, and only with the owner's written approval of item OC1 recorded in SCRUM-1019. `actorId` must be one of the two pinned active owners of the pinned organisation and is the actor of the event and the audit row. A support session cannot reach an internal function. The engine hook proves the posting against the registry, so no other internal caller can post this event type; once the one-time module is removed, the hook refuses every posting of it while the rule, the readers and the reversal refusal stay.

## Obligations this creates in existing code

- An opening void, edit or correct is refused while the correction is applied: `openingVoidCleanup` requires the row to equal its allocation. That is the intended outcome; it is covered by a test, not by a new reference entry.
- Receipts on the corrected row are bounded by the corrected amount in the command and in the engine hook.
- A recognition of pre-system profit is bounded by the corrected ceiling in the request, the approval and the engine hook.
- The supplier reconciliation that proves the source family of every journal on 1240 accepts the new family.
- `updatedAt` of the row moves to the time of the apply, like a receipt does.

## Consequences

- Order against the owner's recognition of 4,393.700 does not matter: either order leaves 3100 at 0.000 and neither blocks the other. Both must post before November is closed.
- After the apply, 5,393.700 can no longer be recognised; an approval of a pending request above the corrected ceiling is refused.
- The correction is dated 10 November, inside the opening month, so November's opening position is the corrected one in every as-of report from that date.
- The module is one-time. Its removal is a follow-up; the event type and its readers are permanent because the ledger will hold the event.

## Verification planned at design time

Failing-first tests: the three-line journal and the row change in one transaction; retry returns the same journal; rehearse rolls back; a receipt of 1,481 is accepted and 1,481.001 refused after the apply, by the command and by the engine hook; the supplier reconciliation stays available and at zero difference; the recognition ceiling reads 4,393.700 and a request of 4,393.701 is refused; undo restores row, ledger and ceiling, also after a partial receipt; an opening void is refused while applied; the generic reversal is refused; every pinned-state mismatch refuses. Scenario records for the money scenarios cite the owner ruling of SCRUM-1019 comment 26449, which must be in `regression/rulings.json` on main first, in its own PR.

Rehearsal: plan, rehearse and apply on a fresh copy of a production backup in an isolated backend, then the same independent sums as for the first fourteen items. Production run only on the owner's approval of item OC1.

## Design attack

Pending.

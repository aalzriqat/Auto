# SCRUM-1154: an advance repayment carries the date the money came back

Status: accepted, 2026-12-16. Found in the November 2026 reconciliation gaps (label november-gap).

## Invariant

An advance recovery is posted on the date the money actually came back, not on the day it
was typed in. A repayment cannot be dated in the future, and it cannot be dated before the
advance it repays.

## Problem

`payroll.recoverAdvance` had no date argument and posted with `Date.now()`. Staff entering a
November repayment in December could only record it as a December repayment. The November
Employee Advances balance and cash movements then disagreed with the dealer's records.
`recordAdvance` already took a date.

## Decision

`recoverAdvance` takes `date: v.optional(v.number())`. When a date is given:

- It is used for the recovery row (`recoveredAt`), the GL event (`occurredAt`), the
  `isPostableNow` period check, and the OPENING-advance basis-date check. `updatedAt` stays
  at the wall clock.
- It must pass `assertValidAccountingDate`. It must not be later than now, and it must not be
  earlier than the advance's own `date`. It also must not equal `SCRUM1083_CLOSE_INSTANT`
  (2026-11-30T23:59:59.999Z). The November 2026 close marks its own recoveries by
  `recoveredAt` at exactly that instant, and that classifier is permanent and reads only
  persisted columns (`scrum1083CloseOccurrence.ts`). Before this change no caller could
  supply `recoveredAt`; refusing the instant keeps that true, so an ordinary repayment can
  never be misread as a close entry that cannot be reversed. This was a finding from both
  review seats. All four refusals happen before any write.
- If no open period covers the date, the post queues to pending through `postOrEnqueue`,
  exactly as `recordAdvance` does. A closed period is not refused here, because posting-period
  policy stays in the posting engine.
- The date joins the idempotency fingerprint only when present. Old retries keep their key,
  while reusing a key with a different date fails closed.

With no date, behaviour is unchanged.

## Roles

No change. `MANAGE_PAYROLL`, tenant ownership and the self-beneficiary refusal are checked
before the new date checks.

## Not in this change

- A date field on the repayment screen. That is a UI follow-up after the backend is
  deployed, following the backend-first rule.
- Validating `recordAdvance`'s date the same way.

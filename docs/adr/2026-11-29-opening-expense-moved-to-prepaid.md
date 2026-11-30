# An expense inside the opening entry can be moved to prepaid expenses and spread over months

A dealership's opening entry may debit an expense account for something that should have been spread over several months. The posted opening cannot be edited, manual journals are off, and a prepaid schedule today must come from a paid in-system expense or from a prepaid allocation of the opening draft. [SCRUM-1054](https://autoflowdealer.atlassian.net/browse/SCRUM-1054). The command described here moves an attested amount out of the opening's expense debit into Prepaid Expenses (1450) and creates the schedule that spreads it. Amounts, accounts, organisation and opening are inputs; nothing depends on one organisation.

Decision. The owner ruled on 2026-11-29 that two items inside his opening's general-expense debit (218.200 and 182.500 JOD) are prepaid expenses over six months each, and that November stays open until they are corrected (SCRUM-1006 comment 26355). The shape below was decided by the coordinating agent inside that ruling after a design attack (SCRUM-1054 comments).

Invariant. An amount that two authorised people attest sits inside the posted opening entry's debit to one expense account, and belongs to the months from the opening month on, is moved by exactly one posted, balanced journal per approved correction: debit Prepaid Expenses (1450), credit that expense account, dated at the opening entry's accounting date. The same transaction creates exactly one prepaid schedule for that amount, expense account, start month and term, and the correction and its schedule point at each other. From then on only the ordinary amortisation job recognises it, month by month, back into the same expense account. The posted opening is never changed. For each expense account, the total of approved corrections never exceeds the opening journal's own net debit to that account. 1450's ledger balance keeps equalling the unrecognised remainder of all schedules.

What the system does not prove. The opening's expense debit is one unitemised figure; the system cannot see that the named item is inside it, nor that its cover starts in the opening month. The two people's attestation carries both.

Role policy.

- Request, dismiss, approve: finance management (`MANAGE_FINANCE`), authenticated by the session, never by an actor id in arguments. A support (impersonation) session, a disabled user and an offboarding member are refused. The organisation must have the accounting feature and be in a lifecycle state that allows writes, as the prepaid schedule commands require.
- Approval is by a different person than the requester. The approver sends the title, amount, expense account and term they were shown; a mismatch with the stored request is refused.
- Readers (preview, status): `VIEW_FINANCE` and `VIEW_COST_PRICE`, what the income statement needs to show cost rows, because they show opening expense figures.

Rules.

- One request names one item: a title, a whole positive amount in minor units, an expense account key that is allowed for prepaid schedules, and a term in months (1 to 60). The start month is the opening date's month, fixed by the server.
- One pending request per organisation. The request's opening must still be the organisation's current posted opening at approval, and the opening date's period must be open.
- Ceiling per expense account: approved corrections plus the new one may not exceed debit minus credit of the opening journal's own lines on that account (not the ledger balance), and that account must be the one the expense key resolves to.
- The posting goes straight through the accounting engine and must return posted; it is never queued. A proof hook re-reads the stored request, the opening, the accounts, the amount, the date and the ceiling. The generic reversal refuses the event.
- The schedule is created in the same transaction after the posting. It keeps the kind OPENING, carries a pointer to its correction and a row key in a namespace no opening row can have; the correction carries the schedule's id. The schedule-source resolver accepts it only when exactly one APPROVED correction of the same organisation points back at it with the same amount, key, start and term, with no reduction, and the correction's journal holds the 1450 debit; its basis date is the correction journal's date. The prepaid-to-employee-advance reclassification (SCRUM-961) refuses these schedules. Schedule correction, refunds and write-offs already refuse them.
- An opening void is refused while a request is pending; after an approval its journal is ledger activity and the existing rule refuses the void.
- There is no undo in the first release. A wrong approval under the ceiling cannot be taken back in the product until a further door exists. The preview shows the journal and the monthly amounts before approval.

Accepted consequences.

- Recognition does not happen at approval. The amortisation job posts the start month's share at its next run (monthly, or run by hand by a finance manager). The period close already refuses to close a month with an unrecognised share, so the opening month cannot be closed around it without an override.
- The opening month's expense falls by the corrected amount and rises by one month's share.
- The opening readback does not list these schedules; the prepaid schedule list does.
- Two items need two requests and two approvals.

Delivery. Backend first (table, request, dismiss, approve, preview, status, event, rule, hook, resolver branch, registries), deployed; then the screen.

# SCRUM-1019: one-time post-cutover correction of the Bloom Cars ledger

Status: accepted for implementation, 2026-11-29, after a design attack by one reviewer seat (twelve findings; their disposal is at the end). Nothing in this record has been executed against any backend.

## Context

Bloom Cars counted its cash and banks on 10 November 2026 and posted that count as the opening balance (OB-9A318J0VSS, 14,181.000 JOD; الاهلي 126.400 added later by JE-SV858K04M4). On 29 November the ledger shows cash 1100 −8,104.900 and bank 1110 16,036.400, together 7,931.500. The owner's cash book says 15,619.874. SCRUM-1019 comments 26358 and 26365 itemise the difference. The ledger figures were re-read from the automatic backup `autoflow-2026-11-29_0830Z.zip`; the live backend was not queried.

Two kinds of difference cannot be entered through the app and are corrected here:

1. Transactions that happened before the count were entered after it. The count already contains their cash effect, so the ledger moved cash a second time.
2. Cash that the app has no feature for: money received from رامي to buy a car on his behalf, a debt to مؤمن, and two amounts on موسى ابو ديه's delivered deal that its screens can no longer change.

The owner asked whether the figures can be written straight into the database. They cannot: account snapshots, bank aggregates, the event log and idempotency are maintained by the posting engine and its triggers, and a raw write leaves them disagreeing with the journal.

## Invariant

Every correction is one accounting event posted by `postAccountingEvent`, whose journal lines are fixed in reviewed code and selected by an item id. The caller never supplies an account, an amount, a date or a batch. A correction changes no business record. Each item posts at most once and can be undone once by a mirrored event; an undone item is finished and cannot be applied again. An item is refused unless the ledger still looks the way that item expects.

Who writes it: one internal mutation, called by an operator with the owner's written approval for each item id. Who reads it: the ledger, the account snapshots, the liquidity dashboard and the journal list, through their existing readers. Who may modify it: nobody; an item is undone by its mirror, never edited. On retry: the engine returns the existing journal.

## Decision

### One event type, lines pinned in code

A new event type `POST_CUTOVER_CORRECTION` (category `ADJUSTMENT`, source type `postCutoverCorrections`). The posting rule builds the lines from the item registry, and an engine hook modelled on `requireLateBankOpeningPosting` re-proves the item's preconditions inside the engine. An arbitrary journal cannot be expressed through this event type.

Event identity:

- `sourceId` is the original accounting event's id for an offset item, and the item id for the others. One offset per original, so the engine's source lookup stays unique.
- `eventVersion` is 1 for apply and 2 for undo. Each has its own idempotency key.
- The payload stores the item id, the direction and, for an offset, the original event id with its cash side and amount. The reversal guard below reads these from the event, so it keeps working after the registry is removed.

Doors considered and rejected: manual journals (switched off for the pilot, never 1110, cash 1100 not allowed, no accounting event); `accountingLedger.post` / `reverse` (need a signed-in identity, and a reversal marks the business record's journal reversed); opening-balance maintenance (needs an untouched ledger); `recordFinanceCompanyForward` (accepts only the server-computed amount, unchangeable after the transfer is confirmed).

### Items

All amounts are JOD. Every line is on cash 1100, never bank 1110, so the bank aggregates do not move.

**A. Opening offsets.** One journal between cash 1100 and Opening Balance Suspense 1900, equal and opposite to the original's cash line (A7: a stated part of it), dated at the original's accounting date. The original stays POSTED and its business record is untouched.

| Item | Original | Offset |
| --- | --- | --- |
| A1 | JE-2ZQN8J6R5D vehicle اي ستار فل, cash −9,250 | Dr 1100 9,250 / Cr 1900 |
| A2 | JE-R6098JJV4H deposit سيف, cash +10,500 | Dr 1900 10,500 / Cr 1100 |
| A3 | JE-FS7X8JY2H4 supplier payment رامي, cash −9,350 | Dr 1100 9,350 / Cr 1900 |
| A4 | JE-RSK18J8TJ7 advance, cash −170 | Dr 1100 170 / Cr 1900 |
| A5 | JE-Q1FX8J8TY3 advance, cash −120 | Dr 1100 120 / Cr 1900 |
| A6 | JE-SAX18JZNWQ deposit الاء, cash +2,100 | Dr 1900 2,100 / Cr 1100 |
| A7 | JE-TWM58JZTXB custody الاء, 170 of cash −870 | Dr 1100 170 / Cr 1900 |
| A8 | JE-47HH8JCZ6K deposit فرح, cash +50 | Dr 1900 50 / Cr 1100 |

Net effect on cash +6,410; account 1900 moves from +139.600 to −6,270.400.

**B. Non-deal cash.** Two new system liability accounts, created for the organisation by `ensureSystemAccount`: 2690 `THIRD_PARTY_FUNDS_HELD` ("Funds Held for Third Parties") and 2695 `LOANS_FROM_INDIVIDUALS` ("Loans from Individuals"). Money held for someone and money borrowed are different liabilities. The party is named in the line description; no per-party record exists, so "47 still owed to رامي" is recoverable only from that text.

| Item | Journal | Needs | Dated |
| --- | --- | --- | --- |
| B1 | رامي hands over 9,100 for the اي ستار ميد: Dr 1100 9,100 / Cr 2690 | | 14 Nov 2026 |
| B2 | Paid on his behalf 9,053: Dr 2690 9,053 / Cr 1100 | B1 applied | 15 Nov 2026 |
| B3 | مؤمن, cash 1,900: Dr 1100 1,900 / Cr 2695 | | 22 Nov 2026 |
| B4 | مؤمن, 250: Dr 1100 250 / Cr 2695 | | 19 Nov 2026 |

The B dates are the owner's, pinned per item in the registry at UTC midnight (SCRUM-1019 comments 26376 and 26377 for the dates, 26379 for the approval of every item, "موافق على كل البنود"). An earlier draft dated all four at the backup day, 29 Nov, as an assumption; that assumption is withdrawn.

B4 is written in the cash book as a transfer. It is posted to cash because the owner has not named a bank; the approval request asks.

**C. موسى ابو ديه's delivered deal.** The showroom paid السماحة 510, of which 310 is posted, and kept 100 from the customer. Both entries go to Sales Consideration Reductions 4180 with the finance company dimension, so the showroom's net contribution reads 310 + 200 − 100 = 410 whichever way the customer's 100 is described.

| Item | Journal | Needs |
| --- | --- | --- |
| C1 | 100 received from the customer: Dr 1100 100 / Cr 4180 | forward JE-N8CS8JYFAW still POSTED at 310 |
| C2 | A further 200 paid to السماحة: Dr 4180 200 / Cr 1100 | same |

**Left out: عمار الدريملي, 2,505.** His deal D-000018 is not delivered. A ledger entry now would be posted a second time when the deal reaches its forward step, and nothing short of a change to the forward door could prevent that. The 2,505 stays a known difference until the deal completes.

### Doors

Modelled on the SCRUM-987 module.

- `plan` (internal query): for every item, its state (`READY`, `APPLIED`, `UNDONE`, or `REFUSED` with the reason), the journal it would post, and cash 1100 and bank 1110 before and after. It also checks the registry against the database and reports any item it cannot match. This is the dry run.
- `apply` (internal mutation built from `convex/functions`, so the aggregate triggers fire): arguments `actorId`, a confirmation literal, `mode` (`rehearse` or `apply`), `direction` (`apply` or `undo`) and the list of approved item ids. `rehearse` performs every write and read-back, then throws, which rolls the transaction back. `apply` posts only the listed items, reads the ledger back and throws if a posted journal differs from the registry.

### Preconditions, checked at the door and again in the engine hook

- The organisation is the pinned Bloom Cars id.
- For an offset: the original event and journal exist with the pinned ids and number, are POSTED, and the cash line has the pinned side and amount; the original's date is on or after the opening date and its period is the one the offset lands in.
- For B and C: the listed prerequisite is applied; every customer, finance company or journal named by the item exists in this organisation.
- Apply is dated at the pinned date and needs that period OPEN. Undo is dated today and needs today's period OPEN, so an item can still be undone after November closes.
- The actor exists, is an active OWNER member and is not impersonating.

## Role policy

No public function is added and no role gains a permission. The doors are internal: only an operator holding the deployment's admin key can call them. The operator passes the owner's user id as `actorId`; it is recorded as `postedBy`, and the audit row for each item names the item, the original journal number and the Jira approval. The owner approves by item id in writing on SCRUM-1019 before any production run. This follows the SCRUM-987 record of 2026-11-24.

## Obligations this creates in existing code

1. **Reversing an original that carries an offset.** If an original were reversed as "never happened", cash would be restored twice. A shared check refuses the reversal and says to undo the offset first. It sits in `reverseAccountingEvent` and in `reverseEventIfPosted` before the period branch, because the deferred path would otherwise commit the cancellation and fail later in the outbox. The check reads correction events, not the registry, and stays after the registry is removed. A later refund, advance recovery or custody return is a new event, not a reversal, and is correct as it stands.
2. **Reversing a correction.** The generic reversal refuses `POST_CUTOVER_CORRECTION`. Undo is the only way.
3. **Permanent parts.** The event type, its journal labels and the reversal guard stay. Only the item registry and the two doors are removed by the follow-up.
4. **New accounts in the default chart.** 2690 and 2695 join `DEFAULT_CHART`, so new organisations get them, and the fixed lists that enumerate system keys or reserved codes gain entries. An organisation that already uses either code for something else is refused by `ensureSystemAccount`; Bloom Cars uses neither.

## Consequences

- After the fourteen items cash + bank is 16,438.500; with the owner's list A entered in the app, 17,849.000. That is 2,229.126 above the cash book: عمار's 2,505 not yet recorded, less 275.874 still unexplained (الاء 100.000, opening 70.724, the السماحة group 71.000, فرح / العون 34.150).
- Cash 1100 ends at +402.100 and bank 1110 stays at 16,036.400. The split between the two is not corrected: several receipts and payments were recorded as cash that went through a bank, and the owner has not given the split.
- Account 1900 ends at −6,270.400 and no door can clear it. `assertClassificationAccountUntouched` refuses once any line other than a late bank opening has touched 1900, so the opening-suspense classification is closed for Bloom Cars after the first offset, and period close will warn that suspense is open. Admitting these lines would change the SCRUM-1022 ruling; that is the owner's decision and is not made here.
- The offsets correct cash only. On the backup, the opening balance holds a 470 advance for one of the two employees and a 1,900 claim on رامي. If the 120 advance (A5) is part of that 470, the advance itself is recorded twice and the right correction is different; the approval request asks before A5 is approved. A partial offset (A7) cannot say which part of a later custody return is the pre-count part.
- An original that carries an offset cannot be reversed until the offset is undone, and an undo is final. No screen can undo; once the registry and doors are removed nobody can, so from then on these eight originals cannot be reversed at all. A partial offset (A7) blocks reversal of the whole custody entry.
- C1 and C2 carry the finance company but no deal or customer id. The deal economics frozen on موسى's sale keep showing a contribution of 310 while the ledger shows 410.
- The audit row names the item and "SCRUM-1019 owner approval", not the individual Jira comment; the per-item approval is the comment on SCRUM-1019.
- An item is refused while a reversal of its original waits in the accounting outbox (Seat 1 finding M1): applying over it would leave that reversal unable to finish.
- C1 and C2 stand on موسى's forward JE-N8CS8JYFAW. The same guard therefore refuses reversing that forward (void, reported-returned, unwind, outbox) while C1 or C2 is applied; the C events store the forward's event id for this. If السماحة ever returns the money, C1 and C2 are undone first, and after the registry is removed that needs an owner ruling (Seat 2 finding B2).
- The guard sees reversals only. A later cash-refund cost correction on the A1 vehicle is a new event and posts cash normally.
- 2690 and 2695 become reserved codes for every organisation. An organisation that already has a custom account on either code sees it leave the opening-allocation choices; check before onboarding a second tenant.
- Profit timing is not corrected: revenue and cost of the pre-count sales stay in November.

## Rehearsal on a copy of production, 2026-11-29

Run on a separate backend with no route to the internet, holding backup `autoflow-2026-11-29_0900Z.zip`. Production was not touched.

- Dry run: thirteen items READY against the real rows; B2 read REFUSED because the plan did not count B1 as planned before it (fixed afterwards).
- Rehearse mode posted all fourteen and rolled back; the journal count stayed 171.
- Apply posted fourteen journals. Cash 1100 402.100, bank 1110 16,036.400, together 16,438.500; trial balance 0.000; account snapshots equal journal sums for all 29 accounts; the bank aggregate tables and both bank components are identical to before; fourteen audit rows.
- A second apply returned the same journals. Undo of B1 while B2 stood was refused; A8 was undone, a second undo and a re-apply were refused.

## Verification planned at design time

- Failing-first backend tests through the functions-wrapped doors, asserting journal ids per item: each item posts the pinned journal; a second apply returns the same journal; rehearse leaves the database identical; apply → undo → apply refuses; an altered, reversed or missing original refuses; B2 before B1 refuses; a foreign dimension id refuses; a closed period refuses apply and still allows undo; the reversal guard refuses on both the direct and the deferred path with the registry emptied; trial balance, report eligibility, account snapshots and bank aggregates agree with the journal after every case.
- A rehearsal on a restored copy of the production backup, on a separate backend with no route to the internet. Every item must read READY there; an item the registry cannot match blocks the release.
- The owner's per-item approval, then the production run and a ledger read-back. Both are outside this change.

## Design attack, 2026-11-29

One reviewer seat, no implementation in front of it. All twelve findings were accepted except where noted.

| Finding | Disposal |
| --- | --- |
| F1 apply, undo and re-apply could collide on the engine's source lookup | Source id, versions and keys fixed above; batch is not an argument; undone is final. |
| F2 B and C items had no precondition | Prerequisites and dimension checks added. B4 stays on cash and is put to the owner. |
| F3 عمار's 2,505 would be paid twice at delivery | Item removed. |
| F4 the reversal guard depended on a registry that gets deleted | Guard reads the event payload; permanent parts named. |
| F5 the deferred reversal path would commit the cancel and fail later | Check added before the period branch. |
| F6 undo impossible after period close | Undo is dated today. |
| F7 1900 becomes a residual with no exit | Not fixed: needs an owner ruling. Stated as a consequence. |
| F8 the opening may already hold the non-cash side | Checked on the backup; A5 put to the owner. Not enforced in code. |
| F9 new account changes every organisation's chart; one account mixes two liabilities | Two accounts on unused codes; chart change stated. |
| F10 tests could pass with a wrong production registry | Registry self-check in `plan`; rehearsal on the backup is a gate. |
| F11 date guards | Added. |
| F12 audit gaps | Audit row carries item, original journal number and approval. |

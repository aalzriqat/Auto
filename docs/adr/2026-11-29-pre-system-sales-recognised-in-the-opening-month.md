# Sales made before the system started are recognised in the opening month's Profit & Loss

A dealership whose opening entry is dated mid-month has already sold cars in that month's earlier days. Their margin sits inside the opening entry's credit to Retained Earnings (3100), where the Profit & Loss report cannot see it, so the opening month reads worse than it was. [SCRUM-997](https://autoflowdealer.atlassian.net/browse/SCRUM-997). The command described here moves that margin from Retained Earnings into the month's result as sales and cost of sales. The figures, the organisation and the opening are inputs; nothing in the code depends on one organisation.

Decision. The owner put "November profit from before the system in the P&L" on the month-end list (work order of 2026-11-29, SCRUM-1006 comment 26332). The shape below was decided by the coordinating agent inside that order after a design attack (SCRUM-997 comment 26340); the owner has not yet supplied figures or named the second approver, and no recognition can be posted until two people act.

Invariant. Sales and cost of sales that the owner attests belong to the opening month's days before the system started, and whose margin sits inside the posted opening entry's Retained Earnings credit, are recognised in that month's Profit & Loss by exactly one posted, balanced journal per approved recognition: debit Retained Earnings for the margin, debit "Cost of sales before system start" (5190), credit "Sales before system start" (4190), dated at the opening entry's accounting date. The posted opening entry is never changed. Total equity (retained earnings plus net income) is unchanged. Live recognised margin never exceeds the opening entry's net credit to Retained Earnings. An approved recognition is undone only through the same two-person door, by a mirror journal at the same date.

What the system does not prove. The ceiling is only a ceiling: the opening credit may also hold profit of earlier months, and the system cannot tell which part belongs to the opening month. The attestation of the two people, not the system, carries the correctness of the two figures.

Role policy.

- Request, dismiss, approve, request undo, approve undo, dismiss undo: finance management (`MANAGE_FINANCE`). A support (impersonation) session is refused on every one of them. The acting person always comes from the session: no door accepts an actor as an argument, and a disabled account or an offboarding member is refused.
- Approval is by a different person than the requester; approval of an undo is by a different person than the undo's requester. The same person may approve a recognition and later request or approve its undo, as long as the undo's two people differ.
- The approver sends the figures and the window they were shown; a mismatch with the stored request is refused.
- A pending request, or a pending undo, can be dismissed by its requester or by any other authorised person.
- Readers (preview and status) need what the income statement needs to show cost rows: `VIEW_FINANCE` and `VIEW_COST_PRICE`.

Rules.

- The covered window is fixed by the server and stored: from the first day of the opening date's month up to, not including, the opening date. An opening dated on the first of a month has no such days and is refused.
- Sales and cost are whole positive minor units in the opening entry's currency, with sales above cost. A loss is out of scope and refused.
- One pending request per organisation. The request's opening must still be the organisation's current posted opening at approval. The opening date's period must be open, for approval and for undo; if it was closed in between, the exits are dismissing the request or reopening the period.
- The posting goes through the accounting engine. A proof hook re-derives the accounts, the three lines, the amounts, the date, the request's state, the opening and the ceiling from stored data, so no internal caller can post other figures. The generic reversal refuses both events.
- The two accounts are system accounts that refuse manual posting and refuse use as opening lines. A new organisation gets them with its default chart; an organisation whose chart predates them gets them at its first approval. They are not required chart keys. A clash with an existing account code is refused at preview and request.
- An opening void is refused while a request is pending. Once a recognition is approved its journal is ledger activity, and the existing rule then refuses the opening void for good, also after an undo.

Why two accounts and not the ordinary sales accounts. The operational sales and profit reports read sale rows, not the ledger, and must keep agreeing with accounts 4100 and 5100. Sales before the system started have no sale rows. Separate accounts keep that agreement and still give the right gross profit. A single "other income" line was rejected in the design attack as a dishonest presentation of what are sales and cost of sales.

Accepted differences.

- The sales and profit report returns the live recognitions of a period as a separate figure beside its sale-row totals (owner ruling of 2026-11-30, SCRUM-997 comment 26459: the month's net profit must be readable from the reports screen). It is never added into the sale-row totals, which keep agreeing with accounts 4100 and 5100, and it is withheld from a reader without finance view. The dashboard does not show a recognition. The ledger Profit & Loss remains the basis.
- The management settlement report's official net income includes a recognition. Distribution is off in the pilot and production has no settlement plan (read-only check, 2026-11-29).
- Other writers to Retained Earnings exist outside the opening and are not part of the ceiling.

Delivery. This record states the whole decision; each rule takes effect with the part that delivers it. Part A (merged): table, accounts, request, dismiss, preview, status, posting rule and hook, with approval an internal function that no client could call. Part B (this change): public approval, which takes the approver from the session and replaces that internal function, together with the undo pair and the second event, so no approved recognition exists without a way to undo it. With part B merged every rule above is in the code. Then one backend release. Part C: the screen, after the backend is deployed.

Known limits. convex-test serialises transactions, so nothing is claimed about two approvals at once; that rests on Convex's serialisable transactions and the state guard. The accounting basis (a mid-period conversion shows period-to-date sales and cost of sales rather than one net line) is the design reviewer's statement of recognised practice; IAS 1 paragraph 97 was confirmed only through an IFRS Interpretations Committee agenda paper, not the standard's text.

To roll back before approval, dismiss the request. After approval, undo it through the two-person door while the opening month is open.

## Net result only

Owner ruling 2026-11-30 (SCRUM-997 comments 26391 to 26394): the two people hold only the net result of the deals made before the system started, 4,393.700 JOD for 1 to 9 November, already inside the opening's credit to 3100. They will not supply sales and cost. The owner replaced that figure with 3,707.700 JOD later the same day (SCRUM-1019 comment 26457); the earlier request was dismissed and the recognition was approved at 3,707.700.

When the two people hold only the net result of the deals made before the system started, the request carries that net result and no sales or cost figure. Approval posts one balanced journal of two lines at the opening date: debit 3100 for the net result, credit a system revenue account of its own, 4191 "Net Result of Deals Before System Start". Nothing is posted to 4190 or 5190. A request is either sales-and-cost or net-only, never both. The ceiling, the two-person rule, the session rule, the states and the undo are unchanged; the undo's mirror is the two-line mirror. The income statement then shows the net result as one revenue line; the gross sales and cost of sales of those days are not shown anywhere, and the screen says so.

Invariant. Exactly one posted balanced journal per approved recognition, at the opening date. The live recognised amount (APPROVED and UNDO_PENDING, both shapes together) never exceeds the opening's net credit to 3100. An undo is exactly one mirror. The posted opening never changes. The actor comes from the session.

Shape. The public arguments stay flat and optional: `salesMinor` and `costMinor` as before (the existing call is unchanged), or `netResultMinor` alone; approval sends `expectedSalesMinor` and `expectedCostMinor`, or `expectedNetResultMinor`. A union argument would have changed the existing sales-and-cost call. Exactly one shape is valid, proved in the command, in the stored row (the three figure fields are optional and a row stores only the figures it was given), and again in the posting engine's payload and hooks: a net-only command against a sales-and-cost row, and the reverse, is refused. The margin the ceiling counts is the net result, or sales minus cost. No new error code: a bad shape is PRE_SYSTEM_FIGURES, a differing reviewed shape is PRE_SYSTEM_FIGURES_CHANGED, and a foreign account on 4191 blocks only a net-only request (PRE_SYSTEM_CODE_CLASH).

Impact map. Every place that assumed three lines or the two accounts: the payload schema and margin helper (preSystemRecognitionProof), the chart row and system key (preSystemChart, with the default chart and the opening account policy, where 4191 is UNSUPPORTED as an opening line), the posting rule, the ceiling sum, the code-clash check and the recognition hook (accounting/preSystemRecognition), the undo rule and its hook's expected line count, accounts and amounts (accounting/preSystemUndo), the request, approve, view and preview of openingPreSystemRecognition, the undo approval and its audit figures (openingPreSystemUndo), the stored row (schema), and the two refusal texts (English and Arabic). Account provisioning at first approval now follows the shape: a net-only approval creates only 4191.

Accepted difference. A net-only recognition gives the income statement one revenue line and no cost of sales for those days. The gross figures are not recorded anywhere; that is the owner's choice.

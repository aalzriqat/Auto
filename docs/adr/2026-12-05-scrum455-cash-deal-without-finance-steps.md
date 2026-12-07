# A cash deal runs without finance-only steps

A cash sale can be run as a deal: a finance application with no finance company (PR #971). That application still runs on the financed state machine, so finance-only concepts apply to it and can block or mislead it.
- Company document rules are required at approval and at finalize.
- The stage rail waits for an appraisal that never comes, so the web cockpit never offers the handover.
- A financier quotation or approved purchase amount can be recorded on it. Once recorded, handover and finalize demand an approved purchase amount that no cash door can supply, so the deal can only be cancelled.

[SCRUM-455](https://autoflowdealer.atlassian.net/browse/SCRUM-455)

Decision. One classifier decides that an application is a cash deal: no finance company, quote mode CASH or not recorded, and no financed sale plan. Every finance-only gate, stage and writer asks it.
- **Documents.** The owner ruled on 2026-12-05 (SCRUM-455 c26716) that a cash buyer owes no documents. For a cash deal, no document rule applies. No document row is created, none is required at approval or finalize, none is listed, and none can be added.
- **Stages.** Credit decision, appraisal, approved purchase and disbursement do not apply. After approval the live stage is the handover, then settlement.
- **Financier steps.** A financier quotation, appraisal, approved purchase amount, forward, receipt or disbursement is refused on a cash deal (`CASH_DEAL_NO_FINANCIER_STEP`). That includes a confirmed calculated quotation passed when the deal is opened.
- **Rejection.** Rejecting a cash deal is refused; it is cancelled instead. No lender decides a cash deal.

Financed and lease deals are unchanged.

Invariant. A single-car cash sale of a showroom-owned car runs end to end on a cash deal: open from a CASH quote, deposits, handover costs or the no-cost closeout, review and approval, balance approval if a balance remains, expected payment, handover, finalize.
- It never requires, lists or accepts a customer document.
- It never requires or accepts a financier quotation, appraisal or approved purchase amount.
- Its journal lines, report figures and commission amount equal those of the same sale completed standalone by the same salesperson.

Role policy. No permission changes.
- Review and approval keep their permissions and the self-approval rule (only a genuine owner may approve their own deal).
- Finalize keeps `confirm:finance_disbursement`.
- A production census on 2026-12-05 found that the managers and owners who close cash sales hold every permission the chain needs.

Consequences.
- A cancelled cash deal cannot be reopened from the same quote. Start a new quote. The old deposits wait for the manager's refund or forfeit decision, as they do today. Reopening is a separate, later decision.
- The deal's salesperson (whoever opened it) earns the commission at their own rate, as finalize does today.
- The no-cost closeout with an independent confirmation, the expected payment and the balance approval stay required steps.

Alternatives rejected.
- **A separate cash state machine:** it duplicates the deal lifecycle and its tests. One classifier on the existing machine is smaller.
- **Reopening a cancelled cash deal from the same quote:** the deposit holds, the cost lines and the custody of the cancelled deal would have to move with it, and each move has its own reversal and replay hazards.

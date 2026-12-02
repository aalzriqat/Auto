# A cash deal may close with an approved unpaid balance

Until now a cash sale completed only when deposits alone had paid its whole invoice (SCRUM-802 pay-first, `CASH_SALE_FULL_PAYMENT_PILOT_REQUIRED`). The showroom takes a part deposit (عربون), hands the car over and collects the rest later, so cash application deals stopped at finalize after the car had already left: no sale, no receivable, inventory and the deposit liability overstated. [SCRUM-968](https://autoflowdealer.atlassian.net/browse/SCRUM-968)

Decision. Pay-first stays the default. A cash application whose deposits do not cover the invoice may be handed over and finalized only under a balance approval. The approval records the server-computed terms (invoice, deposits applied, balance, deposit treatment) and the deal's single promised date, `expectedPaymentDate`, which a cash application may now register before handover. One shared function computes the terms for the request, the approval screen, readiness, handover and every completion gate. Completion consumes the approval, opens the receivable for exactly the balance, dates the invoice due on the promised date, and writes the legacy IN row for money actually received. The request, approve and cancel doors and the approved completion ship behind `CASH_SALE_APPROVED_BALANCE_PILOT_DISABLED`. Live on deploy, with that switch still disabled: the handover refusal for a part-paid cash application (an approval does not let the car go while the switch is disabled), the readiness reason `CUSTOMER_BALANCE_NOT_COVERED` in place of the older pay-first refusal text, and the two owner self-approval doors below. Until the switch is turned on, a part-paid cash application can therefore not be handed over in the system. Standalone sales follow later.

Invariant. A cash completion leaves invoice outstanding above zero only when exactly one APPROVED, unconsumed approval for that deal matches the terms recomputed inside the completing mutation, and that mutation consumes it. A cash application of a showroom-owned car with a recorded mode is handed over only when its balance is zero or so approved; consigned cars and applications with no recorded mode on either the application or its quote are outside this gate, as before. An approval is valid until the terms change or, before handover, the promised date passes; once the car has been handed over under it, a passed promised date no longer voids it (the car is already with the customer, so finalize should stay reachable; one known way it does not yet is listed under Known limits and must be closed before the switch is turned on) and the overdue balance shows in receivables aging. Validity is judged inside the mutation ([Convex OCC](https://docs.convex.dev/database/advanced/occ), [runtimes](https://docs.convex.dev/functions/runtimes)).

Role policy.
- Requesting needs the create-application permission. Approving needs `approve:requests` from someone other than the requester and the salesperson.
- The OWNER role, on a session that is not impersonated and on a cash deal only, may act for himself at every approval step of the deal: approve a balance on his own sale, approve his own application, and confirm his own no-cost closeout. Each is flagged on the row (`selfApprovedAsOwner` on the balance approval, `approvedAsOwnerSelf` on the application, `selfConfirmedAsOwner` on the no-cost closeout) and written to the audit log under its own action name. Financed deals keep the two-person rule, and the custodian check is unchanged: an owner who holds the deal's money is still refused.
- Impersonated sessions cannot request, approve or cancel.
- Once the car has been handed over, a balance request or approval can no longer be cancelled or replaced by a new request; a pending request can still be rejected.
- Voiding a sale-invoice receipt needs manage-finance and an open period. The owner may void a receipt he took himself; the row is flagged and the audit action is `VOID_OWN_SALE_INVOICE_RECEIPT` instead of `VOID_SALE_INVOICE_RECEIPT`.

Consequences.
- No new posting rule: AR carries the balance, deposits clear against it, revenue is recognised at completion ([IFRS 15](https://www.ifrs.org/issued-standards/list-of-standards/ifrs-15-revenue-from-contracts-with-customers/)).
- Commission accrues at completion but payroll pays it only once the sale invoice is settled. The shared owed rule is unchanged, so the Commission Payable reconciliation still matches the ledger.
- Second pull request (still dark, behind `SALE_INVOICE_RECEIPT_DOORS_PILOT_DISABLED` and the balance switch): the sale-invoice receipt doors accept cash sales only; a mistaken receipt is voided by `collections.voidSaleInvoiceReceipt`, which reverses everything the receipt wrote and refuses a reconciled cashier day; cancelling a closed cash application with collections keeps the money as customer credit, refunded only through the existing approved-refund doors and never paid out in cash. After handover under a live approved balance, no door may change the approved terms (deposits through the shared deposit chokepoint, and the promised date through `correctExpectedPayment`); cancelling the application stays possible, and finalize stays reachable.
- No balance limit; the approver judges.

Known limits.
- Consigned cars, trade-ins, tax and fees, and multi-vehicle deals are still refused.
- The sale is dated at finalize, not at handover.
- Owner self-approval needs the deal's mode to be CASH, read from the application or, when the application carries none, from its quote; an application where neither carries a mode does not qualify.
- The handover gate, the readiness check and the completion gate all stand down when the older pay-first switch is off, so they are enforced wherever pay-first is (production has it on).
- Receipts still awaiting activation at period close are listed as a warning, not activated.
- A commission whose sale invoice position cannot be proven stays held; nothing surfaces such a hold yet.
- The two limits recorded for the first pull request are closed in the second: the promised date can no longer be corrected after handover under an approval, and it is compared by the organisation's calendar day. After handover the readiness check names the new reason `CUSTOMER_BALANCE_NOT_COVERED_AFTER_HANDOVER`.
- Not yet proven locked after handover, to settle before the switch is turned on: `cancelOpeningRefundReservation`, `recordBankReturn`, custody recovery and the opening-balance void. The end of the promised day is still computed in UTC. A commission already paid stays paid if the receipt that settled the sale is later voided. Commissions held until the sale is paid are listed by `listHeldCommissions` (a read, no screen yet).

Alternatives rejected.
- Turning pay-first off: it would also allow extras and unlinked receipts, with no way to collect the balance.
- A ceiling instead of exact terms: it hides changes the approver did not see.
- Keying the approval on the quote: two promised dates and a request control the owner's screen does not show.
- Holding commission accrual rather than payment: it breaks earned-time recognition.
- A cron that expires approvals: a query's frozen clock goes stale, and only the mutation decides.

To roll back, set `CASH_SALE_APPROVED_BALANCE_PILOT_DISABLED` back to `true`. Approvals already given stop counting at handover, readiness and completion; a car already handed over under one then needs the switch on again to finalize: no further money can be taken after handover while the receipt doors are also off (deposits are refused once the car has left). Sales already completed with a balance keep their receivable and stay collectable while the receipt doors are on.

Owner rulings behind this record (SCRUM-968, 2026-12-02): cash deals must work with no blockers; the owner may approve for himself at every step of a cash deal and it is recorded. Decisions taken within those rulings and recorded on the ticket: validity as above, commission payable on settlement, collected money kept as customer credit on cancel, no balance limit, application path first.


# November 2026 is closed by one pinned, owner-approved entry set

The showroom ran November 2026 partly outside the system: salaries, advance recoveries, commissions and the partners' profit split were paid in cash on 30 November and never entered, the payroll engine could not enter them as paid (it dates everything "now", recovers a whole advance, and cannot pay a commission that predates the system), and the owner's own month-end sheet ends at figures the ledger does not reach. The owner ruled the two closing figures and every payment; this record says how they enter the books. [SCRUM-1083](https://autoflowdealer.atlassian.net/browse/SCRUM-1083)

Decision. One internal, one-time door for this organisation only writes the November close in a single transaction, dated at the last instant of 30 November 2026 in fiscal period 2. It does not call the payroll lifecycle and does not change it. It writes a PAID November payroll run with seven items at pinned figures, the advance and recovery rows pinned by id, the commission paid-stamps, three profit-to-capital movements and two partner draws, and posts each through the existing posting hooks with an explicit date. Entries with no existing source family post through a new registry-proven close-entry event: the payload must equal a registry row exactly, and reversing one is refused. A plan query shows the full projection; rehearse applies everything, reads it back, then throws so nothing commits.

Identified causes are entered as themselves:
- the 1.000 placeholder commission on deal 20 is waived against commission expense, no cash;
- an advance of 150 never entered;
- commissions of 540 earned before the system started, never in the opening balance, are paid from cash against retained earnings (a prior-period correction, not a November expense);
- a duplicate expense of 65 is reversed in November, and its misdated December reversal is cancelled in December.

The remainder is one visible entry, "November 2026 close adjustment, owner-approved": cash 386.474 and a dedicated account 1910 "November 2026 Close Difference (Unexplained, Owner-Approved)" 1,649.223 against Other Income 2,035.697. Account 1910 is an asset with a debit balance, no manual posting, created by the door from a definition kept in the one-time module and never added to the default chart, so no other organisation receives it. Opening Balance Suspense is not touched, so it stays classifiable. Period close warns while 1910 is not zero. The 6300 (General Expense) baseline at 30/11 was re-read from production on 2026-12-04 as 3,202.081 (the first pin said 3,202.080, a one-fils slip in that single pin); the November profit-and-loss total of 4,410.303, and so the adjustment amounts above, are unchanged, and 6300 closes at 3,137.081.

The partner whose 1,500 share is added to what the showroom owes him: his existing opening dues row is increased through a registry-proven event, Dr Retained Earnings / Cr Due to Partners, resolved through the opening source of that row. The increase counts only while proven: event posted, journal posted and not reversed, lines exact, date equal. A failed proof makes the payable unavailable, never smaller. Its reversal is refused at both reversal entry points. The amount is then payable through the existing supplier-payable payment doors.

Invariant. After the door, and only then: November net profit is exactly 4,762.000 and cash box plus banks exactly 10,363.474; every journal the door wrote is POSTED with the pinned date and period; commission payable and salaries payable are zero; advances, partner capital, commission payable and supplier payables each agree with the ledger; the balance sheet balances at 30 November and 1 December. The door refuses before writing if any pinned starting figure has moved, and rolls back if any read-back fails. A second apply writes nothing.

Role policy. Internal function only, no public door. The actor is the pinned OWNER user; the door checks that he holds the OWNER role itself and writes one audit row listing the journal number of every entry it posted. The owner is one of the seven paid employees; his recorded instruction covers that. Partner profit distribution stays switched off for the pilot; the door reaches the private movement function only through a wrapper that accepts registry items.

Consequences.
- Cash on Hand alone reads negative at 30 November because the owner's own bank-to-cash transfer is dated 1 December; cash plus banks is exact. His entry is left as he dated it.
- Payslips for three employees understate the pre-system commission share: payroll items have no field for it.
- November is not period-closed by the door.
- The door depends on the balance-sheet fix for contra accounts (SCRUM-1084, on main): its read-back runs the balance-sheet report's own calculation at 30 November and 1 December and refuses unless both balance, and partner draws would leave that report unbalanced without the fix.
- December payroll is untouched and still has the engine's limits; the payroll redesign owns that.

The payroll and advance events the close writes (PAYROLL_ACCRUED, PAYROLL_PAID, EMPLOYEE_ADVANCE_PAID, EMPLOYEE_ADVANCE_RECOVERED) share their event types with ordinary payroll, so their type cannot refuse a reversal. Invariant: no door reverses an occurrence the close wrote, and every ordinary occurrence of the same types still reverses as before. The engine identifies a close occurrence by following its source to the payroll item, advance or recovery row and finding the close instant in that row's persisted columns; the instant is in the past, so no later write can carry it. The refusal (NOVEMBER_CLOSE_OCCURRENCE_NOT_REVERSIBLE) runs before any write in the shared reversal engine, the workflow reversal and the pending-reversal queue, so every caller reaches it. A second apply stays a no-op rather than an error: once no door can reverse these events, a reversed close occurrence cannot arise through the application.

Alternatives rejected.
- Driving the payroll engine: needs lasting changes to code that is being redesigned.
- Journals only: nothing is marked paid, so the payroll sweep, the commissions page and the commission reconciliation reopen.
- The unexplained remainder on Opening Balance Suspense: it blocks later classification of the opening.
- A new kind of payable row for the partner's share: it changes the meaning of every opening/native check.
- A separate increments table: the posted event already proves the increase.

Owner rulings behind this record (SCRUM-1083, 2026-12-01 and 2026-12-02): the payments per employee, the equal three-way split of 4,762, the two cash draws of 1,500, the third partner's 1,500 added to his dues, the remainder to capital, the two closing figures taken as final with one visible adjustment, and advance approval to apply the plan if the system's own dry run reaches exactly those figures with only the ruled entries and the adjustment.

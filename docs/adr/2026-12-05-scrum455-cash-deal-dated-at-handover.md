# A cash deal's sale is dated at the vehicle handover

A cash deal that closes through a finance application was dated at its legal invoice date, or at the moment it was finalized when it had none (`financedSaleRecognitionDate`). A financed deal on the server-derived plan is already dated at the handover. Under the approved unpaid balance (SCRUM-968) a cash car can be handed over on 30 November and finalized in December, so the sale, its revenue and its cost of sale would land in December while the car left in November. [SCRUM-455](https://autoflowdealer.atlassian.net/browse/SCRUM-455)

Decision. A cash application is recognised on `vehicleHandoverAt`, with the same checks the financed plan already applies: the handover must be registered, and it must be a real past instant no later than the finalize time. A missing or invalid handover refuses the finalize with nothing written. Financed deals are unchanged. The standalone cash completion (`sales.completeFromQuote`, `completeDraft`, `create`) is unchanged: it hands over and completes in one step, so its sale date is already the handover.

Invariant. A completed cash application's sale date, and every journal line its finalize posts for the sale (revenue, cost of sale, inventory, deposits applied to the invoice, the receivable and the commission), fall on the vehicle handover instant. What is decided or paid at finalize itself is dated at the finalize instant: a deposit refunded to the customer (when the cash moves) and a deposit forfeited (when the forfeiture is decided). Finalize refuses before writing when that instant falls in no open period. A handover that is missing, is not a real past instant, or falls in a period that is not open makes closing readiness report BLOCKED (`RECOGNITION_HANDOVER_INVALID`, `RECOGNITION_PERIOD_NOT_OPEN`), and finalize refuses before its first write. Revenue is recognised when control of the car passes to the customer, and physical possession is an indicator of that ([IFRS 15.38](https://www.ifrs.org/issued-standards/list-of-standards/ifrs-15-revenue-from-contracts-with-customers/)).

Role policy. No change: finalize keeps its existing permission and authority checks.

Consequences.
- The period check runs on the handover date. A cash deal handed over in a period that has since been closed can no longer be finalized: readiness reports it and finalize refuses before writing anything. Finalize such deals before the period is closed.
- The movement-period check looks at the treatment the closer chooses (refund or forfeit), not at whether a deposit is actually held, and it accepts only an OPEN period, not a CLOSING one. Both are deliberate fail-closed choices: the refusal comes before any write and says what to do. Closing readiness cannot see the chosen treatment, so the screen can say ready while finalize refuses on this check.
- Financed deals on the server-derived plan still date a deposit refund at finalize at the handover; aligning them is a separate decision.
- A legal invoice date recorded on a cash application no longer moves its revenue. It stays on the row as a document fact.
- Production has no open cash application today (census 2026-12-05: the two cash applications, deals 7 and 26, were cancelled), so no historical row changes meaning.

Alternatives rejected.
- Refuse a finalize that crosses a period boundary: it strands a car that has already left, and the December close would still miss it.
- Keep the invoice date: an invoice can be issued days after the car leaves, and the reports would then disagree with the handover the approval and the commission rely on.

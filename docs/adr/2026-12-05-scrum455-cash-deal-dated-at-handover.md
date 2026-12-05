# A cash deal's sale is dated at the vehicle handover

A cash deal that closes through a finance application was dated at its legal invoice date, or at the moment it was finalized when it had none (`financedSaleRecognitionDate`). A financed deal on the server-derived plan is already dated at the handover. Under the approved unpaid balance (SCRUM-968) a cash car can be handed over on 30 November and finalized in December, so the sale, its revenue and its cost of sale would land in December while the car left in November. [SCRUM-455](https://autoflowdealer.atlassian.net/browse/SCRUM-455)

Decision. A cash application is recognised on `vehicleHandoverAt`, with the same checks the financed plan already applies: the handover must be registered, and it must be a real past instant no later than the finalize time. A missing or invalid handover refuses the finalize with nothing written. Financed deals are unchanged. The standalone cash completion (`sales.completeFromQuote`, `completeDraft`, `create`) is unchanged: it hands over and completes in one step, so its sale date is already the handover.

Invariant. A completed cash application's sale date, and every journal line its finalize posts, fall on the vehicle handover instant. Revenue is recognised when control of the car passes to the customer, and physical possession is an indicator of that ([IFRS 15.38](https://www.ifrs.org/issued-standards/list-of-standards/ifrs-15-revenue-from-contracts-with-customers/)).

Role policy. No change: finalize keeps its existing permission and authority checks.

Consequences.
- The period check runs on the handover date. A cash deal handed over in a period that has since been closed can no longer be finalized: the posting is refused by the existing period guard. Finalize such deals before the period is closed.
- A legal invoice date recorded on a cash application no longer moves its revenue. It stays on the row as a document fact.
- Production has no open cash application today (census 2026-12-05: the two cash applications, deals 7 and 26, were cancelled), so no historical row changes meaning.

Alternatives rejected.
- Refuse a finalize that crosses a period boundary: it strands a car that has already left, and the December close would still miss it.
- Keep the invoice date: an invoice can be issued days after the car leaves, and the reports would then disagree with the handover the approval and the commission rely on.

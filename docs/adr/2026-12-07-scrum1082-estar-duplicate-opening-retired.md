# The duplicated E-Star opening row leaves stock with one ledger correction

The E-Star (اي ستار فل) was counted twice when production went live.
- Row A (mx7v752jxqb2201wjqkxp923k98j0y2r) is an opening-stock row at 9,250, imported on 10 Nov.
- Row B is the same physical car, acquired again on 14 Nov at 9,250 and sold through deal 23.

SCRUM-1019 item A1 (event jd725cdrgxzmjjbc0tcma27ke18k4gp0) already restored the cash that the duplicate acquisition paid out: Dr Cash on Hand / Cr Opening Suspense 9,250. What is still wrong:
- Vehicle Inventory (1400) is overstated by 9,250, because row A is AVAILABLE.
- Opening Suspense (1900) holds the matching 9,250 credit.

[SCRUM-1082](https://autoflowdealer.atlassian.net/browse/SCRUM-1082). Owner approval: SCRUM-1082 c26750. Design decisions: c26752.

Decision. A new permanent engine event, `OPENING_STOCK_DUPLICATE_RETIRED`, posts Dr Opening Suspense 9,250 / Cr Vehicle Inventory 9,250. The credit carries the vehicle dimension of row A. The event is dated 2026-11-14T14:00:53.424Z, the instant of the duplicate acquisition and A1. Row A moves to ARCHIVED, writing only status, updatedAt and updatedBy. The correction runs once, through a pinned one-time door with three modes:
- plan: read-only, with the full tie-out;
- rehearse: a dry run that writes nothing;
- apply: posts the event and archives row A.

Invariant. After apply, every as-of date from 14 Nov onwards shows exactly one E-Star in Vehicle Inventory, and A1 and this event net to zero on Opening Suspense. Nothing else changes:
- Cash on Hand is not posted again.
- Deal 23's sale and its 9,250 cost of sale are untouched.
- The 30 Nov balance-sheet totals are unchanged; only the 1400 and 1900 lines move.
- A second apply writes nothing.

Guards.
- **Drift.** The door refuses if any pinned fact has drifted: rows A and B (status, cost, VIN, opening links), deal 23's sale and its cost journal, A1 being POSTED and not undone, no live commitment on A, the inventory tie-out, the period being OPEN, and the 1400 and 1900 balances.
- **Reversal.** Reversing the event is refused at every reversal entry point, with its own error code (EN and AR).
- **Reversing A1.** Once this event exists, reversing A1 is refused, so cash is never left double-restored.
- **Restoring A.** Restoring row A out of ARCHIVED is refused once this event exists.

Role policy. The door is an internal, owner-approved, pinned one-time correction. It is not offered in any screen, and no permission changes.

Consequences.
- Daily positions for 14–29 Nov that were viewed before the apply will change.
- The November close door (SCRUM-1083) is already applied. Its plan query will show a pin drift on 1900; that is expected.
- The legacy cashbook still shows the "Purchase of vehicle" OUT 9,250 row. This is a ledger-only fix; the cashbook row is a follow-up ticket.

Alternatives rejected.
- **Reverse the duplicate acquisition:** refused while A1 stands, and it would restore cash twice.
- **Soft-delete row A:** it breaks the opening allocation readback.
- **A manual journal or POST_CUTOVER_CORRECTION:** neither may post to 1400 without a cash leg.

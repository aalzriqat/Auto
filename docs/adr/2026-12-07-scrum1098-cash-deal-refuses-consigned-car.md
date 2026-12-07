# A cash deal cannot be opened for a consigned car

Addendum to `2026-12-05-scrum455-cash-deal-without-finance-steps.md`.

That ADR's invariant covers a single-car cash sale of a showroom-owned car. The web wizard hides "Open cash deal" for a SOURCED (consigned) car (PR #978). The server does not: `createFromQuote` accepts a CASH quote for a SOURCED car, so a direct API call can open a deal the design never covered. A consigned car's economics are never sale price minus cost. The cash balance approval already treats a SOURCED car as out of scope.

[SCRUM-1098](https://autoflowdealer.atlassian.net/browse/SCRUM-1098)

Decision.
- **SOURCED refusal.** `createFromQuote` refuses a cash deal whose vehicle is SOURCED. The refusal is coded (`CASH_DEAL_SOURCED_VEHICLE_REFUSED`), has EN and AR text, and is thrown before anything is written. "Cash deal" means the existing classifier (`isCashDealApplication`); nothing else decides it.
  - A financed or lease deal on a SOURCED car is unchanged.
  - A standalone cash sale of a SOURCED car (Submit Sale) is unchanged.
- **Coded refusals.** The three uncoded refusals in `createFromQuote` get codes with EN and AR text. The English text does not change.
  - more than one vehicle on the quote;
  - an application already exists for the quote;
  - the vehicle already has an active application.
- **Trade-in, tax, fees, warranty and GAP.** A quote carries none of these, and a cash deal's invoice is the quote price. So `createFromQuote` has nothing to refuse, and the completion's existing pilot refusal (`CASH_SALE_TAX_FEES_WARRANTY_REFUSED`) still applies at finalize. No change.

Invariant. No cash deal exists for a SOURCED car: every path that creates a cash deal (an application `isCashDealApplication` classifies as cash) refuses a SOURCED vehicle server-side, with a localized message, and writes nothing. A MANUAL_FINANCE_COMPANY deal also has no `companyId`, but it is financed, so it is not refused.

Today `createFromQuote` is the only writer of `financeApplications`. A car cannot change from STOCK to SOURCED while the pilot switch `VEHICLE_OWNERSHIP_CHANGE_PILOT_DISABLED` holds. Before that switch is lifted, the ownership-change door must refuse a car with a live cash deal. Financed and lease deals and standalone cash sales behave as before.

Role policy. No permission changes. The refusal applies to every role, the owner included.

Consequences.
- Staff selling a consigned car for cash use Submit Sale, as they do today.
- Production holds two cash applications, both CANCELLED (read-only check, 2026-12-07). One was opened for a SOURCED car that was later sold another way. A cancelled application holds nothing, so no live row violates the invariant, and nothing is migrated.

Alternatives rejected.
- **Support consigned cars on a cash deal:** the settlement to the consignor, the commission base and the balance approval would each need their own design and certification. That is out of the pilot scope.
- **Keep the client-only hide:** a hidden button is not a server-side block (pilot gate, SCRUM-760 decision B).

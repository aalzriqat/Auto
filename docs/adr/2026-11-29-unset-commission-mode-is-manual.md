# An organisation that never chose a commission mode is MANUAL

Before this decision an organisation with no stored commission mode behaved as `AUTO_MEMBER`: completing a sale accrued a commission from the salesperson's member rate without anyone deciding it. [SCRUM-778](https://autoflowdealer.atlassian.net/browse/SCRUM-778).

Decision (owner, 2026-10-07, confirmed 2026-10-28 as ruling 6 of SCRUM-760 comment 23812 and SCRUM-778 comment 23819). No stored mode means MANUAL. An automatic mode (`AUTO_MEMBER`, `AUTO_TIERS`) applies only after an explicit, stored, audited choice. Nothing is migrated: the mode is resolved when it is read, by one function (`effectiveCommissionMode` in `convex/utils/commissionMode.ts`), and the mobile app mirrors the same default.

Invariant. A sale accrues an automatic commission, and its journal, only when the organisation has stored an automatic mode. With no stored mode: completion leaves the commission undecided, recalculation is refused, a manager's entry accrues once, payroll clears only that payable, and every reader and screen shows MANUAL. Commission amounts, accruals and payroll rows that already exist are not changed by the default changing.

Role policy. Nothing in the permissions changes.

- Only the organisation owner changes the mode, through `orgSettings.setCommissionMode`, which writes an audit row. A switch to MANUAL from a stored automatic mode stays refused while a completed sale's commission is still owed (SCRUM-853).
- Entering or correcting a sale's commission amount, and recalculating it, need the manage-commissions permission (`sales.setCommissionAmount`, `sales.recalculateCommission`). A paid commission cannot be changed; a cancelled sale cannot be given one.
- Readers keep their existing view permissions.

Consequence for past rows of an organisation that never stored a mode. A commission that was accrued automatically before this change and is still unpaid becomes correctable by a member with the manage-commissions permission, because MANUAL allows a completed sale's commission to be changed; the correction posts one compensating `COMMISSION_ADJUSTED` event for the difference. Before, such a row was locked. The owner's words on 2026-10-28 were "Leave past accruals as they are" (no migration, no write to them). That a manager may correct them afterwards is the recorded reading of that decision (SCRUM-778 comments 23846 and 26346), not his sentence. Organisations with an automatic mode stored keep the lock. The default flip does not run the SCRUM-853 check that an explicit switch to MANUAL runs; that is accepted here because the flip is not a choice anyone makes and there is no moment at which it could be refused.

Rehearsal. Case S853 (the SCRUM-853 lock) needs an automatic mode. It now proves on the real backend that the certification organisation starts as MANUAL, stores `AUTO_MEMBER` through the owner door, and continues. The harness change landed first as its own pull request (PR 932), because the trusted rehearsal runs main's harness against a pull request's backend.

Known limits.

- Mobile bundles built before this change show `AUTO_MEMBER` as selected for an unset organisation, and a bundle from before the dedicated mode door resends `AUTO_MEMBER` with a general-settings save, which is refused. Nothing automatic is accrued in either case; a new bundle is needed for a correct screen.
- A commission on an unset organisation that sits in an approved, unpaid payroll run can still be corrected. By a reviewer's reading of `convex/payroll.ts` (not tested here), `payRun` re-reads the amount and checks the ledger, so the ledger stays consistent, but the approved item's preview figure can be stale. This path existed for MANUAL organisations before; it is newly reachable for unset ones.
- The deprecated `listCommissions` read no longer lists uncomputed completed sales for an unset organisation. Current web and mobile use the paginated read.
- Four code comments still say an unset organisation stays `AUTO_MEMBER` (`convex/orgSettings.ts`, the commissions page, the team page). Editing those files makes contract-skew evidence stale, so they are corrected with the next evidence renewal.
- The "you can automate this" hint for owners and managers that the owner asked for on 2026-10-07 is not built.
- Purchase and execution commissions (SCRUM-783) are out of scope; the same default applies to them when they exist.

Production at the time of the decision's implementation (read-only check, 2026-11-29): the one live organisation stores `MANUAL` explicitly, so no behaviour changes there.

To roll back, set `DEFAULT_COMMISSION_MODE` (and the mobile mirror) back to `AUTO_MEMBER` and loosen S853's starting assertion first, in the same order as it was tightened. An organisation that wants automatic commissions does not need a rollback: its owner chooses the mode.

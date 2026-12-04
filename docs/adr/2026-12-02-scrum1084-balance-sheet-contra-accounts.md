# A balance-sheet section total subtracts its contra accounts

The balance sheet signed every account toward its own normal side and then added the accounts of a section. An account whose normal side is opposite to its section (Partner Drawings 3300, equity with a debit balance; Accumulated Depreciation 1510, an asset with a credit balance) was therefore added where it must be subtracted: a partner draw of 100 raised equity by 100 instead of lowering it, and the report declared itself unbalanced by twice the amount. Production held no line on either account, so the defect was latent; the first partner draw would have exposed it. [SCRUM-1084](https://autoflowdealer.atlassian.net/browse/SCRUM-1084)

Decision. A section total is the sum of each account's balance signed toward the section's side, taken from the same account-type table that forces a custom account to follow its type. The four section totals and net income use one helper. Posting, the ledger and the schema do not change, and no stored figure is rewritten.

Invariant. At every date, assets equal liabilities plus equity plus net income, and a contra account reduces its own section.

Role policy. None changes: the report keeps its existing read permission.

Consequences.
- Each contra row still carries its own-side balance as a positive number, so the rows of a section no longer add up to its total on screen until the screen marks contra rows as deductions. That screen change is a separate change and must land before a partner draw is recorded in production: an ordinary draw is an enabled door today.
- A custom account whose normal side differs from its type is now treated as contra. The chart already refuses to create one.
- The income statement has the same pattern but no contra income or expense account exists and none can be created; it is left as is.

Alternatives rejected.
- Flipping the normal side of 3300 and 1510 in the chart: it changes how every ledger view presents them and rewrites what existing rows mean.
- Routing every report through the helper: the income statement sums by type and no income or expense account has a side opposite to its type (the live chart was read on 2026-12-02: only 3300 and 1510 differ); the partner-capital reconciliation already nets capital and drawings.

Amendment 2026-12-04, the contra flag. [SCRUM-1086](https://autoflowdealer.atlassian.net/browse/SCRUM-1086) decision c26671, under SCRUM-760 gate item 1 (the enabled Accounting is correct and truthful): every balance-sheet row carries `isContra`, true exactly when its section total subtracts the row. `isContraToSection` in `sectionSignedBalance.ts` decides both the flag and the sign, so they cannot disagree. Today only 3300 and 1510 are contra. The field is additive: no figure, total or permission changes, and role policy is unchanged. The screen marker is the second change; no partner draw is recorded in production until both are deployed.

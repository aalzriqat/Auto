# Cash receipts and payments report (SCRUM-1045)

Status: accepted for implementation, backend only. The screen is a second PR.

## What it is

A read-only report of money in and money out over a period, for the cash account and for each bank account, one currency at a time. Query: `accountingCashFlow.cashReceiptsAndPayments`. It writes nothing and adds no table, schema field or posting rule. The name is "Cash receipts and payments" because it lists ledger receipts and payments; it is not an indirect-method cash flow statement. Days are UTC days, the same bounds as the other statements.

## Invariant (checked inside the query, integer minor units)

For one account, one currency and one period `[from, to]`:

1. opening + money in - money out = closing;
2. closing is the ledger balance of that account at `to`, from the same authority the Balance Sheet and the bank book balance use (snapshots for closed periods, bounded line sums for the open one);
3. opening is that authority's balance at `from - 1 ms`;
4. the lines are exactly the POSTED or REVERSED journal lines of that account dated inside the period, each once, with its line id.

If any of this cannot be proven inside the read budget, that account is WITHHELD with a reason. The report never shows a partial, truncated or estimated figure. The combined figure is shown only when every account of the currency is OK and the sum of the banks equals the bank control account total.

## Who may read

Same rule as the statements: `STATEMENT_PERMISSIONS` (view finance and view cost price) plus the accounting feature. Payroll and commission lines are returned only to a caller who also holds view payroll or view commissions respectively; anyone else gets the group total only (the group is marked restricted). The decision is made on the server.

## What is withheld, and why

`OVER_LIMIT` too many lines in the period (choose a shorter period); `PROOF_TOO_LARGE` the opening or closing balance cannot be proven inside the read budget (choose whole calendar months, which use snapshots); `UNATTRIBUTED_GL_ACTIVITY` a bank line without bank attribution withholds every bank of that currency (cash is still shown; the first such date and the count are returned); `BALANCE_HISTORY_INCOMPLETE` the balance history cannot be verified; `CASH_ACCOUNT_AMBIGUOUS` / `BANK_ACCOUNT_AMBIGUOUS` the control account is not unique; `NOT_RECONCILED` the equality above failed; a pending financial reset withholds the whole report.

## What is not in the report

Cheques in hand and under collection, employee custody, payment clearing, uncleared register cheques, drawer variance. Events queued or failed in the posting outbox are not ledger money; the report returns a count of them ("not yet posted") so the reader knows the ledger may be behind. A bank's stored `openingBalanceMinor` is never added. Entries that cannot be classified are shown as their own visible group, never as "Other".

## Transfers between own accounts

Treasury transfers and cash drawer deposits appear on each account as "Transfers between own accounts"; direction comes from the debit or credit side of the line. In the combined figure they are their own row and are excluded from money in and money out.

## Limits

Every query is inside Convex's documented limits (32,000 documents scanned, 16 MiB read, 4,096 database calls, 1 second; https://docs.convex.dev/production/state/limits). The module holds a written budget with sub-budgets, counts scanned lines, and checks transaction headroom before reading entries. The budget numbers are design values, not measured on a real deployment; calibration belongs to the release rehearsal.

## Regression records

The report is read-only and posts nothing, so no certification-oracle row is added. Its four money and two permission scenarios are recorded under regression/scenarios/ against matrix row SCRUM-1045-cash-receipts-and-payments and the owner ruling SCRUM-1006#c26383.

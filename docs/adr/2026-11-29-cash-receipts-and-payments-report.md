# Cash receipts and payments report (SCRUM-1045)

Status: accepted for implementation, backend only. The screen is a second PR.

## What it is

A read-only report of money in and money out over a period, for the cash account and for each bank account, one currency at a time. Query: `accountingCashFlow.cashReceiptsAndPayments`. It writes nothing and adds no table, schema field or posting rule. The name is "Cash receipts and payments" because it lists ledger receipts and payments; it is not an indirect-method cash flow statement. Days are UTC days, the same bounds as the other statements.

## Invariant (checked inside the query, integer minor units)

For one account, one currency and one period `[from, to]`:

1. opening + money in - money out = closing;
2. closing is the ledger balance of that account at `to`, from the snapshots and lines the Balance Sheet and the bank book balance read (snapshots for closed periods, bounded line sums for the open one; the cash side uses the control-account variant of the Balance Sheet reader, and tests pin the two equal);
3. opening is that authority's balance at `from - 1 ms`;
4. the lines are exactly the POSTED or REVERSED journal lines of that account dated inside the period, each once, with its line id.

If any of this cannot be proven inside the read budget, that account is WITHHELD with a reason. The report never shows a partial, truncated or estimated figure. The combined figure is shown only when every account of the currency is OK and the sum of the banks equals the bank control account total. When the bank side cannot be checked at all (more than 50 bank rows so they cannot all be listed, a bank control account that is not unique, or its total unproven) it is returned as a withheld bank row and the combined figure is withheld; it is never silently absent.

## Who may read

Same rule as the statements: `STATEMENT_PERMISSIONS` (view finance and view cost price) plus the accounting feature. Payroll and commission lines are returned only to a caller who also holds view payroll or view commissions respectively; anyone else gets the group total only (the group is marked restricted). The decision is made on the server.

## What is withheld, and why

`OVER_LIMIT` too many lines in the period (choose a shorter period); `PROOF_TOO_LARGE` the opening or closing balance cannot be proven inside the read budget (choose whole calendar months, which use snapshots); `UNATTRIBUTED_GL_ACTIVITY` a bank line the listed banks cannot own (no attribution, or attribution to a bank of another currency or organisation) withholds every bank of that currency (cash is still shown; the count and the earliest such date inside the period are returned, and the date is empty when every such line is dated before the period); `BALANCE_HISTORY_INCOMPLETE` the balance history cannot be verified; `CASH_ACCOUNT_AMBIGUOUS` / `BANK_ACCOUNT_AMBIGUOUS` the control account is not unique; `NOT_RECONCILED` the equality above failed; a pending financial reset withholds the whole report.

## What is not in the report

Cheques in hand and under collection, employee custody, payment clearing, uncleared register cheques, drawer variance. Events queued or failed in the posting outbox are not ledger money; the report returns a count of them ("not yet posted") so the reader knows the ledger may be behind. A bank's stored `openingBalanceMinor` is never added. Entries whose event cannot be classified are shown as their own visible group, UNCLASSIFIED. The shared family map is used as is, so the one known event type POST_CUTOVER_CORRECTION appears in the group "Other"; I chose to correct this sentence, not to add a group, because that map is shared with the ledger screens and a new family would change them. The screen must show "Other" as a normal group.

## Transfers between own accounts

Treasury transfers and cash drawer deposits appear on each account as "Transfers between own accounts"; direction comes from the debit or credit side of the line. In the combined figure they are their own row and are excluded from money in and money out.

## Limits

Convex's documented limits per query are 32,000 documents scanned, 16 MiB read, 4,096 index ranges (calls to `db.get` and `db.query`) and 1 second of user code (https://docs.convex.dev/production/state/limits). Neither that page nor the query-functions page says whether reads made inside a component count toward the caller's limits.

What is counted: the header of `convex/accountingCashFlow.ts` holds a written budget of at most 3,520 calls against 4,064 (fixed reads, control proofs, bank proofs, line ranges and per-entry reads). What is not counted: the Aggregate component reads inside `computeBankBalances` (up to 2,048 bucket ranges per call, two calls) and the reads that run without a count of their own. Transaction headroom (`hasReadHeadroom`) is asked before the outbox reads, each line range, every entry read and both bank balance calls, and a refusal there is a withheld reason; its reserve is not the aggregate's worst case. If the limit is exceeded anyway, the query throws and the report returns WITHHELD/UNAVAILABLE, never a figure. A test with enforced `transactionLimits` runs the capped scan and stays inside; nothing larger was run and nothing was measured on a real backend. The release rehearsal must measure it.

## Differences from the design

The design (v1) was followed except: the combined figure is computed on the server, not on the screen; the line cap is 200 per source, not the proposed 1,500; the `reportPosted` alternative was dropped; where the design had the other banks stay OK when one bank line lacks attribution, every bank of that currency is withheld (the book-balance authority cannot say which bank the line belongs to). Added beyond the design: own transfers and UNCLASSIFIED as groups, the payroll and commission restriction, and the not-yet-posted count.

## Regression records

The report is read-only and posts nothing, so no certification-oracle row is added. Its five money and two permission scenarios are recorded under regression/scenarios/ against matrix row SCRUM-1045-cash-receipts-and-payments and the owner ruling SCRUM-1006#c26383.

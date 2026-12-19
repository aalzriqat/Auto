# Recover a cancelled cash deal and its original deposit

Status: Proposed. [SCRUM-1170](https://autoflowdealer.atlassian.net/browse/SCRUM-1170)

## Decision

A genuine, signed-in dealership owner may confirm the case-specific recovery. Each attempt binds the same cancelled application, direct deposit, original payment and unique receipt to the same customer, quote and vehicle. The regular cancellation status map stays terminal. The recovery reopens the original application at Under Review so the normal approval process determines the next step.

The transaction must post precisely one reversal of the stored forfeiture, restore the deposit liability and restore both application and deposit authority on the same successor commitment before it can commit. It retains the original receipt, original cash journal, payment, cancellation log, released commitment and release sequence. A later forfeiture after a legitimate recancellation can then post under the next release sequence.

## Existing patterns

The SCRUM-1019 correction uses read-only admission and transaction read-back before it records an applied change. The authority-after-reversal pipeline restores an exact source only after its native evidence becomes live and validates the successor binding. Its sale-consumption proof and permitted accounting-only result for a rival vehicle do not apply here. The original deal did not finalize, and partial recovery would leave the application or deposit without the intended authority.

Use Convex transaction rollback for a failed postcondition. Use an exact linked native reversal in the open period on the day of recovery, with debit to forfeiture income and credit to the original customer deposit liability. The original journal is retained. [Convex mutation transactions](https://docs.convex.dev/functions/mutation-functions) [Oracle General Ledger reversing journals](https://docs.oracle.com/en/cloud/saas/financials/26d/faugl/journal-reversals.html)

## Verification

Prove the exact current and historical cash and individual bank balances through the existing accounting readers at the same cutoffs before and after application. Treat absent, incomplete or ambiguous reads as unavailable. Within the write transaction verify reversal identity, account and amount, original receipt/payment identity and canonical authority. The reversal has no cash or bank line. Do not let either journal of the linked recovery be reversed independently through generic ledger tools.

A retry only verifies a completed recovery or refuses changed evidence. An unavailable vehicle, another financial disposition, a changed source, or an unavailable accounting period must leave all records intact. Exercise the ordinary approval, recancellation and deposit disposition paths on a test deployment before requesting production authorization.

## Operation after release approval

Provision the reviewed one-case manifest as protected deployment configuration under `SCRUM1170_RECOVERY_CASE`. It pins the original organization, application, deposit, commitment, payment, collection mirror, voucher, journals, amount, cancellation instant and historical cutoff. Keep those values in the access-controlled ticket or deployment configuration. An absent or invalid manifest disables both recovery operations.

Use the normal AutoFlow Clerk session of the target dealership owner with the authenticated Convex client. Run `cancelledCashDepositRecovery.plan` and capture both dated liquidity readings. If it reports `PREFLIGHT_PASSED`, confirm `SCRUM-1170` through `cancelledCashDepositRecovery.recover` in that same authenticated session. Then run the read-only plan again and compare the receipt, recovery journal and cash and bank values with the captured plan. The mutation also takes and compares its own before and after readings inside the transaction so unrelated activity between separate observations cannot mask a recovery effect. Record the authenticated owner, approved release revision, native balance results and journal number in SCRUM-1170.

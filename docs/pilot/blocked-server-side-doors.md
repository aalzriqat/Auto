# Pilot: server-side block evidence for excluded financial mutations (SCRUM-760 decision B, SCRUM-795)

Decision B (AGENTS.md, "Pilot release gate"): every excluded or uncertified financial mutation is blocked
**server-side** (hiding it in the UI is not a block) and cannot corrupt financial state. This file is the
class table for that evidence: each excluded public Convex mutation, the exact guard, the refusal code, and the
test that calls the public door and asserts a coded refusal with nothing written.

## Evidence boundary

- **What this is.** A map of the code at baseline `66888d0a2f87753ba3a20b3677485ec2aea39793`, with the inventory corrections below (2026-11-04).
  The inventory lists all 420 registered public mutations exported by `convex/**/*.ts`
  ([`blocked-server-side-doors.inventory.json`](blocked-server-side-doors.inventory.json)). Each door has exactly one
  class, and `scripts/regression/pilotDoorInventory.test.ts` fails when a public mutation is missing, listed twice
  or no longer exists. Regenerate the list with that test's scan, not by hand.
- **What the inventory test proves.** The list is complete, each cited guard symbol exists in its file, each cited
  test file calls the door through `api.<module>.<function>` and contains the refusal code, each certified door is
  called within its cited test body or a helper that body reaches, and the NON_FINANCIAL entries pass the financial-effect scan described below.
  It does not prove that a guard runs before a read, or that a refusal test fails without its guard.
- **What ran.** `convex/pilotBlockedDoors.scrum795.test.ts` (new), `scripts/regression/pilotDoorInventory.test.ts`
  (new), `scripts/regression/scenarioRecord.test.ts` and the suites under "Executed", serially
  (`--maxWorkers=1`), on `convex-test`. Every other test is cited, not re-run here.
- **What it is not.** Not browser, cloud or production evidence. The production read-back of each refusal is
  owed under SCRUM-760 task A3 / SCRUM-762 and is **not** claimed. Switches stay as shipped; nothing is enabled.
- **No policy is decided here.** A door classed UNCLASSIFIED is one that no ruling places. It stays as it is and
  needs an owner ruling, whatever it looks like.

## Inventory: 462 public mutations

EXCLUDED_GUARDED 27 · ENABLED_CERTIFIED 74 · ENABLED_UNCERTIFIED 7 · UNCLASSIFIED 178 · NON_FINANCIAL 176.

SCRUM-1068 records the three finance-company forward set-off commands (`requestFinanceCompanyForwardSetOff`, `approveFinanceCompanyForwardSetOff`, `cancelFinanceCompanyForwardSetOffRequest`) as ENABLED_CERTIFIED against the named backend tests in `convex/financeCompanyForwardSetOff.scrum1068.test.ts`: two different people, one transaction, a coded refusal for every precondition. Five existing doors change behaviour for a set-off and their rows say so: `applications.confirmDisbursement` (the receipt is exactly G - F), `dealUnwind.startDealUnwind` (refused while a set-off is live), `financeCompanyForward.reverseFinanceCompanyForward` (void is proven or refused), `financeCompanyForward.reportFinanceCompanyForwardReturned` (a set-off is never returnable) and `applications.correctExpectedPayment` (refused while the set-off allocation exists). The last three stay UNCLASSIFIED: only their effect text changed, because no owner ruling places them. This is serial convex-test evidence, not pilot or production certification.

SCRUM-635 records the first-payment confirmation and void commands against the named handover test in the
SCRUM-486 oracle. The test exercises posted dealership receipts, independent finance-company evidence and closing
refusal after that evidence is voided. This is backend harness evidence. Production release requires its own gates.

SCRUM-966 records the three delivered first-payment correction commands against their backend tests. The tests cover independent approval, proof sufficiency, withdrawal and preserved delivery history. This is backend harness evidence. Production release requires its own gates.

SCRUM-966 also records the delivered lender correction commands. Backend tests verify independent authority, preservation of the deal and handover, reapproval and closure against the replacement quote. Production release requires its own gates.

SCRUM-966 records the three buyer and vehicle correction commands. Their backend tests verify the original deal and handover history, independent return confirmation, the new commitment, fresh approvals and withdrawal after a refusal.

SCRUM-966 records the pre-handover financed identity correction against its named backend test. The test covers independent authority, no existing money, the original deal number, archived evidence and fresh approval before handover. This is serial harness evidence.

SCRUM-455 records the two cash closeout commands as ENABLED_CERTIFIED against the named independent-approval backend test. The role ruling is in comment 25291. This inventory entry cites harness evidence and does not certify pilot release.

SCRUM-992 records the owner-requested bank and cash transfer and reversal commands against the named public mutation tests. The oracle traces both cash directions, bank-to-bank transfers, mirrored reversals, canonical retry identity and the authority and reconciliation refusals. The inventory records serial harness evidence. Native Preview, browser and production verification each have their own release gates.

SCRUM-956 owner ruling c25206 (2026-11-16) includes reservation, cash payout and unpaid cancellation, with genuine-owner-only custody recovery. Bank return is EXCLUDED_GUARDED. The reserve and payout entries carry conditional bank blocks. The four in-scope doors retain UNCLASSIFIED solely because c25206 forbids ENABLED_CERTIFIED before independent seats and rendered browser evidence. Their notes cite the ruling and pending evidence; the validator's literal legacy `ruling` field does not request another scope decision.

`convex/openingRefundPilot.scrum956.test.ts` runs the shipped switch and public mutations. It proves CASH, historical bank cancellation, owner recovery, bank refusals with unchanged artifact counts, and literal USD cents. `convex/openingNamedDeposits.scrum858.test.ts` and the bank-return retry component suite retain post-pilot bank-lifecycle assertions with an explicit NON-PILOT-CERTIFYING switch override. Those suites do not certify pilot configuration. Native backend, browser, CI and both independent seats remain separate gates.

SCRUM-932 classifies `chartOfAccounts.create` and `chartOfAccounts.update` as ENABLED_CERTIFIED:
the owner's request explicitly includes these doors, and the named public-API test in
`convex/chartOfAccounts.management.test.ts` covers custom-account creation, deactivation and
reactivation through opening approval. Identity refusals are recorded in the SCRUM-932 oracle
section. This classification cites serial convex-test evidence, not a live deployment or pilot launch verdict.

| Class | Meaning | Evidence per door |
| --- | --- | --- |
| EXCLUDED_GUARDED | A pilot containment refuses it, or the part of it that moves excluded money | Guard symbol and file, refusal code, the test that calls the door |
| ENABLED_CERTIFIED | In pilot scope and a cell of the SCRUM-486 oracle covers it | The certification test and the row title or oracle section |
| ENABLED_UNCERTIFIED | Reopened by a named owner ruling, behaviour tests exist, no certification row executed on a real backend | The owner ruling, the behaviour test file, and a statement that it is not certified |
| UNCLASSIFIED | Moves or can move money, and no ruling places it | One line on what it does to money, `ruling: "owner ruling needed"` |
| NON_FINANCIAL | Writes no ledger, cash or subledger table and calls no posting helper | A reason; the inventory test checks the door body |

A door with a partial block (for example `sales.update`, `vehicles.update`, `collections.recordPayment`) has a
`blocks` entry whatever its class. For `recordPayment` the class is UNCLASSIFIED because only the sale-invoice
branch is blocked. Read the per-door entries in the inventory file; the tables below are the summary of the
excluded families.

## How a block is built

A pilot block is a compile-time constant (never an env var, org setting or database flag) read by a guard call
inside the mutation handler, after tenant authentication. Refusals are `AppErrorCode`s with static text ending
"Nothing has been changed." and an Arabic `ServerError_<code>` entry in `lib/i18n/domains/common.ts`.

Where the guard sits is read from the cited lines, not proven by the tests:

- The three payout doors and the three sale-invoice receipt doors call the guard as the first statement after
  `requireTenantAuth`, before any `db` read and before `runWithIdempotency`.
- `collections.recordPayment` validates the payment date and runs `assertOpeningReceivableDate` (a read of the
  receivable) first. Its sale-invoice branch is refused at `collections.ts:1664`, before `runWithIdempotency`
  and before any write.
- `dealUnwind.finishDealUnwind` loads the unwind and runs `assertFinishable` (reads) first. The payout guard at
  `dealUnwind.ts:656` runs before the first write of the handler body.

## Class table: excluded doors

`T` = the test calls the public mutation and asserts the coded refusal. `0W` = the same test compares full table
content (and where stated the scheduler) before and after, so a refusal that committed a row would fail. `0W`
proves that nothing was committed. It does not prove at which point the refusal was thrown.

### 1. Customer-credit payout (`CUSTOMER_CREDIT_PAYOUT_PILOT_DISABLED = true`, `customerCreditPayoutContainment.ts`)

Code `CUSTOMER_CREDIT_PAYOUT_DISABLED`. Guard `assertCustomerCreditPayoutAllowed()`.

| Door | Guard site | Test (public door, refusal, no write) |
| --- | --- | --- |
| `retainedCreditRefunds.requestRetainedCreditRefund` | `retainedCreditRefunds.ts:98` | **new** `pilotBlockedDoors.scrum795.test.ts` (shipped switch, T+0W+EN/AR); `chequeCancelledSaleCredit.test.ts` P1 (mocked switch, also proves the open state) |
| `retainedCreditRefunds.respondToRetainedCreditRefund` (APPROVED; REJECTED stays as an exit) | `:140` | same two |
| `retainedCreditRefunds.executeRetainedCreditRefund` | `:198` | same two; CASH method stays refused with the switch off (P2, `CUSTOMER_CREDIT_CASH_PAYOUT_UNSUPPORTED`) |
| `dealUnwind.finishDealUnwind` (any customer refund field or REFUND disposition) | `dealUnwind.ts:656` | `dealUnwind.test.ts` (real-switch pin at the end of the file); `scrum486Certification.test.ts` cell; record `unwind-refuses-every-customer-credit-payout-request-with-nothing-changed` |
| `sales.update` (cancel path that would pay credit out) | `sales.ts:1264` | `accountingReceiptMovement.test.ts`, `chequeCancelledSaleCredit.test.ts`, `scrum486Certification.test.ts` |
| cancel / teardown disposition `REFUND` (`invoiceReceiptDisposition`) | `accounting/invoiceReceiptDisposition.ts:55` | reached through `applications.cancelApplication` / `sales.update`; same suites |
| `retainedCreditRefunds.cancelRetainedCreditRefund` | none, by design | an exit: it only marks a request CANCELLED and moves no money |
| `cashSaleBalanceApprovals.requestBalanceApproval` (SCRUM-968: approving an unpaid balance on a cash application deal) | `cashSaleBalanceApprovals.ts` (`assertCashBalanceApprovalAllowed`, `CASH_SALE_APPROVED_BALANCE_PILOT_DISABLED`) | `scrum968ApprovedBalance.test.ts` (switch injected back to true for the rollback refusal; the shipped state is OPEN since SCRUM-968 PR 4, owner pre-approval 2026-12-02, ruling SCRUM-968#c26610). Both doors are ENABLED_UNCERTIFIED, opened by that ruling, shipped-switch end to end in `scrum968CashSwitchEnabled.test.ts`; not certified on a real backend |
| `cashSaleBalanceApprovals.decideBalanceApproval` (APPROVED; REJECTED stays as an exit) | same guard | same test; ENABLED_UNCERTIFIED as above |
| `cashSaleBalanceApprovals.cancelBalanceApproval` | none, by design | an exit: it only marks an approval CANCELLED and moves no money |

### 2. Sale-invoice receipt application (`SALE_INVOICE_RECEIPT_DOORS_PILOT_DISABLED = false` since SCRUM-968 PR 4; cheque registration `SALE_INVOICE_CHEQUE_PILOT_DISABLED = true`)

Owner pre-approval 2026-12-02, ruling SCRUM-968#c26610, opened the cash-sale receipt doors. They serve a CASH sale only
(`SALE_INVOICE_RECEIPT_CASH_ONLY`). The doors below that SCRUM-968 opened are ENABLED_UNCERTIFIED: behaviour tests only
(serial convex-test), no certification row executed on a real backend. Their refusal below (`SALE_INVOICE_RECEIPT_DOORS_DISABLED`,
guard `assertSaleInvoiceReceiptDoorsAllowed()`) applies only if the switch is set back to `true`; that rollback is proven in
`pilotBlockedDoors.scrum968Rollback.test.ts`, which injects the switch through `test-utils/pilotSwitchMock.ts` and is labelled
NON-PILOT-CERTIFYING. Unlinked customer receipts and cheques are separately refused while a cash sale invoice is open
(SCRUM-802, `UNLINKED_RECEIPT_OPEN_SALE_INVOICE_REFUSED`).

Cheque registration stays shut with the receipt doors open (SCRUM-968 PR 4 review fix): a cleared cheque cannot be returned
(`returnCheque` refuses `CHEQUE_NOT_RETURNABLE`, `returnClearedCheque` refuses `CLEARED_CHEQUE_RETURN_PILOT_DISABLED`) and a
cheque receipt is not voidable, so a bounced cheque would leave a cash invoice settled with no way back. Code
`SALE_INVOICE_CHEQUE_DISABLED`, guard `assertSaleInvoiceChequeAllowed()`, switch `SALE_INVOICE_CHEQUE_PILOT_DISABLED`.
Clearing a pre-existing invoice cheque reserves its claim on the invoice only for a cash sale, and only while the cheque switch is not shipped on: with
`SALE_INVOICE_CHEQUE_PILOT_DISABLED` true (the shipped value) the reservation is suppressed for cheque credit, and a direct
reserve or activate of cheque-sourced credit refuses `SALE_INVOICE_CHEQUE_DISABLED` (`utils/chequeSourcedReceiptCredit.ts`,
fail-closed: a missing movement, payment or position, a payment carrying a `chequeId` or cheque lineage, or a method other than
CASH, BANK_TRANSFER, CARD or PAYMENT_LINK counts as cheque-sourced).

| Door | Class and guard | Test |
| --- | --- | --- |
| `collections.registerSaleInvoiceCheque` | EXCLUDED_GUARDED; `invoiceReceipts.ts`, `assertSaleInvoiceChequeAllowed()` right after the receipt guard, before any lookup | `pilotBlockedDoors.scrum795.test.ts` (shipped switches, no mock, T+0W+EN/AR); `scrum968ChequeContainment.test.ts` |
| `collections.replaceCheque` with a sale-invoice cheque | UNCLASSIFIED door, blocked branch; `chequeReplacement.ts`, same guard, before any write | `scrum968ChequeContainment.test.ts` |
| `collections.reserveSaleInvoiceReceipt` | ENABLED_UNCERTIFIED; refuses credit that came from a cheque (`SALE_INVOICE_CHEQUE_DISABLED`, source read in `utils/chequeSourcedReceiptCredit.ts`) | `scrum968CashSwitchEnabled.test.ts` (shipped switches, cash credit re-reserved); `scrum968ChequeContainment.test.ts` (shipped switches, cheque credit refused); `scrum968ReceiptVoid.test.ts` (open through the seam); rollback refusal in `pilotBlockedDoors.scrum968Rollback.test.ts` |
| `collections.activateSaleInvoiceReceipt` | ENABLED_UNCERTIFIED; refuses a claim on cheque-sourced credit (`SALE_INVOICE_CHEQUE_DISABLED`) | `scrum968CashSwitchEnabled.test.ts` (shipped switches); `scrum968ChequeContainment.test.ts` (shipped switches, cheque credit refused); rollback refusal in `pilotBlockedDoors.scrum968Rollback.test.ts` |
| `collections.releaseSaleInvoiceReceipt` | ENABLED_UNCERTIFIED (frees reserved credit; operator release door) | `scrum968CashSwitchEnabled.test.ts` (shipped switches); `scrum968ReceiptVoid.test.ts`, `scrum571s2CashSettlement.test.ts` (open through the seam); rollback refusal in `pilotBlockedDoors.scrum968Rollback.test.ts` |
| `collections.voidSaleInvoiceReceipt` | ENABLED_UNCERTIFIED | `scrum968CashSwitchEnabled.test.ts` (shipped switches); `scrum968ReceiptVoid.test.ts` (open through the seam) |
| `collections.recordPayment` with `invoiceSaleId` | UNCLASSIFIED door; the sale-invoice branch is open for a cash sale only | `scrum968CashSwitchEnabled.test.ts` (shipped switches, includes the financed-sale refusal); rollback refusal in `pilotBlockedDoors.scrum968Rollback.test.ts`; `scrum802CashSaleContainment.test.ts`; `scrum761CashReceiptDoors.test.ts` (sale-bound receipt, `SALE_DEBT_RECEIPT_REFUSED`) |
| `collections.createReceivable`, `applyRetainedCredit`, `registerCheque`/`replaceCheque` aimed at a sale | `saleDebtContainment.ts` (`assertSourceIsNotSaleDebt`, `assertReceiptTargetNotSaleLinked`, …) | `scrum571s1Containment.test.ts`, `scrum571ReceiptContainment.test.ts`, `scrum802CashSaleContainment.test.ts` |

The unmocked `pilotBlockedDoors.scrum795.test.ts` pins the shipped values: payout switch `true`, cheque switch `true`, receipt switch `false`.
### 3. Manual journals (no switch since SCRUM-1057 part 3)

The manual-journal switch (`MANUAL_JOURNALS_PILOT_DISABLED`) and its server refusal were removed under owner ruling SCRUM-1057 c26401: manual journal is available as soon as it is released, with two different people. These five doors (`financialAudit.createManualJournal`, `financialAudit.approveManualJournal` and the three `manualJournalReversal` doors) moved from EXCLUDED_GUARDED to ENABLED_CERTIFIED. The five manual-journal doors are ENABLED_CERTIFIED against the named serial convex-test evidence in `convex/manualJournalUnrestricted.scrum1057.test.ts`; this is serial convex-test evidence, not pilot or production certification. Their behaviour is proven in `manualJournalUnrestricted.scrum1057.test.ts`.

### 4. RT11 doors (`RT11_DOORS_PILOT_DISABLED`, `rt11DoorContainment.ts`, owner ruling SCRUM-760#c23862)

All tested in `rt11DoorContainment.test.ts` with no mocks, full-table + scheduler snapshot, EN/AR text, and an
allowed control for the neighbouring path (T+0W).

Door 5, `financingEconomics.recordManualFinanceApproval`, was REOPENED by the owner on 2026-11-30 (SCRUM-1067
comments 26402 and 26405), replacing SCRUM-760#c23862 for this door only. It has no containment code and is
ENABLED_UNCERTIFIED (below): behaviour tests exist, no certification has been executed on a real backend.

| Door | Code |
| --- | --- |
| `financeDealCosts.recordCustodyMovement` (finalized REVERSAL / REIMBURSED) | `CUSTODY_FINALIZED_MOVEMENT_PILOT_DISABLED` |
| `financeDealCosts.reconcileDealCustody` (shortage write-off) | `CUSTODY_WRITEOFF_PILOT_DISABLED` |
| `financeDealCosts.migrateLegacyCustodyToLedger` | `CUSTODY_MIGRATION_PILOT_DISABLED` |
| `financeDealCosts.reopenDealCustody` | `CUSTODY_REOPEN_PILOT_DISABLED` |
| `applications.correctExpectedPayment` (after payout) | `EXPECTED_PAYMENT_PAID_PILOT_DISABLED` |
| `applications.amendSupplierDisbursementAdvice` | `SUPPLIER_ADVICE_AMENDMENT_PILOT_DISABLED` |
| `sales.markCommissionPaid` (direct payout; payroll stays) | `DIRECT_COMMISSION_PAYOUT_PILOT_DISABLED` |
| `vehicles.update` (ownership change) | `VEHICLE_OWNERSHIP_CHANGE_PILOT_DISABLED` |
| `vehicles.upsertLandedCosts` (edit / remove / move paid cost) | `PAID_LANDED_COST_CHANGE_PILOT_DISABLED` |

### 5. Supplier settlement (`supplierSettlementContainment.ts`, SCRUM-869#c23881)

| Door | Guard / code | Test |
| --- | --- | --- |
| `supplierCostRecoveries.reverseReceipt` | `SUPPLIER_RECEIPT_REVERSAL_PILOT_DISABLED` | `supplierSettlementContainment.test.ts` |
| `vehicles.correctAcquisitionCost` (unpaid ON_ACCOUNT payable branch) | `SUPPLIER_PAYABLE_CORRECTION_PILOT_DISABLED` | `supplierObligationCorrections.test.ts`, `supplierRefusalTexts.scrum869.test.ts` |
| `expenses.reverseExpense` (supplier owes it) | `SUPPLIER_COST_EXPENSE_REVERSAL_PILOT_DISABLED` | `supplierObligationCorrections.test.ts` |
| `sourcingPayables.markPaid`, `recordPartialPayment`, `supplierReceivables.recordReceipt` (method other than CASH / BANK_TRANSFER) | `assertSupplierSettlementMethodAllowed` → `SUPPLIER_PAYMENT_METHOD_PILOT_UNSUPPORTED` / `SUPPLIER_RECEIPT_METHOD_PILOT_UNSUPPORTED` | `supplierSettlementContainment.test.ts` |

### 6. Other switches

| Family | Door(s) | Guard | Test |
| --- | --- | --- | --- |
| Fixed assets (`FIXED_ASSET_LIFECYCLE_PILOT_DISABLED`) | `fixedAssets.capitalize/update/remove/impair/dispose`, `accountingMigration.backfillFixedAssetMinorUnits`, posting engine, cron | `assertFixedAssetLifecycleAllowed` → `FIXED_ASSET_LIFECYCLE_DISABLED` | `fixedAssetLifecycleContainment.scrum560.test.ts` (T+0W, queued-outbox and cron paths) |
| Legacy collection refund (`LEGACY_COLLECTION_REFUND_PILOT_DISABLED`) | `collections.requestApproval` / `respondToApproval` (REFUND), `accountingLedger.post`, `subledger.recordPayment` (OUT to a customer), `subledger.reverseAllocationMutation` (internal doors), workflow hook | `assertLegacyCollectionRefundAllowed` | `legacyCollectionRefundContainment.test.ts` |
| Cleared-cheque return (`CLEARED_CHEQUE_RETURN_PILOT_DISABLED`) | `collections.returnClearedCheque` | `assertClearedChequeReturnAllowed` | `postDeliveryDoorContainment.test.ts` |
| Partner profit distribution (`PARTNER_PROFIT_DISTRIBUTION_PILOT_DISABLED`) | `partnerEquity.recordEquityMovement` (type PROFIT_DISTRIBUTION) | inline switch + `PARTNER_PROFIT_DISTRIBUTION_UNAVAILABLE` | `partnerDistributionPilot.test.ts` |
| Payment links (`PAYMENT_LINKS_PILOT_DISABLED`, `lib/pilotCapabilities.ts`) | `paymentIntents.create`, `markSettled`, `resolveUnmatchedProviderFunds`, webhook settle (held, not posted) | `refuseSaleDebt("PAYMENT_LINKS_DISABLED")` | `scrum571ReceiptContainment.test.ts`, `scrum571s1Containment.test.ts`, `scrum571HeldIdentityDoors.test.ts`, `scrum571UnmatchedProviderFunds.test.ts` |
| Deposit OTHER treatment (`DEPOSIT_OTHER_TREATMENT_PILOT_DISABLED`) | `sales.create`, `sales.completeFromQuote`, `applications.finalizeDeal`, `deposits.resolveReleasedAllocation` | `refuseDepositOtherTreatment` | `consignedDepositResolution.test.ts`, `multiVehicleDepositAllocation.test.ts`, `scrum411*` suites |
| CASH sale extras / pay-first (`CASH_SALE_EXTRAS_PILOT_REFUSED`, `CASH_SALE_FULL_PAYMENT_PILOT_REQUIRED`) | every CASH completion door | `saleDebtContainment.ts`, `cashSalePilotGate.ts` | `scrum802CashSale*.test.ts` |
| Retired legacy ledger writes | `transactions.add/update/remove` | `refuseLegacyLedgerWrite` | `transactionsLegacyWriteContainment.test.ts` |
| Opening-balance data refusals (SCRUM-858) — the doors stay enabled, only these inputs are refused | `accountingCutover.draftOpeningBalance/approveOpeningBalance/postOpeningBalanceDirect` | `refuseOpeningAfterLedgerActivity`, `refuseOpeningDepositDirectPost`, opening-deposit payout/reversal refusals | `openingNamedDeposits.scrum858.test.ts`; other cutover suites not individually verified here |
| Salesperson cash receipts (SCRUM-795 item 3) | `deposits.create`, `depositRequests.confirm`, `deposits.allocateToVehicles`, `releaseVehicleAllocation`, `resolveReleasedAllocation` | permission removed from the default SALES template | `depositRequests.test.ts`; records `sales-member-*` (`vehicles.createReservation` SALES half is still an open gap, see `regression/PILOT-PATH.md`) |
| Deal commission lines | `dealCommissions.addLine/removeLine` | `DEAL_COMMISSION_LINES_PILOT_DISABLED = false` (**enabled**, not a block) | `dealCommissionsPilot.test.ts` |

## The deal unwind: enabled, with the payout branch blocked (finding B)

Owner decision B ("narrow pilot gate", SCRUM-760, 2026-10-19) puts the unwind of a financed deal in the pilot
scope. The oracle (`docs/architecture/scrum486-certification-oracle.md`, line 256) states the enabled scope:
the unwind (`startDealUnwind`, `recordDealUnwindForwardReturn`, `finishDealUnwind`, `abandonDealUnwind`) of a
financed deal finished with zero-credit dispositions, and "Unwind and cost correction are enabled, not deferred".
The oracle's own wording holds the precise text; this file does not restate it as a ruling.

So the classes are:

- `startDealUnwind`, `recordDealUnwindForwardReturn`, `abandonDealUnwind` and `finishDealUnwind`: ENABLED_CERTIFIED,
  with oracle rows U-RET, U-ABANDON and U-SOURCED (and CC-CASH, CC-AP, CC-RESTATE, CC-SOURCED for cost correction).
  The financier unwind legs are enabled and are not blocked here.
- The customer-credit payout branch of `finishDealUnwind` is blocked (section 1) and is oracle row U-REFUND, an
  expected-refusal cell. The `finishDealUnwind` entry carries both the certification and that block.
- `customerPaymentDisposition: "REFUND"` with zero active customer credit is permitted: the guard at
  `dealUnwind.ts:656` is reached only when a payout field is given or the invoice plan's `totalMinor` is above zero.

## Doors that stay enabled

The 35 ENABLED_CERTIFIED entries each cite a certification test row. This file lists no door by wildcard.
`collections.registerCheque` and `collections.clearCheque` are UNCLASSIFIED. Their calls in U-REFUND's
`addActiveCustomerCredit` helper only prepare customer credit for the unwind payout-refusal test. The oracle
does not certify their registration or clearing contracts. `bankAccounts.setReconciliationTarget` is
NON_FINANCIAL: it changes configuration flags, and passes the financial-effect scan. Its U-RET setup call
is not a certification cell. The direct commission payout door is blocked
(section 4); commission payout runs through payroll, and the payroll doors are UNCLASSIFIED.

## Unclassified money-moving doors (owner ruling needed, nothing guarded here)

The inventory lists 170 UNCLASSIFIED doors, each with a one-line effect or a reason the static check refuses NON_FINANCIAL evidence. No switch and no ruling places
them. They are listed, not guarded, because guarding one would switch off a function and, per SCRUM-810, would
need a matching UI capability flag. These are the ones that look like a deferred correction or refund, or that a
review named:

| Door | What it does to money |
| --- | --- |
| `deposits.voidDeposit` | Voids a held customer deposit and reverses the receipt, so the money leaves the customer's balance. |
| `financeCompanyForward.reverseFinanceCompanyForward` | Takes back a forward payment recorded to the finance company before the transfer is confirmed. |
| `financeCompanyForward.reportFinanceCompanyForwardReturned` | Reverses a forward on the books after the finance company returned the money. |
| `partnerEquity.recordEquityMovement` | Records a partner CONTRIBUTION or DRAW (money in or out of the business). PROFIT_DISTRIBUTION is refused (section 6). |
| `cashDrawer.approveVariance` | Approves a drawer variance and writes the cash movement that deposits the counted cash to the bank. |
| `cashDrawer.close` | Submits the physical count and computes the variance. |
| `collections.depositCheque` | Marks a post-dated cheque deposited at the bank. |
| `collections.registerCheque`, `collections.clearCheque` | Register cheque custody and clear a customer cheque into a collection payment and receipt posting. Their U-REFUND setup calls do not certify these contracts. |
| `collections.submitCashierReconciliation` | Submits a cashier's daily reconciliation. Ruling SCRUM-795#c22479 Q2 makes SCRUM-396 a prerequisite before relying on it. |
| `collections.recordPayment` | Records a customer payment on a receivable and enqueues its receipt posting. Only the `invoiceSaleId` branch is blocked (section 2). |
| `accountingOutbox.redrive`, `accountingOutbox.retryFailed` | Re-drive or re-queue posting events so that held or failed journals post. |
| `accountingMigration.backfillVehicleInventoryOpeningBalances` | Posts opening vehicle-inventory journals for cars that have none. |
| `sales.recalculateCommission` | Recomputes a sale's commission from the frozen basis. |
| `sales.completeDraft` | Completes a draft sale and posts revenue and receivable. Its deposit-OTHER branch is blocked (section 6). |
| `sales.softDelete` | Soft-deletes a sale. |

`applications.returnFinanceDisbursementCheque` is not in this list. The coordinator's note suggested it as a
deferred correction. The oracle section "SCRUM-760 finance-company cheque return cells" records that the owner
declined the block on 2026-10-19 and keeps the door on, so it is ENABLED_CERTIFIED with four cells.

The five retired `claims` writers (`CLAIMS_RETIRED`, `claimsRetirement.test.ts`) and
`accountingMigration.migrateUnpostedTransactions` are EXCLUDED_GUARDED: each throws unconditionally. The migration
door uses plain retired-text `ConvexError` with no `AppErrorCode`; the inventory records that in the `code` field
instead of inventing a code.

The three unwind doors cite the U-RET `test.each` title that exercises start, forward return and finish.
The inventory check parses that specific test body and follows helper bindings with the TypeScript compiler.
A call in another test, an unused closure, a skipped row or a duplicate title cannot supply that citation.
This proves static reachability inside the cited row, not that every branch ran or that the row fully certifies
all behavior of a door.

## Executed in this change

Run on `claude/scrum795-server-blocks-evidence` (merge base `origin/main` 440bd99b6), serial, 2026-11-04:

- `npx vitest run convex/pilotBlockedDoors.scrum795.test.ts --maxWorkers=1`: 8 of 8 pass.
- Guard-removal mutants, one per door: with the guard call commented out, exactly the matching test fails
  and the other seven pass (`retainedCreditRefunds.ts` request, approve and execute; `collections.ts`
  `registerSaleInvoiceCheque`, `reserveSaleInvoiceReceipt`, `activateSaleInvoiceReceipt` and the
  `recordPayment` `invoiceSaleId` branch). 7 of 7 killed. These were the round 1 runs, restored with
  `git checkout --`. The round 2 runs below restore by file copy.
- Guard-position mutants (round 2). `registerSaleInvoiceCheque` and `reserveSaleInvoiceReceipt` are now called
  with a sale id that names no row. Control 8 of 8. Mutant 1 moves the guard in `registerSaleInvoiceCheque` below
  `requireOwnedRow`: 1 failed, 7 passed (the cheque test). Mutant 2 does the same in `reserveSaleInvoiceReceipt`:
  1 failed, 7 passed (the reserve test). `collections.ts` was restored by file copy after each, the tree showed
  no change to it, and the control was 8 of 8 again. Denominator: `convex/pilotBlockedDoors.scrum795.test.ts`,
  8 tests, 2 mutants. The payout doors, `activateSaleInvoiceReceipt` and `recordPayment` were not mutated this
  round: their guard position is read from the cited lines (see "How a block is built").
- The existing refusal suites cited above (`rt11DoorContainment`, `supplierSettlementContainment`,
  `fixedAssetLifecycleContainment.scrum560`, `legacyCollectionRefundContainment`,
  `postDeliveryDoorContainment`,
  `partnerDistributionPilot`, `transactionsLegacyWriteContainment`, `chequeCancelledSaleCredit`) together with
  the new file: 11 files, 187 tests, all pass.
- `pnpm test:regression-library`: 62 of 62 pass with the seven new records loaded.

Nothing here ran against a real backend, a browser or production. Each new refusal test is bound to a SCRUM-761 record under
`regression/scenarios/money/shipped-*.scenario.json`. The records' `matrixRow` is
`SCRUM-760-DECISION-B-BLOCKED-DOORS`, the section of the SCRUM-486 oracle that holds the eight expected-refusal
rows; `pilotDoorInventory.test.ts` checks that each row's test title and refusal code exist in the test file.
The payout records cite SCRUM-795#c22479, SCRUM-795#c23829 and SCRUM-760#description. The receipt records cite
SCRUM-795#c23829 and SCRUM-760#description. Caveat: the stored digests of c22479 and c23829 were computed from the
Jira MCP markdown rendering of the comment with escaped brackets restored, so a digest taken from the raw comment
body could differ. The earlier c22485 (deposit OTHER) binding was wrong for these doors and is removed.

## Review-seat corrections at baseline 7fb3c521 (2026-11-04)

F1, F2 and F3 were reproduced before the fixes. With HEAD still at the full baseline SHA above,
`pnpm exec vitest run scripts/regression/pilotDoorInventory.test.ts --maxWorkers=1 -t 'negative control'`
failed all three new controls: acquisition posting returned non-financial, the wrapped social mutation was
absent, and the unrelated test row was accepted. Seven unselected tests were skipped by that focused run.

The census imports the function modules and reads Convex's `isMutation` and `isPublic`
markers. It excludes generated code, test files, declaration files and the two platform configuration files
(`auth.config.ts` and `convex.config.ts`). An import error or unresolved handler fails the scan. There is no
source-spelling fallback. `socialInbox.setConversationVehicle` is now NON_FINANCIAL: it links social events and
the lead to a vehicle, then maintains conversation aggregates.

The financial-effect scan follows real helper declarations and imported/local aliases with the TypeScript
checker. It rejects any `post*` call, ledger/subledger writes, and numeric monetary-field writes, including
fields supplied by typed patches. Opaque any/unknown payloads and open numeric/unknown index signatures also
refuse NON_FINANCIAL evidence. It ignores comments and quoted examples. Timestamp and payment-type labels
are not amounts. This is a conservative static check: broad patch types and a chat helper named `post*` can
refuse NON_FINANCIAL evidence without proving that money moves. It is not runtime proof of the absence of
financial effects.

All 196 original NON_FINANCIAL entries were scanned. These 27 move to UNCLASSIFIED. No guard or switch changed.

| Door | Reason |
| --- | --- |
| `vehicleEdits.resolve` | Calls `postVehicleAcquisitionIfOwned` on approved creation and acquisition-affecting updates, posting VEHICLE_ACQUIRED against cash, bank or supplier payable. No certification row covers it. |
| `approvals.requestProfitApproval` | Writes requested/minimum profit and sale/list price approval amounts. |
| `finance.createCompany`, `finance.updateCompany` | Write financier profit, insurance and fee pricing rules. |
| `finance.saveValuation` | Writes a vehicle valuation amount used in financier pricing. |
| `marketplaceListings.createListing`, `marketplaceListings.updateListing` | Write the advertised vehicle price. |
| `marketplaceListings.adminSetListingStatus` | Its patch is typed to permit price fields. The scan conservatively refuses NON_FINANCIAL evidence; this does not prove the status change edits a price. |
| `marketplaceResponses.respond` | Writes a vehicle offer price and financing offer. |
| `marketplaceTradeIns.makeOffer` | Writes a trade-in offer amount. |
| `smartReply.setSmartReplyConfig` | Writes the default down-payment percentage for financing estimates. |
| `websites.searchDomain` | Writes a registrar domain-price quote to its search log. |
| `liveChat.acceptOffer`, `liveChat.claimThread` | Call `postAgentJoinedNotice`. The broad posting-name check refuses NON_FINANCIAL evidence; these notices are not claimed to post journals. |

The remaining 13 have open-ended `Record<string, unknown>` or `Record<string, any>` write payloads.
The check cannot prove which fields they write from those types. These are conservative evidence refusals,
not claims that each operation moves money:

| Door | Opaque patch contents |
| --- | --- |
| `customers.update` | customer profile and financial data. |
| `feedback.adminSetStatus` | feedback status. |
| `feedback.setStatus` | feedback status. |
| `guarantors.update` | guarantor details. |
| `leads.update` | lead details. |
| `orgCustomFields.update` | custom-field definitions. |
| `orgCustomerStatuses.update` | customer-status definitions. |
| `orgLeadSources.update` | lead-source definitions. |
| `orgPipelineStages.update` | pipeline-stage definitions. |
| `orgValuationCompanies.update` | valuation-company definitions. |
| `roles.update` | role details and permissions. |
| `users.updateMyNotificationProfile` | notification profile details. |
| `websites.saveDraft` | website draft settings. |

No certification row in this inventory covers these doors. The two vehicle-edit request doors now say that
applying their pending request requires `vehicleEdits.resolve`; they no longer claim delegation to `vehicles.update`.

The earlier row-specific scan corrected 13 citations. The round-4 correction below removes three fixture-only
certification claims, leaving 35 ENABLED_CERTIFIED entries:

- `startDealUnwind`, `recordDealUnwindForwardReturn`, `finishDealUnwind`, `vehicles.create`, `vehicles.update`,
  and `sales.setCommissionAmount` cite U-RET, including its helpers. `bankAccounts.setReconciliationTarget`
  now has a NON_FINANCIAL reason instead of a U-RET citation.
- `applications.setSupplierSettlementRoute` cites the SOURCED configured-financier opening row.
- `sales.create` cites the owned CASH full-deposit completion row.
- `collections.registerCheque` and `collections.clearCheque` are now UNCLASSIFIED with `owner ruling needed`.
- `sourcingPayables.markPaid` now names its payable-settlement test in addition to the oracle section.
- `supplierCostRecoveries.recordReceipt` now names its allowed-receipt test in addition to the oracle section.

Material design sources: [Convex registered mutations](https://docs.convex.dev/api/modules/server#registeredmutation),
[Convex function visibility](https://docs.convex.dev/functions/internal-functions), and the
[TypeScript compiler API](https://github.com/microsoft/TypeScript/wiki/Using-the-Compiler-API).

### Validation of the review-seat corrections

- `pnpm exec vitest run scripts/regression/pilotDoorAnalysis.test.ts scripts/regression/pilotDoorInventory.test.ts scripts/regression/scenarioRecord.test.ts convex/pilotBlockedDoors.scrum795.test.ts convex/scrum486Certification.test.ts convex/accountingVehicleInventory.test.ts convex/supplierSettlementContainment.test.ts --maxWorkers=1`: **340 passed**, seven files, no skips.
- After simplifying the class-evidence validation, `pnpm exec vitest run scripts/regression/pilotDoorAnalysis.test.ts scripts/regression/pilotDoorInventory.test.ts --maxWorkers=1`: **29 passed**, two files, no skips.
- `pnpm exec vitest run convex/accountingVehicleInventory.test.ts --maxWorkers=1 -t 'an approved creation request'`: **2 passed**, 167 unselected tests skipped. These are the CASH/BANK and ON_ACCOUNT acquisition-posting reproductions, not the full-suite result above.
- `pnpm exec eslint scripts/regression/pilotDoorAnalysis.ts scripts/regression/pilotDoorAnalysis.test.ts scripts/regression/pilotDoorInventory.test.ts --rule 'complexity: [error, 14]'`: **passed**. This extra local check caps cyclomatic complexity; it is not a SonarCloud verdict.
- `pnpm typecheck`: **passed**. Root exclusions are `node_modules`, `apps`, `packages`, `convex`, `dealer-worker` and `test-utils`; imported dependencies may still be followed.
- `pnpm typecheck:convex`: **passed**. Its roots include `convex/**/*` and `test-utils/**/*`, exclude `convex/_generated`, and do not replace the frontend/mobile/shared/worker checks.

Development runs also exposed the two non-function platform config modules, an unsupported runtime-marker
assumption, and opaque patches. Those failures were corrected; none was skipped or accepted as passing.
F4 and F5 remain outside this round. No fresh CI, SonarCloud, independent review-seat, browser or real-backend
result is claimed for these local corrections. No server guards, shipped switch values, release waivers or
review-evidence files changed.

## Round-4 corrections at baseline 66888d0a (2026-11-04)

Finding A is reproduced by four compiler fixtures with typed ids: a three-argument money patch, a
three-argument money replacement, an id-addressed journal patch and an id-addressed journal deletion.
Against the starting analyzer, all four fail with `expected false to be true`. They pass after normalization.
The first fixture draft used an unresolved id, whose `any` type made the old analyzer refuse for the wrong
reason. The recorded four-failure run uses branded ids and isolates the actual overload defect.

The analyzer normalizes `insert(table, value)`, both forms of `patch` and `replace`, and both forms of
`delete`. A literal money-table target or an id whose compiler-resolved `__tableName` brand matches the
existing money-table pattern refuses NON_FINANCIAL evidence even for metadata-only payloads or deletions.
The same pattern is reused for both forms. Numeric money fields, opaque payloads and posting helpers retain
their checks. The monetary vocabulary now uses a set instead of the regex Sonar reported as too complex.

The stronger scan of the 170 previous NON_FINANCIAL entries flags one additional door:
`financialAudit.rejectManualJournal` patches a `manualJournalDrafts` id. It moves to UNCLASSIFIED because
the existing journal-family pattern conservatively includes that table. The entry explicitly records that
rejection changes status and reviewer metadata, posts nothing, and remains an exit under SCRUM-795 c22479.
This is an evidence refusal, not a change to that ruling, a new server block or a claim of a money posting.

The seat's exact mutant, `await ctx.db.patch("financeCompanies", id, { adminFees: 100 });` in
`finance.deleteCompany`, fails `-t 'a door classed non-financial'`: one failed test reports
`finance.deleteCompany: finance.ts:455 patch`. The source is restored from its original bytes, with no diff.

Finding B has three data-driven inventory controls. Restoring the starting inventory makes all three fail:
each receives ENABLED_CERTIFIED instead of its required class. With the corrected inventory, the cheque
doors are UNCLASSIFIED with truthful effects and `ruling: "owner ruling needed"`, and
`bankAccounts.setReconciliationTarget` is NON_FINANCIAL. The full financial-effect scan checks the latter.

The generic citation test still measures row-specific call reachability, not whether an assertion certifies
the called door's contract. The three regression controls prevent these known setup-only claims from
returning. General assertion provenance through arbitrary setup helpers and a binding to each oracle cell
would require a larger data-flow and oracle-citation change, which is not implemented in this correction.

The registered public-mutation census is rerun after the merge of main 644d785d, including PR #764.
It finds 405 doors with no missing or stale inventory entries. Final classes are EXCLUDED_GUARDED 30,
ENABLED_CERTIFIED 35, UNCLASSIFIED 170 and NON_FINANCIAL 170. The seven PR scenario records describe the
shipped refusal doors and zero committed writes. They cite neither class counts nor the four reclassified
doors, so their assertions and fingerprints do not change.

Material design sources: [Convex database writer overloads](https://docs.convex.dev/api/interfaces/server.GenericDatabaseWriter#patch),
the installed Convex `Id` definition in `convex/values`, and the
[TypeScript compiler API](https://github.com/microsoft/TypeScript/wiki/Using-the-Compiler-API).
Argument counts distinguish the documented overload shapes. Compiler types and properties resolve branded
ids, aliases and unions without parsing human-readable type strings.

### Round-4 validation

- `pnpm exec vitest run scripts/regression/pilotDoorAnalysis.test.ts scripts/regression/pilotDoorInventory.test.ts scripts/regression/scenarioRecord.test.ts convex/pilotBlockedDoors.scrum795.test.ts --maxWorkers=1`: **122 passed**, four files, no skips. The census and the seven PR scenario records are included.
- `pnpm exec vitest run scripts/regression/pilotDoorAnalysis.test.ts --maxWorkers=1 --coverage --coverage.include=scripts/regression/pilotDoorAnalysis.ts --coverage.reportsDirectory=C:/Users/123/AppData/Local/Temp/scrum795-r4-coverage`: **39 passed**, with the existing coverage thresholds unchanged. Analyzer coverage is 97.70% lines, 94.88% statements, 92.13% branches and 97.56% functions. Matching LCOV to `git diff --unified=0` from baseline 66888d0a measures 27/27 added executable lines and 41/41 added branches covered. This is local correction coverage, not a fresh SonarCloud PR verdict.
- `pnpm typecheck`: **passed**. The root config excludes `node_modules`, `apps`, `packages`, `convex`, `dealer-worker` and `test-utils` as roots; imports may still be followed.
- `pnpm typecheck:convex`: **passed**. Includes `convex/**/*` and `test-utils/**/*`, excludes `_generated` as roots, and does not replace frontend, mobile, shared-package or worker checks.
- `pnpm exec eslint scripts/regression/pilotDoorAnalysis.ts scripts/regression/pilotDoorAnalysis.test.ts scripts/regression/pilotDoorInventory.test.ts --max-warnings 0 --rule 'complexity: [error, 14]' --rule 'no-nested-ternary: error'`: **passed**. Local SonarJS 4.2.2 recommended rules also report zero issues on these three files, with cognitive complexity capped at 14. The existing block-evidence loop is extracted without dropping assertions to remove its complexity of 17.

Two attempts to combine all four files with V8 coverage failed the inventory's unchanged 60-second setup
timeout: 108 tests passed and 13 inventory tests did not execute in each attempt. One attempt also ran
alongside the root typecheck; the second was serial. Neither is counted as a passing run. The first isolated
analyzer coverage run passed 38 tests but failed the unchanged 90% statement and line thresholds. The final
39-test analyzer run also exercises evidence locations and re-export resolution and passes those thresholds.
The census is then measured by the passing four-file run without coverage instrumentation.

No production Convex source, guard, shipped switch, waiver or review-evidence file changes. Fresh independent
seats, CI/SonarCloud, real-backend, browser and production verification are not claimed for this local commit.

## SCRUM-850 local implementation inventory update

The three new opening-maintenance commands are recorded as UNCLASSIFIED for pilot activation. SCRUM-850 c24748/c24749 supply their feature rules, but this local, unpushed implementation is not independent pilot certification. The existing opening doors retain their inventory classification. No class, threshold, block, or release gate is relaxed. The inventory now contains 408 public mutations; the measured delta is three new org-owned commands.

## SCRUM-997 pre-system recognition and undo doors

`requestRecognition`, `approveRecognition`, `dismissRecognition`, `requestUndo`, `approveUndo` and `dismissUndo` are ENABLED_CERTIFIED against `convex/openingPreSystemRecognition.certification.scrum997.test.ts` and the oracle section "SCRUM-997 pre-system margin recognition and undo evidence". Ruling: owner work order 2026-11-29 (SCRUM-1006 comment 26332) and design SCRUM-997 comment 26340. The earlier internal approval was removed; `approveRecognition` is the only door that posts a recognition. The inventory now contains 448 public mutations; the measured delta is four new org-owned commands and two reclassified rows.

## SCRUM-1054 opening expense to prepaid doors

`requestCorrection`, `dismissCorrection` and `approveCorrection` are ENABLED_CERTIFIED against `convex/openingExpenseToPrepaid.certification.scrum1054.test.ts` and the oracle section "SCRUM-1054 opening expense to prepaid evidence". Ruling: owner ruling 2026-11-29 (SCRUM-1006 comment 26355); design `docs/adr/2026-11-29-opening-expense-moved-to-prepaid.md`. `approveCorrection` is the only door that posts. They were UNCLASSIFIED with "owner ruling needed" while the ruling was not cited; the ruling already existed, so no class, threshold, block or release gate is relaxed. The inventory contains 451 public mutations; the measured delta is three doors moving from UNCLASSIFIED to ENABLED_CERTIFIED. Backend evidence only: no screen exists yet.

SCRUM-1057 stage B adds `requestManualJournalReversal`, `approveManualJournalReversal` and `dismissManualJournalReversal` as EXCLUDED_GUARDED (the manual journal was pilot-off). SCRUM-1057 part 3 (owner ruling c26401) removed the switch: these three doors and `createManualJournal` and `approveManualJournal` are now ENABLED_CERTIFIED against `convex/manualJournalUnrestricted.scrum1057.test.ts` (two different people; see section 3). The five manual-journal doors are ENABLED_CERTIFIED against the named serial convex-test evidence in `convex/manualJournalUnrestricted.scrum1057.test.ts`; this is serial convex-test evidence, not pilot or production certification. The inventory contained 454 public mutations after merging SCRUM-1054; the measured delta over SCRUM-1054's 451 is these three doors.

SCRUM-968 PR 2 adds `collections.voidSaleInvoiceReceipt` as EXCLUDED_GUARDED: it refuses with `SALE_INVOICE_RECEIPT_DOORS_DISABLED` while the invoice-receipt switch is on, before any read or write (`convex/scrum968ReceiptVoid.test.ts`). The inventory contains 458 public mutations; the measured delta over the 457 above is this one door. Backend evidence only: no screen exists yet.

SCRUM-968 PR 4 (owner pre-approval 2026-12-02, ruling SCRUM-968#c26610) opens the receipt doors and the balance-approval doors as ENABLED_UNCERTIFIED (`reopened.certified: false`, behaviour tests only) and keeps sale-invoice cheque registration EXCLUDED_GUARDED under `SALE_INVOICE_CHEQUE_DISABLED`. No door is added: the inventory still contains 458 public mutations; the measured change is six EXCLUDED_GUARDED rows moving to ENABLED_UNCERTIFIED (the receipt reserve, activate, release and void doors and the two balance-approval doors) and `collections.replaceCheque` gaining a block.

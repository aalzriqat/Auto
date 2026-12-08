// Static signed-off scope of resetOrgFinancialData: the table list (its order IS the deletion order),
// the parent -> child deferral edges, the batch limits and the per-table index. Plain data.
export const OPENING_RESULT_REFERENCE_TABLES: ReadonlySet<string> = new Set([
  "openingCommissionLiabilities", "supplierCostRecoveries", "vehicleSupplierPayables",
]);

/**
 * One-off operational tool: clears an organization's accounting, sales and
 * finance-application records while leaving the dealership itself intact.
 *
 * ## Why the table list is hard-coded
 *
 * This deletes production rows with no undo. Taking the tables as an argument
 * would make it a general "purge whatever I name for this org" weapon, one
 * typo away from removing an org's members or settings. The list
 * below is the exact set signed off for this operation, so the blast radius is
 * fixed at authorship time and reviewable in the diff rather than decided at
 * the call site.
 *
 * Vehicles and their dependents are removed under SCRUM-565 c24729. Identity,
 * CRM, Social Inbox and configuration remain. Optional kept vehicle links are
 * cleared before deletion; newly covered media blobs are retained because their
 * ownership and sharing cannot be proven here. See the 2026-11-07 reset ADR.
 * Fresh starts require complete bounded survivor evidence. Continuations retain
 * SCRUM-563 generation semantics and existing operational refusals.

 */
export const RESET_TABLES = [
  "payrollItems",
  "openingCommissionLiabilities",
  "openingPayablePayments",
  "openingManagementSettlementPlans",
  "vehicleCostCorrections",
  "vehicleOwnershipConversions",
  "vehicleSupplierPayables",
  "vehicleSupplierReceivables",
  // ⚠️ SCRUM-208 c15825 — AUTHORITY LIFECYCLE FIRST, IN DEPENDENCY ORDER:
  // attempts → work → the accounting rows they reference.
  //
  // This omission was found by a reviewer, not by me. Last round a repository
  // guard failed because `commitmentAuthorityWork` had no organization
  // hard-delete step; I added the step it asked for and never asked which
  // OTHER destructive path had the same gap. This one did. A financial reset
  // that cleared `pendingAccountingEvents` while leaving authority work behind
  // would leave rows instructing a settlement against a reversal that no
  // longer exists — pointing at deleted accounting rows, on a fresh ledger.
  "commitmentAuthorityAttempt",
  "commitmentAuthorityWork",
  // General ledger
  //
  // ⚠️ SCRUM-559 (E3). `pendingAccountingEvents` is listed BEFORE
  // `accountingEvents`: a pending REVERSE row names the event it will reverse
  // (`originalEventId`), and `accountingOutbox.reversePendingEntry` hands that id
  // to `reverseAccountingEvent`, which throws on a missing event. It stays AFTER
  // `commitmentAuthorityWork`, which is its child (see CHILD_TABLES).
  "consignedSaleCorrections",
  "pendingAccountingEvents",
  // ⚠️ SCRUM-813. `invoiceReceiptApplications.activationEventId` names the
  // RECEIPT_CREDIT_APPLIED event that posted the application; the activation replay
  // (`accounting/invoiceReceiptActivation.readActiveReplay`) loads it and refuses
  // when it is gone. So applications are listed BEFORE `accountingEvents` and
  // `CHILD_TABLES.accountingEvents` defers the events while any application remains.
  // Nothing in the reset references an application except the application itself,
  // so moving it up creates no ordering cycle.
  // SCRUM-724: a standalone refund request names its position, movement, payment
  // and (once executed) its RETAINED_CREDIT_REFUNDED event, so it drains before all
  // of them. Nothing references a refund request, so listing it first adds no cycle.
  "retainedCreditRefundRequests",
  // SCRUM-968: names its application, quote, vehicle, deal and sale, so it drains before them; only an optional sales field points back.
  "cashSaleBalanceApprovals",
  // SCRUM-1068: a set-off request names its event, payment and allocation, so it drains before all three.
  "financeCompanyForwardSetOffRequests",
  "invoiceReceiptApplications",
  "accountingEvents",
  // ⚠️ SCRUM-549: `journalLines.journalEntryId` and `.accountId` are REQUIRED, so
  // lines go BEFORE their entry and their account (CHILD_TABLES defers both).
  "bankBalanceAggregateItems",
  "bankBalanceAggregateStates",
  "bankBalanceGrossShards",
  "journalLines",
  "journalEntries",
  "financialAuditLog",
  "accountBalanceSnapshots",
  "chartOfAccounts",
  // Money movement
  //
  // ⚠️ SCRUM-218-C receipt authority FIRST, and it is here because the comment
  // above told me to look. A repository guard failed on the organization
  // hard-delete for exactly these three tables; the lesson recorded above is
  // that fixing the guard that fired and not asking which OTHER destructive path
  // has the same gap is how the second one survives. It did have the same gap.
  //
  // A reset that cleared `collectionPayments`, `canonicalPayments` and
  // `paymentAllocations` while leaving these behind would strand a customer's
  // retained credit — a live liability position pointing at payments that no
  // longer exist, on an otherwise fresh ledger.
  //
  // ⚠️ ORDER AND `CHILD_TABLES` ARE **BOTH** LOAD-BEARING. Neither alone is the
  // guarantee, and this comment has now been wrong in both directions:
  //
  //   "children first is the rule"        -> false: each table is batched
  //                                          independently, so a child that does
  //                                          not fully drain in one pass leaves
  //                                          its parent deletable next pass.
  //   "order is only a readability aid"   -> ALSO FALSE, and this was my
  //                                          over-correction of the first.
  //
  // `stillPopulated` is built INCREMENTALLY as this array is iterated, so a
  // parent listed BEFORE its child can never see that child in the set and is
  // never blocked by it — `CHILD_TABLES` is silently inert for that pair. A
  // reviewer proved it by reordering this array and watching the R02 regression
  // fail on pass 0, then reverting it as a control.
  //
  // So: children stay before parents HERE, and `CHILD_TABLES` additionally
  // covers the partial-drain case that ordering alone cannot.
  // `orgDeletionCoverage.test.ts` now enforces the ordering half, because a
  // property stated only in a comment is not enforced — which is exactly how
  // this comment came to be wrong twice.
  // `retainedCreditRefundRequests` and `invoiceReceiptApplications` are listed
  // earlier, before `accountingEvents` (SCRUM-813 / SCRUM-724).
  "receiptApplications",
  "receiptRetainedPositions",
  "receiptMovements",
  "transactions",
  // ⚠️ SCRUM-549. paymentVouchers .. receivables are each a child of a later
  // table here (`cashierReconciliations` is a parent only: it references no reset
  // table). Vouchers go before the deposits they name (`depositId` REQUIRED).
  // `paymentAllocations` follows `collectionPayments` (whose `paymentAllocationId` it would otherwise orphan)
  // and precedes the payment and document it REQUIRES. Approval requests precede
  // the receivables they name.
  "paymentVouchers",
  // SCRUM-712. A cancelled-sale share names its deposit and sale (both REQUIRED).
  // It must go with them: once the deposit is gone nothing can decide the share,
  // and a surviving PENDING row would keep its car locked forever.
  "depositCancellationPendings",
  "depositApplications",
  "financeCompanyForwardSlices",
  "financeCompanyForwards",
  "depositVehicleHolds",
  "depositRequests",
  "vehicleReservations",
  "vehicleCommitmentClaims",
  "commitmentRoots",
  "deposits",
  "collectionPayments",
  "paymentAllocations",
  "canonicalPayments",
  "collectionApprovalRequests",
  // ⚠️ SCRUM-559 (E6). Cheques go BEFORE the receivables they name
  // (`postDatedCheques.receivableId`; `collections.clearCheque` reads it and,
  // when the receivable is gone, silently skips the outstanding-amount check).
  "postDatedCheques",
  "receivables",
  "cashierReconciliations",
  // Expenses. SCRUM-389 supplier-cost recoveries first: a receipt names its
  // recovery and a recovery names its expense, so neither may outlive what it
  // points at (children before parents, plus the CHILD_TABLES edges).
  "supplierCostRecoveryReceipts",
  "supplierCostRecoveries",
  "workOrders",
  "expenses",
  // SCRUM-807: derived dashboard expense totals. The expenses trigger maintains
  // only an org's latest summary generation, so a superseded or blocked one
  // would keep this org's pre-reset amounts. Listed after `expenses` so the
  // trigger has already run for every deleted expense.
  "dashboardExpenseMonths",
  "dashboardExpenseSummaryState",
  // Payroll. ⚠️ SCRUM-546: `payrollItems.runId` is REQUIRED, so items go BEFORE
  // their run (and `CHILD_TABLES` defers the run while any item remains).
  "payrollRuns",
  "employeeCompensation",
  // Extra deal commission lines are listed AFTER payroll items: a payslip lists the
  // lines it pays (`commissionLineIds`), and payroll skips a missing line, so a line
  // must never be deleted while a surviving payslip still names it. CHILD_TABLES
  // defers the lines until no payroll item remains (batches commit separately).
  "dealCommissionLines",
  // Finance applications and their children. Ordering IS a safety property,
  // contrary to what this comment used to claim: the batch limit applies to
  // each table separately, so a run that clears one of two fee rows and then
  // deletes the application leaves the second fee pointing at an applicationId
  // that no longer resolves. Atomicity does not help — the whole broken state
  // commits together. Children first, and the parent additionally deferred
  // while any child still has rows; see CHILD_TABLES.
  "financeAppraisals",
  "financeApplicationOverrides",
  "financeDealCustodyEntries",
  "financeDealFees",
  "financeDealCustody",
  "applicationStatusLog",
  "financeApplications",
  // Sales, then receivable documents, then quotes — LAST, because they are
  // referenced by rows above.
  //
  // ⚠️ SCRUM-534. `quotes` and `sales` used to sit BEFORE the finance group with
  // no `CHILD_TABLES` edge. `financeApplications.quoteId` is REQUIRED, so one
  // pass whose finance children (or applications) exceeded the batch deleted
  // every quote while the applications survived: a committed, dangling required
  // reference. Nothing here can be reached from a quote, so it goes last.
  //
  // `sales` follows `financeApplications` (sale.applicationId and
  // application.finalizedSaleId are both OPTIONAL and form a cycle, so one of
  // the two must briefly dangle whichever way round this is ordered; neither
  // may be REQUIRED-dangling, and the required edge — application -> quote — is
  // the one this order protects). `quotes` follows `sales`.
  "sales",
  // SCRUM-549: `receivables` and `sales` hold an optional document link that
  // `paymentIntents.create` refuses to proceed without, so documents outlive
  // both (hence after `sales`). A document references no table listed later.
  "receivableDocuments",
  "commercialDeals",
  "quotes",
  "vehicleLandedCosts",
  "vehiclePriceHistory",
  "vehicleStatusRequests",
  "vehicleEdits",
  "test_drives",
  "vehicleValuations",
  "socialPosts",
  "profitApprovalRequests",
  "vehicles",
  // SCRUM-571 D-8: `unmatchedProviderFunds` is deliberately NOT listed. A held
  // provider payment is evidence that money moved at the provider with no
  // settlement, so a financial reset must not erase it (it is the recovery route,
  // and it is not a financial authority: it creates no AR, allocation, payment
  // or posting). It is still deleted with the organization (adminOrgs
  // ORGANIZATION_DELETION_STEPS).
] as const;

export type ResetTable = (typeof RESET_TABLES)[number];

/**
 * Tables whose rows reference a parent, keyed by that parent.
 *
 * The parent is skipped for the whole run while any of these still has rows,
 * so a PARTIAL PASS can never orphan them — the case listing order alone cannot
 * cover, because each table is batched independently.
 *
 * ⚠️ IT DOES NOT MAKE THE GUARANTEE INDEPENDENT OF ORDER, WHICH THIS COMMENT
 * PREVIOUSLY CLAIMED. `stillPopulated` is built while `RESET_TABLES` is
 * iterated, so a child listed AFTER its parent is never in the set when the
 * parent is considered, and the edge is silently inert. Order and this map are
 * both load-bearing, for different failure modes.
 *
 * `orgDeletionCoverage.test.ts` enforces the ordering half for every edge here,
 * including ones added later — the claim was wrong in this comment twice before
 * anything checked it.
 */
export const CHILD_TABLES: Partial<Record<ResetTable, readonly string[]>> = {
  depositApplications: ["depositCancellationPendings"],
  financeCompanyForwards: ["financeCompanyForwardSlices", "financeCompanyForwardSetOffRequests"],
  depositVehicleHolds: ["commitmentAuthorityWork", "financeCompanyForwardSlices", "depositApplications", "depositCancellationPendings"],
  vehicleReservations: ["commitmentAuthorityWork"],
  vehicleCommitmentClaims: ["vehicleReservations", "depositVehicleHolds"],
  commitmentRoots: ["vehicleCommitmentClaims"],
  vehicleSupplierPayables: ["openingPayablePayments", "vehicleCostCorrections", "vehicleOwnershipConversions"],
  // Optional reverse lifecycle links are cleared atomically before their targets.
  vehicles: ["cashSaleBalanceApprovals", "commitmentAuthorityWork", "journalLines", "vehicleLandedCosts", "vehicleCostCorrections",
    "consignedSaleCorrections", "vehicleSupplierReceivables", "supplierCostRecoveries", "supplierCostRecoveryReceipts",
    "vehicleSupplierPayables", "vehiclePriceHistory", "vehicleOwnershipConversions", "vehicleReservations",
    "vehicleStatusRequests", "vehicleEdits", "sales", "expenses", "test_drives", "workOrders", "vehicleValuations",
    "quotes", "financeApplications", "financeAppraisals", "financeCompanyForwardSlices", "depositRequests",
    "deposits", "depositVehicleHolds", "commitmentRoots", "vehicleCommitmentClaims", "depositApplications",
    "depositCancellationPendings", "receivables", "collectionPayments", "postDatedCheques", "transactions",
    "socialPosts", "profitApprovalRequests"],

  financeApplications: ["cashSaleBalanceApprovals", "vehicleCommitmentClaims", "financeCompanyForwardSlices", "financeCompanyForwardSetOffRequests", "financeCompanyForwards",
    "financeAppraisals",
    "financeApplicationOverrides",
    "financeDealCustodyEntries",
    "financeDealFees",
    "financeDealCustody",
    "applicationStatusLog",
    // SCRUM-559 (E5). `postDatedCheques.applicationId` / `.originApplicationId`:
    // `collections.replaceCheque` loads the application (`ctx.db.get`, refuses on
    // null, ~L2107) and the cheque-face attestation in `applications.ts`
    // (`requireOwnedRow`, ~L4130) throws when it is gone, so a cheque must not
    // outlive the application it names.
    "postDatedCheques",
  ],
  // ⚠️ SCRUM-218-C receipt authority. These edges cover the PARTIAL-DRAIN case:
  // every table is batched independently, so at a small `batchSize` the reset
  // could otherwise delete a movement and its position while an application
  // child still survived, committing an orphan whose immutable occurrence can
  // never be reconstructed.
  //
  // They do NOT make ordering irrelevant — an earlier revision of this comment
  // said they did, which was an over-correction of an earlier comment saying
  // ordering was the whole story. Both halves are required; the array order is
  // enforced by `orgDeletionCoverage.test.ts`.
  receiptMovements: ["retainedCreditRefundRequests", "invoiceReceiptApplications", "receiptApplications", "receiptRetainedPositions"],
  receiptRetainedPositions: ["retainedCreditRefundRequests", "invoiceReceiptApplications", "receiptApplications"],
  // The rows a receipt movement and its applications POINT AT. Deleting these
  // first would leave live receipt authority referring to payments,
  // allocations and receivables that no longer exist.
  collectionPayments: ["receiptMovements"],
  // SCRUM-549. `deposits.canonicalPaymentId` is optional but voidDeposit and
  // voidCanonicalPayment dereference it. `paymentAllocations.paymentId` and
  // `.receivableDocumentId` are REQUIRED.
  //
  // SCRUM-559 (E1). `collectionPayments.canonicalPaymentId`:
  // `collections.returnClearedCheque` patches `clearedPayment.canonicalPaymentId`
  // to VOIDED, and a patch on a deleted row throws.
  canonicalPayments: ["receiptMovements", "paymentAllocations", "deposits", "collectionPayments", "retainedCreditRefundRequests", "financeCompanyForwardSetOffRequests"],
  // `receiptMovements.initialAllocationIds[]` is REQUIRED; `collectionPayments.
  // paymentAllocationId` is optional but listed so no payment points at a
  // deleted allocation.
  paymentAllocations: ["invoiceReceiptApplications", "receiptApplications", "receiptMovements", "collectionPayments", "financeCompanyForwardSetOffRequests"],
  // `receivables` and `sales` carry `canonicalReceivableDocumentId` (optional,
  // but `paymentIntents.create` refuses a missing document).
  receivableDocuments: ["invoiceReceiptApplications", "receiptApplications", "paymentAllocations", "receivables", "sales"],
  // SCRUM-559 (E6). `postDatedCheques.receivableId`: `collections.clearCheque`
  // does `receivable = ctx.db.get(cheque.receivableId)` and, on null, skips the
  // outstanding-amount check while still inserting a `collectionPayments` row
  // that carries the dead `receivableId` (SCRUM-559 R1 / #17).
  receivables: ["receiptApplications", "collectionApprovalRequests", "postDatedCheques"],
  // SCRUM-724: `receiptRetainedPositions.sourceChequeId` (immutable lineage).
  postDatedCheques: ["receiptRetainedPositions"],
  // SCRUM-549 — the ledger. `journalLines.journalEntryId` / `.accountId` and
  // `accountBalanceSnapshots.accountId` are REQUIRED. SCRUM-559 (E2). `accountingEvents.journalEntryId`:
  // `accounting/reversals.reverseAccountingEvent` patches
  // `original.journalEntryId` (`ctx.db.patch`, throws on a deleted row) and
  // loads its lines through it. The reverse edge (`journalEntries.accountingEventId`)
  // is deliberately NOT added: it would make the graph cyclic.
  journalLines: ["bankBalanceAggregateItems"],
  journalEntries: ["consignedSaleCorrections", "journalLines", "accountingEvents"],
  chartOfAccounts: ["vehicleSupplierPayables", "vehicleSupplierReceivables", "journalLines", "accountBalanceSnapshots", "bankBalanceAggregateItems", "bankBalanceAggregateStates"],
  // `paymentVouchers.depositId` is REQUIRED; `commitmentAuthorityWork.depositId`
  // is too (not behaviour-tested: the authority preflight refuses a destructive
  // reset while those rows exist).
  deposits: ["cashSaleBalanceApprovals", "depositApplications", "financeCompanyForwardSlices", "depositVehicleHolds", "depositRequests", "vehicleReservations", "vehicleCommitmentClaims", "paymentVouchers", "commitmentAuthorityWork", "depositCancellationPendings"],
  commitmentAuthorityWork: ["commitmentAuthorityAttempt"],
  pendingAccountingEvents: ["commitmentAuthorityWork"],
  // SCRUM-559 (E3). `pendingAccountingEvents.originalEventId`: the outbox
  // (`accountingOutbox.reversePendingEntry`, a non-tenant-auth path) passes it to
  // `reverseAccountingEvent`, which throws "Accounting event not found" when the
  // event is gone. `pendingAccountingEvents` is therefore listed first.
  // SCRUM-813: plus `invoiceReceiptApplications.activationEventId` (see RESET_TABLES).
  accountingEvents: ["pendingAccountingEvents", "invoiceReceiptApplications", "financeCompanyForwardSetOffRequests"],
  // SCRUM-559 (E4). `financeDealFees.custodyId` and `.custodyPosted.custodyId`:
  // `financeDealCosts.requireLinkedCustody` (`ctx.db.get`, refuses on null) loads
  // the custody record a fee names.
  financeDealCustody: ["financeDealCustodyEntries", "financeDealFees"],
  // SCRUM-389 — the partial-drain half for the supplier-cost recovery chain.
  supplierCostRecoveries: ["supplierCostRecoveryReceipts"],
  expenses: ["supplierCostRecoveries", "workOrders"],
  // SCRUM-534: drain optional and required sale, deal and quote references before deleting their parents.
  // Required references include financeApplications.quoteId and payrollItems.commissionSaleIds.
  // SCRUM-549: preflight refuses a reset while mandatory commitmentAuthorityWork.saleId references exist.
  sales: ["cashSaleBalanceApprovals", "consignedSaleCorrections", "depositApplications", "depositVehicleHolds", "commitmentRoots", "vehicleCommitmentClaims", "vehicleSupplierPayables", "vehicleSupplierReceivables",
    "invoiceReceiptApplications",
    "financeApplications",
    "deposits",
    "receivables",
    "collectionPayments",
    "postDatedCheques",
    "transactions",
    "payrollItems",
    "dealCommissionLines",
    "commitmentAuthorityWork",
    "depositCancellationPendings",
    // SCRUM-724: `receiptRetainedPositions.originatingSaleId` (immutable lineage).
    "receiptRetainedPositions",
  ],
  commercialDeals: ["cashSaleBalanceApprovals", "sales", "financeApplications"],
  quotes: ["cashSaleBalanceApprovals", "depositApplications", "depositRequests", "commitmentRoots", "vehicleCommitmentClaims", "sales", "financeApplications", "deposits", "receivables", "commercialDeals"],
  transactions: ["consignedSaleCorrections"],
  openingCommissionLiabilities: ["payrollItems"],
  payrollRuns: ["payrollItems"],
  dealCommissionLines: ["payrollItems"],
};

/**
 * Rows removed per call.
 *
 * Well inside a mutation's write budget, and large enough that the signed-off
 * scope fits a bounded pass for small organizations. A larger org would simply need the
 * command repeated until `remaining` reports zero.
 */
export const RESET_DELETE_BATCH = 500;
/** Shared across tables so widening the graph cannot multiply the write budget. */
export const RESET_TOTAL_DELETE_BATCH = 500;

/**
 * The index each reset table is read through, so every read is an index range
 * on `orgId` rather than a filtered table scan (SCRUM-555).
 *
 * Each index has `orgId` as its first field, so `q.eq("orgId", orgId)` is a
 * prefix range returning exactly this org's rows. Tables without `by_org` reuse
 * an existing orgId-leading index to avoid a schema change and backfill.
 * `Record<ResetTable, string>` keeps the map exhaustive, and
 * `orgFinancialResetOrgIndex.test.ts` proves each index exists with orgId first.
 * Row order is irrelevant: repeated runs delete everything, and `limit + 1`
 * only detects that more remain.
 */
export const RESET_ORG_INDEX: Record<ResetTable, string> = {
  vehicleCommitmentClaims: "by_org_vehicle_status",
  commitmentRoots: "by_org_vehicle_status",
  depositApplications: "by_org",
  financeCompanyForwards: "by_org_application",
  financeCompanyForwardSlices: "by_org_forward",
  financeCompanyForwardSetOffRequests: "by_org_application_status",
  vehicles: "by_org",
  vehicleLandedCosts: "by_org_vehicle",
  vehicleCostCorrections: "by_org_vehicle",
  consignedSaleCorrections: "by_org",
  vehicleSupplierReceivables: "by_org",
  vehicleSupplierPayables: "by_org",
  vehiclePriceHistory: "by_org_vehicle",
  vehicleOwnershipConversions: "by_org_vehicle",
  vehicleReservations: "by_org_vehicle",
  vehicleStatusRequests: "by_org",
  vehicleEdits: "by_org",
  test_drives: "by_org",
  workOrders: "by_org",
  vehicleValuations: "by_org",
  depositRequests: "by_org_status",
  depositVehicleHolds: "by_org_vehicle_active",
  socialPosts: "by_org",
  profitApprovalRequests: "by_org",

  commitmentAuthorityAttempt: "by_org_status",
  commitmentAuthorityWork: "by_org_status",
  openingPayablePayments: "by_org",
  openingCommissionLiabilities: "by_org",
  openingManagementSettlementPlans: "by_org",
  accountingEvents: "by_org",
  pendingAccountingEvents: "by_org_status",
  journalEntries: "by_org",
  journalLines: "by_org",
  bankBalanceAggregateItems: "by_org",
  bankBalanceAggregateStates: "by_org",
  bankBalanceGrossShards: "by_org",
  financialAuditLog: "by_org",
  accountBalanceSnapshots: "by_org_period",
  chartOfAccounts: "by_org",
  invoiceReceiptApplications: "by_org",
  retainedCreditRefundRequests: "by_org",
  cashSaleBalanceApprovals: "by_org",
  receiptApplications: "by_org",
  receiptRetainedPositions: "by_org",
  receiptMovements: "by_org",
  transactions: "by_org",
  depositCancellationPendings: "by_org_status",
  deposits: "by_org",
  collectionPayments: "by_org",
  receivableDocuments: "by_org",
  canonicalPayments: "by_org",
  receivables: "by_org",
  paymentAllocations: "by_org",
  postDatedCheques: "by_org",
  cashierReconciliations: "by_org",
  collectionApprovalRequests: "by_org",
  paymentVouchers: "by_org",
  supplierCostRecoveryReceipts: "by_org",
  supplierCostRecoveries: "by_org",
  expenses: "by_org",
  dashboardExpenseMonths: "by_org_generation_month",
  dashboardExpenseSummaryState: "by_org_generation",
  dealCommissionLines: "by_org_sale",
  payrollItems: "by_org",
  payrollRuns: "by_org",
  employeeCompensation: "by_org",
  financeAppraisals: "by_org",
  financeApplicationOverrides: "by_org",
  financeDealCustodyEntries: "by_org",
  financeDealFees: "by_org",
  financeDealCustody: "by_org",
  applicationStatusLog: "by_org",
  financeApplications: "by_org",
  sales: "by_org",
  commercialDeals: "by_org",
  quotes: "by_org",
};

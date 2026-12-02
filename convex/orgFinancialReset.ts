import { clearOpeningPayablesBatch, clearOpeningPayrollReference, clearNewOpeningResultReference } from "./utils/openingResetCleanup";
import { clearResetVehicleReferences, resetSurvivorPreflight, type SurvivorPreflight } from "./utils/orgResetSurvivorPreflight";
import { v, ConvexError } from "convex/values";
import { internalMutation } from "./functions";
import type { DatabaseReader } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import {
  beginResetGenerationPatch,
  isFreshResetStartRefused,
  orgResetState,
} from "./utils/orgResetGeneration";

const OPENING_RESULT_REFERENCE_TABLES: ReadonlySet<string> = new Set([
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
const RESET_TABLES = [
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
  // SCRUM-968: a cash balance approval names its application, quote, vehicle, deal and (once consumed) its sale, so it
  // drains before all of them. Only `sales.cashBalanceApprovalId` points back (optional, accepted dangling).
  "cashSaleBalanceApprovals",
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

type ResetTable = (typeof RESET_TABLES)[number];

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
const CHILD_TABLES: Partial<Record<ResetTable, readonly string[]>> = {
  depositApplications: ["depositCancellationPendings"],
  financeCompanyForwards: ["financeCompanyForwardSlices"],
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

  financeApplications: ["cashSaleBalanceApprovals", "vehicleCommitmentClaims", "financeCompanyForwardSlices", "financeCompanyForwards",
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
  canonicalPayments: ["receiptMovements", "paymentAllocations", "deposits", "collectionPayments", "retainedCreditRefundRequests"],
  // `receiptMovements.initialAllocationIds[]` is REQUIRED; `collectionPayments.
  // paymentAllocationId` is optional but listed so no payment points at a
  // deleted allocation.
  paymentAllocations: ["invoiceReceiptApplications", "receiptApplications", "receiptMovements", "collectionPayments"],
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
  // `accountBalanceSnapshots.accountId` are REQUIRED.
  //
  // SCRUM-559 (E2). `accountingEvents.journalEntryId`:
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
  deposits: ["depositApplications", "financeCompanyForwardSlices", "depositVehicleHolds", "depositRequests", "vehicleReservations", "vehicleCommitmentClaims", "paymentVouchers", "commitmentAuthorityWork", "depositCancellationPendings"],
  commitmentAuthorityWork: ["commitmentAuthorityAttempt"],
  pendingAccountingEvents: ["commitmentAuthorityWork"],
  // SCRUM-559 (E3). `pendingAccountingEvents.originalEventId`: the outbox
  // (`accountingOutbox.reversePendingEntry`, a non-tenant-auth path) passes it to
  // `reverseAccountingEvent`, which throws "Accounting event not found" when the
  // event is gone. `pendingAccountingEvents` is therefore listed first.
  // SCRUM-813: plus `invoiceReceiptApplications.activationEventId` (see RESET_TABLES).
  accountingEvents: ["pendingAccountingEvents", "invoiceReceiptApplications"],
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
const RESET_DELETE_BATCH = 500;
/** Shared across tables so widening the graph cannot multiply the write budget. */
const RESET_TOTAL_DELETE_BATCH = 500;

export const NEW_RESET_TABLES = [
  "vehicleCommitmentClaims", "commitmentRoots", "depositApplications", "financeCompanyForwards",
  "financeCompanyForwardSlices", "vehicles", "vehicleLandedCosts", "vehicleCostCorrections",
  "consignedSaleCorrections", "vehicleSupplierReceivables", "vehicleSupplierPayables", "vehiclePriceHistory",
  "vehicleOwnershipConversions", "vehicleReservations", "vehicleStatusRequests", "vehicleEdits", "test_drives",
  "workOrders", "vehicleValuations", "depositRequests", "depositVehicleHolds", "socialPosts", "profitApprovalRequests",
] as const satisfies readonly ResetTable[];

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
const RESET_ORG_INDEX: Record<ResetTable, string> = {
  vehicleCommitmentClaims: "by_org_vehicle_status",
  commitmentRoots: "by_org_vehicle_status",
  depositApplications: "by_org",
  financeCompanyForwards: "by_org_application",
  financeCompanyForwardSlices: "by_org_forward",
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

/**
 * Up to `max` of this org's rows in `table`, read through its orgId-leading
 * index (see `RESET_ORG_INDEX`).
 *
 * ⚠️ THE CASTS IN THIS FILE ARE CONFINED TO THIS HELPER. `table` is a union of
 * 38 table names and the index name is chosen per table at runtime, so
 * TypeScript cannot relate the two: `withIndex` is only typed against a single table's literal index names.
 * The casts widen the query to one arbitrary table's shape purely to make the
 * call compile; the real table and index are `table` and `RESET_ORG_INDEX`,
 * which `Record<ResetTable, string>` keeps exhaustive and
 * `orgFinancialResetOrgIndex.test.ts` proves against the schema. The result is
 * re-asserted to the union of the reset tables' documents, which is exactly
 * what it contains.
 */
async function orgRows(
  db: DatabaseReader,
  table: ResetTable,
  orgId: Id<"organizations">,
  max: number
): Promise<Doc<ResetTable>[]> {
  const rows = await db
    .query(table as "chartOfAccounts")
    .withIndex(RESET_ORG_INDEX[table] as "by_org", (q) => q.eq("orgId", orgId))
    .take(max);
  return rows as Doc<ResetTable>[];
}

/**
 * Deletes — or with `dryRun`, merely counts — this org's rows in every table
 * above.
 *
 * `dryRun` defaults to **true**. Nothing is destroyed unless the caller opts in
 * explicitly, so the natural first invocation is the safe one and the
 * destructive form has to be typed on purpose.
 *
 * Rows are matched through each table's orgId-leading index (`RESET_ORG_INDEX`)
 * rather than a filtered scan. The tables differ in which indexes they carry,
 * so the index is named per table, and the test suite proves every named index
 * exists with `orgId` first — a wrong name fails in CI, not mid-run after
 * earlier tables had already been deleted.
 */
export const resetOrgFinancialData = internalMutation({
  args: {
    orgId: v.id("organizations"),
    dryRun: v.optional(v.boolean()),
    batchSize: v.optional(v.number()),
  },
  returns: v.object({
    dryRun: v.boolean(), orgName: v.union(v.string(), v.null()),
    preflight: v.object({
      verdict: v.union(v.literal("PASS"), v.literal("REFUSED"), v.literal("UNAVAILABLE"), v.literal("CONTINUATION")),
      counts: v.record(v.string(), v.number()),
      owedCommissionCounts: v.object({
        dealCommissionLines: v.union(v.number(), v.null()), sales: v.union(v.number(), v.null()),
        openingCommissionLiabilities: v.union(v.number(), v.null()),
      }),
      refusals: v.array(v.object({ table: v.string(), count: v.number(),
        reason: v.union(v.literal("SURVIVOR"), v.literal("RISKY_STATE"), v.literal("OVER_BOUND"), v.literal("READ_FAILED")) })),
    }),
    countScope: v.union(v.literal("OPENING_PAYABLE_CLEANUP"), v.literal("RESET_TABLE_BATCH")),
    perTable: v.record(v.string(), v.number()),
    newTableCounts: v.record(v.string(), v.union(v.number(), v.null())),
    resetGeneration: v.number(), resetCompleted: v.boolean(),
    total: v.number(), remaining: v.number(), authorityLifecyclePresent: v.boolean(),
    orgSuspended: v.boolean(), pendingPaymentIntentsPresent: v.boolean(),
    heldProviderCapturesPresent: v.boolean(), cashDrawerStatePresent: v.boolean(),
  }),
  handler: async (
    ctx,
    args
  ): Promise<{
    dryRun: boolean;
    preflight: SurvivorPreflight;
    orgName: string | null;
    /** All counts describe this batch and scope, never a complete organization inventory. */
    countScope: "OPENING_PAYABLE_CLEANUP" | "RESET_TABLE_BATCH";
    perTable: Record<string, number>;
    /** Observed new-table rows, capped at batchSize + 1, including deferred parents. */
    newTableCounts: Record<string, number | null>;
    resetGeneration: number;
    resetCompleted: boolean;
    total: number;
    remaining: number;
    /**
     * True when this org holds canonical commitment-authority records, which
     * make a destructive reset unsafe. Reported on a dry run so an operator
     * learns the precondition BEFORE typing the destructive form, rather than
     * discovering it as an error.
     */
    authorityLifecyclePresent: boolean;
    /**
     * SCRUM-559. False when the org is not suspended, which makes a destructive
     * reset refuse. Reported on a dry run for the same reason as above. An org
     * row that does not exist reports false.
     */
    orgSuspended: boolean;
    /** SCRUM-559. True when a PENDING online payment intent exists, which makes a destructive reset refuse. */
    pendingPaymentIntentsPresent: boolean;
    /** SCRUM-571 S1 (D-22). True when any held provider capture exists for the org, OPEN or RESOLVED; a destructive reset refuses. */
    heldProviderCapturesPresent: boolean;
    /**
     * SCRUM-563. True when the org has cash drawer sessions or movements, which this
     * reset does not remove and which therefore make a destructive reset refuse.
     * Reported on a dry run so an operator learns it before the destructive form.
     */
    cashDrawerStatePresent: boolean;
  }> => {
    const dryRun = args.dryRun ?? true;
    if (args.batchSize !== undefined && (!Number.isSafeInteger(args.batchSize) || args.batchSize < 1)) {
      throw new ConvexError("batchSize must be a positive safe integer.");
    }
    const limit = Math.min(Math.max(args.batchSize ?? RESET_DELETE_BATCH, 1), RESET_DELETE_BATCH);

    // Named in the result so an operator can see, in the output they are about
    // to act on, which dealership this actually hit.
    const org = await ctx.db.get(args.orgId);
    const orgName = org?.name ?? null;

    if (!dryRun && !org) throw new ConvexError("Organization not found. Refusing before any deletion.");
    const resetState = orgResetState(org);
    const preflight: SurvivorPreflight = resetState.inProgress && !dryRun
      ? { verdict: "CONTINUATION", counts: {}, refusals: [],
        owedCommissionCounts: { dealCommissionLines: null, sales: null, openingCommissionLiabilities: null } }
      : await resetSurvivorPreflight(ctx.db, args.orgId, RESET_TABLES);
    if (isFreshResetStartRefused(org, dryRun, preflight.verdict === "PASS")) {
      throw new ConvexError(`${preflight.verdict}: ` + preflight.refusals
        .map(refusal => `${refusal.table} count ${refusal.count} (${refusal.reason})`).join("; "));
    }

    // Deletion owns destructive progress across invocations, including failed purges awaiting retry.
    if (!dryRun && org && (org.deletionRequestId !== undefined || org.deletionRequestedAt !== undefined || org.destructivePurgeStartedAt !== undefined)) {
      const deletion = org.deletionRequestId ? await ctx.db.get(org.deletionRequestId) : null;
      if (!deletion || deletion.orgId !== org._id || deletion.status === "REJECTED" || deletion.status === "COMPLETED") {
        throw new ConvexError("Organization deletion state could not be verified. Please contact support.");
      }
      if (deletion.status === "RUNNING" || deletion.status === "FAILED" || deletion.startedAt !== undefined || org.destructivePurgeStartedAt !== undefined) {
        throw new ConvexError("Financial reset is unavailable while organization deletion is awaiting completion.");
      }
      // A review request that has not started destruction must not strand an existing reset.
    }

    // ⚠️ FAIL-CLOSED PREFLIGHT, TAKEN BEFORE ANY DELETE OR STORAGE WRITE.
    // (SCRUM-208 c15892, Option C.)
    //
    // Phase 3 added `commitmentAuthorityAttempt` and `commitmentAuthorityWork`
    // to this reset. Every table here is batched independently, so a partial
    // pass could delete a `pendingAccountingEvents` row while a work row
    // referencing it survived — and `performAuthoritySettlement` dereferences
    // `work.pendingEventId` with a non-null assertion, so the surviving row
    // would throw on every dispatch, burn its retry budget and record a false
    // RETRY_EXHAUSTED against a deal nobody could explain.
    //
    // SCRUM-549 made every REQUIRED authority reference between reset tables a
    // `CHILD_TABLES` edge; holds and vehicles sit outside the reset. The one
    // accepted exception is the optional `commitmentAuthorityWork.activeAttemptId`
    // back-link to `commitmentAuthorityAttempt`: it has no edge because the
    // reverse required edge `attempt.workId -> work` exists and adding it would
    // cycle (ACCEPTED_OPTIONAL_DANGLING in
    // scripts/orgFinancialResetReferenceCoverage.test.ts). This stays
    // as defence in depth: work rows also reference those non-reset rows and
    // lifecycle state, which no edge or ordering can prove safe.
    //
    // ⚠️ SO THIS REFUSES RATHER THAN ORDERING. Safety beats partial progress on
    // a destructive internal tool: an organization carrying canonical authority
    // state simply cannot be reset until the dependency-safe cursor
    // implementation exists. A wrong guess here orphans money records; a refusal
    // costs an operator an error message.
    const authorityAttempts = await orgRows(
      ctx.db,
      "commitmentAuthorityAttempt",
      args.orgId,
      1
    );
    const authorityWork = await orgRows(ctx.db, "commitmentAuthorityWork", args.orgId, 1);
    const authorityLifecyclePresent =
      authorityAttempts.length > 0 || authorityWork.length > 0;

    if (authorityLifecyclePresent && !dryRun) {
      // Thrown, not returned: an uncaught throw aborts the whole transaction,
      // which is the strongest possible guarantee that nothing was deleted.
      throw new ConvexError(
        "This organization holds canonical commitment-authority records, which this reset " +
          "cannot remove safely in one pass. Refusing before any deletion. Run with " +
          "dryRun to inspect, and clear the authority lifecycle first."
      );
    }

    // ⚠️ SUSPENSION AND PENDING-INTENT PREFLIGHT (SCRUM-559 I1), ALSO BEFORE ANY
    // DELETE OR STORAGE WRITE.
    //
    // Suspension: unordered references are safe mid-reset only because a
    // suspended org passes no tenant auth, so no user writer runs between passes.
    // A PENDING payment intent blocks as defence in depth: settlement already
    // holds for a suspended org, but the org could be unsuspended mid-reset
    // (SCRUM-563). A destructive call for a missing organizations row never
    // reaches this point: the missing-org guard refuses it above, so the
    // `org !== null` guard below only serves dry runs.
    // Rationale and limits: see the header docblock. The suspension and
    // pending-intent refusals (like the authority-lifecycle and cash-drawer
    // ones) are English-only (internal operator tool); the held-capture refusal
    // below (D-22) carries an Arabic sentence in the same string.
    // The held-capture refusal is unconditional, including on a continuation:
    // it is the S1 stand-in for D-15's HALT. Provenance-based carry-forward of
    // captures that arrived during the reset is S4 (SCRUM-565, D-23).
    const orgSuspended = org?.suspended === true;
    if (!dryRun && org !== null && !orgSuspended) {
      throw new ConvexError(
        "Suspend this organization before running the financial reset. A reset runs across " +
          "several passes, and users must not write to a partially reset organization. " +
          "Refusing before any deletion."
      );
    }
    const pendingPaymentIntentsPresent =
      (await ctx.db
        .query("paymentIntents")
        .withIndex("by_org_status", (q) => q.eq("orgId", args.orgId).eq("status", "PENDING"))
        .first()) !== null;
    if (!dryRun && pendingPaymentIntentsPresent) {
      throw new ConvexError(
        "This organization has pending online payment intents. Settle, fail or expire them " +
          "with the provider before resetting. Refusing before any deletion."
      );
    }
    // SCRUM-571 S1 (D-22). The reset keeps unmatchedProviderFunds rows (D-8), and a
    // RESOLVED review is not an economic outcome (D-14), so any row blocks a
    // destructive run: this is the blocker once the link leaves PENDING.
    const heldProviderCapturesPresent =
      (await ctx.db
        .query("unmatchedProviderFunds")
        .withIndex("by_org_review", (q) => q.eq("orgId", args.orgId))
        .first()) !== null;
    if (!dryRun && heldProviderCapturesPresent) {
      // Operator-only string: English, with the Arabic sentence in the same
      // string because a thrown string cannot be translated by key.
      throw new ConvexError(
        "A verified provider capture remains recorded for this organization. This reset cannot " +
          "continue while the held record exists, even if its review is marked resolved. " +
          "Refusing before any deletion. Keep the organization suspended and escalate for the " +
          "reviewed reset recovery path (SCRUM-565 S4), which is not available in this version. " +
          "توجد دفعة مؤكدة من مزوّد الدفع محفوظة لهذه المنشأة. لا يمكن متابعة إعادة الضبط ما دام " +
          "سجل الدفعة المحتجزة موجودًا، حتى إذا وُسمت مراجعتها بأنها محلولة. تم الرفض قبل أي حذف. " +
          "أبقِ المنشأة معلّقة وصعّد الحالة إلى مسار استرداد إعادة الضبط المعتمد (SCRUM-565 S4)، " +
          "وهو غير متاح في هذا الإصدار."
      );
    }

    // Cash movements carry their own idempotency replay
    // (`cashMovements.by_org_idempotency`) outside `commandIdempotency`, and neither
    // cash table is reset. Leaving them would let a pre-reset key replay after
    // reactivation, breaking the SCRUM-563 invariant. Whether to delete, close or
    // carry them is the SCRUM-565 owner decision, so until then the reset refuses.
    const cashDrawerStatePresent =
      (await ctx.db
        .query("cashDrawerSessions")
        .withIndex("by_org", (q) => q.eq("orgId", args.orgId))
        .first()) !== null ||
      (await ctx.db
        .query("cashMovements")
        .withIndex("by_org", (q) => q.eq("orgId", args.orgId))
        .first()) !== null;
    if (!dryRun && cashDrawerStatePresent) {
      throw new ConvexError(
        "This organization has cash drawer sessions or movements, which this reset does not " +
          "remove (SCRUM-565). Refusing before any deletion."
      );
    }

    // ⚠️ SCRUM-563 — protocol in `utils/orgResetGeneration.ts`. A continuation
    // batch finds a reset in progress and does not bump again. Dry runs and
    // refused runs (thrown above) write nothing.
    //
    // The survivor verdict above admits only a clean fresh start. The generation
    // bump still precedes deletion in this same transaction.
    let resetGeneration = resetState.generation;
    if (!dryRun && org !== null && !resetState.inProgress) {
      const beginPatch = beginResetGenerationPatch(org);
      resetGeneration = beginPatch.financialResetGeneration;
      await ctx.db.patch(args.orgId, beginPatch);
    }
    if (!dryRun) await clearResetVehicleReferences(ctx, args.orgId);

    const perTable: Record<string, number> = {};
    const newTableCounts: Record<string, number | null> = Object.fromEntries(NEW_RESET_TABLES.map(table => [table, null]));
    let total = 0;
    let remaining = 0;
    const openingCleanup = await clearOpeningPayablesBatch(ctx, args.orgId, limit, dryRun);
    if (openingCleanup.deleted > 0) perTable.openingPayableCleanup = openingCleanup.deleted;
    total += openingCleanup.deleted;
    remaining += openingCleanup.remaining;

    // Tables that still hold rows for this org after their own batch ran.
    const stillPopulated = new Set<string>();

    resetTables: for (const table of openingCleanup.remaining > 0 ? [] : RESET_TABLES) {
      // One past the limit, so `remaining` reports honestly whether another
      // run is needed instead of silently stopping at a full batch.
      const tableLimit = Math.min(limit, Math.max(RESET_TOTAL_DELETE_BATCH - total, 0));
      const rows = await orgRows(ctx.db, table, args.orgId, tableLimit + 1);
      if (Object.hasOwn(newTableCounts, table)) newTableCounts[table] = rows.length;

      // Deleting a parent while a child still has rows leaves those rows
      // pointing at nothing. Defer the parent entirely — it is reported in
      // `remaining`, so the operator repeats the command and it clears once the
      // children are gone.
      const blockedBy = (CHILD_TABLES[table] ?? []).filter((child) =>
        stillPopulated.has(child)
      );
      if (blockedBy.length > 0) {
        if (rows.length > 0) {
          remaining += rows.length;
          // ⚠️ BLOCKING MUST PROPAGATE, OR THE ORPHAN JUST MOVES UP A LEVEL
          // (review R05). A blocked table that still holds rows has to block ITS
          // parents too. Without this line the graph is only one level deep: a
          // surviving `receiptMovements` row was invisible to
          // `collectionPayments` and `canonicalPayments`, which then deleted
          // themselves — leaving the movement alive with dangling
          // `collectionPaymentId` and `canonicalPaymentId` references.
          //
          // That was strictly a consequence of ADDING the multi-level receipt
          // edges: before them every dependency here was one level deep, so
          // skip-without-propagation was indistinguishable from correct. The
          // first fix relocated the orphan from the child to the parent rather
          // than removing it.
          //
          // Guarded on `rows.length > 0` deliberately: an empty table cannot
          // orphan anything, so it must not block its parents and stall the run.
          stillPopulated.add(table);
        }
        continue;
      }

      const batch = rows.slice(0, tableLimit);
      if (batch.length > 0) perTable[table] = batch.length;
      total += batch.length;
      if (rows.length > tableLimit) {
        remaining += rows.length - batch.length;
        stillPopulated.add(table);
      }
      // A dry run deletes nothing, so every row it counted is still there when
      // the parent is considered. Without this the dry run would report the
      // parent as clearable in the same pass that reports its children as not.
      if (dryRun && rows.length > 0) stillPopulated.add(table);

      if (!dryRun) {
        for (const [index, row] of batch.entries()) {
          // `financeAppraisals` is the first table in this list that carries
          // storage ids. Deleting the row alone would leave the finance
          // company's appraisal report on a customer's vehicle in storage with
          // nothing referencing it — not enumerable, not deletable by any code
          // path, and billed indefinitely. An orphaned row is recoverable; an
          // unreferenced blob is not.
          const storageIds =
            (table === "financeAppraisals" || table === "financeDealFees") && "documentStorageIds" in row ? (row.documentStorageIds ?? []) : [];
          for (const storageId of storageIds) {
            const metadata = await ctx.db.system.get("_storage", storageId);
            if (metadata) await ctx.storage.delete(storageId);
          }
          if (table === "payrollItems") {
            await clearOpeningPayrollReference(ctx, args.orgId, row._id as Id<"payrollItems">);
          }
          const referencesCleared = OPENING_RESULT_REFERENCE_TABLES.has(table)
            ? await clearNewOpeningResultReference(ctx, args.orgId,
              { table, id: row._id } as Parameters<typeof clearNewOpeningResultReference>[2])
            : true;
          if (!referencesCleared) {
            total -= batch.length - index;
            if (index > 0) perTable[table] = index;
            else delete perTable[table];
            remaining += batch.length - index;
            break resetTables;
          }
          await ctx.db.delete(row._id);
        }
      }
    }

    // SCRUM-563: a destructive run that leaves nothing behind completes the reset.
    if (!dryRun && org !== null && remaining === 0) {
      await ctx.db.patch(args.orgId, { financialResetCompletedGeneration: resetGeneration,
        openingCleanupPayableScan: undefined, openingCleanupReferenceScan: undefined });
    }

    // Reported truthfully on a dry run so an operator sees the precondition
    // BEFORE typing the destructive form, rather than discovering it as an error.
    return {
      dryRun,
      preflight,
      orgName,
      countScope: openingCleanup.remaining > 0 ? "OPENING_PAYABLE_CLEANUP" : "RESET_TABLE_BATCH",
      perTable,
      newTableCounts,
      resetGeneration,
      resetCompleted: !dryRun && org !== null && remaining === 0,
      total,
      remaining,
      authorityLifecyclePresent,
      orgSuspended,
      pendingPaymentIntentsPresent,
      heldProviderCapturesPresent,
      cashDrawerStatePresent,
    };
  },
});

/** Exported for the test that pins the signed-off scope. */
export const RESET_TABLES_FOR_TEST: readonly string[] = RESET_TABLES;

/**
 * Exported so the ordering invariant can be ENFORCED rather than asserted in
 * prose. `stillPopulated` is built as `RESET_TABLES` is iterated, so an edge
 * whose child is listed AFTER its parent is silently inert — the parent is
 * never blocked by it. See `orgDeletionCoverage.test.ts`.
 */
export const CHILD_TABLES_FOR_TEST: Readonly<Record<string, readonly string[]>> = CHILD_TABLES;

/**
 * Exported so the test suite can prove every index named is a real index with
 * `orgId` as its first field (SCRUM-555).
 */
export const RESET_ORG_INDEX_FOR_TEST: Readonly<Record<string, string>> = RESET_ORG_INDEX;

/** Exported so a caller can type the org argument without importing generated ids. */
export type ResetOrgId = Id<"organizations">;

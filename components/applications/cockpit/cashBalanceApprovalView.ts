import type { Id } from "@/convex/_generated/dataModel";

/**
 * SCRUM-968 PR 3: what the cash-balance screens display, and nothing they compute. Every field is a server value.
 *
 * No Convex query returns these shapes yet (the backend has the mutations only). They are the read contract the
 * screens are written against, so the queries can be added in convex/ and wired without reshaping the UI:
 *  - CashBalanceApplicationView  <- one application's server terms and its latest balance approval (salesperson view).
 *  - CashBalancePendingApprovalView <- one PENDING approval in the approver's inbox, with the viewer's decision mode.
 *  - SaleInvoiceReceiptView <- one receipt recorded against a sale's invoice, with the viewer's void mode.
 * An absent availability flag means unavailable (SCRUM-724 precedent), so a missing field can only hide an action.
 */

export type CashBalanceApprovalStatus = "PENDING" | "APPROVED" | "REJECTED" | "CANCELLED" | "SUPERSEDED" | "CONSUMED";

/** The server's display-only `approvalVerdict` for the latest approval; the handover/finalize gates re-check it. */
export type CashBalanceValidity = "VALID" | "TERMS_CHANGED" | "DATE_CHANGED" | "PROMISE_EXPIRED" | "NOT_CASH";

export interface CashBalanceTermsView {
  currency: string;
  invoiceMinor: number;
  appliedMinor: number;
  balanceMinor: number;
}

export interface CashBalanceApprovalRowView extends CashBalanceTermsView {
  approvalId: Id<"cashSaleBalanceApprovals">;
  status: CashBalanceApprovalStatus;
  promisedDate: number;
  reason: string;
  requestedByName: string | null;
  requestedAt: number;
  decidedByName: string | null;
  decidedAt: number | null;
  decisionNotes: string | null;
  /** Schema field `selfApprovedAsOwner` (the ADR calls it approvedAsOwnerSelf). */
  selfApprovedAsOwner: boolean;
  validity: CashBalanceValidity | null;
}

export interface CashBalanceApplicationView {
  applicationId: Id<"financeApplications">;
  /** CASH_SALE_APPROVED_BALANCE_PILOT_DISABLED is off on the server. */
  approvalAvailable: boolean;
  handedOver: boolean;
  /** null when the server cannot compute the cash terms right now. */
  terms: CashBalanceTermsView | null;
  promisedDate: number | null;
  /** The server would accept a request from this viewer now (open, cash, balance > 0, date valid, not locked). */
  canRequest: boolean;
  /** The server would accept this viewer cancelling the latest approval now. */
  canCancel: boolean;
  latest: CashBalanceApprovalRowView | null;
}

/** MAY_DECIDE: an approver who is neither requester nor salesperson. OWNER_SELF: the system owner on his own deal. */
export type CashBalanceDecisionMode = "MAY_DECIDE" | "OWNER_SELF" | "OWN_REQUEST";

export interface CashBalancePendingApprovalView extends CashBalanceTermsView {
  approvalId: Id<"cashSaleBalanceApprovals">;
  customerName: string | null;
  vehicleLabel: string | null;
  promisedDate: number;
  reason: string;
  requestedByName: string | null;
  requestedAt: number;
  decisionMode: CashBalanceDecisionMode;
  approvalAvailable: boolean;
}

/** MAY_VOID: a finance manager who did not record it. OWNER_SELF: the owner voiding his own. OWN_RECEIPT: refused. */
export type SaleReceiptVoidMode = "MAY_VOID" | "OWNER_SELF" | "OWN_RECEIPT" | "NOT_VOIDABLE";

export interface SaleInvoiceReceiptView {
  collectionPaymentId: Id<"collectionPayments">;
  amountMinor: number;
  currency: string;
  receivedAt: number;
  status: "POSTED" | "VOIDED";
  voidMode: SaleReceiptVoidMode;
  voidedAsOwnerSelf: boolean;
}

/** The maximum the server accepts for a request, cancel or void reason (cleanReason). */
export const CASH_BALANCE_REASON_MAX = 500;

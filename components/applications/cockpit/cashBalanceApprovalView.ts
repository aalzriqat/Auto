import type { FunctionReturnType } from "convex/server";
import type { api } from "@/convex/_generated/api";

/**
 * SCRUM-968 PR 3: what the cash-balance screens display, and nothing they compute. Every field is a server value, and
 * every type here is derived from the query that returns it, so a backend change to a shape fails the screens' typecheck
 * instead of drifting from a hand copy (precedent: CashNoCostCloseout's `FunctionReturnType` closeout type).
 *  - CashBalanceApplicationView    <- cashBalanceViews.cashBalanceApplicationView (salesperson view, view:sales).
 *  - CashBalancePendingApprovalView <- one row of cashBalanceViews.listCashBalancePendingApprovals (approve:requests).
 *  - SaleInvoiceReceiptView        <- one row of saleInvoiceReceiptViews.listSaleInvoiceReceipts (view:finance).
 * An absent availability flag means unavailable (SCRUM-724 precedent), so a missing field can only hide an action.
 */

/** `null` from the server means the application is not in the caller's organisation; the screens never render that. */
export type CashBalanceApplicationView = NonNullable<
  FunctionReturnType<typeof api.cashBalanceViews.cashBalanceApplicationView>
>;

/** The latest balance approval of the application, with the server's display-only `approvalVerdict` as `validity`. */
export type CashBalanceApprovalRowView = NonNullable<CashBalanceApplicationView["latest"]>;

/** The server-computed cash terms (`applicationCashTerms`); null when the application is not a cash sale. */
export type CashBalanceTermsView = NonNullable<CashBalanceApplicationView["terms"]>;

export type CashBalanceApprovalStatus = CashBalanceApprovalRowView["status"];

/** The handover/finalize gates re-check the approval; this is the same verdict for display. */
export type CashBalanceValidity = NonNullable<CashBalanceApprovalRowView["validity"]>;

export type CashBalancePendingApprovalView = FunctionReturnType<
  typeof api.cashBalanceViews.listCashBalancePendingApprovals
>["page"][number];

/**
 * MAY_DECIDE: an approver who is neither requester nor salesperson. OWNER_SELF: the system owner on his own deal.
 * OWN_REQUEST: the requester or salesperson (refused). SESSION_REFUSED: an impersonated session (refused on every row).
 */
export type CashBalanceDecisionMode = CashBalancePendingApprovalView["decisionMode"];

/** `truncated`: a status held more claims than one read returns, so older receipts are missing from `receipts`. */
export type SaleInvoiceReceiptList = FunctionReturnType<typeof api.saleInvoiceReceiptViews.listSaleInvoiceReceipts>;

export type SaleInvoiceReceiptView = SaleInvoiceReceiptList["receipts"][number];

/** MAY_VOID: a finance manager who did not record it. OWNER_SELF: the owner voiding his own. OWN_RECEIPT: refused. */
export type SaleReceiptVoidMode = SaleInvoiceReceiptView["voidMode"];

/** The maximum the server accepts for a request, cancel or void reason (cleanReason). */
export const CASH_BALANCE_REASON_MAX = 500;

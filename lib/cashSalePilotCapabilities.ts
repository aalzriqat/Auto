/**
 * SCRUM-968: the cash-sale entries of the pilot capability manifest (`lib/pilotCapabilityManifest.ts`),
 * kept in their own module so the manifest stays inside the 600-line limit. They are spread into
 * PILOT_CAPABILITIES in their original position, so every check that reads the manifest sees them
 * exactly as before.
 */
import { conditional, whole, type PilotCapability } from "./pilotCapabilityTypes";

export const CASH_SALE_PILOT_CAPABILITIES: readonly PilotCapability[] = [
  {
    id: "CASH_SALE_PAY_FIRST",
    switches: ["CASH_SALE_FULL_PAYMENT_PILOT_REQUIRED", "CASH_SALE_EXTRAS_PILOT_REFUSED"],
    refusalKeys: [
      "ServerError_CASH_SALE_BALANCE_UNPAID_REFUSED",
      "ServerError_CASH_SALE_TAX_FEES_WARRANTY_REFUSED",
      "ServerError_UNLINKED_RECEIPT_OPEN_SALE_INVOICE_REFUSED",
    ],
    doors: [],
  },
  {
    // SCRUM-968: shipped ON (switch false) by PR 4, owner pre-approval 2026-12-02. CASH_HANDOVER_BALANCE_UNAPPROVED is live (not behind the switch); listed so both dictionaries carry it.
    id: "CASH_SALE_APPROVED_BALANCE",
    switches: ["CASH_SALE_APPROVED_BALANCE_PILOT_DISABLED"],
    refusalKeys: [
      "ServerError_CASH_BALANCE_APPROVAL_UNAVAILABLE",
      "ServerError_CASH_BALANCE_APPROVAL_INVALID",
      "ServerError_CASH_HANDOVER_BALANCE_UNAPPROVED",
    ],
    doors: [
      whole("cashSaleBalanceApprovals.requestBalanceApproval", "assertCashBalanceApprovalAllowed"),
      conditional("cashSaleBalanceApprovals.decideBalanceApproval", "assertCashBalanceApprovalAllowed"),
    ],
    uiCallers: [{
      // SCRUM-968 PR 3: the salesperson's request; the server reports approvalAvailable (absent = unavailable).
      file: "components/applications/cockpit/CashBalanceApprovalPanel.tsx",
      doors: ["cashSaleBalanceApprovals.requestBalanceApproval"],
      gate: "approvalAvailable",
    }],
  },
];

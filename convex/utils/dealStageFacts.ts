import type {
  AppraisalStatus,
  CreditDecision,
  FinancierLeg,
  GapResolution,
  HandoverStatus,
  LifecycleFacts,
  SettlementStatus,
  ShortfallMethod,
} from "./financingEconomics";

/**
 * The facts deriveDealStages reads (SCRUM-1067: moved out of financingEconomics.ts, which may only
 * shrink; the declaration is unchanged apart from `manualFinanceLetter`). Re-exported from there.
 */
export interface DealStageFacts extends LifecycleFacts {
  creditDecision?: CreditDecision;
  appraisalStatus?: AppraisalStatus;
  gapResolution?: GapResolution;
  settlementStatus?: SettlementStatus;
  handoverStatus?: HandoverStatus;
  rawAppraisalGapMinor?: number;
  /** SCRUM-766: with the gross gap, what `shortfallState` reads. */
  netShortfallMethod?: ShortfallMethod;
  netShortfallMinor?: number;
  approvedDealerPurchaseAmountMinor?: number;
  /**
   * What the approved amount was based on.
   *
   * Load-bearing for the APPRAISAL stage: `approveDealerPurchaseAmount` permits
   * `MANUAL` with no appraisal — a figure the company named directly — and
   * deliberately does not mark the appraisal dimension finalized there, because
   * that would assert a valuation that never happened. Without this fact the
   * rail went on demanding an appraisal nobody would ever record, on a deal
   * that was already approved.
   */
  approvedPurchaseBasis?: "APPRAISAL" | "QUOTATION_EXCEPTION" | "MANUAL";
  /**
   * Whether the funding split actually came out.
   *
   * The companion to the basis above, and it is what stops the rail lying in
   * the other direction. `approveDealerPurchaseAmount` permits MANUAL with no
   * appraisal even for a company whose LTV rule multiplies the APPRAISAL — and
   * there the split cannot be computed at all, so an appraisal IS still needed
   * whatever the basis says. Reporting the stage complete then hid a real
   * prerequisite until the operator hit a handover refusal with nothing on the
   * rail to explain it.
   */
  fundingSplitComputed?: boolean;
  /** SCRUM-1067: manual-company deals only (INTACT = the letter's figures, basis and gap are on the row); undefined leaves the rail unchanged. */
  manualFinanceLetter?: "INTACT" | "ABSENT";
  /** Every required document uploaded, verified or waived. */
  requiredDocumentsComplete: boolean;
  /**
   * Whether any REQUIRED document rule applies to this deal.
   *
   * Absent means "assume it does", so a caller that does not answer keeps the
   * old behaviour. When it is `false` the DELIVERY_ACTIONS stage keeps its
   * position on the rail but is NOT_APPLICABLE (SCRUM-629 F-07): an optional
   * document is never a gate, so a deal with none required has no paperwork
   * step to wait on — and none to claim as finished.
   */
  documentRulesApply?: boolean;
  /**
   * When the financier confirmed paying the SUPPLIER directly.
   *
   * The direct route never pays the dealership, so `disbursedAt` stays unset on
   * a deal whose money has entirely moved. Judging the disbursement stage by
   * that field alone would leave the route's own evidence unread and the stage
   * blocked forever on a finished deal.
   */
  supplierDisbursementConfirmedAt?: number;
  /**
   * Whether a finance company pays the dealership on this deal, resolved by the
   * server (SCRUM-446). Absent means `UNKNOWN`: a caller that cannot answer
   * keeps the old behaviour. Only `NONE` changes the rail.
   */
  financierLeg?: FinancierLeg;
  /**
   * The deal is over for a reason the credit dimension cannot express — the
   * sale itself was cancelled from the sales side, which reverses the GL and
   * cancels the supplier claim while the application keeps its own status.
   */
  dealCancelled?: boolean;
  /**
   * Whether the money is finished, when the caller can answer it better than
   * `settlementStatus` can.
   *
   * A DIRECT_TO_SUPPLIER deal never reaches FULLY_SETTLED through that field —
   * the only mutation that writes it refuses that route — so judging both routes
   * by it left the direct route's terminal stage permanently blocked on deals
   * that were completely finished. The caller knows the route and the supplier's
   * claim; this leaves room for it to say so.
   */
  settlementComplete?: boolean;
  /**
   * SCRUM-435 - the forward proof state (`deriveForwardState(...).state`).
   * Absent, NOT_DUE and SETTLED mean nothing is owed first; anything else
   * blocks the finance company transfer and is the DEALERSHIP's move.
   */
  forwardState?:
    | "NOT_DUE"
    | "DUE"
    | "SETTLED"
    | "POSTING_PENDING"
    | "POSTING_FAILED"
    | "REVERSAL_PENDING"
    | "NEEDS_REPAIR";
  /**
   * SCRUM-435 - true when the finance company sent the dealership's payment back
   * and no replacement is settled (`deriveForwardState(...).returnedExceptionOpen`).
   * The transfer stage then stays open even after the transfer was confirmed, so
   * the amount owed is never a silent liability behind a "complete" step.
   */
  forwardExceptionOpen?: boolean;
}

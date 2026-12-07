"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

/**
 * The finance company's credit decision, RECORDED — never made.
 *
 * AutoFlow is not the financing company. This dialog writes down what they
 * decided about the application (`applications.updateStatus` to APPROVED or
 * REJECTED); it evaluates nothing. The copy says so, and the two outcomes are
 * offered as equals rather than as a green "approve" and a red "reject", which
 * would read as the dealership passing judgement.
 *
 * Both outcomes are the SAME mutation the Finance Applications → Review dialog
 * calls. Moving the caller here is what lets that dialog be retired; nothing
 * about the server changed.
 *
 * Each outcome is gated on its OWN permission, exactly as the server gates it:
 * approving needs `approve:finance_application` (and never the application's
 * own salesperson), rejecting needs `review:finance_application`. A caller
 * holding one and not the other sees the option they may take and a reason
 * for the one they may not — an option that is merely missing answers nothing.
 *
 * SCRUM-455: a cash deal has no lender, and the server refuses REJECTED on it
 * (CASH_DEAL_CANNOT_BE_REJECTED). There the rejection is not offered at all —
 * no permission could make it valid — and a note says the deal is cancelled
 * instead, which the cockpit's own Cancel action does.
 */
export type CreditDecision = "APPROVED" | "REJECTED";

/**
 * The dialog's words, by deal kind. A financed deal records the finance
 * company's decision; a cash deal (SCRUM-455) is the dealership's own approval
 * of the sale, so none of its lines may name a lender or financing. Chosen by
 * the server's verdict on the rail (`isCashDealRail`), never re-derived here.
 */
const FINANCED_COPY = {
  title: "RecordCreditDecisionTitle",
  description: "RecordCreditDecisionDesc",
  approveLabel: "CreditDecisionApproved",
  approveHint: "CreditDecisionApprovedHint",
  approveNeedsPermission: "CreditDecisionApproveNeedsPermission",
  ownDeal: "CreditDecisionOwnDeal",
  confirm: "RecordCreditDecisionConfirm",
} as const;
const CASH_DEAL_COPY = {
  title: "CashDealApprovalTitle",
  description: "CashDealApprovalDesc",
  approveLabel: "CashDealApproveOption",
  approveHint: "CashDealApproveHint",
  approveNeedsPermission: "CashDealApproveNeedsPermission",
  ownDeal: "CashDealOwnDeal",
  confirm: "CashDealApproveConfirm",
} as const;

export function CreditDecisionDialog({
  open,
  submitting,
  error,
  canApprove,
  canReject,
  isOwnDeal,
  documentsIncomplete = false,
  cashDeal = false,
  t,
  onOpenChange,
  onSubmit,
}: Readonly<{
  open: boolean;
  submitting: boolean;
  error: string | null;
  canApprove: boolean;
  canReject: boolean;
  /**
   * The server refuses THIS caller's approval as the application's own salesperson. The cockpit passes
   * `selfApprovalRefused` (`ownDealApproval.ts`): a genuine owner on their own CASH deal is not refused (ruling c26609).
   */
  isOwnDeal: boolean;
  /**
   * The SERVER refuses an approval while a required document is neither
   * verified nor waived (`assertRequiredApplicationDocumentsComplete`); read
   * off the rail's DELIVERY_ACTIONS stage. The rejection stays available.
   */
  documentsIncomplete?: boolean;
  /** The server's cash-deal verdict (`isCashDealRail`): no rejection is offered. */
  cashDeal?: boolean;
  t: (key: string) => string;
  onOpenChange: (open: boolean) => void;
  onSubmit: (decision: CreditDecision) => void | Promise<void>;
}>) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        {/* The choice lives in a child that Radix UNMOUNTS on close, so every
            opening starts with nothing selected — a previous attempt's choice
            must not be pre-selected on a decision that posts a transition. */}
        <CreditDecisionBody
          submitting={submitting}
          error={error}
          canApprove={canApprove}
          canReject={canReject}
          isOwnDeal={isOwnDeal}
          documentsIncomplete={documentsIncomplete}
          cashDeal={cashDeal}
          t={t}
          onClose={() => onOpenChange(false)}
          onSubmit={onSubmit}
        />
      </DialogContent>
    </Dialog>
  );
}

function CreditDecisionBody({
  submitting,
  error,
  canApprove,
  canReject,
  isOwnDeal,
  documentsIncomplete,
  cashDeal,
  t,
  onClose,
  onSubmit,
}: Readonly<{
  submitting: boolean;
  error: string | null;
  canApprove: boolean;
  canReject: boolean;
  isOwnDeal: boolean;
  documentsIncomplete: boolean;
  cashDeal: boolean;
  t: (key: string) => string;
  onClose: () => void;
  onSubmit: (decision: CreditDecision) => void | Promise<void>;
}>) {
  const [decision, setDecision] = useState<CreditDecision | null>(null);
  const copy = cashDeal ? CASH_DEAL_COPY : FINANCED_COPY;
  const approveUnavailable = !canApprove || isOwnDeal || documentsIncomplete;
  let approveReason: string | null = null;
  if (!canApprove) approveReason = copy.approveNeedsPermission;
  else if (isOwnDeal) approveReason = copy.ownDeal;
  else if (documentsIncomplete) approveReason = "CreditApprovalNeedsDocuments";
  const outcomes = (
    [
      [
        "APPROVED",
        copy.approveLabel,
        approveReason ?? copy.approveHint,
        approveUnavailable,
      ],
      [
        "REJECTED",
        "CreditDecisionRejected",
        canReject
          ? "CreditDecisionRejectedHint"
          : "CreditDecisionRejectNeedsPermission",
        !canReject,
      ],
    ] as const
  ).filter(([value]) => !(cashDeal && value === "REJECTED"));

  return (
    <>
      <DialogHeader>
        <DialogTitle>{t(copy.title)}</DialogTitle>
        <DialogDescription>{t(copy.description)}</DialogDescription>
      </DialogHeader>

      {/* Two outcomes as equals. `role="radio"` inside a `radiogroup`
            so a screen reader announces one control with two options, and a
            refused option stays VISIBLE with its reason rather than vanishing. */}
      <div
        role="radiogroup"
        aria-label={t(copy.title)}
        className="grid gap-2"
      >
        {outcomes.map(([value, labelKey, hintKey, unavailable]) => {
          const selected = decision === value;
          return (
            <button
              key={value}
              type="button"
              role="radio"
              aria-checked={selected}
              disabled={unavailable}
              data-testid={`credit-decision-${value}`}
              onClick={() => setDecision(value)}
              className={`rounded-md border p-3 text-start transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 disabled:cursor-not-allowed disabled:opacity-60 ${
                selected
                  ? "border-primary bg-primary/[0.04] shadow-sm"
                  : "border-border enabled:hover:bg-muted/40"
              }`}
            >
              <span className="block text-sm font-medium">{t(labelKey)}</span>
              <span className="mt-0.5 block text-xs leading-snug text-muted-foreground">
                {t(hintKey)}
              </span>
            </button>
          );
        })}
      </div>

      {cashDeal && (
        <p className="text-xs leading-snug text-muted-foreground">
          {t("CreditDecisionCashDealNoReject")}
        </p>
      )}

      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}

      <DialogFooter className="gap-2">
        <Button variant="outline" disabled={submitting} onClick={onClose}>
          {t("Cancel")}
        </Button>
        <Button
          disabled={submitting || decision === null}
          onClick={() => {
            if (decision) void onSubmit(decision);
          }}
        >
          {t(copy.confirm)}
        </Button>
      </DialogFooter>
    </>
  );
}

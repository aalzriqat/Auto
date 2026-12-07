import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import type {
  DealStopped,
  HandoverCostLine,
  DirectPaymentBankOptions,
  DirectHandoverPayment,
  FeeInputLimits,
} from "./types";
import { DirectPaymentForm } from "./DirectPaymentForm";

/**
 * One line's payment state (SCRUM-443): who paid it and whether it is on the
 * books, and — for the one state that blocks the deal and that this caller may
 * fix — the action. Every sentence is next-step copy (R6, no dead ends):
 *   - unpaid, dealership's own: a manager/accountant records the payment here;
 *     anyone else is told exactly that;
 *   - unpaid, employee's: charge it to that employee's custody;
 *   - no actual: record the amount first.
 */
export function HandoverPaymentRow({
  limits,
  line,
  money,
  denominationCode,
  dealClosed,
  dealStopped,
  canRecord,
  postingHold,
  proofConfirmed,
  custodyConfirmed,
  paying,
  busy,
  bankOptions,
  t,
  onOpen,
  onClose,
  onPendingChange,
  onSubmit,
}: Readonly<{
  limits: FeeInputLimits;
  line: HandoverCostLine;
  money: (minor: number, currency: string) => string;
  bankOptions: DirectPaymentBankOptions;
  denominationCode: string;
  dealClosed: boolean;
  /** The deal is stopped (cancelled or rejected): its payments are recorded, never settled, and none is offered. */
  dealStopped: DealStopped;
  canRecord: boolean;
  /** The server's closing check names this line as waiting on the ledger. */
  postingHold: boolean;
  /** `HANDOVER_COSTS_PAID` is READY: every direct payment is proven on the ledger. */
  proofConfirmed: boolean;
  /** `CUSTODY_ON_LEDGER` is READY: every custody-paid line is proven on the ledger. */
  custodyConfirmed: boolean;
  paying: boolean;
  busy: boolean;
  t: (key: string) => string;
  onOpen: () => void;
  onClose: (afterUnknown: boolean, intentId: string | null) => void;
  onPendingChange: (pending: boolean) => void;
  onSubmit: (values: DirectHandoverPayment) => Promise<void>;
}>) {
  const state = line.handoverPayment;
  const stoppedLabel =
    dealStopped === "REJECTED"
      ? "HandoverPaymentRecordedRejected"
      : "HandoverPaymentRecordedCancelled";
  if (state === undefined || state === "NOT_HANDOVER_LINE") return null;
  const testId = `deal-handover-payment-${line._id}`;

  // A zero actual is exempt from payment — unless an earlier payment of it is
  // still on the books because its reversal is waiting for a period to open.
  if (state === "ZERO_ACTUAL") {
    if (!postingHold) return null;
    return (
      <p
        className="mt-2 text-xs text-amber-700 dark:text-amber-400"
        data-testid={testId}
        data-state="REVERSAL_PENDING"
      >
        {t("HandoverPaymentReversalPending")}
      </p>
    );
  }

  if (state === "PAID_CUSTODY") {
    // The row says a custody posting was made; only the ledger check says it
    // landed. A stopped deal is shown by its app status (a cancel can leave
    // `finalizedSaleId` set, so finalization is not the test), so its cost is recorded, not
    // settled; a CLOSED deal was proven before it could close (SCRUM-443 v6).
    const settled = dealStopped === null && (dealClosed || custodyConfirmed);
    const shown =
      dealStopped !== null
        ? `PAID_CUSTODY_${dealStopped}`
        : settled
          ? state
          : "PAID_CUSTODY_UNCONFIRMED";
    return (
      <div className="mt-2 text-xs" data-testid={testId} data-state={shown}>
        <Badge
          variant="outline"
          className={
            settled
              ? "border-emerald-300 text-emerald-700 dark:border-emerald-700 dark:text-emerald-400"
              : "text-muted-foreground"
          }
        >
          {t(
            dealStopped !== null
              ? stoppedLabel
              : settled
                ? "HandoverPaymentPaidCustody"
                : "HandoverPaymentCustodyRecorded",
          )}
        </Badge>
      </div>
    );
  }
  if (state === "PAID_DIRECT") {
    const paid = line.directPayment;
    // A stopped deal is labelled by its app status, whatever `finalizedSaleId`
    // says: its payments are shown as recorded on a stopped deal (the cash did
    // leave), never as paid or settled. A CLOSED
    // deal is finalized — the closing check proved every payment on the books
    // before it could close — and shows the settled state whatever a later read
    // of readiness says. Open deals keep the ledger-proof rules below.
    const shown =
      dealStopped !== null
        ? `PAID_DIRECT_${dealStopped}`
        : dealClosed
          ? state
          : postingHold
            ? "PAID_DIRECT_QUEUED"
            : proofConfirmed
              ? state
              : "PAID_DIRECT_UNCONFIRMED";
    const settled =
      dealStopped === null && (dealClosed || (!postingHold && proofConfirmed));
    const queued = dealStopped === null && !dealClosed && postingHold;
    // Recorded on the row is not on the books: while the server says the
    // posting has not landed (no open period for its date, not yet processed),
    // the line is shown as waiting, never as paid.
    return (
      <div
        className="mt-2 space-y-1 text-xs"
        data-testid={testId}
        data-state={shown}
      >
        <Badge
          variant="outline"
          className={
            queued
              ? "border-amber-300 text-amber-700 dark:border-amber-700 dark:text-amber-400"
              : settled
                ? "border-emerald-300 text-emerald-700 dark:border-emerald-700 dark:text-emerald-400"
                : "text-muted-foreground"
          }
        >
          {t(
            dealStopped !== null
              ? stoppedLabel
              : queued
                ? "HandoverPaymentQueued"
                : settled
                  ? "HandoverPaymentPaidDirect"
                  : "HandoverPaymentRecordedUnconfirmed",
          )}
        </Badge>
        {paid && (
          <span className="ms-2 text-muted-foreground">
            {t(`PaymentMethod_${paid.method}`)}
            {" · "}
            <bdi dir="ltr" className="tabular-nums">
              {new Date(paid.paidAt).toISOString().slice(0, 10)}
            </bdi>
            {paid.reference && (
              <>
                {" · "}
                <bdi dir="ltr">{paid.reference}</bdi>
              </>
            )}
          </span>
        )}
        {queued && (
          <p className="text-amber-700 dark:text-amber-400">
            {t("HandoverPaymentQueuedNote")}
          </p>
        )}
        {!dealClosed && (
          <p className="text-muted-foreground">
            {t(
              dealStopped !== null
                ? "DirectPaymentChangeNoteStopped"
                : "DirectPaymentChangeNote",
            )}
          </p>
        )}
      </div>
    );
  }
  if (state === "NO_ACTUAL") {
    return (
      <p
        className="mt-2 text-xs text-amber-700 dark:text-amber-400"
        data-testid={testId}
        data-state={state}
      >
        {t("HandoverPaymentNoActual")}
      </p>
    );
  }
  if (
    state === "UNSUPPORTED_TREATMENT" ||
    state === "DEDUCTION_NOT_RECOGNISED"
  ) {
    return (
      <p
        role="alert"
        className="mt-2 text-xs font-medium text-destructive"
        data-testid={testId}
        data-state={state}
      >
        {t(
          line.source === "COMPANY_TEMPLATE"
            ? "HandoverPaymentLegacyTemplateReview"
            : dealStopped !== null
              ? dealClosed
                ? "HandoverPaymentUntreatableStopped"
                : line.paidBy === "EMPLOYEE"
                  ? "HandoverPaymentUntreatableStoppedEmployee"
                  : "HandoverPaymentUntreatableStoppedRemove"
              : state === "UNSUPPORTED_TREATMENT"
                ? "HandoverPaymentUnsupportedTreatment"
                : "HandoverPaymentDeductionNotRecognised",
        )}
      </p>
    );
  }
  if (state === "CONFLICT") {
    return (
      <p
        role="alert"
        className="mt-2 text-xs font-medium text-destructive"
        data-testid={testId}
        data-state={state}
      >
        {t("HandoverPaymentConflict")}
      </p>
    );
  }

  // UNPAID — the state that blocks the deal.
  // A stopped deal (cancelled or rejected) offers no NEW payment whatever the
  // separately-fetched `directPaymentEligible` says: that read can lag the app
  // status during the transition, and the server refuses the payment anyway.
  const payable =
    line.directPaymentEligible === true &&
    line.currency === denominationCode &&
    dealStopped === null;
  return (
    <div
      className="mt-2 space-y-2 text-xs"
      data-testid={testId}
      data-state={state}
    >
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
        <Badge
          variant="outline"
          className="border-amber-300 text-amber-700 dark:border-amber-700 dark:text-amber-400"
        >
          {t("HandoverPaymentUnpaid")}
        </Badge>
        {payable && !dealClosed && canRecord && !paying && (
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={onOpen}
            data-testid={`${testId}-record`}
          >
            {t("RecordDirectPayment")}
          </Button>
        )}
        {payable && !dealClosed && !canRecord && (
          <span
            className="text-muted-foreground"
            data-testid={`${testId}-waiting`}
          >
            {t("DirectPaymentWaiting")}
          </span>
        )}
        {!payable && line.paidBy === "EMPLOYEE" && (
          <span
            className="text-muted-foreground"
            data-testid={`${testId}-custody`}
          >
            {t("HandoverPaymentNeedsCustody")}
          </span>
        )}
        {dealStopped !== null && line.paidBy !== "EMPLOYEE" && (
          <span
            className="text-muted-foreground"
            data-testid={`${testId}-stopped`}
          >
            {t("HandoverPaymentStoppedNoNewPayment")}
          </span>
        )}
      </div>
      {paying && payable && canRecord && (
        <DirectPaymentForm
          limits={limits}
          line={line}
          money={money}
          bankOptions={bankOptions}
          t={t}
          onCancel={onClose}
          onPendingChange={onPendingChange}
          onSubmit={onSubmit}
        />
      )}
    </div>
  );
}

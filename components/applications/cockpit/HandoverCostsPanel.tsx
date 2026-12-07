"use client";

import { useState } from "react";
import { Plus, Receipt } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Separator } from "@/components/ui/separator";
import {
  HandoverCostAttemptError,
  type ExecutionFeeForm,
  type HandoverCostLine,
  type NewHandoverCost,
  type AddIntent,
  type AddAttempt,
  type FeeInputLimits,
} from "./handoverCosts/types";
import {
  executionFeeAccess,
  executionFeeFormPermitted,
  mayUndoCheck,
  executionFeeFormAvailable,
} from "./handoverCosts/executionFeeAccess";
import { CostColumnHeadings } from "./handoverCosts/CostListParts";
import { AddForm } from "./handoverCosts/AddForm";
import { ExecutionFeeSection } from "./handoverCosts/ExecutionFeeSection";
import { HandoverPaymentRow } from "./handoverCosts/HandoverPaymentRow";
import type { HandoverCostsPanelProps } from "./handoverCosts/panelProps";
import { UnresolvedAttempts } from "./handoverCosts/UnresolvedAttempts";
import { CostsTotals } from "./handoverCosts/CostsTotals";
import { ConfiguredFeeChecklist } from "./handoverCosts/ConfiguredFeeChecklist";
import { HandoverCostLineList } from "./handoverCosts/HandoverCostLineList";
import { FeeInputLimitsContext } from "./handoverCosts/feeInputLimitsContext";
import {
  MAX_DIRECT_PAYMENT_REFERENCE_CHARS,
  MAX_FEE_DESCRIPTION_CHARS,
  MAX_FEE_RECEIPT_REFERENCE_CHARS,
  MAX_FEE_RECONCILIATION_NOTES_CHARS,
  MAX_FEE_VOID_REASON_CHARS,
} from "@/convex/utils/feeDocLimits";

/** The limits the forms cap their inputs at; this module is the only one that imports them. */
const FEE_INPUT_LIMITS: FeeInputLimits = {
  description: MAX_FEE_DESCRIPTION_CHARS,
  receiptReference: MAX_FEE_RECEIPT_REFERENCE_CHARS,
  reconciliationNotes: MAX_FEE_RECONCILIATION_NOTES_CHARS,
  voidReason: MAX_FEE_VOID_REASON_CHARS,
  directPaymentReference: MAX_DIRECT_PAYMENT_REFERENCE_CHARS,
};

/**
 * رسوم ومصاريف تسليم السيارة — the costs of handing THIS car to THIS customer,
 * managed on the Deal (owner requirement, SCRUM-215 c19384).
 *
 * Everything here is the canonical `financeDealCosts` record, read through
 * `listDealCosts` and written through four commands — nothing is a vehicle
 * expense, nothing is a second ledger:
 *
 *   RECORD → `recordTemplateFeeActual` (the ACTUAL for a fee the finance
 *                                     company's frozen policy configures;
 *                                     every other field is copied server-side
 *                                     from the deal's rule snapshot)
 *   ADD    → `recordDealFee`         (an ADDITIONAL, unplanned cost — actual
 *                                     only; retained command identity, the
 *                                     form's own intent, minted when it opens)
 *   EDIT   → `recordActualFeeAmount` (the ACTUAL figure, its date and its
 *                                     receipt reference; the estimate on the
 *                                     line is preserved beside it)
 *   REMOVE → `voidDealFee`           (audited void with a reason; the record
 *                                     and its figures survive as VOID)
 *
 * Every write names the currency its integer was counted in (SCRUM-319):
 * ADD sends the deal's server-served denomination as it was when the form
 * OPENED, captured with the intent and replayed unchanged on a retry; EDIT
 * sends the LINE's stored currency. The server proves each against its own
 * record and refuses a mismatch with nothing committed — the form is never
 * reinterpreted against whatever the settings say later.
 *
 * What the section deliberately does NOT claim: a line's amount being
 * recorded is not the same as it being paid or reconciled — the server derives
 * one status per line and it is shown as such; totals keep estimated and
 * actual strictly apart, exactly as `summarizeFees` returns them; nothing is
 * summed here. Costs of buying, importing, preparing or repairing the car are
 * not offered — the add form is restricted to the handover fee types.
 *
 * Every write can be refused server-side (a voided line, a closed custody
 * record, a reconciled figure without the permission to withdraw it); the
 * refusal is shown in the form that attempted it.
 */
export function HandoverCostsPanel({
  costs,
  loading,
  denomination,
  scaleOf,
  money,
  canManage,
  dealClosed,
  costSource,
  t,
  onAdd,
  onAbandonAdd,
  onRecordActual,
  onVoid,
  onReconcile,
  onRecordTemplateActual,
  onAbandonTemplateActual,
  canRecordDirectPayment = false,
  canReconcile = false,
  directPaymentBankOptions,
  onRecordDirectPayment,
  onAbandonDirectPayment,
  postingHoldFeeIds = [],
  handoverCostsCheck,
  custodyLedgerCheck,
  dealStopped = null,
  onRecordExecutionFee,
  onAbandonExecutionFee,
  onLinkExecutionFee,
  onUnlinkExecutionFee,
}: HandoverCostsPanelProps) {
  /** A direct-payment attempt is in flight or its outcome is UNKNOWN (lifted from the form). */
  const [paymentPending, setPaymentPending] = useState(false);
  /** The line whose direct-payment form is open. */
  const [payingId, setPayingId] = useState<string | null>(null);
  /** The configured row whose record form is open, by position. */
  const [recordingTemplateIndex, setRecordingTemplateIndex] = useState<
    number | null
  >(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [voidingId, setVoidingId] = useState<string | null>(null);
  const [reconcilingId, setReconcilingId] = useState<string | null>(null);
  /** The execution-fee section's reconcile / correct / remove form, when open. Lives here so it obeys the one-form-at-a-time rule. */
  const [feeForm, setFeeForm] = useState<{
    form: ExecutionFeeForm;
    feeId: string;
  } | null>(null);
  /** The add form's intent while the form is open; null when it is not. */
  const [openIntent, setOpenIntent] = useState<AddIntent | null>(null);
  /** Every attempt that has gone out and is not yet resolved, by intentId. */
  const [attempts, setAttempts] = useState<Record<string, AddAttempt>>({});

  // A direct-payment form belongs to a line that is still payable. If the line
  // stops being payable the open-form marker is dropped, so the form can never
  // reappear later with a stale open state. While an attempt is in flight or its
  // outcome is UNKNOWN the edit / remove / reconcile openers are disabled
  // (`paymentPending`), so an opener can never unmount the form and lose the
  // notice or the frozen replay payload; an idle form still yields to them.
  // Eligibility lost while UNKNOWN: the server either committed the payment (the
  // line is re-served as PAID_DIRECT) or the deal stopped and refused it. Either
  // way the served row is authoritative and closing is correct; no replay is
  // needed, because a same-key replay could only return the stored result.
  const payingLine =
    payingId === null
      ? undefined
      : (costs?.lines ?? []).find((line) => line._id === payingId);
  const payingStale =
    payingId !== null &&
    (payingLine?.directPaymentEligible !== true ||
      (!paymentPending &&
        (editingId !== null || voidingId !== null || reconcilingId !== null)));
  // Reset during render (React's derived-state pattern), not in an effect.
  if (payingStale) setPayingId(null);

  const openAttempt = openIntent
    ? (attempts[openIntent.intentId] ?? null)
    : null;
  const submittingAny = Object.values(attempts).some(
    (attempt) => attempt.status === "SUBMITTING",
  );
  /**
   * Attempts whose result never arrived and whose form is no longer open.
   * Each stays visible, scoped to ITS intent, until the operator either
   * replays that same intent successfully or states that the lines were
   * checked. Neither a different cost's success nor closing the form clears
   * it, and nothing here ever calls the original "cancelled": hiding a form
   * does not undo a fee the server may have committed before the response
   * was lost.
   */
  const unresolved = Object.values(attempts).filter(
    (attempt) =>
      attempt.status === "UNKNOWN" &&
      attempt.intent.intentId !== openIntent?.intentId,
  );

  const openAdd = () => {
    setEditingId(null);
    setVoidingId(null);
    setOpenIntent({
      intentId: crypto.randomUUID(),
      currency: denomination.code,
      scale: scaleOf(denomination.code),
    });
  };

  /**
   * THE one way the add form is hidden — explicit Cancel, switching to another
   * line's Edit/Remove, or anything else that must close it. An attempt in
   * flight is not safely cancelled, so it refuses (returns false) and the
   * caller must not proceed. A REFUSED attempt, or no attempt, ends the
   * intent (nothing was committed). An UNKNOWN attempt is kept: its notice
   * takes over from the form, and its intent — and idempotency key — stay
   * retained for a same-request replay.
   */
  const closeAddForm = (): boolean => {
    if (!openIntent) return true;
    const attempt = attempts[openIntent.intentId];
    if (attempt?.status === "SUBMITTING") return false;
    if (attempt?.status !== "UNKNOWN") {
      if (attempt) {
        setAttempts((prev) => {
          const next = { ...prev };
          delete next[openIntent.intentId];
          return next;
        });
      }
      if (attempt) onAbandonAdd(openIntent.intentId);
    }
    setOpenIntent(null);
    return true;
  };

  /**
   * Sends (or replays) exactly `values` under its intent. The outcome is
   * written back by intentId, so a late answer to an attempt whose form has
   * since been hidden still lands on that attempt — it is never dropped and
   * never attributed to a newer form.
   */
  const submitAdd = async (intent: AddIntent, values: NewHandoverCost) => {
    setAttempts((prev) => ({
      ...prev,
      [intent.intentId]: {
        intent,
        values,
        status: "SUBMITTING",
        message: null,
      },
    }));
    try {
      await onAdd(values);
      setAttempts((prev) => {
        const next = { ...prev };
        delete next[intent.intentId];
        return next;
      });
      setOpenIntent((current) =>
        current?.intentId === intent.intentId ? null : current,
      );
    } catch (caught) {
      const outcome =
        caught instanceof HandoverCostAttemptError ? caught.outcome : "UNKNOWN";
      const message =
        caught instanceof Error ? caught.message : t("UnexpectedError");
      setAttempts((prev) => ({
        ...prev,
        [intent.intentId]: { intent, values, status: outcome, message },
      }));
    }
  };

  /** The operator states the lines were checked: that intent is over. Not "cancelled". */
  const acknowledge = (intentId: string) => {
    setAttempts((prev) => {
      const next = { ...prev };
      delete next[intentId];
      return next;
    });
    onAbandonAdd(intentId);
  };

  // `listDealCosts` serves live lines only; a voided line leaves the section
  // (its record survives server-side with reason, actor and time). With a
  // checklist present, the lines it accounts for are shown IN it; the list
  // below carries what is outside it — additional costs, and template lines
  // that carry no position.
  const expected = costs?.expected ?? null;
  const checklist =
    expected && expected.source === "COMPANY_RULE_SNAPSHOT" ? expected : null;
  const live = (costs?.lines ?? []).filter(
    (line) => !expected || expected.unplannedLineIds.includes(line._id),
  );
  const canAdd = canManage;
  // Reconciling is its own permission, held by the accountant tier that may
  // not edit costs (`canManage`), so it is offered independently of editing —
  // and, like editing, never once the deal's economics are frozen.
  const mayReconcile = canReconcile && !dealClosed;
  const adding = openIntent !== null;
  const boundFeeId = costs?.executionFee?.boundFeeId ?? null;
  const boundLine = costs?.lines.find((line) => line._id === boundFeeId);
  // Closing readiness judges every live line, so every line gets the list's
  // controls whatever its fee type (SCRUM-834) — except the bound line while the
  // execution-fee section is drawn, which acts on it alone.
  const sectionFeeId = costs?.executionFee ? boundFeeId : null;
  // Re-recording or removing a RECONCILED line undoes a check: the server asks
  // for the disbursement-confirm permission (`mayUndoCheck`), so a manager
  // without it is told who can instead of being offered a refused button.
  const mayUndo = (status: string) => mayUndoCheck(status, mayReconcile);
  // The section only renders a form `executionFeeFormAvailable` allows, and the
  // same decision ends it here, so the marker never outlives what is drawn.
  // Another user reconciling or re-recording the fee, a handler or permission
  // going, or the deal closing can end it while the form is open. The form is
  // also bound to the fee row it was opened on: if the execution fee is rebound
  // to another row (even one with an equal actual) it is dropped rather than
  // carried over. While the costs are loading only the rights are judged.
  const feeAccess = executionFeeAccess(canManage && !dealClosed, mayReconcile, {
    onReconcile,
    onCorrect: onRecordActual,
    onRemove: onVoid,
  });
  const feeFormUnshowable =
    feeForm !== null &&
    (costs === undefined
      ? !executionFeeFormPermitted(feeForm.form, feeAccess)
      : feeForm.feeId !== boundFeeId ||
        !executionFeeFormAvailable(
          feeForm.form,
          boundLine,
          denomination.code,
          feeAccess,
        ));
  // Every other opener nulls `feeForm`'s rivals in the same batch as it sets its own
  // state, so a rival being open here means `feeForm` lost the turn (or its form can
  // no longer be shown); reset during render, as for `payingStale`.
  const feeFormStale =
    feeForm !== null &&
    (adding ||
      payingId !== null ||
      recordingTemplateIndex !== null ||
      editingId !== null ||
      voidingId !== null ||
      reconcilingId !== null ||
      feeFormUnshowable);
  if (feeFormStale) setFeeForm(null);
  /** Opens a section form under the same guards as every other opener. */
  const openFeeForm = (form: ExecutionFeeForm) => {
    // An in-flight or UNKNOWN attempt keeps its form: no opener may swap it out.
    if (paymentPending || submittingAny || boundFeeId === null) return;
    if (!closeAddForm()) return;
    setEditingId(null);
    setVoidingId(null);
    setReconcilingId(null);
    setRecordingTemplateIndex(null);
    setPayingId(null);
    setFeeForm({ form, feeId: boundFeeId });
  };
  /**
   * The payment state of one line (SCRUM-443), under the line's own row and
   * hidden while that line's edit/remove/reconcile form is open — changing the
   * amount reverses a direct payment, so the two are never offered together.
   * The execution fee's bound line has its section forms in place of its own.
   */
  const paymentRow = (line: HandoverCostLine | undefined) =>
    line &&
    editingId !== line._id &&
    voidingId !== line._id &&
    reconcilingId !== line._id &&
    !(feeForm !== null && line._id === boundFeeId) ? (
      <HandoverPaymentRow
        line={line}
        money={money}
        denominationCode={denomination.code}
        dealClosed={dealClosed}
        dealStopped={dealStopped}
        canRecord={
          canRecordDirectPayment && onRecordDirectPayment !== undefined
        }
        postingHold={postingHoldFeeIds.includes(line._id)}
        proofConfirmed={handoverCostsCheck === "READY"}
        custodyConfirmed={custodyLedgerCheck === "READY"}
        paying={payingId === line._id && line.directPaymentEligible === true}
        busy={submittingAny || paymentPending}
        bankOptions={directPaymentBankOptions}
        t={t}
        onOpen={() => {
          // An in-flight or UNKNOWN attempt keeps its form: no opener may swap it out.
          if (paymentPending) return;
          if (!closeAddForm()) return;
          setEditingId(null);
          setVoidingId(null);
          setReconcilingId(null);
          setRecordingTemplateIndex(null);
          setPayingId(line._id);
        }}
        onClose={(afterUnknown, intentId) => {
          if (afterUnknown && intentId)
            onAbandonDirectPayment?.(line._id, intentId);
          setPayingId(null);
        }}
        onPendingChange={setPaymentPending}
        onSubmit={async (values) => {
          await onRecordDirectPayment?.(line._id, values);
          setPayingId(null);
        }}
      />
    ) : null;

  return (
    <FeeInputLimitsContext.Provider value={FEE_INPUT_LIMITS}>
      <Card
        data-testid="deal-handover-costs"
        id="deal-handover-costs-panel"
        // Marks work in progress for the cockpit: a stage change that moves this
        // panel into the collapsed record must not hide an open form or an
        // attempt whose outcome is not known.
        data-active-task={
          adding ||
          unresolved.length > 0 ||
          payingId !== null ||
          recordingTemplateIndex !== null ||
          editingId !== null ||
          voidingId !== null ||
          reconcilingId !== null ||
          feeForm !== null
            ? ""
            : undefined
        }
        tabIndex={-1}
        className="scroll-mt-20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-2 pb-3">
          <div className="space-y-1">
            <CardTitle className="flex items-center gap-2 text-base">
              <Receipt
                className="h-4 w-4 shrink-0 text-money-out"
                aria-hidden
              />
              {t("HandoverCostsHeading")}
            </CardTitle>
            <p className="text-xs text-muted-foreground">
              {t("HandoverCostsNote")}
            </p>
            {/* Said at panel level, because the controls it explains are absent:
              once the sale is recognized the server refuses every edit that
              would move what was posted, so none is offered. */}
            {dealClosed && (
              <p
                className="text-xs text-amber-700 dark:text-amber-400"
                data-testid="deal-handover-costs-frozen"
              >
                {t("HandoverCostAfterCloseNote")}
              </p>
            )}
          </div>
          {canAdd && costs && !adding && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={submittingAny || costSource.kind === "LOADING"}
              onClick={openAdd}
            >
              <Plus className="h-4 w-4 me-1.5" />
              {t("AddHandoverCost")}
            </Button>
          )}
        </CardHeader>
        <CardContent className="space-y-3">
          {/* Unresolved attempts and the open form live OUTSIDE the rows branch:
            a loading flicker or an unreadable moment must not hide either. */}
          <UnresolvedAttempts
            unresolved={unresolved}
            money={money}
            t={t}
            submittingAny={submittingAny}
            onAcknowledge={acknowledge}
            onRetry={submitAdd}
          />
          {openIntent && (
            <AddForm
              intent={openIntent}
              attempt={openAttempt}
              dealClosed={dealClosed}
              costSource={costSource}
              t={t}
              onCancel={() => void closeAddForm()}
              onSubmit={(values) => submitAdd(openIntent, values)}
            />
          )}
          {costs === undefined ? (
            <p className="text-sm text-muted-foreground">
              {t(loading ? "HandoverCostsLoading" : "HandoverCostsUnavailable")}
            </p>
          ) : (
            <>
              {/* Compact totals first: estimated and actual are different facts
                and are never combined — and never summed across currencies:
                the server serves no summary over mixed rows, only the reason. */}
              <CostsTotals
                costs={costs}
                expected={expected}
                denomination={denomination}
                money={money}
                t={t}
              />
              <Separator />

              {costs.executionFee && (
                <ExecutionFeeSection
                  fee={costs.executionFee}
                  lines={costs.lines}
                  currency={denomination.code}
                  scale={scaleOf(denomination.code)}
                  money={money}
                  canManage={canManage && !dealClosed}
                  canReconcile={mayReconcile}
                  form={feeForm?.form ?? null}
                  busy={submittingAny || paymentPending}
                  onOpenForm={openFeeForm}
                  onCloseForm={() => setFeeForm(null)}
                  t={t}
                  onRecord={onRecordExecutionFee}
                  onAbandonRecord={onAbandonExecutionFee}
                  onLink={onLinkExecutionFee}
                  onUnlink={onUnlinkExecutionFee}
                  onReconcile={onReconcile}
                  onCorrect={onRecordActual}
                  onRemove={onVoid}
                />
              )}

              {/* The finance company's policy, as the deal froze it: one row per
                configured fee — what it says, what was actually paid, and the
                one action a row without an actual has. Nothing here is typed
                as an expectation. */}
              {expected && checklist && checklist.rows.length > 0 && (
                <ConfiguredFeeChecklist
                  checklist={checklist}
                  lines={costs.lines}
                  money={money}
                  t={t}
                  scaleOf={scaleOf}
                  denomination={denomination}
                  canManage={canManage}
                  canReconcile={canReconcile}
                  mayReconcile={mayReconcile}
                  submittingAny={submittingAny}
                  paymentPending={paymentPending}
                  editingId={editingId}
                  voidingId={voidingId}
                  reconcilingId={reconcilingId}
                  recordingTemplateIndex={recordingTemplateIndex}
                  setEditingId={setEditingId}
                  setVoidingId={setVoidingId}
                  setReconcilingId={setReconcilingId}
                  setRecordingTemplateIndex={setRecordingTemplateIndex}
                  closeAddForm={closeAddForm}
                  mayUndo={mayUndo}
                  renderPaymentRow={paymentRow}
                  onReconcile={onReconcile}
                  onRecordActual={onRecordActual}
                  onVoid={onVoid}
                  onRecordTemplateActual={onRecordTemplateActual}
                  onAbandonTemplateActual={onAbandonTemplateActual}
                />
              )}

              {live.length === 0 && !adding && (
                <p className="text-sm text-muted-foreground">
                  {t("NoHandoverCosts")}
                </p>
              )}

              {live.length > 0 && (
                <CostColumnHeadings expectedLabel={t("CostEstimated")} t={t} />
              )}
              <HandoverCostLineList
                live={live}
                money={money}
                t={t}
                scaleOf={scaleOf}
                denomination={denomination}
                canManage={canManage}
                canReconcile={canReconcile}
                mayReconcile={mayReconcile}
                submittingAny={submittingAny}
                paymentPending={paymentPending}
                editingId={editingId}
                voidingId={voidingId}
                reconcilingId={reconcilingId}
                setEditingId={setEditingId}
                setVoidingId={setVoidingId}
                setReconcilingId={setReconcilingId}
                closeAddForm={closeAddForm}
                mayUndo={mayUndo}
                sectionFeeId={sectionFeeId}
                renderPaymentRow={paymentRow}
                onReconcile={onReconcile}
                onRecordActual={onRecordActual}
                onVoid={onVoid}
              />
            </>
          )}
        </CardContent>
      </Card>
    </FeeInputLimitsContext.Provider>
  );
}

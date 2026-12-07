"use client";

import { useState } from "react";
import { Loader2, CheckCheck } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import type {
  ExecutionFeeForm,
  HandoverCostLine,
  ExpectedHandoverRow,
  HandoverExecutionFee,
  ActualHandoverCost,
  FeeInputLimits,
} from "./types";
import { FEE_TYPE_LABEL, STATUS_LABEL, selectClass } from "./constants";
import {
  type ExecutionFeeAccess,
  executionFeeAccess,
  mayUndoCheck,
  executionFeeFormAvailable,
} from "./executionFeeAccess";
import { TemplateActualForm } from "./TemplateActualForm";
import { ActualForm } from "./ActualForm";
import { VoidForm } from "./VoidForm";
import { FeeFigures } from "./FeeFigures";
import { ReconcileForm } from "./ReconcileForm";

/**
 * The one thing an operator enters on a configured row: what was actually
 * paid (with its date and receipt). The expectation on the row is the finance
 * company's and is shown, not typed; every other field of the resulting line
 * is copied server-side from the deal's frozen snapshot.
 */
/**
 * The finance company's execution fee (SCRUM-690 F-PNTR-1). It has ONE
 * expectation and ONE actual, and the actual is a cost line LINKED to it by id
 * — recorded here (zero when the company did not charge it), or an existing
 * finance-company fee line chosen from the server's eligible list. Until one is
 * linked the deal cannot finalize, and the profit estimate counts the expected
 * fee on top of what is recorded. The linked line itself is listed with the
 * other costs below, where its payment is recorded.
 */
export function ExecutionFeeSection({
  limits,
  fee,
  lines,
  currency,
  scale,
  money,
  canManage,
  canReconcile,
  form,
  busy,
  onOpenForm,
  onCloseForm,
  t,
  onRecord,
  onAbandonRecord,
  onLink,
  onUnlink,
  onReconcile,
  onCorrect,
  onRemove,
}: Readonly<{
  limits: FeeInputLimits;
  fee: HandoverExecutionFee;
  lines: ReadonlyArray<HandoverCostLine>;
  currency: string;
  scale: number;
  money: (minor: number, currency: string) => string;
  canManage: boolean;
  /** `confirm:finance_disbursement` and the deal still open — independent of `canManage`. */
  canReconcile: boolean;
  /** The reconcile / correct / remove form that is open. The panel owns it: one form at a time. */
  form: ExecutionFeeForm | null;
  /** A direct-payment or add attempt is in flight or UNKNOWN: no form may be opened over it. */
  busy: boolean;
  onOpenForm: (form: ExecutionFeeForm) => void;
  onCloseForm: () => void;
  t: (key: string) => string;
  onRecord?: (values: ActualHandoverCost) => Promise<void>;
  onAbandonRecord?: () => void;
  onLink?: (feeId: string) => Promise<void>;
  onUnlink?: (feeId: string, reason: string) => Promise<void>;
  onReconcile?: (
    feeId: string,
    notes: string,
    expectedActualAmountMinor: number,
    expectedActualEvidenceRevision: number,
  ) => Promise<void>;
  /** Re-records the linked line's actual; every guard (reconciled, paid, frozen) stays on the server. */
  onCorrect?: (feeId: string, values: ActualHandoverCost) => Promise<void>;
  onRemove?: (feeId: string, reason: string) => Promise<void>;
}>) {
  const [mode, setMode] = useState<"IDLE" | "RECORD" | "UNLINK">("IDLE");
  const [linkId, setLinkId] = useState("");
  const [linking, setLinking] = useState(false);
  const [linkError, setLinkError] = useState<string | null>(null);
  const bound =
    fee.boundFeeId === null
      ? undefined
      : lines.find((line) => line._id === fee.boundFeeId);
  const eligible = lines.filter((line) =>
    fee.eligibleFeeIds.includes(line._id),
  );
  const describe = (line: HandoverCostLine) =>
    `${line.description || t(FEE_TYPE_LABEL[line.feeType] ?? line.feeType)} · ${
      line.actualAmountMinor === undefined
        ? t("FactUnavailable")
        : money(line.actualAmountMinor, line.currency)
    }`;
  const row: ExpectedHandoverRow = {
    templateIndex: -1,
    feeType: "FINANCE_COMPANY_FEE",
    description: t("ExecutionFeeLabel"),
    expectedAmountMinor: fee.expectedMinor,
    expectedAmountReason: fee.expectedMinor === null ? "UNSAFE_AMOUNT" : null,
    duplicateIdentity: false,
    actual: null,
  };
  const boundActual =
    bound?.actualAmountMinor === undefined
      ? undefined
      : { minor: bound.actualAmountMinor, currency: bound.currency };
  // Only a line in the deal's own currency can be compared with the expectation or edited here.
  const sameCurrency = bound !== undefined && bound.currency === currency;
  const access = executionFeeAccess(canManage, canReconcile, {
    onReconcile,
    onCorrect,
    onRemove,
  });
  const available = (
    candidate: ExecutionFeeForm,
    withAccess: ExecutionFeeAccess = access,
  ) => executionFeeFormAvailable(candidate, bound, currency, withAccess);
  // The open form, only while the shared decision still allows it; the narrowing
  // checks in the branches below are implied by it and only satisfy the types.
  const openForm = form !== null && available(form) ? form : null;
  const differs =
    fee.expectedMinor !== null &&
    boundActual !== undefined &&
    boundActual.minor !== fee.expectedMinor;
  const figures = (varianceTestId: string, actualTestId?: string) => (
    <FeeFigures
      expectedMinor={fee.expectedMinor}
      actual={boundActual}
      currency={currency}
      money={money}
      t={t}
      actualTestId={actualTestId}
      varianceTestId={varianceTestId}
    />
  );

  return (
    <section
      className="space-y-2 rounded-md border p-3 text-sm"
      data-testid="deal-execution-fee"
    >
      {mode === "RECORD" && onRecord ? (
        <TemplateActualForm
          limits={limits}
          row={row}
          scale={scale}
          currency={currency}
          t={t}
          onCancel={(afterUnknown) => {
            if (afterUnknown) onAbandonRecord?.();
            setMode("IDLE");
          }}
          onSubmit={async (values) => {
            await onRecord(values);
            setMode("IDLE");
          }}
        />
      ) : mode === "UNLINK" && bound && onUnlink ? (
        <VoidForm
          limits={limits}
          t={t}
          copy={{
            title: "ExecutionFeeUnlink",
            note: "ExecutionFeeUnlinkNote",
            confirm: "ExecutionFeeUnlink",
          }}
          onCancel={() => setMode("IDLE")}
          onSubmit={async (reason) => {
            await onUnlink(bound._id, reason);
            setMode("IDLE");
          }}
        />
      ) : openForm === "RECONCILE" && bound && boundActual && onReconcile ? (
        <ReconcileForm
          limits={limits}
          t={t}
          testId="deal-execution-fee-reconcile-form"
          currentActualMinor={boundActual.minor}
          currentEvidenceRevision={bound.actualEvidenceRevision ?? 0}
          formatAmount={(minor) => money(minor, boundActual.currency)}
          figures={figures("reconcile-variance")}
          differs={differs}
          onCancel={onCloseForm}
          onSubmit={async (notes, actualMinor, evidenceRevision) => {
            await onReconcile(bound._id, notes, actualMinor, evidenceRevision);
            onCloseForm();
          }}
        />
      ) : openForm === "CORRECT" && bound && onCorrect ? (
        <ActualForm
          limits={limits}
          line={bound}
          scale={scale}
          t={t}
          onCancel={onCloseForm}
          onSubmit={async (values) => {
            await onCorrect(bound._id, values);
            onCloseForm();
          }}
        />
      ) : openForm === "REMOVE" && bound && onRemove ? (
        <VoidForm
          limits={limits}
          t={t}
          onCancel={onCloseForm}
          onSubmit={async (reason) => {
            await onRemove(bound._id, reason);
            onCloseForm();
          }}
        />
      ) : (
        <>
          <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
            <div className="min-w-0 space-y-1">
              <p className="font-medium">{t("ExecutionFeeLabel")}</p>
              <p className="text-xs text-muted-foreground">
                {t("ExecutionFeeNote")}
              </p>
            </div>
            <div className="space-y-1 text-end">
              {figures(
                "deal-execution-fee-variance",
                "deal-execution-fee-actual",
              )}
            </div>
          </div>
          {fee.withheld && (
            <p
              className="text-xs text-amber-700 dark:text-amber-400"
              data-testid="deal-execution-fee-withheld"
            >
              {t("ProfitExecutionFeeUnclassified")}
            </p>
          )}
          {fee.unrecorded && (
            <p
              className="text-xs text-amber-700 dark:text-amber-400"
              data-testid="deal-execution-fee-unrecorded"
            >
              {t("ExecutionFeeUnrecorded")}
            </p>
          )}
          {canManage &&
            fee.unrecorded &&
            eligible.length === 0 &&
            lines.length > 0 && (
              <p
                className="text-xs text-muted-foreground"
                data-testid="deal-execution-fee-recorded-elsewhere"
              >
                {t("ExecutionFeeRecordedElsewhere")}
              </p>
            )}
          {bound && (
            // A div, not a p: the badge is a block-level element.
            <div
              className="text-xs text-muted-foreground"
              data-testid="deal-execution-fee-linked"
            >
              <Badge variant="outline" className="me-1.5">
                {t(STATUS_LABEL[bound.status] ?? bound.status)}
              </Badge>
              {t("ExecutionFeeLinkedTo")}: <bdi>{describe(bound)}</bdi>
            </div>
          )}
          {bound && !sameCurrency && (
            <p
              className="text-xs text-amber-700 dark:text-amber-400"
              data-testid="deal-execution-fee-currency"
            >
              {t("HandoverCostCurrencyDiffers")}
            </p>
          )}
          {/* `canManage` is already false on a closed deal: nobody is "waiting for an accountant" there, and a viewer who cannot manage is not the one waiting. */}
          {canManage &&
            !canReconcile &&
            available("RECONCILE", { ...access, canReconcile: true }) && (
              <p
                className="text-xs text-muted-foreground"
                data-testid="deal-execution-fee-reconcile-waiting"
              >
                {t("ReconcileNeedsAccountant")}
              </p>
            )}
          {canManage &&
            !canReconcile &&
            bound !== undefined &&
            sameCurrency &&
            !mayUndoCheck(bound.status, canReconcile) && (
              <p
                className="text-xs text-muted-foreground"
                data-testid="deal-execution-fee-reconciled-handoff"
              >
                {t("ReconciledNeedsAccountant")}
              </p>
            )}
          {bound && sameCurrency && (
            <div className="flex flex-wrap items-center justify-end gap-2">
              {available("RECONCILE") && (
                <Button
                  type="button"
                  size="sm"
                  disabled={busy}
                  onClick={() => onOpenForm("RECONCILE")}
                >
                  <CheckCheck className="h-4 w-4 me-1.5" />
                  {t("ReconcileDealFee")}
                </Button>
              )}
              {available("CORRECT") && (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={busy}
                  onClick={() => onOpenForm("CORRECT")}
                >
                  {t("ExecutionFeeCorrectAmount")}
                </Button>
              )}
              {available("REMOVE") && (
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  className="text-destructive hover:text-destructive"
                  disabled={busy}
                  onClick={() => onOpenForm("REMOVE")}
                >
                  {t("RemoveHandoverCost")}
                </Button>
              )}
            </div>
          )}
          {canManage && fee.unrecorded && (
            <div className="flex flex-wrap items-end justify-end gap-2">
              {onLink && eligible.length > 0 && (
                <>
                  <div className="min-w-48 flex-1 space-y-1.5">
                    <Label htmlFor="deal-execution-fee-link">
                      {t("ExecutionFeeLinkLabel")}
                    </Label>
                    <select
                      id="deal-execution-fee-link"
                      className={selectClass}
                      value={linkId}
                      disabled={linking}
                      onChange={(event) => setLinkId(event.target.value)}
                    >
                      <option value="">
                        {t("ExecutionFeeLinkPlaceholder")}
                      </option>
                      {eligible.map((line) => (
                        <option key={line._id} value={line._id}>
                          {describe(line)}
                        </option>
                      ))}
                    </select>
                  </div>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={linking || linkId === ""}
                    onClick={async () => {
                      setLinking(true);
                      setLinkError(null);
                      try {
                        await onLink(linkId);
                        setLinkId("");
                      } catch (caught) {
                        setLinkError(
                          caught instanceof Error
                            ? caught.message
                            : t("UnexpectedError"),
                        );
                      } finally {
                        setLinking(false);
                      }
                    }}
                  >
                    {linking && (
                      <Loader2 className="h-4 w-4 me-1.5 animate-spin" />
                    )}
                    {t("ExecutionFeeLink")}
                  </Button>
                </>
              )}
              {onRecord && (
                <Button
                  type="button"
                  size="sm"
                  disabled={linking}
                  onClick={() => setMode("RECORD")}
                >
                  {t("ExecutionFeeRecord")}
                </Button>
              )}
            </div>
          )}
          {linkError && (
            <p role="alert" className="text-xs font-medium text-destructive">
              {linkError}
            </p>
          )}
          {canManage &&
            bound &&
            onUnlink &&
            bound.directPayment === undefined &&
            bound.handoverPayment !== "PAID_CUSTODY" && (
              <div className="flex justify-end">
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  onClick={() => setMode("UNLINK")}
                >
                  {t("ExecutionFeeUnlink")}
                </Button>
              </div>
            )}
        </>
      )}
    </section>
  );
}

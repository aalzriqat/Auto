import type { ReactNode } from "react";
import { Pencil, Trash2, CheckCheck } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import type {
  HandoverCostLine,
  ExpectedHandoverRow,
  HandoverExpectedCosts,
  HandoverCostsDenomination,
  FeeInputLimits,
} from "./types";
import { FEE_TYPE_LABEL, STATUS_LABEL } from "./constants";
import { CostColumnHeadings } from "./CostListParts";
import { TemplateActualForm } from "./TemplateActualForm";
import { ActualForm } from "./ActualForm";
import { VoidForm } from "./VoidForm";
import { FeeFigures, FeeVariance } from "./FeeFigures";
import { ReconcileForm } from "./ReconcileForm";
import type { HandoverCostsPanelProps } from "./panelProps";
import { ReconciledHandoff } from "./ReconciledHandoff";

export function ConfiguredFeeChecklist({
  limits,
  checklist,
  lines,
  money,
  t,
  scaleOf,
  denomination,
  canManage,
  canReconcile,
  mayReconcile,
  submittingAny,
  paymentPending,
  editingId,
  voidingId,
  reconcilingId,
  recordingTemplateIndex,
  setEditingId,
  setVoidingId,
  setReconcilingId,
  setRecordingTemplateIndex,
  closeAddForm,
  mayUndo,
  renderPaymentRow,
  onReconcile,
  onRecordActual,
  onVoid,
  onRecordTemplateActual,
  onAbandonTemplateActual,
}: Readonly<{
  limits: FeeInputLimits;
  checklist: HandoverExpectedCosts;
  lines: ReadonlyArray<HandoverCostLine>;
  scaleOf: (currency: string) => number;
  recordingTemplateIndex: number | null;
  setRecordingTemplateIndex: (index: number | null) => void;
  money: (minor: number, currency: string) => string;
  t: (key: string) => string;
  denomination: HandoverCostsDenomination;
  /** The raw `create:finance_application` right (the waiting notes read it as given). */
  canManage: boolean;
  /** The raw `confirm:finance_disbursement` right, as the panel received it. */
  canReconcile: boolean;
  /** `canReconcile` with the closed-deal rule applied. */
  mayReconcile: boolean;
  submittingAny: boolean;
  paymentPending: boolean;
  editingId: string | null;
  voidingId: string | null;
  reconcilingId: string | null;
  setEditingId: (id: string | null) => void;
  setVoidingId: (id: string | null) => void;
  setReconcilingId: (id: string | null) => void;
  /** Hides the add form; false while an attempt is in flight (the caller must not proceed). */
  closeAddForm: () => boolean;
  mayUndo: (status: string) => boolean;
  renderPaymentRow: (line: HandoverCostLine | undefined) => ReactNode;
  onReconcile: HandoverCostsPanelProps["onReconcile"];
  onRecordActual: HandoverCostsPanelProps["onRecordActual"];
  onVoid: HandoverCostsPanelProps["onVoid"];
  onRecordTemplateActual: HandoverCostsPanelProps["onRecordTemplateActual"];
  onAbandonTemplateActual: HandoverCostsPanelProps["onAbandonTemplateActual"];
}>) {
  /**
   * The served line a configured row's actual points at — EXACT lookup, or
   * nothing. The shared edit/void forms act on a LINE, so a row whose line is
   * not in the served payload (a moment between two query results, a legacy
   * payload) gets no edit/void controls rather than a fabricated target.
   */
  const lineFor = (row: ExpectedHandoverRow): HandoverCostLine | undefined =>
    row.actual === null
      ? undefined
      : lines.find((line) => line._id === row.actual?.feeId);
  /**
   * The recorded actual of a configured row as the variance and figures read it:
   * absent until it has an amount. The currency travels with it, so a gap is
   * drawn only against the expectation's own currency (`FeeVariance`).
   */
  const configuredActual = (row: ExpectedHandoverRow) =>
    row.actual?.actualAmountMinor === undefined
      ? undefined
      : { minor: row.actual.actualAmountMinor, currency: row.actual.currency };
  return (
    <section className="space-y-2" data-testid="deal-handover-expected">
      <div className="space-y-0.5">
        <p className="text-sm font-medium">{t("HandoverExpectedHeading")}</p>
        <p className="text-xs text-muted-foreground">
          {t("HandoverExpectedNote")}
        </p>
      </div>
      <CostColumnHeadings expectedLabel={t("CostExpected")} t={t} />
      <ul className="space-y-1.5">
        {checklist.rows.map((row) => (
          <li
            key={row.templateIndex}
            className="rounded-md border p-3 text-sm"
            data-testid={`deal-handover-expected-${row.templateIndex}`}
          >
            {recordingTemplateIndex === row.templateIndex &&
            onRecordTemplateActual ? (
              <TemplateActualForm
                limits={limits}
                row={row}
                scale={scaleOf(checklist.currency)}
                currency={checklist.currency}
                t={t}
                onCancel={(afterUnknown) => {
                  if (afterUnknown) onAbandonTemplateActual?.(row);
                  setRecordingTemplateIndex(null);
                }}
                onSubmit={async (values) => {
                  await onRecordTemplateActual(row, values);
                  setRecordingTemplateIndex(null);
                }}
              />
            ) : (
              <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2 md:grid md:grid-cols-[minmax(0,1fr)_auto] md:items-center">
                <div className="min-w-0 space-y-1">
                  <p className="font-medium">
                    {t(FEE_TYPE_LABEL[row.feeType] ?? row.feeType)}
                    {row.description && (
                      <span className="text-muted-foreground">
                        {" · "}
                        <bdi>{row.description}</bdi>
                      </span>
                    )}
                  </p>
                  {/* A div, not a p: `Badge` renders a div, and a div inside a p is
                                  invalid HTML that the browser re-parents on hydration. */}
                  <div className="text-xs text-muted-foreground">
                    <Badge variant="outline" className="me-1.5">
                      {row.actual
                        ? t(
                            STATUS_LABEL[row.actual.status] ??
                              row.actual.status,
                          )
                        : t("CostNotRecorded")}
                    </Badge>
                    {row.duplicateIdentity && (
                      <Badge variant="outline" className="me-1.5">
                        {t("TemplateConfiguredTwice")}
                      </Badge>
                    )}
                  </div>
                  <FeeVariance
                    expectedMinor={row.expectedAmountMinor}
                    actual={configuredActual(row)}
                    currency={checklist.currency}
                    money={money}
                    t={t}
                    testId={`deal-handover-expected-${row.templateIndex}-variance`}
                  />
                </div>
                <div className="flex items-start gap-3 md:flex-row-reverse md:items-center">
                  <dl className="grid grid-cols-[auto_auto] gap-x-3 text-end text-xs md:w-56 md:grid-cols-2">
                    <dt className="text-muted-foreground md:sr-only">
                      {t("CostExpected")}
                    </dt>
                    <dd className="tabular-nums">
                      {row.expectedAmountMinor === null ? (
                        <span
                          className="font-normal text-amber-700 dark:text-amber-400"
                          data-testid={`deal-handover-expected-${row.templateIndex}-unreadable`}
                        >
                          {t("CostExpectedUnreadable")}
                        </span>
                      ) : (
                        <bdi dir="ltr">
                          {money(row.expectedAmountMinor, checklist.currency)}
                        </bdi>
                      )}
                    </dd>
                    <dt className="text-muted-foreground md:sr-only">
                      {t("CostActual")}
                    </dt>
                    <dd className="font-semibold tabular-nums text-money-out">
                      {row.actual?.actualAmountMinor === undefined ? (
                        <span className="font-normal text-muted-foreground">
                          {t("FactUnavailable")}
                        </span>
                      ) : (
                        <bdi dir="ltr">
                          {money(
                            row.actual.actualAmountMinor,
                            row.actual.currency,
                          )}
                        </bdi>
                      )}
                    </dd>
                  </dl>
                  {canManage &&
                    row.actual === null &&
                    onRecordTemplateActual && (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={submittingAny}
                        onClick={() => {
                          if (!closeAddForm()) return;
                          setEditingId(null);
                          setVoidingId(null);
                          setReconcilingId(null);
                          setRecordingTemplateIndex(row.templateIndex);
                        }}
                      >
                        {t("RecordTemplateActual")}
                      </Button>
                    )}
                  {canManage &&
                    row.actual !== null &&
                    row.actual.currency !== denomination.code &&
                    lineFor(row) && (
                      <span
                        className="text-xs text-amber-700 dark:text-amber-400"
                        data-testid={`deal-handover-cost-${row.actual.feeId}-currency`}
                      >
                        {t("HandoverCostCurrencyDiffers")}
                      </span>
                    )}
                  {(canManage ||
                    (mayReconcile &&
                      row.actual?.currency === denomination.code)) &&
                    row.actual !== null &&
                    lineFor(row) && (
                      <div className="flex gap-1">
                        {canManage &&
                          row.actual.currency === denomination.code &&
                          row.actual.status !== "RECONCILED" &&
                          onReconcile &&
                          !canReconcile && (
                            <span
                              className="text-xs text-muted-foreground"
                              data-testid={`deal-handover-reconcile-${row.actual.feeId}-waiting`}
                            >
                              {t("ReconcileNeedsAccountant")}
                            </span>
                          )}
                        {mayReconcile &&
                          row.actual.currency === denomination.code &&
                          row.actual.status !== "RECONCILED" &&
                          onReconcile && (
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon"
                              className="h-7 w-7 text-emerald-600 hover:text-emerald-700"
                              aria-label={t("ReconcileDealFee")}
                              disabled={submittingAny || paymentPending}
                              onClick={() => {
                                if (!closeAddForm()) return;
                                setRecordingTemplateIndex(null);
                                setEditingId(null);
                                setVoidingId(null);
                                setReconcilingId(row.actual?.feeId ?? null);
                              }}
                            >
                              <CheckCheck className="h-3.5 w-3.5" />
                            </Button>
                          )}
                        {canManage && !mayUndo(row.actual.status) && (
                          <ReconciledHandoff feeId={row.actual.feeId} t={t} />
                        )}
                        {canManage && (
                          <>
                            {row.actual.currency === denomination.code &&
                              mayUndo(row.actual.status) && (
                                <Button
                                  type="button"
                                  variant="ghost"
                                  size="icon"
                                  className="h-7 w-7"
                                  aria-label={t("RecordActualCost")}
                                  disabled={submittingAny || paymentPending}
                                  onClick={() => {
                                    if (!closeAddForm()) return;
                                    setRecordingTemplateIndex(null);
                                    setVoidingId(null);
                                    setReconcilingId(null);
                                    setEditingId(row.actual?.feeId ?? null);
                                  }}
                                >
                                  <Pencil className="h-3.5 w-3.5" />
                                </Button>
                              )}
                            {mayUndo(row.actual.status) && (
                              <Button
                                type="button"
                                variant="ghost"
                                size="icon"
                                className="h-7 w-7 text-destructive hover:text-destructive"
                                aria-label={t("RemoveHandoverCost")}
                                disabled={submittingAny || paymentPending}
                                onClick={() => {
                                  if (!closeAddForm()) return;
                                  setRecordingTemplateIndex(null);
                                  setEditingId(null);
                                  setReconcilingId(null);
                                  setVoidingId(row.actual?.feeId ?? null);
                                }}
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </Button>
                            )}
                          </>
                        )}
                      </div>
                    )}
                </div>
              </div>
            )}
            {row.actual !== null && renderPaymentRow(lineFor(row))}
            {row.actual !== null &&
              editingId === row.actual.feeId &&
              lineFor(row) && (
                <div className="mt-3">
                  <ActualForm
                    limits={limits}
                    line={lineFor(row) as HandoverCostLine}
                    scale={scaleOf(row.actual.currency)}
                    t={t}
                    onCancel={() => setEditingId(null)}
                    onSubmit={async (values) => {
                      await onRecordActual(
                        (lineFor(row) as HandoverCostLine)._id,
                        values,
                      );
                      setEditingId(null);
                    }}
                  />
                </div>
              )}
            {row.actual !== null &&
              voidingId === row.actual.feeId &&
              lineFor(row) && (
                <div className="mt-3">
                  <VoidForm
                    limits={limits}
                    t={t}
                    onCancel={() => setVoidingId(null)}
                    onSubmit={async (reason) => {
                      await onVoid(
                        (lineFor(row) as HandoverCostLine)._id,
                        reason,
                      );
                      setVoidingId(null);
                    }}
                  />
                </div>
              )}
            {row.actual !== null &&
              row.actual.actualAmountMinor !== undefined &&
              reconcilingId === row.actual.feeId &&
              lineFor(row) && (
                <div className="mt-3">
                  <ReconcileForm
                    limits={limits}
                    t={t}
                    testId={`deal-handover-expected-reconcile-${row.templateIndex}-form`}
                    figures={
                      <FeeFigures
                        expectedMinor={row.expectedAmountMinor}
                        actual={configuredActual(row)}
                        currency={checklist.currency}
                        money={money}
                        t={t}
                        varianceTestId={`deal-handover-expected-reconcile-${row.templateIndex}-variance`}
                      />
                    }
                    differs={
                      row.expectedAmountMinor !== null &&
                      row.actual.currency === checklist.currency &&
                      row.expectedAmountMinor !== row.actual.actualAmountMinor
                    }
                    currentActualMinor={row.actual.actualAmountMinor}
                    currentEvidenceRevision={
                      (lineFor(row) as HandoverCostLine)
                        .actualEvidenceRevision ?? 0
                    }
                    formatAmount={(minor) =>
                      money(minor, row.actual?.currency ?? denomination.code)
                    }
                    onCancel={() => setReconcilingId(null)}
                    onSubmit={async (notes, actualMinor, evidenceRevision) => {
                      if (onReconcile) {
                        await onReconcile(
                          (lineFor(row) as HandoverCostLine)._id,
                          notes,
                          actualMinor,
                          evidenceRevision,
                        );
                      }
                      setReconcilingId(null);
                    }}
                  />
                </div>
              )}
          </li>
        ))}
      </ul>
      <p className="pt-1 text-sm font-medium">{t("AdditionalCostsHeading")}</p>
    </section>
  );
}

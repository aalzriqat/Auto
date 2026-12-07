import type { ReactNode } from "react";
import { Pencil, Trash2, CheckCheck } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import type {
  HandoverCostLine,
  HandoverCostsDenomination,
  FeeInputLimits,
} from "./types";
import { FEE_TYPE_LABEL, STATUS_LABEL } from "./constants";
import { ActualForm } from "./ActualForm";
import { VoidForm } from "./VoidForm";
import { FeeVariance, LineFigures } from "./FeeFigures";
import { ReconcileForm } from "./ReconcileForm";
import type { HandoverCostsPanelProps } from "./panelProps";
import { ReconciledHandoff } from "./ReconciledHandoff";

export function HandoverCostLineList({
  limits,
  live,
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
  setEditingId,
  setVoidingId,
  setReconcilingId,
  closeAddForm,
  mayUndo,
  sectionFeeId,
  renderPaymentRow,
  onReconcile,
  onRecordActual,
  onVoid,
}: Readonly<{
  limits: FeeInputLimits;
  live: ReadonlyArray<HandoverCostLine>;
  scaleOf: (currency: string) => number;
  /** The execution fee's bound line while its section is drawn: that section acts on it, not this list. */
  sectionFeeId: string | null;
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
}>) {
  // A line in another currency than the deal's (a legacy record) blocks closing
  // but its figures are not the deal's: it can be neither recorded nor
  // reconciled here, only removed (`voidDealFee` judges no currency).
  const inDealCurrency = (line: HandoverCostLine) =>
    line.currency === denomination.code;
  return (
    <ul className="space-y-2">
      {live.map((line) => (
        <li
          key={line._id}
          className="rounded-md border p-3 text-sm"
          data-testid={`deal-handover-cost-${line._id}`}
        >
          {reconcilingId === line._id &&
          line.actualAmountMinor !== undefined ? (
            <ReconcileForm
              limits={limits}
              t={t}
              testId={`deal-handover-reconcile-${line._id}-form`}
              figures={
                <LineFigures
                  line={line}
                  money={money}
                  t={t}
                  varianceTestId={`deal-handover-reconcile-${line._id}-variance`}
                />
              }
              differs={
                line.estimatedAmountMinor !== undefined &&
                line.estimatedAmountMinor !== line.actualAmountMinor
              }
              currentActualMinor={line.actualAmountMinor}
              currentEvidenceRevision={line.actualEvidenceRevision ?? 0}
              formatAmount={(minor) => money(minor, line.currency)}
              onCancel={() => setReconcilingId(null)}
              onSubmit={async (notes, actualMinor, evidenceRevision) => {
                if (onReconcile) {
                  await onReconcile(
                    line._id,
                    notes,
                    actualMinor,
                    evidenceRevision,
                  );
                }
                setReconcilingId(null);
              }}
            />
          ) : editingId === line._id ? (
            <ActualForm
              limits={limits}
              line={line}
              scale={scaleOf(line.currency)}
              t={t}
              onCancel={() => setEditingId(null)}
              onSubmit={async (values) => {
                await onRecordActual(line._id, values);
                setEditingId(null);
              }}
            />
          ) : voidingId === line._id ? (
            <VoidForm
              limits={limits}
              t={t}
              onCancel={() => setVoidingId(null)}
              onSubmit={async (reason) => {
                await onVoid(line._id, reason);
                setVoidingId(null);
              }}
            />
          ) : (
            <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2 md:grid md:grid-cols-[minmax(0,1fr)_auto] md:items-center">
              <div className="min-w-0 space-y-1">
                <p className="font-medium">
                  {t(FEE_TYPE_LABEL[line.feeType] ?? line.feeType)}
                  {line.description && (
                    <span className="text-muted-foreground">
                      {" · "}
                      <bdi>{line.description}</bdi>
                    </span>
                  )}
                </p>
                {/* A div, not a p — see the configured-fee row above. */}
                <div className="text-xs text-muted-foreground">
                  <Badge variant="outline" className="me-1.5">
                    {t(STATUS_LABEL[line.status] ?? line.status)}
                  </Badge>
                  {line.receiptReference && (
                    <>
                      {t("ReceiptReferenceLabel")}:{" "}
                      <bdi dir="ltr">{line.receiptReference}</bdi>
                    </>
                  )}
                </div>
                <FeeVariance
                  expectedMinor={line.estimatedAmountMinor ?? null}
                  actual={
                    line.actualAmountMinor === undefined
                      ? undefined
                      : {
                          minor: line.actualAmountMinor,
                          currency: line.currency,
                        }
                  }
                  currency={denomination.code}
                  money={money}
                  t={t}
                  testId={`deal-handover-cost-${line._id}-variance`}
                />
              </div>
              <div className="flex items-start gap-3 md:flex-row-reverse md:items-center">
                <dl className="grid grid-cols-[auto_auto] gap-x-3 text-end text-xs md:w-56 md:grid-cols-2">
                  <dt className="text-muted-foreground md:sr-only">
                    {t("CostEstimated")}
                  </dt>
                  <dd className="tabular-nums">
                    {line.estimatedAmountMinor === undefined ? (
                      <span className="text-muted-foreground">
                        {t("FactUnavailable")}
                      </span>
                    ) : (
                      <bdi dir="ltr">
                        {money(line.estimatedAmountMinor, line.currency)}
                      </bdi>
                    )}
                  </dd>
                  <dt className="text-muted-foreground md:sr-only">
                    {t("CostActual")}
                  </dt>
                  <dd className="font-semibold tabular-nums text-money-out">
                    {line.actualAmountMinor === undefined ? (
                      <span className="font-normal text-muted-foreground">
                        {t("FactUnavailable")}
                      </span>
                    ) : (
                      <bdi dir="ltr">
                        {money(line.actualAmountMinor, line.currency)}
                      </bdi>
                    )}
                  </dd>
                </dl>
                {canManage &&
                  line._id !== sectionFeeId &&
                  !inDealCurrency(line) && (
                    <span
                      className="text-xs text-amber-700 dark:text-amber-400"
                      data-testid={`deal-handover-cost-${line._id}-currency`}
                    >
                      {t("HandoverCostCurrencyDiffers")}
                    </span>
                  )}
                {(canManage || (mayReconcile && inDealCurrency(line))) &&
                  line._id !== sectionFeeId && (
                    <div className="flex gap-1">
                      {canManage &&
                        inDealCurrency(line) &&
                        line.actualAmountMinor !== undefined &&
                        line.status !== "RECONCILED" &&
                        onReconcile &&
                        !canReconcile && (
                          <span
                            className="text-xs text-muted-foreground"
                            data-testid={`deal-handover-reconcile-${line._id}-waiting`}
                          >
                            {t("ReconcileNeedsAccountant")}
                          </span>
                        )}
                      {mayReconcile &&
                        inDealCurrency(line) &&
                        line.actualAmountMinor !== undefined &&
                        line.status !== "RECONCILED" &&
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
                              setEditingId(null);
                              setVoidingId(null);
                              setReconcilingId(line._id);
                            }}
                          >
                            <CheckCheck className="h-3.5 w-3.5" />
                          </Button>
                        )}
                      {canManage && !mayUndo(line.status) && (
                        <ReconciledHandoff feeId={line._id} t={t} />
                      )}
                      {canManage && (
                        <>
                          {inDealCurrency(line) && mayUndo(line.status) && (
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon"
                              className="h-7 w-7"
                              aria-label={t("RecordActualCost")}
                              disabled={submittingAny || paymentPending}
                              onClick={() => {
                                if (!closeAddForm()) return;
                                setVoidingId(null);
                                setReconcilingId(null);
                                setEditingId(line._id);
                              }}
                            >
                              <Pencil className="h-3.5 w-3.5" />
                            </Button>
                          )}
                          {mayUndo(line.status) && (
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon"
                              className="h-7 w-7 text-destructive hover:text-destructive"
                              aria-label={t("RemoveHandoverCost")}
                              disabled={submittingAny || paymentPending}
                              onClick={() => {
                                if (!closeAddForm()) return;
                                setEditingId(null);
                                setReconcilingId(null);
                                setVoidingId(line._id);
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
          {renderPaymentRow(line)}
        </li>
      ))}
    </ul>
  );
}

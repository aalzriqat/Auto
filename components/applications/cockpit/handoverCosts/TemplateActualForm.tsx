"use client";

import { useState } from "react";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { economicDateInputToMs, economicTodayDateInput } from "@/lib/dateInput";
import type {
  ExpectedHandoverRow,
  ActualHandoverCost,
  FeeInputLimits,
} from "./types";
import { FEE_TYPE_LABEL } from "./constants";
import { HandoverCostAttemptError } from "./HandoverCostAttemptError";
import { parseMajor } from "./parseMajor";
import { AmountRefusal } from "./AmountRefusal";

export function TemplateActualForm({
  limits,
  row,
  scale,
  currency,
  t,
  onCancel,
  onSubmit,
}: Readonly<{
  limits: FeeInputLimits;
  row: ExpectedHandoverRow;
  /** The scale of the deal's denomination — the amount is recorded in it. */
  scale: number;
  currency: string;
  t: (key: string) => string;
  /** `afterUnknown`: the form is closing on an attempt whose result never arrived. */
  onCancel: (afterUnknown: boolean) => void;
  onSubmit: (values: ActualHandoverCost) => Promise<void>;
}>) {
  const [amount, setAmount] = useState("");
  const [paidOn, setPaidOn] = useState("");
  const [reference, setReference] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /**
   * The exact payload of an attempt whose result was LOST. From then on the
   * fields freeze and Retry replays this verbatim under the same retained
   * identity: the server deduplicates by identity plus a fingerprint of the
   * whole payload, so a changed amount under that identity would be refused as
   * a different intent. A REFUSED attempt (the server's own answer, nothing
   * committed) does not freeze anything — the identity is released by the
   * container and the next submit is a new command.
   *
   * What makes the simpler lifecycle SAFE here, unlike the additional-cost
   * form: the server keeps ONE live line per (deal, position). Whatever the
   * operator does after a lost response — replay, cancel and record again
   * under a new identity — at most one actual can ever land on this row; the
   * second attempt is either the first to commit or is refused because the
   * lost one did.
   */
  const [frozen, setFrozen] = useState<ActualHandoverCost | null>(null);
  const amountMinor = parseMajor(amount, scale);
  const amountInvalid = amount.trim() !== "" && amountMinor === null;
  const fieldId = `handover-expected-${row.templateIndex}`;

  return (
    <form
      className="space-y-3"
      data-testid={`deal-handover-expected-record-${row.templateIndex}`}
      onSubmit={async (event) => {
        event.preventDefault();
        if (submitting) return;
        const values: ActualHandoverCost | null =
          frozen ??
          (amountMinor === null
            ? null
            : {
                actualAmountMinor: amountMinor,
                paidAt: paidOn ? economicDateInputToMs(paidOn) : undefined,
                receiptReference: reference.trim() || undefined,
                currency,
              });
        if (values === null) {
          setError(t("CostAmountRequired"));
          return;
        }
        setSubmitting(true);
        setError(null);
        try {
          await onSubmit(values);
        } catch (caught) {
          const outcome =
            caught instanceof HandoverCostAttemptError
              ? caught.outcome
              : "UNKNOWN";
          if (outcome === "UNKNOWN") setFrozen(values);
          setError(
            caught instanceof Error ? caught.message : t("UnexpectedError"),
          );
        } finally {
          setSubmitting(false);
        }
      }}
    >
      <p className="text-sm font-medium">
        {t(FEE_TYPE_LABEL[row.feeType] ?? row.feeType)}
        {row.description && (
          <span className="text-muted-foreground">
            {" · "}
            <bdi>{row.description}</bdi>
          </span>
        )}
      </p>
      <p className="text-xs text-muted-foreground">
        {t("CostExpected")}:{" "}
        {row.expectedAmountMinor === null ? (
          <span className="text-amber-700 dark:text-amber-400">
            {t("CostExpectedUnreadable")}
          </span>
        ) : (
          <bdi dir="ltr">
            {row.expectedAmountMinor / Math.pow(10, scale)} {currency}
          </bdi>
        )}
      </p>
      {frozen && (
        <p
          className="text-xs text-amber-700 dark:text-amber-400"
          data-testid={`deal-handover-expected-record-${row.templateIndex}-frozen`}
        >
          {t("HandoverCostRetryFrozenUnknown")}
        </p>
      )}
      <fieldset disabled={frozen !== null || submitting} className="contents">
        <div className="grid gap-3 sm:grid-cols-3">
          <div className="space-y-1.5">
            <Label htmlFor={`${fieldId}-amount`}>
              {t("CostActual")} · {t("CostAmountLabel")} (
              <bdi dir="ltr">{currency}</bdi>)
            </Label>
            <Input
              id={`${fieldId}-amount`}
              inputMode="decimal"
              className="tabular-nums"
              value={amount}
              aria-invalid={amountInvalid}
              onChange={(event) => setAmount(event.target.value)}
            />
            <AmountRefusal amount={amount} scale={scale} t={t} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor={`${fieldId}-paid-on`}>{t("CostPaidOnLabel")}</Label>
            <Input
              id={`${fieldId}-paid-on`}
              type="date"
              max={economicTodayDateInput()}
              value={paidOn}
              onChange={(event) => setPaidOn(event.target.value)}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor={`${fieldId}-reference`}>
              {t("ReceiptReferenceLabel")}
            </Label>
            <Input
              id={`${fieldId}-reference`}
              maxLength={limits.receiptReference}
              value={reference}
              onChange={(event) => setReference(event.target.value)}
            />
          </div>
        </div>
      </fieldset>
      {error && (
        <p role="alert" className="text-xs font-medium text-destructive">
          {error}
        </p>
      )}
      <div className="flex justify-end gap-2">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={submitting}
          onClick={() => onCancel(frozen !== null)}
        >
          {t("Cancel")}
        </Button>
        <Button
          type="submit"
          size="sm"
          disabled={submitting || (frozen === null && amountMinor === null)}
        >
          {submitting && <Loader2 className="h-4 w-4 me-1.5 animate-spin" />}
          {t(frozen ? "RetryHandoverCost" : "SaveActualCost")}
        </Button>
      </div>
    </form>
  );
}

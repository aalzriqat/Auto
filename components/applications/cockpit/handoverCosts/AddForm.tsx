"use client";

import { useState } from "react";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { economicDateInputToMs, economicTodayDateInput } from "@/lib/dateInput";
import type { Id } from "@/convex/_generated/dataModel";
import type {
  HandoverCostSource,
  NewHandoverCost,
  AddIntent,
  AddAttempt,
} from "./types";
import {
  HANDOVER_FEE_TYPES,
  type HandoverFeeType,
  HANDOVER_TREATMENTS,
  type HandoverTreatment,
  HANDOVER_PAYEES,
  type HandoverPayee,
  defaultTreatmentFor,
  FEE_TYPE_LABEL,
  TREATMENT_LABEL,
  PAYEE_LABEL,
  selectClass,
} from "./constants";
import { parseMajor, AmountRefusal } from "./amountInput";
import { PaidBySection } from "./PaidBySection";
import { useFeeInputLimits } from "./feeInputLimitsContext";

export function AddForm({
  intent,
  attempt,
  dealClosed,
  costSource,
  t,
  onCancel,
  onSubmit,
}: Readonly<{
  /** Minted by the panel when the form opened; carries the captured denomination. */
  intent: AddIntent;
  /** The panel's record of this intent's attempt, or null before the first one. */
  attempt: AddAttempt | null;
  dealClosed: boolean;
  costSource: HandoverCostSource;
  t: (key: string) => string;
  onCancel: () => void;
  onSubmit: (values: NewHandoverCost) => Promise<void>;
}>) {
  const limits = useFeeInputLimits();
  const [feeType, setFeeType] = useState<HandoverFeeType>("OWNERSHIP_TRANSFER");
  const [treatment, setTreatment] = useState<HandoverTreatment>(
    defaultTreatmentFor("OWNERSHIP_TRANSFER"),
  );
  const [payee, setPayee] = useState<HandoverPayee>("GOVERNMENT");
  const [description, setDescription] = useState("");
  const [amount, setAmount] = useState("");
  const [paidOn, setPaidOn] = useState("");
  const [reference, setReference] = useState("");
  /**
   * Whose custody the cash came out of, when this caller charges it directly.
   * The answer is what the operator SAW: the one record on offer when the
   * form opened, or their explicit pick. It is fixed at that moment, never
   * re-derived from the live read — a record swapped, closed or newly opened
   * under an open form would otherwise charge somebody else, or nobody,
   * without anyone choosing it. With several on offer, the form asks.
   */
  const payers = costSource.kind === "CHARGE" ? costSource.payers : [];
  const [chosenCustodyId, setChosenCustodyId] =
    useState<Id<"financeDealCustody"> | null>(() =>
      costSource.kind === "CHARGE" && costSource.payers.length === 1
        ? costSource.payers[0].custodyId
        : null,
    );
  const payer =
    payers.find((option) => option.custodyId === chosenCustodyId) ?? null;
  // The answered record stopped being offered while the form was open, or
  // custody stopped being open at all. Say so and let the operator decide.
  const payerGone = chosenCustodyId !== null && payer === null;
  const payerUnchosen =
    (costSource.kind === "CHARGE" && payer === null && !payerGone) ||
    costSource.kind === "LOADING";
  const [validation, setValidation] = useState<string | null>(null);
  /**
   * The denomination this form was OPENED under — captured by the panel with
   * the intent (SCRUM-319). The amount is parsed at this scale and sent with
   * this code on every attempt, including a retry — never re-read from the
   * deal at submit time, so a settings change while the form is open cannot
   * silently reinterpret what the operator typed. If it no longer matches
   * the deal, the server refuses with nothing committed and says so here.
   */
  const { currency, scale } = intent;
  /**
   * Once an attempt has gone out under this intent, the fields FREEZE. The
   * server deduplicates a retry by the command identity and a fingerprint of
   * the WHOLE persisted payload, so a retry that changed anything at all
   * would be refused as a different intent under the same key. Retry
   * therefore replays the panel's stored payload verbatim; changing anything
   * means cancelling this intent and opening a new form (a new command).
   */
  const submitting = attempt?.status === "SUBMITTING";
  const attempted = attempt !== null;
  const lastOutcome =
    attempt && attempt.status !== "SUBMITTING" ? attempt.status : null;
  const error =
    validation ?? (lastOutcome !== null ? (attempt?.message ?? null) : null);

  const amountMinor = parseMajor(amount, scale);
  const amountInvalid = amount.trim() !== "" && amountMinor === null;

  return (
    <form
      className="space-y-3 rounded-md border border-dashed p-3"
      data-testid="deal-handover-cost-add"
      data-intent={intent.intentId}
      onSubmit={(event) => {
        event.preventDefault();
        if (submitting) return;
        // A retry replays exactly what went out the first time.
        if (attempt) {
          void onSubmit(attempt.values);
          return;
        }
        if (amountMinor === null) {
          setValidation(t("CostAmountRequired"));
          return;
        }
        if (payerGone) {
          setValidation(t("CostPaidFromCustodyGone"));
          return;
        }
        if (payerUnchosen) {
          setValidation(t("CostPaidByRequired"));
          return;
        }
        setValidation(null);
        // An ADDITIONAL cost is what was actually paid. There is no expected
        // figure to type: expectations are the finance company's, read from
        // the deal's frozen snapshot, and this form never authors one.
        void onSubmit({
          intentId: intent.intentId,
          currency,
          feeType,
          description: description.trim() || undefined,
          estimatedAmountMinor: undefined,
          actualAmountMinor: amountMinor,
          paidTo: payee,
          accountingTreatment: treatment,
          paidAt: paidOn ? economicDateInputToMs(paidOn) : undefined,
          receiptReference: reference.trim() || undefined,
          custodyId: payer?.custodyId,
        });
      }}
    >
      <p className="text-sm font-medium">{t("AddHandoverCost")}</p>
      <p className="text-xs text-muted-foreground">{t("AdditionalCostNote")}</p>
      {dealClosed && (
        <p className="text-xs text-muted-foreground">
          {t("HandoverCostAfterCloseNote")}
        </p>
      )}
      {attempted && (
        <p
          className="text-xs text-amber-700 dark:text-amber-400"
          data-testid="deal-handover-cost-add-frozen"
        >
          {t(
            lastOutcome === "UNKNOWN"
              ? "HandoverCostRetryFrozenUnknown"
              : "HandoverCostRetryFrozen",
          )}
        </p>
      )}
      <fieldset disabled={attempted || submitting} className="contents">
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-1.5">
            <Label htmlFor="handover-cost-type">{t("CostTypeLabel")}</Label>
            <select
              id="handover-cost-type"
              className={selectClass}
              value={feeType}
              onChange={(event) => {
                const next = event.target.value as HandoverFeeType;
                setFeeType(next);
                setTreatment(defaultTreatmentFor(next));
                setPayee(
                  next === "INSURANCE"
                    ? "INSURER"
                    : next === "OTHER_CLOSING_EXPENSE"
                      ? "OTHER"
                      : "GOVERNMENT",
                );
              }}
            >
              {HANDOVER_FEE_TYPES.map((type) => (
                <option key={type} value={type}>
                  {t(FEE_TYPE_LABEL[type])}
                </option>
              ))}
            </select>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="handover-cost-payee">{t("CostPayeeLabel")}</Label>
            <select
              id="handover-cost-payee"
              className={selectClass}
              value={payee}
              onChange={(event) =>
                setPayee(event.target.value as HandoverPayee)
              }
            >
              {HANDOVER_PAYEES.map((option) => (
                <option key={option} value={option}>
                  {t(PAYEE_LABEL[option])}
                </option>
              ))}
            </select>
          </div>
          <PaidBySection
            costSource={costSource}
            payers={payers}
            payer={payer}
            payerGone={payerGone}
            t={t}
            onChoose={setChosenCustodyId}
          />
          <div className="space-y-1.5 sm:col-span-2">
            <Label htmlFor="handover-cost-description">
              {t("CostDescriptionLabel")}
            </Label>
            <Input
              id="handover-cost-description"
              maxLength={limits.description}
              value={description}
              onChange={(event) => setDescription(event.target.value)}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="handover-cost-amount">
              {t("CostActual")} · {t("CostAmountLabel")} (
              <bdi dir="ltr">{currency}</bdi>)
            </Label>
            <Input
              id="handover-cost-amount"
              inputMode="decimal"
              className="tabular-nums"
              value={amount}
              aria-invalid={amountInvalid}
              onChange={(event) => setAmount(event.target.value)}
            />
            <AmountRefusal amount={amount} scale={scale} t={t} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="handover-cost-paid-on">
              {t("CostPaidOnLabel")}
            </Label>
            <Input
              id="handover-cost-paid-on"
              type="date"
              max={economicTodayDateInput()}
              value={paidOn}
              onChange={(event) => setPaidOn(event.target.value)}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="handover-cost-reference">
              {t("ReceiptReferenceLabel")}
            </Label>
            <Input
              id="handover-cost-reference"
              maxLength={limits.receiptReference}
              value={reference}
              onChange={(event) => setReference(event.target.value)}
            />
          </div>
          <div className="space-y-1.5 sm:col-span-2">
            <Label htmlFor="handover-cost-treatment">
              {t("CostTreatmentLabel")}
            </Label>
            <select
              id="handover-cost-treatment"
              className={selectClass}
              value={treatment}
              onChange={(event) =>
                setTreatment(event.target.value as HandoverTreatment)
              }
            >
              {HANDOVER_TREATMENTS.map((option) => (
                <option key={option} value={option}>
                  {t(TREATMENT_LABEL[option])}
                </option>
              ))}
            </select>
            <p className="text-xs text-muted-foreground">
              {t("CostTreatmentNote")}
            </p>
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
          onClick={onCancel}
        >
          {t("Cancel")}
        </Button>
        <Button
          type="submit"
          size="sm"
          disabled={
            submitting ||
            (!attempted && (amountMinor === null || payerGone || payerUnchosen))
          }
        >
          {submitting && <Loader2 className="h-4 w-4 me-1.5 animate-spin" />}
          {t(attempted ? "RetryHandoverCost" : "SaveHandoverCost")}
        </Button>
      </div>
    </form>
  );
}

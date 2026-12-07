"use client";

import { useEffect, useState } from "react";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { economicDateInputToMs, economicTodayDateInput } from "@/lib/dateInput";
import {
  HandoverCostAttemptError,
  type HandoverCostLine,
  type DirectPaymentBankOptions,
  type DirectHandoverPayment,
} from "./types";
import {
  FEE_TYPE_LABEL,
  DIRECT_PAYMENT_METHODS,
  type DirectPaymentMethodChoice,
  BANK_PAYMENT_METHODS,
  selectClass,
} from "./constants";
import { useFeeInputLimits } from "./feeInputLimitsContext";

export function DirectPaymentForm({
  line,
  money,
  bankOptions,
  t,
  onCancel,
  onPendingChange,
  onSubmit,
}: Readonly<{
  line: HandoverCostLine;
  money: (minor: number, currency: string) => string;
  bankOptions: DirectPaymentBankOptions;
  t: (key: string) => string;
  onCancel: (afterUnknown: boolean, intentId: string | null) => void;
  onPendingChange: (pending: boolean) => void;
  onSubmit: (values: DirectHandoverPayment) => Promise<void>;
}>) {
  const limits = useFeeInputLimits();
  const [intentId, setIntentId] = useState(() => crypto.randomUUID());
  const [method, setMethod] = useState<DirectPaymentMethodChoice | "">("");
  const [bankAccountId, setBankAccountId] = useState("");
  const [paidOn, setPaidOn] = useState(economicTodayDateInput());
  const [reference, setReference] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** The exact payload of an attempt whose response was lost — replayed verbatim, never re-read from the fields. */
  const [unknownSent, setUnknownSent] = useState<DirectHandoverPayment | null>(
    null,
  );
  /**
   * The amount the operator is approving, PINNED when the form opened. It is
   * what the header shows and what is sent; an edit by somebody else while the
   * form is open is never adopted silently — it raises a notice, and only the
   * operator's explicit re-pin changes what Save approves. The server refuses a
   * pinned figure that no longer matches the line.
   */
  const [pinnedMinor, setPinnedMinor] = useState<number | undefined>(
    () => line.actualAmountMinor,
  );
  const changedTo =
    line.actualAmountMinor !== pinnedMinor ? line.actualAmountMinor : undefined;
  const frozen = unknownSent !== null;
  const id = `direct-payment-${line._id}`;
  const needsBank = method !== "" && BANK_PAYMENT_METHODS.includes(method);
  // A choice the server no longer offers (the list moved while the form was open) cannot be sent.
  const chosenBank = bankOptions?.banks.find(
    (bank) => bank._id === bankAccountId,
  );
  const bankListTruncated = needsBank && bankOptions?.truncated === true;
  const noEligibleBank =
    needsBank &&
    bankOptions !== undefined &&
    !bankListTruncated &&
    bankOptions.banks.length === 0;
  // Tell the panel while an attempt is in flight or its outcome is UNKNOWN, so it
  // can keep other openers from unmounting this form; cleared on unmount.
  useEffect(() => {
    onPendingChange(submitting || frozen);
    return () => onPendingChange(false);
  }, [submitting, frozen, onPendingChange]);

  const submit = async () => {
    let values = unknownSent;
    if (values === null) {
      if (method === "") {
        setError(t("DirectPaymentMethodRequired"));
        return;
      }
      if (!paidOn) {
        setError(t("DirectPaymentDateRequired"));
        return;
      }
      if (needsBank && chosenBank === undefined) {
        setError(t("DirectPaymentBankRequired"));
        return;
      }
      // The PINNED figure is the one being approved, never the live one.
      if (pinnedMinor === undefined) {
        setError(t("HandoverPaymentNoActual"));
        return;
      }
      values = {
        intentId,
        method,
        ...(needsBank && chosenBank ? { bankAccountId: chosenBank._id } : {}),
        paidAt: economicDateInputToMs(paidOn),
        reference: reference.trim() || undefined,
        expectedAmountMinor: pinnedMinor,
      };
    }
    setSubmitting(true);
    setError(null);
    try {
      await onSubmit(values);
    } catch (caught) {
      const message =
        caught instanceof Error ? caught.message : t("UnexpectedError");
      if (
        caught instanceof HandoverCostAttemptError &&
        caught.outcome === "UNKNOWN"
      ) {
        // The payment may already be recorded: keep the identity, freeze the fields.
        setUnknownSent(values);
      } else {
        // The server's own answer — nothing committed; the next attempt is a new command.
        setUnknownSent(null);
        setIntentId(crypto.randomUUID());
      }
      setError(message);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <form
      className="space-y-3 rounded-md border bg-muted/30 p-3"
      data-testid={`${id}-form`}
      // `required` stays on the fields for assistive tech; submit() owns the
      // validation so the refusal is the translated in-form alert, not a
      // browser tooltip in the browser's language.
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <p className="text-sm font-medium">
        {t("RecordDirectPayment")}
        {" · "}
        {t(FEE_TYPE_LABEL[line.feeType] ?? line.feeType)}
        {pinnedMinor !== undefined && (
          <>
            {" · "}
            <bdi
              dir="ltr"
              className="tabular-nums"
              data-testid={`${id}-pinned`}
            >
              {money(pinnedMinor, line.currency)}
            </bdi>
          </>
        )}
      </p>
      {changedTo !== undefined && !frozen && (
        <div
          role="alert"
          className="flex flex-wrap items-center gap-2 rounded-md border border-amber-300 bg-amber-50 p-2 text-xs text-amber-800 dark:border-amber-700 dark:bg-amber-950/40 dark:text-amber-300"
          data-testid={`${id}-changed`}
        >
          <span>
            {t("DirectPaymentAmountChanged")}{" "}
            <bdi dir="ltr">{money(changedTo, line.currency)}</bdi>
          </span>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={submitting}
            data-testid={`${id}-repin`}
            onClick={() => setPinnedMinor(changedTo)}
          >
            {t("DirectPaymentUseNewAmount")}
          </Button>
        </div>
      )}
      <p className="text-muted-foreground">{t("DirectPaymentNote")}</p>
      <div className="grid gap-3 sm:grid-cols-3">
        <div className="space-y-1.5">
          <Label htmlFor={`${id}-method`}>
            {t("DirectPaymentMethodLabel")}
          </Label>
          <select
            id={`${id}-method`}
            className={selectClass}
            value={method}
            disabled={frozen || submitting}
            required
            onChange={(event) => {
              setMethod(event.target.value as DirectPaymentMethodChoice | "");
              setBankAccountId("");
              setError(null);
            }}
          >
            <option value="">{t("DirectPaymentMethodChoose")}</option>
            {DIRECT_PAYMENT_METHODS.map((option) => (
              <option key={option} value={option}>
                {t(`PaymentMethod_${option}`)}
              </option>
            ))}
          </select>
        </div>
        <div className="space-y-1.5">
          <Label htmlFor={`${id}-date`}>{t("CostPaidOnLabel")}</Label>
          <Input
            id={`${id}-date`}
            type="date"
            max={economicTodayDateInput()}
            value={paidOn}
            disabled={frozen || submitting}
            required
            onChange={(event) => setPaidOn(event.target.value)}
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor={`${id}-reference`}>
            {t("ReceiptReferenceLabel")}
          </Label>
          <Input
            id={`${id}-reference`}
            maxLength={limits.directPaymentReference}
            value={reference}
            disabled={frozen || submitting}
            onChange={(event) => setReference(event.target.value)}
          />
        </div>
      </div>
      {needsBank && (
        <div className="space-y-1.5">
          <Label htmlFor={`${id}-bank`}>{t("DirectPaymentBankLabel")}</Label>
          <select
            id={`${id}-bank`}
            className={selectClass}
            value={chosenBank?._id ?? ""}
            disabled={
              frozen ||
              submitting ||
              bankOptions === undefined ||
              noEligibleBank ||
              bankListTruncated
            }
            required
            aria-invalid={error === t("DirectPaymentBankRequired")}
            onChange={(event) => {
              setBankAccountId(event.target.value);
              setError(null);
            }}
          >
            <option value="">
              {t(
                bankOptions === undefined
                  ? "CashDrawerLoadingBanks"
                  : "DirectPaymentBankChoose",
              )}
            </option>
            {(bankOptions?.banks ?? []).map((bank) => (
              <option key={bank._id} value={bank._id}>
                {bank.name} · {bank.currency}
              </option>
            ))}
          </select>
          {noEligibleBank && (
            <p
              role="alert"
              className="text-xs text-amber-700 dark:text-amber-300"
            >
              {t("DirectPaymentNoBank")}
            </p>
          )}
          {bankListTruncated && (
            <p
              role="alert"
              className="text-xs text-amber-700 dark:text-amber-300"
            >
              {t("DirectPaymentTooManyBanks")}
            </p>
          )}
        </div>
      )}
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
          onClick={() => onCancel(frozen, frozen ? intentId : null)}
        >
          {t("Cancel")}
        </Button>
        <Button
          type="submit"
          size="sm"
          disabled={submitting || (!frozen && method === "")}
        >
          {submitting && <Loader2 className="h-4 w-4 me-1.5 animate-spin" />}
          {t(frozen ? "RetryHandoverCost" : "SaveDirectPayment")}
        </Button>
      </div>
    </form>
  );
}

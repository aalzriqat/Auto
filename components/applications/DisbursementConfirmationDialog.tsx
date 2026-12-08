"use client";

import { useEffect, useRef, useState } from "react";
import { Loader2, Landmark, HandCoins } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { dateInputToUtcMs, todayDateInput } from "@/lib/dateInput";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";

/**
 * `DEALERSHIP` — the finance company paid the dealership. Money arrived in its
 * bank and settles a receivable it holds, so the action is styled as a receipt
 * and reads as one.
 *
 * `SUPPLIER` — the finance company paid the SUPPLIER, on a consigned deal whose
 * car was never the dealership's. No dealership money moves and no journal is
 * posted; the dealership is recording a fact from the settlement advice, and
 * what it is still owed remains a claim on the supplier.
 *
 * Two modes of one dialog rather than two components, because the shape of the
 * interaction is identical and only the claim being made differs. The emerald
 * "money in" treatment is deliberately NOT reused for `SUPPLIER`: nothing was
 * received, and dressing it as a receipt is the exact confusion this settlement
 * work exists to remove.
 */
type DisbursementConfirmationMode = "DEALERSHIP" | "SUPPLIER";

type DisbursementConfirmationDialogProps = {
  open: boolean;
  disabled: boolean;
  submitting: boolean;
  amountLabel: string;
  /**
   * SCRUM-1068 D6, DEALERSHIP mode only. Present when part of what the company owed was settled by set-off:
   * `amountLabel` is then the net it still remits, and these are the two figures it is made of.
   */
  setOff?: Readonly<{ grossLabel: string; setOffLabel: string }>;
  mode?: DisbursementConfirmationMode;
  /** Substituted into the SUPPLIER copy, which names him. */
  supplierName?: string;
  /**
   * SUPPLIER mode only. What the company paid the supplier is a transaction
   * between two other parties, so it is read off the settlement advice rather
   * than assumed — the operator types the amount, its reference and its date.
   * `amountLabel` is the dealership's own expectation, shown for comparison.
   */
  onConfirmSupplier?: (advice: { amountMajor: number; reference?: string; disbursedAt?: number }) => void;
  /** Prefill for the advice amount, in major units. */
  defaultAmountMajor?: number;
  /**
   * Whether the dialog renders its own opener. The Deal cockpit's stage rail
   * owns the action for the DISBURSEMENT step, so it mounts this without a
   * trigger — the same shape `RegisterExpectedPaymentDialog` already offers.
   */
  withTrigger?: boolean;
  /**
   * SCRUM-54, DEALERSHIP mode only. Present when the receipt reached a bank
   * (BANK_TRANSFER / CHEQUE): the operator must name which one, explicitly - the
   * confirm stays disabled until they do, and a single bank is not preselected.
   * `options` is undefined while loading. Absent for a CASH receipt.
   */
  bank?: {
    options: ReadonlyArray<{ _id: string; name: string; currency: string }> | undefined;
    value: string;
    onChange: (bankAccountId: string) => void;
    /** The server read more active banks than it will list: fail closed, never claim "none". */
    truncated?: boolean;
    /** The deal's finance-company receivable is missing, so the eligible currency is unknown. */
    receivableMissing?: boolean;
  };
  t: (key: string) => string;
  onOpenChange: (open: boolean) => void;
  onConfirm: () => void;
};

export function DisbursementConfirmationDialog({
  open,
  disabled,
  submitting,
  amountLabel,
  setOff,
  mode = "DEALERSHIP",
  supplierName,
  onConfirmSupplier,
  defaultAmountMajor,
  withTrigger = true,
  bank,
  t,
  onOpenChange,
  onConfirm,
}: Readonly<DisbursementConfirmationDialogProps>) {
  const [amount, setAmount] = useState("");
  const [reference, setReference] = useState("");
  const [paidOn, setPaidOn] = useState("");

  // Reset to the prefill on the closed -> open TRANSITION, so a corrected figure
  // from an abandoned attempt is never carried into the next one.
  //
  // The transition is what matters, not the fact of being open.
  // `defaultAmountMajor` comes from a live Convex query — the application's
  // approved purchase amount — so it can change at any moment. Resetting
  // whenever it changes silently wiped the amount, cheque reference and date the
  // operator had just read off a settlement advice; `justOpened` is false on
  // that path, so their typed data survives.
  //
  // Tracking the transition explicitly rather than depending on `open` alone is
  // what keeps this correct in ONE effect. The previous shape kept the prefill in
  // a second ref synced by its own effect, which worked only because React
  // flushes effects in declaration order — so moving two effects past each other,
  // by hand or by an autofix, would have silently prefilled a STALE money figure
  // into a settlement advice the server accepts as long as it is positive. A
  // money-entry invariant should not rest on the order two hooks happen to
  // appear in. Here the reset reads the current prop in the same render, and no
  // ordering can change that.
  const wasOpenRef = useRef(false);
  useEffect(() => {
    const justOpened = open && !wasOpenRef.current;
    wasOpenRef.current = open;
    if (!justOpened) return;
    setAmount(defaultAmountMajor !== undefined ? String(defaultAmountMajor) : "");
    setReference("");
    setPaidOn("");
  }, [open, defaultAmountMajor]);

  const amountInvalid = mode === "SUPPLIER" && amount.trim() !== "" && !(Number(amount) > 0);
  const supplier = mode === "SUPPLIER" ? supplierName ?? t("TheSupplier") : "";
  // `replaceAll`, not `replace`. A string pattern replaces the FIRST match only,
  // and the description names the supplier twice in both locales — so the second
  // one rendered as the literal text `{supplier}` on a money confirmation.
  const withSupplier = (key: string) => t(key).replaceAll("{supplier}", supplier);

  const copy =
    mode === "SUPPLIER"
      ? {
          trigger: t("ConfirmSupplierDisbursement"),
          title: t("ConfirmSupplierDisbursement"),
          description: withSupplier("ConfirmSupplierDisbursementDesc"),
          amountLabel: withSupplier("SupplierDisbursementAmount"),
          confirm: t("ConfirmRecorded"),
        }
      : {
          trigger: t("ConfirmDisbursement"),
          title: t("ConfirmDisbursement"),
          description: t("ConfirmDisbursementDesc"),
          amountLabel: t("DisbursementAmount"),
          confirm: t("ConfirmReceipt"),
        };

  const isReceipt = mode === "DEALERSHIP";
  const needsBank = isReceipt && bank !== undefined;
  // A truncated list cannot prove there is no eligible bank, so it is its own state.
  const bankListTruncated = needsBank && bank.truncated === true;
  // Likewise a missing receivable: no currency to match, so "no eligible bank" would be untrue.
  const receivableMissing = needsBank && bank.receivableMissing === true;
  const bankListUnavailable = bankListTruncated || receivableMissing;
  const noEligibleBank = needsBank && !bankListUnavailable && bank.options !== undefined && bank.options.length === 0;
  const accentClass = isReceipt
    ? "bg-emerald-600 hover:bg-emerald-700 text-white"
    : "border-amber-500/50 text-amber-700 hover:bg-amber-500/10 dark:text-amber-400";
  const Icon = isReceipt ? Landmark : HandCoins;

  return (
    // Not dismissible while the confirm is in flight (same rule as `ConfirmFinalizeDialog`).
    // Escape, the overlay, the built-in X and Cancel are all `onOpenChange(false)`,
    // and none of them cancels the request: the receipt posts regardless, so a dialog
    // that vanishes tells the operator the confirmation was stopped when it was not.
    <Dialog open={open} onOpenChange={(next) => !submitting && onOpenChange(next)}>
      {withTrigger && (
        <DialogTrigger asChild>
          <Button
            className={isReceipt ? accentClass : undefined}
            variant={isReceipt ? "default" : "outline"}
            disabled={disabled}
          >
            <Icon className="h-4 w-4 me-2" />
            {copy.trigger}
          </Button>
        </DialogTrigger>
      )}
      <DialogContent
        className="max-w-md"
        onEscapeKeyDown={(event) => submitting && event.preventDefault()}
        onPointerDownOutside={(event) => submitting && event.preventDefault()}
        onInteractOutside={(event) => submitting && event.preventDefault()}
      >
        <DialogHeader>
          <DialogTitle>{copy.title}</DialogTitle>
          <DialogDescription>{copy.description}</DialogDescription>
        </DialogHeader>
        {isReceipt ? (
          <div className="space-y-3">
            <div className="rounded-md border bg-muted/50 p-3" data-testid="disbursement-amount">
              <p className="text-xs text-muted-foreground">
                {setOff ? t("DisbursementDueAfterSetOff") : copy.amountLabel}
              </p>
              <p className="mt-1 text-lg font-semibold tabular-nums">
                <bdi dir="ltr">{amountLabel}</bdi>
              </p>
              {setOff && (
                <dl className="mt-2 space-y-1 border-t pt-2 text-xs text-muted-foreground" data-testid="disbursement-set-off">
                  <div className="flex items-baseline justify-between gap-3">
                    <dt>{t("DisbursementSetOffGross")}</dt>
                    <dd className="shrink-0 tabular-nums">
                      <bdi dir="ltr">{setOff.grossLabel}</bdi>
                    </dd>
                  </div>
                  <div className="flex items-baseline justify-between gap-3">
                    <dt>{t("DisbursementSetOffLess")}</dt>
                    <dd className="shrink-0 tabular-nums">
                      <bdi dir="ltr">− {setOff.setOffLabel}</bdi>
                    </dd>
                  </div>
                </dl>
              )}
            </div>
            {needsBank && (
              <div className="space-y-1.5">
                <Select
                  value={bank.value}
                  onValueChange={bank.onChange}
                  disabled={submitting || bank.options === undefined || noEligibleBank || bankListUnavailable}
                >
                  <SelectTrigger aria-label={t("DisbursementBank")}>
                    <SelectValue
                      placeholder={t(bank.options === undefined ? "DisbursementLoadingBanks" : "DisbursementSelectBank")}
                    />
                  </SelectTrigger>
                  <SelectContent className="max-h-72">
                    {(bank.options ?? []).map((option) => (
                      <SelectItem key={option._id} value={option._id}>
                        <bdi>{option.name}</bdi>
                        {" · "}
                        <span className="text-xs text-muted-foreground">{option.currency}</span>
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                {noEligibleBank && (
                  <p role="alert" className="text-xs text-amber-700 dark:text-amber-300">
                    {t("DisbursementNoBank")}
                  </p>
                )}
                {bankListTruncated && (
                  <p role="alert" className="text-xs text-amber-700 dark:text-amber-300">
                    {t("DisbursementTooManyBanks")}
                  </p>
                )}
                {receivableMissing && (
                  <p role="alert" className="text-xs text-amber-700 dark:text-amber-300">
                    {t("DisbursementReceivableMissing")}
                  </p>
                )}
              </div>
            )}
          </div>
        ) : (
          /* The advice is a document about two other parties, so it is typed in
             rather than assumed. The dealership's own expectation is shown
             beside the field for comparison, never substituted for it: the two
             differ whenever there is a down payment, an LTV split, or a
             renegotiated purchase amount, and recording the expectation as the
             fact is wrong on every such deal. */
          <div className="space-y-3">
            <div className="space-y-1.5">
              <Label htmlFor="supplier-advice-amount">{copy.amountLabel}</Label>
              <Input
                id="supplier-advice-amount"
                inputMode="decimal"
                value={amount}
                aria-invalid={amountInvalid}
                onChange={(e) => setAmount(e.target.value)}
                className="tabular-nums"
              />
              {/* Otherwise the confirm button simply sits dead on a money screen
                  with nothing saying why. */}
              {amountInvalid && (
                <p role="alert" className="text-xs font-medium text-destructive">
                  {t("AdviceAmountInvalid")}
                </p>
              )}
              <p className="text-xs text-muted-foreground">
                {t("DealershipExpected")}: <span className="tabular-nums">{amountLabel}</span>
              </p>
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="supplier-advice-reference">{t("AdviceReference")}</Label>
                <Input
                  id="supplier-advice-reference"
                  value={reference}
                  onChange={(e) => setReference(e.target.value)}
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="supplier-advice-date">{t("AdviceDate")}</Label>
                <Input
                  id="supplier-advice-date"
                  type="date"
                  value={paidOn}
                  max={todayDateInput()}
                  onChange={(e) => setPaidOn(e.target.value)}
                />
              </div>
            </div>
          </div>
        )}
        <DialogFooter>
          <Button variant="outline" disabled={submitting} onClick={() => onOpenChange(false)}>
            {t("Cancel")}
          </Button>
          <Button
            onClick={() => {
              if (isReceipt) return onConfirm();
              const amountMajor = Number(amount);
              if (!Number.isFinite(amountMajor) || amountMajor <= 0) return;
              onConfirmSupplier?.({
                amountMajor,
                reference: reference.trim() || undefined,
                // UTC midnight of the picked day, via the shared parser. The
                // hand-rolled `T12:00:00Z` pushed the value 12 hours forward,
                // so in Amman (UTC+3) every advice recorded before 15:00 local
                // and dated today was rejected by the server's own
                // "not in the future" check — for the date its picker offered.
                // A BACKDATED day is sent unchanged: clamping it to `Date.now()`
                // filed a settlement advice under a date the operator never
                // entered, silently, on the record whose whole job is to state
                // what the advice said. The server refuses a genuinely future
                // day and the caller surfaces that message.
                //
                // TODAY is sent as the current instant instead of as UTC
                // midnight, because only this side knows the operator's local
                // day. East of UTC, UTC-midnight-of-today is still in the
                // future for the first hours of the morning — until 03:00 in
                // Amman — so the server refused the very date this picker
                // offers as its maximum. The server cannot fix that: it has no
                // way to know the caller's offset.
                disbursedAt: paidOn
                  ? paidOn === todayDateInput()
                    ? Date.now()
                    : dateInputToUtcMs(paidOn)
                  : undefined,
              });
            }}
            // `!(x > 0)`, not `x <= 0` — SonarCloud suggests the latter and they
            // differ on NaN. A non-numeric entry must keep the button disabled,
            // and `NaN <= 0` is false, which would enable it and submit NaN.
            disabled={
              submitting ||
              (!isReceipt && !(Number(amount) > 0)) ||
              (needsBank && (noEligibleBank || bankListUnavailable || bank.value === ""))
            }
            variant={isReceipt ? "default" : "outline"}
            className={accentClass}
          >
            {submitting && <Loader2 className="h-4 w-4 animate-spin" />}
            {copy.confirm}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

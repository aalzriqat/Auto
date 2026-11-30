"use client";

import { useId, useState } from "react";
import { useMutation } from "convex/react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { useLanguage } from "@/components/providers/LanguageProvider";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/sonner";
import { getCodedErrorMessage } from "@/lib/errors";
import { interpolate } from "@/lib/i18n/interpolate";
import { PRE_SYSTEM_REASON_MAX } from "@/lib/preSystemRecognition";
import { DialogFooterActions } from "../AccountingTabShared";
import { Figure } from "../prepaidReclassification/reclassShared";
import { parseKnownCurrencyMinor } from "../setup/openingMoneyInput";
import { PreSystemJournalPreview } from "./PreSystemJournalPreview";
import {
  DEFAULT_ENTRY_MODE, enteredAmountsValid, requestArgs, shapeCodeClash, type EnteredFigures, type EntryMode,
} from "./preSystemEntry";
import {
  NOTICE_CLASS, REFUSAL_CLASS, formatOrDash, preSystemCodeMessage, useRefusalOutlet, usePreSystemDate, type MinorFormatter, type PreSystemPreview,
} from "./preSystemShared";

/**
 * SCRUM-997: ask for the result of the opening month's days before the system started to be recognised. The person
 * chooses what they have: the net result only (the default; the owner has no separate sales and cost) or the sales and
 * cost totals, then gives a reason. The window, the ceiling and the opening date are the backend's. The journal shown
 * before submitting is the posting rule's lines for the typed figures. Nothing is posted here: a second authorised
 * person approves the stored request. What is sent for each choice is decided in preSystemEntry.ts.
 */
export function PreSystemRequestDialog({ orgId, currency, preview, format, onClose }: Readonly<{
  orgId: Id<"organizations">;
  currency: string;
  preview: PreSystemPreview;
  format: MinorFormatter;
  onClose: () => void;
}>) {
  const { t } = useLanguage();
  const formatDate = usePreSystemDate();
  const request = useMutation(api.openingPreSystemRecognition.requestRecognition);
  const [mode, setMode] = useState<EntryMode>(DEFAULT_ENTRY_MODE);
  const [net, setNet] = useState("");
  const [sales, setSales] = useState("");
  const [cost, setCost] = useState("");
  const [reason, setReason] = useState("");
  const [showErrors, setShowErrors] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);
  const showRefusal = useRefusalOutlet(setRefusal);
  const [busy, setBusy] = useState(false);
  const ids = useId();

  const figures: EnteredFigures = mode === "net"
    ? { mode, netMinor: parseKnownCurrencyMinor(net, currency) }
    : { mode, salesMinor: parseKnownCurrencyMinor(sales, currency), costMinor: parseKnownCurrencyMinor(cost, currency) };
  const amountsValid = enteredAmountsValid(figures);
  const reasonValid = reason.trim().length > 0;
  // The chosen shape's own account codes are taken by another account: the backend would refuse it, so it is not sent.
  const codeClash = shapeCodeClash(mode, preview);

  function chooseMode(next: EntryMode) {
    setMode(next);
    setShowErrors(false);
    setRefusal(null);
  }

  async function submit() {
    if (busy || codeClash) return;
    setShowErrors(true);
    const args = reasonValid ? requestArgs(orgId, figures, reason.trim()) : null;
    if (!args) return;
    setBusy(true);
    setRefusal(null);
    try {
      await request(args);
      toast.success(t("PreSystemRequested"));
      onClose();
    } catch (error) {
      // A coded refusal (figures, ceiling, period, pending…) in the user's language; never the raw error.
      showRefusal(getCodedErrorMessage(error, t) ?? preSystemCodeMessage(null, t));
    } finally {
      setBusy(false);
    }
  }

  const amountsErrorId = `${ids}-amounts-error`;
  const reasonErrorId = `${ids}-reason-error`;
  const reasonHintId = `${ids}-reason-hint`;
  const previewTitleId = `${ids}-preview-title`;
  const showAmountsError = showErrors && !amountsValid;
  const showReasonError = showErrors && !reasonValid;
  const amountProps = {
    inputMode: "decimal" as const, autoComplete: "off", dir: "ltr" as const, className: "text-end tabular-nums", disabled: busy,
    "aria-invalid": showAmountsError, "aria-describedby": showAmountsError ? amountsErrorId : undefined,
  };

  return (
    <Dialog open onOpenChange={(open) => { if (!open && !busy) onClose(); }}>
      <DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{t("PreSystemRequestTitle")}</DialogTitle>
          <DialogDescription>{t("PreSystemHelp")}</DialogDescription>
        </DialogHeader>

        <div className="space-y-4 text-sm">
          <dl className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-1.5">
            <Figure label={t("PreSystemWindow")}
              value={interpolate(t("PreSystemWindowValue"), { start: formatDate(preview?.windowStart), end: formatDate(preview?.windowEnd) })} />
            <Figure label={t("PreSystemCeilingRemaining")} value={formatOrDash(format, preview?.remainingCeilingMinor)} />
          </dl>

          <fieldset disabled={busy} className="space-y-2">
            <legend className="font-medium text-foreground">{t("PreSystemEntryMode")}</legend>
            <ModeOption name={`${ids}-mode`} checked={mode === "net"} label={t("PreSystemModeNet")} onSelect={() => chooseMode("net")} />
            <ModeOption name={`${ids}-mode`} checked={mode === "gross"} label={t("PreSystemModeGross")} onSelect={() => chooseMode("gross")} />
          </fieldset>

          {mode === "net" ? (
            <div className="space-y-1.5">
              <Label htmlFor={`${ids}-net`}>{interpolate(t("PreSystemNetInput"), { currency })}</Label>
              <Input id={`${ids}-net`} value={net} onChange={(event) => setNet(event.target.value)} {...amountProps} />
              <p className="text-xs text-muted-foreground">{t("PreSystemNetNoGross")}</p>
            </div>
          ) : (
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor={`${ids}-sales`}>{interpolate(t("PreSystemSalesInput"), { currency })}</Label>
                <Input id={`${ids}-sales`} value={sales} onChange={(event) => setSales(event.target.value)} {...amountProps} />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor={`${ids}-cost`}>{interpolate(t("PreSystemCostInput"), { currency })}</Label>
                <Input id={`${ids}-cost`} value={cost} onChange={(event) => setCost(event.target.value)} {...amountProps} />
              </div>
            </div>
          )}
          {showAmountsError && (
            <p id={amountsErrorId} role="alert" className="text-xs text-destructive">
              {t(mode === "net" ? "PreSystemNetRequired" : "PreSystemAmountsRequired")}
            </p>
          )}

          <div className="space-y-1.5">
            <Label htmlFor={`${ids}-reason`}>{t("PreSystemReason")}</Label>
            <Textarea id={`${ids}-reason`} dir="auto" value={reason} maxLength={PRE_SYSTEM_REASON_MAX} disabled={busy} aria-invalid={showReasonError}
              aria-describedby={showReasonError ? `${reasonHintId} ${reasonErrorId}` : reasonHintId}
              onChange={(event) => setReason(event.target.value)} />
            <p id={reasonHintId} className="text-xs text-muted-foreground">{t("PreSystemReasonHint")}</p>
            {showReasonError && <p id={reasonErrorId} role="alert" className="text-xs text-destructive">{t("PreSystemReasonRequired")}</p>}
          </div>

          <section aria-labelledby={previewTitleId} className="space-y-2 rounded-md border border-border bg-muted/30 p-3">
            <h3 id={previewTitleId} className="font-medium text-foreground">{t("PreSystemPreviewTitle")}</h3>
            <PreSystemJournalPreview figures={figures} format={format}
              dated={interpolate(t("PreSystemJournalDated"), { date: formatDate(preview?.openingDate) })} />
            <p className="text-xs text-muted-foreground">{t("PreSystemNoCash")}</p>
          </section>

          {codeClash && <p className={NOTICE_CLASS}>{t(mode === "net" ? "PreSystemNetCodeClash" : "PreSystemGrossCodeClash")}</p>}
          {refusal && <p role="alert" className={REFUSAL_CLASS}>{refusal}</p>}
        </div>

        <DialogFooter className="gap-2">
          <DialogFooterActions cancelLabel={t("Cancel")} confirmLabel={t("PreSystemSubmit")} onCancel={onClose}
            onConfirm={() => void submit()} submitting={busy} disabled={codeClash} />
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function ModeOption({ name, checked, label, onSelect }: Readonly<{ name: string; checked: boolean; label: string; onSelect: () => void }>) {
  return (
    <label className="flex min-h-11 items-center gap-2 rounded-md border border-border px-3 py-2 has-[:checked]:border-primary has-[:checked]:bg-primary/5">
      <input type="radio" name={name} checked={checked} onChange={onSelect} className="h-4 w-4 accent-primary" />
      <span>{label}</span>
    </label>
  );
}

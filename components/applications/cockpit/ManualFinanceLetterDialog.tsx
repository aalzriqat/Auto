"use client";

import { useLayoutEffect, useRef, useState } from "react";
import { useMutation } from "convex/react";
import { Loader2, Stamp } from "lucide-react";
import { api } from "@/convex/_generated/api";
import { useLanguage } from "@/components/providers/LanguageProvider";
import { Button } from "@/components/ui/button";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { toast } from "@/components/ui/sonner";
import { getLocalizedErrorMessage } from "@/lib/errors";
import { parseMajorToMinor, type ParsedMinorAmount } from "@/lib/financeFeeTemplateForm";
import type { DealCockpitViewProps } from "./DealCockpitViewProps";
import { LetterAgainstSalePrice } from "./ManualFinanceLetterCard";
import { ManualFinancierSuggestions } from "./ManualFinancierSuggestions";
import {
  formatLetterMinor, manualLetterAvailability, minorToMajorText, type ManualFinanceWiring,
} from "./manualFinanceLetterActions";
import { approvedPurchaseReflected } from "./recordedFeedback";

type Track = NonNullable<DealCockpitViewProps["recordedFeedback"]>["track"];

const ERROR_CLASS = "text-xs font-medium text-destructive";

/** The i18n key of an amount field's problem, or undefined when the text is a usable amount. */
function amountProblem(parsed: ParsedMinorAmount | null, positive: boolean, invalidKey: string): string | undefined {
  if (parsed === null) return "ManualLetterCurrencyUnreadable";
  if (!parsed.ok) return parsed.problem === "TOO_PRECISE" ? "AmountTooPrecise" : invalidKey;
  return positive && parsed.minor <= 0 ? invalidKey : undefined;
}

/**
 * SCRUM-1067: enter or correct the approval letter of a finance company that is not set up, through
 * `financingEconomics.recordManualFinanceApproval`. It sends exactly the figures on screen: the name as typed (the
 * server trims it, refuses placeholders and takes an existing spelling of the same company) and both amounts parsed
 * exactly at the deal's own scale, never rounded and never at a guessed currency. After handover only S may change,
 * so G and the name are the stored letter's, shown read-only and sent unchanged.
 *
 * The container pins it to the letter it was opened on and unmounts it when that letter changes. A refusal that
 * arrives after that goes to a toast, so it is never lost (the ExpensePrepaidReviewDialog precedent).
 */
export function ManualFinanceLetterDialog({
  manual,
  track,
  onClose,
  onDeciding,
}: Readonly<{
  manual: ManualFinanceWiring;
  track: Track;
  onClose: () => void;
  /** Told when this person's own write starts (true) and when it is refused (false). */
  onDeciding?: (active: boolean) => void;
}>) {
  const { t, locale } = useLanguage();
  const record = useMutation(api.financingEconomics.recordManualFinanceApproval);
  const { mode, actionKey } = manualLetterAvailability(manual);
  const letter = manual.letter;
  const sendsOnly = mode === "DEALER_SENDS_ONLY" && letter !== null;
  const scale = manual.denomination?.scale ?? null;
  const initial = (minor: number | undefined) =>
    minor === undefined || scale === null ? "" : minorToMajorText(minor, scale);

  const [name, setName] = useState(letter?.financierName ?? "");
  const [amount, setAmount] = useState(initial(letter?.approvedAmountMinor));
  const [sends, setSends] = useState(initial(letter?.dealerSendsMinor));
  const [attempted, setAttempted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);
  // Whether this dialog is still on screen when the answer arrives. A layout effect, not a passive one: React runs
  // layout cleanups in the same commit that removes the component, so a promise callback cannot see a stale `true`.
  // react.dev/reference/react/useLayoutEffect
  const mounted = useRef(false);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  const parsedAmount = scale === null ? null : parseMajorToMinor(amount, scale);
  const parsedSends = scale === null ? null : parseMajorToMinor(sends, scale);
  const nameProblem = !sendsOnly && name.trim() === "" ? "ManualLetterNameRequired" : undefined;
  const approvedProblem = sendsOnly ? undefined : amountProblem(parsedAmount, true, "ApprovedAmountInvalid");
  const sendsProblem = amountProblem(parsedSends, false, "ManualLetterDealerSendsInvalid");
  const approvedPreview = sendsOnly ? letter.approvedAmountMinor : parsedAmount?.ok ? parsedAmount.minor : null;

  async function submit() {
    setAttempted(true);
    if (busy || nameProblem || approvedProblem || sendsProblem || !parsedSends?.ok) return;
    // Exactly what is shown: the stored G and name after handover, otherwise what was typed.
    const approvedAmountMinor = sendsOnly ? letter.approvedAmountMinor : parsedAmount?.ok ? parsedAmount.minor : 0;
    const financierName = sendsOnly ? letter.financierName : name;
    const dealerSendsMinor = parsedSends.minor;
    setBusy(true);
    setRefusal(null);
    onDeciding?.(true);
    try {
      await track(
        () => record({
          orgId: manual.orgId,
          applicationId: manual.applicationId,
          approvedAmountMinor,
          financierName,
          dealerSendsMinor,
        }),
        "ManualLetterRecorded",
        sendsOnly ? undefined : { reflectedWhen: approvedPurchaseReflected(approvedAmountMinor, "MANUAL") },
      );
      onClose();
    } catch (error) {
      onDeciding?.(false);
      // The coded refusals in the user's language (SCRUM-1067's four among them); otherwise the server's own
      // sentence. toast.warning shows the text as given; the project's toast.error rewrites it by substring.
      const message = getLocalizedErrorMessage(error, t);
      if (mounted.current) setRefusal(message);
      else toast.warning(message);
    } finally {
      if (mounted.current) setBusy(false);
    }
  }

  const showAmountProblem = (problem: string | undefined, text: string) =>
    problem !== undefined && (attempted || text.trim() !== "");

  return (
    <Dialog open onOpenChange={(open) => { if (!open && !busy) onClose(); }}>
      <DialogContent className="max-w-md max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{t(actionKey)}</DialogTitle>
          <DialogDescription>{t("ManualLetterDialogDesc")}</DialogDescription>
        </DialogHeader>

        <div className="space-y-3">
          {sendsOnly ? (
            <div className="space-y-1 text-sm">
              <p className="text-xs text-muted-foreground">{t("ManualLetterDealerSendsOnly")}</p>
              <dl className="space-y-1">
                <div className="flex items-center justify-between gap-4">
                  <dt className="text-muted-foreground">{t("ManualLetterFinancierLabel")}</dt>
                  <dd><bdi>{letter.financierName}</bdi></dd>
                </div>
                <div className="flex items-center justify-between gap-4">
                  <dt className="text-muted-foreground">{t("ManualLetterApprovedLabel")}</dt>
                  <dd>
                    <bdi className="tabular-nums">
                      {formatLetterMinor(letter.approvedAmountMinor, manual.denomination, locale)}
                    </bdi>
                  </dd>
                </div>
              </dl>
            </div>
          ) : (
            <>
              <div className="space-y-1.5">
                <Label htmlFor="manual-letter-financier">{t("ManualLetterFinancierLabel")}</Label>
                <Input
                  id="manual-letter-financier"
                  dir="auto"
                  maxLength={120}
                  autoComplete="off"
                  value={name}
                  aria-invalid={attempted && nameProblem !== undefined}
                  onChange={(event) => setName(event.target.value)}
                />
                {attempted && nameProblem && <p role="alert" className={ERROR_CLASS}>{t(nameProblem)}</p>}
                <ManualFinancierSuggestions orgId={manual.orgId} typed={name} onPick={setName} />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="manual-letter-approved">
                  {t("ManualLetterApprovedLabel")}
                  {manual.denomination && <span className="ms-1 text-muted-foreground">({manual.denomination.code})</span>}
                </Label>
                <Input
                  id="manual-letter-approved"
                  inputMode="decimal"
                  className="tabular-nums"
                  value={amount}
                  aria-invalid={showAmountProblem(approvedProblem, amount)}
                  onChange={(event) => setAmount(event.target.value)}
                />
                {showAmountProblem(approvedProblem, amount) && approvedProblem && (
                  <p role="alert" className={ERROR_CLASS}>{t(approvedProblem)}</p>
                )}
              </div>
            </>
          )}

          <div className="space-y-1.5">
            <Label htmlFor="manual-letter-sends">
              {t("ManualLetterDealerSendsLabel")}
              {manual.denomination && <span className="ms-1 text-muted-foreground">({manual.denomination.code})</span>}
            </Label>
            <Input
              id="manual-letter-sends"
              inputMode="decimal"
              className="tabular-nums"
              value={sends}
              aria-describedby="manual-letter-sends-hint"
              aria-invalid={showAmountProblem(sendsProblem, sends)}
              onChange={(event) => setSends(event.target.value)}
            />
            <p id="manual-letter-sends-hint" className="text-xs text-muted-foreground">{t("ManualLetterDealerSendsHint")}</p>
            {showAmountProblem(sendsProblem, sends) && sendsProblem && (
              <p role="alert" className={ERROR_CLASS}>{t(sendsProblem)}</p>
            )}
          </div>

          {approvedPreview !== null && approvedPreview > 0 && manual.salePriceMinor !== null && manual.denomination !== null && (
            <div className="space-y-2 rounded-md border border-border bg-muted/30 p-3">
              <LetterAgainstSalePrice
                approvedMinor={approvedPreview}
                salePriceMinor={manual.salePriceMinor}
                denomination={manual.denomination}
              />
            </div>
          )}

          {refusal && (
            // dir="auto": a server sentence can arrive in English inside the RTL dialog (SCRUM-628 F-24).
            <p role="alert" dir="auto" className="text-sm font-medium text-destructive">{refusal}</p>
          )}
        </div>

        <DialogFooter className="gap-2">
          <Button type="button" variant="outline" disabled={busy} onClick={onClose}>{t("Cancel")}</Button>
          <Button type="button" className="gap-2" disabled={busy || manual.denomination === null} onClick={() => void submit()}>
            {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <Stamp className="h-4 w-4" aria-hidden />}
            {t(actionKey)}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { interpolate } from "@/lib/i18n/interpolate";
import type { JournalCurrencyResolution } from "./manualJournalCurrency";

interface DriftLine {
  amount?: unknown;
}

/**
 * SCRUM-1146: the amounts keep the currency they were entered in.
 *
 * The currency the form DISPLAYS is recorded the moment amounts exist (even a provisional one, e.g. before a bank is picked) and
 * forgotten when every amount is cleared. Any later change of the displayed currency, whatever its cause (the user picks a
 * bank or account, an account restriction or the organization currency changed under the open form), would silently
 * re-read the typed text in the new currency's scale; `drifted` is then true and the form must not submit until `confirm`
 * records the new currency or the user clears the amounts. If no currency can be displayed yet, nothing is recorded. This is
 * React's documented "adjust state while rendering" pattern, guarded so it settles in one extra render.
 */
export function useEnteredCurrency(input: {
  lines: ReadonlyArray<DriftLine | undefined>;
  resolution: JournalCurrencyResolution;
}) {
  const { lines, resolution } = input;
  const [entered, setEntered] = useState<string | null>(null);
  const anyAmountTyped = lines.some((l) => String(l?.amount ?? "").trim() !== "");
  if (!anyAmountTyped && entered !== null) setEntered(null);
  else if (anyAmountTyped && entered === null && resolution.ok) setEntered(resolution.currency);
  const drifted = anyAmountTyped && entered !== null && resolution.ok && resolution.currency !== entered;
  return {
    drifted,
    entered,
    forget: () => setEntered(null),
    confirm: () => resolution.ok && setEntered(resolution.currency),
  };
}

export function CurrencyDriftNotice(props: {
  drift: ReturnType<typeof useEnteredCurrency>;
  resolution: JournalCurrencyResolution;
  t: (key: string) => string;
}) {
  const { drift, resolution, t } = props;
  if (!drift.drifted || drift.entered === null || !resolution.ok) return null;
  return (
    <div
      role="alert"
      data-testid="manual-journal-currency-drift"
      className="space-y-2 rounded-md border border-amber-500/40 bg-amber-500/10 p-3 text-sm text-amber-800 dark:text-amber-300"
    >
      <p>{interpolate(t("ManualJournalCurrencyDrifted"), { from: drift.entered, to: resolution.currency })}</p>
      <Button type="button" size="sm" variant="outline" data-testid="manual-journal-currency-drift-confirm" onClick={drift.confirm}>
        {interpolate(t("ManualJournalCurrencyDriftConfirm"), { currency: resolution.currency })}
      </Button>
    </div>
  );
}
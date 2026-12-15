"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { interpolate } from "@/lib/i18n/interpolate";
import type { JournalCurrencyResolution } from "./manualJournalCurrency";

const BANK_CONTROL_KEY = "BANK_ACCOUNT";

interface DriftLine {
  accountId?: string;
  bankAccountId?: string | null;
  amount?: unknown;
}

/**
 * SCRUM-1146: the amounts keep the currency they were entered in.
 *
 * The currency is recorded once amounts exist and the journal's currency is settled (every line has its account, and its
 * bank on a bank-control line), and forgotten when every amount is cleared. If the live resolution later differs (an
 * account's restriction or the organization currency changed under the open form, or the user changed an account), the
 * typed text would silently be re-read in the new currency's scale; `drifted` is then true and the form must not submit
 * until `confirm` records the new currency or the user clears the amounts. This is React's documented "adjust state while
 * rendering" pattern, guarded so it settles in one extra render.
 */
export function useEnteredCurrency(input: {
  lines: ReadonlyArray<DriftLine | undefined>;
  accountsById: ReadonlyMap<string, { systemKey?: string | null }>;
  resolution: JournalCurrencyResolution;
}) {
  const { lines, accountsById, resolution } = input;
  const [entered, setEntered] = useState<string | null>(null);
  const anyAmountTyped = lines.some((l) => String(l?.amount ?? "").trim() !== "");
  const settled = lines.every((l) => {
    const account = accountsById.get(l?.accountId ?? "");
    return !!account && (account.systemKey !== BANK_CONTROL_KEY || !!l?.bankAccountId);
  });
  if (!anyAmountTyped && entered !== null) setEntered(null);
  else if (anyAmountTyped && entered === null && resolution.ok && settled) setEntered(resolution.currency);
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
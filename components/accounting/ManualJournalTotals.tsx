"use client";

import { AlertTriangle } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { useLanguage } from "@/components/providers/LanguageProvider";

interface ManualJournalTotalsProps {
  /** The currency the journal will be saved in, or null when none can be shown (displayedJournalCurrency). */
  currency: string | null;
  debits: string;
  credits: string;
  balanced: boolean;
  totalTooLarge: boolean;
  currencyError: string | null;
}

/** Journal currency, totals and balance state of the manual journal form (presentation only; the figures are computed by the dialog). */
export function ManualJournalTotals({ currency, debits, credits, balanced, totalTooLarge, currencyError }: ManualJournalTotalsProps) {
  const { t } = useLanguage();
  return (
    <>
      <div className="flex items-center justify-between rounded-lg bg-muted/50 border border-border p-3 text-sm flex-wrap gap-2">
        <span data-testid="manual-journal-currency">
          {t("ManualJournalCurrency")}: <bdi dir="ltr" className="font-medium">{currency ?? "—"}</bdi>
        </span>
        <span>
          {t("TotalDebits")}:{" "}
          <strong data-testid="manual-journal-total-debits">
            <bdi dir="ltr">{debits}</bdi>
          </strong>
        </span>
        <span>
          {t("TotalCredits")}:{" "}
          <strong data-testid="manual-journal-total-credits">
            <bdi dir="ltr">{credits}</bdi>
          </strong>
        </span>
        <Badge
          variant={balanced ? "default" : "destructive"}
          className={balanced ? "bg-emerald-100 text-emerald-700 hover:bg-emerald-100 dark:bg-emerald-950/50 dark:text-emerald-300 dark:hover:bg-emerald-950/50" : ""}
        >
          {balanced ? t("JournalBalanced") : t("JournalOutOfBalance")}
        </Badge>
      </div>
      {totalTooLarge && (
        <p role="alert" data-testid="manual-journal-total-too-large" className="text-sm text-destructive">
          {t("ManualJournalAmountTooLarge")}
        </p>
      )}
      {currencyError && (
        <p role="alert" data-testid="manual-journal-currency-error" className="flex gap-2 text-sm text-destructive">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <span>{currencyError}</span>
        </p>
      )}
    </>
  );
}

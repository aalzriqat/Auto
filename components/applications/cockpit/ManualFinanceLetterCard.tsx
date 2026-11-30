"use client";

import { Building2 } from "lucide-react";
import { useLanguage } from "@/components/providers/LanguageProvider";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { DecisionRow } from "./FinanceCompanyDecisionCard";
import {
  formatLetterMinor,
  manualLetterAvailability,
  type ManualFinanceWiring,
  type ManualLetterDenomination,
} from "./manualFinanceLetterActions";

/**
 * SCRUM-1067: the finance company's decision for a deal financed by a company that is not set up ("Other"). It takes
 * the place of the configured company's card: there is no calculated quotation and no appraisal to record, so the
 * quotation row says it does not apply instead of offering an action the server refuses
 * (`MANUAL_FINANCE_QUOTATION_NOT_APPLICABLE`). The letter's three figures are shown as stored; the one action is
 * entering or correcting them, offered by the same predicate the focus row uses, with its reason when withheld.
 */
export function ManualFinanceLetterCard({
  manual,
  onOpenLetter,
}: Readonly<{ manual: ManualFinanceWiring; onOpenLetter: () => void }>) {
  const { t, locale } = useLanguage();
  const availability = manualLetterAvailability(manual);
  const letter = manual.letter;
  const money = (minor: number) => (
    <bdi className="tabular-nums">{formatLetterMinor(minor, manual.denomination, locale)}</bdi>
  );
  const absent = (
    <span className="text-muted-foreground">
      {t(manual.letterRecorded ? "ManualLetterHidden" : "ManualLetterNotEntered")}
    </span>
  );
  const action =
    availability.reasonKey === undefined ? (
      <Button size="sm" variant={letter === null ? "default" : "outline"} onClick={onOpenLetter}>
        {t(availability.actionKey)}
      </Button>
    ) : undefined;

  return (
    <Card data-testid="deal-finance-decision">
      <CardHeader className="pb-3">
        <CardTitle className="flex items-center gap-2 text-base">
          <Building2 className="h-4 w-4 shrink-0 text-primary" aria-hidden />
          {t("ManualLetterHeading")}
        </CardTitle>
        <p className="text-xs text-muted-foreground">{t("ManualLetterIntro")}</p>
      </CardHeader>
      <CardContent className="space-y-4">
        <DecisionRow
          label={t("ManualLetterQuotationLabel")}
          value={<span className="text-muted-foreground">{t("ManualLetterQuotationNotApplicable")}</span>}
        />
        {manual.denomination === null && (
          <p role="status" className="text-sm font-medium text-amber-700 dark:text-amber-400">
            {t("ManualLetterCurrencyUnreadable")}
          </p>
        )}
        <DecisionRow
          label={t("ManualLetterApprovedLabel")}
          value={letter ? money(letter.approvedAmountMinor) : absent}
          note={availability.reasonKey ? t(availability.reasonKey) : undefined}
          action={action}
        />
        {letter && (
          <>
            <DecisionRow label={t("ManualLetterFinancierLabel")} value={<bdi>{letter.financierName}</bdi>} />
            <DecisionRow label={t("ManualLetterDealerSendsLabel")} value={money(letter.dealerSendsMinor)} />
            <LetterAgainstSalePrice
              approvedMinor={letter.approvedAmountMinor}
              salePriceMinor={manual.salePriceMinor}
              denomination={manual.denomination}
            />
          </>
        )}
        {letter && availability.mode === "DEALER_SENDS_ONLY" && availability.reasonKey === undefined && (
          <p className="text-xs text-muted-foreground">{t("ManualLetterDealerSendsOnly")}</p>
        )}
      </CardContent>
    </Card>
  );
}

/**
 * The sale price and, when the letter approves more than it, the difference the dealership keeps (owner ruling
 * 2026-11-30, ADR decision 7). Shown only to a caller who may see the price, and only in a readable denomination. A
 * shortfall is not repeated here: the shortfall step shows the server's own figure.
 */
export function LetterAgainstSalePrice({
  approvedMinor,
  salePriceMinor,
  denomination,
}: Readonly<{
  approvedMinor: number;
  salePriceMinor: number | null;
  denomination: ManualLetterDenomination | null;
}>) {
  const { t, locale } = useLanguage();
  if (salePriceMinor === null || denomination === null) return null;
  const excessMinor = approvedMinor - salePriceMinor;
  return (
    <>
      <DecisionRow
        label={t("ManualLetterSalePriceLabel")}
        value={<bdi className="tabular-nums">{formatLetterMinor(salePriceMinor, denomination, locale)}</bdi>}
      />
      {excessMinor > 0 && (
        <div data-testid="manual-letter-excess">
          <DecisionRow
            label={t("ManualLetterAboveSalePriceLabel")}
            value={<bdi className="tabular-nums">{formatLetterMinor(excessMinor, denomination, locale)}</bdi>}
            note={t("ManualLetterAboveSalePriceNote")}
          />
        </div>
      )}
    </>
  );
}

"use client";

import { useQuery } from "convex/react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import type { TranslationKey } from "@/lib/i18n/dictionaries";
import { interpolate } from "@/lib/i18n/interpolate";
import { useOrgSettings } from "@/hooks/useOrgSettings";
import { supportedCurrencyScale } from "../AccountingTabShared";
import { CashReceiptsPaymentsReport } from "./CashReceiptsPaymentsReport";
import type { ReportMoneyFormatter } from "./FinancialReportShared";

/**
 * SCRUM-1045 - loads the cash receipts and payments report for the Financial Reports period, in the organization's
 * currency. Mounted only for a role holding the report's permissions (FinancialReportsTab), inside an error boundary,
 * because Convex's useQuery rethrows a failed query during render.
 *
 * The query is not sent for a period the backend would refuse (an unreadable date or a start after the end) or for a
 * currency it cannot scale or cannot read; the screen says why instead.
 */
export function CashReceiptsPaymentsPanel({
  orgId,
  fromDateMs,
  toDateMs,
  locale,
  t,
  formatMoney,
}: Readonly<{
  orgId: Id<"organizations">;
  fromDateMs: number;
  toDateMs: number;
  locale: string;
  t: (key: TranslationKey) => string;
  formatMoney: ReportMoneyFormatter;
}>) {
  const settings = useOrgSettings();
  // orgSettings.get answers null without view:settings, which an accountant role does not hold, and null when the
  // organization has no settings row. No default currency is assumed: a wrong one would ask for, and show, another
  // currency's books. Only a non-empty string is used; anything else gets the CashFlowCurrencyUnknown note.
  const storedCurrency = settings?.currency;
  const currency = settings === undefined
    ? undefined
    : typeof storedCurrency === "string" && storedCurrency.trim() !== "" ? storedCurrency.trim().toUpperCase() : null;
  const currencySupported = typeof currency === "string" && supportedCurrencyScale(currency) !== null;
  const periodReadable = Number.isSafeInteger(fromDateMs) && Number.isSafeInteger(toDateMs) && fromDateMs >= 0;
  const periodValid = periodReadable && fromDateMs <= toDateMs;

  const report = useQuery(
    api.accountingCashFlow.cashReceiptsAndPayments,
    periodValid && currencySupported
      ? { orgId, currency, fromDate: fromDateMs, toDate: toDateMs }
      : "skip",
  );

  if (!periodReadable) return <p role="status" className="p-4 text-sm text-muted-foreground">{t("ReportRangeNotValid")}</p>;
  if (!periodValid) return <p role="status" className="p-4 text-sm text-muted-foreground">{t("ReportRangeReversed")}</p>;
  if (currency === undefined) return <p className="p-8 text-center text-muted-foreground">{t("Loading")}</p>;
  if (currency === null) return <p role="status" className="p-4 text-sm text-muted-foreground">{t("CashFlowCurrencyUnknown")}</p>;
  if (!currencySupported) {
    return (
      <p role="status" className="p-4 text-sm text-muted-foreground">
        {interpolate(t("CashFlowCurrencyUnsupported"), { currency })}
      </p>
    );
  }
  return <CashReceiptsPaymentsReport report={report} locale={locale} t={t} formatMoney={formatMoney} />;
}

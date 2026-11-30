"use client";

import type { ReactNode } from "react";
import { useLanguage } from "@/components/providers/LanguageProvider";
import { serverErrorMessageKey } from "@/lib/errors";
import { interpolate } from "@/lib/i18n/interpolate";
import { formatExactMinorAmount, moneyDisplayLabel } from "@/lib/moneyDisplay";
import { expenseLabelKey } from "./expensePrepaidEntry";

/**
 * SCRUM-1054 shared pieces for the "move an opening expense to prepaid" screen. Every amount is an integer in minor units
 * from the backend (or the exact integer the person typed); it is shown with the exact BigInt formatter, never through a
 * float, so the figure on screen is the figure sent and posted.
 */
export type Translate = (key: string) => string;
export type MinorFormatter = (minor: number | null | undefined) => string;

export const NOTICE_CLASS =
  "rounded-md border border-amber-500/20 bg-amber-500/10 px-3 py-2 text-amber-700 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-300";
export const REFUSAL_CLASS = "rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-destructive";

/** The translated `ServerError_<code>` text, or the generic refusal when the code has no entry. Never the raw text. */
export function expensePrepaidCodeMessage(code: string | null | undefined, t: Translate): string {
  if (code) {
    const key = serverErrorMessageKey(code);
    const text = t(key);
    if (text && text !== key) return text;
  }
  return t(serverErrorMessageKey("EXP_PREPAID_UNAVAILABLE"));
}

/** "218.200 JOD" / "218.200 د.أ", exact; a dash for a value that is not a whole minor amount. */
export function useExactMinorFormatter(currency: string): MinorFormatter {
  const { locale } = useLanguage();
  return (minor) => {
    if (typeof minor !== "number" || !Number.isSafeInteger(minor)) return "—";
    return `${formatExactMinorAmount(minor, currency)} ${moneyDisplayLabel(currency, locale === "ar" ? "ar" : "en")}`;
  };
}

const localeCode = (locale: string) => (locale === "ar" ? "ar-JO" : "en-US");

/**
 * "6 months" / "6 أشهر": the term with the plural form the language needs. Intl.PluralRules gives the CLDR category
 * (Arabic: zero, one, two, few, many, other; English: one, other) and each category has its own message.
 */
export function useTermLabel(): (months: number | null | undefined) => string {
  const { locale, t } = useLanguage();
  return (months) => {
    if (typeof months !== "number" || !Number.isSafeInteger(months)) return "—";
    const category = new Intl.PluralRules(localeCode(locale)).select(months);
    return interpolate(t(`ExpPrepaidTermValue_${category}`), { n: months });
  };
}

/** The opening date, a UTC midnight on the server, as a calendar date in the user's locale; shown in UTC so no viewer sees the day before. */
export function useOpeningDate(): (ms: number | null | undefined) => string {
  const { locale } = useLanguage();
  return (ms) => (typeof ms === "number" && Number.isFinite(ms) ? new Date(ms).toLocaleDateString(localeCode(locale), { timeZone: "UTC" }) : "—");
}

/** A "YYYY-MM" month, plus `offset` months, as "November 2026" / "تشرين الثاني 2026"; a dash when it is not a month. */
export function useMonthLabel(): (yearMonth: string | null | undefined, offset?: number) => string {
  const { locale } = useLanguage();
  return (yearMonth, offset = 0) => {
    const match = /^(\d{4})-(\d{2})$/.exec(yearMonth ?? "");
    if (!match) return "—";
    const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1 + offset, 1));
    return date.toLocaleDateString(localeCode(locale), { month: "long", year: "numeric", timeZone: "UTC" });
  };
}

/** The expense account's own label, or the raw key isolated left-to-right when the screen does not know it. */
export function ExpenseAccountName({ systemKey, code }: Readonly<{ systemKey: string | null | undefined; code?: string | null }>) {
  const { t } = useLanguage();
  const labelKey = expenseLabelKey(systemKey);
  const name = labelKey ? t(labelKey) : systemKey || "—";
  return <bdi>{code ? interpolate(t("ExpPrepaidAccountWithCode"), { name, code }) : name}</bdi>;
}

/** One label/value pair of a figures list; the value is isolated so a number keeps its direction inside RTL text. */
export function Figure({ label, value }: Readonly<{ label: ReactNode; value: ReactNode }>) {
  return (
    <>
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="text-end font-medium tabular-nums"><bdi>{value}</bdi></dd>
    </>
  );
}

export type JournalRow = { key: string; account: ReactNode; debitMinor: number; creditMinor: number };

/** The journal a correction posts, as a small table with Debit and Credit columns; dated beneath. */
export function JournalTable({ rows, format, dated, caption }: Readonly<{
  rows: JournalRow[]; format: MinorFormatter; dated: string; caption: string;
}>) {
  const { t } = useLanguage();
  return (
    <div className="space-y-1">
      <table className="w-full text-sm">
        <caption className="sr-only">{caption}</caption>
        <thead className="text-xs text-muted-foreground">
          <tr>
            <th scope="col" className="py-1 text-start font-medium">{t("ExpPrepaidJournalAccount")}</th>
            <th scope="col" className="py-1 text-end font-medium">{t("ExpPrepaidJournalDebit")}</th>
            <th scope="col" className="py-1 ps-2 text-end font-medium">{t("ExpPrepaidJournalCredit")}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.key} className="border-t border-border">
              <td className="py-1.5 pe-2">{row.account}</td>
              <td className="py-1.5 text-end tabular-nums"><bdi>{row.debitMinor > 0 ? format(row.debitMinor) : ""}</bdi></td>
              <td className="py-1.5 ps-2 text-end tabular-nums"><bdi>{row.creditMinor > 0 ? format(row.creditMinor) : ""}</bdi></td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="text-xs text-muted-foreground">{dated}</p>
    </div>
  );
}

/** The amount recognised back into the expense each month, from the start month on. */
export function MonthlyTable({ amounts, startYearMonth, format, caption }: Readonly<{
  amounts: readonly number[]; startYearMonth: string | null | undefined; format: MinorFormatter; caption: string;
}>) {
  const { t } = useLanguage();
  const monthLabel = useMonthLabel();
  if (amounts.length === 0) return null;
  return (
    <table className="w-full text-sm">
      <caption className="sr-only">{caption}</caption>
      <thead className="text-xs text-muted-foreground">
        <tr>
          <th scope="col" className="py-1 text-start font-medium">{t("ExpPrepaidMonth")}</th>
          <th scope="col" className="py-1 text-end font-medium">{t("ExpPrepaidMonthlyAmount")}</th>
        </tr>
      </thead>
      <tbody>
        {amounts.map((minor, index) => (
          <tr key={`${startYearMonth ?? "month"}+${index}`} className="border-t border-border">
            <td className="py-1 pe-2">{monthLabel(startYearMonth, index)}</td>
            <td className="py-1 text-end tabular-nums"><bdi>{format(minor)}</bdi></td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

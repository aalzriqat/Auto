"use client";

import type { ReactNode } from "react";
import { useLanguage } from "@/components/providers/LanguageProvider";
import { formatMoneyDisplay, moneyDisplayScale } from "@/lib/moneyDisplay";
import { isRenderableMoment } from "./dealCockpitDate";
import type { CashBalanceTermsView } from "./cashBalanceApprovalView";

const DASH = "—";

/** Server minor units and moments as display text; Western digits in both languages (SCRUM-684 policy). */
export function useCashBalanceFormat() {
  const { locale } = useLanguage();
  const dates = new Intl.DateTimeFormat(locale === "ar" ? "ar-JO" : "en-GB", { dateStyle: "medium", numberingSystem: "latn" });
  return {
    money: (minor: number | null | undefined, currency: string | null | undefined): string =>
      typeof minor === "number" && currency ? formatMoneyDisplay(minor / 10 ** moneyDisplayScale(currency), currency, locale) : DASH,
    date: (value: number | null | undefined): string =>
      isRenderableMoment(value ?? undefined) ? dates.format(new Date(value as number)) : DASH,
  };
}

/** The three figures the server computed for a cash deal: invoice, deposits applied, unpaid balance. */
export function CashBalanceTerms({ terms }: Readonly<{ terms: CashBalanceTermsView }>) {
  const { t } = useLanguage();
  const { money } = useCashBalanceFormat();
  const rows: Array<[string, number]> = [
    [t("CashBalanceInvoice"), terms.invoiceMinor],
    [t("CashBalanceDepositsApplied"), terms.appliedMinor],
    [t("CashBalanceBalance"), terms.balanceMinor],
  ];
  return (
    <dl className="grid gap-x-4 gap-y-1 text-sm sm:grid-cols-3">
      {rows.map(([label, minor], index) => (
        <div key={label} className="flex items-baseline justify-between gap-2 sm:flex-col sm:items-start">
          <dt className="text-muted-foreground">{label}</dt>
          <dd className={index === 2 ? "font-semibold" : undefined}>
            <bdi dir="ltr" className="tabular-nums">{money(minor, terms.currency)}</bdi>
          </dd>
        </div>
      ))}
    </dl>
  );
}

/** A label and a value on one line, the value isolated so mixed scripts keep their own direction. */
export function CashBalanceFact({ label, children }: Readonly<{ label: string; children: ReactNode }>) {
  return (
    <p className="text-sm">
      <span className="text-muted-foreground">{label}: </span>
      {children}
    </p>
  );
}

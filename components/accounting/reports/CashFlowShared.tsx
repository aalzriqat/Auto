"use client";

import type { ReactNode } from "react";
import type { FunctionReturnType } from "convex/server";
import type { api } from "@/convex/_generated/api";
import { dictionaries, type TranslationKey } from "@/lib/i18n/dictionaries";
import { interpolate } from "@/lib/i18n/interpolate";

/**
 * SCRUM-1045 - types, labels and the notice shared by the cash receipts and payments screen
 * (CashReceiptsPaymentsReport) and its statement view (CashFlowStatementView). Labels only: nothing here computes money.
 */
export type CashFlowReport = FunctionReturnType<typeof api.accountingCashFlow.cashReceiptsAndPayments>;
export type CashFlowReason = NonNullable<CashFlowReport["reason"]>;
export type Translate = (key: TranslationKey) => string;

/** Exhaustive over the server's reason union: a new reason fails typecheck until it has a label. */
export const CASH_FLOW_REASON_KEY: Record<CashFlowReason, TranslationKey> = {
  OVER_LIMIT: "CashFlowReason_OVER_LIMIT",
  PROOF_TOO_LARGE: "CashFlowReason_PROOF_TOO_LARGE",
  UNATTRIBUTED_GL_ACTIVITY: "CashFlowReason_UNATTRIBUTED_GL_ACTIVITY",
  BALANCE_HISTORY_INCOMPLETE: "CashFlowReason_BALANCE_HISTORY_INCOMPLETE",
  CASH_ACCOUNT_AMBIGUOUS: "CashFlowReason_CASH_ACCOUNT_AMBIGUOUS",
  BANK_ACCOUNT_AMBIGUOUS: "CashFlowReason_BANK_ACCOUNT_AMBIGUOUS",
  NOT_RECONCILED: "CashFlowReason_NOT_RECONCILED",
  ACCOUNT_WITHHELD: "CashFlowReason_ACCOUNT_WITHHELD",
  RESET_IN_PROGRESS: "CashFlowReason_RESET_IN_PROGRESS",
  UNAVAILABLE: "CashFlowReason_UNAVAILABLE",
};

/**
 * Families labelled by this report rather than by the journal's `JournalSource_<family>`: the two the report adds
 * (convex/accounting/cashFlowAssembly.ts), and OPENING_BALANCE, whose journal label would repeat the opening row's.
 */
export const CASH_FLOW_OWN_FAMILY_KEY: Record<string, TranslationKey> = {
  OWN_TRANSFER: "CashFlowFamily_OWN_TRANSFER",
  UNCLASSIFIED: "CashFlowFamily_UNCLASSIFIED",
  OPENING_BALANCE: "CashFlowFamily_OPENING_BALANCE",
};

const hasOwn = (record: object, key: string): boolean => Object.prototype.hasOwnProperty.call(record, key);

export function cashFlowFamilyLabel(family: string, t: Translate): string {
  if (hasOwn(CASH_FLOW_OWN_FAMILY_KEY, family)) return t(CASH_FLOW_OWN_FAMILY_KEY[family]);
  const shared = `JournalSource_${family}`;
  if (hasOwn(dictionaries.en, shared)) return t(shared as TranslationKey);
  // A family this screen does not know yet: say so, with the server's code, rather than hide or rename it.
  return interpolate(t("CashFlowFamilyUnknown"), { family });
}

export function cashFlowReasonText(reason: CashFlowReason | undefined, t: Translate): string {
  return reason && hasOwn(CASH_FLOW_REASON_KEY, reason) ? t(CASH_FLOW_REASON_KEY[reason]) : t("CashFlowReasonUnknown");
}

/** The report's days are UTC days (CashFlowBasis), so dates are shown in UTC. */
export function formatCashFlowDate(ms: number, locale: string): string {
  return new Intl.DateTimeFormat(locale === "ar" ? "ar-JO" : "en-US", {
    timeZone: "UTC",
    year: "numeric",
    month: "short",
    day: "numeric",
  }).format(new Date(ms));
}

/** Count and earliest date of bank lines not linked to a listed bank account, or null when there are none. */
export function cashFlowUnattributedText(
  unattributed: { count: number; firstDate: number | null } | undefined,
  locale: string,
  t: Translate,
): string | null {
  if (!unattributed) return null;
  return typeof unattributed.firstDate === "number"
    ? interpolate(t("CashFlowUnattributedDetail"), {
      count: unattributed.count,
      date: formatCashFlowDate(unattributed.firstDate, locale),
    })
    : interpolate(t("CashFlowUnattributedBeforePeriod"), { count: unattributed.count });
}

export function CashFlowNotice({ tone, children }: Readonly<{ tone: "warning" | "danger"; children: ReactNode }>) {
  const toneClass = tone === "danger"
    ? "border-rose-200 bg-rose-50 text-rose-800 dark:border-rose-800 dark:bg-rose-950/40 dark:text-rose-200"
    : "border-amber-200 bg-amber-50 text-amber-900 dark:border-amber-900/50 dark:bg-amber-950/40 dark:text-amber-200";
  return (
    <div role={tone === "danger" ? "alert" : "status"} className={`rounded-md border px-3 py-2.5 text-sm ${toneClass}`}>
      {children}
    </div>
  );
}

"use client";

import { useState } from "react";
import { useQuery } from "convex/react";
import { CalendarRange, Loader2 } from "lucide-react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { useLanguage } from "@/components/providers/LanguageProvider";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useOpeningExpensePrepaidAccess } from "@/hooks/useOpeningExpensePrepaidAccess";
import { interpolate } from "@/lib/i18n/interpolate";
import { plannedMonthlyMinor } from "@/lib/openingExpensePrepaid";
import { MoneySurfaceErrorBoundary } from "../MoneySurfaceErrorBoundary";
import { ExpensePrepaidRequestDialog } from "./ExpensePrepaidRequestDialog";
import { ExpensePrepaidReviewDialog } from "./ExpensePrepaidReviewDialog";
import type { ExpensePrepaidStatus, ExpensePrepaidView } from "./expensePrepaidEntry";
import { ExpenseAccountName, Figure, MonthlyTable, NOTICE_CLASS, useExactMinorFormatter, useMonthLabel, type MinorFormatter } from "./expensePrepaidShared";

/**
 * SCRUM-1054: move an item inside the posted opening entry's expense debit to Prepaid Expenses and spread it over its
 * months. Mounted beneath the opening entry in Accounting settings. A failed read (for example before the backend is
 * deployed) degrades to one line instead of taking the settings page down; the raw error is logged, never shown.
 */
export function OpeningExpensePrepaidSection({ orgId }: Readonly<{ orgId: Id<"organizations"> }>) {
  const { t } = useLanguage();
  return (
    <MoneySurfaceErrorBoundary key={orgId}
      fallback={<p className="rounded-lg border border-border bg-card p-4 text-sm text-muted-foreground">{t("ExpPrepaidUnavailable")}</p>}>
      <OpeningExpensePrepaidPanel orgId={orgId} />
    </MoneySurfaceErrorBoundary>
  );
}

/**
 * The backend status decides what is shown: the pending request, the approved corrections, or nothing yet. Without view
 * finance and view cost price nothing is asked (the backend would only refuse); without finance management it is read-only.
 */
function OpeningExpensePrepaidPanel({ orgId }: Readonly<{ orgId: Id<"organizations"> }>) {
  const { t } = useLanguage();
  const { canRead, canManage, loading } = useOpeningExpensePrepaidAccess();
  const args = canRead ? { orgId } : "skip";
  const status = useQuery(api.openingExpenseToPrepaid.correctionStatus, args);
  // The opening entry's currency, the one these amounts are in, and whether an opening is posted at all.
  const opening = useQuery(api.accountingCutover.openingBalanceStatus, args);

  if (loading || !canRead) return null;
  return (
    <section aria-labelledby="expense-prepaid-title" className="rounded-lg border border-border bg-card p-4">
      <div className="flex items-start gap-3">
        <CalendarRange aria-hidden className="mt-0.5 h-5 w-5 shrink-0 text-muted-foreground/60" />
        <div className="min-w-0 flex-1 space-y-3">
          <div>
            <h3 id="expense-prepaid-title" className="text-sm font-semibold text-foreground">{t("ExpPrepaidTitle")}</h3>
            <p className="text-sm text-muted-foreground">{t("ExpPrepaidHelp")}</p>
          </div>
          {status === undefined || opening === undefined ? (
            <output className="flex items-center gap-2 text-sm text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden />{t("ExpPrepaidLoading")}
            </output>
          ) : (
            <PanelBody orgId={orgId} currency={opening?.currency || "JOD"} posted={opening?.posted === true} status={status} canManage={canManage} />
          )}
        </div>
      </div>
    </section>
  );
}

function PanelBody({ orgId, currency, posted, status, canManage }: Readonly<{
  orgId: Id<"organizations">;
  currency: string;
  posted: boolean;
  status: ExpensePrepaidStatus;
  canManage: boolean;
}>) {
  const { t } = useLanguage();
  const format = useExactMinorFormatter(currency);
  const [dialog, setDialog] = useState<"request" | "review" | null>(null);
  const pending = status?.pending ?? null;
  const approved = status?.approved ?? [];

  return (
    <div className="space-y-4">
      {!posted && <p className="text-sm text-muted-foreground">{t("ExpPrepaidNoOpening")}</p>}
      {pending && (
        <article className="space-y-3 rounded-md border border-border p-3">
          <StatusBadge status="PENDING" />
          <CorrectionFigures view={pending} format={format} />
          {pending.requestedByMe && <p className={`text-sm ${NOTICE_CLASS}`}>{t("ExpPrepaidWaitingSecondPerson")}</p>}
          {canManage && (
            <Button type="button" size="sm" variant="outline" onClick={() => setDialog("review")}>{t("ExpPrepaidReview")}</Button>
          )}
        </article>
      )}
      {pending && canManage && <p className="text-xs text-muted-foreground">{t("ExpPrepaidOneAtATime")}</p>}
      {posted && !pending && approved.length === 0 && <p className="text-sm text-muted-foreground">{t("ExpPrepaidNone")}</p>}
      {canManage && posted && !pending && (
        <Button type="button" size="sm" onClick={() => setDialog("request")}>{t("ExpPrepaidRequestAction")}</Button>
      )}

      {approved.length > 0 && (
        <div className="space-y-2">
          <h4 className="text-sm font-medium text-foreground">{t("ExpPrepaidApprovedTitle")}</h4>
          <ul className="space-y-2">
            {approved.map((view) => <ApprovedCorrection key={String(view.correctionId)} view={view} format={format} />)}
          </ul>
          <p className="text-xs text-muted-foreground">{t("ExpPrepaidScheduleNote")}</p>
        </div>
      )}

      {!canManage && <p className="text-xs text-muted-foreground">{t("ExpPrepaidManageNeeded")}</p>}
      {dialog === "request" && <ExpensePrepaidRequestDialog orgId={orgId} currency={currency} onClose={() => setDialog(null)} />}
      {dialog === "review" && pending && (
        <ExpensePrepaidReviewDialog orgId={orgId} pending={pending} format={format} onClose={() => setDialog(null)} />
      )}
    </div>
  );
}

const BADGE_CLASS: Record<"PENDING" | "APPROVED", string> = {
  PENDING: "border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-300",
  APPROVED: "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300",
};

function StatusBadge({ status }: Readonly<{ status: "PENDING" | "APPROVED" }>) {
  const { t } = useLanguage();
  return <Badge variant="outline" className={`font-medium ${BADGE_CLASS[status]}`}>{t(`ExpPrepaidStatus_${status}`)}</Badge>;
}

/** The stored request: title, amount, account, term and start month; who asked. */
function CorrectionFigures({ view, format }: Readonly<{ view: ExpensePrepaidView; format: MinorFormatter }>) {
  const { t } = useLanguage();
  const monthLabel = useMonthLabel();
  return (
    <dl className="grid max-w-md grid-cols-[1fr_auto] gap-x-4 gap-y-1 text-sm">
      <Figure label={t("ExpPrepaidItemTitle")} value={view?.title || "—"} />
      <Figure label={t("ExpPrepaidAmount")} value={format(view?.amountMinor)} />
      <Figure label={t("ExpPrepaidExpenseAccount")} value={<ExpenseAccountName systemKey={view?.expenseSystemKey} />} />
      <Figure label={t("ExpPrepaidTerm")} value={interpolate(t("ExpPrepaidTermValue"), { n: view?.termMonths ?? "—" })} />
      <Figure label={t("ExpPrepaidStartMonth")} value={monthLabel(view?.startYearMonth)} />
      {view?.status === "PENDING" && (
        <Figure label={t("ExpPrepaidRequestedBy")} value={t(view.requestedByMe ? "ExpPrepaidByYou" : "ExpPrepaidByOther")} />
      )}
    </dl>
  );
}

/** An approved correction: its figures, its journal and its monthly schedule (collapsed by default). */
function ApprovedCorrection({ view, format }: Readonly<{ view: ExpensePrepaidView; format: MinorFormatter }>) {
  const { t } = useLanguage();
  const months = plannedMonthlyMinor(view?.amountMinor ?? 0, view?.termMonths ?? 0);
  return (
    <li className="space-y-2 rounded-md border border-border p-3">
      <StatusBadge status="APPROVED" />
      <CorrectionFigures view={view} format={format} />
      <dl className="grid max-w-md grid-cols-[1fr_auto] gap-x-4 gap-y-1 text-sm">
        <Figure label={t("ExpPrepaidJournal")} value={<span dir="ltr" className="break-all font-mono text-xs">{view?.journalEntryId ? String(view.journalEntryId) : "—"}</span>} />
      </dl>
      {months.length > 0 && (
        <details className="text-sm">
          <summary className="cursor-pointer text-primary underline-offset-4 hover:underline">{t("ExpPrepaidShowSchedule")}</summary>
          <div className="mt-2 max-w-md">
            <MonthlyTable amounts={months} startYearMonth={view?.startYearMonth} format={format} caption={t("ExpPrepaidMonthlyCaption")} />
          </div>
        </details>
      )}
    </li>
  );
}

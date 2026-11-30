"use client";

import { useId, useState } from "react";
import { useMutation, useQuery } from "convex/react";
import { Loader2 } from "lucide-react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { useLanguage } from "@/components/providers/LanguageProvider";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { toast } from "@/components/ui/sonner";
import { getCodedErrorMessage } from "@/lib/errors";
import { interpolate } from "@/lib/i18n/interpolate";
import { EXPENSE_PREPAID_TITLE_MAX } from "@/lib/openingExpensePrepaid";
import { DialogFooterActions } from "../AccountingTabShared";
import {
  DEFAULT_EXPENSE_KEY, EXPENSE_OPTIONS, EXPENSE_PREPAID_TERM_MAX, parseDraft, previewArgs, previewConfirms, requestArgs,
  type DraftText, type ExpensePrepaidPreview,
} from "./expensePrepaidEntry";
import {
  ExpenseAccountName, Figure, JournalTable, MonthlyTable, NOTICE_CLASS, REFUSAL_CLASS, expensePrepaidCodeMessage,
  useExactMinorFormatter, useMonthLabel, useOpeningDate, type MinorFormatter,
} from "./expensePrepaidShared";

const SELECT_CLASS =
  "flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm aria-[invalid=true]:border-destructive";

/**
 * SCRUM-1054: ask for one item inside the opening entry's expense debit to be moved to Prepaid Expenses and spread over
 * its months. The person types a title, the amount, the expense account and the term; the start month is the opening
 * month, fixed by the server. Before anything is sent the dialog shows the backend's preview for exactly those figures:
 * the journal, its date, the monthly amounts and how much of the opening's debit to that account is left to move. The
 * request is offered only while that preview allows it, and sends the same parsed values. Nothing is posted here.
 */
export function ExpensePrepaidRequestDialog({ orgId, currency, onClose }: Readonly<{
  orgId: Id<"organizations">;
  currency: string;
  onClose: () => void;
}>) {
  const { t } = useLanguage();
  const format = useExactMinorFormatter(currency);
  const request = useMutation(api.openingExpenseToPrepaid.requestCorrection);
  const [draft, setDraft] = useState<DraftText>({ title: "", amount: "", expenseSystemKey: DEFAULT_EXPENSE_KEY, term: "" });
  const [showErrors, setShowErrors] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const ids = useId();

  const parsed = parseDraft(draft, currency);
  const figuresForPreview = previewArgs(orgId, parsed);
  const preview = useQuery(api.openingExpenseToPrepaid.previewCorrection, figuresForPreview ?? "skip");
  const confirmed = previewConfirms(preview, figuresForPreview);
  const titleValid = parsed.title.length > 0;

  const update = (patch: Partial<DraftText>) => {
    setDraft((current) => ({ ...current, ...patch }));
    setRefusal(null);
  };

  async function submit() {
    if (busy) return;
    setShowErrors(true);
    const args = requestArgs(orgId, parsed);
    if (!args || !confirmed) return;
    setBusy(true);
    setRefusal(null);
    try {
      await request(args);
      toast.success(t("ExpPrepaidRequested"));
      onClose();
    } catch (error) {
      // A coded refusal (figures, account, ceiling, period, pending...) in the user's language; never the raw error.
      setRefusal(getCodedErrorMessage(error, t) ?? expensePrepaidCodeMessage(null, t));
    } finally {
      setBusy(false);
    }
  }

  const titleErrorId = `${ids}-title-error`;
  const figuresErrorId = `${ids}-figures-error`;
  const previewTitleId = `${ids}-preview-title`;
  const showTitleError = showErrors && !titleValid;
  const showFiguresError = showErrors && figuresForPreview === null;
  const figureProps = {
    autoComplete: "off", dir: "ltr" as const, className: "text-end tabular-nums", disabled: busy,
    "aria-invalid": showFiguresError, "aria-describedby": showFiguresError ? figuresErrorId : undefined,
  };

  return (
    <Dialog open onOpenChange={(open) => { if (!open && !busy) onClose(); }}>
      <DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{t("ExpPrepaidRequestTitle")}</DialogTitle>
          <DialogDescription>{t("ExpPrepaidRequestHelp")}</DialogDescription>
        </DialogHeader>

        <div className="space-y-4 text-sm">
          <div className="space-y-1.5">
            <Label htmlFor={`${ids}-title`}>{t("ExpPrepaidItemTitle")}</Label>
            <Input id={`${ids}-title`} dir="auto" value={draft.title} maxLength={EXPENSE_PREPAID_TITLE_MAX} disabled={busy} autoComplete="off"
              aria-invalid={showTitleError} aria-describedby={showTitleError ? titleErrorId : undefined}
              onChange={(event) => update({ title: event.target.value })} />
            {showTitleError && <p id={titleErrorId} role="alert" className="text-xs text-destructive">{t("ExpPrepaidTitleRequired")}</p>}
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor={`${ids}-amount`}>{interpolate(t("ExpPrepaidAmountInput"), { currency })}</Label>
              <Input id={`${ids}-amount`} inputMode="decimal" value={draft.amount} {...figureProps}
                onChange={(event) => update({ amount: event.target.value })} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor={`${ids}-term`}>{interpolate(t("ExpPrepaidTermInput"), { max: EXPENSE_PREPAID_TERM_MAX })}</Label>
              <Input id={`${ids}-term`} inputMode="numeric" value={draft.term} {...figureProps}
                onChange={(event) => update({ term: event.target.value })} />
            </div>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor={`${ids}-account`}>{t("ExpPrepaidExpenseAccount")}</Label>
            <select id={`${ids}-account`} className={SELECT_CLASS} value={draft.expenseSystemKey} disabled={busy}
              onChange={(event) => update({ expenseSystemKey: event.target.value })}>
              {EXPENSE_OPTIONS.map(([key, labelKey]) => <option key={key} value={key}>{t(labelKey)}</option>)}
            </select>
            <p className="text-xs text-muted-foreground">{t("ExpPrepaidExpenseAccountHint")}</p>
          </div>
          {showFiguresError && <p id={figuresErrorId} role="alert" className="text-xs text-destructive">{interpolate(t("ExpPrepaidFiguresRequired"), { max: EXPENSE_PREPAID_TERM_MAX })}</p>}

          <section aria-labelledby={previewTitleId} className="space-y-3 rounded-md border border-border bg-muted/30 p-3">
            <h3 id={previewTitleId} className="font-medium text-foreground">{t("ExpPrepaidPreviewTitle")}</h3>
            <RequestPreview hasFigures={figuresForPreview !== null} preview={preview} confirmed={confirmed}
              expenseSystemKey={parsed.expenseSystemKey} format={format} />
          </section>

          {refusal && <p role="alert" className={REFUSAL_CLASS}>{refusal}</p>}
        </div>

        <DialogFooter className="gap-2">
          <DialogFooterActions cancelLabel={t("Cancel")} confirmLabel={t("ExpPrepaidSubmit")} onCancel={onClose}
            onConfirm={() => void submit()} submitting={busy} disabled={figuresForPreview !== null && !confirmed} />
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** The preview area, one state at a time: nothing to preview, waiting, refused, or the backend's journal and months. */
function RequestPreview({ hasFigures, preview, confirmed, expenseSystemKey, format }: Readonly<{
  hasFigures: boolean;
  preview: ExpensePrepaidPreview | undefined;
  confirmed: boolean;
  expenseSystemKey: string;
  format: MinorFormatter;
}>) {
  const { t } = useLanguage();
  const formatDate = useOpeningDate();
  const monthLabel = useMonthLabel();
  if (!hasFigures) return <p className="text-muted-foreground">{t("ExpPrepaidPreviewEmpty")}</p>;
  if (preview === undefined) {
    return (
      <output className="flex items-center gap-2 text-muted-foreground">
        <Loader2 className="h-4 w-4 animate-spin" aria-hidden />{t("ExpPrepaidPreviewLoading")}
      </output>
    );
  }
  if (!preview.available) return <p role="alert" className={REFUSAL_CLASS}>{expensePrepaidCodeMessage(preview.blockedReason, t)}</p>;
  if (!confirmed) return <p role="alert" className={NOTICE_CLASS}>{t("ExpPrepaidPreviewMismatch")}</p>;
  const rows = (preview.journalLines ?? []).map((line, index) => ({
    key: `${line?.accountCode ?? ""}-${index}`,
    account: (line?.debitMinor ?? 0) > 0
      ? <bdi>{interpolate(t("ExpPrepaidAccountWithCode"), { name: t("ExpPrepaidPrepaidAccount"), code: line?.accountCode ?? "—" })}</bdi>
      : <ExpenseAccountName systemKey={expenseSystemKey} code={line?.accountCode} />,
    debitMinor: line?.debitMinor ?? 0,
    creditMinor: line?.creditMinor ?? 0,
  }));
  return (
    <>
      <dl className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-1">
        <Figure label={t("ExpPrepaidOpeningDebit")} value={format(preview.openingDebitMinor)} />
        <Figure label={t("ExpPrepaidAlreadyMoved")} value={format(preview.approvedMinor)} />
        <Figure label={t("ExpPrepaidRemaining")} value={format(preview.remainingCeilingMinor)} />
        <Figure label={t("ExpPrepaidStartMonth")} value={monthLabel(preview.startYearMonth)} />
      </dl>
      <JournalTable rows={rows} format={format} caption={t("ExpPrepaidJournalCaption")}
        dated={interpolate(t("ExpPrepaidJournalDated"), { date: formatDate(preview.openingDate) })} />
      <MonthlyTable amounts={preview.monthlyAmountsMinor ?? []} startYearMonth={preview.startYearMonth} format={format}
        caption={t("ExpPrepaidMonthlyCaption")} />
      <p className="text-xs text-muted-foreground">{t("ExpPrepaidStartFixed")} {t("ExpPrepaidNoCash")}</p>
    </>
  );
}

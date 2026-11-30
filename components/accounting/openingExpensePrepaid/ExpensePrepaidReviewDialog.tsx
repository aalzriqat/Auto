"use client";

import { useLayoutEffect, useRef, useState } from "react";
import { useMutation, useQuery } from "convex/react";
import { Loader2 } from "lucide-react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { useLanguage } from "@/components/providers/LanguageProvider";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { toast } from "@/components/ui/sonner";
import { getCodedErrorMessage } from "@/lib/errors";
import { interpolate } from "@/lib/i18n/interpolate";
import { plannedMonthlyMinor } from "@/lib/openingExpensePrepaid";
import type { ExpensePrepaidView } from "./expensePrepaidEntry";
import {
  ExpenseAccountName, Figure, JournalTable, MonthlyTable, NOTICE_CLASS, REFUSAL_CLASS, expensePrepaidCodeMessage,
  useMonthLabel, useOpeningDate, useTermLabel, type MinorFormatter,
} from "./expensePrepaidShared";

/** The preview is blocked by the pending request itself; that is the one blocker that does not stop its approval. */
const SELF_BLOCK = "EXP_PREPAID_PENDING";

/**
 * SCRUM-1054: the second person's decision on the pending request. Everything shown is the stored request: title, amount,
 * expense account, term and start month, and the journal and monthly amounts approval posts. The opening date, the
 * account code and what is left to move come from the backend preview; the monthly amounts are the backend's own rule for
 * the stored amount and term (lib/openingExpensePrepaid), because the preview query answers "pending" for a request that
 * is already waiting. Approve sends the stored title, amount, account and term shown here; the backend refuses
 * (`EXP_PREPAID_FIGURES_CHANGED`) when any differ. The requester is offered only Dismiss. There is no undo.
 */
export function ExpensePrepaidReviewDialog({ orgId, pending, format, onClose, onDeciding }: Readonly<{
  orgId: Id<"organizations">;
  pending: ExpensePrepaidView;
  format: MinorFormatter;
  onClose: () => void;
  /** Told when this person's own decision starts (true) and when it is refused (false), so the card can tell it apart from someone else's change. */
  onDeciding?: (active: boolean) => void;
}>) {
  const { t } = useLanguage();
  const formatDate = useOpeningDate();
  const monthLabel = useMonthLabel();
  const termLabel = useTermLabel();
  const approve = useMutation(api.openingExpenseToPrepaid.approveCorrection);
  const dismiss = useMutation(api.openingExpenseToPrepaid.dismissCorrection);
  const preview = useQuery(api.openingExpenseToPrepaid.previewCorrection, {
    orgId, amountMinor: pending.amountMinor, expenseSystemKey: pending.expenseSystemKey, termMonths: pending.termMonths,
  });
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);
  // Whether this dialog is still on screen when a decision's answer arrives. The card closes it as soon as the request
  // leaves the status, which can happen before the answer: then a refusal goes to a toast so it is never lost.
  // A layout effect, not a passive one: when a component is deleted React runs its layout cleanups synchronously in the
  // same commit that removes it from the DOM (react-dom 19.2 commitDeletionEffectsOnFiber), while passive cleanups of a
  // default-priority commit are a later scheduler task, and a promise callback could run in between.
  // react.dev/reference/react/useLayoutEffect
  const mounted = useRef(false);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  const blocker = preview && preview.blockedReason !== SELF_BLOCK && !preview.available ? preview.blockedReason : null;
  const months = plannedMonthlyMinor(pending.amountMinor, pending.termMonths);
  const ready = preview !== undefined && blocker === null && months.length === pending.termMonths;
  const canApprove = !pending.requestedByMe && ready;

  async function decide(approving: boolean) {
    if (busy || (approving && !canApprove)) return;
    setBusy(true);
    setRefusal(null);
    onDeciding?.(true);
    try {
      if (approving) {
        // Exactly the stored title, amount, account and term shown above, spelled out so each key is read at the call.
        await approve({
          orgId, correctionId: pending.correctionId, expectedTitle: pending.title, expectedAmountMinor: pending.amountMinor,
          expectedExpenseSystemKey: pending.expenseSystemKey, expectedTermMonths: pending.termMonths,
        });
        toast.success(t("ExpPrepaidApproved"));
      } else {
        await dismiss({ orgId, correctionId: pending.correctionId });
        toast.success(t("ExpPrepaidDismissed"));
      }
      onClose();
    } catch (error) {
      onDeciding?.(false);
      // A coded refusal in the user's language; anything else is the generic refusal, never the raw error. Shown inline
      // while the dialog is open, otherwise once as a toast. toast.warning shows the text as given; the project's
      // toast.error rewrites messages by substring and would not be guaranteed to show this translated text.
      const message = getCodedErrorMessage(error, t) ?? expensePrepaidCodeMessage(null, t);
      if (mounted.current) setRefusal(message);
      else toast.warning(message);
    } finally {
      if (mounted.current) setBusy(false);
    }
  }

  const rows = [
    {
      key: "prepaid",
      account: <bdi>{t("ExpPrepaidPrepaidAccount")}</bdi>,
      debitMinor: pending.amountMinor,
      creditMinor: 0,
    },
    {
      key: "expense",
      account: <ExpenseAccountName systemKey={pending.expenseSystemKey} code={preview?.expenseAccountCode} />,
      debitMinor: 0,
      creditMinor: pending.amountMinor,
    },
  ];

  return (
    <Dialog open onOpenChange={(open) => { if (!open && !busy) onClose(); }}>
      <DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{t("ExpPrepaidReviewTitle")}</DialogTitle>
          <DialogDescription><bdi>{pending.title}</bdi></DialogDescription>
        </DialogHeader>

        <div className="space-y-4 text-sm">
          {pending.requestedByMe && <p className={NOTICE_CLASS}>{t("ExpPrepaidWaitingSecondPerson")}</p>}

          <dl className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-1.5">
            <Figure label={t("ExpPrepaidRequestedBy")} value={t(pending.requestedByMe ? "ExpPrepaidByYou" : "ExpPrepaidByOther")} />
            <Figure label={t("ExpPrepaidItemTitle")} value={pending.title} />
            <Figure label={t("ExpPrepaidAmount")} value={format(pending.amountMinor)} />
            <Figure label={t("ExpPrepaidExpenseAccount")} value={<ExpenseAccountName systemKey={pending.expenseSystemKey} />} />
            <Figure label={t("ExpPrepaidTerm")} value={termLabel(pending.termMonths)} />
            <Figure label={t("ExpPrepaidStartMonth")} value={monthLabel(pending.startYearMonth)} />
            {preview && <Figure label={t("ExpPrepaidRemaining")} value={format(preview.remainingCeilingMinor)} />}
          </dl>

          {preview === undefined ? (
            <output className="flex items-center gap-2 text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden />{t("ExpPrepaidPreviewLoading")}
            </output>
          ) : (
            <section aria-label={t("ExpPrepaidApprovalPosts")} className="space-y-3 rounded-md border border-border bg-muted/30 p-3">
              <h3 className="font-medium text-foreground">{t("ExpPrepaidApprovalPosts")}</h3>
              <JournalTable rows={rows} format={format} caption={t("ExpPrepaidJournalCaption")}
                dated={interpolate(t("ExpPrepaidJournalDated"), { date: formatDate(preview.openingDate) })} />
              <MonthlyTable amounts={months} startYearMonth={pending.startYearMonth} format={format} caption={t("ExpPrepaidMonthlyCaption")} />
            </section>
          )}

          {blocker && <p className={NOTICE_CLASS}>{expensePrepaidCodeMessage(blocker, t)} {t("ExpPrepaidCannotApprove")}</p>}
          {!pending.requestedByMe && <p className={`font-medium ${NOTICE_CLASS}`}>{t("ExpPrepaidNoUndo")}</p>}
          {refusal && <p role="alert" className={REFUSAL_CLASS}>{refusal}</p>}
        </div>

        <DialogFooter className="gap-2">
          <Button type="button" variant="outline" disabled={busy} onClick={() => void decide(false)}>{t("ExpPrepaidDismiss")}</Button>
          {!pending.requestedByMe && (
            <Button type="button" className="gap-2" disabled={busy || !canApprove} onClick={() => void decide(true)}>
              {busy && <Loader2 className="h-4 w-4 animate-spin" aria-hidden />}
              {t("ExpPrepaidApprove")}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

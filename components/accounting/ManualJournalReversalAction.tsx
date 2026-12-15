"use client";

import { useState } from "react";
import { useMutation } from "convex/react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { useOrg } from "@/components/providers/OrgProvider";
import { useLanguage } from "@/components/providers/LanguageProvider";
import { usePermissions } from "@/hooks/use-permissions";
import { toast } from "@/components/ui/sonner";
import { Loader2, Undo2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { dateInputToUtcMs } from "@/lib/dateInput";
import { getLocalizedErrorMessage } from "@/lib/errors";

const REASON_MAX = 500;

export interface ReversibleJournalEntry {
  _id: Id<"journalEntries"> | string;
  category: string;
  status: string;
  accountingEventId?: Id<"accountingEvents"> | string | null;
  accountingDate: number;
  journalNumber: string;
}

/**
 * "Request reversal" for a posted manual journal, shown in the General Ledger lines dialog (SCRUM-1057 D4/D8).
 * It calls requestManualJournalReversal only; a second finance person approves it on the Manual Journal tab.
 * The server proves everything (journal is a posted manual journal, period, statement match, one request at a time).
 */
export function ManualJournalReversalAction({ entry }: { entry: ReversibleJournalEntry | null | undefined }) {
  const { t } = useLanguage();
  const { canManageFinance } = usePermissions();

  if (!entry || !canManageFinance || entry.category !== "MANUAL" || entry.status !== "POSTED") return null;

  // Posted before manual journals recorded an accounting event: the door refuses it, so say so instead of offering it.
  if (!entry.accountingEventId) {
    return (
      <p data-testid="manual-reversal-legacy-note" className="text-xs text-muted-foreground text-start">
        {t("ManualJournalReversalLegacy")}
      </p>
    );
  }
  return <ReversalRequest entry={entry} />;
}

// Mounted only for an eligible journal, so the mutation hook is not created for every other entry the dialog shows.
function ReversalRequest({ entry }: { entry: ReversibleJournalEntry }) {
  const { activeOrgId } = useOrg();
  const { t } = useLanguage();
  const requestReversal = useMutation(api.manualJournalReversal.requestManualJournalReversal);

  const [open, setOpen] = useState(false);
  const [date, setDate] = useState("");
  const [reason, setReason] = useState("");
  const [errors, setErrors] = useState<{ date?: string; reason?: string }>({});
  const [submitting, setSubmitting] = useState(false);

  function close(next: boolean) {
    setOpen(next);
    if (!next) {
      setDate("");
      setReason("");
      setErrors({});
    }
  }

  async function submit() {
    if (!activeOrgId || !entry) return;
    const text = reason.trim();
    const next: { date?: string; reason?: string } = {};
    if (!date) next.date = t("ManualJournalReversalDateRequired");
    if (!text || text.length > REASON_MAX) next.reason = t("ManualJournalReversalReasonRequired");
    setErrors(next);
    if (next.date || next.reason) return;
    setSubmitting(true);
    try {
      await requestReversal({
        orgId: activeOrgId,
        journalEntryId: entry._id as Id<"journalEntries">,
        reversalDate: dateInputToUtcMs(date),
        reason: text,
        idempotencyKey: crypto.randomUUID(),
      });
      toast.success(t("ManualJournalReversalRequested"));
      close(false);
    } catch (error) {
      toast.error(getLocalizedErrorMessage(error, t as (key: string) => string));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <>
      <Button type="button" variant="outline" className="gap-2" data-testid="request-manual-reversal-btn" onClick={() => setOpen(true)}>
        <Undo2 className="h-4 w-4" aria-hidden="true" />
        {t("ManualJournalRequestReversal")}
      </Button>
      <Dialog open={open} onOpenChange={close}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {t("ManualJournalRequestReversalTitle")} (<bdi dir="ltr">{entry.journalNumber}</bdi>)
            </DialogTitle>
            <DialogDescription>{t("ManualJournalRequestReversalDesc")}</DialogDescription>
          </DialogHeader>
          <div className="space-y-4">
            <div className="space-y-1.5">
              <Label htmlFor="manual-reversal-date">{t("ManualJournalReversalDate")}</Label>
              <Input
                id="manual-reversal-date"
                data-testid="reversal-date"
                type="date"
                dir="ltr"
                value={date}
                aria-invalid={!!errors.date}
                onChange={(e) => setDate(e.target.value)}
              />
              <p className="text-xs text-muted-foreground">{t("ManualJournalReversalDateHint")}</p>
              {errors.date && <p className="text-sm font-medium text-destructive">{errors.date}</p>}
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="manual-reversal-reason">{t("ManualJournalReversalReason")}</Label>
              <Textarea
                id="manual-reversal-reason"
                data-testid="reversal-reason"
                value={reason}
                placeholder={t("ManualJournalReversalReasonPlaceholder")}
                aria-invalid={!!errors.reason}
                onChange={(e) => setReason(e.target.value)}
              />
              {errors.reason && <p className="text-sm font-medium text-destructive">{errors.reason}</p>}
            </div>
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => close(false)}>
              {t("Cancel")}
            </Button>
            <Button type="button" data-testid="submit-reversal-request-btn" disabled={submitting} className="gap-2" onClick={submit}>
              {submitting && <Loader2 className="h-4 w-4 animate-spin" />}
              {t("ManualJournalSubmitReversalRequest")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

"use client";

import { useId, useState } from "react";
import { useMutation } from "convex/react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { PRE_SYSTEM_REASON_MAX } from "@/lib/preSystemRecognition";
import { useLanguage } from "@/components/providers/LanguageProvider";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/sonner";
import { getCodedErrorMessage } from "@/lib/errors";
import { DialogFooterActions } from "../AccountingTabShared";
import { REFUSAL_CLASS, RecognitionFigureRows, preSystemCodeMessage, useRefusalOutlet, type MinorFormatter, type PreSystemView } from "./preSystemShared";

/**
 * SCRUM-997: ask for a posted recognition to be undone, with a required reason. The whole recognition is undone by a
 * mirror journal at the same date once a different authorised person approves; nothing is posted here.
 */
export function PreSystemUndoRequestDialog({ orgId, view, format, onClose }: Readonly<{
  orgId: Id<"organizations">;
  view: PreSystemView;
  format: MinorFormatter;
  onClose: () => void;
}>) {
  const { t } = useLanguage();
  const requestUndo = useMutation(api.openingPreSystemUndo.requestUndo);
  const [reason, setReason] = useState("");
  const [showErrors, setShowErrors] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);
  const showRefusal = useRefusalOutlet(setRefusal);
  const [busy, setBusy] = useState(false);
  const ids = useId();
  const reasonValid = reason.trim().length > 0;

  async function submit() {
    if (busy) return;
    setShowErrors(true);
    if (!reasonValid) return;
    setBusy(true);
    setRefusal(null);
    try {
      await requestUndo({ orgId, recognitionId: view.recognitionId, reason: reason.trim() });
      toast.success(t("PreSystemUndoRequested"));
      onClose();
    } catch (error) {
      showRefusal(getCodedErrorMessage(error, t) ?? preSystemCodeMessage(null, t));
    } finally {
      setBusy(false);
    }
  }

  const reasonErrorId = `${ids}-reason-error`;
  const reasonHintId = `${ids}-reason-hint`;
  const showReasonError = showErrors && !reasonValid;

  return (
    <Dialog open onOpenChange={(open) => { if (!open && !busy) onClose(); }}>
      <DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{t("PreSystemUndoTitle")}</DialogTitle>
          <DialogDescription>{t("PreSystemUndoHelp")}</DialogDescription>
        </DialogHeader>

        <div className="space-y-4 text-sm">
          <dl className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-1.5">
            <RecognitionFigureRows view={view} format={format} />
          </dl>
          <div className="space-y-1.5">
            <Label htmlFor={`${ids}-reason`}>{t("PreSystemUndoReason")}</Label>
            <Textarea id={`${ids}-reason`} dir="auto" value={reason} maxLength={PRE_SYSTEM_REASON_MAX} disabled={busy} aria-invalid={showReasonError}
              aria-describedby={showReasonError ? `${reasonHintId} ${reasonErrorId}` : reasonHintId}
              onChange={(event) => setReason(event.target.value)} />
            <p id={reasonHintId} className="text-xs text-muted-foreground">{t("PreSystemUndoReasonHint")}</p>
            {showReasonError && <p id={reasonErrorId} role="alert" className="text-xs text-destructive">{t("PreSystemReasonRequired")}</p>}
          </div>
          {refusal && <p role="alert" className={REFUSAL_CLASS}>{refusal}</p>}
        </div>

        <DialogFooter className="gap-2">
          <DialogFooterActions cancelLabel={t("Cancel")} confirmLabel={t("PreSystemUndoAction")} onCancel={onClose}
            onConfirm={() => void submit()} submitting={busy} />
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

"use client";

import { useState } from "react";
import { useMutation } from "convex/react";
import { Loader2 } from "lucide-react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { useLanguage } from "@/components/providers/LanguageProvider";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { toast } from "@/components/ui/sonner";
import { getCodedErrorMessage } from "@/lib/errors";
import { Figure } from "../prepaidReclassification/reclassShared";
import { reviewedFigures, storedFigures } from "./preSystemEntry";
import {
  NOTICE_CLASS, REFUSAL_CLASS, RecognitionFigureRows, preSystemCodeMessage, requesterLabel, type MinorFormatter, type PreSystemView,
} from "./preSystemShared";

export type DecisionKind = "recognition" | "undo";

const WORDS = {
  recognition: {
    title: "PreSystemReviewTitle", approve: "PreSystemApprove", dismiss: "PreSystemDismiss",
    approved: "PreSystemApproved", dismissed: "PreSystemDismissed", waiting: "PreSystemWaitingSecondPerson",
  },
  undo: {
    title: "PreSystemUndoReviewTitle", approve: "PreSystemUndoApprove", dismiss: "PreSystemUndoDismiss",
    approved: "PreSystemUndone", dismissed: "PreSystemUndoDismissed", waiting: "PreSystemUndoWaitingSecondPerson",
  },
} as const;

/**
 * SCRUM-997: the second person's decision on a pending recognition or a pending undo. Everything shown is the stored
 * request, whichever figures it holds. Approve sends exactly the figures and window shown here; the backend compares them
 * with the stored request and refuses (`PRE_SYSTEM_FIGURES_CHANGED`) when any differ, so nothing posts on figures nobody
 * saw. The person who asked is told a different person must approve and may only dismiss; the backend refuses them
 * anyway. A row whose figures this screen cannot send back (see preSystemEntry.ts) offers no approval, only dismiss.
 */
export function PreSystemDecisionDialog({ orgId, kind, view, format, onClose }: Readonly<{
  orgId: Id<"organizations">;
  kind: DecisionKind;
  view: PreSystemView;
  format: MinorFormatter;
  onClose: () => void;
}>) {
  const { t } = useLanguage();
  const words = WORDS[kind];
  const approveRecognition = useMutation(api.openingPreSystemRecognition.approveRecognition);
  const dismissRecognition = useMutation(api.openingPreSystemRecognition.dismissRecognition);
  const approveUndo = useMutation(api.openingPreSystemUndo.approveUndo);
  const dismissUndo = useMutation(api.openingPreSystemUndo.dismissUndo);
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);
  const requestedByMe = kind === "recognition" ? view.requestedByMe : view.undoRequestedByMe;
  const figures = reviewedFigures(view);
  const netOnly = storedFigures(view).kind === "net";
  const canApprove = !requestedByMe && figures !== null;

  async function decide(approve: boolean) {
    if (busy || (approve && !canApprove)) return;
    setBusy(true);
    setRefusal(null);
    const target = { orgId, recognitionId: view.recognitionId };
    try {
      if (!approve) {
        await (kind === "recognition" ? dismissRecognition(target) : dismissUndo(target));
      } else if (figures) {
        // Exactly the stored figures and window on screen, spelled out (narrowed locals, no spreads) so the
        // contract-skew checker can read each key's value type.
        const { expectedSalesMinor, expectedCostMinor } = figures;
        const reviewed = {
          orgId, recognitionId: view.recognitionId, expectedSalesMinor, expectedCostMinor,
          expectedWindowStart: view.windowStart, expectedWindowEnd: view.windowEnd,
        };
        await (kind === "recognition" ? approveRecognition(reviewed) : approveUndo(reviewed));
      }
      toast.success(t(approve ? words.approved : words.dismissed));
      onClose();
    } catch (error) {
      // A coded refusal in the user's language; anything else is the generic refusal, never the raw error.
      setRefusal(getCodedErrorMessage(error, t) ?? preSystemCodeMessage(null, t));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open onOpenChange={(open) => { if (!open && !busy) onClose(); }}>
      <DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{t(words.title)}</DialogTitle>
          <DialogDescription>{t("PreSystemTitle")}</DialogDescription>
        </DialogHeader>

        <div className="space-y-4 text-sm">
          {requestedByMe && <p className={NOTICE_CLASS}>{t(words.waiting)}</p>}

          <dl className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-1.5">
            <Figure label={t("PreSystemRequestedBy")} value={requesterLabel(view.requestedByMe, t)} />
            {kind === "undo" && <Figure label={t("PreSystemUndoRequestedBy")} value={requesterLabel(view.undoRequestedByMe, t)} />}
            <RecognitionFigureRows view={view} format={format} />
          </dl>

          <ReasonBlock label={t("PreSystemReason")} text={view.reason} />
          {kind === "undo" && <ReasonBlock label={t("PreSystemUndoReason")} text={view.undoReason} />}

          {netOnly && <p className="text-xs text-muted-foreground">{t("PreSystemNetNoGross")}</p>}
          {!requestedByMe && figures === null && <p className={NOTICE_CLASS}>{t("PreSystemApproveNotReady")}</p>}
          {figures !== null && <p className="text-xs text-muted-foreground">{t("PreSystemApproveNote")}</p>}
          {refusal && <p role="alert" className={REFUSAL_CLASS}>{refusal}</p>}
        </div>

        <DialogFooter className="gap-2">
          <Button type="button" variant="outline" disabled={busy} onClick={() => void decide(false)}>{t(words.dismiss)}</Button>
          {canApprove && (
            <Button type="button" className="gap-2" disabled={busy} onClick={() => void decide(true)}>
              {busy && <Loader2 className="h-4 w-4 animate-spin" aria-hidden />}
              {t(words.approve)}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function ReasonBlock({ label, text }: Readonly<{ label: string; text: string | null | undefined }>) {
  if (!text) return null;
  return (
    <div className="space-y-1">
      <p className="text-muted-foreground">{label}</p>
      <p className="whitespace-pre-wrap break-words text-foreground"><bdi>{text}</bdi></p>
    </div>
  );
}

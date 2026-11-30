"use client";

import { useState } from "react";
import type { Id } from "@/convex/_generated/dataModel";
import { useLanguage } from "@/components/providers/LanguageProvider";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Figure } from "../prepaidReclassification/reclassShared";
import { PreSystemDecisionDialog, type DecisionKind } from "./PreSystemDecisionDialog";
import { PreSystemUndoRequestDialog } from "./PreSystemUndoRequestDialog";
import { NOTICE_CLASS, RecognitionFigureRows, requesterLabel, usePreSystemDate, type MinorFormatter, type PreSystemView } from "./preSystemShared";

const BADGE_CLASS: Record<PreSystemView["status"], string> = {
  PENDING: "border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-300",
  APPROVED: "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300",
  UNDO_PENDING: "border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-300",
  UNDONE: "text-muted-foreground",
  DISMISSED: "text-muted-foreground",
};

export function PreSystemStatusBadge({ status }: Readonly<{ status: PreSystemView["status"] }>) {
  const { t } = useLanguage();
  return <Badge variant="outline" className={`font-medium ${BADGE_CLASS[status] ?? ""}`}>{t(`PreSystemStatus_${status}`)}</Badge>;
}

/** A journal id is shown as text, isolated left-to-right, the way the precedent shows its journal number. */
function JournalRef({ id }: Readonly<{ id: Id<"journalEntries"> | null | undefined }>) {
  return <span dir="ltr" className="break-all font-mono text-xs">{id ? String(id) : "—"}</span>;
}

/**
 * The pending request: the stored figures and window, who asked, the reason. The requester is told it waits for a
 * second person; anyone with finance management may open the decision (the requester only to dismiss it).
 */
export function PendingRecognition({ orgId, view, format, canManage }: Readonly<{
  orgId: Id<"organizations">;
  view: PreSystemView;
  format: MinorFormatter;
  canManage: boolean;
}>) {
  const { t } = useLanguage();
  const [open, setOpen] = useState(false);
  return (
    <article className="space-y-3 rounded-md border border-border p-3">
      <PreSystemStatusBadge status={view.status} />
      <dl className="grid max-w-md grid-cols-[1fr_auto] gap-x-4 gap-y-1 text-sm">
        <Figure label={t("PreSystemRequestedBy")} value={requesterLabel(view.requestedByMe, t)} />
        <RecognitionFigureRows view={view} format={format} />
      </dl>
      {view.requestedByMe && <p className={`text-sm ${NOTICE_CLASS}`}>{t("PreSystemWaitingSecondPerson")}</p>}
      {canManage && (
        <Button type="button" size="sm" variant="outline" onClick={() => setOpen(true)}>{t("PreSystemReview")}</Button>
      )}
      {open && <PreSystemDecisionDialog orgId={orgId} kind="recognition" view={view} format={format} onClose={() => setOpen(false)} />}
    </article>
  );
}

/** A posted, undo-pending or undone recognition: its figures, journal date and journal ids, and the undo actions. */
export function RecognisedItem({ orgId, view, format, canManage }: Readonly<{
  orgId: Id<"organizations">;
  view: PreSystemView;
  format: MinorFormatter;
  canManage: boolean;
}>) {
  const { t } = useLanguage();
  const formatDate = usePreSystemDate();
  const [dialog, setDialog] = useState<DecisionKind | "requestUndo" | null>(null);
  const undoPending = view.status === "UNDO_PENDING";
  return (
    <li className="space-y-3 rounded-md border border-border p-3">
      <PreSystemStatusBadge status={view.status} />
      <dl className="grid max-w-md grid-cols-[1fr_auto] gap-x-4 gap-y-1 text-sm">
        <RecognitionFigureRows view={view} format={format} />
        {/* Approval and undo both post at the opening date, which the stored window ends on. */}
        <Figure label={t("PreSystemJournalDate")} value={formatDate(view.windowEnd)} />
        <Figure label={t("PreSystemJournal")} value={<JournalRef id={view.journalEntryId} />} />
        {view.status === "UNDONE" && <Figure label={t("PreSystemUndoJournal")} value={<JournalRef id={view.undoJournalEntryId} />} />}
        {undoPending && <Figure label={t("PreSystemUndoRequestedBy")} value={requesterLabel(view.undoRequestedByMe, t)} />}
      </dl>
      {undoPending && view.undoReason && (
        <div className="space-y-1 text-sm">
          <p className="text-muted-foreground">{t("PreSystemUndoReason")}</p>
          <p className="whitespace-pre-wrap break-words"><bdi>{view.undoReason}</bdi></p>
        </div>
      )}
      {undoPending && view.undoRequestedByMe && <p className={`text-sm ${NOTICE_CLASS}`}>{t("PreSystemUndoWaitingSecondPerson")}</p>}
      {canManage && view.status === "APPROVED" && (
        <Button type="button" size="sm" variant="outline" onClick={() => setDialog("requestUndo")}>{t("PreSystemUndoAction")}</Button>
      )}
      {canManage && undoPending && (
        <Button type="button" size="sm" variant="outline" onClick={() => setDialog("undo")}>{t("PreSystemReviewUndo")}</Button>
      )}
      {dialog === "requestUndo" && <PreSystemUndoRequestDialog orgId={orgId} view={view} format={format} onClose={() => setDialog(null)} />}
      {dialog === "undo" && <PreSystemDecisionDialog orgId={orgId} kind="undo" view={view} format={format} onClose={() => setDialog(null)} />}
    </li>
  );
}

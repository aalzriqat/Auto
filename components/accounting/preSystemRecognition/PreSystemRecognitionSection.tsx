"use client";

import { useState } from "react";
import { useQuery } from "convex/react";
import { CalendarClock, Info, Loader2 } from "lucide-react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { useLanguage } from "@/components/providers/LanguageProvider";
import { Button } from "@/components/ui/button";
import { usePreSystemRecognitionAccess } from "@/hooks/usePreSystemRecognitionAccess";
import { MoneySurfaceErrorBoundary } from "../MoneySurfaceErrorBoundary";
import { Figure, useMinorFormatter } from "../prepaidReclassification/reclassShared";
import { PendingRecognition, RecognisedItem } from "./PreSystemRecognitionItems";
import { PreSystemRequestDialog } from "./PreSystemRequestDialog";
import { formatOrDash, preSystemCodeMessage, usePreSystemDate, type MinorFormatter, type PreSystemPreview, type PreSystemStatusResult } from "./preSystemShared";

/**
 * SCRUM-997 part C: recognising the sales and cost of sales of the opening month's days before the system started.
 * Mounted beneath the opening entry in Accounting settings. A failed read (for example before the backend is deployed)
 * degrades to one line instead of taking the settings page down; the raw error is logged, never shown.
 */
export function PreSystemRecognitionSection({ orgId }: Readonly<{ orgId: Id<"organizations"> }>) {
  const { t } = useLanguage();
  return (
    <MoneySurfaceErrorBoundary key={orgId}
      fallback={<p className="rounded-lg border border-border bg-card p-4 text-sm text-muted-foreground">{t("PreSystemUnavailable")}</p>}>
      <PreSystemRecognitionPanel orgId={orgId} />
    </MoneySurfaceErrorBoundary>
  );
}

/**
 * The backend status decides what is shown: the pending request, the posted / undo-pending / undone recognitions, or
 * nothing yet; plus the opening's ceiling from the preview. Without view finance and view cost price nothing is asked:
 * the backend would only refuse. Without finance management the status is shown read-only.
 */
function PreSystemRecognitionPanel({ orgId }: Readonly<{ orgId: Id<"organizations"> }>) {
  const { t } = useLanguage();
  const { canRead, canManage, loading } = usePreSystemRecognitionAccess();
  const args = canRead ? { orgId } : "skip";
  const status = useQuery(api.openingPreSystemRecognition.recognitionStatus, args);
  const preview = useQuery(api.openingPreSystemRecognition.previewRecognition, args);
  // The organisation's currency, the one the opening entry and these figures are entered in.
  const opening = useQuery(api.accountingCutover.openingBalanceStatus, args);

  if (loading || !canRead) return null;
  return (
    <section aria-labelledby="pre-system-title" className="rounded-lg border border-border bg-card p-4">
      <div className="flex items-start gap-3">
        <CalendarClock aria-hidden className="mt-0.5 h-5 w-5 shrink-0 text-muted-foreground/60" />
        <div className="min-w-0 flex-1 space-y-3">
          <div>
            <h3 id="pre-system-title" className="text-sm font-semibold text-foreground">{t("PreSystemTitle")}</h3>
            <p className="text-sm text-muted-foreground">{t("PreSystemHelp")}</p>
          </div>
          <p className="flex items-start gap-2 rounded-md border border-border bg-muted/30 px-3 py-2 text-xs text-muted-foreground">
            <Info aria-hidden className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span>{t("PreSystemReportsNote")}</span>
          </p>
          {status === undefined || preview === undefined || opening === undefined ? (
            <output className="flex items-center gap-2 text-sm text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden />{t("PreSystemLoading")}
            </output>
          ) : (
            <PanelBody orgId={orgId} currency={opening?.currency || "JOD"} status={status} preview={preview} canManage={canManage} />
          )}
        </div>
      </div>
    </section>
  );
}

function PanelBody({ orgId, currency, status, preview, canManage }: Readonly<{
  orgId: Id<"organizations">;
  currency: string;
  status: PreSystemStatusResult;
  preview: PreSystemPreview;
  canManage: boolean;
}>) {
  const { t } = useLanguage();
  const format = useMinorFormatter(currency);
  const [requesting, setRequesting] = useState(false);
  const pending = status?.pending ?? null;
  const recognised = status?.recognised ?? [];
  // A pending request is itself the reason a new one is blocked; it is shown instead of that refusal.
  const blocked = !preview?.available && !(pending && preview?.blockedReason === "PRE_SYSTEM_PENDING");

  return (
    <div className="space-y-4">
      <CeilingFigures preview={preview} format={format} />
      {blocked && <p className="text-sm text-muted-foreground">{preSystemCodeMessage(preview?.blockedReason, t)}</p>}

      {/* Keyed by the request, so an open review never rebinds to a newer request: React keeps a component's state at the
          same position unless its key changes (https://react.dev/learn/preserving-and-resetting-state). */}
      {pending && (
        <PendingRecognition key={String(pending.recognitionId)} orgId={orgId} view={pending} format={format} canManage={canManage} />
      )}
      {!pending && recognised.length === 0 && <p className="text-sm text-muted-foreground">{t("PreSystemNoRequest")}</p>}
      {canManage && !pending && preview?.available && (
        <Button type="button" size="sm" onClick={() => setRequesting(true)}>{t("PreSystemRequestAction")}</Button>
      )}

      {recognised.length > 0 && (
        <div className="space-y-2">
          <h4 className="text-sm font-medium text-foreground">{t("PreSystemRecognisedTitle")}</h4>
          <ul className="space-y-2">
            {recognised.map((view) => (
              // The state is part of the key: an undo request, review or dismissal changes it and closes any open dialog.
              <RecognisedItem key={`${String(view.recognitionId)}:${view.status}`} orgId={orgId} view={view} format={format} canManage={canManage} />
            ))}
          </ul>
        </div>
      )}

      {!canManage && <p className="text-xs text-muted-foreground">{t("PreSystemManageNeeded")}</p>}
      {requesting && (
        <PreSystemRequestDialog orgId={orgId} currency={currency} preview={preview} format={format} onClose={() => setRequesting(false)} />
      )}
    </div>
  );
}

/** The opening's own figures and the ceiling, all from the preview; hidden when there is no current opening. */
function CeilingFigures({ preview, format }: Readonly<{ preview: PreSystemPreview; format: MinorFormatter }>) {
  const { t } = useLanguage();
  const formatDate = usePreSystemDate();
  if (typeof preview?.openingDate !== "number") return null;
  return (
    <dl className="grid max-w-md grid-cols-[1fr_auto] gap-x-4 gap-y-1 text-sm">
      <Figure label={t("PreSystemOpeningDate")} value={formatDate(preview.openingDate)} />
      <Figure label={t("PreSystemOpeningProfit")} value={formatOrDash(format, preview.openingNetRetainedMinor)} />
      <Figure label={t("PreSystemRecognisedMargin")} value={formatOrDash(format, preview.recognisedMarginMinor)} />
      <Figure label={t("PreSystemCeilingRemaining")} value={formatOrDash(format, preview.remainingCeilingMinor)} />
    </dl>
  );
}

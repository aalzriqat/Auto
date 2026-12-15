"use client";

import { useState } from "react";
import { useMutation, useQuery } from "convex/react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { useOrg } from "@/components/providers/OrgProvider";
import { useLanguage } from "@/components/providers/LanguageProvider";
import { toast } from "@/components/ui/sonner";
import { CheckCircle2, Loader2, Undo2, XCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { msToDateInput } from "@/lib/dateInput";
import { getLocalizedErrorMessage } from "@/lib/errors";

/**
 * Reversal requests of posted manual journals waiting for a decision (SCRUM-1057 D4/D8).
 * The list is listPendingManualJournalReversals; approve and dismiss are the existing doors. The requester cannot
 * approve their own request (D7, hardcoded server-side too); anyone authorised may dismiss, and the journal stays posted.
 */
export function ManualJournalReversals({ currentUserId }: { currentUserId: string | undefined }) {
  const { activeOrgId } = useOrg();
  const { t } = useLanguage();
  const [actingOn, setActingOn] = useState<{ id: Id<"manualJournalReversalRequests">; action: "approve" | "dismiss" } | null>(null);

  const requests = useQuery(
    api.manualJournalReversal.listPendingManualJournalReversals,
    activeOrgId ? { orgId: activeOrgId } : "skip"
  );
  const approve = useMutation(api.manualJournalReversal.approveManualJournalReversal);
  const dismiss = useMutation(api.manualJournalReversal.dismissManualJournalReversal);

  async function decide(requestId: Id<"manualJournalReversalRequests">, action: "approve" | "dismiss") {
    if (!activeOrgId) return;
    setActingOn({ id: requestId, action });
    try {
      if (action === "approve") {
        await approve({ orgId: activeOrgId, requestId });
        toast.success(t("ManualJournalReversalApproved"));
      } else {
        await dismiss({ orgId: activeOrgId, requestId });
        toast.success(t("ManualJournalReversalDismissed"));
      }
    } catch (error) {
      toast.error(getLocalizedErrorMessage(error, t as (key: string) => string));
    } finally {
      setActingOn(null);
    }
  }

  let body;
  if (requests === undefined) {
    body = (
      <div className="flex justify-center p-8" data-testid="manual-journal-reversals-loading">
        <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" aria-label={t("Loading")} />
      </div>
    );
  } else if (requests.length === 0) {
    body = (
      <div className="flex flex-col items-center justify-center p-8 text-center border rounded-xl border-dashed bg-muted/20">
        <Undo2 className="h-8 w-8 text-muted-foreground/60 mb-3 opacity-50" aria-hidden="true" />
        <p className="text-muted-foreground">{t("NoPendingManualJournalReversals")}</p>
      </div>
    );
  } else {
    body = (
      <div className="grid gap-4 md:grid-cols-2">
        {requests.map((request) => {
          const own = !!currentUserId && request.requestedBy === currentUserId;
          const busy = actingOn?.id === request.requestId;
          return (
            <Card key={request.requestId} data-testid="manual-journal-reversal-card" className="relative overflow-hidden">
              <div className="absolute top-0 start-0 w-1 h-full bg-orange-500" />
              <CardHeader className="pb-3">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <CardTitle className="text-base">
                      {t("ManualJournalReversalOf")} <bdi dir="ltr">{request.journalNumber}</bdi>
                    </CardTitle>
                    <CardDescription className="break-words">
                      <bdi dir="auto">{request.journalMemo}</bdi>
                    </CardDescription>
                  </div>
                  <Badge variant="outline" className="shrink-0 border-orange-500/20 bg-orange-500/10 text-orange-700 dark:border-orange-800 dark:bg-orange-950/40 dark:text-orange-300">
                    {t("Pending")}
                  </Badge>
                </div>
              </CardHeader>
              <CardContent className="space-y-1 text-sm">
                <p>
                  <span className="text-muted-foreground">{t("AccountingDate")}: </span>
                  <bdi dir="ltr">{msToDateInput(request.accountingDate)}</bdi>
                </p>
                <p>
                  <span className="text-muted-foreground">{t("ManualJournalReversalDate")}: </span>
                  <bdi dir="ltr">{msToDateInput(request.reversalDate)}</bdi>
                </p>
                <p className="break-words">
                  <span className="text-muted-foreground">{t("Reason")}: </span>
                  <bdi dir="auto">{request.reason}</bdi>
                </p>
                <p>
                  <span className="text-muted-foreground">{t("ManualJournalReversalRequestedBy")}: </span>
                  <bdi dir="auto">{request.requesterName}</bdi>
                </p>
                {own && <p className="pt-2 text-xs text-amber-600 dark:text-amber-400">{t("ManualJournalReversalOwnNotice")}</p>}
                <div className="flex gap-2 w-full pt-4 mt-2 border-t">
                  <Button
                    variant="outline"
                    data-testid="dismiss-reversal-btn"
                    className="flex-1"
                    disabled={busy}
                    onClick={() => decide(request.requestId, "dismiss")}
                  >
                    {busy && actingOn?.action === "dismiss" ? (
                      <Loader2 className="w-4 h-4 animate-spin me-2" />
                    ) : (
                      <XCircle className="w-4 h-4 me-2" />
                    )}
                    {t("ManualJournalDismissReversal")}
                  </Button>
                  <Button
                    data-testid="approve-reversal-btn"
                    className="flex-1 bg-emerald-600 hover:bg-emerald-700 text-white"
                    disabled={own || busy || currentUserId === undefined}
                    onClick={() => decide(request.requestId, "approve")}
                  >
                    {busy && actingOn?.action === "approve" ? (
                      <Loader2 className="w-4 h-4 animate-spin me-2" />
                    ) : (
                      <CheckCircle2 className="w-4 h-4 me-2" />
                    )}
                    {t("Approve")}
                  </Button>
                </div>
              </CardContent>
            </Card>
          );
        })}
      </div>
    );
  }

  return (
    <section className="space-y-3" aria-labelledby="manual-journal-reversals-heading" data-testid="manual-journal-reversals-section">
      <div>
        <h2 id="manual-journal-reversals-heading" className="text-lg font-semibold text-foreground">
          {t("PendingManualJournalReversals")}
        </h2>
        <p className="text-sm text-muted-foreground">{t("PendingManualJournalReversalsDesc")}</p>
      </div>
      {body}
    </section>
  );
}

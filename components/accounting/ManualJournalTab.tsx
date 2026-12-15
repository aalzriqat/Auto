"use client";

import { useState } from "react";
import { useMutation, useQuery } from "convex/react";
import { api } from "@/convex/_generated/api";
import { Id } from "@/convex/_generated/dataModel";
import { useOrg } from "@/components/providers/OrgProvider";
import { useLanguage } from "@/components/providers/LanguageProvider";
import { toast } from "@/components/ui/sonner";
import { CheckCircle2, XCircle, Loader2, ScrollText } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Textarea } from "@/components/ui/textarea";
import { Table, TableBody, TableCell, TableRow } from "@/components/ui/table";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from "@/components/ui/dialog";
import { resolveJournalCurrency } from "./manualJournalCurrency";
import { formatMinorExact } from "./manualJournalAmount";
import { localizedAccountName } from "./journalEntryDisplay";
import { ManualJournalCreateDialog } from "./ManualJournalCreateDialog";
import { ManualJournalReversals } from "./ManualJournalReversals";
import { useManualJournalLookups } from "./useManualJournalLookups";
import { msToDateInput } from "@/lib/dateInput";
import { getLocalizedErrorMessage } from "@/lib/errors";

export function ManualJournalTab() {
  const { activeOrgId } = useOrg();
  const { t, locale, isRtl } = useLanguage();

  const [rejecting, setRejecting] = useState<{ id: Id<"manualJournalDrafts">; reason: string } | null>(null);
  const [actingOnId, setActingOnId] = useState<Id<"manualJournalDrafts"> | null>(null);

  const me = useQuery(api.users.getMe);
  const lookups = useManualJournalLookups(activeOrgId);
  const pending = useQuery(
    api.financialAudit.listPendingManualJournals,
    activeOrgId ? { orgId: activeOrgId } : "skip"
  );

  const approveDraft = useMutation(api.financialAudit.approveManualJournal);
  const rejectDraft = useMutation(api.financialAudit.rejectManualJournal);

  // Every account is named here (a draft may name one that was deactivated since), not only the ones the form offers.
  const accountsById = new Map(lookups.accounts.map((a) => [a._id as string, a]));
  const banksById = new Map(lookups.banks.map((b) => [b._id as string, b]));

  async function handleApprove(draftId: Id<"manualJournalDrafts">) {
    if (!activeOrgId) return;
    setActingOnId(draftId);
    try {
      await approveDraft({ orgId: activeOrgId, draftId });
      toast.success(t("ManualJournalApproved"));
    } catch (error) {
      toast.error(getLocalizedErrorMessage(error, t as (key: string) => string));
    } finally {
      setActingOnId(null);
    }
  }

  async function handleReject() {
    if (!activeOrgId || !rejecting) return;
    if (!rejecting.reason.trim()) {
      toast.error(t("RejectionReason"));
      return;
    }
    setActingOnId(rejecting.id);
    try {
      await rejectDraft({ orgId: activeOrgId, draftId: rejecting.id, rejectionReason: rejecting.reason });
      toast.success(t("ManualJournalRejected"));
      setRejecting(null);
    } catch (error) {
      toast.error(getLocalizedErrorMessage(error, t as (key: string) => string));
    } finally {
      setActingOnId(null);
    }
  }
  if (!activeOrgId) return null;

  let pendingSection;
  if (pending === undefined) {
    pendingSection = (
      <div className="flex justify-center p-8">
        <Loader2 className="h-8 w-8 animate-spin text-muted-foreground" />
      </div>
    );
  } else if (pending.length === 0) {
    pendingSection = (
      <div className="flex flex-col items-center justify-center p-12 text-center border rounded-xl border-dashed bg-muted/20">
        <ScrollText className="h-10 w-10 text-muted-foreground/60 mb-4 opacity-50" />
        <p className="text-muted-foreground">{t("NoPendingManualJournals")}</p>
      </div>
    );
  } else {
    pendingSection = (
      <div className="grid gap-4 md:grid-cols-2">
        {pending.map((draft) => {
          // Approve waits for users.getMe: while the current user is unknown nobody can be told apart from the creator.
          const isOwnDraft = me?._id === draft.createdBy;
          const meUnknown = me === undefined;
          // The amounts the card shows are what the approver approves: no approval while it cannot show them.
          const lookupsPending = lookups.accountsLoading || lookups.banksLoading || lookups.permissionsLoading || lookups.orgCurrencyLoading;
          // The draft's own currency, resolved as the server resolves it at approval; unresolvable (an account or bank
          // this screen cannot see, or a mix) shows no amount rather than a guessed one.
          const knownLines = draft.lines.every(
            (l) => accountsById.has(l.accountId as string) && (!l.bankAccountId || banksById.has(l.bankAccountId as string)),
          );
          const resolved = knownLines
            ? resolveJournalCurrency({
                lines: draft.lines.map((l) => ({
                  accountId: l.accountId as string,
                  bankAccountId: accountsById.get(l.accountId as string)?.systemKey === "BANK_ACCOUNT" ? (l.bankAccountId as string | undefined) : undefined,
                })),
                accountsById,
                banksById,
                // The organization's real currency or null while unknown: the card then shows no amount and cannot be approved.
                orgCurrency: lookups.orgCurrency,
              })
            : null;
          const draftMoney = (minor: number) =>
            resolved?.ok ? (
              <bdi dir="ltr">{formatMinorExact(minor, resolved.scale, resolved.currency, isRtl ? "ar" : "en-US")}</bdi>
            ) : null;
          const busy = actingOnId === draft._id;
          const hasDate = draft.accountingDate !== undefined;
          return (
            <Card
              key={draft._id}
              data-testid="manual-journal-draft-card"
              data-memo={draft.memo}
              className="relative overflow-hidden"
            >
              <div className="absolute top-0 left-0 w-1 h-full bg-yellow-500" />
              <CardHeader className="pb-3">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <CardTitle className="text-base">{draft.memo}</CardTitle>
                    <CardDescription>
                      {t("SubmittedBy")}: {draft.creatorName}
                    </CardDescription>
                    <div className="mt-1 flex items-center gap-2">
                      <span className="text-xs text-muted-foreground">
                        {t("AccountingDate")}:{" "}
                        {hasDate ? (
                          <span className="font-medium text-foreground">
                            {msToDateInput(draft.accountingDate!)}
                          </span>
                        ) : (
                          <span className="text-rose-600 font-medium">
                            {t("MissingAccountingDate")}
                          </span>
                        )}
                      </span>
                    </div>
                  </div>
                  <Badge variant="outline" className="shrink-0 border-yellow-500/20 bg-yellow-500/10 text-yellow-700 dark:border-yellow-800 dark:bg-yellow-950/40 dark:text-yellow-300">
                    {t("Pending")}
                  </Badge>
                </div>
              </CardHeader>
              <CardContent>
                <Table>
                  <TableBody>
                    {draft.lines.map((line) => (
                      <TableRow key={`${line.accountId}-${line.debitMinor}-${line.creditMinor}-${line.description ?? ""}`}>
                        <TableCell className="py-1.5 text-sm">
                          {(() => {
                            const account = accountsById.get(line.accountId as string);
                            const bank = line.bankAccountId ? banksById.get(line.bankAccountId as string) : undefined;
                            return (
                              <>
                                <bdi dir="auto">{account ? localizedAccountName(account, locale) : line.accountId}</bdi>
                                {bank ? (
                                  <span className="block text-xs text-muted-foreground">
                                    {t("ManualJournalBankOnDraft")}: <bdi dir="auto">{bank.name}</bdi>
                                  </span>
                                ) : null}
                              </>
                            );
                          })()}
                        </TableCell>
                        <TableCell className="py-1.5 text-sm text-end">
                          {line.debitMinor > 0 ? draftMoney(line.debitMinor) : ""}
                        </TableCell>
                        <TableCell className="py-1.5 text-sm text-end">
                          {line.creditMinor > 0 ? draftMoney(line.creditMinor) : ""}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>

                {!resolved?.ok && (

                  <p

                    data-testid="manual-journal-draft-approve-blocked"

                    role="status"

                    className="mt-3 text-xs text-amber-600 dark:text-amber-400"

                  >

                    {lookupsPending ? t("ManualJournalDraftLookupLoading") : t("ManualJournalDraftCurrencyUnresolved")}

                  </p>

                )}
                {isOwnDraft && (
                  <p className="mt-3 text-xs text-amber-600 dark:text-amber-400">{t("SegregationOfDutiesNotice")}</p>
                )}

                {!hasDate && (
                  <p className="mt-3 text-xs text-rose-600 dark:text-rose-400 font-medium">
                    {t("LegacyDraftNoDate")}
                  </p>
                )}

                <div className="flex gap-2 w-full pt-4 mt-2 border-t">
                  <Button
                    variant="outline"
                    data-testid="reject-draft-btn"
                    className="flex-1 border-red-200 bg-red-50 text-red-600 hover:bg-red-100 hover:text-red-600 dark:border-red-800 dark:bg-red-950/40 dark:text-red-400 dark:hover:bg-red-950/60 dark:hover:text-red-300"
                    disabled={isOwnDraft || busy}
                    onClick={() => setRejecting({ id: draft._id, reason: "" })}
                  >
                    <XCircle className="w-4 h-4 me-2" />
                    {t("Reject")}
                  </Button>
                  <Button
                    data-testid="approve-draft-btn"
                    className="flex-1 bg-emerald-600 hover:bg-emerald-700 text-white"
                    disabled={isOwnDraft || meUnknown || busy || !hasDate || !resolved?.ok}
                    onClick={() => handleApprove(draft._id)}
                  >
                    {busy ? (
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
    <div className="p-6 space-y-6">
      <div className="flex items-center justify-between gap-4 flex-wrap">
        <div>
          <h2 className="text-lg font-semibold text-foreground">{t("PendingManualJournals")}</h2>
          <p className="text-sm text-muted-foreground">{t("ManualJournalDesc")}</p>
        </div>
        <ManualJournalCreateDialog />
      </div>

      {pendingSection}

      <ManualJournalReversals currentUserId={me?._id} />

      <Dialog open={!!rejecting} onOpenChange={(open) => !open && setRejecting(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("Reject")}</DialogTitle>
            <DialogDescription>{t("RejectionReason")}</DialogDescription>
          </DialogHeader>
          <Textarea
            value={rejecting?.reason ?? ""}
            onChange={(e) => setRejecting((r) => (r ? { ...r, reason: e.target.value } : r))}
            placeholder={t("RejectionReasonPlaceholder")}
          />
          <DialogFooter>
            <Button variant="outline" onClick={() => setRejecting(null)}>
              {t("Cancel")}
            </Button>
            <Button variant="destructive" onClick={handleReject} disabled={actingOnId === rejecting?.id}>
              {t("Reject")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

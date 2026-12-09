"use client";

import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Loader2, Scale } from "lucide-react";
import { Button } from "@/components/ui/button";
import { toast } from "@/components/ui/sonner";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import type { PendingForwardSetOff, SetOffOffer } from "./forwardSetOffFigures";

/**
 * SCRUM-1068 (ADR 2026-12-08, D2, D11, D13) - settling the payment owed to the finance company by SET-OFF.
 *
 * Presentational. Three states, each a server fact:
 *  - offer:    the payment is due and a set-off could settle it (request, with the figures F and G);
 *  - pending:  a request waits for a SECOND person (approve when the server says this viewer may; cancel);
 *  - on books: the payment was settled by set-off, no cash moved (D11: the screen says so).
 * The handlers return the refusal text to show, or null on success. The server stays the real block for every
 * action: a hidden button is a courtesy, never the only check.
 */
const MAX_TEXT_CHARS = 500;
const ACTION_SIZE = "h-11 w-full sm:h-9 sm:w-auto";

type DialogKind = "request" | "approve" | "cancel";
type Outcome = Promise<string | null>;

export type DealForwardSetOffPanelProps = Readonly<{
  offer: SetOffOffer | null;
  pending: Readonly<{ request: PendingForwardSetOff; purchaseMinor: number | null }> | null;
  onBooks: Readonly<{ setOffMinor: number; receiptDueMinor: number | null; receiptConfirmed: boolean }> | null;
  money: (minor: number) => string;
  formatMoment: (ms: number) => string;
  t: (key: string) => string;
  onRequest: (values: { adviceReference: string; reason: string }) => Outcome;
  onApprove: () => Outcome;
  onCancel: () => Outcome;
}>;

function Figure({ label, value, strong, testId }: Readonly<{ label: string; value: string; strong?: boolean; testId?: string }>) {
  return (
    <div className="flex items-baseline justify-between gap-3" data-testid={testId}>
      <dt className="min-w-0 text-muted-foreground">{label}</dt>
      <dd className={`shrink-0 tabular-nums ${strong ? "font-semibold" : "font-medium"}`}>
        <bdi dir="ltr">{value}</bdi>
      </dd>
    </div>
  );
}

function Strip({ tone, testId, children }: Readonly<{ tone: "neutral" | "pending"; testId: string; children: ReactNode }>) {
  const toneClass =
    tone === "pending"
      ? "border-amber-300 bg-amber-50 dark:border-amber-900/60 dark:bg-amber-950/30"
      : "bg-muted/30";
  return (
    <section
      className={`flex min-w-0 flex-wrap items-start justify-between gap-x-4 gap-y-3 rounded-md border px-3 py-2.5 ${toneClass}`}
      data-testid={testId}
    >
      {children}
    </section>
  );
}

export function DealForwardSetOffPanel({
  offer,
  pending,
  onBooks,
  money,
  formatMoment,
  t,
  onRequest,
  onApprove,
  onCancel,
}: DealForwardSetOffPanelProps) {
  const [dialog, setDialog] = useState<DialogKind | null>(null);
  const [advice, setAdvice] = useState("");
  const [reason, setReason] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // What an open dialog acts on. When the server stops serving it, or serves another request in its place, the
  // dialog, its refusal and the draft are dropped, so a later request never reopens a stale dialog by itself.
  // Adjusting state while rendering on a changed input: https://react.dev/learn/you-might-not-need-an-effect
  const subject = `${offer ? `offer:${offer.forwardDueMinor}:${offer.purchaseMinor}` : "-"}|${pending?.request.requestId ?? "-"}`;
  const [seenSubject, setSeenSubject] = useState(subject);
  if (seenSubject !== subject) {
    setSeenSubject(subject);
    setDialog(null);
    setError(null);
    setAdvice("");
    setReason("");
  }
  // The subject as last committed, read when an action settles: an outcome for a subject the server no longer
  // serves belongs to no open dialog, so it is not shown in the next one (SCRUM-1122). Written in a layout effect,
  // so it is current before any later event or settled promise can read it.
  const committedSubject = useRef(subject);
  useLayoutEffect(() => {
    committedSubject.current = subject;
  }, [subject]);

  if (!offer && !pending && !onBooks) return null;

  // Every dialog opens clean: a refusal left over from an earlier attempt never greets the next one.
  const openDialog = (kind: DialogKind) => {
    setError(null);
    setDialog(kind);
  };
  const close = () => {
    if (submitting) return;
    setDialog(null);
    setAdvice("");
    setReason("");
    setError(null);
  };
  const run = async (action: () => Outcome) => {
    const actedOn = subject;
    setSubmitting(true);
    setError(null);
    try {
      const refusal = await action();
      if (committedSubject.current !== actedOn) {
        // Its dialog is gone, but the refusal (already translated by its code) is still the operator's to read.
        if (refusal !== null) toast.error(refusal);
        return;
      }
      if (refusal === null) {
        setDialog(null);
        setAdvice("");
        setReason("");
      } else {
        setError(refusal);
      }
    } finally {
      setSubmitting(false);
    }
  };

  const request = pending?.request ?? null;
  const dialogOpen = (dialog === "request" && offer !== null) || ((dialog === "approve" || dialog === "cancel") && request !== null);
  const requestValid =
    advice.trim().length > 0 && advice.trim().length <= MAX_TEXT_CHARS &&
    reason.trim().length > 0 && reason.trim().length <= MAX_TEXT_CHARS;
  const pendingFigures = request ? (
    <dl className="space-y-1 text-sm">
      <Figure label={t("SetOffAmountLabel")} value={money(request.amountMinor)} strong testId="set-off-pending-amount" />
      {pending?.purchaseMinor !== null && pending?.purchaseMinor !== undefined && pending.purchaseMinor > request.amountMinor && (
        <Figure label={t("SetOffNetAfter")} value={money(pending.purchaseMinor - request.amountMinor)} />
      )}
    </dl>
  ) : null;
  const pendingFacts = request ? (
    <dl className="space-y-1 text-sm">
      <div className="flex flex-wrap gap-x-2">
        <dt className="text-muted-foreground">{t("SetOffRequestedBy")}:</dt>
        <dd><bdi>{request.requestedByName || t("SetOffRequesterUnknown")}</bdi></dd>
      </div>
      <div className="flex flex-wrap gap-x-2">
        <dt className="text-muted-foreground">{t("SetOffRequestedAt")}:</dt>
        <dd><bdi>{formatMoment(request.requestedAt)}</bdi></dd>
      </div>
      <div className="flex flex-wrap gap-x-2">
        <dt className="text-muted-foreground">{t("SetOffAdviceShort")}:</dt>
        <dd className="min-w-0 break-words"><bdi>{request.adviceReference}</bdi></dd>
      </div>
      <div className="flex flex-wrap gap-x-2">
        <dt className="text-muted-foreground">{t("SetOffReasonLabel")}:</dt>
        <dd className="min-w-0 break-words"><bdi>{request.reason}</bdi></dd>
      </div>
    </dl>
  ) : null;

  return (
    <>
      {offer && (
        <Strip tone="neutral" testId="deal-set-off-offer">
          <div className="flex min-w-0 items-start gap-2 text-sm">
            <Scale className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
            <div className="min-w-0">
              <p className="font-medium">{t("SetOffOfferTitle")}</p>
              <p className="text-muted-foreground">{t("SetOffOfferBody")}</p>
            </div>
          </div>
          <Button size="sm" variant="outline" className={ACTION_SIZE} data-testid="deal-set-off-request" onClick={() => openDialog("request")}>
            {t("SetOffRequestAction")}
          </Button>
        </Strip>
      )}

      {request && (
        <Strip tone="pending" testId="deal-set-off-pending">
          <div className="min-w-0 flex-1 space-y-2 text-amber-950 dark:text-amber-100">
            <p className="flex items-center gap-2 text-sm font-medium">
              <Scale className="h-4 w-4 shrink-0" aria-hidden />
              {t("SetOffPendingTitle")}
            </p>
            {pendingFigures}
            {pendingFacts}
            {!request.viewerMayApprove && (
              <p className="text-xs font-medium opacity-90" data-testid="deal-set-off-approver-note">
                {t(request.viewerIsRequester ? "SetOffOwnRequestNote" : "SetOffSupportSessionNote")}
              </p>
            )}
          </div>
          <div className="flex w-full flex-col gap-2 sm:w-auto sm:flex-row">
            {request.viewerMayApprove && (
              <Button size="sm" className={ACTION_SIZE} data-testid="deal-set-off-approve" onClick={() => openDialog("approve")}>
                {t("SetOffApproveAction")}
              </Button>
            )}
            <Button size="sm" variant="outline" className={ACTION_SIZE} data-testid="deal-set-off-cancel" onClick={() => openDialog("cancel")}>
              {t("SetOffCancelAction")}
            </Button>
          </div>
        </Strip>
      )}

      {onBooks && (
        <Strip tone="neutral" testId="deal-set-off-on-books">
          <div className="min-w-0 flex-1 space-y-2">
            <p className="flex items-center gap-2 text-sm font-medium">
              <Scale className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
              {t("SetOffOnBooksTitle")}
            </p>
            <dl className="space-y-1 text-sm">
              <Figure label={t("SetOffOnBooksAmount")} value={money(onBooks.setOffMinor)} testId="set-off-on-books-amount" />
              {/* After the receipt the same served figure is what the company paid, never "still due" (B1). */}
              {onBooks.receiptDueMinor !== null &&
                (onBooks.receiptConfirmed ? (
                  <Figure label={t("SetOffOnBooksReceived")} value={money(onBooks.receiptDueMinor)} strong testId="set-off-on-books-received" />
                ) : (
                  <Figure label={t("SetOffOnBooksDue")} value={money(onBooks.receiptDueMinor)} strong testId="set-off-on-books-due" />
                ))}
            </dl>
          </div>
        </Strip>
      )}

      {/* Open only while what it acts on is still served: an approval elsewhere withdraws the request under it. */}
      <Dialog open={dialogOpen} onOpenChange={(next) => !next && close()}>
        <DialogContent
          className="max-w-md"
          onEscapeKeyDown={(event) => submitting && event.preventDefault()}
          onInteractOutside={(event) => submitting && event.preventDefault()}
        >
          {dialog === "request" && offer && (
            <>
              <DialogHeader>
                <DialogTitle>{t("SetOffRequestTitle")}</DialogTitle>
                <DialogDescription>{t("SetOffRequestDesc")}</DialogDescription>
              </DialogHeader>
              <dl className="space-y-1 rounded-md border bg-muted/50 p-3 text-sm" data-testid="set-off-request-figures">
                <Figure label={t("SetOffOwedByCompany")} value={money(offer.purchaseMinor)} testId="set-off-request-purchase" />
                <Figure label={t("SetOffOwedToCompany")} value={`− ${money(offer.forwardDueMinor)}`} testId="set-off-request-forward" />
                <div className="border-t pt-1">
                  <Figure label={t("SetOffNetAfter")} value={money(offer.receiptAfterMinor)} strong testId="set-off-request-net" />
                </div>
              </dl>
              <form
                id="set-off-request-form"
                className="space-y-3"
                onSubmit={(event) => {
                  event.preventDefault();
                  if (!requestValid || submitting) return;
                  void run(() => onRequest({ adviceReference: advice.trim(), reason: reason.trim() }));
                }}
              >
                <div className="space-y-1.5">
                  <Label htmlFor="set-off-advice">{t("SetOffAdviceLabel")}</Label>
                  <Input
                    id="set-off-advice"
                    required
                    maxLength={MAX_TEXT_CHARS}
                    autoComplete="off"
                    className="h-11 sm:h-9"
                    aria-describedby="set-off-advice-help"
                    value={advice}
                    disabled={submitting}
                    onChange={(event) => setAdvice(event.target.value)}
                  />
                  <p id="set-off-advice-help" className="text-xs text-muted-foreground">{t("SetOffAdviceHelp")}</p>
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="set-off-reason">{t("SetOffReasonLabel")}</Label>
                  <Textarea
                    id="set-off-reason"
                    rows={3}
                    required
                    maxLength={MAX_TEXT_CHARS}
                    value={reason}
                    disabled={submitting}
                    onChange={(event) => setReason(event.target.value)}
                  />
                </div>
              </form>
            </>
          )}
          {dialog === "approve" && request && (
            <>
              <DialogHeader>
                <DialogTitle>{t("SetOffApproveTitle")}</DialogTitle>
                <DialogDescription>{t("SetOffApproveDesc")}</DialogDescription>
              </DialogHeader>
              <div className="space-y-3 rounded-md border bg-muted/50 p-3">
                {pendingFigures}
                {pendingFacts}
              </div>
            </>
          )}
          {dialog === "cancel" && request && (
            <DialogHeader>
              <DialogTitle>{t("SetOffCancelTitle")}</DialogTitle>
              <DialogDescription>{t("SetOffCancelDesc")}</DialogDescription>
            </DialogHeader>
          )}
          {error && (
            <p role="alert" className="text-sm font-medium text-destructive" data-testid="deal-set-off-error">
              {error}
            </p>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" className="h-11 sm:h-9" disabled={submitting} onClick={close}>
              {t(dialog === "cancel" ? "SetOffKeepRequest" : "Cancel")}
            </Button>
            {dialog === "request" && (
              <Button type="submit" form="set-off-request-form" className="h-11 sm:h-9" disabled={submitting || !requestValid} data-testid="deal-set-off-request-confirm">
                {submitting && <Loader2 className="me-2 h-4 w-4 animate-spin" aria-hidden />}
                {t("SetOffRequestConfirm")}
              </Button>
            )}
            {dialog === "approve" && (
              <Button type="button" className="h-11 sm:h-9" disabled={submitting} data-testid="deal-set-off-approve-confirm" onClick={() => void run(onApprove)}>
                {submitting && <Loader2 className="me-2 h-4 w-4 animate-spin" aria-hidden />}
                {t("SetOffApproveConfirm")}
              </Button>
            )}
            {dialog === "cancel" && (
              <Button type="button" variant="destructive" className="h-11 sm:h-9" disabled={submitting} data-testid="deal-set-off-cancel-confirm" onClick={() => void run(onCancel)}>
                {submitting && <Loader2 className="me-2 h-4 w-4 animate-spin" aria-hidden />}
                {t("SetOffCancelConfirm")}
              </Button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

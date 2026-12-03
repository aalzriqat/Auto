"use client";

import { useId, useState } from "react";
import { useMutation } from "convex/react";
import { Loader2 } from "lucide-react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { useLanguage } from "@/components/providers/LanguageProvider";
import { useCommandIdentity } from "@/hooks/useCommandIdentity";
import { getCodedErrorMessage, isConvexError } from "@/lib/errors";
import type { TranslationKey } from "@/lib/i18n/dictionaries";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { CashBalanceFact, CashBalanceTerms, useCashBalanceFormat } from "./CashBalanceTerms";
import {
  CASH_BALANCE_REASON_MAX,
  type CashBalanceApplicationView,
  type CashBalanceApprovalRowView,
} from "./cashBalanceApprovalView";

type Scope = "request" | "cancel";

/** The server's own reason rule (cleanReason): trimmed, non-empty, at most 500 characters. */
function cleanReason(text: string): string | null {
  const trimmed = text.trim();
  return trimmed.length > 0 && trimmed.length <= CASH_BALANCE_REASON_MAX ? trimmed : null;
}

/**
 * SCRUM-968: the salesperson's unpaid-balance approval on a cash deal whose deposits do not cover the invoice.
 * Surface: the deal cockpit of a cash application. Role: the salesperson (create:finance_application). Task: see the
 * server's terms, request a balance approval with a reason, follow its state, and withdraw it before handover.
 *
 * Displays only the `view` the server computed (cashBalanceApprovalView.ts); no money, validity or permission is worked
 * out here. While CASH_SALE_APPROVED_BALANCE is dark the server reports `approvalAvailable: false` and folds the switch
 * into `canRequest`, which is then false for everyone; so the mounting parent says who could request (`mayRequest`:
 * create:finance_application), and only that caller sees the request disabled with the reason (SCRUM-724 precedent).
 * Anyone else sees neither. With the switch on, the server's `canRequest` alone decides. An approved, valid approval
 * claims cover only while approvals are on; after a rollback every viewer is told it is paused. Precedents: CashNoCostCloseout
 * (cash-deal cockpit section), RetainedCreditRefundApprovalQueue (paused note, coded refusals), ClearChequeBankDialog
 * (retained key).
 */
export function CashBalanceApprovalPanel({ orgId, view, onRegisterPromisedDate, mayRequest = false }: Readonly<{
  orgId: Id<"organizations">;
  view: CashBalanceApplicationView | undefined;
  onRegisterPromisedDate?: () => void;
  /** The caller could request once the switch is on; read only while it is dark. Absent hides the dark-switch request. */
  mayRequest?: boolean;
}>) {
  const { t } = useLanguage();
  const format = useCashBalanceFormat();
  const request = useMutation(api.cashSaleBalanceApprovals.requestBalanceApproval);
  const cancel = useMutation(api.cashSaleBalanceApprovals.cancelBalanceApproval);
  const command = useCommandIdentity();
  const unavailableNoteId = useId();
  const reasonId = useId();
  const cancelReasonId = useId();
  const [reason, setReason] = useState("");
  const [cancelOpen, setCancelOpen] = useState(false);
  const [cancelReason, setCancelReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<{ scope: Scope; text: string } | null>(null);
  const [frozen, setFrozen] = useState<Scope | null>(null);
  const [done, setDone] = useState<string | null>(null);

  if (view === undefined) {
    return (
      <output aria-busy="true" className="flex items-center gap-2 rounded-lg border p-4 text-sm text-muted-foreground">
        <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
        {t("CashBalanceLoading")}
      </output>
    );
  }

  // Absent means unavailable: a missing flag can only hide an action, never offer one.
  const approvalAvailable = view?.approvalAvailable === true;
  const applicationId = view.applicationId;
  const terms = view?.terms ?? null;
  const latest: CashBalanceApprovalRowView | null = view?.latest ?? null;
  const hasBalance = terms !== null && terms.balanceMinor > 0;
  const showRequest = hasBalance && (view?.canRequest === true || (!approvalAvailable && mayRequest));
  const requestEnabled = approvalAvailable && view?.canRequest === true && !busy;
  const showUnavailable = hasBalance && !approvalAvailable && mayRequest;
  const unavailableNote = showUnavailable ? unavailableNoteId : undefined;

  async function run(scope: Scope, intent: string, call: (key: string) => Promise<unknown>, success: TranslationKey) {
    setBusy(true);
    setFailure(null);
    setDone(null);
    try {
      await call(command.for(intent));
      command.retire(intent);
      setFrozen(null);
      setDone(t(success));
      if (scope === "request") setReason("");
      else { setCancelReason(""); setCancelOpen(false); }
    } catch (error) {
      // A refusal rolled back; a lost response may have landed, so keep its key and its reason for the retry.
      if (isConvexError(error)) { command.retire(intent); setFrozen(null); } else setFrozen(scope);
      setFailure({ scope, text: getCodedErrorMessage(error, t as (key: string) => string) ?? t("CashBalanceActionFailed") });
    } finally {
      setBusy(false);
    }
  }

  function submitRequest() {
    if (!requestEnabled) return;
    const cleaned = cleanReason(reason);
    if (cleaned === null) { setFailure({ scope: "request", text: t("CashBalanceReasonRequired") }); return; }
    const intent = `cash-balance-request:${applicationId}`;
    void run("request", intent, (idempotencyKey) =>
      request({ orgId, applicationId, reason: cleaned, idempotencyKey }), "CashBalanceRequested");
  }

  function submitCancel() {
    if (busy || latest === null || view?.canCancel !== true) return;
    const cleaned = cleanReason(cancelReason);
    if (cleaned === null) { setFailure({ scope: "cancel", text: t("CashBalanceReasonRequired") }); return; }
    const approvalId = latest.approvalId;
    const intent = `cash-balance-cancel:${approvalId}`;
    void run("cancel", intent, (idempotencyKey) =>
      cancel({ orgId, approvalId, reason: cleaned, idempotencyKey }), "CashBalanceCancelled");
  }

  const live = latest !== null && (latest.status === "PENDING" || latest.status === "APPROVED");
  const unhonoured = live && latest.validity !== null && latest.validity !== "VALID" ? latest.validity : null;

  return (
    <section className="space-y-3 rounded-lg border p-4" aria-label={t("CashBalanceTitle")}>
      <div className="space-y-1">
        <h3 className="text-sm font-semibold">{t("CashBalanceTitle")}</h3>
        <p className="text-xs text-muted-foreground">{t("CashBalanceDesc")}</p>
      </div>

      {terms === null ? (
        <p className="text-sm text-muted-foreground">{t("CashBalanceTermsUnavailable")}</p>
      ) : (
        <CashBalanceTerms terms={terms} />
      )}
      {terms !== null && !hasBalance && <p className="text-sm text-muted-foreground">{t("CashBalanceNoBalance")}</p>}

      {hasBalance && (view?.promisedDate ? (
        <CashBalanceFact label={t("CashBalancePromisedDate")}>
          <bdi dir="ltr" className="tabular-nums">{format.date(view.promisedDate)}</bdi>
        </CashBalanceFact>
      ) : (
        <div className="space-y-2">
          <p className="text-sm text-muted-foreground">{t("CashBalancePromisedDateMissing")}</p>
          {onRegisterPromisedDate && (
            <Button type="button" size="sm" variant="outline"
              disabled={!approvalAvailable && view?.handedOver !== true} aria-describedby={unavailableNote}
              onClick={onRegisterPromisedDate}>{t("CashBalanceRegisterPromisedDate")}</Button>
          )}
        </div>
      ))}

      {showUnavailable && (
        <p id={unavailableNoteId} role="note"
          className="rounded-md border border-dashed border-border bg-muted/40 px-3 py-2 text-sm text-muted-foreground">
          {t("CashBalanceUnavailable")}
        </p>
      )}

      {latest === null ? (
        hasBalance && <p className="text-sm text-muted-foreground">{t("CashBalanceNoRequest")}</p>
      ) : (
        <div className="space-y-1 rounded-md border bg-muted/20 p-3" data-testid="cash-balance-latest">
          <p className="text-sm font-medium">{t(`CashBalanceStatus_${latest.status}`)}</p>
          {latest.selfApprovedAsOwner && (
            <p className="w-fit rounded bg-amber-100 px-2 py-0.5 text-xs font-medium text-amber-900 dark:bg-amber-950/40 dark:text-amber-200">
              {t("CashBalanceOwnerSelfApproved")}
            </p>
          )}
          <CashBalanceFact label={t("CashBalanceRequestedBy")}>
            <bdi>{latest.requestedByName || "—"}</bdi>{" · "}
            <bdi dir="ltr" className="tabular-nums">{format.date(latest.requestedAt)}</bdi>
          </CashBalanceFact>
          <CashBalanceFact label={t("CashBalanceRequestReasonShown")}><bdi dir="auto">{latest.reason || "—"}</bdi></CashBalanceFact>
          {latest.decidedByName && (
            <CashBalanceFact label={t("CashBalanceDecidedBy")}>
              <bdi>{latest.decidedByName}</bdi>{" · "}
              <bdi dir="ltr" className="tabular-nums">{format.date(latest.decidedAt)}</bdi>
            </CashBalanceFact>
          )}
          {latest.decisionNotes && (
            <CashBalanceFact label={t("CashBalanceDecisionNotes")}><bdi dir="auto">{latest.decisionNotes}</bdi></CashBalanceFact>
          )}
          {/* The server judges validity without the switch (cashBalanceViews), so cover is claimed only while approvals
              are on; after a rollback every viewer is told the approval is paused, as handover and closing refuse. */}
          {latest.status === "APPROVED" && latest.validity === "VALID" && (approvalAvailable ? (
            <p className="text-sm font-medium text-emerald-700 dark:text-emerald-400">{t("CashBalanceCovered")}</p>
          ) : (
            <p role="note" className="text-sm font-medium text-amber-800 dark:text-amber-300">{t("CashBalanceApprovedPaused")}</p>
          ))}
          {unhonoured && <p className="text-sm text-destructive">{t(`CashBalanceValidity_${unhonoured}`)}</p>}
          {view?.canCancel === true ? (
            <CancelForm open={cancelOpen} onOpen={() => { setCancelOpen(true); setFailure(null); }}
              reasonId={cancelReasonId} reason={cancelReason} onReason={setCancelReason} busy={busy}
              frozen={frozen === "cancel"} error={failure?.scope === "cancel" ? failure.text : null}
              onSubmit={submitCancel} onClose={() => setCancelOpen(false)} />
          ) : (
            live && view?.handedOver === true && <p className="text-sm text-muted-foreground">{t("CashBalanceLockedAfterHandover")}</p>
          )}
        </div>
      )}

      {showRequest && (
        <div className="space-y-2">
          <Label htmlFor={reasonId}>{t("CashBalanceRequestReason")}</Label>
          <Textarea id={reasonId} value={reason} maxLength={CASH_BALANCE_REASON_MAX} rows={2} dir="auto"
            disabled={!approvalAvailable} readOnly={frozen === "request"} aria-describedby={unavailableNote}
            onChange={(event) => setReason(event.target.value)} />
          {frozen === "request" && <p className="text-xs text-muted-foreground">{t("CashBalanceRetrySameDetails")}</p>}
          {failure?.scope === "request" && <p role="alert" className="text-sm text-destructive">{failure.text}</p>}
          <Button type="button" size="sm" disabled={!requestEnabled} aria-describedby={unavailableNote} onClick={submitRequest}>
            {busy && <Loader2 className="me-2 h-4 w-4 animate-spin" aria-hidden="true" />}
            {t(latest === null ? "CashBalanceRequestSubmit" : "CashBalanceRequestNew")}
          </Button>
        </div>
      )}

      {done && <p role="status" className="text-sm text-emerald-700 dark:text-emerald-400">{done}</p>}
    </section>
  );
}

function CancelForm({ open, onOpen, reasonId, reason, onReason, busy, frozen, error, onSubmit, onClose }: Readonly<{
  open: boolean;
  onOpen: () => void;
  reasonId: string;
  reason: string;
  onReason: (value: string) => void;
  busy: boolean;
  frozen: boolean;
  error: string | null;
  onSubmit: () => void;
  onClose: () => void;
}>) {
  const { t } = useLanguage();
  if (!open) {
    return <Button type="button" size="sm" variant="outline" disabled={busy} onClick={onOpen}>{t("CashBalanceCancel")}</Button>;
  }
  return (
    <div role="group" aria-label={t("CashBalanceCancel")} className="space-y-2 pt-2">
      <Label htmlFor={reasonId}>{t("CashBalanceCancelReason")}</Label>
      <Textarea id={reasonId} value={reason} maxLength={CASH_BALANCE_REASON_MAX} rows={2} dir="auto" readOnly={frozen}
        onChange={(event) => onReason(event.target.value)} />
      {frozen && <p className="text-xs text-muted-foreground">{t("CashBalanceRetrySameDetails")}</p>}
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      <div className="flex flex-wrap gap-2">
        <Button type="button" size="sm" variant="destructive" disabled={busy} onClick={onSubmit}>{t("CashBalanceCancelConfirm")}</Button>
        <Button type="button" size="sm" variant="outline" disabled={busy || frozen} onClick={onClose}>{t("Cancel")}</Button>
      </div>
    </div>
  );
}

"use client";

import { useId, useState } from "react";
import { useMutation } from "convex/react";
import { Loader2 } from "lucide-react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { useLanguage } from "@/components/providers/LanguageProvider";
import { useCommandIdentity } from "@/hooks/useCommandIdentity";
import { getCodedErrorMessage, isConvexError } from "@/lib/errors";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { CashBalanceFact, CashBalanceTerms, useCashBalanceFormat } from "./CashBalanceTerms";
import {
  CASH_BALANCE_REASON_MAX, type CashBalanceDecisionMode, type CashBalancePendingApprovalView,
} from "./cashBalanceApprovalView";

export type CashBalanceDecision = "APPROVED" | "REJECTED";
type Decision = CashBalanceDecision;

/**
 * The line shown instead of the decision controls, per server mode; null is the allowlist of modes that get them.
 * Keyed by every server literal, so a new mode is a compile error here (precedent: DealStagePresentation's
 * `Record<DealStageState, …>` maps). A mode this build does not know, such as one a newer backend sends before the
 * screen is redeployed, gets the neutral line and no buttons: the screen never offers a decision the server has not
 * named as allowed.
 */
const NOTICE_INSTEAD_OF_DECISION = {
  MAY_DECIDE: null,
  OWNER_SELF: null,
  OWN_REQUEST: "CashBalanceOwnRequest",
  SESSION_REFUSED: "CashBalanceSessionRefused",
} as const satisfies Record<CashBalanceDecisionMode, string | null>;

function noticeInsteadOfDecision(mode: string) {
  // An own-key check (precedent: dealStepView.ts), so a literal like "toString" is unknown rather than inherited.
  return Object.prototype.hasOwnProperty.call(NOTICE_INSTEAD_OF_DECISION, mode)
    ? NOTICE_INSTEAD_OF_DECISION[mode as CashBalanceDecisionMode]
    : "CashBalanceDecisionUnavailable";
}

/**
 * SCRUM-968: one pending unpaid-balance request as the approver decides it. Surface: the Approvals inbox. Role: an
 * approver (approve:requests) who is neither the requester nor the deal's salesperson, or the system OWNER on his own
 * cash deal. Task: read the server's terms exactly, then approve, or reject with a reason.
 *
 * The server owns every rule: `decisionMode` says whether this viewer may decide and whether an approval would be an
 * owner self-approval (recorded as `selfApprovedAsOwner`), and SESSION_REFUSED (an impersonated session, which the server
 * refuses on every row) gets an explanation instead of buttons, as does any mode outside the allowlist; `approvalAvailable` is false while the switch is on, when
 * approve is disabled with its reason and reject stays available as the exit. Precedent:
 * RetainedCreditRefundApprovalQueue (paused approve, available reject, own-request note, coded refusal text).
 */
export function CashBalanceApprovalDecision({ orgId, row, onDecided }: Readonly<{
  orgId: Id<"organizations">;
  row: CashBalancePendingApprovalView;
  /** The decided row leaves the PENDING list on the next read; the inbox keeps the outcome on screen. */
  onDecided?: (status: CashBalanceDecision) => void;
}>) {
  const { t } = useLanguage();
  const format = useCashBalanceFormat();
  const decide = useMutation(api.cashSaleBalanceApprovals.decideBalanceApproval);
  const command = useCommandIdentity();
  const pausedNoteId = useId();
  const notesId = useId();
  const [notes, setNotes] = useState("");
  const [busy, setBusy] = useState<Decision | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [frozen, setFrozen] = useState<Decision | null>(null);
  const [decided, setDecided] = useState<Decision | null>(null);

  const approvalAvailable = row?.approvalAvailable === true;
  const mode = row?.decisionMode ?? "OWN_REQUEST";
  const notice = noticeInsteadOfDecision(mode);
  const approvalId = row.approvalId;

  async function onDecide(status: Decision) {
    if (busy || decided || (status === "APPROVED" && !approvalAvailable)) return;
    // After a lost response only the same decision may be retried: its key is still live and its notes are frozen.
    if (frozen !== null && frozen !== status) return;
    const decisionNotes = notes.trim();
    if (status === "REJECTED" && decisionNotes.length === 0) { setFailure(t("CashBalanceRejectNeedsReason")); return; }
    setBusy(status);
    setFailure(null);
    const intent = `cash-balance-decide:${approvalId}:${status}`;
    try {
      // An undefined field is omitted on the wire, so an approval without notes sends none.
      await decide({ orgId, approvalId, status, decisionNotes: decisionNotes || undefined, idempotencyKey: command.for(intent) });
      command.retire(intent);
      setFrozen(null);
      setDecided(status);
      onDecided?.(status);
    } catch (error) {
      if (isConvexError(error)) { command.retire(intent); setFrozen(null); } else setFrozen(status);
      setFailure(getCodedErrorMessage(error, t as (key: string) => string) ?? t("CashBalanceActionFailed"));
    } finally {
      setBusy(null);
    }
  }

  return (
    <article className="space-y-3 rounded-lg border p-4 text-sm" aria-label={t("CashBalanceTitle")}>
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <span className="font-medium"><bdi>{row?.customerName || "—"}</bdi></span>
        {row?.vehicleLabel && <span className="text-xs text-muted-foreground"><bdi dir="auto">{row.vehicleLabel}</bdi></span>}
      </div>
      <CashBalanceTerms terms={row} />
      <CashBalanceFact label={t("CashBalancePromisedDate")}>
        <bdi dir="ltr" className="tabular-nums">{format.date(row?.promisedDate)}</bdi>
      </CashBalanceFact>
      <CashBalanceFact label={t("CashBalanceRequestedBy")}>
        <bdi>{row?.requestedByName || "—"}</bdi>{" · "}
        <bdi dir="ltr" className="tabular-nums">{format.date(row?.requestedAt)}</bdi>
      </CashBalanceFact>
      <CashBalanceFact label={t("CashBalanceRequestReasonShown")}><bdi dir="auto">{row?.reason || "—"}</bdi></CashBalanceFact>

      {decided ? (
        <p role="status" className="font-medium text-emerald-700 dark:text-emerald-400">
          {t(decided === "APPROVED" ? "CashBalanceApproved" : "CashBalanceRejected")}
        </p>
      ) : notice !== null ? (
        <p className="text-muted-foreground">{t(notice)}</p>
      ) : (
        <div className="space-y-2">
          {mode === "OWNER_SELF" && (
            <p className="rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/30 dark:text-amber-200">
              {t("CashBalanceOwnerSelfNotice")}
            </p>
          )}
          {!approvalAvailable && (
            <p id={pausedNoteId} role="note"
              className="rounded-md border border-dashed border-border bg-muted/40 px-3 py-2 text-muted-foreground">
              {t("CashBalanceApprovePaused")}
            </p>
          )}
          <Label htmlFor={notesId}>{t("CashBalanceDecisionReason")}</Label>
          <Textarea id={notesId} value={notes} maxLength={CASH_BALANCE_REASON_MAX} rows={2} dir="auto" readOnly={frozen !== null}
            onChange={(event) => setNotes(event.target.value)} />
          {frozen && <p className="text-xs text-muted-foreground">{t("CashBalanceRetrySameDetails")}</p>}
          {failure && <p role="alert" className="text-destructive">{failure}</p>}
          <div className="flex flex-wrap gap-2">
            <Button type="button" size="sm" className="flex-1 sm:flex-none"
              disabled={busy !== null || !approvalAvailable || frozen === "REJECTED"}
              aria-describedby={approvalAvailable ? undefined : pausedNoteId} onClick={() => void onDecide("APPROVED")}>
              {busy === "APPROVED" && <Loader2 className="me-2 h-4 w-4 animate-spin" aria-hidden="true" />}
              {t("CashBalanceApprove")}
            </Button>
            <Button type="button" size="sm" variant="outline" className="flex-1 sm:flex-none"
              disabled={busy !== null || frozen === "APPROVED"} onClick={() => void onDecide("REJECTED")}>
              {busy === "REJECTED" && <Loader2 className="me-2 h-4 w-4 animate-spin" aria-hidden="true" />}
              {t("CashBalanceReject")}
            </Button>
          </div>
        </div>
      )}
    </article>
  );
}

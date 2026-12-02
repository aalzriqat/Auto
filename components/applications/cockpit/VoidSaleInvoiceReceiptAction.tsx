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
import { busyCloseGuard } from "@/components/ui/busyCloseGuard";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { useCashBalanceFormat } from "./CashBalanceTerms";
import { CASH_BALANCE_REASON_MAX, type SaleInvoiceReceiptView } from "./cashBalanceApprovalView";

/**
 * SCRUM-968: void a cash receipt recorded against a sale's invoice by mistake. Surface: the deal's invoice receipts.
 * Role: a finance manager (manage:finance) who did not record it, or the system OWNER voiding his own (recorded as
 * `voidedAsOwnerSelf`). Task: confirm, with a reason, an action that cannot be undone except by recording the receipt
 * again.
 *
 * The server decides eligibility and who may void (`voidMode`); this shows what it says. The confirmation is an
 * `alertdialog` (WAI-ARIA APG alert dialog pattern: an interrupting confirmation of a destructive action) built on the
 * shared Radix Dialog. The server folds the SALE_INVOICE_RECEIPT_DOORS switch into `voidMode` (a dark switch makes every row
 * NOT_VOIDABLE), so while it is dark this renders nothing; the disabled state on `saleInvoiceDoorsAvailable` below is a
 * defensive fallback that the current view does not reach (both read the same compile-time switch). Precedents: ClearChequeBankDialog (dialog, retained key, refusal vs lost response),
 * DealInvoiceReceiptsPanel (gate `saleInvoiceDoorsAvailable`).
 */
export function VoidSaleInvoiceReceiptAction({ orgId, saleId, receipt, saleInvoiceDoorsAvailable }: Readonly<{
  orgId: Id<"organizations">;
  saleId: Id<"sales">;
  receipt: SaleInvoiceReceiptView;
  saleInvoiceDoorsAvailable: boolean;
}>) {
  const { t } = useLanguage();
  const format = useCashBalanceFormat();
  const voidReceipt = useMutation(api.collections.voidSaleInvoiceReceipt);
  const command = useCommandIdentity();
  const doorsNoteId = useId();
  const reasonId = useId();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [frozen, setFrozen] = useState(false);
  const [voided, setVoided] = useState(false);

  const doorsAvailable = saleInvoiceDoorsAvailable === true;
  const mode = receipt?.voidMode ?? "NOT_VOIDABLE";
  const collectionPaymentId = receipt.collectionPaymentId;
  const guard = busyCloseGuard(busy, (next) => { setOpen(next); if (!next && !frozen) { setReason(""); setFailure(null); } });

  if (receipt?.status === "VOIDED") {
    return receipt.voidedAsOwnerSelf ? <p className="text-xs text-muted-foreground">{t("SaleReceiptVoidedByOwner")}</p> : null;
  }
  if (voided) return <p role="status" className="text-xs text-emerald-700 dark:text-emerald-400">{t("SaleReceiptVoided")}</p>;
  if (mode === "OWN_RECEIPT") return <p className="text-xs text-muted-foreground">{t("SaleReceiptVoidOwnRefused")}</p>;
  if (mode !== "MAY_VOID" && mode !== "OWNER_SELF") return null;

  async function submit() {
    if (busy || !doorsAvailable) return;
    const cleaned = reason.trim();
    if (cleaned.length === 0 || cleaned.length > CASH_BALANCE_REASON_MAX) { setFailure(t("CashBalanceReasonRequired")); return; }
    const intent = `sale-receipt-void:${saleId}:${collectionPaymentId}`;
    setBusy(true);
    setFailure(null);
    try {
      await voidReceipt({ orgId, saleId, collectionPaymentId, reason: cleaned, idempotencyKey: command.for(intent) });
      command.retire(intent);
      setFrozen(false);
      setOpen(false);
      setVoided(true);
    } catch (error) {
      // A refusal rolled back; a lost response may have voided it, so keep the key and the reason for the retry.
      if (isConvexError(error)) { command.retire(intent); setFrozen(false); } else setFrozen(true);
      setFailure(getCodedErrorMessage(error, t as (key: string) => string) ?? t("SaleReceiptVoidFailed"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-1">
      <Button type="button" size="sm" variant="outline" disabled={!doorsAvailable}
        aria-describedby={doorsAvailable ? undefined : doorsNoteId} onClick={() => setOpen(true)}>
        {t("SaleReceiptVoidAction")}
      </Button>
      {!doorsAvailable && (
        <p id={doorsNoteId} role="note" className="text-xs text-muted-foreground">{t("SaleInvoiceDoorsUnavailable")}</p>
      )}
      <Dialog open={open} onOpenChange={guard.onOpenChange}>
        <DialogContent role="alertdialog" {...guard.content}>
          <DialogHeader>
            <DialogTitle>{t("SaleReceiptVoidTitle")}</DialogTitle>
            <DialogDescription>{t("SaleReceiptVoidWarning")}</DialogDescription>
          </DialogHeader>
          <p className="text-sm">
            <bdi dir="ltr" className="font-semibold tabular-nums">{format.money(receipt?.amountMinor, receipt?.currency)}</bdi>
            {" · "}
            <bdi dir="ltr" className="tabular-nums">{format.date(receipt?.receivedAt)}</bdi>
          </p>
          {mode === "OWNER_SELF" && (
            <p className="rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/30 dark:text-amber-200">
              {t("SaleReceiptVoidOwnerSelf")}
            </p>
          )}
          <div className="space-y-2">
            <Label htmlFor={reasonId}>{t("SaleReceiptVoidReason")}</Label>
            <Textarea id={reasonId} value={reason} maxLength={CASH_BALANCE_REASON_MAX} rows={2} dir="auto" readOnly={frozen}
              onChange={(event) => setReason(event.target.value)} />
            {frozen && <p className="text-xs text-muted-foreground">{t("CashBalanceRetrySameDetails")}</p>}
          </div>
          {failure && <p role="alert" className="text-sm text-destructive">{failure}</p>}
          <DialogFooter>
            <Button type="button" variant="outline" disabled={busy} onClick={() => guard.onOpenChange(false)}>{t("Cancel")}</Button>
            <Button type="button" variant="destructive" disabled={busy || !doorsAvailable} onClick={() => void submit()}>
              {busy && <Loader2 className="me-2 h-4 w-4 animate-spin" aria-hidden="true" />}
              {t("SaleReceiptVoidConfirm")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

"use client";

import { useLanguage } from "@/components/providers/LanguageProvider";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

type Props = Readonly<{
  /** SCRUM-968 PR 4: the server's `saleInvoiceChequeAvailable` (absent = unavailable). A cleared cheque cannot be returned yet. */
  available: boolean;
  busy: boolean;
  canManage: boolean;
  canReceive: boolean;
  reasonId: string;
  bank: string;
  number: string;
  date: string;
  amount: string;
  onBank: (value: string) => void;
  onNumber: (value: string) => void;
  onDate: (value: string) => void;
  onAmount: (value: string) => void;
  onRegister: () => void;
}>;

/** The cheque entry of the sale-invoice receipts panel: shown disabled, tied to its own reason, while the cheque door is shut. */
export function DealInvoiceChequeEntry(props: Props) {
  const { t } = useLanguage();
  const disabled = props.busy || !props.available;
  const reason = props.available ? undefined : props.reasonId;
  return (
    <>
      {props.canManage && !props.available && (
        <p id={props.reasonId} role="note" data-testid="deal-invoice-cheque-unavailable"
          className="rounded-md border border-dashed border-border bg-muted/40 px-3 py-2 text-sm text-muted-foreground">
          {t("SaleInvoiceChequeUnavailable")}</p>
      )}
      {props.canReceive && (
        <div className="grid gap-3 sm:grid-cols-2">
          <div><Label htmlFor="sale-cheque-bank">{t("DealReceiptChequeBank")}</Label>
            <Input id="sale-cheque-bank" value={props.bank} disabled={disabled}
              aria-describedby={reason} onChange={(event) => props.onBank(event.target.value)} /></div>
          <div><Label htmlFor="sale-cheque-number">{t("DealReceiptChequeNumber")}</Label>
            <Input id="sale-cheque-number" value={props.number} disabled={disabled}
              aria-describedby={reason} onChange={(event) => props.onNumber(event.target.value)} /></div>
          <div><Label htmlFor="sale-cheque-date">{t("DealReceiptChequeDate")}</Label>
            <Input id="sale-cheque-date" type="date" value={props.date} disabled={disabled}
              aria-describedby={reason} onChange={(event) => props.onDate(event.target.value)} /></div>
          <div><Label htmlFor="sale-cheque-amount">{t("DealReceiptAmount")}</Label>
            <Input id="sale-cheque-amount" inputMode="decimal" value={props.amount} disabled={disabled}
              aria-describedby={reason} onChange={(event) => props.onAmount(event.target.value)} /></div>
          <Button className="w-fit" disabled={disabled} aria-describedby={reason}
            onClick={props.onRegister}>{t("DealReceiptRegisterCheque")}</Button>
        </div>
      )}
    </>
  );
}
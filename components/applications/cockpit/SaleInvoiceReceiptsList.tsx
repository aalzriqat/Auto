"use client";

import { useQuery } from "convex/react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { MoneySurfaceErrorBoundary } from "@/components/accounting/MoneySurfaceErrorBoundary";
import { useLanguage } from "@/components/providers/LanguageProvider";
import { useCashBalanceFormat } from "./CashBalanceTerms";
import { VoidSaleInvoiceReceiptAction } from "./VoidSaleInvoiceReceiptAction";

type ListProps = Readonly<{
  orgId: Id<"organizations">;
  saleId: Id<"sales">;
  /** The receipts panel's own SALE_INVOICE_RECEIPT_DOORS gate, so void is dark exactly when Activate is. */
  saleInvoiceDoorsAvailable: boolean;
}>;

/**
 * SCRUM-968: the receipts recorded against one sale invoice, newest first, each with who recorded it and the void action
 * the server allows (`voidMode`). The server's read is bounded; when it says `truncated`, a note says older receipts are
 * not shown. Surface: the deal page's invoice receipts panel (DealInvoiceReceiptsPanel ->
 * DealPendingInvoiceReceipts). Reads saleInvoiceReceiptViews.listSaleInvoiceReceipts (view:finance); it is mounted only
 * inside that panel's invoice body, which renders nothing without view:finance, so the query is never asked of someone it
 * would refuse. A read that still fails degrades to this list's own alert, leaving the rest of the panel working.
 * Precedents: DealInvoiceReceiptsPanel (loading text, doors gate), RetainedCreditRefundApprovalQueue (list rows).
 */
export function SaleInvoiceReceiptsSection(props: ListProps) {
  const { t } = useLanguage();
  return (
    <MoneySurfaceErrorBoundary key={props.saleId}
      fallback={<p role="alert" className="text-sm text-destructive">{t("SaleReceiptsLoadFailed")}</p>}>
      <SaleInvoiceReceiptsList {...props} />
    </MoneySurfaceErrorBoundary>
  );
}

function SaleInvoiceReceiptsList({ orgId, saleId, saleInvoiceDoorsAvailable }: ListProps) {
  const { t } = useLanguage();
  const format = useCashBalanceFormat();
  const list = useQuery(api.saleInvoiceReceiptViews.listSaleInvoiceReceipts, { orgId, saleId });
  const receipts = list?.receipts;

  let body;
  if (receipts === undefined) body = <p className="text-sm text-muted-foreground">{t("SaleReceiptsLoading")}</p>;
  else if (receipts.length === 0) body = <p className="text-sm text-muted-foreground">{t("SaleReceiptsEmpty")}</p>;
  else body = (
    <ul className="divide-y rounded-md border">
      {receipts.map((receipt) => (
        <li key={receipt.collectionPaymentId}
          className="flex flex-col gap-2 p-3 text-sm sm:flex-row sm:items-start sm:justify-between">
          <div className="min-w-0 space-y-1">
            <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
              <bdi dir="ltr" className="font-semibold tabular-nums">{format.money(receipt.amountMinor, receipt.currency)}</bdi>
              <bdi dir="ltr" className="text-xs tabular-nums text-muted-foreground">{format.date(receipt.receivedAt)}</bdi>
              <span className={receipt.status === "VOIDED"
                ? "rounded bg-muted px-1.5 py-0.5 text-xs text-muted-foreground"
                : "rounded bg-emerald-50 px-1.5 py-0.5 text-xs text-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300"}>
                {t(`SaleReceiptStatus_${receipt.status}`)}
              </span>
            </div>
            <p className="text-xs text-muted-foreground">
              {t("SaleReceiptRecordedBy")}: <bdi>{receipt.recordedByName || "—"}</bdi>
            </p>
          </div>
          <div className="shrink-0">
            <VoidSaleInvoiceReceiptAction orgId={orgId} saleId={saleId} receipt={receipt}
              saleInvoiceDoorsAvailable={saleInvoiceDoorsAvailable} />
          </div>
        </li>
      ))}
    </ul>
  );

  return (
    <section className="space-y-3" aria-label={t("SaleReceiptsTitle")}>
      <h3 className="font-medium">{t("SaleReceiptsTitle")}</h3>
      {body}
      {/* Precedent: HeldCommissionsPanel's truncated note. The server then withholds void wherever the gap could matter. */}
      {list?.truncated ? <p role="note" className="text-xs text-muted-foreground">{t("SaleReceiptsTruncated")}</p> : null}
    </section>
  );
}

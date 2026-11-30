"use client";

import { Table, TableBody, TableCaption, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { TranslationKey } from "@/lib/i18n/dictionaries";
import { AccountingTableFrame } from "../AccountingTabShared";
import type { ReportMoneyFormatter } from "./FinancialReportShared";

/**
 * SCRUM-1045 - the two-column statement table of the cash receipts and payments report (CashReceiptsPaymentsReport).
 * It renders the rows it is given and computes nothing.
 */
export type StatementRow =
  | { kind: "amount"; id: string; label: string; note?: string; amountMinor: number | undefined; strong?: boolean }
  | { kind: "none"; id: string; label: string };

/**
 * One row group (`tbody`) of a statement. Its `heading` cell uses scope="rowgroup", so it heads every row of that
 * `tbody` (WCAG technique H63; HTML's th scope attribute).
 */
export type StatementBlock = { id: string; heading?: string; rows: StatementRow[] };

export function amountRow(id: string, label: string, amountMinor: number | undefined, strong = false): StatementRow {
  return { kind: "amount", id, label, amountMinor, strong };
}

export function StatementTable({
  caption,
  blocks,
  currency,
  t,
  formatMoney,
}: Readonly<{
  caption: string;
  blocks: readonly StatementBlock[];
  currency: string;
  t: (key: TranslationKey) => string;
  formatMoney: ReportMoneyFormatter;
}>) {
  return (
    <AccountingTableFrame>
      <Table>
        <TableCaption className="sr-only">{caption}</TableCaption>
        <TableHeader className="bg-muted/50">
          <TableRow>
            <TableHead scope="col">{t("CashFlowSourceColumn")}</TableHead>
            <TableHead scope="col" className="text-end">{t("CashFlowAmountColumn")}</TableHead>
          </TableRow>
        </TableHeader>
        {blocks.map((block) => (
          <TableBody key={block.id} className="border-b last:border-b-0">
            {block.heading ? (
              <TableRow className="bg-muted/30">
                <TableHead scope="rowgroup" colSpan={2} className="text-foreground">{block.heading}</TableHead>
              </TableRow>
            ) : null}
            <StatementRows rows={block.rows} currency={currency} formatMoney={formatMoney} />
          </TableBody>
        ))}
      </Table>
    </AccountingTableFrame>
  );
}

function StatementRows({
  rows,
  currency,
  formatMoney,
}: Readonly<{ rows: readonly StatementRow[]; currency: string; formatMoney: ReportMoneyFormatter }>) {
  return rows.map((row) => {
    if (row.kind === "none") {
      return (
        <TableRow key={row.id}>
          <TableCell colSpan={2} className="text-muted-foreground">{row.label}</TableCell>
        </TableRow>
      );
    }
    return (
      <TableRow key={row.id}>
        <TableHead scope="row" className={row.strong ? "font-semibold text-foreground" : "font-normal text-foreground"}>
          <div>{row.label}</div>
          {row.note ? <div className="text-xs text-muted-foreground">{row.note}</div> : null}
        </TableHead>
        <TableCell className={`text-end tabular-nums ${row.strong ? "font-semibold" : ""}`}>
          {typeof row.amountMinor === "number" ? formatMoney(row.amountMinor, currency) : "—"}
        </TableCell>
      </TableRow>
    );
  });
}

"use client";

import { useId, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableFooter, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { interpolate } from "@/lib/i18n/interpolate";
import { AccountingTableFrame } from "../AccountingTabShared";
import {
  cashFlowFamilyLabel,
  cashFlowReasonText,
  cashFlowUnattributedText,
  CashFlowNotice,
  formatCashFlowDate,
  type CashFlowReport,
  type Translate,
} from "./CashFlowShared";
import type { ReportMoneyFormatter } from "./FinancialReportShared";

/**
 * SCRUM-1045 (owner ruling 2026-11-30, comment 26466) - the cash receipts and payments report as a statement: an account
 * filter, a summary row per account, and receipts beside payments (stacked on a phone, receipts first).
 *
 * Every figure is a field of the backend's `statements` view (convex/accounting/cashFlowStatement.ts), shown as returned
 * and in the returned order. This screen adds, nets and converts nothing: a total row exists only when the view carries
 * one, a withheld account shows the withheld wording instead of a number, and restricted lines (payroll or commission the
 * role cannot see) are one remainder line with the backend's amount. The transfer columns of an account row are that
 * account's own `transfersInMinor` / `transfersOutMinor` from the same response, looked up by the row's key.
 */
type StatementView = NonNullable<CashFlowReport["statements"]>[number];
type StatementRow = StatementView["rows"][number];
type StatementSide = StatementView["receipts"];
type CashFlowAccount = CashFlowReport["accounts"][number];
type Transfers = { inMinor: number | undefined; outMinor: number | undefined };
type Shared = Readonly<{ currency: string; locale: string; t: Translate; formatMoney: ReportMoneyFormatter }>;

const ALL_KEY = "all";

/** The statement row key of an account: the same rule as the backend's (cashFlowStatement.ts keyOf). */
function accountKey(account: CashFlowAccount): string {
  if (account.kind === "cash") return "cash";
  return account.bankAccountId ? String(account.bankAccountId) : "bankSide";
}

function transfersByKey(accounts: readonly CashFlowAccount[]): Map<string, Transfers> {
  const byKey = new Map<string, Transfers>();
  for (const account of accounts) {
    if (account.status !== "OK") continue;
    byKey.set(accountKey(account), { inMinor: account.transfersInMinor, outMinor: account.transfersOutMinor });
  }
  return byKey;
}

/** Display name per row key. Bank names are not unique, so a repeated name gets its place among the same names. */
function labelsByKey(rows: readonly StatementRow[], t: Translate): Map<string, string> {
  const labels = new Map<string, string>();
  const seen = new Map<string, number>();
  for (const row of rows) {
    if (row.kind === "cash") {
      labels.set(row.key, t("CashFlowCashAccount"));
      continue;
    }
    if (row.kind === "bankSide") {
      labels.set(row.key, t("CashFlowAllBanks"));
      continue;
    }
    const name = row.name?.trim() || t("JournalUnnamedBank");
    if (!row.duplicateName) {
      labels.set(row.key, name);
      continue;
    }
    const number = (seen.get(name.toLowerCase()) ?? 0) + 1;
    seen.set(name.toLowerCase(), number);
    labels.set(row.key, interpolate(t("CashFlowDuplicateBankName"), { name, number }));
  }
  return labels;
}

function optionLabel(view: StatementView, labels: ReadonlyMap<string, string>, t: Translate): string {
  const base = labels.get(view.key) ?? (view.kind === "cash" ? t("CashFlowCashAccount") : view.name?.trim() || t("JournalUnnamedBank"));
  const inactive = view.active === false ? ` (${t("CashFlowInactive")})` : "";
  const deleted = view.deleted ? ` (${t("CashFlowDeleted")})` : "";
  return `${base}${inactive}${deleted}`;
}

function Money({ amountMinor, currency, formatMoney, t }: Readonly<{
  amountMinor: number | undefined;
  currency: string;
  formatMoney: ReportMoneyFormatter;
  t: Translate;
}>) {
  return <>{typeof amountMinor === "number" ? formatMoney(amountMinor, currency) : t("CashFlowNotAvailable")}</>;
}

function AccountName({ row, label, t }: Readonly<{ row: StatementRow; label: string; t: Translate }>) {
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <bdi dir="auto">{label}</bdi>
      {row.active === false ? <Badge variant="outline">{t("CashFlowInactive")}</Badge> : null}
      {row.deleted ? <Badge variant="outline">{t("CashFlowDeleted")}</Badge> : null}
    </div>
  );
}

const SUMMARY_FIGURE_COLUMNS = 6;

function SummaryTable({
  view,
  labels,
  transfers,
  currency,
  locale,
  t,
  formatMoney,
}: Shared & Readonly<{ view: StatementView; labels: ReadonlyMap<string, string>; transfers: ReadonlyMap<string, Transfers> }>) {
  const total = view.total;
  const figure = (amountMinor: number | undefined) => <Money amountMinor={amountMinor} currency={currency} formatMoney={formatMoney} t={t} />;
  const numeric = "text-end tabular-nums whitespace-nowrap";
  return (
    <AccountingTableFrame>
      <Table aria-label={t("CashFlowSummaryByAccount")}>
        <TableHeader className="bg-muted/50">
          <TableRow>
            <TableHead scope="col">{t("CashFlowAccountColumn")}</TableHead>
            <TableHead scope="col" className="text-end">{t("CashFlowOpening")}</TableHead>
            <TableHead scope="col" className="text-end">{t("CashFlowReceipts")}</TableHead>
            <TableHead scope="col" className="text-end">{t("CashFlowPayments")}</TableHead>
            <TableHead scope="col" className="text-end">{t("CashFlowOfWhichTransfersIn")}</TableHead>
            <TableHead scope="col" className="text-end">{t("CashFlowOfWhichTransfersOut")}</TableHead>
            <TableHead scope="col" className="text-end">{t("CashFlowClosing")}</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {(view.rows ?? []).map((row) => {
            const label = labels.get(row.key) ?? labelsByKey([row], t).get(row.key) ?? "";
            // The bank side without a bank account is only ever a withheld remainder (accountingCashFlow.ts
            // unownedBankMovement): figures on it would be money no listed account owns, so none are shown.
            if (row.status !== "OK" || row.kind === "bankSide") {
              const unattributed = cashFlowUnattributedText(row.unattributed, locale, t);
              return (
                <TableRow key={row.key}>
                  <TableHead scope="row" className="font-normal text-foreground"><AccountName row={row} label={label} t={t} /></TableHead>
                  <TableCell colSpan={SUMMARY_FIGURE_COLUMNS} className="text-rose-700 dark:text-rose-300">
                    <div>{interpolate(t("CashFlowWithheldAccount"), { reason: cashFlowReasonText(row.reason, t) })}</div>
                    {unattributed ? <div className="text-xs">{unattributed}</div> : null}
                  </TableCell>
                </TableRow>
              );
            }
            const own = transfers.get(row.key);
            return (
              <TableRow key={row.key}>
                <TableHead scope="row" className="font-normal text-foreground"><AccountName row={row} label={label} t={t} /></TableHead>
                <TableCell className={numeric}>{figure(row.openingMinor)}</TableCell>
                <TableCell className={numeric}>{figure(row.inMinor)}</TableCell>
                <TableCell className={numeric}>{figure(row.outMinor)}</TableCell>
                <TableCell className={`${numeric} text-muted-foreground`}>{figure(own?.inMinor)}</TableCell>
                <TableCell className={`${numeric} text-muted-foreground`}>{figure(own?.outMinor)}</TableCell>
                <TableCell className={numeric}>{figure(row.closingMinor)}</TableCell>
              </TableRow>
            );
          })}
        </TableBody>
        {total ? (
          <TableFooter>
            <TableRow>
              <TableHead scope="row" className="font-semibold text-foreground">{t("CashFlowTotalRow")}</TableHead>
              <TableCell className={`${numeric} font-semibold`}>{figure(total.openingMinor)}</TableCell>
              <TableCell className={`${numeric} font-semibold`}>{figure(total.inMinor)}</TableCell>
              <TableCell className={`${numeric} font-semibold`}>{figure(total.outMinor)}</TableCell>
              <TableCell className={numeric}>{figure(total.transfersInMinor)}</TableCell>
              <TableCell className={numeric}>{figure(total.transfersOutMinor)}</TableCell>
              <TableCell className={`${numeric} font-semibold`}>{figure(total.closingMinor)}</TableCell>
            </TableRow>
          </TableFooter>
        ) : null}
      </Table>
    </AccountingTableFrame>
  );
}

function SideTable({
  side,
  data,
  labels,
  showAccount,
  currency,
  locale,
  t,
  formatMoney,
}: Shared & Readonly<{ side: "receipts" | "payments"; data: StatementSide; labels: ReadonlyMap<string, string>; showAccount: boolean }>) {
  const headingId = useId();
  const lines = data?.lines ?? [];
  const restricted = data?.restricted;
  const hasRestricted = typeof restricted?.count === "number" && restricted.count > 0;
  const columns = showAccount ? 4 : 3;
  // The backend publishes a count (and a total) only when the view has a total. Without one, the lines are what the
  // available accounts could list: possibly not all of them, so the side is never called empty.
  const published = typeof data?.totalMinor === "number" && typeof data.count === "number";
  const counted = published ? data.count : undefined;
  const totalLabel = typeof counted === "number" ? interpolate(t("CashFlowSideTotal"), { count: counted }) : t("CashFlowTotalRow");
  return (
    <section aria-labelledby={headingId} className="min-w-0 space-y-2">
      <h4 id={headingId} className="text-sm font-semibold text-foreground">
        {t(side === "receipts" ? "CashFlowReceipts" : "CashFlowPayments")}
      </h4>
      <AccountingTableFrame>
        <Table aria-labelledby={headingId}>
          <TableHeader className="bg-muted/50">
            <TableRow>
              <TableHead scope="col">{t("CashFlowDate")}</TableHead>
              <TableHead scope="col">{t("CashFlowDescription")}</TableHead>
              {showAccount ? <TableHead scope="col">{t("CashFlowAccountColumn")}</TableHead> : null}
              <TableHead scope="col" className="text-end">{t("CashFlowAmountColumn")}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {counted === 0 ? (
              <TableRow>
                <TableCell colSpan={columns} className="text-muted-foreground">{t("CashFlowNoneInSection")}</TableCell>
              </TableRow>
            ) : null}
            {lines.map((line) => (
              <TableRow key={String(line.lineId)}>
                <TableCell className="whitespace-nowrap align-top">{formatCashFlowDate(line.date, locale)}</TableCell>
                <TableCell className="align-top">
                  <div dir="auto">{line.description || "—"}</div>
                  <div className="text-xs text-muted-foreground">{cashFlowFamilyLabel(line.family, t)}</div>
                  {line.reversal || line.transfer ? (
                    <div className="mt-1 flex flex-wrap gap-1">
                      {line.reversal ? <Badge variant="outline">{t("CashFlowReversalTag")}</Badge> : null}
                      {line.transfer ? <Badge variant="outline">{t("CashFlowTransferTag")}</Badge> : null}
                    </div>
                  ) : null}
                </TableCell>
                {showAccount ? (
                  <TableCell className="align-top"><bdi dir="auto">{labels.get(line.accountKey) ?? t("CashFlowNotAvailable")}</bdi></TableCell>
                ) : null}
                <TableCell className="whitespace-nowrap text-end align-top tabular-nums">{formatMoney(line.amountMinor, currency)}</TableCell>
              </TableRow>
            ))}
            {hasRestricted ? (
              <TableRow>
                <TableCell />
                <TableCell className="italic text-muted-foreground">
                  {interpolate(t("CashFlowHiddenLines"), { count: restricted.count })}
                </TableCell>
                {showAccount ? <TableCell /> : null}
                <TableCell className="whitespace-nowrap text-end tabular-nums">{formatMoney(restricted.amountMinor, currency)}</TableCell>
              </TableRow>
            ) : null}
            {published ? null : (
              <TableRow>
                <TableCell colSpan={columns} className="text-amber-800 dark:text-amber-200">{t("CashFlowListIncomplete")}</TableCell>
              </TableRow>
            )}
          </TableBody>
          <TableFooter>
            <TableRow>
              <TableHead scope="row" colSpan={columns - 1} className="font-semibold text-foreground">{totalLabel}</TableHead>
              <TableCell className="whitespace-nowrap text-end font-semibold tabular-nums">
                <Money amountMinor={data?.totalMinor} currency={currency} formatMoney={formatMoney} t={t} />
              </TableCell>
            </TableRow>
          </TableFooter>
        </Table>
      </AccountingTableFrame>
    </section>
  );
}

export function CashFlowStatementView({
  views,
  accounts,
  currency,
  locale,
  t,
  formatMoney,
}: Shared & Readonly<{ views: readonly StatementView[]; accounts: readonly CashFlowAccount[] }>) {
  const filterLabelId = useId();
  const [selectedKey, setSelectedKey] = useState<string>(ALL_KEY);
  // An account that leaves the report (another currency or period) resets the choice to all accounts, so it does not
  // come back selected by itself. State is adjusted during render, as react.dev "You Might Not Need an Effect" advises.
  if (selectedKey !== ALL_KEY && !views.some((candidate) => candidate.key === selectedKey)) setSelectedKey(ALL_KEY);
  const allView = views.find((candidate) => candidate.kind === "all");
  const view = views.find((candidate) => candidate.key === selectedKey) ?? allView ?? views[0];
  if (!view) return null;

  const labels = labelsByKey(allView?.rows ?? view.rows ?? [], t);
  const transfers = transfersByKey(accounts);
  const selectable = views.filter((candidate) => candidate.kind !== "all");
  const isAll = view.kind === "all";
  const shared = { currency, locale, t, formatMoney };
  // One withheld account has nothing to list: its wording replaces the tables, as the per-account sections do.
  const withheldRow = isAll ? undefined : (view.rows ?? []).find((row) => row.status !== "OK");
  const withheldDetail = withheldRow ? cashFlowUnattributedText(withheldRow.unattributed, locale, t) : null;

  return (
    <div className="space-y-4">
      <div className="space-y-1">
        <span id={filterLabelId} className="text-xs font-medium text-muted-foreground">{t("FilterByAccount")}</span>
        {/* No DirectionProvider wraps the app, so Radix needs the reading direction here (Select Root `dir`). */}
        <Select dir={locale === "ar" ? "rtl" : "ltr"} value={view.key} onValueChange={setSelectedKey}>
          <SelectTrigger aria-labelledby={filterLabelId} className="h-9 w-full text-sm sm:w-80">
            <SelectValue />
          </SelectTrigger>
          <SelectContent className="max-h-72">
            {allView ? <SelectItem value={allView.key}>{t("AllAccounts")}</SelectItem> : null}
            {selectable.map((candidate) => (
              <SelectItem key={candidate.key} value={candidate.key}>{optionLabel(candidate, labels, t)}</SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      {withheldRow ? (
        <CashFlowNotice tone="danger">
          <div>{interpolate(t("CashFlowWithheldAccount"), { reason: cashFlowReasonText(withheldRow.reason, t) })}</div>
          {withheldDetail ? <div className="mt-1 text-xs">{withheldDetail}</div> : null}
        </CashFlowNotice>
      ) : (
        <>
          <SummaryTable view={view} labels={labels} transfers={transfers} {...shared} />
          {view.total ? null : (
            <CashFlowNotice tone="danger">
              {interpolate(t("CashFlowTotalWithheld"), { reason: cashFlowReasonText(view.totalWithheldReason, t) })}
            </CashFlowNotice>
          )}
          {isAll ? <p className="text-xs text-muted-foreground">{t("CashFlowGrossNote")}</p> : null}

          <div className="grid gap-4 xl:grid-cols-2">
            <SideTable side="receipts" data={view.receipts} labels={labels} showAccount={isAll} {...shared} />
            <SideTable side="payments" data={view.payments} labels={labels} showAccount={isAll} {...shared} />
          </div>
        </>
      )}
    </div>
  );
}

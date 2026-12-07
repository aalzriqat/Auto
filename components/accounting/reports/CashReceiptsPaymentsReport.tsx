"use client";

import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { interpolate } from "@/lib/i18n/interpolate";
import { amountRow, StatementTable, type StatementRow } from "./CashFlowStatementTable";
import {
  cashFlowFamilyLabel,
  cashFlowReasonText as reasonText,
  formatCashFlowDate as formatUtcDate,
  CashFlowNotice as Notice,
  type CashFlowReport,
  type Translate,
} from "./CashFlowShared";
import { CashFlowStatementView } from "./CashFlowStatementView";
import type { ReportMoneyFormatter } from "./FinancialReportShared";

export { CASH_FLOW_OWN_FAMILY_KEY, CASH_FLOW_REASON_KEY, cashFlowFamilyLabel, type CashFlowReport } from "./CashFlowShared";

/**
 * SCRUM-1045 - Cash receipts and payments (docs/adr/2026-11-29-cash-receipts-and-payments-report.md).
 *
 * Every figure here is returned by `accountingCashFlow.cashReceiptsAndPayments`; this screen only formats and labels
 * them. It adds, subtracts and reclassifies nothing: receipts list the groups' `inMinor`, payments their `outMinor`,
 * and the totals, balances and transfer rows are the server's own fields. A withheld report, account or combined
 * figure is always shown with its reason, never left out.
 *
 * When the server sends `statements` (owner ruling 2026-11-30, comment 26466), the accounts are shown as a statement
 * with an account filter (CashFlowStatementView); without it (an older backend) the per-account sections below remain.
 */
type CashFlowAccount = CashFlowReport["accounts"][number];
type CashFlowGroup = CashFlowAccount["groups"][number];
type CashFlowLine = CashFlowAccount["lines"][number];
type CashFlowCombinedFigures = NonNullable<CashFlowReport["combined"]>;

function groupRows(groups: readonly CashFlowGroup[], side: "in" | "out", t: Translate): StatementRow[] {
  const listed = groups.filter((group) => (side === "in" ? group.inMinor : group.outMinor) !== 0);
  if (listed.length === 0) return [{ kind: "none", id: `${side}-none`, label: t("CashFlowNoneInSection") }];
  return listed.map((group) => ({
    kind: "amount",
    id: `${side}-${group.family}`,
    label: cashFlowFamilyLabel(group.family, t),
    note: group.restricted ? t("CashFlowRestricted") : undefined,
    amountMinor: side === "in" ? group.inMinor : group.outMinor,
  }));
}

function LinesTable({
  lines,
  currency,
  locale,
  t,
  formatMoney,
}: Readonly<{
  lines: readonly CashFlowLine[];
  currency: string;
  locale: string;
  t: Translate;
  formatMoney: ReportMoneyFormatter;
}>) {
  return (
    <details className="rounded-md border border-border">
      <summary className="cursor-pointer px-3 py-2 text-sm font-medium">
        {interpolate(t("CashFlowShowLines"), { count: lines.length })}
      </summary>
      <div className="overflow-x-auto">
        <Table>
          <TableHeader className="bg-muted/50">
            <TableRow>
              <TableHead scope="col">{t("CashFlowDate")}</TableHead>
              <TableHead scope="col">{t("CashFlowSourceColumn")}</TableHead>
              <TableHead scope="col">{t("CashFlowDescription")}</TableHead>
              <TableHead scope="col" className="text-end">{t("CashFlowMoneyIn")}</TableHead>
              <TableHead scope="col" className="text-end">{t("CashFlowMoneyOut")}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {lines.map((line) => (
              <TableRow key={String(line.lineId)}>
                <TableCell className="whitespace-nowrap">{formatUtcDate(line.date, locale)}</TableCell>
                <TableCell>
                  <div>{cashFlowFamilyLabel(line.family, t)}</div>
                  <div className="flex flex-wrap gap-1">
                    {line.reversal ? <Badge variant="outline">{t("CashFlowReversalTag")}</Badge> : null}
                    {line.transfer ? <Badge variant="outline">{t("CashFlowTransferTag")}</Badge> : null}
                  </div>
                </TableCell>
                <TableCell dir="auto">{line.description || "—"}</TableCell>
                <TableCell className="text-end tabular-nums">{line.inMinor !== 0 ? formatMoney(line.inMinor, currency) : ""}</TableCell>
                <TableCell className="text-end tabular-nums">{line.outMinor !== 0 ? formatMoney(line.outMinor, currency) : ""}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
    </details>
  );
}

function accountTitle(account: CashFlowAccount, t: Translate): string {
  if (account.kind === "cash") return t("CashFlowCashAccount");
  if (!account.bankAccountId) return t("CashFlowAllBanks");
  return account.name || t("JournalUnnamedBank");
}

function AccountSection({
  account,
  index,
  currency,
  locale,
  t,
  formatMoney,
}: Readonly<{
  account: CashFlowAccount;
  index: number;
  currency: string;
  locale: string;
  t: Translate;
  formatMoney: ReportMoneyFormatter;
}>) {
  const title = accountTitle(account, t);
  const headingId = `cash-flow-account-${index}`;
  const groups = account.groups ?? [];
  const lines = account.lines ?? [];
  return (
    <section aria-labelledby={headingId} className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <h4 id={headingId} className="text-sm font-semibold text-foreground" dir="auto">{title}</h4>
        <Badge variant="secondary">{account.kind === "cash" ? t("CashFlowKindCash") : t("CashFlowKindBank")}</Badge>
        {account.active === false ? <Badge variant="outline">{t("CashFlowInactive")}</Badge> : null}
        {account.deleted ? <Badge variant="outline">{t("CashFlowDeleted")}</Badge> : null}
      </div>
      {account.status !== "OK" ? (
        <Notice tone="danger">
          <p>{interpolate(t("CashFlowWithheldAccount"), { reason: reasonText(account.reason, t) })}</p>
          {account.unattributed ? (
            <p className="mt-1">
              {typeof account.unattributed.firstDate === "number"
                ? interpolate(t("CashFlowUnattributedDetail"), {
                  count: account.unattributed.count,
                  date: formatUtcDate(account.unattributed.firstDate, locale),
                })
                : interpolate(t("CashFlowUnattributedBeforePeriod"), { count: account.unattributed.count })}
            </p>
          ) : null}
        </Notice>
      ) : (
        <>
          {groups.length === 0 ? <p className="text-sm text-muted-foreground">{t("CashFlowNoMovement")}</p> : null}
          <StatementTable
            caption={title}
            currency={currency}
            t={t}
            formatMoney={formatMoney}
            blocks={[
              { id: "opening", rows: [amountRow("opening", t("CashFlowOpening"), account.openingMinor, true)] },
              {
                id: "receipts",
                heading: t("CashFlowReceipts"),
                rows: [...groupRows(groups, "in", t), amountRow("receipts-total", t("CashFlowTotalReceipts"), account.inMinor, true)],
              },
              {
                id: "payments",
                heading: t("CashFlowPayments"),
                rows: [...groupRows(groups, "out", t), amountRow("payments-total", t("CashFlowTotalPayments"), account.outMinor, true)],
              },
              { id: "closing", rows: [amountRow("closing", t("CashFlowClosing"), account.closingMinor, true)] },
            ]}
          />
          {lines.length > 0 ? (
            <LinesTable lines={lines} currency={currency} locale={locale} t={t} formatMoney={formatMoney} />
          ) : null}
        </>
      )}
    </section>
  );
}

function CombinedSection({
  combined,
  currency,
  t,
  formatMoney,
}: Readonly<{
  combined: CashFlowCombinedFigures | undefined;
  currency: string;
  t: Translate;
  formatMoney: ReportMoneyFormatter;
}>) {
  const title = t("CashFlowCombined");
  return (
    <section aria-labelledby="cash-flow-combined" className="space-y-2">
      <h4 id="cash-flow-combined" className="text-sm font-semibold text-foreground">{title}</h4>
      {combined?.status !== "OK" ? (
        <Notice tone="danger">
          {interpolate(t("CashFlowWithheldCombined"), { reason: reasonText(combined?.reason, t) })}
        </Notice>
      ) : (
        <>
          <p className="text-xs text-muted-foreground">{t("CashFlowCombinedNote")}</p>
          <StatementTable
            caption={title}
            currency={currency}
            t={t}
            formatMoney={formatMoney}
            blocks={[
              { id: "opening", rows: [amountRow("opening", t("CashFlowOpening"), combined.openingMinor, true)] },
              {
                id: "receipts",
                heading: t("CashFlowReceipts"),
                rows: [
                  ...groupRows(combined.groups ?? [], "in", t),
                  amountRow("receipts-total", t("CashFlowTotalReceipts"), combined.inMinor, true),
                ],
              },
              {
                id: "payments",
                heading: t("CashFlowPayments"),
                rows: [
                  ...groupRows(combined.groups ?? [], "out", t),
                  amountRow("payments-total", t("CashFlowTotalPayments"), combined.outMinor, true),
                ],
              },
              {
                id: "transfers",
                rows: [
                  amountRow("transfers-in", t("CashFlowTransfersIn"), combined.transfersInMinor),
                  amountRow("transfers-out", t("CashFlowTransfersOut"), combined.transfersOutMinor),
                  amountRow("transfers-net", t("CashFlowTransfersNet"), combined.transfersNetMinor),
                ],
              },
              { id: "closing", rows: [amountRow("closing", t("CashFlowClosing"), combined.closingMinor, true)] },
            ]}
          />
        </>
      )}
    </section>
  );
}

function hasUnclassified(report: CashFlowReport): boolean {
  const accountGroups = (report.accounts ?? []).flatMap((account) => account.groups ?? []);
  return [...accountGroups, ...(report.combined?.groups ?? [])].some((group) => group.family === "UNCLASSIFIED");
}

export function CashReceiptsPaymentsReport({
  report,
  locale,
  t,
  formatMoney,
}: Readonly<{
  report: CashFlowReport | undefined;
  locale: string;
  t: Translate;
  formatMoney: ReportMoneyFormatter;
}>) {
  if (report === undefined) return <p className="p-8 text-center text-muted-foreground">{t("Loading")}</p>;

  const currency = report.currency;
  const accounts = report.accounts ?? [];
  // Absent when the whole report is withheld or the backend predates the statement view: the sections below remain.
  const statements = report.statements ?? [];
  const showStatements = statements.length > 0 && accounts.length > 0;
  const notYetPosted = report.notYetPosted ?? { count: 0, atLeast: false };

  return (
    <div className="space-y-5">
      <div className="space-y-1">
        <h3 className="text-base font-semibold text-foreground">{t("CashFlowReport")}</h3>
        <p className="text-sm text-muted-foreground">
          {interpolate(t("CashFlowPeriod"), {
            from: formatUtcDate(report.fromDate, locale),
            to: formatUtcDate(report.toDate, locale),
            currency,
          })}
        </p>
        <p className="text-xs text-muted-foreground">{t("CashFlowBasis")}</p>
      </div>

      {report.status !== "OK" ? (
        <Notice tone="danger">
          {interpolate(t("CashFlowWithheldReport"), { reason: reasonText(report.reason, t) })}
        </Notice>
      ) : (
        <>
          {notYetPosted.count > 0 || notYetPosted.atLeast ? (
            <Notice tone="warning">
              {interpolate(t(notYetPosted.atLeast ? "CashFlowNotYetPostedAtLeast" : "CashFlowNotYetPosted"), {
                count: notYetPosted.count,
              })}
            </Notice>
          ) : null}
          {hasUnclassified(report) ? <Notice tone="warning">{t("CashFlowUnclassifiedNotice")}</Notice> : null}

          {accounts.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t("CashFlowNoAccounts")}</p>
          ) : showStatements ? (
            <CashFlowStatementView
              views={statements}
              accounts={accounts}
              currency={currency}
              locale={locale}
              t={t}
              formatMoney={formatMoney}
            />
          ) : (
            accounts.map((account, index) => (
              <AccountSection
                key={account.bankAccountId ? String(account.bankAccountId) : `${account.kind}-${index}`}
                account={account}
                index={index}
                currency={currency}
                locale={locale}
                t={t}
                formatMoney={formatMoney}
              />
            ))
          )}

          {showStatements ? null : (
            <CombinedSection combined={report.combined} currency={currency} t={t} formatMoney={formatMoney} />
          )}
        </>
      )}
    </div>
  );
}

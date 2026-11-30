"use client";

import type { ReactNode } from "react";
import type { FunctionReturnType } from "convex/server";
import type { api } from "@/convex/_generated/api";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCaption, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { dictionaries, type TranslationKey } from "@/lib/i18n/dictionaries";
import { interpolate } from "@/lib/i18n/interpolate";
import { AccountingTableFrame } from "../AccountingTabShared";
import type { ReportMoneyFormatter } from "./FinancialReportShared";

/**
 * SCRUM-1045 - Cash receipts and payments (docs/adr/2026-11-29-cash-receipts-and-payments-report.md).
 *
 * Every figure here is returned by `accountingCashFlow.cashReceiptsAndPayments`; this screen only formats and labels
 * them. It adds, subtracts and reclassifies nothing: receipts list the groups' `inMinor`, payments their `outMinor`,
 * and the totals, balances and transfer rows are the server's own fields. A withheld report, account or combined
 * figure is always shown with its reason, never left out.
 */
export type CashFlowReport = FunctionReturnType<typeof api.accountingCashFlow.cashReceiptsAndPayments>;
type CashFlowAccount = CashFlowReport["accounts"][number];
type CashFlowGroup = CashFlowAccount["groups"][number];
type CashFlowLine = CashFlowAccount["lines"][number];
type CashFlowCombinedFigures = NonNullable<CashFlowReport["combined"]>;
type CashFlowReason = NonNullable<CashFlowReport["reason"]>;
type Translate = (key: TranslationKey) => string;

/** Exhaustive over the server's reason union: a new reason fails typecheck until it has a label. */
export const CASH_FLOW_REASON_KEY: Record<CashFlowReason, TranslationKey> = {
  OVER_LIMIT: "CashFlowReason_OVER_LIMIT",
  PROOF_TOO_LARGE: "CashFlowReason_PROOF_TOO_LARGE",
  UNATTRIBUTED_GL_ACTIVITY: "CashFlowReason_UNATTRIBUTED_GL_ACTIVITY",
  BALANCE_HISTORY_INCOMPLETE: "CashFlowReason_BALANCE_HISTORY_INCOMPLETE",
  CASH_ACCOUNT_AMBIGUOUS: "CashFlowReason_CASH_ACCOUNT_AMBIGUOUS",
  BANK_ACCOUNT_AMBIGUOUS: "CashFlowReason_BANK_ACCOUNT_AMBIGUOUS",
  NOT_RECONCILED: "CashFlowReason_NOT_RECONCILED",
  ACCOUNT_WITHHELD: "CashFlowReason_ACCOUNT_WITHHELD",
  RESET_IN_PROGRESS: "CashFlowReason_RESET_IN_PROGRESS",
  UNAVAILABLE: "CashFlowReason_UNAVAILABLE",
};

/**
 * Families labelled by this report rather than by the journal's `JournalSource_<family>`: the two the report adds
 * (convex/accounting/cashFlowAssembly.ts), and OPENING_BALANCE, whose journal label would repeat the opening row's.
 */
export const CASH_FLOW_OWN_FAMILY_KEY: Record<string, TranslationKey> = {
  OWN_TRANSFER: "CashFlowFamily_OWN_TRANSFER",
  UNCLASSIFIED: "CashFlowFamily_UNCLASSIFIED",
  OPENING_BALANCE: "CashFlowFamily_OPENING_BALANCE",
};

const hasOwn = (record: object, key: string): boolean => Object.prototype.hasOwnProperty.call(record, key);

export function cashFlowFamilyLabel(family: string, t: Translate): string {
  if (hasOwn(CASH_FLOW_OWN_FAMILY_KEY, family)) return t(CASH_FLOW_OWN_FAMILY_KEY[family]);
  const shared = `JournalSource_${family}`;
  if (hasOwn(dictionaries.en, shared)) return t(shared as TranslationKey);
  // A family this screen does not know yet: say so, with the server's code, rather than hide or rename it.
  return interpolate(t("CashFlowFamilyUnknown"), { family });
}

function reasonText(reason: CashFlowReason | undefined, t: Translate): string {
  return reason && hasOwn(CASH_FLOW_REASON_KEY, reason) ? t(CASH_FLOW_REASON_KEY[reason]) : t("CashFlowReasonUnknown");
}

function formatUtcDate(ms: number, locale: string): string {
  return new Intl.DateTimeFormat(locale === "ar" ? "ar-JO" : "en-US", {
    timeZone: "UTC",
    year: "numeric",
    month: "short",
    day: "numeric",
  }).format(new Date(ms));
}

function Notice({ tone, children }: Readonly<{ tone: "warning" | "danger"; children: ReactNode }>) {
  const toneClass = tone === "danger"
    ? "border-rose-200 bg-rose-50 text-rose-800 dark:border-rose-800 dark:bg-rose-950/40 dark:text-rose-200"
    : "border-amber-200 bg-amber-50 text-amber-900 dark:border-amber-900/50 dark:bg-amber-950/40 dark:text-amber-200";
  return (
    <div role={tone === "danger" ? "alert" : "status"} className={`rounded-md border px-3 py-2.5 text-sm ${toneClass}`}>
      {children}
    </div>
  );
}

type StatementRow =
  | { kind: "amount"; id: string; label: string; note?: string; amountMinor: number | undefined; strong?: boolean }
  | { kind: "none"; id: string; label: string };

/** One row group (`tbody`) of a statement; `heading` heads every row in it (scope="rowgroup", WCAG H63). */
type StatementBlock = { id: string; heading?: string; rows: StatementRow[] };

function amountRow(id: string, label: string, amountMinor: number | undefined, strong = false): StatementRow {
  return { kind: "amount", id, label, amountMinor, strong };
}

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

function StatementTable({
  caption,
  blocks,
  currency,
  t,
  formatMoney,
}: Readonly<{
  caption: string;
  blocks: readonly StatementBlock[];
  currency: string;
  t: Translate;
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

          <CombinedSection combined={report.combined} currency={currency} t={t} formatMoney={formatMoney} />
        </>
      )}
    </div>
  );
}

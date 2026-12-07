"use client";

import Link from "next/link";
import { useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { useLanguage } from "@/components/providers/LanguageProvider";
import { MoneySurfaceErrorBoundary } from "@/components/accounting/MoneySurfaceErrorBoundary";
import { isRenderableMoment } from "@/components/applications/cockpit/dealCockpitDate";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { formatMoneyDisplay, moneyDisplayScale, type MoneyLocale } from "@/lib/moneyDisplay";

type HeldCommission = FunctionReturnType<typeof api.commissionHolds.listHeldCommissions>["held"][number];

const DASH = "—";

function money(minor: number | null | undefined, currency: string, locale: MoneyLocale): string {
  if (typeof minor !== "number") return DASH;
  return formatMoneyDisplay(minor / 10 ** moneyDisplayScale(currency), currency, locale);
}

function saleDate(value: number | undefined, locale: MoneyLocale): string {
  if (!isRenderableMoment(value)) return DASH;
  return new Intl.DateTimeFormat(locale === "ar" ? "ar-JO" : "en-GB", { dateStyle: "medium", numberingSystem: "latn" })
    .format(new Date(value));
}

type PanelProps = Readonly<{ orgId: Id<"organizations">; canOpenSale: boolean }>;

/**
 * SCRUM-968: commissions payroll holds until the customer settles the sale invoice. Read-only; the server decides which
 * commission is held, why, and what is still owed (`commissionHolds.listHeldCommissions`, VIEW_PAYROLL). Mount only
 * inside the payroll page's `view:payroll` guard. Precedent: OpeningCommissionLiabilitiesPanel.
 * `canOpenSale` is the parent's view:sales check: the "open sale" link goes to the deal page, which is guarded on
 * view:sales, so without it the row shows no link (and no link column) rather than one that leads to a refusal.
 */
export function HeldCommissionsPanel({ orgId, canOpenSale }: PanelProps) {
  const { t, locale } = useLanguage();
  const result = useQuery(api.commissionHolds.listHeldCommissions, { orgId });
  const held: HeldCommission[] = result?.held ?? [];

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t("HeldCommissionsTitle")}</CardTitle>
        <p className="text-sm text-muted-foreground">{t("HeldCommissionsDesc")}</p>
      </CardHeader>
      <CardContent className="space-y-3">
        {result === undefined ? (
          <p role="status" className="text-sm text-muted-foreground">{t("HeldCommissionsLoading")}</p>
        ) : held.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t("HeldCommissionsEmpty")}</p>
        ) : (
          <div className="overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t("HeldCommissionsSalesperson")}</TableHead>
                  <TableHead>{t("HeldCommissionsSaleDate")}</TableHead>
                  <TableHead className="text-end">{t("HeldCommissionsAmount")}</TableHead>
                  <TableHead className="text-end">{t("HeldCommissionsOutstanding")}</TableHead>
                  <TableHead>{t("HeldCommissionsReason")}</TableHead>
                  {canOpenSale && <TableHead><span className="sr-only">{t("HeldCommissionsOpenSale")}</span></TableHead>}
                </TableRow>
              </TableHeader>
              <TableBody>
                {held.map((row) => (
                  <TableRow key={`${row.saleId}:${row.salespersonId}`}>
                    <TableCell>{row?.salespersonName || DASH}</TableCell>
                    <TableCell><bdi dir="ltr" className="tabular-nums">{saleDate(row?.saleDate, locale)}</bdi></TableCell>
                    <TableCell className="text-end">
                      <bdi dir="ltr" className="tabular-nums">{money(row?.commissionMinor, row?.currency ?? "", locale)}</bdi>
                    </TableCell>
                    <TableCell className="text-end">
                      <bdi dir="ltr" className="tabular-nums">{money(row?.invoiceOutstandingMinor, row?.currency ?? "", locale)}</bdi>
                    </TableCell>
                    <TableCell className="text-sm">{t(`HeldCommissionReason_${row.reason}`)}</TableCell>
                    {canOpenSale && (
                      <TableCell>
                        <Link className="text-sm text-primary underline-offset-4 hover:underline" href={`/${orgId}/sales/${row.saleId}/deal`}>
                          {t("HeldCommissionsOpenSale")}
                        </Link>
                      </TableCell>
                    )}
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        )}
        {result?.truncated ? <p role="note" className="text-sm text-muted-foreground">{t("HeldCommissionsTruncated")}</p> : null}
      </CardContent>
    </Card>
  );
}

/** The panel behind its own error boundary, so a failed read shows a localized line instead of taking the payroll page down. */
export function HeldCommissionsSection({ orgId, canOpenSale }: PanelProps) {
  const { t } = useLanguage();
  return (
    <MoneySurfaceErrorBoundary key={orgId} fallback={<p role="alert" className="text-sm text-destructive">{t("HeldCommissionsLoadFailed")}</p>}>
      <HeldCommissionsPanel orgId={orgId} canOpenSale={canOpenSale} />
    </MoneySurfaceErrorBoundary>
  );
}

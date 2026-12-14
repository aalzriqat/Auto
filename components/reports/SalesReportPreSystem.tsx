"use client";

import type { FunctionReturnType } from "convex/server";
import type { api } from "@/convex/_generated/api";
import { formatMoneyDisplay, moneyDisplayScale, type MoneyLocale } from "@/lib/moneyDisplay";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";

type SalesReport = NonNullable<FunctionReturnType<typeof api.reports.getSalesAndProfitReport>>;
type PreSystemResult = SalesReport["preSystemResult"];
export type AvailablePreSystemResult = Extract<NonNullable<PreSystemResult>, { status: "AVAILABLE" }>;

/**
 * SCRUM-997 part D. The pre-system result is one separate figure of the period. It belongs to no salesperson, so a
 * salesperson filter hides it, and it is never added into the sale-row totals (they keep agreeing with 4100/5100).
 * WITHHELD and NONE draw nothing, and an absent field (an older backend) draws nothing either.
 */
export function visiblePreSystemResult(result: PreSystemResult | undefined, salespersonFilterActive: boolean): NonNullable<PreSystemResult> | null {
  if (salespersonFilterActive || !result) return null;
  return result.status === "AVAILABLE" || result.status === "UNAVAILABLE" ? result : null;
}

const toMajor = (result: AvailablePreSystemResult): number => result.amountMinor / 10 ** moneyDisplayScale(result.currency);

/**
 * Net after commissions plus the pre-system result, in the result's currency. `netAfterCommissions` is null when that
 * figure is incomplete or not served, and then no combined total exists.
 */
export function netIncludingPreSystem(result: AvailablePreSystemResult, netAfterCommissions: number | null): number | null {
  if (netAfterCommissions === null || !Number.isFinite(netAfterCommissions)) return null;
  const factor = 10 ** moneyDisplayScale(result.currency);
  return Math.round((netAfterCommissions + toMajor(result)) * factor) / factor;
}

/** The one extra export row, under the sale rows' own column names so the file stays rectangular. */
export function preSystemCsvRow(
  result: AvailablePreSystemResult, t: (key: string) => string, saleColumns: string[], vehicleColumn: string, dateColumn: string,
): Record<string, unknown> {
  const row: Record<string, unknown> = Object.fromEntries(saleColumns.map((column) => [column, ""]));
  row[dateColumn] = new Date(result.windowEnd).toISOString();
  row[vehicleColumn] = t("ReportPreSystemResultTitle");
  row.currency = result.currency;
  row[t("ReportPreSystemResultTitle")] = toMajor(result);
  return row;
}

export function SalesReportPreSystem({ result, netAfterCommissions, locale, t }: Readonly<{
  result: NonNullable<PreSystemResult>;
  netAfterCommissions: number | null;
  locale: MoneyLocale;
  t: (key: string) => string;
}>) {
  if (result.status === "UNAVAILABLE") {
    return <p className="text-sm text-muted-foreground">{t("ReportPreSystemUnavailable")}</p>;
  }
  if (result.status !== "AVAILABLE") return null;
  const combined = netIncludingPreSystem(result, netAfterCommissions);
  const dates = (t("ReportPreSystemWindow") || "")
    .replace("{start}", new Date(result.windowStart).toLocaleDateString())
    .replace("{end}", new Date(result.windowEnd).toLocaleDateString());
  return (
    <div className="grid gap-4 mb-4 md:grid-cols-2">
      <Card className="print-shadow-none border print:border-gray-200">
        <CardHeader className="space-y-0 pb-2">
          <CardTitle className="text-sm font-medium">{t("ReportPreSystemResultTitle")}</CardTitle>
          <p className="text-xs text-muted-foreground">{dates}</p>
        </CardHeader>
        <CardContent className="space-y-1">
          <div className="text-2xl font-bold" dir="ltr">{formatMoneyDisplay(toMajor(result), result.currency, locale)}</div>
          {result.basis === "NET_ONLY" && <p className="text-xs text-muted-foreground">{t("ReportPreSystemNetOnlyNote")}</p>}
        </CardContent>
      </Card>
      {combined !== null && (
        <Card className="print-shadow-none border print:border-gray-200">
          <CardHeader className="space-y-0 pb-2">
            <CardTitle className="text-sm font-medium">{t("ReportPreSystemNetPeriod")}</CardTitle>
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold" dir="ltr">{formatMoneyDisplay(combined, result.currency, locale)}</div>
          </CardContent>
        </Card>
      )}
    </div>
  );
}

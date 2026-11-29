"use client";

import { useLanguage } from "@/components/providers/LanguageProvider";
import { interpolate } from "@/lib/i18n/interpolate";
import { PRE_SYSTEM_COST_CODE, PRE_SYSTEM_SALES_CODE, RETAINED_EARNINGS_CODE } from "@/lib/preSystemRecognition";
import { NET_RESULT_ACCOUNT_CODE, enteredProfitMinor, type EnteredFigures } from "./preSystemEntry";
import type { MinorFormatter } from "./preSystemShared";

type JournalLine = { key: string; label: string; debit: number | null; credit: number | null };

/**
 * SCRUM-997: the journal the posting rule would write for the typed figures, before anything is sent. With sales and
 * cost: Dr 3100 margin, Dr 5190 cost, Cr 4190 sales. With the net result only: Dr 3100 net, Cr "Net Result of Deals
 * Before System Start" net. The amounts are the typed ones; the margin is the backend's rule. Nothing is computed that
 * the backend does not compute again.
 */
export function PreSystemJournalPreview({ figures, format, dated }: Readonly<{
  figures: EnteredFigures; format: MinorFormatter; dated: string;
}>) {
  const { t } = useLanguage();
  const lines = journalLines(figures, t);
  if (lines === null) {
    return <p className="text-muted-foreground">{t(figures.mode === "net" ? "PreSystemPreviewEmptyNet" : "PreSystemPreviewEmpty")}</p>;
  }
  return (
    <>
      <table className="w-full text-sm">
        <thead className="text-xs text-muted-foreground">
          <tr>
            <th scope="col" className="py-1 text-start font-medium">{t("PreSystemJournalAccount")}</th>
            <th scope="col" className="py-1 text-end font-medium">{t("PreSystemJournalDebit")}</th>
            <th scope="col" className="py-1 text-end font-medium">{t("PreSystemJournalCredit")}</th>
          </tr>
        </thead>
        <tbody>
          {lines.map((line) => (
            <tr key={line.key} className="border-t border-border">
              <td className="py-1.5 pe-2"><bdi>{line.label}</bdi></td>
              <td className="py-1.5 text-end tabular-nums"><bdi>{line.debit === null ? "" : format(line.debit)}</bdi></td>
              <td className="py-1.5 ps-2 text-end tabular-nums"><bdi>{line.credit === null ? "" : format(line.credit)}</bdi></td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="text-xs text-muted-foreground">{dated}</p>
    </>
  );
}

function journalLines(figures: EnteredFigures, t: (key: string) => string): JournalLine[] | null {
  const profit = enteredProfitMinor(figures);
  if (profit === null) return null;
  if (figures.mode === "net") {
    const name = t("PreSystemLineNetResult");
    return [
      { key: "retained", label: interpolate(t("PreSystemLineRetainedNet"), { code: RETAINED_EARNINGS_CODE }), debit: profit, credit: null },
      { key: "net", label: NET_RESULT_ACCOUNT_CODE ? `${NET_RESULT_ACCOUNT_CODE} ${name}` : name, debit: null, credit: profit },
    ];
  }
  if (figures.salesMinor === null || figures.costMinor === null) return null;
  return [
    { key: "retained", label: interpolate(t("PreSystemLineRetained"), { code: RETAINED_EARNINGS_CODE }), debit: profit, credit: null },
    { key: "cost", label: interpolate(t("PreSystemLineCost"), { code: PRE_SYSTEM_COST_CODE }), debit: figures.costMinor, credit: null },
    { key: "sales", label: interpolate(t("PreSystemLineSales"), { code: PRE_SYSTEM_SALES_CODE }), debit: null, credit: figures.salesMinor },
  ];
}

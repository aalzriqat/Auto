import type { HandoverExpectedCosts } from "./types";

/**
 * Desktop column headings over a cost list (SCRUM-372). Hidden from assistive
 * technology because every row still carries its own (visually hidden) labels:
 * a screen reader hears "Expected · 250.000" per row, not a table it has to
 * map back. Below `md` the rows are cards with visible labels and this is gone.
 */
export function CostColumnHeadings({
  expectedLabel,
  t,
}: Readonly<{ expectedLabel: string; t: (key: string) => string }>) {
  return (
    <div
      aria-hidden
      className="hidden gap-x-4 px-3 text-xs font-medium text-muted-foreground md:grid md:grid-cols-[minmax(0,1fr)_auto]"
    >
      <span>{t("CostTypeLabel")}</span>
      <span className="grid w-56 grid-cols-2 gap-x-3 text-end">
        <span>{expectedLabel}</span>
        <span>{t("CostActual")}</span>
      </span>
    </div>
  );
}

/**
 * The "expected" figure of the totals row. From the finance company's frozen
 * policy when the deal carries one — a deal that configures nothing says so
 * rather than showing a zero. Without a checklist (older payloads) the lines'
 * own estimates stand in, in the deal's denomination.
 *
 * Its own component only so the panel stays inside Sonar's cognitive-
 * complexity budget (S3776, 20 > 15 on the nested ternary this replaces);
 * what is shown, and when, did not move.
 */
export function ExpectedTotal({
  expected,
  estimatedTotalMinor,
  denominationCode,
  money,
  t,
}: Readonly<{
  expected: HandoverExpectedCosts | null;
  /** `summary.estimatedTotalMinor` — the lines' own estimates, summed server-side. */
  estimatedTotalMinor: number;
  denominationCode: string;
  money: (minor: number, currency: string) => string;
  t: (key: string) => string;
}>) {
  if (!expected) {
    return (
      <bdi className="tabular-nums" dir="ltr">
        {money(estimatedTotalMinor, denominationCode)}
      </bdi>
    );
  }
  if (expected.expectedTotalMinor === null) {
    // "Not configured" and "configured but unreadable" are different facts;
    // only the second is a defect somebody has to fix.
    return expected.expectedTotalReason === "UNSAFE_AMOUNT" ? (
      <span
        className="font-normal text-amber-700 dark:text-amber-400"
        data-testid="deal-handover-expected-total-unreadable"
      >
        {t("CostsExpectedTotalUnreadable")}
      </span>
    ) : (
      <span className="font-normal text-muted-foreground">
        {t("FactUnavailable")}
      </span>
    );
  }
  return (
    <bdi className="tabular-nums" dir="ltr">
      {money(expected.expectedTotalMinor, expected.currency)}
    </bdi>
  );
}

/** The note shown in place of an undo button the viewer may not use on a RECONCILED line. */
export function ReconciledHandoff({
  feeId,
  t,
}: Readonly<{ feeId: string; t: (key: string) => string }>) {
  return (
    <span
      className="text-xs text-muted-foreground"
      data-testid={`deal-handover-cost-${feeId}-reconciled-handoff`}
    >
      {t("ReconciledNeedsAccountant")}
    </span>
  );
}

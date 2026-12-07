import type { HandoverCostLine } from "./types";

/**
 * What the check is of: expected, actual and the gap between them. Shown on the
 * execution-fee row and kept on screen inside its reconcile form, so the person
 * writing the evidence note is looking at the figures they are vouching for.
 */
export function FeeFigures({
  expectedMinor,
  actual,
  currency,
  money,
  t,
  actualTestId,
  varianceTestId,
}: Readonly<{
  expectedMinor: number | null;
  /** The recorded actual and the currency it was recorded in; absent until one is. */
  actual: { minor: number; currency: string } | undefined;
  /** The deal's denomination — the expectation is always in it. */
  currency: string;
  money: (minor: number, currency: string) => string;
  t: (key: string) => string;
  actualTestId?: string;
  varianceTestId: string;
}>) {
  return (
    <>
      <dl className="grid w-fit grid-cols-[auto_auto] gap-x-3 text-end text-xs">
        <dt className="text-muted-foreground">{t("CostExpected")}</dt>
        <dd className="tabular-nums">
          {expectedMinor === null ? (
            <span className="text-amber-700 dark:text-amber-400">
              {t("CostExpectedUnreadable")}
            </span>
          ) : (
            <bdi dir="ltr">{money(expectedMinor, currency)}</bdi>
          )}
        </dd>
        <dt className="text-muted-foreground">{t("CostActual")}</dt>
        <dd
          className="font-semibold tabular-nums text-money-out"
          data-testid={actualTestId}
        >
          {actual === undefined ? (
            <span className="font-normal text-muted-foreground">
              {t("CostNotRecorded")}
            </span>
          ) : (
            <bdi dir="ltr">{money(actual.minor, actual.currency)}</bdi>
          )}
        </dd>
      </dl>
      <FeeVariance
        expectedMinor={expectedMinor}
        actual={actual}
        currency={currency}
        money={money}
        t={t}
        testId={varianceTestId}
      />
    </>
  );
}

/**
 * The gap between an expectation and what was recorded, in words with its
 * amount ("Actual is higher than expected by 250 JOD"). Nothing is drawn when
 * either side is missing or the two are in different currencies: a gap between
 * two denominations is not a number.
 */
export function FeeVariance({
  expectedMinor,
  actual,
  currency,
  money,
  t,
  testId,
}: Readonly<{
  expectedMinor: number | null;
  actual: { minor: number; currency: string } | undefined;
  currency: string;
  money: (minor: number, currency: string) => string;
  t: (key: string) => string;
  testId: string;
}>) {
  const variance =
    expectedMinor === null ||
    actual === undefined ||
    actual.currency !== currency
      ? null
      : actual.minor - expectedMinor;
  if (variance === null) return null;
  return (
    <p
      className={`text-xs ${variance === 0 ? "text-muted-foreground" : "font-medium text-amber-700 dark:text-amber-400"}`}
      data-testid={testId}
    >
      {variance === 0 ? (
        t("ReconcileVarianceNone")
      ) : (
        <>
          {t(variance > 0 ? "ReconcileVarianceOver" : "ReconcileVarianceUnder")}{" "}
          <bdi dir="ltr" className="tabular-nums">
            {money(Math.abs(variance), currency)}
          </bdi>
        </>
      )}
    </p>
  );
}

/**
 * What a generic cost line's check is of: its estimate (when it has one), its
 * actual and the stated gap. Kept on screen inside the line's reconcile form so
 * the person writing the note is looking at the figures they are vouching for.
 */
export function LineFigures({
  line,
  money,
  t,
  varianceTestId,
}: Readonly<{
  line: HandoverCostLine;
  money: (minor: number, currency: string) => string;
  t: (key: string) => string;
  varianceTestId: string;
}>) {
  const actual =
    line.actualAmountMinor === undefined
      ? undefined
      : { minor: line.actualAmountMinor, currency: line.currency };
  return (
    <>
      <dl className="grid w-fit grid-cols-[auto_auto] gap-x-3 text-end text-xs">
        <dt className="text-muted-foreground">{t("CostEstimated")}</dt>
        <dd className="tabular-nums">
          {line.estimatedAmountMinor === undefined ? (
            <span className="text-muted-foreground">
              {t("FactUnavailable")}
            </span>
          ) : (
            <bdi dir="ltr">
              {money(line.estimatedAmountMinor, line.currency)}
            </bdi>
          )}
        </dd>
        <dt className="text-muted-foreground">{t("CostActual")}</dt>
        <dd className="font-semibold tabular-nums text-money-out">
          {actual === undefined ? (
            <span className="font-normal text-muted-foreground">
              {t("CostNotRecorded")}
            </span>
          ) : (
            <bdi dir="ltr">{money(actual.minor, actual.currency)}</bdi>
          )}
        </dd>
      </dl>
      <FeeVariance
        expectedMinor={line.estimatedAmountMinor ?? null}
        actual={actual}
        currency={line.currency}
        money={money}
        t={t}
        testId={varianceTestId}
      />
    </>
  );
}

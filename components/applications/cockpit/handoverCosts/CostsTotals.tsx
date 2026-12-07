import type {
  HandoverExpectedCosts,
  HandoverCostsData,
  HandoverCostsDenomination,
} from "./types";
import { ExpectedTotal } from "./CostListParts";

export function CostsTotals({
  costs,
  expected,
  denomination,
  money,
  t,
}: Readonly<{
  costs: HandoverCostsData;
  expected: HandoverExpectedCosts | null;
  denomination: HandoverCostsDenomination;
  money: (minor: number, currency: string) => string;
  t: (key: string) => string;
}>) {
  return costs.summary === null ? (
    <p
      className="text-xs text-amber-700 dark:text-amber-400"
      data-testid="deal-handover-costs-mixed"
    >
      {t(
        costs.summaryUnavailable?.reason === "UNSAFE_AMOUNT"
          ? "HandoverCostsUnreadableAmount"
          : "HandoverCostsMixedCurrency",
      )}
      {costs.summaryUnavailable &&
        costs.summaryUnavailable.reason === "MIXED_DENOMINATION" && (
          <>
            {" "}
            (
            <bdi dir="ltr">
              {costs.summaryUnavailable.lineCurrencies.join(", ")}
            </bdi>
            {" / "}
            <bdi dir="ltr">{costs.summaryUnavailable.dealCurrency}</bdi>)
          </>
        )}
    </p>
  ) : (
    <dl
      className="grid grid-cols-2 gap-x-6 gap-y-1 text-sm sm:grid-cols-3"
      data-testid="deal-handover-costs-totals"
    >
      <div>
        <dt className="text-xs text-muted-foreground">
          {t("CostsExpectedTotal")}
        </dt>
        <dd className="font-medium">
          <ExpectedTotal
            expected={expected}
            estimatedTotalMinor={costs.summary.estimatedTotalMinor}
            denominationCode={denomination.code}
            money={money}
            t={t}
          />
        </dd>
      </div>
      <div>
        <dt className="text-xs text-muted-foreground">
          {t("CostsActualTotal")}
        </dt>
        <dd className="font-medium">
          <bdi className="tabular-nums" dir="ltr">
            {money(costs.summary.actualTotalMinor, denomination.code)}
          </bdi>
        </dd>
      </div>
      {expected?.differenceMinor !== null &&
        expected?.differenceMinor !== undefined && (
          <div data-testid="deal-handover-costs-difference">
            <dt className="text-xs text-muted-foreground">
              {t("CostsDifference")}
            </dt>
            <dd className="font-medium">
              <bdi className="tabular-nums" dir="ltr">
                {money(expected.differenceMinor, expected.currency)}
              </bdi>
              <span className="ms-1.5 text-xs font-normal text-muted-foreground">
                {t("CostsDifferenceNote")}
              </span>
            </dd>
          </div>
        )}
      {costs.summary.linesAwaitingActual > 0 && (
        <div>
          <dt className="text-xs text-muted-foreground">
            {t("CostsAwaitingActual")}
          </dt>
          <dd className="font-medium text-amber-700 dark:text-amber-400">
            <bdi>{costs.summary.linesAwaitingActual}</bdi>
          </dd>
        </div>
      )}
    </dl>
  );
}

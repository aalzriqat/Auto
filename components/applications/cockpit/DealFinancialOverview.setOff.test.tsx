/**
 * SCRUM-1068 D11: the overview's "received from the finance company" figure states the part of it settled by
 * set-off (no cash moved), in both languages, and adds nothing when no set-off is on the books.
 */
import { afterEach, describe, expect, test } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import { salesAr, salesEn } from "@/lib/i18n/domains/sales";
import { DealFinancialOverview, type FinancialSummaryData } from "./DealFinancialOverview";

const tEn = (key: string) => (salesEn as Record<string, string>)[key] ?? key;
const tAr = (key: string) => (salesAr as Record<string, string>)[key] ?? key;
const money = (minor: number, currency: string) => `${(minor / 1000).toLocaleString("en-US")} ${currency}`;

/** A confirmed receipt of 10,850 against an approved purchase amount of 10,850 (server-shaped). */
const summary: FinancialSummaryData = {
  currency: "JOD",
  customerSalePrice: { amountMinor: 12_000_000, basis: "TARGET_SELLING_AMOUNT" },
  approvedPurchaseAmountMinor: 10_850_000,
  customerPaidToDealer: { heldDepositMinor: 500_000, totalMinor: 500_000 },
  customerGapCashPlannedMinor: null,
  customerGapToFinanceCompanyPlannedMinor: null,
  customerGapToFinanceCompanyUnconfirmedMinor: null,
  customerFirstPaymentMinor: 1_000_000,
  financier: {
    receivedMinor: 10_850_000,
    fundedPortionMinor: 9_222_500,
    outstanding: { state: "COLLECTED", amountMinor: 0, basis: "RECEIVABLE" },
  },
  dealerOutlay: {
    plannedContributionMinor: 1_650_000,
    recordedCostsMinor: 150_000,
    recordedCostsReason: null,
    awaitingActuals: 0,
    knownCommittedMinor: 1_800_000,
    expectedCostsRemainingMinor: 0,
    expectedCostsReason: null,
    totalExpectedMinor: 1_800_000,
    aggregateReason: null,
  },
  supplier: { consigned: false, direction: "DEALERSHIP_OWES", amountMinor: 0, route: "THROUGH_DEALERSHIP" },
  unreadable: [],
  profit: {
    available: true,
    basis: "MANAGEMENT_ESTIMATE",
    amountMinor: 1_250_000,
    currency: "JOD",
    classification: "ESTIMATED_AWAITING_SETTLEMENT",
    postable: false,
    lines: [],
  },
};

afterEach(cleanup);

describe("SCRUM-1068 D11 overview: the received figure and a set-off", () => {
  test.each([
    ["en", tEn, salesEn],
    ["ar", tAr, salesAr],
  ] as const)("%s: a received figure part-settled by set-off says how much, and no note without one", (_l, t, dictionary) => {
    render(<DealFinancialOverview summary={summary} money={money} setOffMinor={1_200_000} t={t} />);
    const fact = screen.getByTestId("overview-financier-received");
    const note = `${dictionary.OverviewFinancierReceivedNote} · ${dictionary.OverviewFinancierSetOffNote}: 1,200 JOD`;
    expect(within(fact).getByText((_, element) => element?.tagName === "SPAN" && element.textContent === note)).toBeTruthy();
    // The amount reads left to right inside Arabic text, isolated like every figure on the screen.
    const amount = within(fact).getByTestId("overview-financier-set-off");
    expect(amount.tagName).toBe("BDI");
    expect(amount.getAttribute("dir")).toBe("ltr");
    expect(amount.textContent).toBe("1,200 JOD");
    cleanup();
    render(<DealFinancialOverview summary={summary} money={money} setOffMinor={0} t={t} />);
    expect(
      within(screen.getByTestId("overview-financier-received")).getByText(dictionary.OverviewFinancierReceivedNote),
    ).toBeTruthy();
    expect(screen.queryByTestId("overview-financier-set-off")).toBeNull();
  });
});

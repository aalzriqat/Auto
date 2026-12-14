import React from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { Tabs } from "@/components/ui/tabs";
import { LanguageProvider } from "../providers/LanguageProvider";
import { SalesReportTab, type SalesReportTabProps } from "./SalesReportTab";
import { dictionaries } from "@/lib/i18n/dictionaries";

const { en, ar } = dictionaries;

const csv = vi.hoisted(() => ({ rows: undefined as Array<Record<string, unknown>> | undefined }));
vi.mock("@/lib/utils/export", () => ({
  downloadCSV: (rows: Array<Record<string, unknown>>) => { csv.rows = rows; },
}));

const state = vi.hoisted(() => ({ locale: "en" }));
beforeEach(() => {
  state.locale = "en";
  csv.rows = undefined;
  vi.stubGlobal("localStorage", { getItem: () => state.locale, setItem: () => {} });
});
afterEach(() => vi.unstubAllGlobals());

const SALE = {
  _id: "sale-a", saleDate: 1794009600000, salePrice: 12100, currency: "JOD", includedInTotals: true,
  recognizedRevenue: 1885, totalCost: 751.3, netProfit: 1133.7, commissionsTotal: 110, netProfitAfterCommissions: 1023.7,
  profitLines: [],
};
const AVAILABLE = {
  status: "AVAILABLE", amountMinor: 3707700, currency: "JOD", windowStart: 1793491200000, windowEnd: 1796083200000,
  recognitionCount: 1, basis: "NET_ONLY",
} as const;

function tabProps(over: { preSystemResult?: unknown; incomplete?: number; unknown?: number; salesperson?: string; commissions?: boolean }): SalesReportTabProps {
  const showCommissions = over.commissions ?? true;
  const report = {
    figureBasis: "DEAL_MANAGEMENT_NET_V2", totalRevenue: 1885, totalCost: 751.3, totalProfit: 1133.7,
    totalCommissions: showCommissions ? 110 : null, commissionIncompleteSaleCount: over.incomplete ?? 0,
    sales: [SALE], preSystemResult: over.preSystemResult,
  };
  return {
    t: (key) => (state.locale === "ar" ? ar : en)[key as keyof typeof en] ?? key,
    format: (amount) => `${amount} JOD`,
    permissionsLoading: false, canSeeCost: true, startDate: 1793491200000, endDate: 1796083200000,
    selectedSalesperson: over.salesperson ?? "all",
    salesReport: report as unknown as SalesReportTabProps["salesReport"],
    salesReportRequiresUpdate: false,
    filteredSales: [SALE] as unknown as SalesReportTabProps["filteredSales"],
    filteredRevenue: 1885, filteredCost: 751.3, filteredProfit: 1133.7, filteredNetAfterCommissions: 1023.7,
    filteredUnknownMargin: over.unknown ?? 0, showCommissions, rangeProblem: null, handlePrint: () => {},
    dateFilterProps: {
      rangeProblem: null, startDateStr: "2026-11-01", endDateStr: "2026-11-30", setStartDateStr: () => {}, setEndDateStr: () => {},
      selectedSalesperson: over.salesperson ?? "all", setSelectedSalesperson: () => {}, salespersonOptions: [],
    },
  };
}

function show(over: Parameters<typeof tabProps>[0]) {
  return render(<LanguageProvider><Tabs defaultValue="sales"><SalesReportTab {...tabProps(over)} /></Tabs></LanguageProvider>);
}

test("AVAILABLE shows the labelled pre-system amount, the window and the combined net total", () => {
  show({ preSystemResult: AVAILABLE });
  expect(screen.getByText("Pre-system result (deals before AutoFlow)")).toBeTruthy();
  expect(screen.getByText(/3,707\.7 JOD|3,707\.700 JOD/)).toBeTruthy();
  expect(screen.getByText("Net profit for the period including pre-system result")).toBeTruthy();
  // 1023.7 + 3707.7 = 4731.4, from the same figures the cards show
  expect(screen.getByText(/4,731\.4 JOD|4,731\.400 JOD/)).toBeTruthy();
  // the sale-row figures are untouched
  expect(screen.getAllByText("1133.7 JOD").length).toBeGreaterThanOrEqual(1);
  expect(screen.getAllByText("1023.7 JOD").length).toBeGreaterThanOrEqual(1);
});

test("NET_ONLY adds the short note; other bases do not", () => {
  const first = show({ preSystemResult: AVAILABLE });
  expect(screen.getByText("Sales and cost of these deals are not shown; only their net result was entered.")).toBeTruthy();
  first.unmount();
  show({ preSystemResult: { ...AVAILABLE, basis: "SALES_AND_COST" } });
  expect(screen.queryByText(/only their net result was entered/)).toBeNull();
});

test.each([
  ["a commission-incomplete sale", { incomplete: 1 }],
  ["an unknown-margin sale", { unknown: 1 }],
  ["no commission view", { commissions: false }],
])("the combined total is hidden for %s, the pre-system line stays", (_name, over) => {
  show({ preSystemResult: AVAILABLE, ...over });
  expect(screen.getByText("Pre-system result (deals before AutoFlow)")).toBeTruthy();
  expect(screen.queryByText("Net profit for the period including pre-system result")).toBeNull();
});

test("a salesperson filter hides the pre-system line and the combined total", () => {
  show({ preSystemResult: AVAILABLE, salesperson: "Sam" });
  expect(screen.queryByText("Pre-system result (deals before AutoFlow)")).toBeNull();
  expect(screen.queryByText("Net profit for the period including pre-system result")).toBeNull();
  expect(screen.queryByText(/3,707/)).toBeNull();
});

test.each([[{ status: "WITHHELD" }], [{ status: "NONE" }], [undefined]])("%j shows nothing at all", (preSystemResult) => {
  const view = show({ preSystemResult });
  expect(screen.queryByText(/[Pp]re-system/)).toBeNull();
  expect(view.container.textContent).not.toMatch(/WITHHELD|NONE/);
});

test("UNAVAILABLE shows a muted note and never the raw reason code", () => {
  const view = show({ preSystemResult: { status: "UNAVAILABLE", reason: "ROWS_DISAGREE" } });
  expect(screen.getByText("Pre-system result can't be shown for this period")).toBeTruthy();
  expect(view.container.textContent).not.toMatch(/ROWS_DISAGREE/);
  expect(screen.queryByText("Net profit for the period including pre-system result")).toBeNull();
});

test("UNAVAILABLE is also hidden under a salesperson filter", () => {
  show({ preSystemResult: { status: "UNAVAILABLE", reason: "READ_LIMIT" }, salesperson: "Sam" });
  expect(screen.queryByText("Pre-system result can't be shown for this period")).toBeNull();
});

test("CSV export adds one separate labelled pre-system row and leaves the sale rows alone", () => {
  show({ preSystemResult: AVAILABLE });
  fireEvent.click(screen.getByRole("button", { name: /Export CSV/i }));
  expect(csv.rows).toHaveLength(2);
  const [saleRow, preRow] = csv.rows ?? [];
  expect(Object.values(saleRow)).not.toContain(3707.7);
  expect(Object.values(preRow)).toContain("Pre-system result (deals before AutoFlow)");
  expect(Object.values(preRow)).toContain(3707.7);
});

test("CSV export has no pre-system row under a salesperson filter or when not AVAILABLE", () => {
  const first = show({ preSystemResult: AVAILABLE, salesperson: "Sam" });
  fireEvent.click(screen.getByRole("button", { name: /Export CSV/i }));
  expect(csv.rows).toHaveLength(1);
  first.unmount();
  show({ preSystemResult: { status: "NONE" } });
  fireEvent.click(screen.getByRole("button", { name: /Export CSV/i }));
  expect(csv.rows).toHaveLength(1);
});

test("Arabic renders the same lines in Arabic", () => {
  state.locale = "ar";
  show({ preSystemResult: AVAILABLE });
  expect(screen.getByText(ar.ReportPreSystemResultTitle)).toBeTruthy();
  expect(screen.getByText(ar.ReportPreSystemNetPeriod)).toBeTruthy();
  expect(screen.getByText(ar.ReportPreSystemNetOnlyNote)).toBeTruthy();
});

test("every new string exists in English and Arabic and the Arabic differs from the English", () => {
  for (const key of ["ReportPreSystemResultTitle", "ReportPreSystemNetPeriod", "ReportPreSystemNetOnlyNote", "ReportPreSystemUnavailable", "ReportPreSystemWindow"] as const) {
    expect(en[key as keyof typeof en]).toBeTruthy();
    expect(ar[key as keyof typeof ar]).toBeTruthy();
    expect(ar[key as keyof typeof ar]).not.toBe(en[key as keyof typeof en]);
  }
});

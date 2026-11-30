/**
 * SCRUM-1045 - the cash receipts and payments tab asks the backend for the Financial Reports period in the
 * organization's currency, only for a role holding the statements' grants, never for a period the backend would
 * refuse, and degrades to a localized notice when the query fails.
 */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

const stubs = vi.hoisted(() => ({
  granted: [] as string[],
  calls: [] as Array<{ name: string; args: unknown }>,
  fail: false,
  // What orgSettings.get returns: null without view:settings (or without a settings row), undefined while loading.
  settings: { currency: "KWD" } as { currency?: unknown } | null | undefined,
}));

vi.mock("@/components/providers/OrgProvider", () => ({ useOrg: () => ({ activeOrgId: "org_1" }) }));
vi.mock("@/components/providers/LanguageProvider", () => ({
  useLanguage: () => ({ t: (key: string) => key, isRtl: false, locale: "en" }),
}));
vi.mock("@/hooks/use-permissions", () => ({
  usePermissions: () => ({
    isLoading: false,
    isOwner: false,
    hasAllPermissions: (list: string[]) => list.every((p) => stubs.granted.includes(p)),
  }),
}));
vi.mock("@/hooks/useOrgSettings", () => ({ useOrgSettings: () => stubs.settings }));
vi.mock("./reports/TrialBalanceReport", () => ({ TrialBalanceReport: () => <div>trial-balance-body</div> }));
vi.mock("./reports/IncomeStatementReport", () => ({ IncomeStatementReport: () => <div>income-statement-body</div> }));
vi.mock("./reports/BalanceSheetReport", () => ({ BalanceSheetReport: () => <div>balance-sheet-body</div> }));
vi.mock("./reports/VatReturnReport", () => ({ VatReturnReport: () => <div>vat-return-body</div> }));
vi.mock("./reports/CashReceiptsPaymentsReport", () => ({
  CashReceiptsPaymentsReport: ({ report }: { report: unknown }) => <div>{report === undefined ? "cash-flow-loading" : "cash-flow-body"}</div>,
}));
vi.mock("convex/react", async () => {
  const { getFunctionName } = await import("convex/server");
  return {
    useQuery: (reference: never, args: unknown) => {
      const name = getFunctionName(reference);
      stubs.calls.push({ name, args });
      if (name === "accountingCashFlow:cashReceiptsAndPayments" && args !== "skip" && stubs.fail) {
        throw new Error("raw server failure");
      }
      return undefined;
    },
  };
});

import { FinancialReportsTab } from "./FinancialReportsTab";

const CASH_FLOW = "accountingCashFlow:cashReceiptsAndPayments";
const liveCashFlowCalls = () => stubs.calls.filter((c) => c.name === CASH_FLOW && c.args !== "skip");

function openCashFlowTab() {
  const trigger = screen.getByText("CashFlowReport");
  fireEvent.mouseDown(trigger, { button: 0 });
  fireEvent.click(trigger);
}

/** Sets the end first when asked, so a reversed period is never valid in between. */
function setPeriod(container: HTMLElement, from: string, to: string, endFirst = false) {
  const [fromInput, toInput] = Array.from(container.querySelectorAll<HTMLInputElement>('input[type="date"]'));
  if (endFirst) fireEvent.change(toInput, { target: { value: to } });
  fireEvent.change(fromInput, { target: { value: from } });
  if (!endFirst) fireEvent.change(toInput, { target: { value: to } });
}

beforeEach(() => {
  stubs.granted = ["view:finance", "view:cost_price"];
  stubs.calls.length = 0;
  stubs.fail = false;
  stubs.settings = { currency: "KWD" };
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("FinancialReportsTab - cash receipts and payments", () => {
  test("sends the chosen period as UTC day bounds and the organization's currency", () => {
    // Not JOD, so a screen that substituted a default currency of its own fails here.
    const { container } = render(<FinancialReportsTab />);
    expect(liveCashFlowCalls()).toEqual([]);
    openCashFlowTab();
    setPeriod(container, "2026-10-01", "2026-10-31");
    expect(liveCashFlowCalls().at(-1)?.args).toEqual({
      orgId: "org_1",
      currency: "KWD",
      fromDate: Date.UTC(2026, 9, 1),
      toDate: Date.UTC(2026, 9, 31, 23, 59, 59, 999),
    });
    expect(screen.getByText("cash-flow-loading")).toBeTruthy();
  });

  test("a start after the end is not sent and is explained", () => {
    const { container } = render(<FinancialReportsTab />);
    openCashFlowTab();
    stubs.calls.length = 0;
    setPeriod(container, "2026-10-31", "2026-10-01", true);
    expect(liveCashFlowCalls()).toEqual([]);
    expect(screen.getByRole("status").textContent).toBe("ReportRangeReversed");
  });

  test.each([
    ["settings it cannot read (null)", null],
    ["settings without a currency", {}],
    ["a currency that is not text", { currency: 7 }],
  ])("a viewer with %s gets a note and no query, never a guessed currency", (_label, settings) => {
    stubs.settings = settings;
    const { container } = render(<FinancialReportsTab />);
    openCashFlowTab();
    setPeriod(container, "2026-10-01", "2026-10-31");
    expect(liveCashFlowCalls()).toEqual([]);
    expect(screen.getByRole("status").textContent).toBe("CashFlowCurrencyUnknown");
  });

  test("settings still loading: no query and a loading line", () => {
    stubs.settings = undefined;
    render(<FinancialReportsTab />);
    openCashFlowTab();
    expect(liveCashFlowCalls()).toEqual([]);
    expect(screen.getByText("Loading")).toBeTruthy();
  });

  test("a role without cost-price access gets a note and no query", () => {
    stubs.granted = ["view:finance"];
    render(<FinancialReportsTab />);
    openCashFlowTab();
    expect(screen.getByRole("status").textContent).toBe("CashFlowAccessRequired");
    expect(liveCashFlowCalls()).toEqual([]);
  });

  test("a failed query shows a localized notice, keeps the tab usable and never shows the raw error", () => {
    stubs.fail = true;
    render(<FinancialReportsTab />);
    openCashFlowTab();
    expect(screen.getByRole("alert").textContent).toBe("ReportLoadFailed");
    expect(screen.queryByText(/raw server failure/)).toBeNull();
    expect(screen.getByText("TrialBalance")).toBeTruthy();
  });
});

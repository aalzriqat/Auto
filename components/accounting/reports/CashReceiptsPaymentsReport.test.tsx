/**
 * SCRUM-1045 - the cash receipts and payments screen shows the backend's figures as returned, in the backend's order,
 * and never hides a withheld or unreconciled account. Fixtures follow the query's `returns` validator
 * (convex/accounting/cashFlowShapes.ts reportValidator) through the CashFlowReport type.
 */
import { afterEach, describe, expect, test } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import type { Validator } from "convex/values";
import type { Id } from "@/convex/_generated/dataModel";
import { reportValidator } from "@/convex/accounting/cashFlowShapes";
import { dictionaries, type TranslationKey } from "@/lib/i18n/dictionaries";
import { formatMinorAmount } from "./FinancialReportShared";
import {
  CASH_FLOW_OWN_FAMILY_KEY,
  CASH_FLOW_REASON_KEY,
  CashReceiptsPaymentsReport,
  type CashFlowReport,
} from "./CashReceiptsPaymentsReport";

afterEach(cleanup);

const keyT = (key: TranslationKey) => key;
const enT = (key: TranslationKey) => dictionaries.en[key] ?? key;
const arT = (key: TranslationKey) => dictionaries.ar[key] ?? key;
const enMoney = (minor: number, currency: string) => formatMinorAmount(minor, currency, "en-US");
const arMoney = (minor: number, currency: string) => formatMinorAmount(minor, currency, "ar-JO");

const FROM = Date.UTC(2026, 10, 1);
const TO = Date.UTC(2026, 10, 30, 23, 59, 59, 999);

function line(id: string, family: string, inMinor: number, outMinor: number) {
  return {
    lineId: id as Id<"journalLines">, journalEntryId: `je_${id}` as Id<"journalEntries">, date: FROM + 86_400_000,
    family, description: `memo ${id}`, inMinor, outMinor, reversal: false, transfer: family === "OWN_TRANSFER",
  };
}

function okReport(): CashFlowReport {
  return {
    status: "OK", currency: "JOD", fromDate: FROM, toDate: TO, generatedAt: TO, basis: "UTC_LEDGER_POSTED",
    notYetPosted: { count: 0, atLeast: false },
    accounts: [
      {
        kind: "cash", name: "Cash", active: true, deleted: false, status: "OK",
        openingMinor: 1_000_000, closingMinor: 1_234_500, inMinor: 500_000, outMinor: 265_500,
        transfersInMinor: 0, transfersOutMinor: 200_000,
        groups: [
          { family: "OWN_TRANSFER", inMinor: 0, outMinor: 200_000, count: 1, restricted: false },
          { family: "PAYROLL", inMinor: 0, outMinor: 65_500, count: 2, restricted: true },
          { family: "SALE", inMinor: 500_000, outMinor: 0, count: 1, restricted: false },
        ],
        lines: [line("l1", "SALE", 500_000, 0), line("l2", "OWN_TRANSFER", 0, 200_000)],
      },
      {
        kind: "bank", bankAccountId: "bank_1" as Id<"bankAccounts">, name: "Arab Bank 0042", active: false, deleted: false,
        status: "OK", openingMinor: -50_000, closingMinor: 120_250, inMinor: 290_250, outMinor: 120_000,
        transfersInMinor: 200_000, transfersOutMinor: 0,
        groups: [
          { family: "BRAND_NEW_FAMILY", inMinor: 90_250, outMinor: 0, count: 1, restricted: false },
          { family: "OWN_TRANSFER", inMinor: 200_000, outMinor: 0, count: 1, restricted: false },
          { family: "SUPPLIER", inMinor: 0, outMinor: 120_000, count: 1, restricted: false },
        ],
        lines: [],
      },
    ],
    combined: {
      status: "OK", openingMinor: 950_000, closingMinor: 1_354_750, inMinor: 590_250, outMinor: 185_500,
      transfersInMinor: 200_000, transfersOutMinor: 200_000, transfersNetMinor: 0,
      groups: [
        { family: "BRAND_NEW_FAMILY", inMinor: 90_250, outMinor: 0, count: 1, restricted: false },
        { family: "PAYROLL", inMinor: 0, outMinor: 65_500, count: 2, restricted: true },
        { family: "SALE", inMinor: 500_000, outMinor: 0, count: 1, restricted: false },
        { family: "SUPPLIER", inMinor: 0, outMinor: 120_000, count: 1, restricted: false },
      ],
    },
  };
}

function section(name: string): HTMLElement {
  return screen.getByRole("region", { name });
}

function amountOf(region: HTMLElement, rowLabel: string): string {
  const header = within(region).getAllByRole("rowheader").find((cell) => cell.textContent?.startsWith(rowLabel));
  if (!header) throw new Error(`no row ${rowLabel}`);
  return header.parentElement?.querySelector("td")?.textContent ?? "";
}

describe("CashReceiptsPaymentsReport", () => {
  test("renders each account and the combined figure from the backend's fields, in the backend's order", () => {
    render(<CashReceiptsPaymentsReport report={okReport()} locale="en" t={enT} formatMoney={enMoney} />);

    const regions = screen.getAllByRole("region").map((r) => r.getAttribute("aria-labelledby"));
    expect(regions).toEqual(["cash-flow-account-0", "cash-flow-account-1", "cash-flow-combined"]);

    const cash = section("Cash on hand");
    expect(amountOf(cash, "Opening balance")).toBe(enMoney(1_000_000, "JOD"));
    expect(amountOf(cash, "Vehicle sale")).toBe(enMoney(500_000, "JOD"));
    expect(amountOf(cash, "Total receipts")).toBe(enMoney(500_000, "JOD"));
    expect(amountOf(cash, "Transfers between own accounts")).toBe(enMoney(200_000, "JOD"));
    expect(amountOf(cash, "Payroll")).toBe(enMoney(65_500, "JOD"));
    expect(within(cash).getByText("Total only: your role cannot see these lines")).toBeTruthy();
    expect(amountOf(cash, "Total payments")).toBe(enMoney(265_500, "JOD"));
    expect(amountOf(cash, "Closing balance")).toBe("JOD 1,234.500");
    expect(within(cash).getByText("Show lines (2)")).toBeTruthy();

    const bank = section("Arab Bank 0042");
    expect(within(bank).getByText("Inactive")).toBeTruthy();
    expect(amountOf(bank, "Opening balance")).toBe("-JOD 50.000");
    expect(amountOf(bank, "Unrecognised source (BRAND_NEW_FAMILY)")).toBe(enMoney(90_250, "JOD"));
    expect(amountOf(bank, "Supplier")).toBe(enMoney(120_000, "JOD"));

    const combined = section("All cash and bank accounts");
    expect(amountOf(combined, "Total receipts")).toBe(enMoney(590_250, "JOD"));
    expect(amountOf(combined, "Total payments")).toBe(enMoney(185_500, "JOD"));
    expect(amountOf(combined, "Net transfers between own accounts")).toBe(enMoney(0, "JOD"));
    expect(amountOf(combined, "Closing balance")).toBe(enMoney(1_354_750, "JOD"));
    expect(screen.queryByRole("alert")).toBeNull();
  });

  test("an account that does not reconcile is shown with the reason and without figures", () => {
    const report = okReport();
    report.accounts[1] = {
      kind: "bank", bankAccountId: "bank_1" as Id<"bankAccounts">, name: "Arab Bank 0042", active: true, deleted: false,
      status: "WITHHELD", reason: "NOT_RECONCILED", groups: [], lines: [],
    };
    report.combined = { status: "WITHHELD", reason: "ACCOUNT_WITHHELD", groups: [] };
    render(<CashReceiptsPaymentsReport report={report} locale="en" t={enT} formatMoney={enMoney} />);

    const bank = section("Arab Bank 0042");
    expect(within(bank).getByRole("alert").textContent).toBe(
      "The figures of this account are withheld. The figures do not reconcile with the ledger balances, so they are not shown.",
    );
    expect(within(bank).queryByRole("table")).toBeNull();
    expect(within(section("All cash and bank accounts")).getByRole("alert").textContent)
      .toBe("The combined figures are withheld. One or more of the accounts above is withheld.");
  });

  test("unattributed bank lines carry their count and earliest date", () => {
    const report = okReport();
    report.accounts = [{
      kind: "bank", name: "Bank accounts", active: true, deleted: false, status: "WITHHELD",
      reason: "UNATTRIBUTED_GL_ACTIVITY", unattributed: { count: 3, firstDate: Date.UTC(2026, 10, 4) }, groups: [], lines: [],
    }];
    render(<CashReceiptsPaymentsReport report={report} locale="en" t={enT} formatMoney={enMoney} />);
    expect(within(section("Bank accounts")).getByRole("alert").textContent).toContain(
      "3 bank line(s) not linked to a listed bank account; the earliest is dated Nov 4, 2026.",
    );
  });

  test("an unclassified group and postings not yet in the ledger each raise a notice", () => {
    const report = okReport();
    report.accounts[0].groups.push({ family: "UNCLASSIFIED", inMinor: 1_000, outMinor: 0, count: 1, restricted: false });
    report.notYetPosted = { count: 4, atLeast: true };
    render(<CashReceiptsPaymentsReport report={report} locale="en" t={keyT} formatMoney={enMoney} />);
    const notices = screen.getAllByRole("status").map((n) => n.textContent);
    expect(notices).toEqual(["CashFlowNotYetPostedAtLeast", "CashFlowUnclassifiedNotice"]);
    expect(within(section("CashFlowCashAccount")).getByText("CashFlowFamily_UNCLASSIFIED")).toBeTruthy();
  });

  test("loading, a withheld report, no movement and no accounts", () => {
    const { rerender } = render(<CashReceiptsPaymentsReport report={undefined} locale="en" t={keyT} formatMoney={enMoney} />);
    expect(screen.getByText("Loading")).toBeTruthy();

    const reset: CashFlowReport = { ...okReport(), status: "WITHHELD", reason: "RESET_IN_PROGRESS", accounts: [], combined: undefined };
    rerender(<CashReceiptsPaymentsReport report={reset} locale="en" t={enT} formatMoney={enMoney} />);
    expect(screen.getByRole("alert").textContent)
      .toBe("This report is withheld. A financial reset is in progress. Try again when it has finished.");
    expect(screen.queryByRole("region")).toBeNull();

    const quiet = okReport();
    quiet.accounts = [{ ...quiet.accounts[0], inMinor: 0, outMinor: 0, closingMinor: 1_000_000, groups: [], lines: [] }];
    rerender(<CashReceiptsPaymentsReport report={quiet} locale="en" t={keyT} formatMoney={enMoney} />);
    expect(within(section("CashFlowCashAccount")).getByText("CashFlowNoMovement")).toBeTruthy();
    expect(within(section("CashFlowCashAccount")).getAllByText("CashFlowNoneInSection")).toHaveLength(2);

    rerender(<CashReceiptsPaymentsReport report={{ ...okReport(), accounts: [] }} locale="en" t={keyT} formatMoney={enMoney} />);
    expect(screen.getByText("CashFlowNoAccounts")).toBeTruthy();
  });

  test("Arabic: every label is Arabic and no key leaks onto the screen", () => {
    const report = okReport();
    report.accounts[1] = { ...report.accounts[1], status: "WITHHELD", reason: "PROOF_TOO_LARGE", groups: [], lines: [] };
    report.combined = { status: "WITHHELD", reason: "ACCOUNT_WITHHELD", groups: [] };
    const { container } = render(<CashReceiptsPaymentsReport report={report} locale="ar" t={arT} formatMoney={arMoney} />);
    expect(screen.getByRole("heading", { level: 3 }).textContent).toBe("المقبوضات والمدفوعات النقدية");
    expect(screen.getByRole("region", { name: "النقد في الصندوق" })).toBeTruthy();
    expect(amountOf(section("النقد في الصندوق"), "الرصيد الختامي")).toBe(arMoney(1_234_500, "JOD"));
    expect(screen.getAllByRole("alert")[0].textContent).toContain("تعذّر إثبات الرصيد الافتتاحي أو الختامي");
    expect(container.textContent).not.toMatch(/CashFlow|JournalSource_|Opening balance|Receipts/);
  });

  test("every reason and report family the server can return has English and Arabic text", () => {
    // The server's closed reason set, read from the query's own `returns` validator.
    const literals = (validator: Validator<unknown, "required" | "optional", string>): string[] =>
      validator.kind === "union" ? validator.members.flatMap((member) => literals(member))
        : validator.kind === "literal" ? [String(validator.value)] : [];
    expect(Object.keys(CASH_FLOW_REASON_KEY).sort()).toEqual(literals(reportValidator.fields.reason).sort());
    const keys = [...Object.values(CASH_FLOW_REASON_KEY), ...Object.values(CASH_FLOW_OWN_FAMILY_KEY)];
    const missing = keys.filter((key) => !dictionaries.en[key] || !/[؀-ۿ]/.test(dictionaries.ar[key] ?? ""));
    expect(missing).toEqual([]);
  });
});

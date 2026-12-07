/**
 * SCRUM-1045 (owner ruling 2026-11-30, comment 26466) - the statement layout of the cash receipts and payments screen:
 * an account filter, one summary row per account with a total only when the backend sends one, and receipts beside
 * payments. Every figure is the backend's `statements` field as returned; the fixture's totals deliberately differ from
 * the sum of the lines above them, so a screen that added anything up itself fails. Cases built from the backend's own
 * buildStatements are in CashFlowStatementView.backendShape.test.tsx.
 */
import { afterEach, beforeAll, describe, expect, test } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import type { Id } from "@/convex/_generated/dataModel";
import {
  arMoney, arT, BANK, chooseAccount, DAY, enMoney, enT, footOf, FROM, installRadixPointerShims, jod, openFilter, rowsOf, TO,
} from "./__fixtures__/cashFlowStatementScreenKit";
import { CashReceiptsPaymentsReport, type CashFlowReport } from "./CashReceiptsPaymentsReport";

type StatementView = NonNullable<CashFlowReport["statements"]>[number];
type StatementLine = StatementView["receipts"]["lines"][number];
type StatementRow = StatementView["rows"][number];

beforeAll(installRadixPointerShims);
afterEach(cleanup);

function stLine(id: string, accountKey: string, amountMinor: number, description: string, family: string, transfer = false, day = 1): StatementLine {
  return {
    lineId: id as Id<"journalLines">, journalEntryId: `je_${id}` as Id<"journalEntries">, date: FROM + day * DAY,
    description, family, accountKey, amountMinor, reversal: false, transfer,
  };
}

const cashRow: StatementRow = {
  key: "cash", kind: "cash", active: true, deleted: false, duplicateName: false, status: "OK",
  openingMinor: 500_000, inMinor: 100_000, outMinor: 80_000, closingMinor: 520_000,
};
const bankRow: StatementRow = {
  key: String(BANK), kind: "bank", bankAccountId: BANK, name: "Arab Bank 0042", active: false, deleted: false,
  duplicateName: false, status: "OK", openingMinor: 400_000, inMinor: 130_000, outMinor: 25_000, closingMinor: 505_000,
};

const cashIn = stLine("r1", "cash", 100_000, "Deposit from Layla", "DEPOSIT");
const bankIn = stLine("r2", String(BANK), 80_000, "Collection from Omar", "COLLECTION");
const transferIn = stLine("r3", String(BANK), 50_000, "Cash to bank", "OWN_TRANSFER", true);
const cashOut = stLine("p1", "cash", 30_000, "Office coffee", "EXPENSE");
const bankOut = stLine("p2", String(BANK), 25_000, "Supplier Nimer", "SUPPLIER");
const transferOut = stLine("p3", "cash", 50_000, "Cash to bank", "OWN_TRANSFER", true);

/** Totals that are NOT the sum of the rows or lines above them: they can only reach the screen from the backend. */
function views(): StatementView[] {
  return [
    {
      key: "all", kind: "all", rows: [cashRow, bankRow],
      total: { openingMinor: 900_001, inMinor: 230_002, outMinor: 170_503, closingMinor: 1_025_004, transfersInMinor: 50_005, transfersOutMinor: 50_006 },
      receipts: { lines: [cashIn, bankIn, transferIn], totalMinor: 230_002, count: 3, restricted: { amountMinor: 0, count: 0 } },
      payments: { lines: [cashOut, bankOut, transferOut], totalMinor: 170_503, count: 5, restricted: { amountMinor: 65_500, count: 2 } },
    },
    {
      key: "cash", kind: "cash", active: true, deleted: false, duplicateName: false, rows: [cashRow],
      total: { openingMinor: 500_000, inMinor: 100_000, outMinor: 145_500, closingMinor: 520_000, transfersInMinor: 0, transfersOutMinor: 50_000 },
      receipts: { lines: [cashIn], totalMinor: 100_000, count: 1, restricted: { amountMinor: 0, count: 0 } },
      payments: { lines: [cashOut, transferOut], totalMinor: 145_500, count: 4, restricted: { amountMinor: 65_500, count: 2 } },
    },
    {
      key: String(BANK), kind: "bank", bankAccountId: BANK, name: "Arab Bank 0042", active: false, deleted: false, duplicateName: false,
      rows: [bankRow],
      total: { openingMinor: 400_000, inMinor: 130_000, outMinor: 25_000, closingMinor: 505_000, transfersInMinor: 50_000, transfersOutMinor: 0 },
      receipts: { lines: [bankIn, transferIn], totalMinor: 130_000, count: 2, restricted: { amountMinor: 0, count: 0 } },
      payments: { lines: [bankOut], totalMinor: 25_000, count: 1, restricted: { amountMinor: 0, count: 0 } },
    },
  ];
}

function statementReport(): CashFlowReport {
  return {
    status: "OK", currency: "JOD", fromDate: FROM, toDate: TO, generatedAt: TO, basis: "UTC_LEDGER_POSTED",
    notYetPosted: { count: 0, atLeast: false },
    accounts: [
      {
        kind: "cash", name: "Cash", active: true, deleted: false, status: "OK",
        openingMinor: 500_000, closingMinor: 520_000, inMinor: 100_000, outMinor: 80_000, transfersInMinor: 0, transfersOutMinor: 50_000,
        groups: [], lines: [],
      },
      {
        kind: "bank", bankAccountId: BANK, name: "Arab Bank 0042", active: false, deleted: false, status: "OK",
        openingMinor: 400_000, closingMinor: 505_000, inMinor: 130_000, outMinor: 25_000, transfersInMinor: 50_000, transfersOutMinor: 0,
        groups: [], lines: [],
      },
    ],
    combined: {
      status: "OK", openingMinor: 900_000, closingMinor: 1_025_000, inMinor: 180_000, outMinor: 55_000,
      transfersInMinor: 50_000, transfersOutMinor: 50_000, transfersNetMinor: 0, groups: [],
    },
    statements: views(),
  };
}

const summaryTable = (name = "Summary by account") => screen.getByRole("table", { name });
const sideTable = (name: "Receipts" | "Payments") => screen.getByRole("table", { name });

describe("CashReceiptsPaymentsReport statement view", () => {
  test("all accounts: one summary row per account and the backend's total row, receipts and payments listed in the backend's order", () => {
    render(<CashReceiptsPaymentsReport report={statementReport()} locale="en" t={enT} formatMoney={enMoney} />);

    expect(screen.getByRole("combobox", { name: "Filter by account" }).textContent).toBe("All accounts");
    expect(rowsOf(summaryTable())).toEqual([
      {
        Account: "Cash on hand", "Opening balance": jod(500_000), Receipts: jod(100_000), Payments: jod(80_000),
        "Of which transfers in": jod(0), "Of which transfers out": jod(50_000), "Closing balance": jod(520_000),
      },
      {
        Account: "Arab Bank 0042Inactive", "Opening balance": jod(400_000), Receipts: jod(130_000), Payments: jod(25_000),
        "Of which transfers in": jod(50_000), "Of which transfers out": jod(0), "Closing balance": jod(505_000),
      },
    ]);
    expect(footOf(summaryTable())).toEqual([
      ["Total", jod(900_001), jod(230_002), jod(170_503), jod(50_005), jod(50_006), jod(1_025_004)],
    ]);

    const receipts = rowsOf(sideTable("Receipts"));
    expect(receipts.map((row) => [row.Description, row.Account, row.Amount])).toEqual([
      ["Deposit from LaylaCustomer deposit", "Cash on hand", jod(100_000)],
      ["Collection from OmarCustomer collection", "Arab Bank 0042", jod(80_000)],
      ["Cash to bankTransfers between own accountsOwn transfer", "Arab Bank 0042", jod(50_000)],
    ]);
    expect(footOf(sideTable("Receipts"))).toEqual([["Total (3 line(s))", jod(230_002)]]);
  });

  test("choosing one account shows only that account's row, total and lines", () => {
    render(<CashReceiptsPaymentsReport report={statementReport()} locale="en" t={enT} formatMoney={enMoney} />);
    chooseAccount("Arab Bank 0042 (Inactive)");

    expect(rowsOf(summaryTable()).map((row) => row.Account)).toEqual(["Arab Bank 0042Inactive"]);
    expect(footOf(summaryTable())[0]).toEqual(["Total", jod(400_000), jod(130_000), jod(25_000), jod(50_000), jod(0), jod(505_000)]);
    expect(rowsOf(sideTable("Receipts")).map((row) => row.Amount)).toEqual([jod(80_000), jod(50_000)]);
    expect(rowsOf(sideTable("Payments")).map((row) => row.Amount)).toEqual([jod(25_000)]);
    expect(footOf(sideTable("Payments"))).toEqual([["Total (1 line(s))", jod(25_000)]]);
    // One account: every line is that account's, so the account column is not repeated.
    expect(within(sideTable("Receipts")).queryByRole("columnheader", { name: "Account" })).toBeNull();
  });

  test("no total row when the view has no total; a withheld account shows the withheld wording and no figure", () => {
    const report = statementReport();
    const all = report.statements![0];
    report.statements![0] = {
      ...all,
      rows: [cashRow, { key: String(BANK), kind: "bank", bankAccountId: BANK, name: "Arab Bank 0042", active: true, deleted: false, duplicateName: false, status: "WITHHELD", reason: "NOT_RECONCILED" }],
      total: undefined, totalWithheldReason: "ACCOUNT_WITHHELD",
      receipts: { lines: [cashIn] }, payments: { lines: [cashOut, transferOut] },
    };
    render(<CashReceiptsPaymentsReport report={report} locale="en" t={enT} formatMoney={enMoney} />);

    expect(footOf(summaryTable())).toEqual([]);
    const bank = rowsOf(summaryTable())[1];
    expect(bank.Account).toBe("Arab Bank 0042");
    expect(bank["Opening balance"]).toBe(
      "The figures of this account are withheld. The figures do not reconcile with the ledger balances, so they are not shown.",
    );
    // One cell spans every figure column, and it holds no amount (the bank's own name has digits, so it is left out).
    expect(Object.keys(bank)).toEqual(["Account", "Opening balance"]);
    expect(bank["Opening balance"]).not.toMatch(/JOD|\d/);
    expect(screen.getByText("The total is not shown. One or more of the accounts above is withheld.")).toBeTruthy();
    expect(footOf(sideTable("Receipts"))).toEqual([["Total", "Not available"]]);
    expect(footOf(sideTable("Payments"))).toEqual([["Total", "Not available"]]);
  });

  test("restricted payments are one labelled remainder line with the backend's amount, never listed", () => {
    render(<CashReceiptsPaymentsReport report={statementReport()} locale="en" t={enT} formatMoney={enMoney} />);
    const payments = rowsOf(sideTable("Payments"));
    expect(payments).toHaveLength(4);
    expect(payments[3]).toMatchObject({ Description: "Lines your role cannot see (2)", Amount: jod(65_500) });
    expect(footOf(sideTable("Payments"))).toEqual([["Total (5 line(s))", jod(170_503)]]);
    // Nothing hidden on the receipts side: no remainder line there.
    expect(within(sideTable("Receipts")).queryByText(/cannot see/)).toBeNull();
  });

  test("all accounts: transfers between own accounts are two separate gross figures, never a net", () => {
    const { container } = render(<CashReceiptsPaymentsReport report={statementReport()} locale="en" t={enT} formatMoney={enMoney} />);
    const total = footOf(summaryTable())[0];
    expect(total[4]).toBe(jod(50_005));
    expect(total[5]).toBe(jod(50_006));
    expect(screen.getByText(
      "Receipts and payments include transfers between your own accounts: each transfer is a payment from one account and a receipt into another.",
    )).toBeTruthy();
    expect(container.textContent).not.toMatch(/Net transfers/);
  });

  test("Arabic: the statement labels are Arabic and no key leaks onto the screen", () => {
    const { container } = render(<CashReceiptsPaymentsReport report={statementReport()} locale="ar" t={arT} formatMoney={arMoney} />);
    expect(screen.getByRole("combobox", { name: "تصفية حسب الحساب" }).textContent).toBe("كل الحسابات");
    expect(screen.getByRole("table", { name: "ملخص حسب الحساب" })).toBeTruthy();
    expect(screen.getByRole("table", { name: "المقبوضات" })).toBeTruthy();
    expect(screen.getByRole("table", { name: "المدفوعات" })).toBeTruthy();
    expect(screen.getByText("بنود لا يتيح دورك عرضها (2)")).toBeTruthy();
    expect(container.textContent).toContain("منها تحويلات واردة");
    expect(container.textContent).toContain("منها تحويلات صادرة");
    expect(container.textContent).not.toMatch(/CashFlow|JournalSource_|Opening balance|Receipts|Payments|All accounts/);
  });

  test("Arabic: transfers in and transfers out sit under their own headers", () => {
    render(<CashReceiptsPaymentsReport report={statementReport()} locale="ar" t={arT} formatMoney={arMoney} />);
    const rows = rowsOf(summaryTable("ملخص حسب الحساب"));
    expect(rows.map((row) => [row["منها تحويلات واردة"], row["منها تحويلات صادرة"]])).toEqual([
      [arMoney(0, "JOD"), arMoney(50_000, "JOD")],
      [arMoney(50_000, "JOD"), arMoney(0, "JOD")],
    ]);
  });

  test("Arabic: the account filter opens right to left", () => {
    render(<CashReceiptsPaymentsReport report={statementReport()} locale="ar" t={arT} formatMoney={arMoney} />);
    openFilter("تصفية حسب الحساب");
    expect(screen.getByRole("listbox").closest("[dir]")?.getAttribute("dir")).toBe("rtl");
  });

  test("payments keep the backend's order, which is neither by date nor by amount", () => {
    const report = statementReport();
    // Dates 3, 1, 2 and amounts 30, 50, 25 (thousandths): sorting by either would change the order.
    const order = [stLine("p1", "cash", 30_000, "Office coffee", "EXPENSE", false, 3), stLine("p3", "cash", 50_000, "Cash to bank", "OWN_TRANSFER", true, 1),
      stLine("p2", String(BANK), 25_000, "Supplier Nimer", "SUPPLIER", false, 2)];
    report.statements![0] = { ...report.statements![0], payments: { ...report.statements![0].payments, lines: order } };
    render(<CashReceiptsPaymentsReport report={report} locale="en" t={enT} formatMoney={enMoney} />);
    expect(rowsOf(sideTable("Payments")).slice(0, 3).map((row) => row.Amount)).toEqual([jod(30_000), jod(50_000), jod(25_000)]);
  });

  test("the side's line count is the backend's count, not the number of rows shown", () => {
    const report = statementReport();
    report.statements![0] = { ...report.statements![0], payments: { ...report.statements![0].payments, count: 9 } };
    render(<CashReceiptsPaymentsReport report={report} locale="en" t={enT} formatMoney={enMoney} />);
    expect(footOf(sideTable("Payments"))).toEqual([["Total (9 line(s))", jod(170_503)]]);
  });

  test("an account row without transfer figures shows not available, never zero", () => {
    const report = statementReport();
    report.accounts[1] = { ...report.accounts[1], transfersInMinor: undefined, transfersOutMinor: undefined };
    render(<CashReceiptsPaymentsReport report={report} locale="en" t={enT} formatMoney={enMoney} />);
    const bank = rowsOf(summaryTable())[1];
    expect([bank["Of which transfers in"], bank["Of which transfers out"]]).toEqual(["Not available", "Not available"]);
  });

  test("a single-account view has no gross transfer note", () => {
    render(<CashReceiptsPaymentsReport report={statementReport()} locale="en" t={enT} formatMoney={enMoney} />);
    chooseAccount("Cash on hand");
    expect(screen.queryByText(/include transfers between your own accounts/)).toBeNull();
  });

  test("reversal lines and deleted accounts carry their tags", () => {
    const report = statementReport();
    const deletedBank = { ...bankRow, active: true, deleted: true };
    report.statements![0] = {
      ...report.statements![0], rows: [cashRow, deletedBank],
      receipts: { ...report.statements![0].receipts, lines: [{ ...cashIn, reversal: true }, bankIn, transferIn] },
    };
    report.statements![2] = { ...report.statements![2], active: true, deleted: true, rows: [deletedBank] };
    render(<CashReceiptsPaymentsReport report={report} locale="en" t={enT} formatMoney={enMoney} />);
    expect(rowsOf(sideTable("Receipts"))[0].Description).toBe("Deposit from LaylaCustomer depositReversal");
    expect(rowsOf(summaryTable())[1].Account).toBe("Arab Bank 0042Deleted");
    openFilter();
    expect(screen.getByRole("option", { name: "Arab Bank 0042 (Deleted)" })).toBeTruthy();
  });

  test("an account that leaves the report resets the filter to all accounts and does not come back by itself", () => {
    const { rerender } = render(<CashReceiptsPaymentsReport report={statementReport()} locale="en" t={enT} formatMoney={enMoney} />);
    chooseAccount("Arab Bank 0042 (Inactive)");
    expect(rowsOf(summaryTable()).map((row) => row.Account)).toEqual(["Arab Bank 0042Inactive"]);

    const withoutBank = statementReport();
    withoutBank.accounts = [withoutBank.accounts[0]];
    withoutBank.statements = [{ ...withoutBank.statements![0], rows: [cashRow] }, withoutBank.statements![1]];
    rerender(<CashReceiptsPaymentsReport report={withoutBank} locale="en" t={enT} formatMoney={enMoney} />);
    expect(screen.getByRole("combobox", { name: "Filter by account" }).textContent).toBe("All accounts");

    rerender(<CashReceiptsPaymentsReport report={statementReport()} locale="en" t={enT} formatMoney={enMoney} />);
    expect(screen.getByRole("combobox", { name: "Filter by account" }).textContent).toBe("All accounts");
    expect(rowsOf(summaryTable())).toHaveLength(2);
  });

  test("two banks with the same stored name are told apart in the filter and the summary", () => {
    const report = statementReport();
    const second = "bank_2" as Id<"bankAccounts">;
    const twin = (key: string, id: Id<"bankAccounts">): StatementRow => ({ ...bankRow, key, bankAccountId: id, name: "Arab Bank", active: true, duplicateName: true });
    const all = report.statements![0];
    const bankView = report.statements![2];
    report.statements = [
      { ...all, rows: [cashRow, twin(String(BANK), BANK), twin(String(second), second)] },
      report.statements![1],
      { ...bankView, name: "Arab Bank", active: true, duplicateName: true, rows: [twin(String(BANK), BANK)] },
      { ...bankView, key: String(second), bankAccountId: second, name: "Arab Bank", active: true, duplicateName: true, rows: [twin(String(second), second)] },
    ];
    report.accounts = [
      report.accounts[0],
      { ...report.accounts[1], name: "Arab Bank", active: true, transfersInMinor: 11_000, transfersOutMinor: 12_000 },
      { ...report.accounts[1], bankAccountId: second, name: "Arab Bank", active: true, transfersInMinor: 21_000, transfersOutMinor: 22_000 },
    ];
    render(<CashReceiptsPaymentsReport report={report} locale="en" t={enT} formatMoney={enMoney} />);
    expect(rowsOf(summaryTable()).map((row) => [row.Account, row["Of which transfers in"], row["Of which transfers out"]])).toEqual([
      ["Cash on hand", jod(0), jod(50_000)],
      ["Arab Bank (no. 1)", jod(11_000), jod(12_000)],
      ["Arab Bank (no. 2)", jod(21_000), jod(22_000)],
    ]);
    chooseAccount("Arab Bank (no. 2)");
    expect(rowsOf(summaryTable()).map((row) => row.Account)).toEqual(["Arab Bank (no. 2)"]);
  });

  test("without statements (older backend) the screen keeps its per-account and combined sections", () => {
    const report = statementReport();
    delete report.statements;
    render(<CashReceiptsPaymentsReport report={report} locale="en" t={enT} formatMoney={enMoney} />);
    expect(screen.getAllByRole("region").map((r) => r.getAttribute("aria-labelledby")))
      .toEqual(["cash-flow-account-0", "cash-flow-account-1", "cash-flow-combined"]);
    expect(screen.queryByRole("combobox")).toBeNull();
    expect(screen.queryByRole("table", { name: "Summary by account" })).toBeNull();
  });
});

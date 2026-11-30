/**
 * SCRUM-1045 (owner ruling 2026-11-30, comment 26466) - the statement layout of the cash receipts and payments screen:
 * an account filter, one summary row per account with a total only when the backend sends one, and receipts beside
 * payments. Every figure is the backend's `statements` field as returned; the fixture's totals deliberately differ from
 * the sum of the lines above them, so a screen that added anything up itself fails.
 */
import { afterEach, beforeAll, describe, expect, test } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { Id } from "@/convex/_generated/dataModel";
import { dictionaries, type TranslationKey } from "@/lib/i18n/dictionaries";
import { formatMinorAmount } from "./FinancialReportShared";
import { CashReceiptsPaymentsReport, type CashFlowReport } from "./CashReceiptsPaymentsReport";

type StatementView = NonNullable<CashFlowReport["statements"]>[number];
type StatementLine = StatementView["receipts"]["lines"][number];
type StatementRow = StatementView["rows"][number];

beforeAll(() => {
  // Radix Select (components/ui/select.tsx) needs these pointer and scroll APIs, which jsdom does not implement.
  Element.prototype.hasPointerCapture = () => false;
  Element.prototype.setPointerCapture = () => {};
  Element.prototype.releasePointerCapture = () => {};
  Element.prototype.scrollIntoView = () => {};
});
afterEach(cleanup);

const enT = (key: TranslationKey) => dictionaries.en[key] ?? key;
const arT = (key: TranslationKey) => dictionaries.ar[key] ?? key;
const enMoney = (minor: number, currency: string) => formatMinorAmount(minor, currency, "en-US");
const arMoney = (minor: number, currency: string) => formatMinorAmount(minor, currency, "ar-JO");
const jod = (minor: number) => enMoney(minor, "JOD");

const FROM = Date.UTC(2026, 10, 1);
const TO = Date.UTC(2026, 10, 30, 23, 59, 59, 999);
const BANK = "bank_1" as Id<"bankAccounts">;

function stLine(id: string, accountKey: string, amountMinor: number, description: string, family: string, transfer = false): StatementLine {
  return {
    lineId: id as Id<"journalLines">, journalEntryId: `je_${id}` as Id<"journalEntries">, date: FROM + 86_400_000,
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

const summaryTable = () => screen.getByRole("table", { name: "Summary by account" });
const sideTable = (name: "Receipts" | "Payments") => screen.getByRole("table", { name });

/** The cell texts of every body row of `table`, keyed by the column headers of its first header row. */
function rowsOf(table: HTMLElement): Record<string, string>[] {
  const element = table as HTMLTableElement;
  const headers = Array.from(element.tHead?.rows[0]?.cells ?? []).map((cell) => cell.textContent ?? "");
  return Array.from(element.tBodies).flatMap((body) => Array.from(body.rows)).map((row) => {
    const cells = Array.from(row.cells);
    const record: Record<string, string> = {};
    let column = 0;
    for (const cell of cells) {
      record[headers[column] ?? `#${column}`] = cell.textContent ?? "";
      column += cell.colSpan || 1;
    }
    return record;
  });
}

function footOf(table: HTMLElement): string[][] {
  const foot = (table as HTMLTableElement).tFoot;
  return Array.from(foot?.rows ?? []).map((row) => Array.from(row.cells).map((cell) => cell.textContent ?? ""));
}

function chooseAccount(name: string) {
  const filter = screen.getByRole("combobox", { name: "Filter by account" });
  fireEvent.pointerDown(filter, { button: 0, ctrlKey: false, pointerType: "mouse" });
  fireEvent.click(screen.getByRole("option", { name }));
}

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
    expect(payments[3]).toMatchObject({ Description: "Other restricted payments (2)", Amount: jod(65_500) });
    expect(footOf(sideTable("Payments"))).toEqual([["Total (5 line(s))", jod(170_503)]]);
    // Nothing restricted on the receipts side: no remainder line there.
    expect(within(sideTable("Receipts")).queryByText(/restricted/i)).toBeNull();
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
    expect(screen.getByText("مدفوعات مقيّدة أخرى (2)")).toBeTruthy();
    expect(container.textContent).toContain("منها تحويلات واردة");
    expect(container.textContent).toContain("منها تحويلات صادرة");
    expect(container.textContent).not.toMatch(/CashFlow|JournalSource_|Opening balance|Receipts|Payments|All accounts/);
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
    render(<CashReceiptsPaymentsReport report={report} locale="en" t={enT} formatMoney={enMoney} />);
    expect(rowsOf(summaryTable()).map((row) => row.Account)).toEqual(["Cash on hand", "Arab Bank (no. 1)", "Arab Bank (no. 2)"]);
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

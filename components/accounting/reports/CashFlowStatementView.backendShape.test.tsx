/**
 * SCRUM-1045 review round 1 - the statement view fed by the backend's own buildStatements (convex/accounting/cashFlowStatement.ts),
 * so every fixture has the shape the query really returns. A side without a published count (the view has no total) is not
 * an empty side: the screen must never say "None in this period" for it, and a selected withheld account shows the withheld
 * wording in place of the lists.
 */
import { afterEach, beforeAll, describe, expect, test } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import {
  accountResult, arMoney, arT, BANK, chooseAccount, DAY, enMoney, enT, feedLine, footOf, FROM, installRadixPointerShims, jod, reportFrom, rowsOf,
} from "./__fixtures__/cashFlowStatementScreenKit";
import { CashReceiptsPaymentsReport } from "./CashReceiptsPaymentsReport";

beforeAll(installRadixPointerShims);
afterEach(cleanup);

const NONE = "None in this period";
const INCOMPLETE = "This list may be incomplete, so its total is not shown.";

/** Cash with one deposit and, when `payroll`, one payroll payment the viewer's role cannot see. */
function cash(payroll: boolean) {
  return accountResult({
    kind: "cash", name: "Cash", status: "OK",
    openingMinor: 100_000, inMinor: 20_000, outMinor: payroll ? 65_500 : 0, closingMinor: payroll ? 54_500 : 120_000,
    transfersInMinor: 0, transfersOutMinor: 0,
    feed: [
      feedLine("c1", { debitMinor: 20_000, family: "DEPOSIT", description: "Deposit from Layla" }),
      ...(payroll ? [feedLine("c2", { creditMinor: 65_500, family: "PAYROLL", description: "November salaries", restricted: true })] : []),
    ],
  });
}

const withheldBank = () => accountResult({ kind: "bank", bankAccountId: BANK, name: "Arab Bank", status: "WITHHELD", reason: "NOT_RECONCILED" });

const table = (name: string) => screen.getByRole("table", { name });

describe("CashFlowStatementView with the backend's statements", () => {
  test("a selected withheld account shows the withheld wording in place of the lists, never None", () => {
    render(<CashReceiptsPaymentsReport report={reportFrom([cash(false), withheldBank()])} locale="en" t={enT} formatMoney={enMoney} />);
    chooseAccount("Arab Bank");

    expect(screen.getAllByRole("alert").map((alert) => alert.textContent)).toContain(
      "The figures of this account are withheld. The figures do not reconcile with the ledger balances, so they are not shown.",
    );
    expect(screen.queryByRole("table", { name: "Receipts" })).toBeNull();
    expect(screen.queryByRole("table", { name: "Payments" })).toBeNull();
    expect(screen.queryByText(NONE)).toBeNull();
  });

  test("a view whose total is withheld lists the lines it has, says the list may be incomplete, and never says None", () => {
    render(<CashReceiptsPaymentsReport report={reportFrom([cash(true), withheldBank()])} locale="en" t={enT} formatMoney={enMoney} />);

    // The summary shows the cash payments the role cannot list one by one.
    expect(rowsOf(table("Summary by account"))[0].Payments).toBe(jod(65_500));
    expect(screen.queryByText(NONE)).toBeNull();
    expect(rowsOf(table("Receipts")).map((row) => row.Description)).toEqual(["Deposit from LaylaCustomer deposit", undefined]);
    expect(rowsOf(table("Receipts"))[1]).toEqual({ Date: INCOMPLETE });
    expect(rowsOf(table("Payments"))).toEqual([{ Date: INCOMPLETE }]);
    expect(footOf(table("Receipts"))).toEqual([["Total", "Not available"]]);
    expect(footOf(table("Payments"))).toEqual([["Total", "Not available"]]);

    // Cash alone has a total: the hidden payroll payment is its one remainder line.
    chooseAccount("Cash on hand");
    expect(rowsOf(table("Payments"))).toEqual([{ Date: "", Description: "Lines your role cannot see (1)", Amount: jod(65_500) }]);
    expect(footOf(table("Payments"))).toEqual([["Total (1 line(s))", jod(65_500)]]);
  });

  test("a side says None in this period only when the backend counted zero lines", () => {
    render(<CashReceiptsPaymentsReport report={reportFrom([cash(false)], { opening: 0, closing: 0 })} locale="en" t={enT} formatMoney={enMoney} />);
    expect(rowsOf(table("Payments"))).toEqual([{ Date: NONE }]);
    expect(footOf(table("Payments"))).toEqual([["Total (0 line(s))", jod(0)]]);
    expect(rowsOf(table("Receipts")).map((row) => row.Amount)).toEqual([jod(20_000)]);
  });

  test("Arabic: total, not available, the withheld-total notice and the incomplete-list line are exact", () => {
    render(<CashReceiptsPaymentsReport report={reportFrom([cash(true), withheldBank()])} locale="ar" t={arT} formatMoney={arMoney} />);
    expect(screen.getAllByRole("alert").map((alert) => alert.textContent)).toContain(
      "المجموع غير معروض. حساب واحد أو أكثر من الحسابات أعلاه محجوب.",
    );
    expect(footOf(table("المدفوعات"))).toEqual([["المجموع", "غير متوفر"]]);
    expect(rowsOf(table("المدفوعات"))).toEqual([{ "التاريخ": "قد تكون هذه القائمة غير مكتملة، لذلك لا يُعرض مجموعها." }]);
  });

  test("a withheld bank side shows the reason and the unattributed bank lines, never a figure", () => {
    const bankSide = accountResult({
      kind: "bank", name: "Bank accounts", status: "WITHHELD", reason: "UNATTRIBUTED_GL_ACTIVITY",
      unattributed: { count: 3, firstDate: FROM + 3 * DAY },
    });
    render(<CashReceiptsPaymentsReport report={reportFrom([cash(false), bankSide])} locale="en" t={enT} formatMoney={enMoney} />);
    expect(rowsOf(table("Summary by account"))[1]).toEqual({
      Account: "Bank accounts",
      "Opening balance": "The figures of this account are withheld. Some bank entries are not linked to one of the listed bank accounts."
        + "3 bank line(s) not linked to a listed bank account; the earliest is dated Nov 4, 2026.",
    });
  });

  test("a bank side without a bank account never shows a figure, even when it arrives with figures", () => {
    const bankSide = accountResult({
      kind: "bank", name: "Bank accounts", status: "OK", openingMinor: 7_000, inMinor: 0, outMinor: 0, closingMinor: 7_000,
      transfersInMinor: 0, transfersOutMinor: 0, feed: [],
    });
    render(<CashReceiptsPaymentsReport report={reportFrom([cash(false), bankSide])} locale="en" t={enT} formatMoney={enMoney} />);
    const row = rowsOf(table("Summary by account"))[1];
    expect(Object.keys(row)).toEqual(["Account", "Opening balance"]);
    expect(row["Opening balance"]).not.toContain(jod(7_000));
    expect(row["Opening balance"]).toMatch(/^The figures of this account are withheld\./);
  });
});

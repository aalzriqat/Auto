/**
 * SCRUM-1045 - Cash receipts and payments: the statement views (owner ruling 2026-11-30, comment 26466).
 * The query also returns `statements`: one ready view for all accounts and one per account, each with summary rows, a total
 * row, and two ordered lists (receipts, payments) with server totals and counts. The screen computes no money.
 * Every expected figure below is a literal number; the invariant opening + in - out = closing is asserted per row and total.
 * Fixture: test-utils/cashFlowFixture.ts. Budget case with enforced limits: accountingCashFlow.bankSide.test.ts.
 */
import { afterEach, describe, expect, test, vi } from "vitest";
import { api } from "./_generated/api";
import * as headroom from "./utils/transactionReadHeadroom";
import { CASH_FLOW_LINE_SCAN_CAP } from "./accountingCashFlow";
import { buildStatements } from "./accounting/cashFlowStatement";
import { FROM, TO, bank, day, member, put, putTransfer, report, seed as seedFixture, statementView, type Fx } from "../test-utils/cashFlowFixture";

const MODULE_GLOB = import.meta.glob("./**/*.*s");
const seed = () => seedFixture(MODULE_GLOB);
afterEach(() => vi.restoreAllMocks());

const closes = (f: { openingMinor?: number; inMinor?: number; outMinor?: number; closingMinor?: number }) =>
  expect(f.openingMinor! + f.inMinor! - f.outMinor!).toBe(f.closingMinor);

/** Cash 500,000 before the period; a bank with 400,000 before it; receipts, payments and a cash-to-bank transfer inside. */
async function twoAccounts() {
  const fx = await seed();
  const a = await bank(fx, "Bank A");
  await put(fx, { acct: "cash", debit: 500_000, date: day(4, 20), event: "DEPOSIT_RECEIVED" });
  const cashIn = await put(fx, { acct: "cash", debit: 100_000, date: day(5, 10), event: "DEPOSIT_RECEIVED" });
  const cashOut = await put(fx, { acct: "cash", credit: 30_000, date: day(5, 12), event: "EXPENSE_POSTED" });
  await put(fx, { acct: "bank", bankId: a, debit: 400_000, date: day(4, 1), event: "BANK_OPENING_BALANCE_LATE" });
  const bankIn = await put(fx, { acct: "bank", bankId: a, debit: 80_000, date: day(5, 11), event: "COLLECTION_PAYMENT" });
  const bankOut = await put(fx, { acct: "bank", bankId: a, credit: 25_000, date: day(5, 13), event: "SUPPLIER_PAYMENT_SETTLED" });
  const t = await putTransfer(fx, { from: "cash", bankId: a, amount: 50_000, date: day(5, 15) });
  return { fx, a, cashIn, cashOut, bankIn, bankOut, t };
}

describe("the view for all accounts", () => {
  test("rows are the per-account figures, the total is their sum gross of transfers, lists are ordered with literal totals", async () => {
    const { fx, a, cashIn, cashOut, bankIn, bankOut, t } = await twoAccounts();
    const r = await report(fx);
    expect(r.statements!.map((s) => s.key)).toEqual(["all", "cash", String(a)]);
    const all = statementView(r, "all");
    expect(all).toMatchObject({ key: "all", kind: "all" });
    expect(all.rows).toEqual([
      expect.objectContaining({ key: "cash", kind: "cash", status: "OK", openingMinor: 500_000, inMinor: 100_000, outMinor: 80_000, closingMinor: 520_000 }),
      expect.objectContaining({ key: String(a), kind: "bank", bankAccountId: a, name: "Bank A", status: "OK", openingMinor: 400_000, inMinor: 130_000, outMinor: 25_000, closingMinor: 505_000 }),
    ]);
    for (const row of all.rows) closes(row);
    expect(all.total).toEqual({
      openingMinor: 900_000, inMinor: 230_000, outMinor: 105_000, closingMinor: 1_025_000, transfersInMinor: 50_000, transfersOutMinor: 50_000,
    });
    closes(all.total!);
    expect(all.totalWithheldReason).toBeUndefined();
    expect(all.receipts.lines).toEqual([
      expect.objectContaining({ lineId: cashIn.lineId, journalEntryId: cashIn.journalEntryId, date: day(5, 10), accountKey: "cash", amountMinor: 100_000, family: "DEPOSIT", reversal: false, transfer: false }),
      expect.objectContaining({ lineId: bankIn.lineId, journalEntryId: bankIn.journalEntryId, date: day(5, 11), accountKey: String(a), amountMinor: 80_000, family: "COLLECTION", reversal: false, transfer: false }),
      expect.objectContaining({ lineId: t.destLine, journalEntryId: t.journalEntryId, date: day(5, 15), accountKey: String(a), amountMinor: 50_000, family: "OWN_TRANSFER", transfer: true }),
    ]);
    expect(all.receipts).toMatchObject({ totalMinor: 230_000, count: 3, restricted: { amountMinor: 0, count: 0 } });
    expect(all.payments.lines).toEqual([
      expect.objectContaining({ lineId: cashOut.lineId, date: day(5, 12), accountKey: "cash", amountMinor: 30_000, family: "EXPENSE" }),
      expect.objectContaining({ lineId: bankOut.lineId, date: day(5, 13), accountKey: String(a), amountMinor: 25_000 }),
      expect.objectContaining({ lineId: t.srcLine, date: day(5, 15), accountKey: "cash", amountMinor: 50_000, family: "OWN_TRANSFER", transfer: true }),
    ]);
    expect(all.payments).toMatchObject({ totalMinor: 105_000, count: 3, restricted: { amountMinor: 0, count: 0 } });
    // Every existing field is still there and still net of transfers.
    expect(r.combined).toMatchObject({ status: "OK", openingMinor: 900_000, inMinor: 180_000, outMinor: 55_000, closingMinor: 1_025_000 });
  });

  test("each account view equals that account's row and lists only its own lines", async () => {
    const { fx, a, cashIn, cashOut, bankIn, bankOut, t } = await twoAccounts();
    const r = await report(fx);
    const cash = statementView(r, "cash");
    expect(cash).toMatchObject({ kind: "cash", active: true, deleted: false });
    expect(cash.rows).toHaveLength(1);
    expect(cash.total).toEqual({
      openingMinor: 500_000, inMinor: 100_000, outMinor: 80_000, closingMinor: 520_000, transfersInMinor: 0, transfersOutMinor: 50_000,
    });
    expect(cash.receipts.lines.map((l) => l.lineId)).toEqual([cashIn.lineId]);
    expect(cash.receipts).toMatchObject({ totalMinor: 100_000, count: 1 });
    expect(cash.payments.lines.map((l) => l.lineId)).toEqual([cashOut.lineId, t.srcLine]);
    expect(cash.payments).toMatchObject({ totalMinor: 80_000, count: 2 });

    const bk = statementView(r, String(a));
    expect(bk).toMatchObject({ kind: "bank", bankAccountId: a, name: "Bank A", active: true, deleted: false, duplicateName: false });
    expect(bk.total).toEqual({
      openingMinor: 400_000, inMinor: 130_000, outMinor: 25_000, closingMinor: 505_000, transfersInMinor: 50_000, transfersOutMinor: 0,
    });
    expect(bk.receipts.lines.map((l) => l.lineId)).toEqual([bankIn.lineId, t.destLine]);
    expect(bk.receipts).toMatchObject({ totalMinor: 130_000, count: 2 });
    expect(bk.payments.lines.map((l) => l.lineId)).toEqual([bankOut.lineId]);
    expect(bk.payments).toMatchObject({ totalMinor: 25_000, count: 1 });
  });
});

describe("a total exists only when it is proven", () => {
  test("bank control activity no listed bank owns (a pre-period unattributed bank line): no total for all, cash still has its own", async () => {
    const fx = await seed();
    const cashIn = await put(fx, { acct: "cash", debit: 4_000, date: day(5, 9), event: "DEPOSIT_RECEIVED" });
    await put(fx, { acct: "bank", debit: 7_000, date: day(4, 20), event: "COLLECTION_PAYMENT", raw: true });
    const r = await report(fx);
    expect(r.combined).toMatchObject({ status: "WITHHELD", reason: "NOT_RECONCILED" });
    expect(r.statements!.map((s) => s.key)).toEqual(["all", "cash"]);
    const all = statementView(r, "all");
    expect(all.total).toBeUndefined();
    expect(all.totalWithheldReason).toBe("NOT_RECONCILED");
    expect(all.receipts.lines.map((l) => l.lineId)).toEqual([cashIn.lineId]);
    for (const side of [all.receipts, all.payments]) {
      expect(side.totalMinor).toBeUndefined();
      expect(side.count).toBeUndefined();
      expect(side.restricted).toBeUndefined();
    }
    const cash = statementView(r, "cash");
    expect(cash.total).toEqual({ openingMinor: 0, inMinor: 4_000, outMinor: 0, closingMinor: 4_000, transfersInMinor: 0, transfersOutMinor: 0 });
    expect(cash.receipts).toMatchObject({ totalMinor: 4_000, count: 1 });
  });

  test("bank activity in the period with no bank row: a withheld bank-side row, never selectable, and no total for all", async () => {
    const fx = await seed();
    await put(fx, { acct: "cash", debit: 4_000, date: day(5, 9), event: "DEPOSIT_RECEIVED" });
    await put(fx, { acct: "bank", debit: 5_000, date: day(5, 10), event: "COLLECTION_PAYMENT", raw: true });
    const r = await report(fx);
    expect(r.statements!.map((s) => s.key)).toEqual(["all", "cash"]);
    const all = statementView(r, "all");
    expect(all.rows[1]).toMatchObject({ key: "bankSide", kind: "bankSide", status: "WITHHELD", reason: "UNATTRIBUTED_GL_ACTIVITY", unattributed: { count: 1, firstDate: day(5, 10) } });
    expect(all.rows[1].openingMinor).toBeUndefined();
    expect(all.rows[1].closingMinor).toBeUndefined();
    expect(all.total).toBeUndefined();
    expect(all.totalWithheldReason).toBe("ACCOUNT_WITHHELD");
  });

  test("a bank over the line cap is withheld without figures: no total for all, no list totals, the other account's lines still listed", async () => {
    const fx = await seed();
    const a = await bank(fx, "Bank A");
    const cashIn = await put(fx, { acct: "cash", debit: 9_000, date: day(5, 9), event: "DEPOSIT_RECEIVED" });
    await fx.t.run(async (ctx) => {
      for (let i = 0; i <= CASH_FLOW_LINE_SCAN_CAP; i++) {
        const journalEntryId = await ctx.db.insert("journalEntries", {
          orgId: fx.orgId, periodId: fx.current._id, journalNumber: `BK-${i}`, accountingDate: day(5, 9), sourceType: "test",
          sourceId: `bk-${i}`, category: "SYSTEM", memo: "bulk", status: "POSTED", currency: "JOD", postedBy: fx.userId, postedAt: 1, createdAt: 1,
        });
        await ctx.db.insert("journalLines", {
          orgId: fx.orgId, journalEntryId, lineNumber: 1, accountId: fx.bank._id, debitMinor: 1, creditMinor: 0,
          currency: "JOD", scale: 3, accountingDate: day(5, 9), bankAccountId: a,
        });
      }
    });
    const r = await report(fx);
    const all = statementView(r, "all");
    expect(all.rows).toEqual([
      expect.objectContaining({ key: "cash", status: "OK", closingMinor: 9_000 }),
      expect.objectContaining({ key: String(a), status: "WITHHELD", reason: "OVER_LIMIT" }),
    ]);
    expect(all.rows[1].inMinor).toBeUndefined();
    expect(all.rows[1].closingMinor).toBeUndefined();
    expect(all.total).toBeUndefined();
    expect(all.totalWithheldReason).toBe("ACCOUNT_WITHHELD");
    expect(all.receipts.lines.map((l) => l.lineId)).toEqual([cashIn.lineId]);
    expect(all.receipts.totalMinor).toBeUndefined();
    expect(all.payments.totalMinor).toBeUndefined();
    const bk = statementView(r, String(a));
    expect(bk.rows).toEqual([expect.objectContaining({ status: "WITHHELD", reason: "OVER_LIMIT" })]);
    expect(bk.total).toBeUndefined();
    expect(bk.totalWithheldReason).toBe("ACCOUNT_WITHHELD");
    expect(bk.receipts).toEqual({ lines: [] });
    expect(bk.payments).toEqual({ lines: [] });
    expect(statementView(r, "cash").total).toMatchObject({ closingMinor: 9_000 });
  });
});

describe("payroll and commission lines for a caller without their permission", () => {
  const finance = ["view:finance", "view:cost_price"];
  async function postAll(fx: Fx) {
    await put(fx, { acct: "cash", credit: 12_000, date: day(5, 9), event: "PAYROLL_PAID" });
    await put(fx, { acct: "cash", credit: 3_000, date: day(5, 9), event: "COMMISSION_PAID" });
    await put(fx, { acct: "cash", credit: 5_000, date: day(5, 9), event: "EXPENSE_POSTED" });
    await put(fx, { acct: "cash", debit: 2_000, date: day(5, 9), event: "PAYROLL_PAID" });
    await put(fx, { acct: "cash", debit: 40_000, date: day(5, 9), event: "DEPOSIT_RECEIVED" });
  }
  const args = (fx: Fx) => ({ orgId: fx.orgId, currency: "JOD", fromDate: FROM, toDate: TO });

  test("restricted lines are counted in the totals, not listed, and reported as a remainder without a date", async () => {
    const fx = await seed();
    await postAll(fx);
    const reader = await member(fx, "cf_finance", finance);
    const r = await reader.query(api.accountingCashFlow.cashReceiptsAndPayments, args(fx));
    const all = statementView(r, "all");
    expect(all.payments.lines.map((l) => l.family)).toEqual(["EXPENSE"]);
    expect(all.payments).toMatchObject({ totalMinor: 20_000, count: 3, restricted: { amountMinor: 15_000, count: 2 } });
    expect(all.receipts.lines.map((l) => l.family)).toEqual(["DEPOSIT"]);
    expect(all.receipts).toMatchObject({ totalMinor: 42_000, count: 2, restricted: { amountMinor: 2_000, count: 1 } });
    expect(all.total).toEqual({ openingMinor: 0, inMinor: 42_000, outMinor: 20_000, closingMinor: 22_000, transfersInMinor: 0, transfersOutMinor: 0 });
    expect(Object.keys(all.payments.restricted!).sort()).toEqual(["amountMinor", "count"]);
    expect(statementView(r, "cash").payments).toMatchObject({ totalMinor: 20_000, count: 3, restricted: { amountMinor: 15_000, count: 2 } });
  });

  test("a payroll viewer sees payroll lines listed and only the commission lines as a remainder; the owner sees everything", async () => {
    const fx = await seed();
    await postAll(fx);
    const pay = await member(fx, "cf_pay", [...finance, "view:payroll"]);
    const p = statementView(await pay.query(api.accountingCashFlow.cashReceiptsAndPayments, args(fx)), "all");
    expect(p.payments.lines.map((l) => l.family).sort()).toEqual(["EXPENSE", "PAYROLL"]);
    expect(p.payments).toMatchObject({ totalMinor: 20_000, count: 3, restricted: { amountMinor: 3_000, count: 1 } });
    expect(p.receipts.restricted).toEqual({ amountMinor: 0, count: 0 });
    const owner = statementView(await report(fx), "all");
    expect(owner.payments.lines.map((l) => l.family).sort()).toEqual(["COMMISSION", "EXPENSE", "PAYROLL"]);
    expect(owner.payments).toMatchObject({ totalMinor: 20_000, count: 3, restricted: { amountMinor: 0, count: 0 } });
    expect(owner.receipts.lines).toHaveLength(2);
  });
});

describe("ordering and identity", () => {
  test("same date: journal number, then line number, then insertion does not matter", async () => {
    const fx = await seed();
    const at = day(5, 10);
    // Inserted in the reverse of the expected order, so a tie-break on the line id alone would give the wrong list.
    const third = await put(fx, { acct: "cash", debit: 3, date: at, event: "DEPOSIT_RECEIVED", journalNumber: "J-003", moneyLineSecond: true });
    const second = await put(fx, { acct: "cash", debit: 2, date: at, event: "DEPOSIT_RECEIVED", journalNumber: "J-003" });
    const first = await put(fx, { acct: "cash", debit: 1, date: at, event: "DEPOSIT_RECEIVED", journalNumber: "J-001" });
    const earlier = await put(fx, { acct: "cash", debit: 4, date: day(5, 9), event: "DEPOSIT_RECEIVED", journalNumber: "J-009" });
    const view = statementView(await report(fx), "all");
    expect(view.receipts.lines.map((l) => l.lineId)).toEqual([earlier.lineId, first.lineId, second.lineId, third.lineId]);
    expect(view.receipts.lines.map((l) => l.amountMinor)).toEqual([4, 1, 2, 3]);
  });

  test("two banks with the same stored name are told apart by key and duplicateName", async () => {
    const fx = await seed();
    const one = await bank(fx, "Arab Bank");
    const two = await bank(fx, "Arab Bank");
    const solo = await bank(fx, "Solo Bank");
    const r = await report(fx);
    const views = r.statements!.filter((s) => s.kind === "bank");
    expect(views.map((s) => s.key).sort()).toEqual([String(one), String(two), String(solo)].sort());
    expect(statementView(r, String(one))).toMatchObject({ name: "Arab Bank", duplicateName: true });
    expect(statementView(r, String(two))).toMatchObject({ name: "Arab Bank", duplicateName: true });
    expect(statementView(r, String(solo))).toMatchObject({ name: "Solo Bank", duplicateName: false });
    expect(statementView(r, "all").rows.filter((x) => x.duplicateName)).toHaveLength(2);
  });

  test("a deleted bank is a view with its flags; cash has no display name", async () => {
    const fx = await seed();
    const a = await bank(fx, "Gone");
    await put(fx, { acct: "bank", bankId: a, debit: 5_000, date: day(5, 10), event: "COLLECTION_PAYMENT" });
    await put(fx, { acct: "bank", bankId: a, credit: 5_000, date: day(5, 12), event: "SUPPLIER_PAYMENT_SETTLED" });
    await fx.asOwner.mutation(api.bankAccounts.deactivate, { orgId: fx.orgId, bankAccountId: a });
    const r = await report(fx);
    expect(statementView(r, String(a))).toMatchObject({ deleted: true, name: "Gone" });
    expect(statementView(r, "cash").name).toBeUndefined();
    expect(statementView(r, "all").rows[0].name).toBeUndefined();
  });
});

describe("existing fields are untouched", () => {
  test("accounts, combined, statuses and notYetPosted equal their values before the statement view existed", async () => {
    const fx = await seed();
    await put(fx, { acct: "cash", debit: 500_000, date: day(4, 20), event: "DEPOSIT_RECEIVED" });
    const receipt = await put(fx, { acct: "cash", debit: 100_000, date: day(5, 10), event: "DEPOSIT_RECEIVED" });
    const expense = await put(fx, { acct: "cash", credit: 30_000, date: day(5, 12), event: "EXPENSE_POSTED" });
    const r = await report(fx);
    const { statements, generatedAt, ...rest } = r;
    expect(statements).toBeDefined();
    expect(typeof generatedAt).toBe("number");
    const line = (id: unknown, entry: unknown, date: number, family: string, inMinor: number, outMinor: number) => ({
      lineId: id, journalEntryId: entry, date, family, description: expect.stringMatching(/^line \d+$/), inMinor, outMinor, reversal: false, transfer: false,
    });
    expect(rest).toEqual({
      status: "OK", currency: "JOD", fromDate: FROM, toDate: TO, basis: "UTC_LEDGER_POSTED", notYetPosted: { count: 0, atLeast: false },
      accounts: [{
        kind: "cash", name: "Cash", active: true, deleted: false, status: "OK",
        openingMinor: 500_000, closingMinor: 570_000, inMinor: 100_000, outMinor: 30_000, transfersInMinor: 0, transfersOutMinor: 0,
        groups: [
          { family: "DEPOSIT", inMinor: 100_000, outMinor: 0, count: 1, restricted: false },
          { family: "EXPENSE", inMinor: 0, outMinor: 30_000, count: 1, restricted: false },
        ],
        lines: [
          line(receipt.lineId, receipt.journalEntryId, day(5, 10), "DEPOSIT", 100_000, 0),
          line(expense.lineId, expense.journalEntryId, day(5, 12), "EXPENSE", 0, 30_000),
        ],
      }],
      combined: {
        status: "OK", openingMinor: 500_000, closingMinor: 570_000, inMinor: 100_000, outMinor: 30_000,
        transfersInMinor: 0, transfersOutMinor: 0, transfersNetMinor: 0,
        groups: [
          { family: "DEPOSIT", inMinor: 100_000, outMinor: 0, count: 1, restricted: false },
          { family: "EXPENSE", inMinor: 0, outMinor: 30_000, count: 1, restricted: false },
        ],
      },
    });
  });

  test("a whole report withheld (reset in progress) carries no statements", async () => {
    const fx = await seed();
    await fx.t.run((ctx) => ctx.db.patch(fx.orgId, { financialResetGeneration: 2, financialResetCompletedGeneration: 1 }));
    expect((await report(fx)).statements).toBeUndefined();
  });
});

describe("buildStatements, called directly", () => {
  const feed = (debitMinor: number) => ({
    lineId: "l1" as never, journalEntryId: "e1" as never, journalNumber: "J-1", lineNumber: 1, date: 1, description: "d", family: "DEPOSIT",
    reversal: false, transfer: false, debitMinor, creditMinor: 0, restricted: false,
  });
  const cash = (inMinor: number, listed: number) => ({
    kind: "cash" as const, name: "Cash", active: true, deleted: false, status: "OK" as const, openingMinor: 0, inMinor, outMinor: 0,
    closingMinor: inMinor, transfersInMinor: 0, transfersOutMinor: 0, groups: [], lines: [], feed: [feed(listed)],
  });
  test("consistent list and summary: total and list totals agree", () => {
    const cashView = buildStatements([cash(10, 10)], { opening: 0, closing: 0 })[1];
    expect(cashView.total).toMatchObject({ inMinor: 10, closingMinor: 10 });
    expect(cashView.receipts).toMatchObject({ totalMinor: 10, count: 1 });
  });
  test("a list that disagrees with the summary shows no total and no list totals, never two answers", () => {
    const [all, cashView] = buildStatements([cash(10, 7)], { opening: 0, closing: 0 });
    for (const view of [all, cashView]) {
      expect(view.total).toBeUndefined();
      expect(view.totalWithheldReason).toBe("NOT_RECONCILED");
      expect(view.receipts.totalMinor).toBeUndefined();
    }
  });
});

describe("surviving-mutant guards (seat 2)", () => {
  const finance = ["view:finance", "view:cost_price"];
  const args = (fx: Fx) => ({ orgId: fx.orgId, currency: "JOD", fromDate: FROM, toDate: TO });

  test("restricted payroll and commission lines stay unlisted when the view's total is withheld by another account", async () => {
    const fx = await seed();
    const a = await bank(fx, "Bank A");
    await put(fx, { acct: "cash", credit: 12_000, date: day(5, 9), event: "PAYROLL_PAID" });
    await put(fx, { acct: "cash", credit: 3_000, date: day(5, 9), event: "COMMISSION_PAID" });
    await put(fx, { acct: "cash", credit: 5_000, date: day(5, 9), event: "EXPENSE_POSTED" });
    await fx.t.run(async (ctx) => {
      for (let i = 0; i <= CASH_FLOW_LINE_SCAN_CAP; i++) {
        const journalEntryId = await ctx.db.insert("journalEntries", {
          orgId: fx.orgId, periodId: fx.current._id, journalNumber: `BK-${i}`, accountingDate: day(5, 9), sourceType: "test",
          sourceId: `bk-${i}`, category: "SYSTEM", memo: "bulk", status: "POSTED", currency: "JOD", postedBy: fx.userId, postedAt: 1, createdAt: 1,
        });
        await ctx.db.insert("journalLines", {
          orgId: fx.orgId, journalEntryId, lineNumber: 1, accountId: fx.bank._id, debitMinor: 1, creditMinor: 0,
          currency: "JOD", scale: 3, accountingDate: day(5, 9), bankAccountId: a,
        });
      }
    });
    const plain = await member(fx, "cf_plain", finance);
    const payOnly = await member(fx, "cf_payonly", [...finance, "view:payroll"]);
    const comOnly = await member(fx, "cf_comonly", [...finance, "view:commissions"]);
    const families = async (who: typeof plain) => {
      const all = statementView(await who.query(api.accountingCashFlow.cashReceiptsAndPayments, args(fx)), "all");
      expect(all.total).toBeUndefined();
      expect(all.payments.totalMinor).toBeUndefined();
      expect(all.payments.restricted).toBeUndefined();
      return all.payments.lines.map((l) => l.family).sort();
    };
    expect(await families(plain)).toEqual(["EXPENSE"]);
    expect(await families(payOnly)).toEqual(["EXPENSE", "PAYROLL"]);
    expect(await families(comOnly)).toEqual(["COMMISSION", "EXPENSE"]);
  });

  const feedLine = (id: string, debitMinor: number) => ({
    lineId: id as never, journalEntryId: "e1" as never, journalNumber: "J-1", lineNumber: 1, date: 1, description: "d", family: "DEPOSIT",
    reversal: false, transfer: false, debitMinor, creditMinor: 0, restricted: false,
  });
  const cashAccount = { kind: "cash" as const, name: "Cash", active: true, deleted: false, status: "OK" as const, openingMinor: 0, inMinor: 0, outMinor: 0,
    closingMinor: 0, transfersInMinor: 0, transfersOutMinor: 0, groups: [], lines: [] };
  const bankAccount = { ...cashAccount, kind: "bank" as const, name: "B", bankAccountId: "b1" as never, openingMinor: 100, closingMinor: 100 };

  test.each([
    ["opening differs only", { opening: 150, closing: 100 }],
    ["closing differs only", { opening: 100, closing: 150 }],
    ["control total unknown (null)", null],
  ])("the all-accounts total is withheld when the bank control check fails: %s", (_name, control) => {
    const [all] = buildStatements([cashAccount, bankAccount], control);
    expect(all.total).toBeUndefined();
    expect(all.totalWithheldReason).toBe("NOT_RECONCILED");
    expect(all.receipts.totalMinor).toBeUndefined();
  });
  test("positive control: banks that sum to the control total give the all-accounts total", () => {
    const [all] = buildStatements([cashAccount, bankAccount], { opening: 100, closing: 100 });
    expect(all.total).toMatchObject({ openingMinor: 100, closingMinor: 100 });
  });

  test("two lines equal on date, journal number and line number in different accounts: cash first, whatever the line ids", () => {
    const cash = { ...cashAccount, inMinor: 5, closingMinor: 5, feed: [feedLine("z-cash-line", 5)] };
    const bk = { ...bankAccount, inMinor: 7, closingMinor: 107, feed: [feedLine("a-bank-line", 7)] };
    const [all] = buildStatements([cash, bk], { opening: 100, closing: 107 });
    expect(all.receipts.lines.map((l) => [l.lineId, l.accountKey])).toEqual([["z-cash-line", "cash"], ["a-bank-line", "b1"]]);
  });

  test("a one-legged own transfer: the all-accounts total stays gross (out 50,000, in 0) while combined is NOT_RECONCILED", async () => {
    const fx = await seed();
    await bank(fx, "Bank A");
    await put(fx, { acct: "cash", debit: 200_000, date: day(5, 6), event: "DEPOSIT_RECEIVED" });
    await put(fx, { acct: "cash", credit: 50_000, date: day(5, 10), event: "TREASURY_TRANSFER" });
    const r = await report(fx);
    expect(r.combined).toMatchObject({ status: "WITHHELD", reason: "NOT_RECONCILED" });
    expect(statementView(r, "all").total).toEqual({
      openingMinor: 0, inMinor: 200_000, outMinor: 50_000, closingMinor: 150_000, transfersInMinor: 0, transfersOutMinor: 50_000,
    });
  });
});

describe("read budget", () => {
  test("the statement view asks for read headroom exactly as often as before (no new read): 12 questions for the two-account fixture", async () => {
    const { fx } = await twoAccounts();
    const spy = vi.spyOn(headroom, "hasReadHeadroom");
    const r = await report(fx);
    expect(spy).toHaveBeenCalledTimes(12); // measured on main (52294495a) before the change
    expect(r.statements).toHaveLength(3);
  });
});

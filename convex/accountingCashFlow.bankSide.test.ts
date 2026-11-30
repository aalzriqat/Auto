/**
 * SCRUM-1045 - Cash receipts and payments report: the bank side. The combined figure exists only when every account is OK
 * and the banks sum to the bank control total (the report's invariant); every way the bank side cannot be checked is a
 * visible withheld bank row, never a silent absence. Also: the failure path, headroom refusals, real-shape transfers, and
 * the read budget under enforced Convex ceilings. Fixture: test-utils/cashFlowFixture.ts.
 */
import { afterEach, describe, expect, test, vi } from "vitest";
import * as headroom from "./utils/transactionReadHeadroom";
import * as bankBook from "./accounting/bankBookBalances";
import * as assembly from "./accounting/cashFlowAssembly";
import { CASH_FLOW_LINE_SCAN_CAP } from "./accountingCashFlow";
import type { Doc, Id } from "./_generated/dataModel";
import { FROM, TO, Y, account, bank, day, put, putTransfer, report, seed as seedFixture, statementView } from "../test-utils/cashFlowFixture";

const MODULE_GLOB = import.meta.glob("./**/*.*s");
const seed = () => seedFixture(MODULE_GLOB);
afterEach(() => vi.restoreAllMocks());

describe("the combined figure needs a checkable bank side", () => {
  test("more than 50 bank rows, none of the first 50 in the currency: banks are withheld and so is the combined figure", async () => {
    const fx = await seed();
    await put(fx, { acct: "cash", debit: 4_000, date: day(5, 9), event: "DEPOSIT_RECEIVED" });
    await fx.t.run(async (ctx) => {
      for (let i = 0; i < 51; i++) {
        await ctx.db.insert("bankAccounts", {
          orgId: fx.orgId, name: `B${i}`, currency: i < 50 ? "USD" : "JOD", openingBalanceMinor: 0, openingBalanceDate: 0, isActive: true,
          isReconciliationTarget: false, createdBy: fx.userId, createdAt: i, updatedAt: i,
        });
      }
    });
    const r = await report(fx);
    expect(account(r, "cash")).toMatchObject({ status: "OK", closingMinor: 4_000 });
    const banks = r.accounts.filter((x) => x.kind === "bank");
    expect(banks.length).toBeGreaterThan(0);
    for (const b of banks) expect(b).toMatchObject({ status: "WITHHELD", reason: "PROOF_TOO_LARGE" });
    expect(r.combined).toMatchObject({ status: "WITHHELD", reason: "ACCOUNT_WITHHELD" });
    expect(r.combined?.closingMinor).toBeUndefined();
  });

  test("a non-unique bank control account with no bank row in the currency withholds the bank side and the combined figure", async () => {
    const fx = await seed();
    await put(fx, { acct: "cash", debit: 4_000, date: day(5, 9), event: "DEPOSIT_RECEIVED" });
    await fx.t.run((ctx) => ctx.db.insert("chartOfAccounts", { ...(({ _id, _creationTime, ...rest }) => rest)(fx.bank), code: "1119" }));
    await put(fx, { acct: "bank", debit: 2_000, date: day(5, 10), event: "COLLECTION_PAYMENT", raw: true }); // control money in this currency
    const r = await report(fx);
    expect(account(r, "cash")).toMatchObject({ status: "OK", closingMinor: 4_000 });
    const banks = r.accounts.filter((x) => x.kind === "bank");
    expect(banks).toHaveLength(1);
    expect(banks[0]).toMatchObject({ status: "WITHHELD", reason: "BANK_ACCOUNT_AMBIGUOUS" });
    expect(r.combined).toMatchObject({ status: "WITHHELD", reason: "ACCOUNT_WITHHELD" });
  });

  test("a non-unique bank control account withholds the combined figure even when nothing is posted to it", async () => {
    const fx = await seed();
    await fx.t.run((ctx) => ctx.db.insert("chartOfAccounts", { ...(({ _id, _creationTime, ...rest }) => rest)(fx.bank), code: "1119" }));
    const r = await report(fx);
    expect(r.combined).toMatchObject({ status: "WITHHELD" });
    expect(r.accounts.some((x) => x.kind === "bank" && x.status === "WITHHELD")).toBe(true);
  });

  test("a healthy organisation with no bank accounts still gets a combined figure (control account unique, nothing in it)", async () => {
    const fx = await seed();
    await put(fx, { acct: "cash", debit: 4_000, date: day(5, 9), event: "DEPOSIT_RECEIVED" });
    const r = await report(fx);
    expect(r.accounts.filter((x) => x.kind === "bank")).toHaveLength(0);
    expect(r.combined).toMatchObject({ status: "OK", closingMinor: 4_000 });
  });
});

describe("bank control movement that no listed row owns", () => {
  test("no bank row in the currency, control lines +5,000 and -5,000 inside the period: bank side withheld, combined withheld", async () => {
    const fx = await seed();
    await put(fx, { acct: "cash", debit: 4_000, date: day(5, 9), event: "DEPOSIT_RECEIVED" });
    await put(fx, { acct: "bank", debit: 5_000, date: day(5, 10), event: "COLLECTION_PAYMENT", raw: true });
    await put(fx, { acct: "bank", credit: 5_000, date: day(5, 20), event: "SUPPLIER_PAYMENT_SETTLED", raw: true });
    const r = await report(fx);
    expect(account(r, "cash")).toMatchObject({ status: "OK", closingMinor: 4_000 });
    const banks = r.accounts.filter((x) => x.kind === "bank");
    expect(banks).toHaveLength(1);
    expect(banks[0]).toMatchObject({ status: "WITHHELD", reason: "UNATTRIBUTED_GL_ACTIVITY", unattributed: { count: 2, firstDate: day(5, 10) } });
    expect(r.combined).toMatchObject({ status: "WITHHELD", reason: "ACCOUNT_WITHHELD" });
  });

  test("a DRAFT bank control line in the period is not movement: the combined figure stays OK", async () => {
    const fx = await seed();
    await put(fx, { acct: "cash", debit: 4_000, date: day(5, 9), event: "DEPOSIT_RECEIVED" });
    await put(fx, { acct: "bank", debit: 5_000, date: day(5, 10), event: "COLLECTION_PAYMENT", status: "DRAFT" });
    const r = await report(fx);
    expect(r.accounts.filter((x) => x.kind === "bank")).toHaveLength(0);
    expect(r.combined).toMatchObject({ status: "OK", closingMinor: 4_000 });
  });

  test("only a bank of another currency exists, control lines +1,000 on 1 May and -1,000 on 10 June, period 1 May to 30 June: withheld", async () => {
    const fx = await seed();
    const usd = await bank(fx, "Dollar", "USD");
    await put(fx, { acct: "bank", bankId: usd, debit: 1_000, date: day(4, 1), event: "COLLECTION_PAYMENT", raw: true });
    await put(fx, { acct: "bank", bankId: usd, credit: 1_000, date: day(5, 10), event: "SUPPLIER_PAYMENT_SETTLED", raw: true });
    const r = await report(fx, { fromDate: Date.UTC(Y, 4, 1), toDate: TO });
    const banks = r.accounts.filter((x) => x.kind === "bank");
    expect(banks).toHaveLength(1);
    expect(banks[0]).toMatchObject({ status: "WITHHELD", reason: "UNATTRIBUTED_GL_ACTIVITY", unattributed: { count: 2, firstDate: day(4, 1) } });
    expect(r.combined).toMatchObject({ status: "WITHHELD", reason: "ACCOUNT_WITHHELD" });
  });

  test("a bank of the currency exists and unattributed control lines net to zero inside the period: that bank is withheld", async () => {
    const fx = await seed();
    const a = await bank(fx, "Bank A");
    await put(fx, { acct: "bank", bankId: a, debit: 1_000, date: day(5, 8), event: "COLLECTION_PAYMENT" });
    await put(fx, { acct: "bank", debit: 5_000, date: day(5, 10), event: "COLLECTION_PAYMENT", raw: true, aggregate: true });
    await put(fx, { acct: "bank", credit: 5_000, date: day(5, 20), event: "SUPPLIER_PAYMENT_SETTLED", raw: true, aggregate: true });
    const r = await report(fx);
    expect(account(r, "bank", a)).toMatchObject({ status: "WITHHELD", reason: "UNATTRIBUTED_GL_ACTIVITY", unattributed: { count: 2, firstDate: day(5, 10) } });
    expect(r.combined).toMatchObject({ status: "WITHHELD" });
  });

  async function strayEntry(fx: Awaited<ReturnType<typeof seed>>, accountId: Id<"chartOfAccounts">) {
    await fx.t.runUnwrapped(async (ctx) => {
      const journalEntryId = await ctx.db.insert("journalEntries", {
        orgId: fx.orgId, periodId: fx.current._id, journalNumber: "STRAY-1", accountingDate: day(5, 12), sourceType: "test", sourceId: "stray",
        category: "SYSTEM", memo: "stray", status: "POSTED", currency: "JOD", postedBy: fx.userId, postedAt: day(5, 12), createdAt: day(5, 12),
      });
      await ctx.db.insert("journalLines", {
        orgId: fx.orgId, journalEntryId, lineNumber: 1, accountId, debitMinor: 700, creditMinor: 0, currency: "JOD", scale: 3, accountingDate: day(5, 12),
      });
    });
  }
  const duplicate = (fx: Awaited<ReturnType<typeof seed>>, source: Doc<"chartOfAccounts">, code: string) =>
    fx.t.run((ctx) => ctx.db.insert("chartOfAccounts", { ...(({ _id, _creationTime, ...rest }) => rest)(source), code, active: false }));

  test("an inactive duplicate cash control account that moved in the period withholds cash and the combined figure", async () => {
    const fx = await seed();
    await put(fx, { acct: "cash", debit: 4_000, date: day(5, 9), event: "DEPOSIT_RECEIVED" });
    await strayEntry(fx, await duplicate(fx, fx.cash, "1198"));
    const r = await report(fx);
    expect(account(r, "cash")).toMatchObject({ status: "WITHHELD", reason: "CASH_ACCOUNT_AMBIGUOUS" });
    expect(r.combined).toMatchObject({ status: "WITHHELD", reason: "ACCOUNT_WITHHELD" });
  });

  test("an inactive duplicate bank control account that moved in the period withholds the bank side and the combined figure", async () => {
    const fx = await seed();
    await put(fx, { acct: "cash", debit: 4_000, date: day(5, 9), event: "DEPOSIT_RECEIVED" });
    await strayEntry(fx, await duplicate(fx, fx.bank, "1119"));
    const r = await report(fx);
    expect(r.accounts.filter((x) => x.kind === "bank")[0]).toMatchObject({ status: "WITHHELD", reason: "BANK_ACCOUNT_AMBIGUOUS" });
    expect(r.combined).toMatchObject({ status: "WITHHELD" });
  });
});
describe("unattributed bank lines (F: date and count cover every line the bank cannot own)", () => {
  async function foreignBank(fx: Awaited<ReturnType<typeof seed>>) {
    return await fx.t.run(async (ctx) => {
      const other = await ctx.db.insert("organizations", { name: "Elsewhere", createdAt: 1 });
      return await ctx.db.insert("bankAccounts", {
        orgId: other, name: "Foreign", currency: "JOD", openingBalanceMinor: 0, openingBalanceDate: 0, isActive: true,
        isReconciliationTarget: false, createdBy: fx.userId, createdAt: 1, updatedAt: 1,
      });
    });
  }

  test("lines attributed to a wrong-currency bank or to another organisation's bank are counted with their earliest date", async () => {
    const fx = await seed();
    const a = await bank(fx, "Bank A");
    const usd = await bank(fx, "Dollar", "USD");
    const foreign = await foreignBank(fx);
    await put(fx, { acct: "bank", bankId: a, debit: 1_000, date: day(5, 10), event: "COLLECTION_PAYMENT" });
    await put(fx, { acct: "bank", bankId: usd, debit: 2_000, date: day(5, 12), event: "COLLECTION_PAYMENT", raw: true });
    await put(fx, { acct: "bank", bankId: foreign, debit: 3_000, date: day(5, 8), event: "COLLECTION_PAYMENT", raw: true });
    const bk = account(await report(fx), "bank", a);
    expect(bk).toMatchObject({ status: "WITHHELD", reason: "UNATTRIBUTED_GL_ACTIVITY" });
    expect(bk.unattributed).toEqual({ count: 2, firstDate: day(5, 8) });
  });
});

describe("bank balance history", () => {
  test("a bank whose balance history is incomplete is withheld BALANCE_HISTORY_INCOMPLETE, never a number", async () => {
    const fx = await seed();
    const a = await bank(fx, "Bank A");
    // A raw attributed line with no aggregate state behind it: the book balance cannot be proven.
    await put(fx, { acct: "bank", bankId: a, debit: 1_000, date: day(5, 10), event: "COLLECTION_PAYMENT", raw: true });
    const r = await report(fx);
    const bk = account(r, "bank", a);
    expect(bk).toMatchObject({ status: "WITHHELD", reason: "BALANCE_HISTORY_INCOMPLETE" });
    expect(bk.closingMinor).toBeUndefined();
    expect(r.combined).toMatchObject({ status: "WITHHELD", reason: "ACCOUNT_WITHHELD" });
  });
});

describe("failure and headroom", () => {
  test("an unexpected failure inside the read withholds the whole report as UNAVAILABLE without accounts or internals", async () => {
    const fx = await seed();
    await put(fx, { acct: "cash", debit: 1_000, date: day(5, 10), event: "DEPOSIT_RECEIVED" });
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.spyOn(headroom, "hasReadHeadroom").mockRejectedValue(new Error("internal table detail xyz"));
    const r = await report(fx);
    expect(r).toMatchObject({ status: "WITHHELD", reason: "UNAVAILABLE", accounts: [] });
    expect(r.combined).toBeUndefined();
    expect(JSON.stringify(r)).not.toContain("xyz");
    expect(logged).toHaveBeenCalled();
  });

  test("no headroom before the bank balance reads: every bank is withheld OVER_LIMIT, cash stays, no balance read is made", async () => {
    const fx = await seed();
    const a = await bank(fx, "Bank A");
    // No entries, so the headroom questions are exactly: outbox x2, cash line range, bank line range, then each balance read.
    const spy = vi.spyOn(headroom, "hasReadHeadroom");
    spy.mockResolvedValueOnce(true).mockResolvedValueOnce(true).mockResolvedValueOnce(true).mockResolvedValueOnce(true).mockResolvedValue(false);
    const balances = vi.spyOn(bankBook, "computeBankBalances");
    const r = await report(fx);
    expect(account(r, "cash")).toMatchObject({ status: "OK" });
    expect(account(r, "bank", a)).toMatchObject({ status: "WITHHELD", reason: "OVER_LIMIT" });
    expect(r.combined).toMatchObject({ status: "WITHHELD", reason: "ACCOUNT_WITHHELD" });
    expect(balances).not.toHaveBeenCalled();
  });

  test("no headroom between the two bank balance reads: the closing read is not made and the banks are withheld", async () => {
    const fx = await seed();
    const a = await bank(fx, "Bank A");
    const spy = vi.spyOn(headroom, "hasReadHeadroom");
    spy.mockResolvedValueOnce(true).mockResolvedValueOnce(true).mockResolvedValueOnce(true).mockResolvedValueOnce(true)
      .mockResolvedValueOnce(true).mockResolvedValue(false);
    const balances = vi.spyOn(bankBook, "computeBankBalances");
    const r = await report(fx);
    expect(account(r, "bank", a)).toMatchObject({ status: "WITHHELD", reason: "OVER_LIMIT" });
    expect(balances).toHaveBeenCalledTimes(1);
  });

  test("no headroom before the bank line range: no bank line is read, banks are withheld OVER_LIMIT", async () => {
    const fx = await seed();
    const a = await bank(fx, "Bank A");
    await put(fx, { acct: "bank", bankId: a, debit: 1_000, date: day(5, 10), event: "COLLECTION_PAYMENT" });
    const spy = vi.spyOn(headroom, "hasReadHeadroom");
    // outbox x2 and the cash line range answer yes; the bank line range is the fourth question.
    spy.mockResolvedValueOnce(true).mockResolvedValueOnce(true).mockResolvedValueOnce(true).mockResolvedValue(false);
    const lineReads = vi.spyOn(assembly, "readLines");
    const r = await report(fx);
    expect(account(r, "bank", a)).toMatchObject({ status: "WITHHELD", reason: "OVER_LIMIT" });
    expect(lineReads).toHaveBeenCalledTimes(1); // the cash range only
  });

  test("no headroom before the cash line range: cash is withheld OVER_LIMIT before any line is read", async () => {
    const fx = await seed();
    const spy = vi.spyOn(headroom, "hasReadHeadroom");
    spy.mockResolvedValueOnce(true).mockResolvedValueOnce(true).mockResolvedValue(false);
    const lineReads = vi.spyOn(assembly, "readLines");
    const r = await report(fx);
    expect(lineReads).not.toHaveBeenCalled(); // neither the cash range nor the bank control range of the no-bank-row check
    expect(r.accounts.filter((x) => x.kind === "bank")).toEqual([expect.objectContaining({ status: "WITHHELD", reason: "OVER_LIMIT" })]);
    expect(account(r, "cash")).toMatchObject({ status: "WITHHELD", reason: "OVER_LIMIT" });
    expect(r.combined).toMatchObject({ status: "WITHHELD", reason: "ACCOUNT_WITHHELD" });
  });
  test("no headroom before the outbox count: the count is a lower bound, flagged, not an error", async () => {
    const fx = await seed();
    vi.spyOn(headroom, "hasReadHeadroom").mockResolvedValue(false);
    const r = await report(fx);
    expect(r.status).toBe("OK");
    expect(r.notYetPosted).toMatchObject({ atLeast: true });
  });
});

describe("own transfers in their real shape (one entry, a cash line and a bank line)", () => {
  test("cash to bank in one entry: both legs are transfers and the combined figure excludes them", async () => {
    const fx = await seed();
    const a = await bank(fx, "Bank A");
    await put(fx, { acct: "cash", debit: 200_000, date: day(5, 6), event: "DEPOSIT_RECEIVED" });
    const t = await putTransfer(fx, { from: "cash", bankId: a, amount: 50_000, date: day(5, 10) });
    const r = await report(fx);
    const cash = account(r, "cash"), bk = account(r, "bank", a);
    expect(cash).toMatchObject({ status: "OK", transfersOutMinor: 50_000, transfersInMinor: 0, closingMinor: 150_000 });
    expect(bk).toMatchObject({ status: "OK", transfersInMinor: 50_000, transfersOutMinor: 0, closingMinor: 50_000 });
    expect(cash.lines.find((l) => l.lineId === t.srcLine)).toMatchObject({ journalEntryId: t.journalEntryId, transfer: true, family: "OWN_TRANSFER" });
    expect(bk.lines.find((l) => l.lineId === t.destLine)).toMatchObject({ journalEntryId: t.journalEntryId, transfer: true, family: "OWN_TRANSFER" });
    expect(r.combined).toMatchObject({ status: "OK", inMinor: 200_000, outMinor: 0, transfersNetMinor: 0, closingMinor: 200_000 });
  });

  test("bank to cash in one entry is the mirror image", async () => {
    const fx = await seed();
    const a = await bank(fx, "Bank A");
    await put(fx, { acct: "bank", bankId: a, debit: 80_000, date: day(5, 6), event: "COLLECTION_PAYMENT" });
    await putTransfer(fx, { from: "bank", bankId: a, amount: 30_000, date: day(5, 10) });
    const r = await report(fx);
    expect(account(r, "cash")).toMatchObject({ status: "OK", transfersInMinor: 30_000, closingMinor: 30_000 });
    expect(account(r, "bank", a)).toMatchObject({ status: "OK", transfersOutMinor: 30_000, closingMinor: 50_000 });
    expect(r.combined).toMatchObject({ status: "OK", inMinor: 80_000, outMinor: 0, transfersNetMinor: 0, closingMinor: 80_000 });
  });
});

describe("read budget under enforced Convex ceilings (transactionLimits)", () => {
  test("call budget respected: the worst allowed scan (cap lines on cash and on a bank, each its own entry and event) is not UNAVAILABLE", async () => {
    const fx = await seedFixture(MODULE_GLOB, { transactionLimits: true });
    const a = await bank(fx, "Bank A");
    for (let i = 0; i < CASH_FLOW_LINE_SCAN_CAP; i++) {
      await put(fx, { acct: "cash", debit: 1, date: day(5, 10), event: "DEPOSIT_RECEIVED" });
      await put(fx, { acct: "bank", bankId: a, debit: 1, date: day(5, 11), event: "COLLECTION_PAYMENT" });
    }
    const r = await report(fx, { fromDate: FROM, toDate: TO });
    expect(r.reason).not.toBe("UNAVAILABLE");
    expect(r.status).toBe("OK");
    expect(account(r, "cash")).toMatchObject({ status: "OK", inMinor: CASH_FLOW_LINE_SCAN_CAP, closingMinor: CASH_FLOW_LINE_SCAN_CAP });
    expect(account(r, "bank", a)).toMatchObject({ status: "OK", inMinor: CASH_FLOW_LINE_SCAN_CAP });
    expect(r.combined).toMatchObject({ status: "OK", closingMinor: 2 * CASH_FLOW_LINE_SCAN_CAP });
    // The statement view adds no read: at the worst allowed scan it is still returned, complete, inside the same limits.
    const all = statementView(r, "all");
    expect(all.total).toMatchObject({ inMinor: 2 * CASH_FLOW_LINE_SCAN_CAP, closingMinor: 2 * CASH_FLOW_LINE_SCAN_CAP });
    expect(all.receipts).toMatchObject({ totalMinor: 2 * CASH_FLOW_LINE_SCAN_CAP, count: 2 * CASH_FLOW_LINE_SCAN_CAP });
    expect(all.receipts.lines).toHaveLength(2 * CASH_FLOW_LINE_SCAN_CAP);
  }, 300_000);
});

describe("combine, called directly: the banks must sum to the bank control total at each bound", () => {
  const ok = (kind: "cash" | "bank", opening: number, closing: number) => ({
    kind, name: kind, active: true, deleted: false, status: "OK" as const, openingMinor: opening, closingMinor: closing,
    inMinor: Math.max(closing - opening, 0), outMinor: Math.max(opening - closing, 0), transfersInMinor: 0, transfersOutMinor: 0, groups: [], lines: [],
  });
  const accounts = [ok("cash", 0, 0), ok("bank", 100, 200)];
  test("equal totals: OK", () => {
    expect(assembly.combine(accounts, { opening: 100, closing: 200 })).toMatchObject({ status: "OK", closingMinor: 200 });
  });
  test("opening differs only: NOT_RECONCILED", () => {
    expect(assembly.combine(accounts, { opening: 150, closing: 200 })).toMatchObject({ status: "WITHHELD", reason: "NOT_RECONCILED" });
  });
  test("closing differs only: NOT_RECONCILED", () => {
    expect(assembly.combine(accounts, { opening: 100, closing: 250 })).toMatchObject({ status: "WITHHELD", reason: "NOT_RECONCILED" });
  });
  test("an unknown control total is never equal: NOT_RECONCILED", () => {
    expect(assembly.combine(accounts, null)).toMatchObject({ status: "WITHHELD", reason: "NOT_RECONCILED" });
  });
});

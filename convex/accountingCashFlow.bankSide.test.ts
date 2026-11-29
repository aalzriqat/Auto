/**
 * SCRUM-1045 - Cash receipts and payments report: the bank side. The combined figure exists only when every account is OK
 * and the banks sum to the bank control total (the report's invariant); every way the bank side cannot be checked is a
 * visible withheld bank row, never a silent absence. Also: the failure path, headroom refusals, real-shape transfers, and
 * the read budget under enforced Convex ceilings. Fixture: test-utils/cashFlowFixture.ts.
 */
import { afterEach, describe, expect, test, vi } from "vitest";
import * as headroom from "./utils/transactionReadHeadroom";
import * as bankBook from "./accounting/bankBookBalances";
import { CASH_FLOW_LINE_SCAN_CAP } from "./accountingCashFlow";
import { FROM, TO, account, bank, day, put, putTransfer, report, seed as seedFixture } from "../test-utils/cashFlowFixture";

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

  test("no headroom before the cash line range: cash is withheld OVER_LIMIT before any line is read", async () => {
    const fx = await seed();
    const spy = vi.spyOn(headroom, "hasReadHeadroom");
    spy.mockResolvedValueOnce(true).mockResolvedValueOnce(true).mockResolvedValue(false);
    const r = await report(fx);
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
  }, 300_000);
});

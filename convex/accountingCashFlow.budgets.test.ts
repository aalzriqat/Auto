/**
 * SCRUM-1045 - Cash receipts and payments report: read budgets, proof limits, control accounts and classification.
 * Fixture and helpers: test-utils/cashFlowFixture.ts. Core invariant cases: accountingCashFlow.test.ts.
 */
import { describe, expect, test, vi } from "vitest";
import * as headroom from "./utils/transactionReadHeadroom";
import { CASH_FLOW_LINE_SCAN_CAP } from "./accountingCashFlow";
import { incrementAccountSnapshot } from "./accounting/accountSnapshots";
import { FROM, TO, Y, account, bank, day, put, report, seed as seedFixture, type Fx } from "../test-utils/cashFlowFixture";

const MODULE_GLOB = import.meta.glob("./**/*.*s");
const seed = () => seedFixture(MODULE_GLOB);
describe("budgets and proofs", () => {
  async function bulkCashLines(fx: Fx, count: number, date: number) {
    await fx.t.run(async (ctx) => {
      for (let i = 0; i < count; i++) {
        const journalEntryId = await ctx.db.insert("journalEntries", {
          orgId: fx.orgId, periodId: fx.current._id, journalNumber: `P-${i}`, accountingDate: date, sourceType: "test",
          sourceId: `p-${i}`, category: "SYSTEM", memo: "bulk", status: "POSTED", currency: "JOD",
          postedBy: fx.userId, postedAt: date, createdAt: date,
        });
        await ctx.db.insert("journalLines", {
          orgId: fx.orgId, journalEntryId, lineNumber: 1, accountId: fx.cash._id, debitMinor: 1, creditMinor: 0,
          currency: "JOD", scale: 3, accountingDate: date,
        });
      }
    });
  }

  test("a balance that cannot be proven inside the proof budget is PROOF_TOO_LARGE for cash and every bank", async () => {
    const fx = await seed();
    const a = await bank(fx, "Bank A");
    await put(fx, { acct: "bank", bankId: a, debit: 1_000, date: day(5, 10), event: "COLLECTION_PAYMENT" });
    // 701 early lines in the open period plus one entry after `to` force the line-sum path past the 700-document budget.
    await bulkCashLines(fx, 701, day(0, 2));
    await put(fx, { acct: "cash", debit: 1, date: day(8, 1), event: "DEPOSIT_RECEIVED" });
    const r = await report(fx);
    expect(account(r, "cash")).toMatchObject({ status: "WITHHELD", reason: "PROOF_TOO_LARGE" });
    expect(account(r, "bank", a)).toMatchObject({ status: "WITHHELD", reason: "PROOF_TOO_LARGE" });
    expect(account(r, "cash").closingMinor).toBeUndefined();
    expect(r.combined).toMatchObject({ status: "WITHHELD", reason: "ACCOUNT_WITHHELD" });
  });

  test("no read headroom left: entries are not read and the account is withheld OVER_LIMIT", async () => {
    const fx = await seed();
    await put(fx, { acct: "cash", debit: 1_000, date: day(5, 10), event: "DEPOSIT_RECEIVED" });
    const spy = vi.spyOn(headroom, "hasReadHeadroom").mockResolvedValue(false);
    try {
      const cash = account(await report(fx), "cash");
      expect(cash).toMatchObject({ status: "WITHHELD", reason: "OVER_LIMIT" });
      expect(cash.closingMinor).toBeUndefined();
      expect(cash.lines).toEqual([]);
    } finally {
      spy.mockRestore();
    }
  });

  test("more bank rows than the budget: banks are withheld PROOF_TOO_LARGE", async () => {
    const fx = await seed();
    await fx.t.run(async (ctx) => {
      for (let i = 0; i < 51; i++) {
        await ctx.db.insert("bankAccounts", {
          orgId: fx.orgId, name: `B${i}`, currency: "JOD", openingBalanceMinor: 0, openingBalanceDate: 0, isActive: true,
          isReconciliationTarget: false, createdBy: fx.userId, createdAt: i, updatedAt: i,
        });
      }
    });
    const banks = (await report(fx)).accounts.filter((x) => x.kind === "bank");
    expect(banks.length).toBeGreaterThan(0);
    for (const b of banks) expect(b).toMatchObject({ status: "WITHHELD", reason: "PROOF_TOO_LARGE" });
  });

  test("more bank-control lines than the cap: every bank is OVER_LIMIT", async () => {
    const fx = await seed();
    const a = await bank(fx, "Bank A");
    await fx.t.run(async (ctx) => {
      for (let i = 0; i <= CASH_FLOW_LINE_SCAN_CAP; i++) {
        const journalEntryId = await ctx.db.insert("journalEntries", {
          orgId: fx.orgId, periodId: fx.current._id, journalNumber: `BK-${i}`, accountingDate: day(5, 9), sourceType: "test",
          sourceId: `bk-${i}`, category: "SYSTEM", memo: "bulk", status: "POSTED", currency: "JOD",
          postedBy: fx.userId, postedAt: 1, createdAt: 1,
        });
        await ctx.db.insert("journalLines", {
          orgId: fx.orgId, journalEntryId, lineNumber: 1, accountId: fx.bank._id, debitMinor: 1, creditMinor: 0,
          currency: "JOD", scale: 3, accountingDate: day(5, 9), bankAccountId: a,
        });
      }
    });
    expect(account(await report(fx), "bank", a)).toMatchObject({ status: "WITHHELD", reason: "OVER_LIMIT" });
  });
});

describe("control accounts and classification", () => {
  test("a duplicate bank control account withholds every bank with BANK_ACCOUNT_AMBIGUOUS", async () => {
    const fx = await seed();
    const a = await bank(fx, "Bank A");
    await fx.t.run((ctx) => ctx.db.insert("chartOfAccounts", { ...(({ _id, _creationTime, ...rest }) => rest)(fx.bank), code: "1119" }));
    expect(account(await report(fx), "bank", a)).toMatchObject({ status: "WITHHELD", reason: "BANK_ACCOUNT_AMBIGUOUS" });
  });

  test("an inactive duplicate cash control account is not ambiguity", async () => {
    const fx = await seed();
    await fx.t.run((ctx) => ctx.db.insert("chartOfAccounts", { ...(({ _id, _creationTime, ...rest }) => rest)(fx.cash), code: "1198", active: false }));
    await put(fx, { acct: "cash", debit: 2_000, date: day(5, 9), event: "DEPOSIT_RECEIVED" });
    expect(account(await report(fx), "cash")).toMatchObject({ status: "OK", closingMinor: 2_000 });
  });

  test("a reversal event without a link to its original is classified from its recorded original type", async () => {
    const fx = await seed();
    await fx.t.run(async (ctx) => {
      const eventId = await ctx.db.insert("accountingEvents", {
        orgId: fx.orgId, eventType: "JOURNAL_REVERSAL", sourceType: "test", sourceId: "r", eventVersion: 1, idempotencyKey: "r",
        occurredAt: day(5, 9), accountingDate: day(5, 9), currency: "JOD", payload: { originalEventType: "EXPENSE_POSTED" },
        status: "POSTED", createdBy: fx.userId, createdAt: 1,
      });
      const journalEntryId = await ctx.db.insert("journalEntries", {
        orgId: fx.orgId, periodId: fx.current._id, journalNumber: "R-1", accountingDate: day(5, 9), sourceType: "test", sourceId: "r",
        category: "REVERSAL", memo: "rev", status: "POSTED", currency: "JOD", accountingEventId: eventId, postedBy: fx.userId, postedAt: 1, createdAt: 1,
      });
      await ctx.db.insert("journalLines", {
        orgId: fx.orgId, journalEntryId, lineNumber: 1, accountId: fx.cash._id, debitMinor: 700, creditMinor: 0, currency: "JOD", scale: 3, accountingDate: day(5, 9),
      });
      await incrementAccountSnapshot(ctx, { orgId: fx.orgId, accountId: fx.cash._id, currency: "JOD", periodId: fx.current._id, debitMinor: 700, creditMinor: 0 });
    });
    expect(account(await report(fx), "cash").groups).toEqual([expect.objectContaining({ family: "EXPENSE", inMinor: 700 })]);
  });

  test("a transfer whose other side is missing withholds the combined figure with NOT_RECONCILED", async () => {
    const fx = await seed();
    await put(fx, { acct: "cash", credit: 5_000, date: day(5, 9), event: "TREASURY_TRANSFER" });
    const r = await report(fx);
    expect(account(r, "cash")).toMatchObject({ status: "OK", outMinor: 5_000, transfersOutMinor: 5_000 });
    expect(r.combined).toMatchObject({ status: "WITHHELD", reason: "NOT_RECONCILED" });
  });

  test("the first unattributed date is the earliest and the count covers every such line", async () => {
    const fx = await seed();
    const a = await bank(fx, "Bank A");
    await put(fx, { acct: "bank", bankId: a, debit: 1_000, date: day(5, 10), event: "COLLECTION_PAYMENT" });
    await put(fx, { acct: "bank", debit: 2_000, date: day(5, 20), event: "COLLECTION_PAYMENT", raw: true });
    await put(fx, { acct: "bank", debit: 3_000, date: day(5, 12), event: "COLLECTION_PAYMENT", raw: true });
    // Exactly the two raw lines (2,000 on 20 June and 3,000 on 12 June); the attributed 1,000 is not one of them.
    expect(account(await report(fx), "bank", a).unattributed).toEqual({ count: 2, firstDate: day(5, 12) });
  });

  test("a bank line of a foreign entry on this organisation's account is not counted", async () => {
    const fx = await seed();
    await put(fx, { acct: "cash", debit: 1_000, date: day(5, 9), event: "DEPOSIT_RECEIVED" });
    const otherOrg = await fx.t.run((ctx) => ctx.db.insert("organizations", { name: "Other2", createdAt: Date.now() }));
    await fx.t.runUnwrapped(async (ctx) => {
      const journalEntryId = await ctx.db.insert("journalEntries", {
        orgId: otherOrg, journalNumber: "F-1", accountingDate: day(5, 9), sourceType: "test", sourceId: "f", category: "SYSTEM",
        memo: "foreign", status: "POSTED", currency: "JOD", postedBy: fx.userId, postedAt: 1, createdAt: 1,
      });
      await ctx.db.insert("journalLines", {
        orgId: fx.orgId, journalEntryId, lineNumber: 1, accountId: fx.cash._id, debitMinor: 9_000, creditMinor: 0,
        currency: "JOD", scale: 3, accountingDate: day(5, 9),
      });
    });
    const cash = account(await report(fx), "cash");
    expect(cash).toMatchObject({ status: "OK", inMinor: 1_000, closingMinor: 1_000 });
    expect(cash.lines.map((l) => l.inMinor)).not.toContain(9_000);
  });

  test("on the line-sum path a foreign entry makes the balance unprovable, never a number", async () => {
    const fx = await seed();
    await put(fx, { acct: "cash", debit: 1_000, date: day(8, 1), event: "DEPOSIT_RECEIVED" }); // an entry after `to` forces the line-sum path
    const otherOrg = await fx.t.run((ctx) => ctx.db.insert("organizations", { name: "Other3", createdAt: Date.now() }));
    await fx.t.runUnwrapped(async (ctx) => {
      const journalEntryId = await ctx.db.insert("journalEntries", {
        orgId: otherOrg, journalNumber: "F-2", accountingDate: day(5, 9), sourceType: "test", sourceId: "f2", category: "SYSTEM",
        memo: "foreign", status: "POSTED", currency: "JOD", postedBy: fx.userId, postedAt: 1, createdAt: 1,
      });
      await ctx.db.insert("journalLines", {
        orgId: fx.orgId, journalEntryId, lineNumber: 1, accountId: fx.cash._id, debitMinor: 9_000, creditMinor: 0,
        currency: "JOD", scale: 3, accountingDate: day(5, 9),
      });
    });
    const cash = account(await report(fx), "cash");
    expect(cash).toMatchObject({ status: "WITHHELD", reason: "BALANCE_HISTORY_INCOMPLETE" });
    expect(cash.closingMinor).toBeUndefined();
  });

  test("bank control money that no JOD bank owns: inside the period the bank side is withheld; before it, the combined figure is NOT_RECONCILED", async () => {
    const fx = await seed();
    const usd = await bank(fx, "Dollar", "USD");
    // JOD lines attributed to a USD bank: no JOD bank row exists, so the control account holds money no JOD bank explains.
    await put(fx, { acct: "bank", bankId: usd, debit: 1_000, date: day(4, 1), event: "COLLECTION_PAYMENT", raw: true });
    expect((await report(fx)).combined).toMatchObject({ status: "WITHHELD", reason: "NOT_RECONCILED" }); // opening and closing differ, no movement in June
    await put(fx, { acct: "bank", bankId: usd, credit: 1_000, date: day(5, 10), event: "SUPPLIER_PAYMENT_SETTLED", raw: true });
    const r = await report(fx); // movement inside the period: the bank side is withheld before any sum is compared
    expect(r.accounts.filter((x) => x.kind === "bank")).toEqual([expect.objectContaining({ status: "WITHHELD", reason: "UNATTRIBUTED_GL_ACTIVITY" })]);
    expect(r.combined).toMatchObject({ status: "WITHHELD", reason: "ACCOUNT_WITHHELD" });
  });
  test("bank boundary instants: from and to inside, from-1 and to+1 outside", async () => {
    const fx = await seed();
    const a = await bank(fx, "Bank A");
    await put(fx, { acct: "bank", bankId: a, debit: 1_000, date: FROM - 1, event: "COLLECTION_PAYMENT" });
    await put(fx, { acct: "bank", bankId: a, debit: 2_000, date: FROM, event: "COLLECTION_PAYMENT" });
    await put(fx, { acct: "bank", bankId: a, debit: 4_000, date: TO, event: "COLLECTION_PAYMENT" });
    await put(fx, { acct: "bank", bankId: a, debit: 8_000, date: TO + 1, event: "COLLECTION_PAYMENT" });
    expect(account(await report(fx), "bank", a)).toMatchObject({ openingMinor: 1_000, inMinor: 6_000, closingMinor: 7_000 });
  });

  test("a manual entry that carries an event of an unknown type is unclassified, not a manual journal", async () => {
    const fx = await seed();
    await put(fx, { acct: "cash", debit: 1_000, date: day(5, 9), event: "SOME_FUTURE_EVENT", category: "MANUAL" });
    expect(account(await report(fx), "cash").groups.map((g) => g.family)).toEqual(["UNCLASSIFIED"]);
  });

  test("a reversal that cannot be traced to its original is unclassified", async () => {
    const fx = await seed();
    await put(fx, { acct: "cash", debit: 1_000, date: day(5, 9), event: "JOURNAL_REVERSAL", category: "REVERSAL" });
    expect(account(await report(fx), "cash").groups.map((g) => g.family)).toEqual(["UNCLASSIFIED"]);
  });
});

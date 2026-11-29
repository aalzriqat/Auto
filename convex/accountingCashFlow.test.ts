/**
 * SCRUM-1045 - Cash receipts and payments report (read-only).
 *
 * Invariant under test (integer minor units, checked inside the query):
 *   opening + money in - money out = closing, where closing is the ledger balance at `to`
 *   (the Balance Sheet / bank book authority) and opening is that balance at `from - 1 ms`.
 * An account that cannot be proven is WITHHELD with a reason and carries no figure.
 *
 * Oracles are independent of the module under test: balanceSheet(from - 1) and balanceSheet(to),
 * getBookBalance, and hard-coded fixture totals.
 */
import { convexTestWithComponents } from "../test-utils/convexTest";
import { describe, expect, test, vi } from "vitest";
import * as headroom from "./utils/transactionReadHeadroom";
import schema from "./schema";
import { api } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { incrementAccountSnapshot } from "./accounting/accountSnapshots";
import { CASH_FLOW_LINE_SCAN_CAP, STATEMENT_PERMISSIONS } from "./accountingCashFlow";
import { STATEMENT_PERMISSIONS as STATEMENTS_RULE } from "./supplierStatement";

const MODULE_GLOB = import.meta.glob("./**/*.*s");
const Y = new Date().getUTCFullYear();
const day = (month: number, d: number, hour = 12) => Date.UTC(Y, month, d, hour);
const FROM = Date.UTC(Y, 5, 5, 0, 0, 0, 0); // 5 June, 00:00:00.000 UTC
const TO = Date.UTC(Y, 5, 30, 23, 59, 59, 999); // 30 June, end of day UTC

async function seed() {
  const t = convexTestWithComponents(schema, MODULE_GLOB);
  const orgId = await t.run((ctx) => ctx.db.insert("organizations", { name: "CashFlow Dealer", createdAt: Date.now() }));
  await t.run((ctx) => ctx.db.insert("subscriptions", {
    orgId, plan: "professional", status: "active", createdAt: Date.now(), updatedAt: Date.now(),
  }));
  const roleId = await t.run((ctx) => ctx.db.insert("roles", {
    orgId, name: "Owner", permissions: ["view:finance", "manage:finance"], isSystemOwnerRole: true,
  }));
  const userId = await t.run((ctx) => ctx.db.insert("users", { clerkId: "cf_owner", email: "cf_owner@example.com", name: "Owner" }));
  await t.run((ctx) => ctx.db.insert("memberships", { orgId, userId, roleId }));
  await t.run((ctx) => ctx.db.insert("orgSettings", { orgId, currency: "JOD", currencySymbol: "JD", enabledPaymentTypes: ["CASH"] }));
  const asOwner = t.withIdentity({ subject: "cf_owner", clerkId: "cf_owner" });
  await asOwner.mutation(api.chartOfAccounts.initialize, { orgId });
  await asOwner.mutation(api.accountingPeriods.create, {
    orgId, startDate: Date.UTC(Y, 0, 1), endDate: Date.UTC(Y, 11, 31, 23, 59, 59, 999), fiscalYear: Y, periodNumber: 1,
  });
  const current = (await asOwner.query(api.accountingPeriods.list, { orgId })).find((p) => p.fiscalYear === Y)!;
  await asOwner.mutation(api.accountingPeriods.open, { orgId, periodId: current._id });
  const chart = async (systemKey: string) => (await t.run((ctx) => ctx.db.query("chartOfAccounts")
    .withIndex("by_org_systemKey", (q) => q.eq("orgId", orgId).eq("systemKey", systemKey)).first()))!;
  const cash = await chart("CASH_ON_HAND");
  const bank = await chart("BANK_ACCOUNT");
  const equity = await chart("RETAINED_EARNINGS");
  return { t, orgId, userId, asOwner, current, cash, bank, equity };
}
type Fx = Awaited<ReturnType<typeof seed>>;

let seq = 0;
type Put = {
  acct: "cash" | "bank";
  bankId?: Id<"bankAccounts">;
  debit?: number;
  credit?: number;
  date: number;
  event?: string;
  reversalOfEvent?: Id<"accountingEvents">;
  reversalOfEntry?: Id<"journalEntries">;
  status?: "DRAFT" | "VALIDATED" | "POSTED" | "REVERSED";
  category?: "SYSTEM" | "MANUAL" | "REVERSAL" | "OPENING_BALANCE";
  currency?: string;
  prior?: boolean;
  snapshot?: boolean;
  moneyLineSecond?: boolean;
  /** Seed malformed pre-trigger history without live-write validation (as bankAccounts.test.ts does). */
  raw?: boolean;
};

async function priorPeriod(fx: Fx) {
  const existing = (await fx.asOwner.query(api.accountingPeriods.list, { orgId: fx.orgId })).find((p) => p.fiscalYear === Y - 1);
  if (existing) return existing;
  await fx.asOwner.mutation(api.accountingPeriods.create, {
    orgId: fx.orgId, startDate: Date.UTC(Y - 1, 0, 1), endDate: Date.UTC(Y - 1, 11, 31, 23, 59, 59, 999), fiscalYear: Y - 1, periodNumber: 1,
  });
  return (await fx.asOwner.query(api.accountingPeriods.list, { orgId: fx.orgId })).find((p) => p.fiscalYear === Y - 1)!;
}

async function put(fx: Fx, p: Put) {
  const tag = `${++seq}`;
  const debit = p.debit ?? 0;
  const credit = p.credit ?? 0;
  const status = p.status ?? "POSTED";
  const currency = p.currency ?? "JOD";
  const period = p.prior ? await priorPeriod(fx) : fx.current;
  const account = p.acct === "cash" ? fx.cash : fx.bank;
  return await (p.raw ? fx.t.runUnwrapped : fx.t.run)(async (ctx) => {
    const eventId = p.event ? await ctx.db.insert("accountingEvents", {
      orgId: fx.orgId, eventType: p.event, sourceType: "test", sourceId: `s-${tag}`, eventVersion: 1,
      idempotencyKey: `k-${tag}`, occurredAt: p.date, accountingDate: p.date, currency, payload: {},
      status: "POSTED", createdBy: fx.userId, createdAt: p.date,
      ...(p.reversalOfEvent ? { reversalOfEventId: p.reversalOfEvent } : {}),
    }) : undefined;
    const journalEntryId = await ctx.db.insert("journalEntries", {
      orgId: fx.orgId, periodId: period._id, journalNumber: `CF-${tag}`, accountingDate: p.date,
      sourceType: "test", sourceId: `s-${tag}`, category: p.category ?? (p.reversalOfEntry ? "REVERSAL" : "SYSTEM"),
      memo: `memo ${tag}`, status, currency, postedBy: fx.userId, postedAt: p.date, createdAt: p.date,
      ...(eventId ? { accountingEventId: eventId } : {}),
      ...(p.reversalOfEntry ? { reversalOfJournalEntryId: p.reversalOfEntry } : {}),
    });
    const base = { orgId: fx.orgId, journalEntryId, currency, scale: currency === "USD" ? 2 : 3, accountingDate: p.date };
    const moneyNo = p.moneyLineSecond ? 2 : 1;
    const lineId = await ctx.db.insert("journalLines", {
      ...base, lineNumber: moneyNo, accountId: account._id, debitMinor: debit, creditMinor: credit, description: `line ${tag}`,
      ...(p.bankId ? { bankAccountId: p.bankId } : {}),
    });
    await ctx.db.insert("journalLines", {
      ...base, lineNumber: p.moneyLineSecond ? 1 : 2, accountId: fx.equity._id, debitMinor: credit, creditMinor: debit,
    });
    if (p.snapshot ?? (status === "POSTED" || status === "REVERSED")) {
      await incrementAccountSnapshot(ctx, { orgId: fx.orgId, accountId: account._id, currency, periodId: period._id, debitMinor: debit, creditMinor: credit });
    }
    return { journalEntryId, eventId, lineId };
  });
}

const bank = (fx: Fx, name: string, currency = "JOD") => fx.asOwner.mutation(api.bankAccounts.create, {
  orgId: fx.orgId, name, currency, openingBalanceMinor: 9_999_000, openingBalanceDate: day(0, 1),
});
const report = (fx: Fx, over: Partial<{ currency: string; fromDate: number; toDate: number }> = {}) =>
  fx.asOwner.query(api.accountingCashFlow.cashReceiptsAndPayments, { orgId: fx.orgId, currency: "JOD", fromDate: FROM, toDate: TO, ...over });
const account = (r: Awaited<ReturnType<typeof report>>, kind: "cash" | "bank", bankId?: Id<"bankAccounts">) =>
  r.accounts.find((a) => a.kind === kind && (kind === "cash" || a.bankAccountId === bankId))!;

async function member(fx: Fx, name: string, permissions: string[]) {
  const userId = await fx.t.run((ctx) => ctx.db.insert("users", { clerkId: name, email: `${name}@example.com`, name }));
  const roleId = await fx.t.run((ctx) => ctx.db.insert("roles", { orgId: fx.orgId, name, permissions }));
  await fx.t.run((ctx) => ctx.db.insert("memberships", { orgId: fx.orgId, userId, roleId }));
  return fx.t.withIdentity({ subject: name, clerkId: name });
}

async function sheetNet(fx: Fx, asOf: number, accountId: Id<"chartOfAccounts">) {
  const sheet = await fx.asOwner.query(api.accountingReports.balanceSheet, { orgId: fx.orgId, asOfDate: asOf });
  return sheet.assetRows.filter((r) => r.accountId === accountId).reduce((s, r) => s + r.netMinor, 0);
}

describe("cash account", () => {
  test("hard-coded fixture: opening, receipts, payments, closing, groups and lines with ids", async () => {
    const fx = await seed();
    await put(fx, { acct: "cash", debit: 500_000, date: day(4, 20), event: "DEPOSIT_RECEIVED" }); // before the period
    const receipt = await put(fx, { acct: "cash", debit: 100_000, date: day(5, 10), event: "DEPOSIT_RECEIVED" });
    const expense = await put(fx, { acct: "cash", credit: 30_000, date: day(5, 12), event: "EXPENSE_POSTED" });
    await put(fx, { acct: "cash", debit: 7_000, date: day(6, 2), event: "DEPOSIT_RECEIVED" }); // after the period

    const r = await report(fx);
    expect(r.status).toBe("OK");
    const cash = account(r, "cash");
    expect(cash).toMatchObject({ status: "OK", openingMinor: 500_000, inMinor: 100_000, outMinor: 30_000, closingMinor: 570_000 });
    expect(cash.groups).toEqual(expect.arrayContaining([
      expect.objectContaining({ family: "DEPOSIT", inMinor: 100_000, outMinor: 0, count: 1 }),
      expect.objectContaining({ family: "EXPENSE", inMinor: 0, outMinor: 30_000, count: 1 }),
    ]));
    expect(cash.lines.map((l) => l.lineId).sort()).toEqual([receipt.lineId, expense.lineId].sort());
    expect(cash.lines.find((l) => l.lineId === receipt.lineId)).toMatchObject({
      journalEntryId: receipt.journalEntryId, inMinor: 100_000, outMinor: 0, family: "DEPOSIT", date: day(5, 10),
    });
    expect(r.basis).toBe("UTC_LEDGER_POSTED");
    expect(typeof r.generatedAt).toBe("number");
  });

  test("closing equals balanceSheet(to) and opening equals balanceSheet(from - 1 ms)", async () => {
    const fx = await seed();
    await put(fx, { acct: "cash", debit: 250_000, date: day(1, 3), event: "DEPOSIT_RECEIVED" });
    await put(fx, { acct: "cash", credit: 40_000, date: day(5, 8), event: "EXPENSE_POSTED" });
    await put(fx, { acct: "cash", debit: 90_000, date: day(5, 28), event: "COLLECTION_PAYMENT" });
    const cash = account(await report(fx), "cash");
    expect(cash.closingMinor).toBe(await sheetNet(fx, TO, fx.cash._id));
    expect(cash.openingMinor).toBe(await sheetNet(fx, FROM - 1, fx.cash._id));
    expect(cash.openingMinor! + cash.inMinor! - cash.outMinor!).toBe(cash.closingMinor);
  });

  test("boundary instants: from and to are inside the period, from-1 and to+1 are not", async () => {
    const fx = await seed();
    await put(fx, { acct: "cash", debit: 1_000, date: FROM - 1, event: "DEPOSIT_RECEIVED" });
    await put(fx, { acct: "cash", debit: 2_000, date: FROM, event: "DEPOSIT_RECEIVED" });
    await put(fx, { acct: "cash", debit: 4_000, date: TO, event: "DEPOSIT_RECEIVED" });
    await put(fx, { acct: "cash", debit: 8_000, date: TO + 1, event: "DEPOSIT_RECEIVED" });
    expect(account(await report(fx), "cash")).toMatchObject({ openingMinor: 1_000, inMinor: 6_000, outMinor: 0, closingMinor: 7_000 });
  });

  test("opening of the next period equals closing of the previous one", async () => {
    const fx = await seed();
    await put(fx, { acct: "cash", debit: 300_000, date: day(5, 7), event: "DEPOSIT_RECEIVED" });
    await put(fx, { acct: "cash", credit: 20_000, date: day(6, 9), event: "EXPENSE_POSTED" });
    const june = account(await report(fx), "cash");
    const july = account(await report(fx, { fromDate: TO + 1, toDate: Date.UTC(Y, 6, 31, 23, 59, 59, 999) }), "cash");
    expect(july.openingMinor).toBe(june.closingMinor);
    expect(july.closingMinor).toBe(280_000);
  });

  test("a closed (snapshot) period plus the open period", async () => {
    const fx = await seed();
    await put(fx, { acct: "cash", debit: 900_000, date: Date.UTC(Y - 1, 11, 20, 12), event: "DEPOSIT_RECEIVED", prior: true });
    await put(fx, { acct: "cash", debit: 50_000, date: day(0, 15), event: "DEPOSIT_RECEIVED" });
    await put(fx, { acct: "cash", credit: 10_000, date: day(1, 15), event: "EXPENSE_POSTED" });
    const r = await report(fx, { fromDate: day(1, 1, 0), toDate: day(1, 28) });
    expect(account(r, "cash")).toMatchObject({ openingMinor: 950_000, inMinor: 0, outMinor: 10_000, closingMinor: 940_000 });
  });

  test("DRAFT and VALIDATED entries are excluded", async () => {
    const fx = await seed();
    await put(fx, { acct: "cash", debit: 11_000, date: day(5, 9), event: "DEPOSIT_RECEIVED", status: "DRAFT" });
    await put(fx, { acct: "cash", debit: 22_000, date: day(5, 9), event: "DEPOSIT_RECEIVED", status: "VALIDATED" });
    await put(fx, { acct: "cash", debit: 5_000, date: day(5, 9), event: "DEPOSIT_RECEIVED" });
    expect(account(await report(fx), "cash")).toMatchObject({ inMinor: 5_000, closingMinor: 5_000 });
  });

  test("a reversal inside the period: both lines appear and net inside the original's group", async () => {
    const fx = await seed();
    const original = await put(fx, { acct: "cash", debit: 60_000, date: day(5, 10), event: "DEPOSIT_RECEIVED", status: "REVERSED" });
    await put(fx, {
      acct: "cash", credit: 60_000, date: day(5, 11), event: "JOURNAL_REVERSAL", category: "REVERSAL",
      reversalOfEvent: original.eventId, reversalOfEntry: original.journalEntryId,
    });
    const cash = account(await report(fx), "cash");
    expect(cash.lines).toHaveLength(2);
    expect(cash.lines.filter((l) => l.reversal)).toHaveLength(1);
    expect(cash.groups.filter((g) => g.family === "DEPOSIT")).toEqual([
      expect.objectContaining({ inMinor: 60_000, outMinor: 60_000, count: 2 }),
    ]);
    expect(cash).toMatchObject({ openingMinor: 0, closingMinor: 0 });
  });

  test("a reversal after the period: the reversed original stays in the period, the reversal is outside", async () => {
    const fx = await seed();
    const original = await put(fx, { acct: "cash", debit: 60_000, date: day(5, 10), event: "DEPOSIT_RECEIVED", status: "REVERSED" });
    await put(fx, {
      acct: "cash", credit: 60_000, date: day(6, 3), event: "JOURNAL_REVERSAL", category: "REVERSAL",
      reversalOfEvent: original.eventId, reversalOfEntry: original.journalEntryId,
    });
    expect(account(await report(fx), "cash")).toMatchObject({ inMinor: 60_000, outMinor: 0, closingMinor: 60_000 });
  });

  test("an entry with no classifiable event is its own visible group; manual and opening are labelled", async () => {
    const fx = await seed();
    await put(fx, { acct: "cash", debit: 3_000, date: day(5, 9) }); // SYSTEM, no event
    await put(fx, { acct: "cash", debit: 4_000, date: day(5, 9), category: "MANUAL" });
    await put(fx, { acct: "cash", debit: 5_000, date: day(5, 9), category: "OPENING_BALANCE" });
    const families = account(await report(fx), "cash").groups.map((g) => g.family).sort();
    expect(families).toEqual(["MANUAL_JOURNAL", "OPENING_BALANCE", "UNCLASSIFIED"]);
    expect(families).not.toContain("OTHER");
  });

  test("a non-unique cash control account withholds cash with CASH_ACCOUNT_AMBIGUOUS", async () => {
    const fx = await seed();
    await fx.t.run((ctx) => ctx.db.insert("chartOfAccounts", { ...(({ _id, _creationTime, ...rest }) => rest)(fx.cash), code: "1199" }));
    const cash = account(await report(fx), "cash");
    expect(cash).toMatchObject({ status: "WITHHELD", reason: "CASH_ACCOUNT_AMBIGUOUS" });
    expect(cash.closingMinor).toBeUndefined();
  });

  test("more scanned lines than the cap: OVER_LIMIT and no figure at all", async () => {
    const fx = await seed();
    await fx.t.run(async (ctx) => {
      const base = { orgId: fx.orgId, currency: "JOD", scale: 3, accountingDate: day(5, 9) };
      for (let i = 0; i <= CASH_FLOW_LINE_SCAN_CAP; i++) {
        const journalEntryId = await ctx.db.insert("journalEntries", {
          orgId: fx.orgId, periodId: fx.current._id, journalNumber: `BULK-${i}`, accountingDate: base.accountingDate,
          sourceType: "test", sourceId: `bulk-${i}`, category: "SYSTEM", memo: "bulk", status: "POSTED", currency: "JOD",
          postedBy: fx.userId, postedAt: base.accountingDate, createdAt: base.accountingDate,
        });
        await ctx.db.insert("journalLines", { ...base, journalEntryId, lineNumber: 1, accountId: fx.cash._id, debitMinor: 1, creditMinor: 0 });
      }
    });
    const cash = account(await report(fx), "cash");
    expect(cash).toMatchObject({ status: "WITHHELD", reason: "OVER_LIMIT" });
    expect(cash.inMinor).toBeUndefined();
    expect(cash.closingMinor).toBeUndefined();
    expect(cash.lines).toEqual([]);
  });

  test("exactly the cap is shown", async () => {
    const fx = await seed();
    await fx.t.run(async (ctx) => {
      const base = { orgId: fx.orgId, currency: "JOD", scale: 3, accountingDate: day(5, 9) };
      for (let i = 0; i < CASH_FLOW_LINE_SCAN_CAP; i++) {
        const journalEntryId = await ctx.db.insert("journalEntries", {
          orgId: fx.orgId, periodId: fx.current._id, journalNumber: `AT-${i}`, accountingDate: base.accountingDate,
          sourceType: "test", sourceId: `at-${i}`, category: "SYSTEM", memo: "bulk", status: "POSTED", currency: "JOD",
          postedBy: fx.userId, postedAt: base.accountingDate, createdAt: base.accountingDate,
        });
        await ctx.db.insert("journalLines", { ...base, journalEntryId, lineNumber: 1, accountId: fx.cash._id, debitMinor: 1, creditMinor: 0 });
        await incrementAccountSnapshot(ctx, { orgId: fx.orgId, accountId: fx.cash._id, currency: "JOD", periodId: fx.current._id, debitMinor: 1, creditMinor: 0 });
      }
    });
    expect(account(await report(fx), "cash")).toMatchObject({ status: "OK", inMinor: CASH_FLOW_LINE_SCAN_CAP, closingMinor: CASH_FLOW_LINE_SCAN_CAP });
  });

  test("a posted line the balance authority does not know withholds with NOT_RECONCILED, never numbers", async () => {
    const fx = await seed();
    // Prior year is fully elapsed, so its balance comes from snapshots; this line has none.
    await put(fx, { acct: "cash", debit: 1_000, date: Date.UTC(Y - 1, 5, 10, 12), event: "DEPOSIT_RECEIVED", prior: true, snapshot: false });
    const r = await report(fx, { fromDate: Date.UTC(Y - 1, 5, 1), toDate: Date.UTC(Y - 1, 5, 30, 23, 59, 59, 999) });
    expect(account(r, "cash")).toMatchObject({ status: "WITHHELD", reason: "NOT_RECONCILED" });
    expect(account(r, "cash").closingMinor).toBeUndefined();
  });
});

describe("bank accounts", () => {
  test("per-bank figures, the sum of banks equals the combined, and the book balance agrees", async () => {
    const fx = await seed();
    const a = await bank(fx, "Bank A");
    const b = await bank(fx, "Bank B");
    await put(fx, { acct: "bank", bankId: a, debit: 400_000, date: day(4, 1), event: "BANK_OPENING_BALANCE_LATE" });
    await put(fx, { acct: "bank", bankId: a, debit: 80_000, date: day(5, 10), event: "COLLECTION_PAYMENT" });
    await put(fx, { acct: "bank", bankId: a, credit: 25_000, date: day(5, 11), event: "SUPPLIER_PAYMENT_SETTLED" });
    await put(fx, { acct: "bank", bankId: b, debit: 70_000, date: day(5, 12), event: "PAYMENT_LINK_RECEIVED" });
    const r = await report(fx);
    expect(account(r, "bank", a)).toMatchObject({ status: "OK", openingMinor: 400_000, inMinor: 80_000, outMinor: 25_000, closingMinor: 455_000 });
    expect(account(r, "bank", b)).toMatchObject({ status: "OK", openingMinor: 0, inMinor: 70_000, outMinor: 0, closingMinor: 70_000 });
    expect(r.combined).toMatchObject({ status: "OK", openingMinor: 400_000, inMinor: 150_000, outMinor: 25_000, closingMinor: 525_000 });
    expect(account(r, "bank", a).closingMinor! + account(r, "bank", b).closingMinor!).toBe(await sheetNet(fx, TO, fx.bank._id));
    expect(account(r, "bank", a).openingMinor).toBe(await sheetNet(fx, FROM - 1, fx.bank._id));
    const book = await fx.asOwner.query(api.bankAccounts.getBookBalance, { orgId: fx.orgId, asOf: TO });
    expect(book).toBeNull(); // neither bank is the reconciliation target; the control total above is the oracle
  });

  test("a deactivated bank with period activity is listed", async () => {
    const fx = await seed();
    const a = await bank(fx, "Gone");
    await put(fx, { acct: "bank", bankId: a, debit: 5_000, date: day(5, 10), event: "COLLECTION_PAYMENT" });
    await put(fx, { acct: "bank", bankId: a, credit: 5_000, date: day(5, 12), event: "SUPPLIER_PAYMENT_SETTLED" });
    await fx.asOwner.mutation(api.bankAccounts.deactivate, { orgId: fx.orgId, bankAccountId: a });
    const row = account(await report(fx), "bank", a);
    expect(row).toMatchObject({ deleted: true, status: "OK", openingMinor: 0, inMinor: 5_000, outMinor: 5_000, closingMinor: 0 });
  });

  test("one bank line without attribution withholds every bank of that currency; cash stays", async () => {
    const fx = await seed();
    const a = await bank(fx, "Bank A");
    await bank(fx, "Bank B");
    await put(fx, { acct: "cash", debit: 9_000, date: day(5, 9), event: "DEPOSIT_RECEIVED" });
    await put(fx, { acct: "bank", bankId: a, debit: 1_000, date: day(5, 10), event: "COLLECTION_PAYMENT" });
    await put(fx, { acct: "bank", debit: 2_000, date: day(5, 15), event: "COLLECTION_PAYMENT", raw: true });
    const r = await report(fx);
    const banks = r.accounts.filter((x) => x.kind === "bank");
    expect(banks).toHaveLength(2);
    for (const b of banks) {
      expect(b).toMatchObject({ status: "WITHHELD", reason: "UNATTRIBUTED_GL_ACTIVITY" });
      expect(b.unattributed).toMatchObject({ count: 1, firstDate: day(5, 15) });
      expect(b.closingMinor).toBeUndefined();
    }
    expect(account(r, "cash")).toMatchObject({ status: "OK", closingMinor: 9_000 });
    expect(r.combined?.status).toBe("WITHHELD");
  });

  test("another currency is never summed in", async () => {
    const fx = await seed();
    const usd = await bank(fx, "Dollar", "USD");
    await put(fx, { acct: "cash", debit: 1_000, date: day(5, 9), event: "DEPOSIT_RECEIVED" });
    await put(fx, { acct: "cash", debit: 77_00, date: day(5, 9), event: "DEPOSIT_RECEIVED", currency: "USD" });
    await put(fx, { acct: "bank", bankId: usd, debit: 5_00, date: day(5, 9), event: "COLLECTION_PAYMENT", currency: "USD" });
    const jod = await report(fx);
    expect(jod.accounts.some((x) => x.kind === "bank")).toBe(false);
    expect(account(jod, "cash").closingMinor).toBe(1_000);
    const dollars = await report(fx, { currency: "USD" });
    expect(account(dollars, "cash").closingMinor).toBe(77_00);
    expect(account(dollars, "bank", usd).closingMinor).toBe(5_00);
  });

  test("another organisation's bank and lines never appear (same harness, second organisation)", async () => {
    const fx = await seed();
    const otherOrg = await fx.t.run((ctx) => ctx.db.insert("organizations", { name: "Other", createdAt: Date.now() }));
    const foreign = await fx.t.run((ctx) => ctx.db.insert("bankAccounts", {
      orgId: otherOrg, name: "Foreign", currency: "JOD", openingBalanceMinor: 0, openingBalanceDate: 0, isActive: true,
      isReconciliationTarget: false, createdBy: fx.userId, createdAt: 0, updatedAt: 0,
    }));
    // A foreign line on this organisation's own account id: the organisation prefix of every index must exclude it.
    await fx.t.runUnwrapped(async (ctx) => {
      const journalEntryId = await ctx.db.insert("journalEntries", {
        orgId: otherOrg, journalNumber: "X-1", accountingDate: day(5, 10), sourceType: "test", sourceId: "x", category: "SYSTEM",
        memo: "foreign", status: "POSTED", currency: "JOD", postedBy: fx.userId, postedAt: 1, createdAt: 1,
      });
      await ctx.db.insert("journalLines", {
        orgId: otherOrg, journalEntryId, lineNumber: 1, accountId: fx.cash._id, debitMinor: 123_000, creditMinor: 0,
        currency: "JOD", scale: 3, accountingDate: day(5, 10), bankAccountId: foreign,
      });
    });
    const r = await report(fx);
    expect(account(r, "cash")).toMatchObject({ status: "OK", closingMinor: 0, inMinor: 0 });
    expect(r.accounts.filter((x) => x.kind === "bank")).toHaveLength(0);
    expect(JSON.stringify(r)).not.toContain(String(foreign));
  });
});

describe("transfers between own accounts", () => {
  test("direction comes from the debit/credit side, not line order; combined excludes them", async () => {
    const fx = await seed();
    const a = await bank(fx, "Bank A");
    await put(fx, { acct: "cash", debit: 200_000, date: day(5, 6), event: "DEPOSIT_RECEIVED" });
    // Cash to bank: Cr cash, Dr bank. The money line is deliberately second on one side.
    await put(fx, { acct: "cash", credit: 50_000, date: day(5, 10), event: "TREASURY_TRANSFER", moneyLineSecond: true });
    await put(fx, { acct: "bank", bankId: a, debit: 50_000, date: day(5, 10), event: "TREASURY_TRANSFER" });
    const r = await report(fx);
    const cash = account(r, "cash");
    const bk = account(r, "bank", a);
    expect(cash).toMatchObject({ inMinor: 200_000, outMinor: 50_000, transfersOutMinor: 50_000, transfersInMinor: 0, closingMinor: 150_000 });
    expect(bk).toMatchObject({ inMinor: 50_000, outMinor: 0, transfersInMinor: 50_000, closingMinor: 50_000 });
    expect(cash.groups.find((g) => g.family === "OWN_TRANSFER")).toMatchObject({ outMinor: 50_000, inMinor: 0 });
    expect(r.combined).toMatchObject({ status: "OK", inMinor: 200_000, outMinor: 0, transfersNetMinor: 0, closingMinor: 200_000 });
  });

  test("drawer deposit is an own-account transfer too", async () => {
    const fx = await seed();
    const a = await bank(fx, "Bank A");
    await put(fx, { acct: "cash", debit: 90_000, date: day(5, 6), event: "DEPOSIT_RECEIVED" });
    await put(fx, { acct: "cash", credit: 90_000, date: day(5, 8), event: "CASH_DRAWER_DEPOSITED" });
    await put(fx, { acct: "bank", bankId: a, debit: 90_000, date: day(5, 8), event: "CASH_DRAWER_DEPOSITED" });
    const r = await report(fx);
    expect(r.combined).toMatchObject({ inMinor: 90_000, outMinor: 0, transfersNetMinor: 0 });
  });
});

describe("payroll and commission lines (F8)", () => {
  async function postBoth(fx: Fx) {
    await put(fx, { acct: "cash", credit: 12_000, date: day(5, 9), event: "PAYROLL_PAID" });
    await put(fx, { acct: "cash", credit: 3_000, date: day(5, 9), event: "COMMISSION_PAID" });
    await put(fx, { acct: "cash", debit: 40_000, date: day(5, 9), event: "DEPOSIT_RECEIVED" });
  }
  const finance = ["view:finance", "view:cost_price"];

  test("a statement reader without payroll/commission permission gets group totals only", async () => {
    const fx = await seed();
    await postBoth(fx);
    const reader = await member(fx, "cf_finance", finance);
    const cash = account(await reader.query(api.accountingCashFlow.cashReceiptsAndPayments, {
      orgId: fx.orgId, currency: "JOD", fromDate: FROM, toDate: TO }), "cash");
    expect(cash.groups.find((g) => g.family === "PAYROLL")).toMatchObject({ outMinor: 12_000, restricted: true });
    expect(cash.groups.find((g) => g.family === "COMMISSION")).toMatchObject({ outMinor: 3_000, restricted: true });
    expect(cash.lines.map((l) => l.family)).toEqual(["DEPOSIT"]);
    expect(cash.closingMinor).toBe(25_000);
  });

  test("view:payroll shows payroll lines only; view:commissions shows commission lines only", async () => {
    const fx = await seed();
    await postBoth(fx);
    const pay = await member(fx, "cf_pay", [...finance, "view:payroll"]);
    const com = await member(fx, "cf_com", [...finance, "view:commissions"]);
    const args = { orgId: fx.orgId, currency: "JOD", fromDate: FROM, toDate: TO };
    const p = account(await pay.query(api.accountingCashFlow.cashReceiptsAndPayments, args), "cash");
    const c = account(await com.query(api.accountingCashFlow.cashReceiptsAndPayments, args), "cash");
    expect(p.lines.map((l) => l.family).sort()).toEqual(["DEPOSIT", "PAYROLL"]);
    expect(p.groups.find((g) => g.family === "COMMISSION")?.restricted).toBe(true);
    expect(p.groups.find((g) => g.family === "PAYROLL")?.restricted).toBe(false);
    expect(c.lines.map((l) => l.family).sort()).toEqual(["COMMISSION", "DEPOSIT"]);
  });

  test("the owner sees everything", async () => {
    const fx = await seed();
    await postBoth(fx);
    expect(account(await report(fx), "cash").lines).toHaveLength(3);
  });
});

describe("access and arguments", () => {
  test("the permission set is exactly the statements' rule", () => {
    expect([...STATEMENT_PERMISSIONS]).toEqual([...STATEMENTS_RULE]);
  });

  const ARGS = (fx: Fx) => ({ orgId: fx.orgId, currency: "JOD", fromDate: FROM, toDate: TO });
  test("refused without view:finance", async () => {
    const fx = await seed();
    const caller = await member(fx, "cf_a", ["view:cost_price"]);
    await expect(caller.query(api.accountingCashFlow.cashReceiptsAndPayments, ARGS(fx))).rejects.toThrow(/permission/i);
  });
  test("refused without view:cost_price", async () => {
    const fx = await seed();
    const caller = await member(fx, "cf_b", ["view:finance"]);
    await expect(caller.query(api.accountingCashFlow.cashReceiptsAndPayments, ARGS(fx))).rejects.toThrow(/permission/i);
  });
  test("refused when unauthenticated", async () => {
    const fx = await seed();
    await expect(fx.t.query(api.accountingCashFlow.cashReceiptsAndPayments, ARGS(fx))).rejects.toThrow();
  });
  test("refused for a member of another organisation", async () => {
    const fx = await seed();
    // Same harness: ids from two harnesses can collide, so the stranger owns a second organisation of this one.
    const otherOrg = await fx.t.run((ctx) => ctx.db.insert("organizations", { name: "Other", createdAt: Date.now() }));
    const userId = await fx.t.run((ctx) => ctx.db.insert("users", { clerkId: "cf_stranger", email: "s@example.com", name: "S" }));
    const roleId = await fx.t.run((ctx) => ctx.db.insert("roles", { orgId: otherOrg, name: "Owner", permissions: ["view:finance", "view:cost_price"], isSystemOwnerRole: true }));
    await fx.t.run((ctx) => ctx.db.insert("memberships", { orgId: otherOrg, userId, roleId }));
    const stranger = fx.t.withIdentity({ subject: "cf_stranger", clerkId: "cf_stranger" });
    await expect(stranger.query(api.accountingCashFlow.cashReceiptsAndPayments, ARGS(fx))).rejects.toThrow(/member/i);
  });
  test("refused without the accounting feature", async () => {
    const fx = await seed();
    const sub = await fx.t.run((ctx) => ctx.db.query("subscriptions").withIndex("by_org", (q) => q.eq("orgId", fx.orgId)).first());
    await fx.t.run((ctx) => ctx.db.patch(sub!._id, { plan: "starter" }));
    await expect(fx.asOwner.query(api.accountingCashFlow.cashReceiptsAndPayments, ARGS(fx))).rejects.toThrow();
  });

  test.each([
    ["from after to", { fromDate: TO, toDate: FROM }],
    ["fractional date", { fromDate: FROM + 0.5 }],
    ["negative date", { fromDate: -5 }],
    ["NaN date", { toDate: Number.NaN }],
    ["fractional end date", { toDate: TO + 0.5 }],
    ["empty currency", { currency: "" }],
    ["unsupported currency", { currency: "ZZZ9" }],
  ])("argument validation: %s", async (_name, over) => {
    const fx = await seed();
    await expect(report(fx, over)).rejects.toThrow();
  });

  test("a financial reset in progress withholds the whole report", async () => {
    const fx = await seed();
    await fx.t.run((ctx) => ctx.db.patch(fx.orgId, { financialResetGeneration: 2, financialResetCompletedGeneration: 1 }));
    const r = await report(fx);
    expect(r).toMatchObject({ status: "WITHHELD", reason: "RESET_IN_PROGRESS", accounts: [] });
  });
});

describe("not yet posted", () => {
  test("counts queued and failed outbox postings dated in the period, not posted ones or other dates", async () => {
    const fx = await seed();
    const ev = (status: "PENDING" | "POSTED" | "FAILED", accountingDate: number, n: number) =>
      fx.t.run((ctx) => ctx.db.insert("pendingAccountingEvents", {
        orgId: fx.orgId, kind: "POST", status, idempotencyKey: `ob-${n}`, accountingDate, actorId: fx.userId, attempts: 0, createdAt: accountingDate, sourceType: "test", sourceId: `o-${n}`,
      } as never));
    await ev("PENDING", day(5, 10), 1);
    await ev("FAILED", day(5, 11), 2);
    await ev("POSTED", day(5, 12), 3);
    await ev("PENDING", day(8, 1), 4);
    await ev("PENDING", day(0, 1), 5); // before the period
    expect((await report(fx)).notYetPosted).toEqual({ count: 2, atLeast: false });
  });

  test("more queued rows than the count cap: a lower bound, flagged", async () => {
    const fx = await seed();
    await fx.t.run(async (ctx) => {
      for (let i = 0; i < 201; i++) {
        await ctx.db.insert("pendingAccountingEvents", {
          orgId: fx.orgId, kind: "POST", status: "PENDING", idempotencyKey: `cap-${i}`, accountingDate: day(5, 10), actorId: fx.userId,
          attempts: 0, createdAt: 1, sourceType: "test", sourceId: `c-${i}`,
        } as never);
      }
    });
    expect((await report(fx)).notYetPosted).toEqual({ count: 200, atLeast: true });
  });
});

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
    expect(r.combined?.status).toBe("WITHHELD");
  });

  test("no read headroom left: entries are not read and the account is withheld OVER_LIMIT", async () => {
    const fx = await seed();
    await put(fx, { acct: "cash", debit: 1_000, date: day(5, 10), event: "DEPOSIT_RECEIVED" });
    const spy = vi.spyOn(headroom, "hasReadHeadroom").mockResolvedValue(false);
    try {
      const cash = account(await report(fx), "cash");
      expect(cash).toMatchObject({ status: "WITHHELD" });
      expect(cash.closingMinor).toBeUndefined();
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
    expect(account(await report(fx), "bank", a).unattributed).toMatchObject({ firstDate: day(5, 12) });
    expect(account(await report(fx), "bank", a).unattributed!.count).toBeGreaterThanOrEqual(2);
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

  test("banks that cannot sum to the bank control account withhold the combined figure (opening only, then closing only)", async () => {
    const fx = await seed();
    const usd = await bank(fx, "Dollar", "USD");
    // JOD lines attributed to a USD bank: no JOD bank row exists, so the control account holds money no JOD bank explains.
    await put(fx, { acct: "bank", bankId: usd, debit: 1_000, date: day(4, 1), event: "COLLECTION_PAYMENT", raw: true });
    await put(fx, { acct: "bank", bankId: usd, credit: 1_000, date: day(5, 10), event: "SUPPLIER_PAYMENT_SETTLED", raw: true });
    expect((await report(fx)).combined).toMatchObject({ status: "WITHHELD", reason: "NOT_RECONCILED" }); // opening differs, closing equals
    await put(fx, { acct: "bank", bankId: usd, debit: 500, date: day(5, 11), event: "COLLECTION_PAYMENT", raw: true });
    expect((await report(fx, { fromDate: day(5, 11, 0) - 0, toDate: TO })).combined).toMatchObject({ status: "WITHHELD", reason: "NOT_RECONCILED" });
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
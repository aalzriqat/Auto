/** Shared fixture for the cash receipts and payments suites (SCRUM-1045): one dealership, posted lines seeded by hand. */
import { convexTestWithComponents } from "./convexTest";
import schema from "../convex/schema";
import { api } from "../convex/_generated/api";
import type { Id } from "../convex/_generated/dataModel";
import { incrementAccountSnapshot } from "../convex/accounting/accountSnapshots";
import { addBankControlLine, bankAggregateNamespace } from "../convex/accounting/bankLineAggregate";

type ModuleGlob = Parameters<typeof convexTestWithComponents>[1];
export const Y = new Date().getUTCFullYear();
export const day = (month: number, d: number, hour = 12) => Date.UTC(Y, month, d, hour);
export const FROM = Date.UTC(Y, 5, 5, 0, 0, 0, 0); // 5 June, 00:00:00.000 UTC
export const TO = Date.UTC(Y, 5, 30, 23, 59, 59, 999); // 30 June, end of day UTC

export async function seed(moduleGlob: ModuleGlob, options: { transactionLimits?: boolean } = {}) {
  const t = convexTestWithComponents(schema, moduleGlob, options.transactionLimits ? { transactionLimits: true } : {});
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
export type Fx = Awaited<ReturnType<typeof seed>>;

let seq = 0;
export type Put = {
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
  /** Explicit journal number (default `CF-<seq>`), for the statement view's ordering tests. */
  journalNumber?: string;
  /** Seed malformed pre-trigger history without live-write validation (as bankAccounts.test.ts does). */
  raw?: boolean;
  /** With `raw`: also project the line into the bank balance aggregate, as the certified backfill does for legacy lines. */
  aggregate?: boolean;
};

export async function priorPeriod(fx: Fx) {
  const existing = (await fx.asOwner.query(api.accountingPeriods.list, { orgId: fx.orgId })).find((p) => p.fiscalYear === Y - 1);
  if (existing) return existing;
  await fx.asOwner.mutation(api.accountingPeriods.create, {
    orgId: fx.orgId, startDate: Date.UTC(Y - 1, 0, 1), endDate: Date.UTC(Y - 1, 11, 31, 23, 59, 59, 999), fiscalYear: Y - 1, periodNumber: 1,
  });
  return (await fx.asOwner.query(api.accountingPeriods.list, { orgId: fx.orgId })).find((p) => p.fiscalYear === Y - 1)!;
}

export async function put(fx: Fx, p: Put) {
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
      orgId: fx.orgId, periodId: period._id, journalNumber: p.journalNumber ?? `CF-${tag}`, accountingDate: p.date,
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
    if (p.aggregate) {
      await addBankControlLine(ctx, { id: lineId, accountId: account._id, currency, accountingDate: p.date, bankAccountId: p.bankId, netMinor: debit - credit },
        bankAggregateNamespace(fx.orgId, 0, 0));
    }
    return { journalEntryId, eventId, lineId };
  });
}

/**
 * The real shape of an own-account transfer (convex/accounting/treasuryTransfer.ts): ONE posted entry with a debit line on the
 * destination and a credit line on the source, both on the same event. Cash-to-bank and bank-to-cash are both seeded this way.
 */
export async function putTransfer(fx: Fx, p: {
  from: "cash" | "bank"; bankId: Id<"bankAccounts">; amount: number; date: number; event?: string;
}) {
  const tag = `${++seq}`;
  const currency = "JOD";
  const dest = p.from === "cash" ? fx.bank : fx.cash;
  const src = p.from === "cash" ? fx.cash : fx.bank;
  return await fx.t.run(async (ctx) => {
    const eventId = await ctx.db.insert("accountingEvents", {
      orgId: fx.orgId, eventType: p.event ?? "TREASURY_TRANSFER", sourceType: "test", sourceId: `t-${tag}`, eventVersion: 1,
      idempotencyKey: `kt-${tag}`, occurredAt: p.date, accountingDate: p.date, currency, payload: {},
      status: "POSTED", createdBy: fx.userId, createdAt: p.date,
    });
    const journalEntryId = await ctx.db.insert("journalEntries", {
      orgId: fx.orgId, periodId: fx.current._id, journalNumber: `CT-${tag}`, accountingDate: p.date,
      sourceType: "test", sourceId: `t-${tag}`, category: "SYSTEM", memo: `transfer ${tag}`, status: "POSTED", currency,
      postedBy: fx.userId, postedAt: p.date, createdAt: p.date, accountingEventId: eventId,
    });
    const base = { orgId: fx.orgId, journalEntryId, currency, scale: 3, accountingDate: p.date };
    const attr = { bankAccountId: p.bankId };
    const destLine = await ctx.db.insert("journalLines", {
      ...base, lineNumber: 1, accountId: dest._id, debitMinor: p.amount, creditMinor: 0, description: "Transfer in",
      ...(dest._id === fx.bank._id ? attr : {}),
    });
    const srcLine = await ctx.db.insert("journalLines", {
      ...base, lineNumber: 2, accountId: src._id, debitMinor: 0, creditMinor: p.amount, description: "Transfer out",
      ...(src._id === fx.bank._id ? attr : {}),
    });
    await incrementAccountSnapshot(ctx, { orgId: fx.orgId, accountId: dest._id, currency, periodId: fx.current._id, debitMinor: p.amount, creditMinor: 0 });
    await incrementAccountSnapshot(ctx, { orgId: fx.orgId, accountId: src._id, currency, periodId: fx.current._id, debitMinor: 0, creditMinor: p.amount });
    return { journalEntryId, destLine, srcLine };
  });
}

export const bank = (fx: Fx, name: string, currency = "JOD") => fx.asOwner.mutation(api.bankAccounts.create, {
  orgId: fx.orgId, name, currency, openingBalanceMinor: 9_999_000, openingBalanceDate: day(0, 1),
});
export const report = (fx: Fx, over: Partial<{ currency: string; fromDate: number; toDate: number }> = {}) =>
  fx.asOwner.query(api.accountingCashFlow.cashReceiptsAndPayments, { orgId: fx.orgId, currency: "JOD", fromDate: FROM, toDate: TO, ...over });
export const account = (r: Awaited<ReturnType<typeof report>>, kind: "cash" | "bank", bankId?: Id<"bankAccounts">) =>
  r.accounts.find((a) => a.kind === kind && (kind === "cash" || a.bankAccountId === bankId))!;

/** One view of the statement list by key ("all", "cash" or a bank account id). */
export const statementView = (r: Awaited<ReturnType<typeof report>>, key: string) => r.statements!.find((s) => s.key === key)!;

export async function member(fx: Fx, name: string, permissions: string[]) {
  const userId = await fx.t.run((ctx) => ctx.db.insert("users", { clerkId: name, email: `${name}@example.com`, name }));
  const roleId = await fx.t.run((ctx) => ctx.db.insert("roles", { orgId: fx.orgId, name, permissions }));
  await fx.t.run((ctx) => ctx.db.insert("memberships", { orgId: fx.orgId, userId, roleId }));
  return fx.t.withIdentity({ subject: name, clerkId: name });
}

export async function sheetNet(fx: Fx, asOf: number, accountId: Id<"chartOfAccounts">) {
  const sheet = await fx.asOwner.query(api.accountingReports.balanceSheet, { orgId: fx.orgId, asOfDate: asOf });
  return sheet.assetRows.filter((r) => r.accountId === accountId).reduce((s, r) => s + r.netMinor, 0);
}

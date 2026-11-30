// @vitest-environment node
/**
 * SCRUM-1057 PR 2, round 1 (both reviewer seats), ADR D5.
 *
 *   1. Seat 2 B2: when the manual journals cannot be read in full the manual amount is UNKNOWN, and nothing may report
 *      reconciled on the strength of a residual that assumed it was zero. Receivables, vehicle inventory, prepaid and commission
 *      have no UNAVAILABLE state, so they report `isReconciled: false` and the close names them.
 *   2. Shapes the close warning and the readers must handle: one journal on two control families, several currencies, a line
 *      against the account's normal side, and a later manual line while a native payable row survives.
 * Manual journals are written straight to the tables with the provenance the door writes (test-utils/manualJournalDirectSeed).
 * Evidence boundary: convex-test only (no Convex runtime limits, no OCC).
 */
import { describe, expect, test } from "vitest";
import { api } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { seedManualJournalWorld } from "../test-utils/manualJournalPilotFixture";
import { seedManualJournal, type SeedLeg } from "../test-utils/manualJournalDirectSeed";
import { supplierIdFor } from "../test-utils/supplierFixture";
import { incrementAccountSnapshot } from "./accounting/accountSnapshots";
import { computeSubledgerReconciliation } from "./accountingReports";
import { MANUAL_EVENT_LIMIT, loadManualJournals } from "./accounting/manualJournalAmounts";
import { manualJournalMovementWarning } from "./utils/closeWarnings";

const MODULE_GLOB = import.meta.glob("./**/*.*s");
const YEAR = new Date().getUTCFullYear();
const JOURNAL_DATE = Date.UTC(YEAR, 0, 10);
const CUTOFF_BETWEEN = Date.UTC(YEAR, 0, 12);
const LATER_DATE = Date.UTC(YEAR, 0, 20);
const MOVED = "Manual journals moved";

async function world(tag: string) {
  const w = await seedManualJournalWorld(MODULE_GLOB, tag);
  const accounts = await w.asOwner.query(api.chartOfAccounts.list, { orgId: w.orgId, activeOnly: true });
  const id = (key: string) => accounts.find((a) => a.systemKey === key)!._id;
  // The fixture's legacy pending draft is a blocker of its own and no part of these scenarios.
  await w.t.run((ctx) => ctx.db.delete(w.legacyDraftId));
  return { ...w, id, miscellaneous: id("MISCELLANEOUS_INCOME") };
}
type World = Awaited<ReturnType<typeof world>>;

const checklist = (w: World) => w.asOwner.query(api.accountingPeriods.closeChecklist, { orgId: w.orgId, periodId: w.period._id });
const both = (account: Id<"chartOfAccounts">, amount = 5_000): SeedLeg[] => [{ accountId: account, side: "DEBIT", amount }, { accountId: account, side: "CREDIT", amount }];

/** A journal of the ledger side only (no event of its own), for a defect no manual journal explains. */
async function seedSystemJournal(w: World, over: { accountId: Id<"chartOfAccounts">; side: "DEBIT" | "CREDIT"; amount: number; sourceType: string; sourceId: string; date?: number }) {
  const date = over.date ?? JOURNAL_DATE;
  return w.t.run(async (ctx) => {
    const period = (await ctx.db.query("accountingPeriods").withIndex("by_org", (q) => q.eq("orgId", w.orgId)).collect())[0];
    const journalId = await ctx.db.insert("journalEntries", {
      orgId: w.orgId, periodId: period._id, journalNumber: `SYS-${over.sourceId}`, accountingDate: date, sourceType: over.sourceType, sourceId: over.sourceId,
      category: "SYSTEM", memo: "seeded", status: "POSTED", currency: "JOD", postedBy: w.posterId, postedAt: Date.now(), createdAt: Date.now(),
    });
    const [onAccount, onCounter] = over.side === "DEBIT" ? [[over.amount, 0], [0, over.amount]] : [[0, over.amount], [over.amount, 0]];
    for (const [i, [accountId, [debitMinor, creditMinor]]] of ([[over.accountId, onAccount], [w.miscellaneous, onCounter]] as const).entries()) {
      await ctx.db.insert("journalLines", { orgId: w.orgId, journalEntryId: journalId, lineNumber: i + 1, accountId, debitMinor, creditMinor, currency: "JOD", scale: 3, accountingDate: date });
      await incrementAccountSnapshot(ctx, { orgId: w.orgId, accountId, currency: "JOD", periodId: period._id, debitMinor, creditMinor });
    }
    return journalId;
  });
}

async function exceedEventBound(w: World) {
  await w.t.run(async (ctx) => {
    for (let i = 0; i <= MANUAL_EVENT_LIMIT; i += 1) {
      await ctx.db.insert("accountingEvents", {
        orgId: w.orgId, eventType: "MANUAL_JOURNAL_POSTED", sourceType: "manual", sourceId: `bulk${i}`, eventVersion: 1, idempotencyKey: `bulk_${i}`,
        occurredAt: JOURNAL_DATE, accountingDate: JOURNAL_DATE, currency: "JOD", payload: {}, status: "POSTED", createdBy: w.posterId, createdAt: Date.now(),
      });
    }
  });
}

const AR_BLOCKER = /AR subledger does not reconcile to the GL/;
const VEHICLE_WARNING = /Vehicle Inventory subledger does not reconcile/;
const COMMISSION_WARNING = /Commission payable subledger does not reconcile/;

describe("SCRUM-1057 B2: an unknown manual amount is never reported reconciled", () => {
  async function seedNetZeroOnFourControls(w: World) {
    // Ledger movement that nets to nothing: the sides agree, so only the unknown manual amount stands between "agree" and "proven".
    for (const key of ["ACCOUNTS_RECEIVABLE_CUSTOMERS", "VEHICLE_INVENTORY", "PREPAID_EXPENSES", "COMMISSION_PAYABLE"]) await seedManualJournal(w, both(w.id(key)), JOURNAL_DATE);
  }
  const readers = (w: World) => Promise.all([
    w.asOwner.query(api.accountingReports.subledgerReconciliation, { orgId: w.orgId }),
    w.asOwner.query(api.accountingReports.vehicleInventoryReconciliation, { orgId: w.orgId }),
    w.asOwner.query(api.accountingReports.prepaidExpensesReconciliation, { orgId: w.orgId }),
    w.asOwner.query(api.accountingReports.commissionPayableReconciliation, { orgId: w.orgId }),
  ]);

  test("control: with the manual journals readable, the same ledger movement is reconciled and the close names nothing", async () => {
    const w = await world("unkCtl");
    await seedNetZeroOnFourControls(w);
    expect((await readers(w)).map((out) => out.isReconciled)).toEqual([true, true, true, true]);
    const out = await checklist(w);
    expect(out.blockers.filter((text) => AR_BLOCKER.test(text))).toEqual([]);
    expect(out.warnings.filter((text) => VEHICLE_WARNING.test(text) || COMMISSION_WARNING.test(text))).toEqual([]);
  });

  test("past the read bound none of the four reports reconciled, and the close stands behind it", async () => {
    const w = await world("unkBound");
    await seedNetZeroOnFourControls(w);
    await exceedEventBound(w);
    const results = await readers(w);
    expect(results.map((out) => out.isReconciled)).toEqual([false, false, false, false]);
    for (const out of results) {
      expect(out.currencies.length).toBeGreaterThan(0);
      for (const currency of out.currencies) expect(out.byCurrency[currency]).toMatchObject({ manualMinor: 0, residualMinor: 0, isReconciled: false });
    }
    const checked = await checklist(w);
    expect(checked.blockers.filter((text) => AR_BLOCKER.test(text))).toHaveLength(1);
    expect(checked.warnings.filter((text) => VEHICLE_WARNING.test(text))).toHaveLength(1);
    expect(checked.warnings.filter((text) => COMMISSION_WARNING.test(text))).toHaveLength(1);
  });

  test("past the read bound an organization with no ledger movement on these accounts is still reconciled", async () => {
    const w = await world("unkEmpty");
    await exceedEventBound(w);
    expect((await readers(w)).map((out) => out.isReconciled)).toEqual([true, true, true, true]);
    expect((await checklist(w)).blockers.filter((text) => AR_BLOCKER.test(text))).toEqual([]);
  });
});

// Round 2, both seats, follow-up 1: a transaction already short of read headroom must not turn "no manual journal" into "unknown".
describe("SCRUM-1057 B2 under exhausted read headroom: only an organization WITH manual journals is unknown", () => {
  const NONE_LEFT = { remaining: 0 };
  const exhausted = <C extends object>(ctx: C) => ({ ...ctx, meta: { getTransactionMetrics: async () => ({ bytesRead: NONE_LEFT, documentsRead: NONE_LEFT, databaseQueries: NONE_LEFT }) } });
  const readAr = (w: World, short: boolean) => w.t.run((ctx) => computeSubledgerReconciliation((short ? exhausted(ctx) : ctx) as never, w.orgId, undefined));

  test("no manual journal: the same result as with headroom, whatever is left", async () => {
    const w = await world("shortNone");
    await seedSystemJournal(w, { accountId: w.id("ACCOUNTS_RECEIVABLE_CUSTOMERS"), side: "DEBIT", amount: 5_000, sourceType: "systemFixture", sourceId: "d" });
    await seedSystemJournal(w, { accountId: w.id("ACCOUNTS_RECEIVABLE_CUSTOMERS"), side: "CREDIT", amount: 5_000, sourceType: "systemFixture", sourceId: "c" });
    const normal = await readAr(w, false);
    expect(normal.isReconciled).toBe(true);
    expect(await readAr(w, true)).toEqual(normal);
  });

  test("one manual journal: past the headroom the manual amount is unknown, so not reconciled", async () => {
    const w = await world("shortSome");
    await seedManualJournal(w, both(w.id("ACCOUNTS_RECEIVABLE_CUSTOMERS")), JOURNAL_DATE);
    expect((await readAr(w, false)).isReconciled).toBe(true);
    const short = await readAr(w, true);
    expect(short.isReconciled).toBe(false);
    expect(Object.values(short.byCurrency).every((row) => !row.isReconciled)).toBe(true);
  });

  test("a legacy manual journal (no event) counts as a manual journal for the probe too", async () => {
    const w = await world("shortLegacy");
    await w.t.run(async (ctx) => {
      const period = (await ctx.db.query("accountingPeriods").withIndex("by_org", (q) => q.eq("orgId", w.orgId)).collect())[0];
      const journalId = await ctx.db.insert("journalEntries", {
        orgId: w.orgId, periodId: period._id, journalNumber: "LEG-1", accountingDate: JOURNAL_DATE, sourceType: "manual", sourceId: "legacy",
        category: "MANUAL", memo: "legacy", status: "POSTED", currency: "JOD", postedBy: w.posterId, postedAt: Date.now(), createdAt: Date.now(),
      });
      for (const [i, [debitMinor, creditMinor]] of [[5_000, 0], [0, 5_000]].entries()) {
        await ctx.db.insert("journalLines", { orgId: w.orgId, journalEntryId: journalId, lineNumber: i + 1, accountId: w.id("ACCOUNTS_RECEIVABLE_CUSTOMERS"), debitMinor, creditMinor, currency: "JOD", scale: 3, accountingDate: JOURNAL_DATE });
      }
    });
    expect((await readAr(w, true)).isReconciled).toBe(false);
  });
});

describe("SCRUM-1057 read cost: the legacy scan does not prove an event-backed journal again", () => {
  test("loading N event-backed manual journals reads each journal and its event once, not twice", async () => {
    const w = await world("readCost");
    const count = 5;
    for (let i = 0; i < count; i += 1) await seedManualJournal(w, [{ accountId: w.id("ACCOUNTS_PAYABLE_SUPPLIERS"), side: "CREDIT" }, { accountId: w.miscellaneous, side: "DEBIT" }], JOURNAL_DATE);
    const { gets, journals } = await w.t.run(async (ctx) => {
      let gets = 0;
      const db = new Proxy(ctx.db, { get: (target, prop) => (prop === "get" ? (...args: unknown[]) => { gets += 1; return (target.get as (...a: unknown[]) => unknown)(...args); } : Reflect.get(target, prop, target)) });
      const loaded = await loadManualJournals({ ...ctx, db } as never, w.orgId);
      return { gets, journals: loaded.status === "OK" ? loaded.journals.length : -1 };
    });
    expect(journals).toBe(count);
    // Per journal: the journal itself and its event. Before the change the legacy scan fetched each event a second time (3 per journal).
    expect(gets).toBe(count * 2);
  });
});

describe("SCRUM-1057 D5: shapes of manual movement the readers and the close warning handle", () => {
  test("one journal on two control families is named once per family", async () => {
    const w = await world("shapeTwo");
    await seedManualJournal(w, [{ accountId: w.id("ACCOUNTS_RECEIVABLE_CUSTOMERS"), side: "DEBIT" }, { accountId: w.id("ACCOUNTS_PAYABLE_SUPPLIERS"), side: "CREDIT" }], JOURNAL_DATE);
    const out = await checklist(w);
    expect(out.warnings).toContain(manualJournalMovementWarning("accounts receivable", "JOD", "5.000"));
    expect(out.warnings).toContain(manualJournalMovementWarning("supplier payables", "JOD", "5.000"));
    expect(out.warnings.filter((text) => text.startsWith(MOVED))).toHaveLength(2);
  });

  test("a multi-currency journal is named once per currency, each in its own scale", async () => {
    const w = await world("shapeFx");
    await seedManualJournal(w, [
      { accountId: w.id("ACCOUNTS_PAYABLE_SUPPLIERS"), side: "CREDIT", amount: 5_000 }, { accountId: w.miscellaneous, side: "DEBIT", amount: 5_000 },
      { accountId: w.id("ACCOUNTS_PAYABLE_SUPPLIERS"), side: "CREDIT", amount: 500, currency: "USD" }, { accountId: w.miscellaneous, side: "DEBIT", amount: 500, currency: "USD" },
    ], JOURNAL_DATE);
    const warnings = (await checklist(w)).warnings.filter((text) => text.startsWith(MOVED));
    expect(warnings).toContain(manualJournalMovementWarning("supplier payables", "JOD", "5.000"));
    expect(warnings).toContain(manualJournalMovementWarning("supplier payables", "USD", "5.00"));
    expect(warnings).toHaveLength(2);
  });

  test("a line against the account's normal side is named with a minus sign", async () => {
    const w = await world("shapeAgainst");
    await seedManualJournal(w, [{ accountId: w.id("ACCOUNTS_PAYABLE_SUPPLIERS"), side: "DEBIT" }, { accountId: w.miscellaneous, side: "CREDIT" }], JOURNAL_DATE);
    expect((await checklist(w)).warnings).toContain(manualJournalMovementWarning("supplier payables", "JOD", "-5.000"));
  });

  test("a later manual line on accounts payable does not make the reader refuse while a native payable row survives", async () => {
    const w = await world("shapeNative");
    const supplierId = await supplierIdFor(w.t, w.orgId, "Synthetic supplier");
    const rowDate = Date.UTC(YEAR, 0, 5);
    const payableId = await w.t.run(async (ctx) => {
      const vehicleId = await ctx.db.insert("vehicles", {
        orgId: w.orgId, vin: "VIN_SHAPE_NATIVE", make: "Toyota", model: "Corolla", year: 2024, mileage: 0, color: "Silver", fuelType: "Petrol", transmission: "Automatic",
        sellingPrice: 16_000, sourceType: "SOURCED", sourcedFromName: "Partner Dealer", sourcedSupplierId: supplierId, sourceCost: 5, status: "SOLD",
      });
      return ctx.db.insert("vehicleSupplierPayables", {
        orgId: w.orgId, vehicleId, sourcedFromName: "Partner Dealer", supplierId, amountDue: 5, currency: "JOD", status: "PENDING", createdBy: w.posterId, createdAt: rowDate, updatedAt: rowDate,
      });
    });
    await seedSystemJournal(w, { accountId: w.id("ACCOUNTS_PAYABLE_SUPPLIERS"), side: "CREDIT", amount: 5_000, sourceType: "vehicleSupplierPayables", sourceId: String(payableId), date: rowDate });
    const before = await w.asOwner.query(api.accountingReports.supplierPayablesReconciliation, { orgId: w.orgId, toDate: CUTOFF_BETWEEN });
    expect(before).toMatchObject({ status: "AVAILABLE", isReconciled: true });
    await seedManualJournal(w, [{ accountId: w.id("ACCOUNTS_PAYABLE_SUPPLIERS"), side: "CREDIT" }, { accountId: w.miscellaneous, side: "DEBIT" }], LATER_DATE);
    const after = await w.asOwner.query(api.accountingReports.supplierPayablesReconciliation, { orgId: w.orgId, toDate: CUTOFF_BETWEEN });
    expect(after).toMatchObject({ status: "AVAILABLE", isReconciled: true });
    // Control: a later line that is no manual journal still refuses while the native row survives.
    await seedSystemJournal(w, { accountId: w.id("ACCOUNTS_PAYABLE_SUPPLIERS"), side: "CREDIT", amount: 1_000, sourceType: "systemFixture", sourceId: "later-system", date: LATER_DATE });
    expect(await w.asOwner.query(api.accountingReports.supplierPayablesReconciliation, { orgId: w.orgId, toDate: CUTOFF_BETWEEN })).toMatchObject({ status: "UNAVAILABLE", unavailableReason: "POST_CUTOFF_ACTIVITY" });
  });

  test("a manual line that offsets part of a real receivables defect leaves the receivables blocker standing", async () => {
    const w = await world("shapeAr");
    const ar = w.id("ACCOUNTS_RECEIVABLE_CUSTOMERS");
    await seedSystemJournal(w, { accountId: ar, side: "DEBIT", amount: 3_000, sourceType: "systemFixture", sourceId: "defect" });
    await seedManualJournal(w, [{ accountId: ar, side: "CREDIT", amount: 2_000 }, { accountId: w.miscellaneous, side: "DEBIT", amount: 2_000 }], JOURNAL_DATE);
    const out = await w.asOwner.query(api.accountingReports.subledgerReconciliation, { orgId: w.orgId });
    expect(out.byCurrency.JOD).toMatchObject({ glArBalanceMinor: 1_000, discrepancyMinor: 1_000, manualMinor: -2_000, residualMinor: 3_000, isReconciled: false });
    expect((await checklist(w)).blockers.filter((text) => AR_BLOCKER.test(text))).toHaveLength(1);
  });
});

/**
 * NON-PILOT-CERTIFYING: opens the manual-journal doors by mocking the pilot switch off (SCRUM-1057 part 3a; the switch stays on in the shipped build).
 *
 * SCRUM-1057 part 3a, R5: the legacy backfill. A manual journal posted before the mark existed (category MANUAL and no event, or an
 * event-backed one written before the engine marked it) has unmarked lines and a snapshot row without its manual amount. The
 * internal, paginated, idempotent backfill marks those lines and adds the manual amount to the snapshot row of the same
 * (organization, account, currency, period). Until it runs, an un-backfilled legacy journal is NOT netted (it fails closed).
 * Evidence boundary: convex-test only (no Convex runtime limits, no OCC).
 */
import { describe, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { seedManualJournalWorld } from "../test-utils/manualJournalPilotFixture";
import { incrementAccountSnapshot } from "./accounting/accountSnapshots";

vi.mock("./utils/pilotSwitches", async (importOriginal) => ({ ...(await importOriginal<typeof import("./utils/pilotSwitches")>()), MANUAL_JOURNALS_PILOT_DISABLED: false }));

const MODULE_GLOB = import.meta.glob("./**/*.*s");
const YEAR = new Date().getUTCFullYear();
const DATE = Date.UTC(YEAR, 0, 10);
const AMOUNT = 5_000;

let counter = 0;
const nextKey = () => `bf1057_${(counter += 1)}`;

async function world(tag: string) {
  const w = await seedManualJournalWorld(MODULE_GLOB, tag);
  const accounts = await w.asOwner.query(api.chartOfAccounts.list, { orgId: w.orgId, activeOnly: true });
  const id = (key: string) => accounts.find((a) => a.systemKey === key)!._id;
  await w.t.run((ctx) => ctx.db.delete(w.legacyDraftId));
  return { ...w, id, payables: id("ACCOUNTS_PAYABLE_SUPPLIERS"), misc: id("MISCELLANEOUS_INCOME") };
}
type World = Awaited<ReturnType<typeof world>>;

/** A journal written straight to the tables WITHOUT the part 3a mark, as every manual journal before this change was. */
async function seedUnmarked(w: World, over: { category?: "MANUAL" | "SYSTEM"; eventType?: string; date?: number; orgId?: Id<"organizations"> } = {}) {
  const orgId = over.orgId ?? w.orgId;
  const date = over.date ?? DATE;
  return w.t.run(async (ctx) => {
    const period = (await ctx.db.query("accountingPeriods").withIndex("by_org", (q) => q.eq("orgId", w.orgId)).collect())[0];
    const eventId = over.eventType ? await ctx.db.insert("accountingEvents", {
      orgId, eventType: over.eventType, sourceType: "manual", sourceId: nextKey(), eventVersion: 1, idempotencyKey: nextKey(),
      occurredAt: date, accountingDate: date, currency: "JOD", payload: {}, status: "POSTED", createdBy: w.posterId, createdAt: Date.now(),
    }) : undefined;
    const journalId = await ctx.db.insert("journalEntries", {
      orgId, accountingEventId: eventId, periodId: period._id, journalNumber: `LEG-${nextKey()}`, accountingDate: date, sourceType: "manual", sourceId: nextKey(),
      category: over.category ?? "MANUAL", memo: "legacy", status: "POSTED", currency: "JOD", postedBy: w.posterId, postedAt: Date.now(), createdAt: Date.now(),
    });
    if (eventId) await ctx.db.patch(eventId, { journalEntryId: journalId });
    for (const [i, [accountId, debitMinor, creditMinor]] of ([[w.payables, 0, AMOUNT], [w.misc, AMOUNT, 0]] as const).entries()) {
      await ctx.db.insert("journalLines", { orgId, journalEntryId: journalId, lineNumber: i + 1, accountId, debitMinor, creditMinor, currency: "JOD", scale: 3, accountingDate: date });
      if (orgId === w.orgId) await incrementAccountSnapshot(ctx, { orgId, accountId, currency: "JOD", periodId: period._id, debitMinor, creditMinor });
    }
    return journalId;
  });
}

const runAll = async (w: World, numItems?: number) => {
  const total = { journals: 0, lines: 0, pages: 0 };
  let cursor: string | null = null;
  for (let guard = 0; guard < 50; guard += 1) {
    const page: { journalsMarked: number; linesMarked: number; isDone: boolean; continueCursor: string } =
      await w.t.mutation(internal.manualJournalMarkBackfill.runPage, { orgId: w.orgId, numItems, cursor });
    total.journals += page.journalsMarked;
    total.lines += page.linesMarked;
    total.pages += 1;
    if (page.isDone) return total;
    cursor = page.continueCursor;
  }
  throw new Error("the backfill did not finish");
};

const linesOf = (w: World, journalId: Id<"journalEntries">) => w.t.run((ctx) => ctx.db.query("journalLines").withIndex("by_journal_entry", (q) => q.eq("journalEntryId", journalId)).collect());
const payablesRows = (w: World) => w.t.run((ctx) => ctx.db.query("accountBalanceSnapshots").withIndex("by_org_account_manual_only", (q) => q.eq("orgId", w.orgId).eq("accountId", w.payables)).collect());

describe("SCRUM-1057 3a R5: the legacy backfill", () => {
  test("marks the lines of a legacy manual journal and adds the manual amount to the snapshot row, leaving manualOnly unset", async () => {
    const w = await world("bfA");
    const journalId = await seedUnmarked(w);
    const result = await runAll(w);
    expect(result).toMatchObject({ journals: 1, lines: 2 });
    expect((await linesOf(w, journalId)).map((line) => line.manualJournal)).toEqual([true, true]);
    const rows = await payablesRows(w);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ runningCreditMinor: AMOUNT, manualDebitMinor: 0, manualCreditMinor: AMOUNT });
    // A legacy row may hold system amounts the backfill cannot tell apart: it is never claimed manual-only.
    expect(rows[0].manualOnly).toBeUndefined();
  });

  test("a second run changes nothing", async () => {
    const w = await world("bfB");
    await seedUnmarked(w);
    await runAll(w);
    const before = await payablesRows(w);
    expect(await runAll(w)).toMatchObject({ journals: 0, lines: 0 });
    expect(await payablesRows(w)).toEqual(before);
  });

  test("is paginated: one journal per page reaches every journal", async () => {
    const w = await world("bfC");
    for (let i = 0; i < 3; i += 1) await seedUnmarked(w);
    const result = await runAll(w, 1);
    expect(result.journals).toBe(3);
    expect(result.pages).toBeGreaterThan(1);
    // Snapshot rows are sharded: a reader sums every row of the key, so the test does too.
    expect((await payablesRows(w)).reduce((sum, row) => sum + (row.manualCreditMinor ?? 0), 0)).toBe(3 * AMOUNT);
  });

  test("marks an event-backed manual journal written before the mark existed, and never a system journal or another organization's", async () => {
    const w = await world("bfD");
    const posted = await seedUnmarked(w, { eventType: "MANUAL_JOURNAL_POSTED" });
    const system = await seedUnmarked(w, { category: "SYSTEM" });
    const other = await w.t.run((ctx) => ctx.db.insert("organizations", { name: "Other", createdAt: Date.now() }));
    const foreign = await seedUnmarked(w, { orgId: other });
    await runAll(w);
    expect((await linesOf(w, posted)).every((line) => line.manualJournal === true)).toBe(true);
    expect((await linesOf(w, system)).every((line) => line.manualJournal === undefined)).toBe(true);
    expect((await linesOf(w, foreign)).every((line) => line.manualJournal === undefined)).toBe(true);
  });

  test("skips a journal whose accounting date is -1 (opening placeholder)", async () => {
    const w = await world("bfE");
    const journalId = await seedUnmarked(w, { date: -1 });
    expect(await runAll(w)).toMatchObject({ journals: 0, lines: 0 });
    expect((await linesOf(w, journalId)).every((line) => line.manualJournal === undefined)).toBe(true);
  });

  test("a legacy journal is not netted before the backfill (fails closed) and is named after it", async () => {
    const w = await world("bfF");
    await seedUnmarked(w);
    const before = await w.asOwner.query(api.accountingReports.supplierPayablesReconciliation, { orgId: w.orgId });
    expect(before.byCurrency.JOD).toMatchObject({ manualMinor: 0, residualMinor: AMOUNT, isReconciled: false });
    await runAll(w);
    const after = await w.asOwner.query(api.accountingReports.supplierPayablesReconciliation, { orgId: w.orgId });
    expect(after.byCurrency.JOD).toMatchObject({ manualMinor: AMOUNT, residualMinor: 0, isReconciled: true });
  });

  test("a journal dated -1 (the opening placeholder) is skipped and stays unmarked", async () => {
    const w = await world("bfG");
    const journalId = await seedUnmarked(w, { date: -1 });
    const result = await runAll(w);
    expect(result).toMatchObject({ journals: 0, lines: 0 });
    expect((await linesOf(w, journalId)).every((line) => line.manualJournal === undefined)).toBe(true);
  });

  test("a journal with more lines than a manual journal may have is skipped and stays unmarked", async () => {
    const w = await world("bfH");
    const journalId = await seedUnmarked(w);
    await w.t.run(async (ctx) => {
      const journal = (await ctx.db.get(journalId))!;
      for (let i = 0; i < 100; i += 1) {
        await ctx.db.insert("journalLines", { orgId: w.orgId, journalEntryId: journalId, lineNumber: 10 + i, accountId: w.misc, debitMinor: 0, creditMinor: 0, currency: "JOD", scale: 3, accountingDate: journal.accountingDate });
      }
    });
    const result = await runAll(w);
    expect(result).toMatchObject({ journals: 0, lines: 0 });
    expect((await linesOf(w, journalId)).every((line) => line.manualJournal === undefined)).toBe(true);
  });

  test("a journal whose account has no snapshot row stays unmarked", async () => {
    const w = await world("bfI");
    const journalId = await seedUnmarked(w);
    await w.t.run(async (ctx) => {
      for (const row of await ctx.db.query("accountBalanceSnapshots").withIndex("by_org_account_manual_only", (q) => q.eq("orgId", w.orgId).eq("accountId", w.payables)).collect()) await ctx.db.delete(row._id);
    });
    await runAll(w);
    const lines = await linesOf(w, journalId);
    expect(lines.find((line) => line.accountId === w.payables)?.manualJournal).toBeUndefined();
  });
});
/** Generic legacy journal: `lines` are [account, debit, credit, currency]; `mirrorOf` makes it the reversal mirror of a manual journal. */
async function seedLegacy(w: World, lines: ReadonlyArray<readonly [Id<"chartOfAccounts">, number, number, string]>, mirrorOf?: Id<"journalEntries">) {
  return w.t.run(async (ctx) => {
    const period = (await ctx.db.query("accountingPeriods").withIndex("by_org", (q) => q.eq("orgId", w.orgId)).collect())[0];
    const original = mirrorOf ? await ctx.db.get(mirrorOf) : null;
    const originalEventId = original?.accountingEventId;
    const eventType = mirrorOf ? "JOURNAL_REVERSAL" : "MANUAL_JOURNAL_POSTED";
    const eventId = await ctx.db.insert("accountingEvents", {
      orgId: w.orgId, eventType, sourceType: "manual", sourceId: nextKey(), eventVersion: 1, idempotencyKey: nextKey(),
      occurredAt: DATE, accountingDate: DATE, currency: "JOD", payload: {}, status: "POSTED", createdBy: w.posterId, createdAt: Date.now(),
      ...(originalEventId ? { reversalOfEventId: originalEventId } : {}),
    });
    const journalId = await ctx.db.insert("journalEntries", {
      orgId: w.orgId, accountingEventId: eventId, periodId: period._id, journalNumber: `LEG-${nextKey()}`, accountingDate: DATE, sourceType: "manual", sourceId: nextKey(),
      category: mirrorOf ? "REVERSAL" : "MANUAL", memo: "legacy", status: "POSTED", currency: "JOD", postedBy: w.posterId, postedAt: Date.now(), createdAt: Date.now(),
      ...(mirrorOf ? { reversalOfJournalEntryId: mirrorOf } : {}),
    });
    await ctx.db.patch(eventId, { journalEntryId: journalId });
    for (const [i, [accountId, debitMinor, creditMinor, currency]] of lines.entries()) {
      await ctx.db.insert("journalLines", { orgId: w.orgId, journalEntryId: journalId, lineNumber: i + 1, accountId, debitMinor, creditMinor, currency, scale: 3, accountingDate: DATE });
      await incrementAccountSnapshot(ctx, { orgId: w.orgId, accountId, currency, periodId: period._id, debitMinor, creditMinor });
    }
    return journalId;
  });
}

const dropSnapshots = (w: World, accountId: Id<"chartOfAccounts">, currency?: string) => w.t.run(async (ctx) => {
  for (const row of await ctx.db.query("accountBalanceSnapshots").withIndex("by_org_account_manual_only", (q) => q.eq("orgId", w.orgId).eq("accountId", accountId)).collect()) {
    if (currency === undefined || row.currency === currency) await ctx.db.delete(row._id);
  }
});
const allSnapshots = (w: World) => w.t.run((ctx) => ctx.db.query("accountBalanceSnapshots").collect());
const page = (w: World) => w.t.mutation(internal.manualJournalMarkBackfill.runPage, { orgId: w.orgId });
const unmarked = async (w: World, journalId: Id<"journalEntries">) => (await linesOf(w, journalId)).every((line) => line.manualJournal === undefined);
const marked = async (w: World, journalId: Id<"journalEntries">) => (await linesOf(w, journalId)).every((line) => line.manualJournal === true);
const manualTotals = async (w: World) => (await allSnapshots(w)).reduce((sum, row) => sum + (row.manualDebitMinor ?? 0) + (row.manualCreditMinor ?? 0), 0);

describe("SCRUM-1057 3a R5 (B1): a journal that cannot be marked in full stays wholly unmarked", () => {
  test("Seat 2 reproduction: a partial mark must not excuse an unrelated AR difference", async () => {
    const w = await world("bfJ");
    const customerAr = w.id("ACCOUNTS_RECEIVABLE_CUSTOMERS");
    const financierAr = w.id("ACCOUNTS_RECEIVABLE_FINANCE_COMPANIES");
    const manual = await seedLegacy(w, [[customerAr, AMOUNT, 0, "JOD"], [financierAr, 0, AMOUNT, "JOD"]]);
    await w.t.run(async (ctx) => {
      const period = (await ctx.db.query("accountingPeriods").withIndex("by_org", (q) => q.eq("orgId", w.orgId)).collect())[0];
      const journalId = await ctx.db.insert("journalEntries", {
        orgId: w.orgId, periodId: period._id, journalNumber: `SYS-${nextKey()}`, accountingDate: DATE, sourceType: "systemFixture", sourceId: nextKey(),
        category: "SYSTEM", memo: "system", status: "POSTED", currency: "JOD", postedBy: w.posterId, postedAt: Date.now(), createdAt: Date.now(),
      });
      for (const [i, [accountId, debitMinor, creditMinor]] of ([[financierAr, 0, AMOUNT], [w.misc, AMOUNT, 0]] as const).entries()) {
        await ctx.db.insert("journalLines", { orgId: w.orgId, journalEntryId: journalId, lineNumber: i + 1, accountId, debitMinor, creditMinor, currency: "JOD", scale: 3, accountingDate: DATE });
        await incrementAccountSnapshot(ctx, { orgId: w.orgId, accountId, currency: "JOD", periodId: period._id, debitMinor, creditMinor });
      }
    });
    await dropSnapshots(w, customerAr);
    const result = await page(w);
    expect(result).toMatchObject({ journalsMarked: 0, linesMarked: 0, journalsSkipped: 1 });
    expect(await unmarked(w, manual)).toBe(true);
    const out = await w.asOwner.query(api.accountingReports.subledgerReconciliation, { orgId: w.orgId });
    expect(out.isReconciled).toBe(false);
  });

  test("a missing FIRST group marks nothing", async () => {
    const w = await world("bfK");
    const journalId = await seedUnmarked(w);
    await dropSnapshots(w, w.payables);
    const before = await allSnapshots(w);
    expect(await page(w)).toMatchObject({ journalsMarked: 0, linesMarked: 0, journalsSkipped: 1 });
    expect(await unmarked(w, journalId)).toBe(true);
    expect(await allSnapshots(w)).toEqual(before);
  });

  test("a missing LATER group marks nothing and leaves the first group's snapshot untouched", async () => {
    const w = await world("bfL");
    const journalId = await seedUnmarked(w);
    await dropSnapshots(w, w.misc);
    const before = await allSnapshots(w);
    expect(await page(w)).toMatchObject({ journalsMarked: 0, linesMarked: 0, journalsSkipped: 1 });
    expect(await unmarked(w, journalId)).toBe(true);
    expect(await allSnapshots(w)).toEqual(before);
    expect(await manualTotals(w)).toBe(0);
  });

  test("control: complete snapshots mark every line and every group", async () => {
    const w = await world("bfM");
    const journalId = await seedUnmarked(w);
    expect(await page(w)).toMatchObject({ journalsMarked: 1, linesMarked: 2, journalsSkipped: 0 });
    expect(await marked(w, journalId)).toBe(true);
    expect(await manualTotals(w)).toBe(2 * AMOUNT);
  });

  test("a rerun after the missing snapshot is restored marks the journal, once", async () => {
    const w = await world("bfN");
    const journalId = await seedUnmarked(w);
    const rows = await allSnapshots(w);
    const lost = rows.find((row) => row.accountId === w.misc)!;
    await dropSnapshots(w, w.misc);
    expect(await page(w)).toMatchObject({ journalsMarked: 0, journalsSkipped: 1 });
    await w.t.run(async (ctx) => { const { _id, _creationTime, ...doc } = lost; void _id; void _creationTime; await ctx.db.insert("accountBalanceSnapshots", doc); });
    expect(await page(w)).toMatchObject({ journalsMarked: 1, linesMarked: 2, journalsSkipped: 0 });
    expect(await marked(w, journalId)).toBe(true);
    expect(await manualTotals(w)).toBe(2 * AMOUNT);
    expect(await page(w)).toMatchObject({ journalsMarked: 0, linesMarked: 0 });
    expect(await manualTotals(w)).toBe(2 * AMOUNT);
  });

  test("several currencies: a missing snapshot for one currency leaves the other currency's group unmarked too", async () => {
    const w = await world("bfO");
    const journalId = await seedLegacy(w, [[w.payables, 0, AMOUNT, "JOD"], [w.misc, AMOUNT, 0, "JOD"], [w.payables, 0, 7, "USD"], [w.misc, 7, 0, "USD"]]);
    await dropSnapshots(w, w.misc, "USD");
    const before = await allSnapshots(w);
    expect(await page(w)).toMatchObject({ journalsMarked: 0, linesMarked: 0, journalsSkipped: 1 });
    expect(await unmarked(w, journalId)).toBe(true);
    expect(await allSnapshots(w)).toEqual(before);
  });

  test("several currencies, all present: every (account, currency) group is marked", async () => {
    const w = await world("bfP");
    const journalId = await seedLegacy(w, [[w.payables, 0, AMOUNT, "JOD"], [w.misc, AMOUNT, 0, "JOD"], [w.payables, 0, 7, "USD"], [w.misc, 7, 0, "USD"]]);
    expect(await page(w)).toMatchObject({ journalsMarked: 1, linesMarked: 4, journalsSkipped: 0 });
    expect(await marked(w, journalId)).toBe(true);
    expect(await manualTotals(w)).toBe(2 * AMOUNT + 14);
  });

  test("a reversal mirror with a missing snapshot is left wholly unmarked; with all present it is marked", async () => {
    const w = await world("bfQ");
    const original = await seedLegacy(w, [[w.payables, 0, AMOUNT, "JOD"], [w.misc, AMOUNT, 0, "JOD"]]);
    const mirror = await seedLegacy(w, [[w.payables, AMOUNT, 0, "JOD"], [w.misc, 0, AMOUNT, "JOD"]], original);
    await w.t.run(async (ctx) => { await ctx.db.patch(original, { status: "REVERSED" }); });
    await dropSnapshots(w, w.misc);
    const first = await page(w);
    expect(first.journalsSkipped).toBe(2);
    expect(first.journalsMarked).toBe(0);
    expect(await unmarked(w, mirror)).toBe(true);
    expect(await unmarked(w, original)).toBe(true);
    expect(await manualTotals(w)).toBe(0);
  });

  test("the page size is capped so one page stays under the 4,096 index-range read limit of a Convex transaction", async () => {
    // Per journal at most about 104 range reads (proof 2, line range 1, one snapshot range per group, up to 100 groups).
    // 20 journals x 104 = 2,080, under 4,096; the previous cap of 50 allowed about 5,200.
    const w = await world("bfR");
    for (let i = 0; i < 25; i += 1) await seedUnmarked(w);
    const huge = await w.t.mutation(internal.manualJournalMarkBackfill.runPage, { orgId: w.orgId, numItems: 1_000 });
    expect(huge.journalsMarked).toBe(20);
    expect(huge.isDone).toBe(false);
  });
});

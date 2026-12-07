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
import { EXAMINE_COST, PAGE_BUDGET, unitCost } from "./manualJournalMarkBackfill";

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

const linesOf = (w: Pick<World, "t">, journalId: Id<"journalEntries">) => w.t.run((ctx) => ctx.db.query("journalLines").withIndex("by_journal_entry", (q) => q.eq("journalEntryId", journalId)).collect());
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
type LegacyOptions = {
  /** Makes this journal the reversal mirror of that one. */
  mirrorOf?: Id<"journalEntries">;
  /** The period the journal is dated in; defaults to the first. */
  periodId?: Id<"accountingPeriods">;
  /** False writes the lines with no snapshot increment (so the group has no row in that period). */
  snapshots?: boolean;
  /** False writes no accounting event (a legacy reversal the proof cannot recognise). */
  event?: boolean;
  /** False leaves the original without `reversedByJournalEntryId`. */
  link?: boolean;
  amount?: number;
};

/** Generic legacy journal: `lines` are [account, debit, credit, currency]. */
async function seedLegacy(w: Pick<World, "t" | "orgId" | "posterId">, lines: ReadonlyArray<readonly [Id<"chartOfAccounts">, number, number, string]>, opts: LegacyOptions = {}) {
  return w.t.runUnwrapped(async (ctx) => {
    const period = opts.periodId ? (await ctx.db.get(opts.periodId))! : (await ctx.db.query("accountingPeriods").withIndex("by_org", (q) => q.eq("orgId", w.orgId)).collect())[0];
    const original = opts.mirrorOf ? await ctx.db.get(opts.mirrorOf) : null;
    const mirror = Boolean(opts.mirrorOf);
    const eventId = opts.event === false ? undefined : await ctx.db.insert("accountingEvents", {
      orgId: w.orgId, eventType: mirror ? "JOURNAL_REVERSAL" : "MANUAL_JOURNAL_POSTED", sourceType: "manual", sourceId: nextKey(), eventVersion: 1, idempotencyKey: nextKey(),
      occurredAt: DATE, accountingDate: DATE, currency: "JOD", payload: {}, status: "POSTED", createdBy: w.posterId, createdAt: Date.now(),
      ...(original?.accountingEventId ? { reversalOfEventId: original.accountingEventId } : {}),
    });
    const journalId = await ctx.db.insert("journalEntries", {
      orgId: w.orgId, accountingEventId: eventId, periodId: period._id, journalNumber: `LEG-${nextKey()}`, accountingDate: DATE, sourceType: "manual", sourceId: nextKey(),
      category: mirror ? "REVERSAL" : "MANUAL", memo: "legacy", status: "POSTED", currency: "JOD", postedBy: w.posterId, postedAt: Date.now(), createdAt: Date.now(),
      ...(opts.mirrorOf ? { reversalOfJournalEntryId: opts.mirrorOf } : {}),
    });
    if (eventId) await ctx.db.patch(eventId, { journalEntryId: journalId });
    if (opts.mirrorOf && opts.link !== false) await ctx.db.patch(opts.mirrorOf, { status: "REVERSED", reversedByJournalEntryId: journalId });
    for (const [i, [accountId, debitMinor, creditMinor, currency]] of lines.entries()) {
      await ctx.db.insert("journalLines", { orgId: w.orgId, journalEntryId: journalId, lineNumber: i + 1, accountId, debitMinor, creditMinor, currency, scale: 3, accountingDate: DATE });
      if (opts.snapshots !== false) await incrementAccountSnapshot(ctx, { orgId: w.orgId, accountId, currency, periodId: period._id, debitMinor, creditMinor });
    }
    return journalId;
  });
}

const secondPeriod = (w: Pick<World, "t" | "orgId">) => w.t.runUnwrapped((ctx) => ctx.db.insert("accountingPeriods", {
  orgId: w.orgId, startDate: DATE + 86_400_000 * 40, endDate: DATE + 86_400_000 * 70, fiscalYear: YEAR, periodNumber: 2, status: "OPEN", createdAt: Date.now(),
}));
const dropSnapshots = (w: World, accountId: Id<"chartOfAccounts">, currency?: string) => w.t.run(async (ctx) => {
  for (const row of await ctx.db.query("accountBalanceSnapshots").withIndex("by_org_account_manual_only", (q) => q.eq("orgId", w.orgId).eq("accountId", accountId)).collect()) {
    if (currency === undefined || row.currency === currency) await ctx.db.delete(row._id);
  }
});
const allSnapshots = (w: World) => w.t.run((ctx) => ctx.db.query("accountBalanceSnapshots").collect());
const page = (w: World) => w.t.mutation(internal.manualJournalMarkBackfill.runPage, { orgId: w.orgId });
const unmarked = async (w: Pick<World, "t">, journalId: Id<"journalEntries">) => (await linesOf(w, journalId)).every((line) => line.manualJournal === undefined);
const marked = async (w: Pick<World, "t">, journalId: Id<"journalEntries">) => (await linesOf(w, journalId)).every((line) => line.manualJournal === true);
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

  test("a reversal mirror with all snapshots present: original and mirror are both marked, and net to zero", async () => {
    const w = await world("bfQ");
    const original = await seedLegacy(w, [[w.payables, 0, AMOUNT, "JOD"], [w.misc, AMOUNT, 0, "JOD"]]);
    const mirror = await seedLegacy(w, [[w.payables, AMOUNT, 0, "JOD"], [w.misc, 0, AMOUNT, "JOD"]], { mirrorOf: original });
    expect(await page(w)).toMatchObject({ journalsMarked: 2, linesMarked: 4, journalsSkipped: 0 });
    expect(await marked(w, original)).toBe(true);
    expect(await marked(w, mirror)).toBe(true);
    const out = await w.asOwner.query(api.accountingReports.supplierPayablesReconciliation, { orgId: w.orgId });
    expect(out.byCurrency.JOD ?? { manualMinor: 0 }).toMatchObject({ manualMinor: 0 });
  });

  test("a reversal mirror with a missing snapshot leaves BOTH journals wholly unmarked", async () => {
    const w = await world("bfQ2");
    const original = await seedLegacy(w, [[w.payables, 0, AMOUNT, "JOD"], [w.misc, AMOUNT, 0, "JOD"]]);
    const mirror = await seedLegacy(w, [[w.payables, AMOUNT, 0, "JOD"], [w.misc, 0, AMOUNT, "JOD"]], { mirrorOf: original });
    await dropSnapshots(w, w.misc);
    const first = await page(w);
    expect(first).toMatchObject({ journalsMarked: 0, linesMarked: 0 });
    expect(first.journalsSkipped).toBe(2);
    expect(await unmarked(w, mirror)).toBe(true);
    expect(await unmarked(w, original)).toBe(true);
    expect(await manualTotals(w)).toBe(0);
  });

  describe("R2-B1: an original and its mirror are never split", () => {
    const arSetup = async (tag: string, mirrorOpts: Partial<LegacyOptions> & { originalFirst?: boolean }) => {
      const w = await world(tag);
      const customerAr = w.id("ACCOUNTS_RECEIVABLE_CUSTOMERS");
      const p2 = await secondPeriod(w);
      const original = await seedLegacy(w, [[customerAr, AMOUNT, 0, "JOD"], [w.misc, 0, AMOUNT, "JOD"]]);
      const mirror = await seedLegacy(w, [[customerAr, 0, AMOUNT, "JOD"], [w.misc, AMOUNT, 0, "JOD"]], { mirrorOf: original, periodId: p2, ...mirrorOpts });
      // An unrelated system journal puts 5,000 on customer AR that no manual journal explains.
      await w.t.runUnwrapped(async (ctx) => {
        const period = (await ctx.db.query("accountingPeriods").withIndex("by_org", (q) => q.eq("orgId", w.orgId)).collect())[0];
        const journalId = await ctx.db.insert("journalEntries", {
          orgId: w.orgId, periodId: period._id, journalNumber: `SYS-${nextKey()}`, accountingDate: DATE, sourceType: "systemFixture", sourceId: nextKey(),
          category: "SYSTEM", memo: "system", status: "POSTED", currency: "JOD", postedBy: w.posterId, postedAt: Date.now(), createdAt: Date.now(),
        });
        await ctx.db.insert("journalLines", { orgId: w.orgId, journalEntryId: journalId, lineNumber: 1, accountId: customerAr, debitMinor: AMOUNT, creditMinor: 0, currency: "JOD", scale: 3, accountingDate: DATE });
        await incrementAccountSnapshot(ctx, { orgId: w.orgId, accountId: customerAr, currency: "JOD", periodId: period._id, debitMinor: AMOUNT, creditMinor: 0 });
      });
      return { w, original, mirror, customerAr };
    };
    const reconciled = async (w: World) => (await w.asOwner.query(api.accountingReports.subledgerReconciliation, { orgId: w.orgId })).isReconciled;

    test("control: with the mirror's period rows present both are marked and AR stays NOT reconciled", async () => {
      const { w, original, mirror } = await arSetup("bfS1", {});
      expect(await reconciled(w)).toBe(false);
      expect(await page(w)).toMatchObject({ journalsMarked: 2, linesMarked: 4, journalsSkipped: 0 });
      expect(await marked(w, original) && await marked(w, mirror)).toBe(true);
      expect(await reconciled(w)).toBe(false);
    });

    test("the mirror's period has no snapshot rows: neither journal is marked and AR stays NOT reconciled", async () => {
      const { w, original, mirror } = await arSetup("bfS2", { snapshots: false });
      const result = await page(w);
      expect(result).toMatchObject({ journalsMarked: 0, linesMarked: 0, journalsSkipped: 2 });
      expect(await unmarked(w, original) && await unmarked(w, mirror)).toBe(true);
      expect(await manualTotals(w)).toBe(0);
      expect(await reconciled(w)).toBe(false);
    });

    test("the original's rows are missing but the mirror's are present: neither journal is marked", async () => {
      const { w, original, mirror, customerAr } = await arSetup("bfS3", {});
      await w.t.runUnwrapped(async (ctx) => {
        const period = (await ctx.db.query("accountingPeriods").withIndex("by_org", (q) => q.eq("orgId", w.orgId)).collect())[0];
        for (const row of await ctx.db.query("accountBalanceSnapshots").withIndex("by_org_account_currency_period_shard", (q) => q.eq("orgId", w.orgId).eq("accountId", customerAr).eq("currency", "JOD").eq("periodId", period._id)).collect()) await ctx.db.delete(row._id);
      });
      expect(await page(w)).toMatchObject({ journalsMarked: 0, linesMarked: 0 });
      expect(await unmarked(w, original) && await unmarked(w, mirror)).toBe(true);
      expect(await reconciled(w)).toBe(false);
    });

    test("a REVERSED original whose reversal has no proof (no event) is not marked", async () => {
      const { w, original, mirror } = await arSetup("bfS4", { event: false });
      expect(await page(w)).toMatchObject({ journalsMarked: 0, linesMarked: 0 });
      expect(await unmarked(w, original) && await unmarked(w, mirror)).toBe(true);
      expect(await reconciled(w)).toBe(false);
    });

    test("a REVERSED original that does not point at its mirror is not marked, and neither is the mirror", async () => {
      const { w, original, mirror } = await arSetup("bfS5", { link: false });
      await w.t.runUnwrapped((ctx) => ctx.db.patch(original, { status: "REVERSED" }));
      expect(await page(w)).toMatchObject({ journalsMarked: 0, linesMarked: 0 });
      expect(await unmarked(w, original) && await unmarked(w, mirror)).toBe(true);
    });

    test("one journal per page: the pair is marked once, whichever page reaches it, and a rerun changes nothing", async () => {
      const { w, original, mirror } = await arSetup("bfS6", {});
      const total = await runAll(w, 1);
      expect(total).toMatchObject({ journals: 2, lines: 4 });
      expect(await marked(w, original) && await marked(w, mirror)).toBe(true);
      const totals = await manualTotals(w);
      expect(await runAll(w, 1)).toMatchObject({ journals: 0, lines: 0 });
      expect(await manualTotals(w)).toBe(totals);
    });

    test("the mirror is walked BEFORE its original: the pair is still decided once and marked in full", async () => {
      const { w, original, mirror } = await arSetup("bfS7", {});
      // Swap the walk order: re-insert the original after the mirror (a new creation time), keeping every link.
      const reinserted = await w.t.runUnwrapped(async (ctx) => {
        const doc = (await ctx.db.get(original))!;
        const lines = await ctx.db.query("journalLines").withIndex("by_journal_entry", (q) => q.eq("journalEntryId", original)).collect();
        const { _id, _creationTime, ...rest } = doc; void _id; void _creationTime;
        const copy = await ctx.db.insert("journalEntries", rest);
        for (const line of lines) { const { _id: lid, _creationTime: lt, ...l } = line; void lid; void lt; await ctx.db.insert("journalLines", { ...l, journalEntryId: copy }); await ctx.db.delete(line._id); }
        await ctx.db.patch(mirror, { reversalOfJournalEntryId: copy });
        if (doc.accountingEventId) await ctx.db.patch(doc.accountingEventId, { journalEntryId: copy });
        await ctx.db.delete(original);
        return copy;
      });
      expect(await runAll(w, 1)).toMatchObject({ journals: 2, lines: 4 });
      expect(await marked(w, reinserted) && await marked(w, mirror)).toBe(true);
    });
  });

  test("a journal with a line of another organization is skipped whole", async () => {
    const w = await world("bfT");
    const journalId = await seedUnmarked(w);
    const other = await w.t.runUnwrapped((ctx) => ctx.db.insert("organizations", { name: "Other", createdAt: Date.now() }));
    await w.t.runUnwrapped(async (ctx) => {
      await ctx.db.insert("journalLines", { orgId: other, journalEntryId: journalId, lineNumber: 9, accountId: w.misc, debitMinor: 0, creditMinor: 0, currency: "JOD", scale: 3, accountingDate: DATE });
    });
    expect(await page(w)).toMatchObject({ journalsMarked: 0, linesMarked: 0, journalsSkipped: 1 });
    expect(await unmarked(w, journalId)).toBe(true);
    expect(await manualTotals(w)).toBe(0);
  });
});

describe("SCRUM-1057 3a R5 (B2): a page is bounded by a measured read budget, under enforced transaction limits", () => {
  /** `count` balanced single-currency journals of 100 lines on 100 distinct accounts (100 groups each), optionally each with its mirror. */
  async function bigWorld(tag: string, count: number, withMirrors: boolean, shape: { lines: number; groups: number } = { lines: 100, groups: 100 }) {
    const w = await seedManualJournalWorld(MODULE_GLOB, tag, { transactionLimits: true });
    const accounts = await w.t.runUnwrapped(async (ctx) => {
      const ids: Id<"chartOfAccounts">[] = [];
      for (let i = 0; i < shape.groups; i += 1) {
        ids.push(await ctx.db.insert("chartOfAccounts", {
          orgId: w.orgId, code: `9${String(i).padStart(3, "0")}`, name: `Bulk ${i}`, type: "ASSET", normalBalance: "DEBIT",
          isControlAccount: false, allowManualPosting: true, active: true, createdAt: Date.now(), updatedAt: Date.now(),
        }));
      }
      return ids;
    });
    const lines = Array.from({ length: shape.lines }, (_, i) => [accounts[i % shape.groups], i % 2 === 0 ? 10 : 0, i % 2 === 0 ? 0 : 10, "JOD"] as const);
    const inverse = lines.map(([id, d, c, cur]) => [id, c, d, cur] as const);
    const journals: Id<"journalEntries">[] = [];
    for (let i = 0; i < count; i += 1) {
      const original = await seedLegacy(w, lines);
      journals.push(original);
      if (withMirrors) journals.push(await seedLegacy(w, inverse, { mirrorOf: original }));
    }
    return { w, journals };
  }

  async function runToEnd(w: Pick<World, "t" | "orgId">) {
    const pages: Array<{ journalsMarked: number; linesMarked: number; journalsSkipped: number; queriesUsed?: number }> = [];
    let cursor: string | null = null;
    for (let guard = 0; guard < 100; guard += 1) {
      const result: { journalsMarked: number; linesMarked: number; journalsSkipped: number; isDone: boolean; continueCursor: string; queriesUsed?: number } =
        await w.t.mutation(internal.manualJournalMarkBackfill.runPage, { orgId: w.orgId, cursor });
      pages.push(result);
      if (result.isDone) return pages;
      cursor = result.continueCursor;
    }
    throw new Error("the backfill did not finish");
  }

  test("twenty 100-line, 100-group journals: the default page completes under limits, in several pages, marking every line", async () => {
    const { w, journals } = await bigWorld("bfU", 20, false);
    const pages = await runToEnd(w);
    expect(pages.length).toBeGreaterThan(1);
    expect(pages.reduce((n, p) => n + p.journalsMarked, 0)).toBe(20);
    expect(pages.reduce((n, p) => n + p.linesMarked, 0)).toBe(2_000);
    expect(pages.reduce((n, p) => n + p.journalsSkipped, 0)).toBe(0);
    for (const journalId of journals) expect(await marked(w, journalId)).toBe(true);
    for (const p of pages) expect(p.queriesUsed ?? 0).toBeLessThanOrEqual(PAGE_BUDGET);
  }, 120_000);

  test("ten pairs of 100-line journals: a pair is never cut by the budget, and every page stays under limits", async () => {
    const { w, journals } = await bigWorld("bfV", 10, true);
    const pages = await runToEnd(w);
    expect(pages.length).toBeGreaterThan(1);
    expect(pages.reduce((n, p) => n + p.journalsMarked, 0)).toBe(20);
    expect(pages.reduce((n, p) => n + p.journalsSkipped, 0)).toBe(0);
    for (const journalId of journals) expect(await marked(w, journalId)).toBe(true);
    for (const p of pages) expect(p.queriesUsed ?? 0).toBeLessThanOrEqual(PAGE_BUDGET);
  }, 120_000);

  test("the cost model covers what is measured for several shapes, and is not wildly above it", async () => {
    for (const [lines, groups] of [[2, 2], [100, 2], [50, 50], [100, 100]] as const) {
      const { w } = await bigWorld(`bfW${lines}_${groups}`, 1, false, { lines, groups });
      const result = await w.t.mutation(internal.manualJournalMarkBackfill.runPage, { orgId: w.orgId });
      expect(result.journalsMarked).toBe(1);
      const used = result.queriesUsed ?? 0;
      expect(used).toBeGreaterThan(0);
      expect(used).toBeLessThanOrEqual(unitCost(lines, groups) + EXAMINE_COST);
      expect(unitCost(lines, groups)).toBeLessThanOrEqual(used * 1.3 + 30);
    }
  }, 120_000);
  test("the cost is monotone in lines and groups, and a page always advances: a unit that cannot fit alone is skipped and reported", () => {
    expect(unitCost(2, 2)).toBeLessThan(unitCost(100, 2));
    expect(unitCost(100, 2)).toBeLessThan(unitCost(100, 100));
    // The largest unit a manual journal allows (a pair of 100-line journals on 200 groups) fits a page alone with room to spare.
    expect(unitCost(200, 200) + EXAMINE_COST).toBeLessThan(PAGE_BUDGET);
    // Measured 2 x ~1.1k for a pair of 100-line journals: it fits alone, two of them do not (so a page stops between them).
    expect(2 * unitCost(200, 200) + EXAMINE_COST).toBeGreaterThan(PAGE_BUDGET);
  });
});
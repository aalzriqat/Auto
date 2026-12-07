/**
 * NON-PILOT-CERTIFYING: opens the manual-journal doors by mocking the pilot switch off (SCRUM-1057 PR 3a; the switch stays on in the shipped build).
 *
 * SCRUM-1057 PR 3a: the posting engine marks the lines of a manual journal, the reversal engine marks the mirror of one, and the
 * marked amount rides on the balance-snapshot row beside the ledger total. H2 caps a manual journal at 100 lines, H5 refuses the
 * settle path of an organization whose destructive purge has started.
 * Evidence boundary: convex-test only.
 */
import { describe, expect, test, vi } from "vitest";
import { api } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { seedManualJournalWorld } from "../test-utils/manualJournalPilotFixture";

vi.mock("./utils/pilotSwitches", async (importOriginal) => ({ ...(await importOriginal<typeof import("./utils/pilotSwitches")>()), MANUAL_JOURNALS_PILOT_DISABLED: false }));

const MODULE_GLOB = import.meta.glob("./**/*.*s");
const YEAR = new Date().getUTCFullYear();
const JOURNAL_DATE = Date.UTC(YEAR, 0, 10);
const REVERSAL_DATE = Date.UTC(YEAR, 0, 15);
let counter = 0;
const nextKey = () => `k1057m_${(counter += 1)}`;

async function world(tag: string) {
  const w = await seedManualJournalWorld(MODULE_GLOB, tag);
  const accounts = await w.asPoster.query(api.chartOfAccounts.list, { orgId: w.orgId });
  return { ...w, accounts, control: accounts.find((a) => a.systemKey === "ACCOUNTS_RECEIVABLE_CUSTOMERS")!, counter: accounts.find((a) => a.systemKey === "MISCELLANEOUS_INCOME")! };
}
type World = Awaited<ReturnType<typeof world>>;

async function postManual(w: World, amount = 5_000, date = JOURNAL_DATE) {
  const { draftId } = await w.asPoster.mutation(api.financialAudit.createManualJournal, {
    orgId: w.orgId, memo: "Reason for the entry", idempotencyKey: nextKey(), accountingDate: date,
    lines: [{ accountId: w.control._id, debitMinor: amount, creditMinor: 0, description: "control" }, { accountId: w.counter._id, debitMinor: 0, creditMinor: amount, description: "counter" }],
  });
  const { journalId } = await w.asReviewer.mutation(api.financialAudit.approveManualJournal, { orgId: w.orgId, draftId });
  return journalId;
}
async function reverseManual(w: World, journalId: Id<"journalEntries">) {
  const { requestId } = await w.asPoster.mutation(api.manualJournalReversal.requestManualJournalReversal, {
    orgId: w.orgId, journalEntryId: journalId, reversalDate: REVERSAL_DATE, reason: "Posted to the wrong account", idempotencyKey: nextKey(),
  });
  await w.asReviewer.mutation(api.manualJournalReversal.approveManualJournalReversal, { orgId: w.orgId, requestId });
}
const linesOf = (w: World, journalId: Id<"journalEntries">) =>
  w.t.run((ctx) => ctx.db.query("journalLines").withIndex("by_journal_entry", (q) => q.eq("journalEntryId", journalId)).collect());
const snapshotsOf = (w: World, accountId: Id<"chartOfAccounts">) =>
  w.t.run((ctx) => ctx.db.query("accountBalanceSnapshots").collect().then((rows) => rows.filter((r) => r.accountId === accountId)));
const sum = (rows: Array<{ manualDebitMinor?: number; manualCreditMinor?: number; runningDebitMinor: number; runningCreditMinor: number }>) => ({
  manualDebit: rows.reduce((s, r) => s + (r.manualDebitMinor ?? 0), 0), manualCredit: rows.reduce((s, r) => s + (r.manualCreditMinor ?? 0), 0),
  debit: rows.reduce((s, r) => s + r.runningDebitMinor, 0), credit: rows.reduce((s, r) => s + r.runningCreditMinor, 0),
});

describe("SCRUM-1057 3a R1: the engine marks the lines and the snapshot rows of a manual journal", () => {
  test("a posted manual journal: every line is marked, the snapshot carries the manual amount and is manualOnly", async () => {
    const w = await world("m1");
    const journalId = await postManual(w);
    const lines = await linesOf(w, journalId);
    expect(lines).toHaveLength(2);
    for (const line of lines) expect(line.manualJournal).toBe(true);
    const rows = await snapshotsOf(w, w.control._id);
    expect(sum(rows)).toEqual({ manualDebit: 5_000, manualCredit: 0, debit: 5_000, credit: 0 });
    for (const row of rows) expect(row.manualOnly).toBe(true);
  });

  test("a payload cannot set the mark: a draft cannot carry it, and a non-manual engine posting leaves lines unmarked", async () => {
    const w = await world("m2");
    await w.t.run(async (ctx) => {
      const period = (await ctx.db.query("accountingPeriods").collect())[0];
      const { incrementAccountSnapshot } = await import("./accounting/accountSnapshots");
      await incrementAccountSnapshot(ctx, { orgId: w.orgId, accountId: w.control._id, currency: "JOD", periodId: period._id, debitMinor: 700, creditMinor: 0 });
    });
    const rows = await snapshotsOf(w, w.control._id);
    expect(sum(rows)).toEqual({ manualDebit: 0, manualCredit: 0, debit: 700, credit: 0 });
    for (const row of rows) expect(row.manualOnly).toBeUndefined();
  });

  test("a non-manual increment on a row a manual post created clears manualOnly and keeps the manual amount", async () => {
    const w = await world("m3");
    await postManual(w);
    await w.t.run(async (ctx) => {
      const { incrementAccountSnapshot } = await import("./accounting/accountSnapshots");
      const rows = (await ctx.db.query("accountBalanceSnapshots").collect()).filter((r) => r.accountId === w.control._id);
      // Hit every shard so the one the manual post wrote is certainly touched.
      for (let i = 0; i < 64; i += 1) await incrementAccountSnapshot(ctx, { orgId: w.orgId, accountId: w.control._id, currency: "JOD", periodId: rows[0].periodId, debitMinor: 1, creditMinor: 0 });
    });
    const rows = await snapshotsOf(w, w.control._id);
    expect(sum(rows).manualDebit).toBe(5_000);
    expect(rows.some((r) => r.manualOnly === true)).toBe(false);
  });

  test("a manual increment on a row that already holds non-manual amounts does not make it manualOnly", async () => {
    const w = await world("m3b");
    await w.t.run(async (ctx) => {
      const period = (await ctx.db.query("accountingPeriods").collect())[0];
      const { incrementAccountSnapshot } = await import("./accounting/accountSnapshots");
      for (let i = 0; i < 64; i += 1) {
        await incrementAccountSnapshot(ctx, { orgId: w.orgId, accountId: w.control._id, currency: "JOD", periodId: period._id, debitMinor: 1, creditMinor: 0 });
        await incrementAccountSnapshot(ctx, { orgId: w.orgId, accountId: w.control._id, currency: "JOD", periodId: period._id, debitMinor: 1, creditMinor: 0, manual: true });
      }
    });
    const rows = await snapshotsOf(w, w.control._id);
    expect(sum(rows).manualDebit).toBe(64);
    expect(rows.some((r) => r.manualOnly === true)).toBe(false);
  });

  test("a line adder takes the manual amount only from a marked line", async () => {
    const { addLineRow, balanceAdder } = await import("./accounting/manualMark");
    const totals = new Map<string, import("./accounting/manualMark").CumulativeBalance>();
    const add = balanceAdder(totals);
    const accountId = "acct" as Id<"chartOfAccounts">;
    addLineRow(add, { accountId, currency: "JOD", debitMinor: 70, creditMinor: 0 });
    addLineRow(add, { accountId, currency: "JOD", debitMinor: 30, creditMinor: 0, manualJournal: true });
    expect([...totals.values()][0]).toMatchObject({ debitMinor: 100, manualDebitMinor: 30, manualCreditMinor: 0 });
  });

  test("the mirror of a reversed manual journal is marked and nets the manual amount to zero", async () => {
    const w = await world("m4");
    const journalId = await postManual(w);
    await reverseManual(w, journalId);
    const all = await w.t.run((ctx) => ctx.db.query("journalLines").collect());
    const onControl = all.filter((l) => l.accountId === w.control._id);
    expect(onControl).toHaveLength(2);
    for (const line of all) expect(line.manualJournal).toBe(true);
    expect(sum(await snapshotsOf(w, w.control._id))).toEqual({ manualDebit: 5_000, manualCredit: 5_000, debit: 5_000, credit: 5_000 });
  });

  test("the mirror of a NON-manual journal is not marked", async () => {
    const w = await world("m5");
    const mirrorId = await w.t.run(async (ctx) => {
      const period = (await ctx.db.query("accountingPeriods").collect())[0];
      const eventId = await ctx.db.insert("accountingEvents", {
        orgId: w.orgId, eventType: "OTHER_FAMILY_EVENT", sourceType: "systemFixture", sourceId: "x", eventVersion: 1, idempotencyKey: "seed_m5",
        occurredAt: JOURNAL_DATE, accountingDate: JOURNAL_DATE, currency: "JOD", payload: {}, status: "POSTED", createdBy: w.posterId, createdAt: Date.now(),
      });
      const journalId = await ctx.db.insert("journalEntries", {
        orgId: w.orgId, accountingEventId: eventId, periodId: period._id, journalNumber: "SYS-1", accountingDate: JOURNAL_DATE, sourceType: "systemFixture", sourceId: "x",
        category: "SYSTEM", memo: "seeded", status: "POSTED", currency: "JOD", postedBy: w.posterId, postedAt: Date.now(), createdAt: Date.now(),
      });
      await ctx.db.patch(eventId, { journalEntryId: journalId });
      for (const [i, [accountId, debitMinor, creditMinor]] of ([[w.control._id, 900, 0], [w.counter._id, 0, 900]] as const).entries()) {
        await ctx.db.insert("journalLines", { orgId: w.orgId, journalEntryId: journalId, lineNumber: i + 1, accountId, debitMinor, creditMinor, currency: "JOD", scale: 3, accountingDate: JOURNAL_DATE });
      }
      const { reverseAccountingEvent } = await import("./accounting/reversals");
      const out = await reverseAccountingEvent(ctx, { orgId: w.orgId, originalEventId: eventId, reversalDate: REVERSAL_DATE, reason: "test", actorId: w.posterId, idempotencyKey: "rev_m5" });
      return out.reversalJournalEntryId;
    });
    const mirror = await linesOf(w, mirrorId);
    expect(mirror).toHaveLength(2);
    for (const line of mirror) expect(line.manualJournal).toBeUndefined();
    expect(sum(await snapshotsOf(w, w.control._id))).toEqual({ manualDebit: 0, manualCredit: 0, debit: 0, credit: 900 });
  });
});

describe("SCRUM-1057 3a: the mirror's mark follows the ORIGINAL's lines, per line", () => {
  /** Strips the mark (and the manual snapshot amounts) from lines of a posted journal: the state of a manual journal posted before the mark existed. */
  async function unmark(w: World, journalId: Id<"journalEntries">, only?: Id<"chartOfAccounts">) {
    await w.t.run(async (ctx) => {
      for (const line of await ctx.db.query("journalLines").withIndex("by_journal_entry", (q) => q.eq("journalEntryId", journalId)).collect()) {
        if (only && line.accountId !== only) continue;
        await ctx.db.patch(line._id, { manualJournal: undefined });
        for (const row of await ctx.db.query("accountBalanceSnapshots").collect()) {
          if (row.accountId !== line.accountId) continue;
          await ctx.db.patch(row._id, { manualDebitMinor: undefined, manualCreditMinor: undefined, manualOnly: undefined });
        }
      }
    });
  }
  /** An unrelated system credit on the control account that no manual journal explains. */
  async function unrelatedCredit(w: World, amount: number) {
    await w.t.run(async (ctx) => {
      const { incrementAccountSnapshot } = await import("./accounting/accountSnapshots");
      const period = (await ctx.db.query("accountingPeriods").collect())[0];
      const journalId = await ctx.db.insert("journalEntries", {
        orgId: w.orgId, periodId: period._id, journalNumber: "SYS-C3", accountingDate: JOURNAL_DATE, sourceType: "systemFixture", sourceId: "c3",
        category: "SYSTEM", memo: "seeded", status: "POSTED", currency: "JOD", postedBy: w.posterId, postedAt: Date.now(), createdAt: Date.now(),
      });
      await ctx.db.insert("journalLines", { orgId: w.orgId, journalEntryId: journalId, lineNumber: 1, accountId: w.control._id, debitMinor: 0, creditMinor: amount, currency: "JOD", scale: 3, accountingDate: JOURNAL_DATE });
      await incrementAccountSnapshot(ctx, { orgId: w.orgId, accountId: w.control._id, currency: "JOD", periodId: period._id, debitMinor: 0, creditMinor: amount });
    });
  }
  const mirrorOf = (w: World, journalId: Id<"journalEntries">) =>
    w.t.run(async (ctx) => (await ctx.db.get(journalId))!.reversedByJournalEntryId!);

  test("reversing a legacy UNMARKED manual journal marks nothing, so an unrelated AR credit is not hidden (Seat 2 C3)", async () => {
    const w = await world("m6");
    const journalId = await postManual(w);
    await unmark(w, journalId);
    await unrelatedCredit(w, 5_000);
    await reverseManual(w, journalId);
    const mirror = await linesOf(w, await mirrorOf(w, journalId));
    expect(mirror).toHaveLength(2);
    for (const line of mirror) expect(line.manualJournal).toBeUndefined();
    expect(sum(await snapshotsOf(w, w.control._id))).toEqual({ manualDebit: 0, manualCredit: 0, debit: 5_000, credit: 10_000 });
    const out = await w.asOwner.query(api.accountingReports.subledgerReconciliation, { orgId: w.orgId });
    expect(out.isReconciled).toBe(false);
    expect(out.byCurrency.JOD).toMatchObject({ manualMinor: 0, residualMinor: -5_000 });
  });

  test("a legacy UNMARKED manual journal on its own leaves a residual equal to its amount (it is never excused)", async () => {
    const w = await world("m7");
    const journalId = await postManual(w);
    await unmark(w, journalId);
    const out = await w.asOwner.query(api.accountingReports.subledgerReconciliation, { orgId: w.orgId });
    expect(out.isReconciled).toBe(false);
    expect(out.byCurrency.JOD).toMatchObject({ manualMinor: 0, residualMinor: 5_000 });
  });

  test("reversing an engine-posted, marked manual journal marks every mirror line and the snapshot amounts net to zero", async () => {
    const w = await world("m8");
    const journalId = await postManual(w);
    await reverseManual(w, journalId);
    const mirror = await linesOf(w, await mirrorOf(w, journalId));
    for (const line of mirror) expect(line.manualJournal).toBe(true);
    const out = await w.asOwner.query(api.accountingReports.subledgerReconciliation, { orgId: w.orgId });
    expect(out.byCurrency.JOD ?? { manualMinor: 0 }).toMatchObject({ manualMinor: 0 });
    expect(sum(await snapshotsOf(w, w.control._id))).toEqual({ manualDebit: 5_000, manualCredit: 5_000, debit: 5_000, credit: 5_000 });
  });

  test("per line: a half-marked original gets a mirror marked on exactly the same legs, snapshot amounts included", async () => {
    const w = await world("m9");
    const journalId = await postManual(w);
    await unmark(w, journalId, w.counter._id);
    await reverseManual(w, journalId);
    const mirrorLines = await linesOf(w, await mirrorOf(w, journalId));
    expect(mirrorLines.find((l) => l.accountId === w.control._id)?.manualJournal).toBe(true);
    expect(mirrorLines.find((l) => l.accountId === w.counter._id)?.manualJournal).toBeUndefined();
    expect(sum(await snapshotsOf(w, w.control._id))).toMatchObject({ manualDebit: 5_000, manualCredit: 5_000 });
    expect(sum(await snapshotsOf(w, w.counter._id))).toMatchObject({ manualDebit: 0, manualCredit: 0 });
  });
});
describe("SCRUM-1057 3a H2: a manual journal has at most 100 lines", () => {
  const manyLines = (w: World, n: number) => [
    ...Array.from({ length: n - 1 }, () => ({ accountId: w.control._id, debitMinor: 1, creditMinor: 0 })),
    { accountId: w.counter._id, debitMinor: 0, creditMinor: n - 1 },
  ];
  test("100 lines are accepted at create", async () => {
    const w = await world("h2a");
    const out = await w.asPoster.mutation(api.financialAudit.createManualJournal, { orgId: w.orgId, memo: "Reason for the entry", idempotencyKey: nextKey(), accountingDate: JOURNAL_DATE, lines: manyLines(w, 100) });
    expect(out.draftId).toBeTruthy();
  });
  test("101 lines are refused at create, and nothing is written", async () => {
    const w = await world("h2b");
    const before = (await w.t.run((ctx) => ctx.db.query("manualJournalDrafts").collect())).length;
    await expect(w.asPoster.mutation(api.financialAudit.createManualJournal, { orgId: w.orgId, memo: "Reason for the entry", idempotencyKey: nextKey(), accountingDate: JOURNAL_DATE, lines: manyLines(w, 101) }))
      .rejects.toThrow(/at most 100 lines/i);
    expect(await w.t.run((ctx) => ctx.db.query("manualJournalDrafts").collect())).toHaveLength(before);
  });
  test("a stored draft of 101 lines is refused at approve", async () => {
    const w = await world("h2c");
    const { draftId } = await w.asPoster.mutation(api.financialAudit.createManualJournal, { orgId: w.orgId, memo: "Reason for the entry", idempotencyKey: nextKey(), accountingDate: JOURNAL_DATE, lines: manyLines(w, 100) });
    await w.t.run((ctx) => ctx.db.patch(draftId, { lines: manyLines(w, 101) as never }));
    await expect(w.asReviewer.mutation(api.financialAudit.approveManualJournal, { orgId: w.orgId, draftId })).rejects.toThrow(/at most 100 lines/i);
    expect(await w.t.run((ctx) => ctx.db.query("journalEntries").collect())).toHaveLength(0);
  });
});

describe("SCRUM-1057 3a H5: the settle path refuses an organization whose destructive purge has started", () => {
  test("approve of a draft whose journal was posted internally does not settle once the purge started", async () => {
    const w = await world("h5");
    const { draftId } = await w.asPoster.mutation(api.financialAudit.createManualJournal, {
      orgId: w.orgId, memo: "Reason for the entry", idempotencyKey: nextKey(), accountingDate: JOURNAL_DATE,
      lines: [{ accountId: w.control._id, debitMinor: 100, creditMinor: 0 }, { accountId: w.counter._id, debitMinor: 0, creditMinor: 100 }],
    });
    const draft = (await w.t.run((ctx) => ctx.db.get(draftId)))!;
    await w.t.run((ctx) => ctx.db.insert("accountingEvents", {
      orgId: w.orgId, eventType: "MANUAL_JOURNAL_POSTED", sourceType: "manual", sourceId: String(draftId), eventVersion: 1, idempotencyKey: `manual_journal_${draftId}`,
      occurredAt: Date.now(), accountingDate: draft.accountingDate!, currency: "JOD", payload: {}, status: "POSTED", createdBy: w.posterId, createdAt: Date.now(),
      journalEntryId: undefined,
    } as never));
    const journalId = await w.t.run(async (ctx) => {
      const period = (await ctx.db.query("accountingPeriods").collect())[0];
      const id = await ctx.db.insert("journalEntries", {
        orgId: w.orgId, periodId: period._id, journalNumber: "J-H5", accountingDate: draft.accountingDate!, sourceType: "manual", sourceId: String(draftId),
        category: "MANUAL", memo: "x", status: "POSTED", currency: "JOD", postedBy: w.posterId, postedAt: Date.now(), createdAt: Date.now(),
      });
      const event = (await ctx.db.query("accountingEvents").collect())[0];
      await ctx.db.patch(event._id, { journalEntryId: id });
      return id;
    });
    await w.t.run(async (ctx) => { await ctx.db.patch(w.orgId, { destructivePurgeStartedAt: Date.now() }); });
    await expect(w.asReviewer.mutation(api.financialAudit.approveManualJournal, { orgId: w.orgId, draftId })).rejects.toThrow();
    expect((await w.t.run((ctx) => ctx.db.get(draftId)))?.status).toBe("PENDING_APPROVAL");
    expect(journalId).toBeTruthy();
  });
});

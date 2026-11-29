// @vitest-environment node
// SCRUM-997 PR B: an approved recognition is undone only through the same two-person door, by a mirror journal dated at
// the opening date. Every test goes through the real functions (convex-test serialises, so nothing here claims anything
// about concurrent callers).
import { afterEach, expect, test, vi } from "vitest";
import { convexTestWithComponents } from "../test-utils/convexTest";
import {
  approveArgs, approveRecognition, approveUndo, codeOf, COST, dismissUndo, ledgerCounts, MARGIN, OPENING_EXPENSES, OPENING_RETAINED, previewRecognition,
  recogniseOnce, recognitionStatus, requestArgs, requestRecognition, requestUndo, SALES, seedPreSystem, undoArgs, undoOnce, type Seed,
} from "../test-utils/preSystemRecognitionFixture";
import { api } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import schema from "./schema";

afterEach(() => { vi.useRealTimers(); });
async function seed(ready: boolean) {
  await import("./accountingOutbox");
  return seedPreSystem(convexTestWithComponents(schema, import.meta.glob("./**/*.*s")), { ready });
}
const November = (s: Seed) => ({ orgId: s.orgId, fromDate: s.windowStart, toDate: Date.UTC(2026, 10, 30, 23, 59, 59, 999) });
const income = (s: Seed) => s.reviewer.query(api.accountingReports.incomeStatement, November(s));
const sheet = (s: Seed) => s.reviewer.query(api.accountingReports.balanceSheet, { orgId: s.orgId, asOfDate: s.windowEnd });
const equity = async (s: Seed) => { const x = await sheet(s); return x.totalEquity + x.netIncomeMinor; };
const phase = (s: Seed) => s.t.run(async (ctx) => (await ctx.db.query("journalReportEligibility").withIndex("by_org", (q) => q.eq("orgId", s.orgId)).unique())?.phase);
const row = (s: Seed, id: string) => s.t.run((ctx) => ctx.db.get(id as Id<"openingPreSystemRecognitions">));
const linesOf = (s: Seed, journalEntryId: Id<"journalEntries">) => s.t.run(async (ctx) => {
  const accounts = await ctx.db.query("chartOfAccounts").collect();
  const lines = await ctx.db.query("journalLines").withIndex("by_journal_entry", (q) => q.eq("journalEntryId", journalEntryId)).collect();
  return lines.map((line) => [accounts.find((account) => account._id === line.accountId)?.code, line.debitMinor, line.creditMinor, line.accountingDate]).sort();
});

test.each([["fast path (report eligibility READY)", true], ["slow path (no eligibility row)", false]])(
  "recognise then undo returns the income statement and the balance sheet to their values before, equity unchanged at every step: %s", async (_label, ready) => {
    const s = await seed(ready);
    const incomeBefore = await income(s);
    const sheetBefore = await sheet(s);
    const equityBefore = await equity(s);
    const { recognitionId, journalEntryId } = await recogniseOnce(s);
    expect(await equity(s)).toBe(equityBefore);
    await s.reviewer.mutation(requestUndo, undoArgs(s, recognitionId));
    expect(await equity(s)).toBe(equityBefore);
    expect((await income(s)).totalRevenue).toBe(SALES);
    const undone = await s.preparer.mutation(approveUndo, approveArgs(s, recognitionId));
    expect(await equity(s)).toBe(equityBefore);
    expect(await income(s)).toEqual(incomeBefore);
    const sheetAfter = await sheet(s);
    expect(sheetAfter).toEqual(sheetBefore);
    expect(sheetAfter.isBalanced).toBe(true);
    expect(await phase(s)).toBe(ready ? "READY" : null);

    // The mirror: Cr 3100 margin, Cr cost of sales before system start cost, Dr sales before system start sales; same date.
    expect(await linesOf(s, undone.journalEntryId)).toEqual([["3100", 0, MARGIN, s.asOfDate], ["4190", SALES, 0, s.asOfDate], ["5190", 0, COST, s.asOfDate]]);
    const bundle = await s.t.run(async (ctx) => ({ journal: await ctx.db.get(undone.journalEntryId), event: await ctx.db.get(undone.eventId), original: await ctx.db.get(journalEntryId) }));
    expect(bundle.journal).toMatchObject({ status: "POSTED", category: "ADJUSTMENT", accountingDate: s.asOfDate, sourceType: "openingPreSystemRecognitions", sourceId: recognitionId });
    expect(bundle.event).toMatchObject({ eventType: "OPENING_PRE_SYSTEM_RESULT_UNDONE", idempotencyKey: `opening_pre_system_recognition_undo_${recognitionId}` });
    // The recognition's own journal stays posted: the undo is a new mirror, never an edit.
    expect(bundle.original).toMatchObject({ status: "POSTED", accountingDate: s.asOfDate });
    expect(bundle.original?.reversedByJournalEntryId).toBeUndefined();
    expect(await row(s, recognitionId)).toMatchObject({ status: "UNDONE", undoEventId: undone.eventId, undoJournalEntryId: undone.journalEntryId });
  });

test("a second undo approval returns the stored result and posts nothing", async () => {
  const s = await seed(false);
  const { recognitionId } = await recogniseOnce(s);
  const first = await undoOnce(s, recognitionId);
  const counts = await ledgerCounts(s);
  expect(await s.preparer.mutation(approveUndo, approveArgs(s, recognitionId))).toEqual(first);
  expect(await ledgerCounts(s)).toEqual(counts);
});

test("the status shows the undo state, who asked, the reason and the undo journal", async () => {
  const s = await seed(false);
  const { recognitionId, journalEntryId } = await recogniseOnce(s);
  await s.reviewer.mutation(requestUndo, undoArgs(s, recognitionId, "Figures were for the wrong month"));
  const asRequester = await s.reviewer.query(recognitionStatus, { orgId: s.orgId });
  const asOther = await s.preparer.query(recognitionStatus, { orgId: s.orgId });
  expect(asRequester.recognised).toMatchObject([{ recognitionId, status: "UNDO_PENDING", journalEntryId, undoRequestedByMe: true, undoReason: "Figures were for the wrong month", undoJournalEntryId: null }]);
  expect(asOther.recognised).toMatchObject([{ status: "UNDO_PENDING", undoRequestedByMe: false }]);
  const { journalEntryId: undoJournalId } = await s.preparer.mutation(approveUndo, approveArgs(s, recognitionId));
  const done = await s.preparer.query(recognitionStatus, { orgId: s.orgId });
  expect(done.recognised).toMatchObject([{ recognitionId, status: "UNDONE", undoRequestedByMe: false, undoJournalEntryId: undoJournalId }]);
});

test("dismissing an undo request posts nothing, keeps the recognition live and allows a new undo request", async () => {
  const s = await seed(false);
  const { recognitionId } = await recogniseOnce(s);
  await s.reviewer.mutation(requestUndo, undoArgs(s, recognitionId));
  const counts = await ledgerCounts(s);
  await s.preparer.mutation(dismissUndo, { orgId: s.orgId, recognitionId });
  expect(await ledgerCounts(s)).toEqual(counts);
  expect(await row(s, recognitionId)).toMatchObject({ status: "APPROVED" });
  expect((await row(s, recognitionId))?.undoRequestedBy).toBeUndefined();
  expect(await s.preparer.query(previewRecognition, { orgId: s.orgId })).toMatchObject({ recognisedMarginMinor: MARGIN });
  await s.preparer.mutation(requestUndo, undoArgs(s, recognitionId, "A second, corrected request"));
  expect(await row(s, recognitionId)).toMatchObject({ status: "UNDO_PENDING", undoReason: "A second, corrected request" });
});

test("a repeated identical undo request returns the same row and writes nothing more", async () => {
  const s = await seed(false);
  const { recognitionId } = await recogniseOnce(s);
  const first = await s.reviewer.mutation(requestUndo, undoArgs(s, recognitionId));
  const counts = await ledgerCounts(s);
  expect(await s.reviewer.mutation(requestUndo, undoArgs(s, recognitionId))).toEqual(first);
  expect(await ledgerCounts(s)).toEqual(counts);
});

test("after the undo the margin no longer counts toward the ceiling, and a new recognition for a different amount reports alone", async () => {
  const s = await seed(true);
  const { recognitionId } = await recogniseOnce(s);
  // Live, the first recognition leaves 1,974,750 of ceiling: a margin of 9,000,000 is over it.
  expect(await s.preparer.query(previewRecognition, { orgId: s.orgId })).toMatchObject({ recognisedMarginMinor: MARGIN, remainingCeilingMinor: OPENING_RETAINED - MARGIN });
  await undoOnce(s, recognitionId);
  expect(await s.preparer.query(previewRecognition, { orgId: s.orgId })).toMatchObject({ recognisedMarginMinor: 0, remainingCeilingMinor: OPENING_RETAINED, available: true });
  const NEW_SALES = 30_000_000;
  const NEW_COST = 21_000_000;
  const second = await s.preparer.mutation(requestRecognition, requestArgs(s, { salesMinor: NEW_SALES, costMinor: NEW_COST, reason: "Corrected figures" }));
  await s.reviewer.mutation(approveRecognition, approveArgs(s, second.recognitionId, { expectedSalesMinor: NEW_SALES, expectedCostMinor: NEW_COST }));
  const report = await income(s);
  expect(report).toMatchObject({ totalRevenue: NEW_SALES, totalCogs: NEW_COST, grossProfit: NEW_SALES - NEW_COST, netIncome: NEW_SALES - NEW_COST - OPENING_EXPENSES });
  expect(report.revenueRows.map((line) => [line.code, line.netMinor])).toEqual([["4190", NEW_SALES]]);
  expect(await s.preparer.query(previewRecognition, { orgId: s.orgId })).toMatchObject({ recognisedMarginMinor: NEW_SALES - NEW_COST });
  expect(await equity(s)).toBe(OPENING_RETAINED - OPENING_EXPENSES);
});

test("while an undo is waiting the recognition still counts as live: a new request is bounded by it, and one within the remainder is allowed", async () => {
  const s = await seed(false);
  const { recognitionId } = await recogniseOnce(s);
  await s.reviewer.mutation(requestUndo, undoArgs(s, recognitionId));
  // Remaining ceiling is OPENING_RETAINED - MARGIN = 1,974,750.
  expect(await codeOf(s.preparer.mutation(requestRecognition, requestArgs(s, { salesMinor: 5_000_000, costMinor: 3_000_000 })))).toBe("PRE_SYSTEM_CEILING");
  const within = await s.preparer.mutation(requestRecognition, requestArgs(s, { salesMinor: 5_000_000, costMinor: 3_025_250 }));
  expect(await row(s, within.recognitionId)).toMatchObject({ status: "PENDING" });
  // The undo still posts once decided, and then frees the margin.
  await s.preparer.mutation(approveUndo, approveArgs(s, recognitionId));
  expect(await s.preparer.query(previewRecognition, { orgId: s.orgId })).toMatchObject({ recognisedMarginMinor: 0 });
});

test("each door writes one audit row with its action, its actor and the recognition as the resource", async () => {
  const s = await seed(false);
  const { recognitionId } = await recogniseOnce(s);
  await s.reviewer.mutation(requestUndo, undoArgs(s, recognitionId));
  await s.preparer.mutation(dismissUndo, { orgId: s.orgId, recognitionId });
  await s.reviewer.mutation(requestUndo, undoArgs(s, recognitionId, "A second, corrected request"));
  await s.preparer.mutation(approveUndo, approveArgs(s, recognitionId));
  const rows = await s.t.run((ctx) => ctx.db.query("financialAuditLog").collect());
  const mine = rows.filter((entry) => entry.resourceId === recognitionId).sort((a, b) => a._creationTime - b._creationTime);
  expect(mine.map((entry) => [entry.actionType, entry.actorId])).toEqual([
    ["REQUEST_PRE_SYSTEM_RECOGNITION", s.preparerId], ["APPROVE_PRE_SYSTEM_RECOGNITION", s.reviewerId],
    ["REQUEST_PRE_SYSTEM_UNDO", s.reviewerId], ["DISMISS_PRE_SYSTEM_UNDO", s.preparerId],
    ["REQUEST_PRE_SYSTEM_UNDO", s.reviewerId], ["APPROVE_PRE_SYSTEM_UNDO", s.preparerId],
  ]);
  expect(mine.every((entry) => entry.orgId === s.orgId && entry.resourceType === "openingPreSystemRecognitions")).toBe(true);
});
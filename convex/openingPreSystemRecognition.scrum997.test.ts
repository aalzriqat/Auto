// @vitest-environment node
// SCRUM-997 PR A: sales and cost of sales before the system started are recognised in the opening month's P&L by one
// posted journal per approved recognition. Every test goes through the real functions (convex-test serialises, so
// nothing here claims anything about concurrent callers).
import { afterEach, expect, test, vi } from "vitest";
import { convexTestWithComponents } from "../test-utils/convexTest";
import {
  approveArgs, approveRecognition, COST, dismissRecognition, ledgerCounts, MARGIN, NOW, OPENING_EXPENSES, OPENING_RETAINED, previewRecognition,
  recogniseOnce, recognitionStatus, requestArgs, requestRecognition, SALES, seedPreSystem, type Seed,
} from "../test-utils/preSystemRecognitionFixture";
import { api } from "./_generated/api";
import schema from "./schema";

afterEach(() => { vi.useRealTimers(); });

async function seed(ready: boolean, provisioned = false) {
  await import("./accountingOutbox");
  return seedPreSystem(convexTestWithComponents(schema, import.meta.glob("./**/*.*s")), { ready, provisioned });
}

const November = (s: Seed) => ({ orgId: s.orgId, fromDate: s.windowStart, toDate: Date.UTC(2026, 10, 30, 23, 59, 59, 999) });
const phase = (s: Seed) => s.t.run(async (ctx) => (await ctx.db.query("journalReportEligibility").withIndex("by_org", (q) => q.eq("orgId", s.orgId)).unique())?.phase);

test.each([["fast path (report eligibility READY)", true], ["slow path (no eligibility row)", false]])("recognition lifts gross profit and net income by the margin and keeps equity whole: %s", async (_label, ready) => {
  const s = await seed(ready);
  const before = await s.reviewer.query(api.accountingReports.incomeStatement, November(s));
  const sheetBefore = await s.reviewer.query(api.accountingReports.balanceSheet, { orgId: s.orgId, asOfDate: s.windowEnd });
  expect(before).toMatchObject({ totalRevenue: 0, totalCogs: 0, grossProfit: 0, totalExpenses: OPENING_EXPENSES, netIncome: -OPENING_EXPENSES });
  const openingBefore = await s.t.run(async (ctx) => ({ journal: await ctx.db.get(s.opening.journalEntryId!),
    lines: await ctx.db.query("journalLines").withIndex("by_journal_entry", (q) => q.eq("journalEntryId", s.opening.journalEntryId!)).collect() }));

  const { journalEntryId } = await recogniseOnce(s);

  const after = await s.reviewer.query(api.accountingReports.incomeStatement, November(s));
  expect(after).toMatchObject({ totalRevenue: SALES, totalCogs: COST, grossProfit: MARGIN, totalExpenses: OPENING_EXPENSES, totalOtherIncome: 0, netIncome: MARGIN - OPENING_EXPENSES });
  expect(after.revenueRows.map((row) => [row.code, row.netMinor])).toEqual([["4190", SALES]]);
  expect(after.cogsRows.map((row) => [row.code, row.netMinor])).toEqual([["5190", COST]]);
  const sheetAfter = await s.reviewer.query(api.accountingReports.balanceSheet, { orgId: s.orgId, asOfDate: s.windowEnd });
  expect(sheetAfter.isBalanced).toBe(true);
  expect(sheetAfter.totalAssets).toBe(sheetBefore.totalAssets);
  expect(sheetAfter.totalEquity + sheetAfter.netIncomeMinor).toBe(sheetBefore.totalEquity + sheetBefore.netIncomeMinor);
  expect(sheetAfter.totalEquity).toBe(OPENING_RETAINED - MARGIN);
  expect(sheetAfter.netIncomeMinor).toBe(MARGIN - OPENING_EXPENSES);
  // The path that was exercised is the path that was asked for.
  // t.run serialises an absent row's `undefined` as null.
  expect(await phase(s)).toBe(ready ? "READY" : null);

  const journal = await s.t.run(async (ctx) => ({ journal: await ctx.db.get(journalEntryId),
    lines: await ctx.db.query("journalLines").withIndex("by_journal_entry", (q) => q.eq("journalEntryId", journalEntryId)).collect(),
    event: (await ctx.db.query("accountingEvents").collect()).find((row) => row.eventType === "OPENING_PRE_SYSTEM_RESULT_RECOGNISED") }));
  expect(journal.journal).toMatchObject({ status: "POSTED", category: "ADJUSTMENT", accountingDate: s.asOfDate, sourceType: "openingPreSystemRecognitions" });
  expect(journal.lines.map((line) => [line.accountId === s.account("RETAINED_EARNINGS") ? "3100" : "other", line.debitMinor, line.creditMinor, line.accountingDate])
    .sort()).toEqual([["3100", MARGIN, 0, s.asOfDate], ["other", 0, SALES, s.asOfDate], ["other", COST, 0, s.asOfDate]]);
  expect(journal.event?.idempotencyKey).toBe(`opening_pre_system_recognition_${journal.journal?.sourceId}`);
  // The opening entry is never changed.
  const openingAfter = await s.t.run(async (ctx) => ({ journal: await ctx.db.get(s.opening.journalEntryId!),
    lines: await ctx.db.query("journalLines").withIndex("by_journal_entry", (q) => q.eq("journalEntryId", s.opening.journalEntryId!)).collect() }));
  expect(openingAfter).toEqual(openingBefore);
});

test("preview shows the opening's own figures, the server-fixed window and the ceiling", async () => {
  const s = await seed(false);
  expect(await s.preparer.query(previewRecognition, { orgId: s.orgId })).toEqual({
    available: true, blockedReason: null, openingDate: s.asOfDate, windowStart: s.windowStart, windowEnd: s.windowEnd,
    openingNetRetainedMinor: OPENING_RETAINED, openingExpenseMinor: OPENING_EXPENSES, recognisedMarginMinor: 0,
    remainingCeilingMinor: OPENING_RETAINED, codeClash: false, netResultCodeClash: false });
  await recogniseOnce(s);
  expect(await s.preparer.query(previewRecognition, { orgId: s.orgId })).toMatchObject({
    recognisedMarginMinor: MARGIN, remainingCeilingMinor: OPENING_RETAINED - MARGIN });
});

test("the status shows the pending request to the approver and the posted record afterwards", async () => {
  const s = await seed(false);
  const { recognitionId } = await s.preparer.mutation(requestRecognition, requestArgs(s));
  const pending = await s.reviewer.query(recognitionStatus, { orgId: s.orgId });
  expect(pending.pending).toMatchObject({ recognitionId, status: "PENDING", salesMinor: SALES, costMinor: COST, windowStart: s.windowStart, windowEnd: s.windowEnd, requestedByMe: false });
  expect((await s.preparer.query(recognitionStatus, { orgId: s.orgId })).pending?.requestedByMe).toBe(true);
  const { journalEntryId } = await s.reviewer.mutation(approveRecognition, approveArgs(s, recognitionId));
  const done = await s.reviewer.query(recognitionStatus, { orgId: s.orgId });
  expect(done.pending).toBeNull();
  expect(done.recognised).toMatchObject([{ recognitionId, status: "APPROVED", journalEntryId }]);
});

test("a repeated identical request returns the same row; a second approval returns the stored result and posts nothing", async () => {
  const s = await seed(false);
  const first = await s.preparer.mutation(requestRecognition, requestArgs(s));
  expect(await s.preparer.mutation(requestRecognition, requestArgs(s))).toEqual(first);
  expect((await ledgerCounts(s)).rows).toBe(1);
  const approved = await s.reviewer.mutation(approveRecognition, approveArgs(s, first.recognitionId));
  const counts = await ledgerCounts(s);
  expect(await s.reviewer.mutation(approveRecognition, approveArgs(s, first.recognitionId))).toEqual(approved);
  expect(await ledgerCounts(s)).toEqual(counts);
});

test("approval provisions the two system accounts once, and works when the organisation already has them", async () => {
  const bare = await seed(false);
  const accountCodes = async (s: Seed) => (await s.t.run((ctx) => ctx.db.query("chartOfAccounts").collect()))
    .filter((row) => row.systemKey?.startsWith("PRE_SYSTEM_")).map((row) => `${row.systemKey}:${row.code}:${row.type}:${row.allowManualPosting}`).sort();
  expect(await accountCodes(bare)).toEqual([]);
  const posted = await recogniseOnce(bare);
  const postedLines = await bare.t.run((ctx) => ctx.db.query("journalLines").withIndex("by_journal_entry", (q) => q.eq("journalEntryId", posted.journalEntryId)).collect());
  expect(postedLines).toHaveLength(3);
  expect(postedLines.reduce((sum, line) => sum + line.debitMinor - line.creditMinor, 0)).toBe(0);
  expect(await accountCodes(bare)).toEqual(["PRE_SYSTEM_COST_OF_SALES:5190:COGS:false", "PRE_SYSTEM_SALES:4190:REVENUE:false"]);
  vi.useRealTimers();
  const full = await seed(false, true);
  // A new organisation's default chart carries the net-only account 4191 as well; a sales-and-cost approval adds nothing to it.
  expect(await accountCodes(full)).toHaveLength(3);
  await recogniseOnce(full);
  expect(await accountCodes(full)).toHaveLength(3);
});

test("approval posts exactly one balanced journal of three lines at the opening date", async () => {
  const s = await seed(false);
  const before = await ledgerCounts(s);
  const { journalEntryId } = await recogniseOnce(s);
  const after = await ledgerCounts(s);
  expect(after.journals - before.journals).toBe(1);
  expect(after.lines - before.lines).toBe(3);
  const posted = await s.t.run(async (ctx) => {
    const entry = await ctx.db.get(journalEntryId);
    const lines = await ctx.db.query("journalLines").withIndex("by_journal_entry", (q) => q.eq("journalEntryId", journalEntryId)).collect();
    const detailed = [];
    for (const line of lines) detailed.push({ code: (await ctx.db.get(line.accountId))?.code, debitMinor: line.debitMinor, creditMinor: line.creditMinor });
    return { accountingDate: entry?.accountingDate, lines: detailed.sort((a, b) => String(a.code).localeCompare(String(b.code))) };
  });
  expect(posted.accountingDate).toBe(s.asOfDate);
  // Sales credited, cost of sales debited, and the margin debited to Retained Earnings (3100), where the opening carried it.
  expect(posted.lines).toEqual([
    { code: "3100", debitMinor: MARGIN, creditMinor: 0 },
    { code: "4190", debitMinor: 0, creditMinor: SALES },
    { code: "5190", debitMinor: COST, creditMinor: 0 },
  ]);
});
test("dismissing a pending request posts nothing and leaves room for a new request", async () => {
  const s = await seed(false);
  const { recognitionId } = await s.preparer.mutation(requestRecognition, requestArgs(s));
  const counts = await ledgerCounts(s);
  await s.reviewer.mutation(dismissRecognition, { orgId: s.orgId, recognitionId });
  expect(await ledgerCounts(s)).toEqual(counts);
  expect((await s.t.run((ctx) => ctx.db.query("openingPreSystemRecognitions").unique()))?.status).toBe("DISMISSED");
  await s.preparer.mutation(requestRecognition, requestArgs(s));
  expect((await ledgerCounts(s)).rows).toBe(2);
});

test("the management settlement report's official net income includes the recognition", async () => {
  const s = await seed(false);
  const planArgs = { orgId: s.orgId, openingDraftId: s.opening._id, totalMinor: 100_003, firstEffectiveMonth: s.windowStart,
    supportingReference: "SYNTHETIC", classificationAttestation: "CONSUMED_BEFORE_OPENING_NOT_PREPAID_NOT_CAPITAL" as const,
    expectedCurrency: "JOD", idempotencyKey: "s997-plan" };
  const planId = await s.preparer.mutation(api.openingManagementSettlement.draft, planArgs);
  await s.reviewer.mutation(api.openingManagementSettlement.approve, { orgId: s.orgId, planId });
  const report = () => s.reviewer.query(api.openingManagementSettlement.report, { orgId: s.orgId, planId, throughDate: NOW });
  expect(await report()).toMatchObject({ officialNetIncomeMinor: -OPENING_EXPENSES });
  await recogniseOnce(s);
  expect(await report()).toMatchObject({ officialNetIncomeMinor: MARGIN - OPENING_EXPENSES });
});

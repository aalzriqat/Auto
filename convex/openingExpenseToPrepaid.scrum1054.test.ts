// @vitest-environment node
// SCRUM-1054: an expense inside the posted opening entry is moved to Prepaid Expenses by one posted journal per approved
// correction, with one schedule that spreads it. Every test goes through the real functions (convex-test serialises, so
// nothing here claims anything about concurrent callers).
import { afterEach, expect, test, vi } from "vitest";
import { convexTestWithComponents } from "../test-utils/convexTest";
import {
  approveArgs, approveCorrection, correctionStatus, correctOnce, dismissCorrection, FIRST_ITEM, GENERAL_DEBIT, journalOf, ledgerCounts, previewCorrection,
  requestArgs, requestCorrection, SECOND_ITEM, seedExpenseToPrepaid, type Seed,
} from "../test-utils/openingExpensePrepaidFixture";
import { api, internal } from "./_generated/api";
import schema from "./schema";

afterEach(() => { vi.useRealTimers(); });

async function seed(ready = false) {
  await import("./accountingOutbox");
  return seedExpenseToPrepaid(convexTestWithComponents(schema, import.meta.glob("./**/*.*s")), { ready });
}

const November = (s: Seed) => ({ orgId: s.orgId, fromDate: Date.UTC(2026, 10, 1), toDate: Date.UTC(2026, 10, 30, 23, 59, 59, 999) });
const phase = (s: Seed) => s.t.run(async (ctx) => (await ctx.db.query("journalReportEligibility").withIndex("by_org", (q) => q.eq("orgId", s.orgId)).unique())?.phase);
const catchUp = (s: Seed, scheduleId: string, throughYearMonth: string) => s.t.mutation(internal.prepaidExpenses.catchUpScheduleMutation, {
  orgId: s.orgId, scheduleId: scheduleId as never, throughYearMonth, now: Date.now(), systemActorId: s.ownerId });
const amortizations = async (s: Seed, scheduleId: string) => (await s.t.run((ctx) => ctx.db.query("accountingEvents").collect()))
  .filter((event) => event.eventType === "PREPAID_EXPENSE_AMORTIZED" && (event.payload as { scheduleId?: string }).scheduleId === scheduleId)
  .map((event) => event.payload as { yearMonth: string; amountMinor: number })
  .sort((a, b) => a.yearMonth.localeCompare(b.yearMonth));

test("approval posts exactly one two-line journal, debit Prepaid Expenses and credit the expense account, at the opening date", async () => {
  const s = await seed();
  const before = await ledgerCounts(s);
  const { correctionId, journalEntryId, eventId } = await correctOnce(s);
  const after = await ledgerCounts(s);
  expect(after.journals - before.journals).toBe(1);
  expect(after.lines - before.lines).toBe(2);
  expect(after.events - before.events).toBe(1);
  const posted = await journalOf(s, journalEntryId);
  expect(posted.entry).toMatchObject({ status: "POSTED", category: "ADJUSTMENT", accountingDate: s.asOfDate, sourceType: "openingExpensePrepaidCorrections", sourceId: correctionId });
  expect(posted.lines).toEqual([
    { code: "1450", debitMinor: FIRST_ITEM, creditMinor: 0, accountingDate: s.asOfDate },
    { code: "6300", debitMinor: 0, creditMinor: FIRST_ITEM, accountingDate: s.asOfDate },
  ]);
  const event = await s.t.run((ctx) => ctx.db.get(eventId));
  expect(event).toMatchObject({ eventType: "OPENING_EXPENSE_MOVED_TO_PREPAID", sourceType: "openingExpensePrepaidCorrections", sourceId: correctionId,
    status: "POSTED", accountingDate: s.asOfDate, idempotencyKey: `opening_expense_prepaid_${correctionId}`, journalEntryId });
});

test("approval creates one OPENING schedule and the correction and the schedule point at each other", async () => {
  const s = await seed();
  const { correctionId, scheduleId, eventId, journalEntryId } = await correctOnce(s);
  const schedules = await s.t.run((ctx) => ctx.db.query("prepaidExpenseSchedules").collect());
  expect(schedules).toHaveLength(1);
  expect(schedules[0]).toMatchObject({ _id: scheduleId, kind: "OPENING", orgId: s.orgId, openingBalanceDraftId: s.opening._id, openingRowKey: `correction:${correctionId}`,
    title: "Annual insurance paid in October", attestedUnexpiredBenefit: true, openingBalanceDate: s.asOfDate, currency: "JOD", totalMinor: FIRST_ITEM,
    termMonths: 6, expenseSystemKey: "GENERAL_EXPENSE", startYearMonth: "2026-11", recognizedMinor: 0, monthsRecognized: 0, status: "ACTIVE", correctionId });
  const row = await s.t.run((ctx) => ctx.db.query("openingExpensePrepaidCorrections").unique());
  expect(row).toMatchObject({ _id: correctionId, orgId: s.orgId, openingDraftId: s.opening._id, status: "APPROVED", title: "Annual insurance paid in October",
    amountMinor: FIRST_ITEM, expenseSystemKey: "GENERAL_EXPENSE", termMonths: 6, startYearMonth: "2026-11", scheduleId, eventId, journalEntryId, decidedBy: s.reviewerId });
  // The schedule is verifiable: it shows in the prepaid list as an opening source, and correction is not offered.
  const list = await s.reviewer.query(api.prepaidExpenses.listSchedules, { orgId: s.orgId });
  expect(list).toHaveLength(1);
  expect(list[0]).toMatchObject({ sourceKind: "OPENING", sourceTitle: "Annual insurance paid in October", correctionAllowed: false, sourceUnavailableReason: null, totalMinor: FIRST_ITEM });
});

test("the opening entry is never changed", async () => {
  const s = await seed();
  const read = () => s.t.run(async (ctx) => ({ journal: await ctx.db.get(s.opening.journalEntryId!), draft: await ctx.db.get(s.opening._id),
    lines: await ctx.db.query("journalLines").withIndex("by_journal_entry", (q) => q.eq("journalEntryId", s.opening.journalEntryId!)).collect() }));
  const before = await read();
  await correctOnce(s);
  expect(await read()).toEqual(before);
});

test("the monthly amounts of two corrections shaped like production follow the amortisation rule", async () => {
  const s = await seed();
  const first = await correctOnce(s, { amountMinor: FIRST_ITEM, title: "Item one" });
  const second = await correctOnce(s, { amountMinor: SECOND_ITEM, title: "Item two" });
  vi.setSystemTime(Date.UTC(2027, 4, 15, 12));
  await catchUp(s, first.scheduleId, "2027-04");
  await catchUp(s, second.scheduleId, "2027-04");
  expect((await amortizations(s, first.scheduleId)).map((row) => [row.yearMonth, row.amountMinor])).toEqual([
    ["2026-11", 36_366], ["2026-12", 36_366], ["2027-01", 36_367], ["2027-02", 36_367], ["2027-03", 36_367], ["2027-04", 36_367]]);
  expect((await amortizations(s, second.scheduleId)).map((row) => [row.yearMonth, row.amountMinor])).toEqual([
    ["2026-11", 30_416], ["2026-12", 30_416], ["2027-01", 30_417], ["2027-02", 30_417], ["2027-03", 30_417], ["2027-04", 30_417]]);
  const schedules = await s.t.run((ctx) => ctx.db.query("prepaidExpenseSchedules").collect());
  expect(schedules.map((row) => [row.status, row.recognizedMinor, row.totalMinor]).sort()).toEqual([["FULLY_AMORTIZED", FIRST_ITEM, FIRST_ITEM], ["FULLY_AMORTIZED", SECOND_ITEM, SECOND_ITEM]]);
  // After every month is recognised the expense account holds what the opening put there and Prepaid Expenses is empty.
  const income = await s.reviewer.query(api.accountingReports.incomeStatement, { orgId: s.orgId, fromDate: Date.UTC(2026, 10, 1), toDate: Date.UTC(2027, 3, 30, 23, 59, 59, 999) });
  expect(income.totalExpenses).toBe(GENERAL_DEBIT + 300_000);
  const reconciliation = await s.reviewer.query(api.accountingReports.prepaidExpensesReconciliation, { orgId: s.orgId });
  expect(reconciliation.byCurrency.JOD).toMatchObject({ glBalanceMinor: 0, subledgerBalanceMinor: 0, isReconciled: true });
});

test.each([["fast path (report eligibility READY)", true], ["slow path (no eligibility row)", false]])(
  "the opening month's expense falls by the amount and rises by each recognised share, and the balance sheet balances: %s", async (_label, ready) => {
    const s = await seed(ready);
    const before = await s.reviewer.query(api.accountingReports.incomeStatement, November(s));
    const sheetBefore = await s.reviewer.query(api.accountingReports.balanceSheet, { orgId: s.orgId, asOfDate: Date.UTC(2026, 10, 30) });
    expect(before.totalExpenses).toBe(GENERAL_DEBIT + 300_000);
    const { scheduleId } = await correctOnce(s);
    const after = await s.reviewer.query(api.accountingReports.incomeStatement, November(s));
    expect(after.totalExpenses).toBe(before.totalExpenses - FIRST_ITEM);
    expect(after.netIncome).toBe(before.netIncome + FIRST_ITEM);
    const sheetAfter = await s.reviewer.query(api.accountingReports.balanceSheet, { orgId: s.orgId, asOfDate: Date.UTC(2026, 10, 30) });
    expect(sheetAfter.isBalanced).toBe(true);
    expect(sheetAfter.totalAssets).toBe(sheetBefore.totalAssets + FIRST_ITEM);
    expect(sheetAfter.netIncomeMinor).toBe(sheetBefore.netIncomeMinor + FIRST_ITEM);
    // The next amortisation run recognises the opening month's share, and only then does the expense rise again.
    await catchUp(s, scheduleId, "2026-11");
    const recognised = await s.reviewer.query(api.accountingReports.incomeStatement, November(s));
    expect(recognised.totalExpenses).toBe(before.totalExpenses - FIRST_ITEM + 36_366);
    const sheetRecognised = await s.reviewer.query(api.accountingReports.balanceSheet, { orgId: s.orgId, asOfDate: Date.UTC(2026, 10, 30) });
    expect(sheetRecognised.isBalanced).toBe(true);
    expect(await phase(s)).toBe(ready ? "READY" : null);
  });

test("after approval the org-wide prepaid readers do not throw, and the Prepaid Expenses reconciliation ties", async () => {
  const s = await seed();
  await correctOnce(s);
  const reconciliation = await s.reviewer.query(api.accountingReports.prepaidExpensesReconciliation, { orgId: s.orgId });
  expect(reconciliation.byCurrency.JOD).toMatchObject({ glBalanceMinor: FIRST_ITEM, subledgerBalanceMinor: FIRST_ITEM, discrepancyMinor: 0, isReconciled: true });
  const checklist = await s.reviewer.query(api.accountingPeriods.closeChecklist, { orgId: s.orgId, periodId: s.novemberPeriod._id });
  expect(checklist.prepaidRecognitionShortfall).toMatchObject({ hasShortfall: true, scheduleCount: 1 });
  const expenses = await s.reviewer.query(api.reports.getExpensesReport, { orgId: s.orgId, startDate: Date.UTC(2026, 10, 1), endDate: Date.UTC(2026, 10, 30, 23, 59, 59, 999) });
  expect(expenses).not.toBeNull();
  const sales = await s.reviewer.query(api.reports.getSalesAndProfitReport, { orgId: s.orgId, startDate: Date.UTC(2026, 10, 1), endDate: Date.UTC(2026, 10, 30, 23, 59, 59, 999) });
  expect(sales).not.toBeNull();
});

test("preview shows the journal, the monthly amounts and the ceiling before approval, and the status shows the request to the approver", async () => {
  const s = await seed();
  const args = { orgId: s.orgId, amountMinor: FIRST_ITEM, expenseSystemKey: "GENERAL_EXPENSE", termMonths: 6 };
  expect(await s.preparer.query(previewCorrection, args)).toEqual({
    available: true, blockedReason: null, openingDate: s.asOfDate, startYearMonth: "2026-11", expenseAccountCode: "6300", openingDebitMinor: GENERAL_DEBIT,
    approvedMinor: 0, remainingCeilingMinor: GENERAL_DEBIT,
    journalLines: [{ accountCode: "1450", debitMinor: FIRST_ITEM, creditMinor: 0 }, { accountCode: "6300", debitMinor: 0, creditMinor: FIRST_ITEM }],
    monthlyAmountsMinor: [36_366, 36_366, 36_367, 36_367, 36_367, 36_367] });
  const { correctionId } = await s.preparer.mutation(requestCorrection, requestArgs(s));
  const seenByApprover = await s.reviewer.query(correctionStatus, { orgId: s.orgId });
  expect(seenByApprover.pending).toMatchObject({ correctionId, status: "PENDING", title: "Annual insurance paid in October", amountMinor: FIRST_ITEM,
    expenseSystemKey: "GENERAL_EXPENSE", termMonths: 6, startYearMonth: "2026-11", requestedByMe: false, journalEntryId: null, scheduleId: null });
  expect((await s.preparer.query(correctionStatus, { orgId: s.orgId })).pending?.requestedByMe).toBe(true);
  const { journalEntryId, scheduleId } = await s.reviewer.mutation(approveCorrection, approveArgs(s, correctionId));
  const done = await s.reviewer.query(correctionStatus, { orgId: s.orgId });
  expect(done.pending).toBeNull();
  expect(done.approved).toMatchObject([{ correctionId, status: "APPROVED", journalEntryId, scheduleId }]);
  expect(await s.preparer.query(previewCorrection, args)).toMatchObject({ approvedMinor: FIRST_ITEM, remainingCeilingMinor: GENERAL_DEBIT - FIRST_ITEM });
});

test("a repeated identical request returns the same row; a second approval returns the stored result and posts nothing", async () => {
  const s = await seed();
  const first = await s.preparer.mutation(requestCorrection, requestArgs(s));
  expect(await s.preparer.mutation(requestCorrection, requestArgs(s))).toEqual(first);
  expect((await ledgerCounts(s)).rows).toBe(1);
  const approved = await s.reviewer.mutation(approveCorrection, approveArgs(s, first.correctionId));
  const counts = await ledgerCounts(s);
  expect(await s.reviewer.mutation(approveCorrection, approveArgs(s, first.correctionId))).toEqual(approved);
  expect(await ledgerCounts(s)).toEqual(counts);
});

test("dismissing a pending request posts nothing and leaves room for a new request", async () => {
  const s = await seed();
  const { correctionId } = await s.preparer.mutation(requestCorrection, requestArgs(s));
  const counts = await ledgerCounts(s);
  await s.reviewer.mutation(dismissCorrection, { orgId: s.orgId, correctionId });
  expect(await ledgerCounts(s)).toEqual(counts);
  expect((await s.t.run((ctx) => ctx.db.query("openingExpensePrepaidCorrections").unique()))?.status).toBe("DISMISSED");
  await s.preparer.mutation(requestCorrection, requestArgs(s));
  expect((await ledgerCounts(s)).rows).toBe(2);
});

test("approval and request write audit rows that the finance audit log can read", async () => {
  const s = await seed();
  const { correctionId } = await correctOnce(s);
  const audit = await s.t.run((ctx) => ctx.db.query("financialAuditLog").collect());
  const mine = audit.filter((row) => row.resourceId === correctionId).map((row) => [row.actionType, row.actorId]);
  expect(mine).toEqual(expect.arrayContaining([["REQUEST_OPENING_EXPENSE_PREPAID", s.preparerId], ["APPROVE_OPENING_EXPENSE_PREPAID", s.reviewerId]]));
});

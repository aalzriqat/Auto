// @vitest-environment node
// SCRUM-997 "net result only": when only the deals' net result is known, the request carries that figure and no sales or
// cost; approval posts Dr 3100 / Cr 4191 at the opening date and nothing on 4190 or 5190. Every test goes through the real
// functions (convex-test serialises, so nothing here claims anything about concurrent callers).
import { afterEach, expect, test, vi } from "vitest";
import { convexTestWithComponents } from "../test-utils/convexTest";
import {
  approveArgs, approveRecognition, approveUndo, codeOf, COST, dismissRecognition, ledgerCounts, MARGIN, NET_RESULT, netApproveArgs, netRequestArgs,
  OPENING_RETAINED, previewRecognition, recogniseOnce, recognitionStatus, requestArgs, requestRecognition, requestUndo, SALES, seedPreSystem,
  supportSession, undoArgs, type SeedOptions, type Seed,
} from "../test-utils/preSystemRecognitionFixture";
import { api } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import schema from "./schema";

afterEach(() => { vi.useRealTimers(); });
async function seed(options: SeedOptions = {}) {
  await import("./accountingOutbox");
  return seedPreSystem(convexTestWithComponents(schema, import.meta.glob("./**/*.*s")), options);
}
const November = (s: Seed) => ({ orgId: s.orgId, fromDate: s.windowStart, toDate: Date.UTC(2026, 10, 30, 23, 59, 59, 999) });
const income = (s: Seed) => s.reviewer.query(api.accountingReports.incomeStatement, November(s));
const sheet = (s: Seed) => s.reviewer.query(api.accountingReports.balanceSheet, { orgId: s.orgId, asOfDate: s.windowEnd });
const equity = async (s: Seed) => { const x = await sheet(s); return x.totalEquity + x.netIncomeMinor; };
const row = (s: Seed, id: string) => s.t.run((ctx) => ctx.db.get(id as Id<"openingPreSystemRecognitions">));
const linesOf = (s: Seed, journalEntryId: Id<"journalEntries">) => s.t.run(async (ctx) => {
  const accounts = await ctx.db.query("chartOfAccounts").collect();
  const lines = await ctx.db.query("journalLines").withIndex("by_journal_entry", (q) => q.eq("journalEntryId", journalEntryId)).collect();
  return lines.map((line) => [accounts.find((account) => account._id === line.accountId)?.code, line.debitMinor, line.creditMinor, line.accountingDate]).sort();
});
async function netRecognised(s: Seed, overrides: Parameters<typeof netRequestArgs>[1] = {}, approve: Parameters<typeof netApproveArgs>[2] = {}) {
  const { recognitionId } = await s.preparer.mutation(requestRecognition, netRequestArgs(s, overrides));
  const approved = await s.reviewer.mutation(approveRecognition, netApproveArgs(s, recognitionId, approve));
  return { recognitionId, ...approved };
}

async function approvalPostsTwoLines(ready: boolean) {
    const s = await seed({ ready });
    const equityBefore = await equity(s);
    const before = await ledgerCounts(s);
    const { recognitionId, journalEntryId } = await netRecognised(s);
    const after = await ledgerCounts(s);
    expect(after.journals - before.journals).toBe(1);
    expect(after.lines - before.lines).toBe(2);
    expect(await linesOf(s, journalEntryId)).toEqual([["3100", NET_RESULT, 0, s.asOfDate], ["4191", 0, NET_RESULT, s.asOfDate]]);
    expect(await row(s, recognitionId)).toMatchObject({ status: "APPROVED", netResultMinor: NET_RESULT, journalEntryId });
    expect((await row(s, recognitionId))?.salesMinor).toBeUndefined();
    expect((await row(s, recognitionId))?.costMinor).toBeUndefined();
    const report = await income(s);
    expect(report).toMatchObject({ totalRevenue: NET_RESULT, totalCogs: 0 });
    expect(report.revenueRows.map((line) => [line.code, line.netMinor])).toEqual([["4191", NET_RESULT]]);
    expect(await equity(s)).toBe(equityBefore);
    const codesUsed = await s.t.run(async (ctx) => {
      const used = new Set<string>();
      for (const line of await ctx.db.query("journalLines").collect()) used.add(String((await ctx.db.get(line.accountId))?.code));
      return [...used];
    });
    expect(codesUsed).not.toContain("4190");
    expect(codesUsed).not.toContain("5190");
}

test("a net-only approval posts one two-line journal at the opening date, shows one revenue line and leaves total equity unchanged, on the fast and the slow report path", async () => {
  await approvalPostsTwoLines(true);
  vi.useRealTimers();
  await approvalPostsTwoLines(false);
});

test("a request that carries both shapes, neither, or half of the sales-and-cost shape is refused with the figures code and writes nothing", async () => {
  const s = await seed();
  const counts = await ledgerCounts(s);
  const shapes = [
    { salesMinor: SALES, costMinor: COST, netResultMinor: NET_RESULT }, {}, { salesMinor: SALES }, { costMinor: COST }, { salesMinor: SALES, netResultMinor: NET_RESULT },
    { netResultMinor: 0 }, { netResultMinor: -1 }, { netResultMinor: 1.5 }, { netResultMinor: Number.MAX_SAFE_INTEGER + 2 },
  ];
  for (const shape of shapes) {
    const args = { orgId: s.orgId, reason: "Synthetic invalid shape", ...shape };
    expect(await codeOf(s.preparer.mutation(requestRecognition, args)), JSON.stringify(shape)).toBe("PRE_SYSTEM_FIGURES");
  }
  expect(await ledgerCounts(s)).toEqual(counts);
});

test("a net-only approval is refused as changed figures when the reviewed figures differ in value or in shape, and posts nothing", async () => {
  const s = await seed();
  const { recognitionId } = await s.preparer.mutation(requestRecognition, netRequestArgs(s));
  const counts = await ledgerCounts(s);
  const wrong = [
    netApproveArgs(s, recognitionId, { expectedNetResultMinor: NET_RESULT + 1 }),
    netApproveArgs(s, recognitionId, { expectedNetResultMinor: undefined }),
    netApproveArgs(s, recognitionId, { expectedSalesMinor: SALES, expectedCostMinor: COST, expectedNetResultMinor: undefined }),
    netApproveArgs(s, recognitionId, { expectedSalesMinor: SALES, expectedCostMinor: COST }),
    netApproveArgs(s, recognitionId, { expectedWindowEnd: s.windowEnd + 86_400_000 }),
  ];
  for (const args of wrong) expect(await codeOf(s.reviewer.mutation(approveRecognition, args))).toBe("PRE_SYSTEM_FIGURES_CHANGED");
  expect(await ledgerCounts(s)).toEqual(counts);
  expect((await row(s, recognitionId))?.status).toBe("PENDING");
  await s.reviewer.mutation(approveRecognition, netApproveArgs(s, recognitionId));
  expect((await row(s, recognitionId))?.status).toBe("APPROVED");
});

test("a sales-and-cost approval is refused as changed figures when the reviewed figures are a net result", async () => {
  const s = await seed();
  const { recognitionId } = await s.preparer.mutation(requestRecognition, requestArgs(s));
  const counts = await ledgerCounts(s);
  const asNet = approveArgs(s, recognitionId, { expectedSalesMinor: undefined, expectedCostMinor: undefined, expectedNetResultMinor: MARGIN });
  expect(await codeOf(s.reviewer.mutation(approveRecognition, asNet))).toBe("PRE_SYSTEM_FIGURES_CHANGED");
  expect(await ledgerCounts(s)).toEqual(counts);
});

test("the ceiling counts a net-only and a sales-and-cost recognition together in either order", async () => {
  const first = await seed();
  await netRecognised(first);
  const remaining = OPENING_RETAINED - NET_RESULT;
  expect(await codeOf(first.preparer.mutation(requestRecognition, requestArgs(first, { salesMinor: 30_000_000, costMinor: 30_000_000 - remaining - 1 })))).toBe("PRE_SYSTEM_CEILING");
  expect((await first.preparer.query(previewRecognition, { orgId: first.orgId })).remainingCeilingMinor).toBe(remaining);
  await first.preparer.mutation(requestRecognition, requestArgs(first, { salesMinor: 30_000_000, costMinor: 30_000_000 - remaining }));
  vi.useRealTimers();
  const second = await seed();
  await recogniseOnce(second);
  const left = OPENING_RETAINED - MARGIN;
  expect(await codeOf(second.preparer.mutation(requestRecognition, netRequestArgs(second, { netResultMinor: left + 1 })))).toBe("PRE_SYSTEM_CEILING");
  await second.preparer.mutation(requestRecognition, netRequestArgs(second, { netResultMinor: left }));
});

test("a net-only recognition with an undo waiting still counts toward the ceiling, and counts nothing once undone", async () => {
  const s = await seed();
  const { recognitionId } = await netRecognised(s);
  await s.reviewer.mutation(requestUndo, undoArgs(s, recognitionId));
  const left = OPENING_RETAINED - NET_RESULT;
  expect((await s.preparer.query(previewRecognition, { orgId: s.orgId })).recognisedMarginMinor).toBe(NET_RESULT);
  expect(await codeOf(s.preparer.mutation(requestRecognition, netRequestArgs(s, { netResultMinor: left + 1 })))).toBe("PRE_SYSTEM_CEILING");
  await s.preparer.mutation(approveUndo, netApproveArgs(s, recognitionId));
  expect((await s.preparer.query(previewRecognition, { orgId: s.orgId })).recognisedMarginMinor).toBe(0);
  await s.preparer.mutation(requestRecognition, netRequestArgs(s, { netResultMinor: OPENING_RETAINED }));
});

async function undoPostsTheMirror(ready: boolean) {
    const s = await seed({ ready });
    const incomeBefore = await income(s);
    const sheetBefore = await sheet(s);
    const equityBefore = await equity(s);
    const { recognitionId, journalEntryId } = await netRecognised(s);
    await s.reviewer.mutation(requestUndo, undoArgs(s, recognitionId));
    const counts = await ledgerCounts(s);
    const undone = await s.preparer.mutation(approveUndo, netApproveArgs(s, recognitionId));
    const after = await ledgerCounts(s);
    expect(after.journals - counts.journals).toBe(1);
    expect(after.lines - counts.lines).toBe(2);
    expect(await linesOf(s, undone.journalEntryId)).toEqual([["3100", 0, NET_RESULT, s.asOfDate], ["4191", NET_RESULT, 0, s.asOfDate]]);
    expect(await row(s, recognitionId)).toMatchObject({ status: "UNDONE", undoJournalEntryId: undone.journalEntryId });
    expect(await income(s)).toEqual(incomeBefore);
    expect(await sheet(s)).toEqual(sheetBefore);
    expect(await equity(s)).toBe(equityBefore);
    const original = await s.t.run((ctx) => ctx.db.get(journalEntryId));
    expect(original).toMatchObject({ status: "POSTED", accountingDate: s.asOfDate });
    const replay = await s.preparer.mutation(approveUndo, netApproveArgs(s, recognitionId));
    expect(replay).toEqual(undone);
    expect(await ledgerCounts(s)).toEqual(after);
}

test("the undo of a net-only recognition posts exactly the two-line mirror at the same date, restores both reports and a second approval posts nothing, on the fast and the slow report path", async () => {
  await undoPostsTheMirror(true);
  vi.useRealTimers();
  await undoPostsTheMirror(false);
});

test("a net-only approval is refused when the opening month is closed, and an opening void is refused after a net-only recognition", async () => {
  const closed = await seed();
  const { recognitionId } = await closed.preparer.mutation(requestRecognition, netRequestArgs(closed));
  await closed.t.run((ctx) => ctx.db.patch(closed.novemberPeriod._id, { status: "CLOSED" }));
  const counts = await ledgerCounts(closed);
  expect(await codeOf(closed.reviewer.mutation(approveRecognition, netApproveArgs(closed, recognitionId)))).toBe("PRE_SYSTEM_PERIOD");
  expect(await ledgerCounts(closed)).toEqual(counts);
  vi.useRealTimers();
  const s = await seed();
  await netRecognised(s);
  const before = await ledgerCounts(s);
  expect(await codeOf(s.preparer.mutation(api.openingBalanceMaintenance.requestVoid, { orgId: s.orgId, draftId: s.opening._id, reason: "Synthetic void" }))).toBe("OPENING_VOID_ACTIVITY");
  expect(await ledgerCounts(s)).toEqual(before);
});

test("a net-only request keeps the two-person rule, the support-session rule and the replay of an identical request", async () => {
  const s = await seed();
  const { recognitionId } = await s.preparer.mutation(requestRecognition, netRequestArgs(s));
  expect((await s.preparer.mutation(requestRecognition, netRequestArgs(s))).recognitionId).toBe(recognitionId);
  expect(await codeOf(s.preparer.mutation(requestRecognition, netRequestArgs(s, { netResultMinor: NET_RESULT + 1 })))).toBe("PRE_SYSTEM_PENDING");
  expect(await codeOf(s.preparer.mutation(approveRecognition, netApproveArgs(s, recognitionId)))).toBe("PRE_SYSTEM_SECOND_PERSON");
  await supportSession(s, s.reviewerId);
  expect(await codeOf(s.reviewer.mutation(approveRecognition, netApproveArgs(s, recognitionId)))).toBe("PRE_SYSTEM_AUTHORITY");
  expect((await row(s, recognitionId))?.status).toBe("PENDING");
  await s.owner.mutation(dismissRecognition, { orgId: s.orgId, recognitionId });
  expect((await row(s, recognitionId))?.status).toBe("DISMISSED");
});

test("the status shows a net-only row with its net result and no sales or cost, and a sales-and-cost row with no net result", async () => {
  const s = await seed();
  const net = await netRecognised(s);
  const asked = await s.preparer.query(recognitionStatus, { orgId: s.orgId });
  expect(asked.recognised).toHaveLength(1);
  expect(asked.recognised[0]).toMatchObject({ recognitionId: net.recognitionId, netResultMinor: NET_RESULT, salesMinor: null, costMinor: null });
  await s.t.run(async (ctx) => ctx.db.patch(net.recognitionId as Id<"openingPreSystemRecognitions">, { status: "DISMISSED" }));
  const salesCost = await recogniseOnce(s);
  const after = await s.preparer.query(recognitionStatus, { orgId: s.orgId });
  expect(after.recognised.find((view) => view.recognitionId === salesCost.recognitionId)).toMatchObject({ salesMinor: SALES, costMinor: COST, netResultMinor: null });
});

test("an organisation that predates 4191 gets only that account at the first net-only approval, and a new organisation already has it as a system revenue account", async () => {
  const older = await seed({ provisioned: false });
  const codes = async (s: Seed) => (await s.t.run((ctx) => ctx.db.query("chartOfAccounts").collect())).filter((account) => ["4190", "4191", "5190"].includes(account.code));
  expect(await codes(older)).toEqual([]);
  await netRecognised(older);
  const created = await codes(older);
  expect(created.map((account) => account.code)).toEqual(["4191"]);
  expect(created[0]).toMatchObject({ systemKey: "PRE_SYSTEM_NET_RESULT", type: "REVENUE", normalBalance: "CREDIT", allowManualPosting: false, active: true });
  vi.useRealTimers();
  const fresh = await seed({ provisioned: true });
  expect((await codes(fresh)).map((account) => account.code).sort()).toEqual(["4190", "4191", "5190"]);
});

test("a net-only request is refused when another account already uses 4191, and a sales-and-cost request is not", async () => {
  const s = await seed({ provisioned: false });
  await s.t.run((ctx) => ctx.db.insert("chartOfAccounts", { orgId: s.orgId, code: "4191", name: "Synthetic other use", nameAr: "استخدام آخر", type: "REVENUE",
    normalBalance: "CREDIT", isControlAccount: false, allowManualPosting: true, active: true, createdAt: 1, updatedAt: 1 }));
  const counts = await ledgerCounts(s);
  expect(await codeOf(s.preparer.mutation(requestRecognition, netRequestArgs(s)))).toBe("PRE_SYSTEM_CODE_CLASH");
  expect(await ledgerCounts(s)).toEqual(counts);
  const preview = await s.preparer.query(previewRecognition, { orgId: s.orgId });
  expect(preview).toMatchObject({ codeClash: false, netResultCodeClash: true });
  await s.preparer.mutation(requestRecognition, requestArgs(s));
});

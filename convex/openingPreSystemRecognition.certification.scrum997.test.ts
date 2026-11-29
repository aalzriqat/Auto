// @vitest-environment node
// SCRUM-997 certification rows. Each row calls the public doors through the generated `api` reference, which is what the
// SCRUM-795 door inventory and the SCRUM-486 matrix bind to. The money detail lives in the other SCRUM-997 test files.
import { afterEach, expect, test, vi } from "vitest";
import { convexTestWithComponents } from "../test-utils/convexTest";
import { seedPreSystem, COST, MARGIN, OPENING_EXPENSES, SALES } from "../test-utils/preSystemRecognitionFixture";
import { api } from "./_generated/api";
import schema from "./schema";

afterEach(() => { vi.useRealTimers(); });
async function seed() {
  await import("./accountingOutbox");
  return seedPreSystem(convexTestWithComponents(schema, import.meta.glob("./**/*.*s")), { ready: true });
}
const figures = (orgId: Awaited<ReturnType<typeof seed>>["orgId"]) => ({ orgId, salesMinor: SALES, costMinor: COST, reason: "Sales of 1-9 November, before the system started" });

test("recognises 8,000.000 of pre-system margin in the opening month through a request and a different approver", async () => {
  const s = await seed();
  const range = { orgId: s.orgId, fromDate: s.windowStart, toDate: Date.UTC(2026, 10, 30, 23, 59, 59, 999) };
  const { recognitionId } = await s.preparer.mutation(api.openingPreSystemRecognition.requestRecognition, figures(s.orgId));
  const result = await s.reviewer.mutation(api.openingPreSystemRecognition.approveRecognition, { orgId: s.orgId, recognitionId, expectedSalesMinor: SALES,
    expectedCostMinor: COST, expectedWindowStart: s.windowStart, expectedWindowEnd: s.windowEnd });
  expect(result.journalEntryId).toBeTruthy();
  expect(await s.reviewer.query(api.accountingReports.incomeStatement, range)).toMatchObject({ totalRevenue: SALES, totalCogs: COST, grossProfit: MARGIN, netIncome: MARGIN - OPENING_EXPENSES });
});

test("a pending recognition request can be dismissed and writes no journal", async () => {
  const s = await seed();
  const { recognitionId } = await s.preparer.mutation(api.openingPreSystemRecognition.requestRecognition, figures(s.orgId));
  await s.reviewer.mutation(api.openingPreSystemRecognition.dismissRecognition, { orgId: s.orgId, recognitionId });
  expect((await s.t.run((ctx) => ctx.db.get(recognitionId)))?.status).toBe("DISMISSED");
  const events = await s.t.run((ctx) => ctx.db.query("accountingEvents").collect());
  expect(events.filter((event) => event.eventType.startsWith("OPENING_PRE_SYSTEM"))).toHaveLength(0);
});

test("an approved recognition is undone by a different approver and the opening month returns to its figures before", async () => {
  const s = await seed();
  const range = { orgId: s.orgId, fromDate: s.windowStart, toDate: Date.UTC(2026, 10, 30, 23, 59, 59, 999) };
  const before = await s.reviewer.query(api.accountingReports.incomeStatement, range);
  const { recognitionId } = await s.preparer.mutation(api.openingPreSystemRecognition.requestRecognition, figures(s.orgId));
  const sent = { orgId: s.orgId, recognitionId, expectedSalesMinor: SALES, expectedCostMinor: COST, expectedWindowStart: s.windowStart, expectedWindowEnd: s.windowEnd };
  await s.reviewer.mutation(api.openingPreSystemRecognition.approveRecognition, sent);
  await s.reviewer.mutation(api.openingPreSystemUndo.requestUndo, { orgId: s.orgId, recognitionId, reason: "Recognised in error" });
  await s.preparer.mutation(api.openingPreSystemUndo.approveUndo, sent);
  expect(await s.reviewer.query(api.accountingReports.incomeStatement, range)).toEqual(before);
});

test("a pending undo request can be dismissed and writes no journal", async () => {
  const s = await seed();
  const { recognitionId } = await s.preparer.mutation(api.openingPreSystemRecognition.requestRecognition, figures(s.orgId));
  await s.reviewer.mutation(api.openingPreSystemRecognition.approveRecognition, { orgId: s.orgId, recognitionId, expectedSalesMinor: SALES,
    expectedCostMinor: COST, expectedWindowStart: s.windowStart, expectedWindowEnd: s.windowEnd });
  await s.reviewer.mutation(api.openingPreSystemUndo.requestUndo, { orgId: s.orgId, recognitionId, reason: "Recognised in error" });
  await s.preparer.mutation(api.openingPreSystemUndo.dismissUndo, { orgId: s.orgId, recognitionId });
  expect((await s.t.run((ctx) => ctx.db.get(recognitionId)))?.status).toBe("APPROVED");
  const events = await s.t.run((ctx) => ctx.db.query("accountingEvents").collect());
  expect(events.filter((event) => event.eventType === "OPENING_PRE_SYSTEM_RESULT_UNDONE")).toHaveLength(0);
});

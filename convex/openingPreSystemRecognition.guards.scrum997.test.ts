// @vitest-environment node
// SCRUM-997 PR A: the other doors that could undo or strand a recognition refuse it, coded.
import { afterEach, expect, test, vi } from "vitest";
import { convexTestWithComponents } from "../test-utils/convexTest";
import { codeOf, ledgerCounts, MARGIN, OPENING_EXPENSES, recogniseOnce, requestArgs, requestRecognition, seedPreSystem } from "../test-utils/preSystemRecognitionFixture";
import { api, internal } from "./_generated/api";
import schema from "./schema";

afterEach(() => { vi.useRealTimers(); });
async function seed() {
  await import("./accountingOutbox");
  return seedPreSystem(convexTestWithComponents(schema, import.meta.glob("./**/*.*s")));
}

test("the generic reversal refuses a posted recognition and changes nothing", async () => {
  const s = await seed();
  const { eventId } = await recogniseOnce(s);
  const counts = await ledgerCounts(s);
  const reversal = { orgId: s.orgId, originalEventId: eventId, reversalDate: s.asOfDate, reason: "Synthetic generic reversal", idempotencyKey: "s997-generic-reverse" };
  expect(await codeOf(s.preparer.mutation(internal.accountingLedger.reverse, reversal))).toBe("PRE_SYSTEM_NOT_REVERSIBLE");
  expect(await ledgerCounts(s)).toEqual(counts);
  const income = await s.reviewer.query(api.accountingReports.incomeStatement, { orgId: s.orgId, fromDate: s.windowStart, toDate: s.windowEnd });
  expect(income.netIncome).toBe(MARGIN - OPENING_EXPENSES);
});

test("an opening void is refused while a recognition is pending, and is not refused without one", async () => {
  const control = await seed();
  await control.preparer.mutation(api.openingBalanceMaintenance.requestVoid, { orgId: control.orgId, draftId: control.opening._id, reason: "Synthetic control void" });
  vi.useRealTimers();
  const s = await seed();
  await s.preparer.mutation(requestRecognition, requestArgs(s));
  expect(await codeOf(s.preparer.mutation(api.openingBalanceMaintenance.requestVoid, { orgId: s.orgId, draftId: s.opening._id, reason: "Synthetic void" })))
    .toBe("OPENING_VOID_CONFLICT");
});

test("an opening void is refused for good once a recognition is posted", async () => {
  const s = await seed();
  await recogniseOnce(s);
  expect(await codeOf(s.preparer.mutation(api.openingBalanceMaintenance.requestVoid, { orgId: s.orgId, draftId: s.opening._id, reason: "Synthetic void" })))
    .toBe("OPENING_VOID_ACTIVITY");
});

// @vitest-environment node
// SCRUM-1054: the other doors that could undo, reshape or strand a correction refuse it, coded; and the schedule is only
// believed while the correction, the journal and the schedule all agree.
import { afterEach, expect, test, vi } from "vitest";
import { convexTestWithComponents } from "../test-utils/convexTest";
import {
  codeOf, correctOnce, FIRST_ITEM, ledgerCounts, requestArgs, requestCorrection, seedExpenseToPrepaid,
} from "../test-utils/openingExpensePrepaidFixture";
import { api, internal } from "./_generated/api";
import schema from "./schema";

afterEach(() => { vi.useRealTimers(); });
async function seed() {
  await import("./accountingOutbox");
  return seedExpenseToPrepaid(convexTestWithComponents(schema, import.meta.glob("./**/*.*s")));
}
type S = Awaited<ReturnType<typeof seed>>;

test("the generic reversal refuses a posted correction and changes nothing", async () => {
  const s = await seed();
  const { eventId } = await correctOnce(s);
  const counts = await ledgerCounts(s);
  const reversal = { orgId: s.orgId, originalEventId: eventId, reversalDate: s.asOfDate, reason: "Synthetic generic reversal", idempotencyKey: "s1054-generic-reverse" };
  expect(await codeOf(s.preparer.mutation(internal.accountingLedger.reverse, reversal))).toBe("EXP_PREPAID_NOT_REVERSIBLE");
  expect(await ledgerCounts(s)).toEqual(counts);
});

test("the opening-advance reclassification (SCRUM-961) refuses a schedule that came from a correction", async () => {
  const s = await seed();
  const { scheduleId } = await correctOnce(s);
  const preview = await s.owner.query(api.openingPrepaidReclassification.previewPrepaidReclassification, { orgId: s.orgId, scheduleId, totalMinor: 1_000 });
  expect(preview).toEqual({ ok: false, code: "PREPAID_RECLASS_INELIGIBLE" });
  const status = await s.owner.query(api.openingPrepaidReclassification.prepaidReclassificationStatus, { orgId: s.orgId, scheduleId });
  expect(status).toMatchObject({ eligible: false, blockedReason: "PREPAID_RECLASS_INELIGIBLE" });
});

test("schedule correction (term change, refund, write-off) refuses a schedule that came from a correction", async () => {
  const s = await seed();
  const { scheduleId } = await correctOnce(s);
  const counts = await ledgerCounts(s);
  for (const change of [{ newTermMonths: 3 }, { writeOffMinor: 1_000 }, { refundMinor: 1_000, refundPaymentMethod: "CASH" as const }]) {
    await expect(s.reviewer.mutation(api.prepaidExpenses.correctSchedule, { orgId: s.orgId, scheduleId, reason: "Synthetic correction", idempotencyKey: `s1054-correct-${Object.keys(change)[0]}`, ...change }))
      .rejects.toThrow(/Opening prepaid corrections require a separate finance review/);
  }
  expect(await ledgerCounts(s)).toEqual(counts);
});

test("an opening void is refused while a correction is pending, and is not refused without one", async () => {
  const control = await seed();
  await control.preparer.mutation(api.openingBalanceMaintenance.requestVoid, { orgId: control.orgId, draftId: control.opening._id, reason: "Synthetic control void" });
  vi.useRealTimers();
  const s = await seed();
  await s.preparer.mutation(requestCorrection, requestArgs(s));
  expect(await codeOf(s.preparer.mutation(api.openingBalanceMaintenance.requestVoid, { orgId: s.orgId, draftId: s.opening._id, reason: "Synthetic void" })))
    .toBe("OPENING_VOID_CONFLICT");
});

test("an opening void is refused for good once a correction is posted", async () => {
  const s = await seed();
  await correctOnce(s);
  expect(await codeOf(s.preparer.mutation(api.openingBalanceMaintenance.requestVoid, { orgId: s.orgId, draftId: s.opening._id, reason: "Synthetic void" })))
    .toBe("OPENING_VOID_ACTIVITY");
});

const sourceOf = async (s: S) => (await s.reviewer.query(api.prepaidExpenses.listSchedules, { orgId: s.orgId }))[0]?.sourceKind;

test.each<[string, (s: S, ids: { correctionId: string; scheduleId: string; journalEntryId: string; eventId: string }) => Promise<void>]>([
  ["the correction is not approved", (s, ids) => s.t.run((ctx) => ctx.db.patch(ids.correctionId as never, { status: "PENDING" }))],
  ["the correction forgets its schedule", (s, ids) => s.t.run((ctx) => ctx.db.patch(ids.correctionId as never, { scheduleId: undefined }))],
  ["the schedule forgets its correction", (s, ids) => s.t.run((ctx) => ctx.db.patch(ids.scheduleId as never, { correctionId: undefined }))],
  ["the schedule's total differs from the correction's amount", (s, ids) => s.t.run((ctx) => ctx.db.patch(ids.scheduleId as never, { totalMinor: FIRST_ITEM - 1 }))],
  ["the schedule's term differs", (s, ids) => s.t.run((ctx) => ctx.db.patch(ids.scheduleId as never, { termMonths: 5 }))],
  ["the schedule's start month differs", (s, ids) => s.t.run((ctx) => ctx.db.patch(ids.scheduleId as never, { startYearMonth: "2026-12" }))],
  ["the schedule's expense key differs", (s, ids) => s.t.run((ctx) => ctx.db.patch(ids.scheduleId as never, { expenseSystemKey: "RENT_EXPENSE" }))],
  ["the schedule's row key is not the correction's", (s, ids) => s.t.run((ctx) => ctx.db.patch(ids.scheduleId as never, { openingRowKey: "correction:other" }))],
  ["the correction's journal is reversed", (s, ids) => s.t.run((ctx) => ctx.db.patch(ids.journalEntryId as never, { status: "REVERSED" }))],
  ["the correction's event is not posted", (s, ids) => s.t.run((ctx) => ctx.db.patch(ids.eventId as never, { status: "FAILED" }))],
  ["the correction's journal lost its prepaid debit", async (s, ids) => {
    await s.t.run(async (ctx) => {
      const lines = await ctx.db.query("journalLines").withIndex("by_journal_entry", (q) => q.eq("journalEntryId", ids.journalEntryId as never)).collect();
      for (const line of lines) await ctx.db.patch(line._id, { debitMinor: 0, creditMinor: line.debitMinor + line.creditMinor });
    });
  }],
  ["a second approved correction also points at the schedule", async (s, ids) => {
    await s.t.run((ctx) => ctx.db.insert("openingExpensePrepaidCorrections", { orgId: s.orgId, openingDraftId: s.opening._id, status: "APPROVED", title: "Twin",
      amountMinor: FIRST_ITEM, currency: "JOD", expenseSystemKey: "GENERAL_EXPENSE", termMonths: 6, startYearMonth: "2026-11", openingDate: s.asOfDate,
      requestedBy: s.preparerId, requestedAt: Date.now(), scheduleId: ids.scheduleId as never }));
  }],
  ["the correction belongs to another organisation", (s, ids) => s.t.run((ctx) => ctx.db.patch(ids.correctionId as never, { orgId: s.otherOrgId }))],
])("the schedule source is unavailable when %s, and the readers say so instead of guessing", async (_label, tamper) => {
  const s = await seed();
  const ids = await correctOnce(s);
  expect(await sourceOf(s)).toBe("OPENING");
  await tamper(s, ids);
  expect(await sourceOf(s)).toBe("UNAVAILABLE");
  expect(await codeOf(s.reviewer.query(api.accountingPeriods.closeChecklist, { orgId: s.orgId, periodId: s.novemberPeriod._id }))).toBeDefined();
});

test("recognition waits for the correction's journal date and stops when the source cannot be verified", async () => {
  const s = await seed();
  const { scheduleId, correctionId } = await correctOnce(s);
  await s.t.run((ctx) => ctx.db.patch(correctionId as never, { status: "PENDING" }));
  const result = await s.t.mutation(internal.prepaidExpenses.catchUpScheduleMutation, {
    orgId: s.orgId, scheduleId, throughYearMonth: "2026-11", now: Date.now(), systemActorId: s.ownerId });
  expect(result).toMatchObject({ monthsPosted: 0, stoppedReason: "source_unavailable" });
});

// @vitest-environment node
// SCRUM-1054: mutation-driven completion. Each case here exists because a deliberate break of one check in the door, the
// basis, the engine hook or the source resolver was not caught by the first round of tests.
import { afterEach, expect, test, vi } from "vitest";
import { convexTestWithComponents } from "../test-utils/convexTest";
import {
  approveArgs, approveCorrection, codeOf, correctionStatus, correctOnce, dismissCorrection, FIRST_ITEM, GENERAL_DEBIT, ledgerCounts, previewCorrection,
  RENT_DEBIT, requestArgs, requestCorrection, seedExpenseToPrepaid, type Seed,
} from "../test-utils/openingExpensePrepaidFixture";
import type { Id } from "./_generated/dataModel";
import {
  EXPENSE_PREPAID_EVENT, EXPENSE_PREPAID_SOURCE, EXPENSE_PREPAID_VERSION, expensePrepaidKey, ruleOpeningExpenseMovedToPrepaid,
} from "./accounting/openingExpenseCorrection";
import { postAccountingEvent } from "./accounting/postingEngine";
import schema from "./schema";
import { resolvePrepaidScheduleSource } from "./utils/openingPrepaidBasis";

afterEach(() => { vi.useRealTimers(); });
async function seed(options: Parameters<typeof seedExpenseToPrepaid>[1] = {}) {
  await import("./accountingOutbox");
  return seedExpenseToPrepaid(convexTestWithComponents(schema, import.meta.glob("./**/*.*s")), options);
}
type Ids = { correctionId: string; scheduleId: Id<"prepaidExpenseSchedules">; journalEntryId: Id<"journalEntries">; eventId: Id<"accountingEvents"> };
const patch = (s: Seed, id: string, fields: Record<string, unknown>) => s.t.run((ctx) => ctx.db.patch(id as never, fields as never));
const resolve = (s: Seed, scheduleId: Id<"prepaidExpenseSchedules">) => s.t.run((ctx) => resolvePrepaidScheduleSource(ctx, s.orgId, scheduleId));
const UNVERIFIED = /could not be verified/;
const DAY = 86_400_000;

async function anotherDraft(s: Seed, status: "VOIDED" | "POSTED" = "VOIDED") {
  return s.t.run(async (ctx) => {
    const { _id, _creationTime, ...copy } = s.opening;
    void _id; void _creationTime;
    return ctx.db.insert("openingBalanceDrafts", { ...copy, status });
  });
}
async function makeFree(s: Seed) {
  await s.t.run(async (ctx) => {
    const subscription = (await ctx.db.query("subscriptions").collect()).find((row) => row.orgId === s.orgId);
    if (subscription) await ctx.db.patch(subscription._id, { plan: "free" });
  });
}
const previewOf = (s: Seed, overrides: Record<string, unknown> = {}) =>
  s.owner.query(previewCorrection, { orgId: s.orgId, amountMinor: FIRST_ITEM, expenseSystemKey: "GENERAL_EXPENSE", termMonths: 6, ...overrides });

// ---- the source resolver --------------------------------------------------------------------------------------------

test("the resolver gives the correction journal's date as the basis of an untouched correction schedule (control)", async () => {
  const s = await seed();
  const { scheduleId, correctionId } = await correctOnce(s);
  expect(await resolve(s, scheduleId)).toEqual({ kind: "OPENING", draftId: s.opening._id, rowKey: `correction:${correctionId}`,
    title: "Annual insurance paid in October", basisDate: s.asOfDate, taxMinor: 0 });
});

test.each<[string, (s: Seed, ids: Ids) => Promise<unknown>]>([
  ["the schedule has recognised more than its total", (s, ids) => patch(s, ids.scheduleId, { recognizedMinor: FIRST_ITEM + 1 })],
  ["an opening allocation row also claims the schedule", (s, ids) => s.t.run((ctx) => ctx.db.patch(s.opening._id, {
    allocationResults: [{ kind: "PREPAID_EXPENSE", rowKey: "other", scheduleId: ids.scheduleId }] }))],
  ["the schedule's marker names another correction", async (s, ids) => {
    const other = await s.t.run((ctx) => ctx.db.insert("openingExpensePrepaidCorrections", { orgId: s.orgId, openingDraftId: s.opening._id, status: "DISMISSED",
      title: "Other", amountMinor: 1_000, currency: "JOD", expenseSystemKey: "RENT_EXPENSE", termMonths: 3, startYearMonth: "2026-11", openingDate: s.asOfDate,
      requestedBy: s.preparerId, requestedAt: Date.now() }));
    await patch(s, ids.scheduleId, { correctionId: other });
  }],
  ["the correction forgets its event", (s, ids) => patch(s, ids.correctionId, { eventId: undefined })],
  ["the correction forgets its journal", (s, ids) => patch(s, ids.correctionId, { journalEntryId: undefined })],
  ["the correction's title differs from the schedule's", (s, ids) => patch(s, ids.correctionId, { title: "Another title" })],
  ["the correction's currency differs from the schedule's", (s, ids) => patch(s, ids.correctionId, { currency: "USD" })],
  ["the correction names another opening draft", async (s, ids) => patch(s, ids.correctionId, { openingDraftId: await anotherDraft(s) })],
  ["the schedule names another posted opening draft than the correction", async (s, ids) => patch(s, ids.scheduleId, { openingBalanceDraftId: await anotherDraft(s, "POSTED") })],
  ["the schedule's opening date differs from the correction's", (s, ids) => patch(s, ids.scheduleId, { openingBalanceDate: s.asOfDate + DAY })],
  ["the correction's opening date differs from the opening draft's", (s, ids) => patch(s, ids.correctionId, { openingDate: s.asOfDate + DAY })],
  ["the opening draft is no longer posted", (s) => patch(s, String(s.opening._id), { status: "VOIDED" })],
  ["the opening draft belongs to another organisation", (s) => patch(s, String(s.opening._id), { orgId: s.otherOrgId })],
  ["the opening draft's date differs from the correction's", (s) => patch(s, String(s.opening._id), { asOfDate: s.asOfDate + DAY })],
  ["the event belongs to another organisation", (s, ids) => patch(s, ids.eventId, { orgId: s.otherOrgId })],
  ["the event is another type", (s, ids) => patch(s, ids.eventId, { eventType: "EXPENSE_POSTED" })],
  ["the event is from another source table", (s, ids) => patch(s, ids.eventId, { sourceType: "expenses" })],
  ["the event is from another source row", (s, ids) => patch(s, ids.eventId, { sourceId: "x" })],
  ["the event is another version", (s, ids) => patch(s, ids.eventId, { eventVersion: 2 })],
  ["the event holds another idempotency key", (s, ids) => patch(s, ids.eventId, { idempotencyKey: "x" })],
  ["the event points at another journal", (s) => patch(s, String(s.opening._id), {}).then(() => s.t.run(async (ctx) => {
    const opening = await ctx.db.get(s.opening._id);
    const events = await ctx.db.query("accountingEvents").collect();
    const own = events.find((row) => row.eventType === EXPENSE_PREPAID_EVENT);
    if (own && opening?.journalEntryId) await ctx.db.patch(own._id, { journalEntryId: opening.journalEntryId });
  }))],
  ["the event's stored payload is not a correction payload", (s, ids) => patch(s, ids.eventId, { payload: { nothing: true } })],
  ["the event's stored payload names another amount", async (s, ids) => {
    const event = await s.t.run((ctx) => ctx.db.get(ids.eventId));
    await patch(s, ids.eventId, { payload: { ...(event?.payload as Record<string, unknown>), amountMinor: FIRST_ITEM + 1 } });
  }],
  ["the journal belongs to another organisation", (s, ids) => patch(s, ids.journalEntryId, { orgId: s.otherOrgId })],
  ["the journal is reversed", (s, ids) => patch(s, ids.journalEntryId, { reversedByJournalEntryId: ids.journalEntryId })],
  ["the journal is another category", (s, ids) => patch(s, ids.journalEntryId, { category: "OPENING_BALANCE" })],
  ["the journal is from another source table", (s, ids) => patch(s, ids.journalEntryId, { sourceType: "expenses" })],
  ["the journal is from another source row", (s, ids) => patch(s, ids.journalEntryId, { sourceId: "x" })],
  ["the journal is not the event's", (s, ids) => patch(s, ids.journalEntryId, { accountingEventId: undefined })],
  ["the journal's date differs", (s, ids) => patch(s, ids.journalEntryId, { accountingDate: s.asOfDate + DAY })],
  ["the journal's currency differs", (s, ids) => patch(s, ids.journalEntryId, { currency: "USD" })],
  ["the Prepaid Expenses account is no longer active", (s) => patch(s, s.account("PREPAID_EXPENSES"), { active: false })],
  ["the expense account is no longer active", (s) => patch(s, s.account("GENERAL_EXPENSE"), { active: false })],
  ["the expense account was replaced by a newer active one", async (s) => {
    await patch(s, s.account("GENERAL_EXPENSE"), { active: false });
    await s.t.run(async (ctx) => {
      const { _id, _creationTime, ...copy } = (await ctx.db.get(s.account("GENERAL_EXPENSE")))!;
      void _id; void _creationTime;
      await ctx.db.insert("chartOfAccounts", { ...copy, active: true, code: "6399" });
    });
  }],
  ["the journal has a third line", (s, ids) => s.t.run(async (ctx) => {
    const lines = await ctx.db.query("journalLines").withIndex("by_journal_entry", (q) => q.eq("journalEntryId", ids.journalEntryId)).collect();
    const { _id, _creationTime, ...copy } = lines[0];
    void _id; void _creationTime;
    await ctx.db.insert("journalLines", { ...copy, debitMinor: 0, creditMinor: 0 });
  })],
  ["a line of the journal belongs to another organisation", (s, ids) => s.t.run(async (ctx) => {
    const [line] = await ctx.db.query("journalLines").withIndex("by_journal_entry", (q) => q.eq("journalEntryId", ids.journalEntryId)).collect();
    await ctx.db.patch(line._id, { orgId: s.otherOrgId });
  })],
  ["a line of the journal has another date", (s, ids) => s.t.run(async (ctx) => {
    const [line] = await ctx.db.query("journalLines").withIndex("by_journal_entry", (q) => q.eq("journalEntryId", ids.journalEntryId)).collect();
    await ctx.db.patch(line._id, { accountingDate: s.asOfDate + DAY });
  })],
  ["the expense line no longer credits the whole amount", (s, ids) => s.t.run(async (ctx) => {
    const lines = await ctx.db.query("journalLines").withIndex("by_journal_entry", (q) => q.eq("journalEntryId", ids.journalEntryId)).collect();
    const credit = lines.find((line) => line.creditMinor > 0);
    if (credit) await ctx.db.patch(credit._id, { creditMinor: credit.creditMinor + 1 });
  })],
])("the resolver says the schedule source is unavailable when %s", async (_label, tamper) => {
  const s = await seed();
  const ids = await correctOnce(s);
  expect((await resolve(s, ids.scheduleId)).kind).toBe("OPENING");
  await tamper(s, ids);
  expect((await resolve(s, ids.scheduleId)).kind).toBe("UNAVAILABLE");
});

test("a second active account for the same system key does not change which one the correction is proven against", async () => {
  const s = await seed();
  const { scheduleId } = await correctOnce(s);
  await s.t.run(async (ctx) => {
    const { _id, _creationTime, ...copy } = (await ctx.db.get(s.account("GENERAL_EXPENSE")))!;
    void _id; void _creationTime;
    await ctx.db.insert("chartOfAccounts", { ...copy, code: "6398" });
  });
  expect((await resolve(s, scheduleId)).kind).toBe("OPENING");
});

// ---- the basis, through the preview ---------------------------------------------------------------------------------

test("an expense account outside the allow-list, or that is not an expense account, is refused with the key code", async () => {
  const s = await seed();
  expect((await previewOf(s, { expenseSystemKey: "DEPRECIATION_EXPENSE" })).blockedReason).toBe("EXP_PREPAID_KEY");
  expect((await previewOf(s)).blockedReason).toBeNull();
  await patch(s, s.account("GENERAL_EXPENSE"), { type: "ASSET" });
  expect((await previewOf(s)).blockedReason).toBe("EXP_PREPAID_KEY");
});

test("what was moved from one expense account does not reduce the room of another", async () => {
  const s = await seed();
  await correctOnce(s);
  expect(await previewOf(s, { expenseSystemKey: "RENT_EXPENSE", amountMinor: 1_000 })).toMatchObject({
    available: true, approvedMinor: 0, openingDebitMinor: RENT_DEBIT, remainingCeilingMinor: RENT_DEBIT });
  expect(await previewOf(s, { amountMinor: 1_000 })).toMatchObject({ approvedMinor: FIRST_ITEM, remainingCeilingMinor: GENERAL_DEBIT - FIRST_ITEM });
});

test("the room never goes below zero, even when more was recorded as moved than the opening debited", async () => {
  const s = await seed();
  await s.t.run((ctx) => ctx.db.insert("openingExpensePrepaidCorrections", { orgId: s.orgId, openingDraftId: s.opening._id, status: "APPROVED", title: "Excess",
    amountMinor: GENERAL_DEBIT + 5_000, currency: "JOD", expenseSystemKey: "GENERAL_EXPENSE", termMonths: 6, startYearMonth: "2026-11", openingDate: s.asOfDate,
    requestedBy: s.preparerId, requestedAt: Date.now() }));
  expect(await previewOf(s)).toMatchObject({ available: false, blockedReason: "EXP_PREPAID_CEILING", remainingCeilingMinor: 0 });
});

test("the ceiling is the opening's debit net of what the opening credited the same account", async () => {
  const s = await seed({ generalCredit: 1_000 });
  expect(await previewOf(s, { amountMinor: 1_000 })).toMatchObject({ openingDebitMinor: GENERAL_DEBIT, remainingCeilingMinor: GENERAL_DEBIT });
  expect((await previewOf(s, { amountMinor: GENERAL_DEBIT + 1 })).blockedReason).toBe("EXP_PREPAID_CEILING");
});

test.each<[string, (s: Seed) => Promise<unknown>]>([
  ["the opening draft is not posted", (s) => patch(s, String(s.opening._id), { status: "VOIDED" })],
  ["the opening journal is reversed", async (s) => patch(s, String(s.opening.journalEntryId), { reversedByJournalEntryId: s.opening.journalEntryId })],
  ["a line of the opening journal no longer matches the opening", (s) => s.t.run(async (ctx) => {
    const lines = await ctx.db.query("journalLines").withIndex("by_journal_entry", (q) => q.eq("journalEntryId", s.opening.journalEntryId!)).collect();
    await ctx.db.patch(lines[0]._id, { debitMinor: lines[0].debitMinor + 1 });
  })],
  ["the opening has no currency", (s) => patch(s, String(s.opening._id), { currency: undefined })],
])("the preview says there is no current opening when %s", async (_label, tamper) => {
  const s = await seed();
  expect((await previewOf(s)).blockedReason).toBeNull();
  await tamper(s);
  expect((await previewOf(s)).blockedReason).toBe("EXP_PREPAID_NO_OPENING");
});

test("a read that comes back full is unavailable, never a guess", async () => {
  const s = await seed();
  await s.t.run(async (ctx) => {
    for (let index = 0; index < 500; index++) {
      await ctx.db.insert("openingExpensePrepaidCorrections", { orgId: s.orgId, openingDraftId: s.opening._id, status: "APPROVED", title: `Filler ${index}`,
        amountMinor: 1, currency: "JOD", expenseSystemKey: "RENT_EXPENSE", termMonths: 1, startYearMonth: "2026-11", openingDate: s.asOfDate,
        requestedBy: s.preparerId, requestedAt: Date.now() });
    }
  });
  expect((await previewOf(s)).blockedReason).toBe("EXP_PREPAID_UNAVAILABLE");
});

test("the period that must be open is the one that holds the opening's date, not today's", async () => {
  const s = await seed();
  await patch(s, String(s.novemberPeriod._id), { startDate: Date.UTC(2026, 10, 15) });
  expect((await previewOf(s)).blockedReason).toBe("EXP_PREPAID_PERIOD");
});

test("a blocked preview shows no journal and no months, and the request is trimmed and compared on every figure", async () => {
  const s = await seed();
  expect(await previewOf(s, { amountMinor: GENERAL_DEBIT + 1 })).toMatchObject({ journalLines: [], monthlyAmountsMinor: [] });
  await s.preparer.mutation(requestCorrection, requestArgs(s, { title: "  Annual insurance paid in October  " }));
  expect((await s.viewer.query(correctionStatus, { orgId: s.orgId })).pending?.title).toBe("Annual insurance paid in October");
  const attempts = [{ title: "Another title" }, { expenseSystemKey: "RENT_EXPENSE" }, { termMonths: 5 }];
  for (const change of attempts) {
    expect(await codeOf(s.preparer.mutation(requestCorrection, requestArgs(s, change)))).toBe("EXP_PREPAID_PENDING");
  }
  expect((await ledgerCounts(s)).rows).toBe(1);
});

test("a repeated request is not a replay when the pending row names another opening", async () => {
  const s = await seed();
  const { correctionId } = await s.preparer.mutation(requestCorrection, requestArgs(s));
  await patch(s, correctionId, { openingDraftId: await anotherDraft(s) });
  expect(await codeOf(s.preparer.mutation(requestCorrection, requestArgs(s)))).toBe("EXP_PREPAID_PENDING");
});

// ---- the door -------------------------------------------------------------------------------------------------------

test("dismiss, approve, the preview and the status all need the accounting feature", async () => {
  const s = await seed();
  const { correctionId } = await s.preparer.mutation(requestCorrection, requestArgs(s));
  await makeFree(s);
  const counts = await ledgerCounts(s);
  expect(await codeOf(s.reviewer.mutation(approveCorrection, approveArgs(s, correctionId)))).toContain("Upgrade required");
  expect(await codeOf(s.reviewer.mutation(dismissCorrection, { orgId: s.orgId, correctionId }))).toContain("Upgrade required");
  expect(await codeOf(s.viewer.query(previewCorrection, { orgId: s.orgId, amountMinor: FIRST_ITEM, expenseSystemKey: "GENERAL_EXPENSE", termMonths: 6 }))).toContain("Upgrade required");
  expect(await codeOf(s.viewer.query(correctionStatus, { orgId: s.orgId }))).toContain("Upgrade required");
  expect(await ledgerCounts(s)).toEqual(counts);
});

test("dismissing writes an audit row naming the dismisser", async () => {
  const s = await seed();
  const { correctionId } = await s.preparer.mutation(requestCorrection, requestArgs(s));
  await s.reviewer.mutation(dismissCorrection, { orgId: s.orgId, correctionId });
  const audit = await s.t.run((ctx) => ctx.db.query("financialAuditLog").collect());
  expect(audit.filter((row) => row.resourceId === correctionId).map((row) => [row.actionType, row.actorId]))
    .toEqual(expect.arrayContaining([["DISMISS_OPENING_EXPENSE_PREPAID", s.reviewerId]]));
});

test("approval refuses a request that names another opening draft, with its own code", async () => {
  const s = await seed();
  const { correctionId } = await s.preparer.mutation(requestCorrection, requestArgs(s));
  await patch(s, correctionId, { openingDraftId: await anotherDraft(s) });
  const counts = await ledgerCounts(s);
  expect(await codeOf(s.reviewer.mutation(approveCorrection, approveArgs(s, correctionId)))).toBe("EXP_PREPAID_FIGURES_CHANGED");
  expect(await ledgerCounts(s)).toEqual(counts);
});

test("an event that already exists under the correction's key is never taken as this approval's posting", async () => {
  const s = await seed();
  const first = await correctOnce(s);
  const schedulesBefore = (await ledgerCounts(s)).schedules;
  // A correction row that went back to PENDING while its event and journal stay posted: the engine reports alreadyPosted.
  await patch(s, first.correctionId, { status: "PENDING", decidedBy: undefined, decidedAt: undefined });
  const counts = await ledgerCounts(s);
  expect(await codeOf(s.owner.mutation(approveCorrection, approveArgs(s, first.correctionId)))).toContain("The correction was not posted.");
  expect(await ledgerCounts(s)).toEqual(counts);
  expect(counts.schedules).toBe(schedulesBefore);
  expect((await s.t.run((ctx) => ctx.db.get(first.correctionId as Id<"openingExpensePrepaidCorrections">)))?.status).toBe("PENDING");
});
test("a second approval after the organisation's purge began is refused, not answered from the stored result", async () => {
  const s = await seed();
  const { correctionId } = await correctOnce(s);
  const counts = await ledgerCounts(s);
  await s.t.run((ctx) => ctx.db.patch(s.orgId, { destructivePurgeStartedAt: Date.now() }));
  expect(await codeOf(s.owner.mutation(approveCorrection, approveArgs(s, correctionId)))).toBe("ORG_PURGE_HISTORY");
  expect(await ledgerCounts(s)).toEqual(counts);
});
// ---- the engine hook and the rule -----------------------------------------------------------------------------------

function command(s: Seed, correctionId: string, overrides: Record<string, unknown> = {}, payloadOverrides: Record<string, unknown> = {}) {
  return { orgId: s.orgId, eventType: EXPENSE_PREPAID_EVENT, sourceType: EXPENSE_PREPAID_SOURCE, sourceId: correctionId, eventVersion: EXPENSE_PREPAID_VERSION,
    accountingDate: s.asOfDate, occurredAt: Date.now(), currency: "JOD", actorId: s.reviewerId, idempotencyKey: expensePrepaidKey(correctionId),
    payload: { correctionId, openingDraftId: String(s.opening._id), amountMinor: FIRST_ITEM, expenseSystemKey: "GENERAL_EXPENSE", ...payloadOverrides }, ...overrides };
}

test.each<[string, (s: Seed, id: string) => Promise<{ overrides?: Record<string, unknown>; payload?: Record<string, unknown> }>]>([
  ["the stored row is gone", async (s, id) => { await s.t.run((ctx) => ctx.db.delete(id as Id<"openingExpensePrepaidCorrections">)); return {}; }],
  ["the row and the command both name a draft that is not the current opening", async (s, id) => {
    const other = await anotherDraft(s);
    await patch(s, id, { openingDraftId: other });
    return { payload: { openingDraftId: String(other) } };
  }],
  ["the Prepaid Expenses account is not active", async (s) => { await patch(s, s.account("PREPAID_EXPENSES"), { active: false }); return {}; }],
  ["the row and the command both carry a currency that is not the opening's", async (s, id) => {
    await patch(s, id, { currency: "USD" });
    return { overrides: { currency: "USD" } };
  }],
])("the engine refuses the correction when %s", async (_label, tamper) => {
  const s = await seed();
  const { correctionId } = await s.preparer.mutation(requestCorrection, requestArgs(s));
  const changes = await tamper(s, correctionId);
  const counts = await ledgerCounts(s);
  await expect(s.t.run((ctx) => postAccountingEvent(ctx, command(s, correctionId, changes.overrides, changes.payload)))).rejects.toThrow(UNVERIFIED);
  expect(await ledgerCounts(s)).toEqual(counts);
});

test("the posting rule itself refuses an expense account that cannot be spread over months", () => {
  const payload = { correctionId: "c", openingDraftId: "d", amountMinor: 100, expenseSystemKey: "GENERAL_EXPENSE" };
  expect(ruleOpeningExpenseMovedToPrepaid(payload).lines).toHaveLength(2);
  for (const expenseSystemKey of ["CASH_ON_HAND", "DEPRECIATION_EXPENSE", "PREPAID_EXPENSES"]) {
    expect(() => ruleOpeningExpenseMovedToPrepaid({ ...payload, expenseSystemKey })).toThrow(UNVERIFIED);
  }
});

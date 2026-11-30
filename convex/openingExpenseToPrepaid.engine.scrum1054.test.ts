// @vitest-environment node
// SCRUM-1054: the posting engine refuses a correction command that does not match the stored request and the opening,
// whoever sends it; the ceiling comes from the opening's own lines, not from later ledger activity; and approval
// re-checks what the request checked.
import { afterEach, expect, test, vi } from "vitest";
import { convexTestWithComponents } from "../test-utils/convexTest";
import {
  approveArgs, approveCorrection, codeOf, FIRST_ITEM, GENERAL_DEBIT, ledgerCounts, previewCorrection, requestArgs, requestCorrection, seedExpenseToPrepaid,
  type Seed, type SeedOptions,
} from "../test-utils/openingExpensePrepaidFixture";
import { api } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { EXPENSE_PREPAID_EVENT, EXPENSE_PREPAID_SOURCE, EXPENSE_PREPAID_VERSION, expensePrepaidKey } from "./accounting/openingExpenseCorrection";
import { postAccountingEvent } from "./accounting/postingEngine";
import schema from "./schema";

afterEach(() => { vi.useRealTimers(); });
async function seed(options: SeedOptions = {}) {
  await import("./accountingOutbox");
  return seedExpenseToPrepaid(convexTestWithComponents(schema, import.meta.glob("./**/*.*s")), options);
}

function command(s: Seed, correctionId: string, overrides: Record<string, unknown> = {}) {
  return { orgId: s.orgId, eventType: EXPENSE_PREPAID_EVENT, sourceType: EXPENSE_PREPAID_SOURCE, sourceId: correctionId, eventVersion: EXPENSE_PREPAID_VERSION,
    accountingDate: s.asOfDate, occurredAt: Date.now(), currency: "JOD", actorId: s.reviewerId, idempotencyKey: expensePrepaidKey(correctionId),
    payload: { correctionId, openingDraftId: String(s.opening._id), amountMinor: FIRST_ITEM, expenseSystemKey: "GENERAL_EXPENSE" }, ...overrides };
}
const UNVERIFIED = /could not be verified/;
const rowId = (id: string) => id as Id<"openingExpensePrepaidCorrections">;

test("the engine posts a command that matches the stored request exactly (control)", async () => {
  const s = await seed();
  const { correctionId } = await s.preparer.mutation(requestCorrection, requestArgs(s));
  const posted = await s.t.run((ctx) => postAccountingEvent(ctx, command(s, correctionId)));
  expect(posted.journalEntryId).not.toBeNull();
});

test("the engine refuses a command that does not match the stored request, whoever sends it", async () => {
  const s = await seed();
  const { correctionId } = await s.preparer.mutation(requestCorrection, requestArgs(s));
  const payload = { correctionId, openingDraftId: String(s.opening._id), amountMinor: FIRST_ITEM, expenseSystemKey: "GENERAL_EXPENSE" };
  const mismatches: Array<[string, Record<string, unknown>]> = [
    ["another date", { accountingDate: s.asOfDate + 86_400_000 }],
    ["a source id that is not the request's", { sourceId: "not-the-request" }],
    ["a source type that is not the corrections table", { sourceType: "expenses" }],
    ["another event version", { eventVersion: 2 }],
    ["an idempotency key that is not the request's", { idempotencyKey: "s1054-wrong-key" }],
    ["another currency", { currency: "USD" }],
    ["another organisation than the one that owns the row", { orgId: s.otherOrgId }],
    ["an amount that differs from the stored one", { payload: { ...payload, amountMinor: FIRST_ITEM + 1 } }],
    ["an expense key that differs from the stored one", { payload: { ...payload, expenseSystemKey: "RENT_EXPENSE" } }],
    ["an opening draft that is not the stored one", { payload: { ...payload, openingDraftId: String(s.otherOrgId) } }],
    ["an expense key that cannot be spread over months", { payload: { ...payload, expenseSystemKey: "CASH_ON_HAND" } }],
    ["an extra payload field", { payload: { ...payload, extra: 1 } }],
    ["a correction id that is not an id", { sourceId: "x", payload: { ...payload, correctionId: "x" }, idempotencyKey: expensePrepaidKey("x") }],
  ];
  const counts = await ledgerCounts(s);
  for (const [label, overrides] of mismatches) {
    await expect(s.t.run((ctx) => postAccountingEvent(ctx, command(s, correctionId, overrides))), label).rejects.toThrow(UNVERIFIED);
  }
  expect(await ledgerCounts(s)).toEqual(counts);
});

test.each<[string, (s: Seed, id: string) => Promise<unknown>]>([
  ["the request is dismissed", (s, id) => s.t.run((ctx) => ctx.db.patch(rowId(id), { status: "DISMISSED" }))],
  ["the request already shows approved", (s, id) => s.t.run((ctx) => ctx.db.patch(rowId(id), { status: "APPROVED" }))],
  ["the stored amount exceeds the opening's debit", (s, id) => s.t.run((ctx) => ctx.db.patch(rowId(id), { amountMinor: GENERAL_DEBIT + 1 }))],
  ["the stored title is blank", (s, id) => s.t.run((ctx) => ctx.db.patch(rowId(id), { title: "  " }))],
  ["the stored term is 0", (s, id) => s.t.run((ctx) => ctx.db.patch(rowId(id), { termMonths: 0 }))],
  ["the stored term is 61", (s, id) => s.t.run((ctx) => ctx.db.patch(rowId(id), { termMonths: 61 }))],
  ["the stored opening date differs", (s, id) => s.t.run((ctx) => ctx.db.patch(rowId(id), { openingDate: s.asOfDate + 86_400_000 }))],
  ["the stored start month differs", (s, id) => s.t.run((ctx) => ctx.db.patch(rowId(id), { startYearMonth: "2026-12" }))],
  ["the stored currency differs", (s, id) => s.t.run((ctx) => ctx.db.patch(rowId(id), { currency: "USD" }))],
  ["the stored draft is another one", async (s, id) => {
    const other = await s.t.run(async (ctx) => {
      const { _id, _creationTime, ...copy } = s.opening;
      void _id; void _creationTime;
      return ctx.db.insert("openingBalanceDrafts", { ...copy, status: "VOIDED" });
    });
    await s.t.run((ctx) => ctx.db.patch(rowId(id), { openingDraftId: other }));
  }],
  ["another request is pending as well", (s, id) => s.t.run((ctx) => ctx.db.insert("openingExpensePrepaidCorrections", { orgId: s.orgId, openingDraftId: s.opening._id,
    status: "PENDING", title: "Other", amountMinor: 1_000, currency: "JOD", expenseSystemKey: "RENT_EXPENSE", termMonths: 3, startYearMonth: "2026-11",
    openingDate: s.asOfDate, requestedBy: s.preparerId, requestedAt: Date.now() }).then(() => id))],
  ["the period of the opening is closed", (s) => s.t.run((ctx) => ctx.db.patch(s.novemberPeriod._id, { status: "CLOSED" }))],
  ["the opening is voided", (s) => s.t.run((ctx) => ctx.db.patch(s.opening._id, { status: "VOIDED" }))],
])("the engine refuses the correction when %s, and posts nothing", async (_label, tamper) => {
  const s = await seed();
  const { correctionId } = await s.preparer.mutation(requestCorrection, requestArgs(s));
  await tamper(s, correctionId);
  const counts = await ledgerCounts(s);
  await expect(s.t.run((ctx) => postAccountingEvent(ctx, command(s, correctionId)))).rejects.toThrow(UNVERIFIED);
  expect(await ledgerCounts(s)).toEqual(counts);
});

test("the engine refuses a command from another organisation that has its own posted opening, when only the row's organisation differs", async () => {
  const s = await seed({ otherOrgOpening: true });
  const { correctionId } = await s.preparer.mutation(requestCorrection, requestArgs(s));
  // Everything the command and the opening of the other organisation say matches the stored row except which organisation owns the row.
  const otherDraft = await s.t.run(async (ctx) => (await ctx.db.query("openingBalanceDrafts").collect()).find((draft) => draft.orgId === s.otherOrgId));
  if (!otherDraft) throw new Error("Missing the other organisation's posted opening");
  await s.t.run((ctx) => ctx.db.patch(rowId(correctionId), { openingDraftId: otherDraft._id }));
  const otherCommand = command(s, correctionId, { orgId: s.otherOrgId,
    payload: { correctionId, openingDraftId: String(otherDraft._id), amountMinor: FIRST_ITEM, expenseSystemKey: "GENERAL_EXPENSE" } });
  const counts = await ledgerCounts(s);
  await expect(s.t.run((ctx) => postAccountingEvent(ctx, otherCommand))).rejects.toThrow(UNVERIFIED);
  expect(await ledgerCounts(s)).toEqual(counts);
  // Control: once the row itself belongs to that organisation, the same command posts, so the organisation comparison was the only thing refusing it.
  await s.t.run((ctx) => ctx.db.patch(rowId(correctionId), { orgId: s.otherOrgId }));
  const posted = await s.t.run((ctx) => postAccountingEvent(ctx, otherCommand));
  expect(posted.journalEntryId).not.toBeNull();
});
test("approval re-checks the ceiling at decision time with its own code, and posts nothing", async () => {
  const s = await seed();
  const { correctionId } = await s.preparer.mutation(requestCorrection, requestArgs(s));
  await s.t.run((ctx) => ctx.db.patch(rowId(correctionId), { amountMinor: GENERAL_DEBIT + 1 }));
  const counts = await ledgerCounts(s);
  expect(await codeOf(s.reviewer.mutation(approveCorrection, approveArgs(s, correctionId, { expectedAmountMinor: GENERAL_DEBIT + 1 })))).toBe("EXP_PREPAID_CEILING");
  expect(await ledgerCounts(s)).toEqual(counts);
});

test("approval refuses a request made against a different opening or opening date, with its own code", async () => {
  const s = await seed();
  const { correctionId } = await s.preparer.mutation(requestCorrection, requestArgs(s));
  const counts = await ledgerCounts(s);
  await s.t.run((ctx) => ctx.db.patch(rowId(correctionId), { openingDate: s.asOfDate + 86_400_000 }));
  expect(await codeOf(s.reviewer.mutation(approveCorrection, approveArgs(s, correctionId)))).toBe("EXP_PREPAID_FIGURES_CHANGED");
  await s.t.run((ctx) => ctx.db.patch(rowId(correctionId), { openingDate: s.asOfDate, startYearMonth: "2026-12" }));
  expect(await codeOf(s.reviewer.mutation(approveCorrection, approveArgs(s, correctionId)))).toBe("EXP_PREPAID_FIGURES_CHANGED");
  await s.t.run((ctx) => ctx.db.patch(rowId(correctionId), { startYearMonth: "2026-11", openingDraftId: s.opening._id }));
  expect(await ledgerCounts(s)).toEqual(counts);
});

test("approval refuses a stored request whose figures are no longer valid", async () => {
  const s = await seed();
  const { correctionId } = await s.preparer.mutation(requestCorrection, requestArgs(s));
  await s.t.run((ctx) => ctx.db.patch(rowId(correctionId), { termMonths: 61 }));
  const counts = await ledgerCounts(s);
  expect(await codeOf(s.reviewer.mutation(approveCorrection, approveArgs(s, correctionId, { expectedTermMonths: 61 })))).toBe("EXP_PREPAID_FIGURES");
  expect(await ledgerCounts(s)).toEqual(counts);
});

test("a second approval of an approved request returns the stored result and posts nothing more", async () => {
  const s = await seed();
  const { correctionId } = await s.preparer.mutation(requestCorrection, requestArgs(s));
  const first = await s.reviewer.mutation(approveCorrection, approveArgs(s, correctionId));
  const counts = await ledgerCounts(s);
  expect(await s.owner.mutation(approveCorrection, approveArgs(s, correctionId))).toEqual(first);
  expect(await ledgerCounts(s)).toEqual(counts);
});

test("the ceiling is the opening's own lines: a later expense on the same account does not raise it", async () => {
  const s = await seed();
  const args = { orgId: s.orgId, amountMinor: GENERAL_DEBIT, expenseSystemKey: "GENERAL_EXPENSE", termMonths: 6 };
  expect((await s.preparer.query(previewCorrection, args)).remainingCeilingMinor).toBe(GENERAL_DEBIT);
  await s.owner.mutation(api.expenses.create, { idempotencyKey: "s1054-later-expense", orgId: s.orgId, title: "Later general expense", amount: 500, date: Date.UTC(2026, 10, 12),
    category: "OTHER", status: "PAID", paymentMethod: "CASH" });
  const ledgerDebit = await s.t.run(async (ctx) => {
    const account = s.account("GENERAL_EXPENSE");
    const lines = await ctx.db.query("journalLines").withIndex("by_org_account", (q) => q.eq("orgId", s.orgId).eq("accountId", account)).collect();
    return lines.reduce((sum, line) => sum + line.debitMinor - line.creditMinor, 0);
  });
  expect(ledgerDebit).toBeGreaterThan(GENERAL_DEBIT);
  const after = await s.preparer.query(previewCorrection, { ...args, amountMinor: GENERAL_DEBIT + 1 });
  expect(after).toMatchObject({ available: false, blockedReason: "EXP_PREPAID_CEILING", openingDebitMinor: GENERAL_DEBIT, remainingCeilingMinor: GENERAL_DEBIT });
  expect(await codeOf(s.preparer.mutation(requestCorrection, { ...requestArgs(s), amountMinor: GENERAL_DEBIT + 1 }))).toBe("EXP_PREPAID_CEILING");
});

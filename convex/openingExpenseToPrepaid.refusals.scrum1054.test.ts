// @vitest-environment node
// SCRUM-1054: every refusal is coded, and a refused call writes nothing.
import { afterEach, expect, test, vi } from "vitest";
import { convexTestWithComponents } from "../test-utils/convexTest";
import {
  approveArgs, approveCorrection, codeOf, correctionStatus, correctOnce, dismissCorrection, FIRST_ITEM, GENERAL_DEBIT, ledgerCounts, previewCorrection,
  requestArgs, requestCorrection, seedExpenseToPrepaid, supportSession,
} from "../test-utils/openingExpensePrepaidFixture";
import schema from "./schema";

afterEach(() => { vi.useRealTimers(); });
async function seed(options: { openingDay?: number; otherOrgOpening?: boolean } = {}) {
  await import("./accountingOutbox");
  return seedExpenseToPrepaid(convexTestWithComponents(schema, import.meta.glob("./**/*.*s")), options);
}
type S = Awaited<ReturnType<typeof seed>>;
const rowStatus = (s: S) => s.t.run(async (ctx) => (await ctx.db.query("openingExpensePrepaidCorrections").collect()).map((row) => row.status));

test.each([
  ["a blank title", { title: "   " }, "EXP_PREPAID_FIGURES"],
  ["an over-long title", { title: "x".repeat(201) }, "EXP_PREPAID_FIGURES"],
  ["zero amount", { amountMinor: 0 }, "EXP_PREPAID_FIGURES"],
  ["a negative amount", { amountMinor: -1 }, "EXP_PREPAID_FIGURES"],
  ["a fractional amount", { amountMinor: 1.5 }, "EXP_PREPAID_FIGURES"],
  ["an unsafe integer amount", { amountMinor: Number.MAX_SAFE_INTEGER + 2 }, "EXP_PREPAID_FIGURES"],
  ["a term of zero months", { termMonths: 0 }, "EXP_PREPAID_FIGURES"],
  ["a term of 61 months", { termMonths: 61 }, "EXP_PREPAID_FIGURES"],
  ["a fractional term", { termMonths: 2.5 }, "EXP_PREPAID_FIGURES"],
  ["an expense key that is not allowed for prepaid schedules", { expenseSystemKey: "CASH_ON_HAND" }, "EXP_PREPAID_KEY"],
  ["an unknown expense key", { expenseSystemKey: "NOT_A_KEY" }, "EXP_PREPAID_KEY"],
  ["an allowed key whose account holds no opening debit", { expenseSystemKey: "MARKETING_EXPENSE" }, "EXP_PREPAID_CEILING"],
  ["an amount above the opening's debit to the account", { amountMinor: GENERAL_DEBIT + 1 }, "EXP_PREPAID_CEILING"],
])("request refuses %s and writes nothing", async (_label, overrides, code) => {
  const s = await seed();
  const counts = await ledgerCounts(s);
  expect(await codeOf(s.preparer.mutation(requestCorrection, requestArgs(s, overrides)))).toBe(code);
  expect(await ledgerCounts(s)).toEqual(counts);
});

test("an amount exactly equal to the opening's debit to the account is accepted, one more is not", async () => {
  const s = await seed();
  expect(await codeOf(s.preparer.mutation(requestCorrection, requestArgs(s, { amountMinor: GENERAL_DEBIT })))).toBeUndefined();
});

test("two approved corrections may not sum past the opening's debit to the account", async () => {
  const s = await seed();
  await correctOnce(s, { amountMinor: 1_000_000, title: "Big item" });
  const counts = await ledgerCounts(s);
  expect(await codeOf(s.preparer.mutation(requestCorrection, requestArgs(s, { amountMinor: GENERAL_DEBIT - 1_000_000 + 1 })))).toBe("EXP_PREPAID_CEILING");
  expect(await ledgerCounts(s)).toEqual(counts);
  expect(await codeOf(s.preparer.mutation(requestCorrection, requestArgs(s, { amountMinor: GENERAL_DEBIT - 1_000_000 })))).toBeUndefined();
});

test("the ceiling is checked again at approval, so a request that has become too large posts nothing", async () => {
  const s = await seed();
  const { correctionId } = await s.preparer.mutation(requestCorrection, requestArgs(s, { amountMinor: 1_000_000, title: "Big item" }));
  // A second row for the same account, approved behind the pending one's back (the stored state a race would leave).
  await s.t.run((ctx) => ctx.db.insert("openingExpensePrepaidCorrections", { orgId: s.orgId, openingDraftId: s.opening._id, status: "APPROVED", title: "Other",
    amountMinor: 900_000, currency: "JOD", expenseSystemKey: "GENERAL_EXPENSE", termMonths: 6, startYearMonth: "2026-11", openingDate: s.asOfDate,
    requestedBy: s.preparerId, requestedAt: Date.now() }));
  const counts = await ledgerCounts(s);
  expect(await codeOf(s.reviewer.mutation(approveCorrection, approveArgs(s, correctionId, { expectedAmountMinor: 1_000_000, expectedTitle: "Big item" })))).toBe("EXP_PREPAID_CEILING");
  expect(await ledgerCounts(s)).toEqual(counts);
});

test("request needs finance management, a live account, and a normal session", async () => {
  const s = await seed();
  expect(await codeOf(s.viewer.mutation(requestCorrection, requestArgs(s)))).toBe("FORBIDDEN");
  await s.t.run((ctx) => ctx.db.patch(s.preparerId, { disabled: true }));
  expect(await codeOf(s.preparer.mutation(requestCorrection, requestArgs(s)))).toBe("FORBIDDEN");
  await s.t.run((ctx) => ctx.db.patch(s.preparerId, { disabled: false }));
  await supportSession(s, s.preparerId);
  expect(await codeOf(s.preparer.mutation(requestCorrection, requestArgs(s)))).toBe("EXP_PREPAID_AUTHORITY");
  expect((await ledgerCounts(s)).rows).toBe(0);
});

test("a request from a member who is being offboarded is refused", async () => {
  const s = await seed();
  await s.t.run(async (ctx) => {
    const membership = (await ctx.db.query("memberships").collect()).find((row) => row.orgId === s.orgId && row.userId === s.preparerId);
    if (!membership) throw new Error("Missing membership");
    await ctx.db.patch(membership._id, { offboardingStatus: "PENDING_EXTERNAL_REMOVAL" });
  });
  expect(await codeOf(s.preparer.mutation(requestCorrection, requestArgs(s)))).toBe("UNAUTHORIZED");
  expect((await ledgerCounts(s)).rows).toBe(0);
});

test("the accounting feature and a live organisation are required", async () => {
  const feature = await seed();
  await feature.t.run(async (ctx) => {
    const subscription = (await ctx.db.query("subscriptions").collect()).find((row) => row.orgId === feature.orgId);
    if (subscription) await ctx.db.patch(subscription._id, { plan: "free" });
  });
  expect(await codeOf(feature.preparer.mutation(requestCorrection, requestArgs(feature)))).toContain("Upgrade required");
  expect((await ledgerCounts(feature)).rows).toBe(0);
  vi.useRealTimers();
  const ended = await seed();
  const { correctionId } = await ended.preparer.mutation(requestCorrection, requestArgs(ended));
  const counts = await ledgerCounts(ended);
  await ended.t.run((ctx) => ctx.db.patch(ended.orgId, { destructivePurgeStartedAt: Date.now() }));
  expect(await codeOf(ended.preparer.mutation(requestCorrection, requestArgs(ended, { amountMinor: FIRST_ITEM + 1 })))).toBe("ORG_PURGE_HISTORY");
  expect(await codeOf(ended.reviewer.mutation(approveCorrection, approveArgs(ended, correctionId)))).toBe("ORG_PURGE_HISTORY");
  expect(await codeOf(ended.reviewer.mutation(dismissCorrection, { orgId: ended.orgId, correctionId }))).toBe("ORG_PURGE_HISTORY");
  expect(await ledgerCounts(ended)).toEqual(counts);
  vi.useRealTimers();
  const suspended = await seed();
  await suspended.t.run((ctx) => ctx.db.patch(suspended.orgId, { suspended: true }));
  expect(await codeOf(suspended.preparer.mutation(requestCorrection, requestArgs(suspended)))).toBe("FORBIDDEN");
});

test("readers need both the finance and the cost permission", async () => {
  const s = await seed();
  const setViewerPermissions = (permissions: string[]) => s.t.run(async (ctx) => {
    const role = (await ctx.db.query("roles").collect()).find((row) => row.name === "VIEWER");
    if (!role) throw new Error("Missing VIEWER role");
    await ctx.db.patch(role._id, { permissions });
  });
  const preview = { orgId: s.orgId, amountMinor: FIRST_ITEM, expenseSystemKey: "GENERAL_EXPENSE", termMonths: 6 };
  // Control: both permissions read.
  expect(await s.viewer.query(correctionStatus, { orgId: s.orgId })).toEqual({ pending: null, approved: [] });
  expect((await s.viewer.query(previewCorrection, preview)).available).toBe(true);
  for (const permissions of [["view:finance"], ["view:cost_price"], []]) {
    await setViewerPermissions(permissions);
    expect(await codeOf(s.viewer.query(previewCorrection, preview))).toBe("FORBIDDEN");
    expect(await codeOf(s.viewer.query(correctionStatus, { orgId: s.orgId }))).toBe("FORBIDDEN");
  }
});

test("a second pending request is refused; a different person's identical figures are not a replay", async () => {
  const s = await seed();
  await s.preparer.mutation(requestCorrection, requestArgs(s));
  expect(await codeOf(s.preparer.mutation(requestCorrection, requestArgs(s, { amountMinor: FIRST_ITEM + 1 })))).toBe("EXP_PREPAID_PENDING");
  expect(await codeOf(s.reviewer.mutation(requestCorrection, requestArgs(s)))).toBe("EXP_PREPAID_PENDING");
  expect((await ledgerCounts(s)).rows).toBe(1);
});

test("approval is refused for the requester, a viewer, a support session, a disabled user and an offboarding member; nothing is posted", async () => {
  const s = await seed();
  const { correctionId } = await s.preparer.mutation(requestCorrection, requestArgs(s));
  const counts = await ledgerCounts(s);
  expect(await codeOf(s.preparer.mutation(approveCorrection, approveArgs(s, correctionId)))).toBe("EXP_PREPAID_SECOND_PERSON");
  expect(await codeOf(s.viewer.mutation(approveCorrection, approveArgs(s, correctionId)))).toBe("FORBIDDEN");
  await s.t.run((ctx) => ctx.db.patch(s.reviewerId, { disabled: true }));
  expect(await codeOf(s.reviewer.mutation(approveCorrection, approveArgs(s, correctionId)))).toBe("FORBIDDEN");
  await s.t.run((ctx) => ctx.db.patch(s.reviewerId, { disabled: false }));
  await supportSession(s, s.reviewerId);
  expect(await codeOf(s.reviewer.mutation(approveCorrection, approveArgs(s, correctionId)))).toBe("EXP_PREPAID_AUTHORITY");
  expect(await ledgerCounts(s)).toEqual(counts);
  expect(await rowStatus(s)).toEqual(["PENDING"]);
});

test("approval is refused for a member who is being offboarded", async () => {
  const s = await seed();
  const { correctionId } = await s.preparer.mutation(requestCorrection, requestArgs(s));
  const counts = await ledgerCounts(s);
  await s.t.run(async (ctx) => {
    const membership = (await ctx.db.query("memberships").collect()).find((row) => row.orgId === s.orgId && row.userId === s.reviewerId);
    if (!membership) throw new Error("Missing membership");
    await ctx.db.patch(membership._id, { offboardingStatus: "PENDING_EXTERNAL_REMOVAL" });
  });
  expect(await codeOf(s.reviewer.mutation(approveCorrection, approveArgs(s, correctionId)))).toBe("UNAUTHORIZED");
  expect(await ledgerCounts(s)).toEqual(counts);
});

test("approval is refused when the figures the approver confirms differ from the stored request", async () => {
  const s = await seed();
  const { correctionId } = await s.preparer.mutation(requestCorrection, requestArgs(s));
  const counts = await ledgerCounts(s);
  for (const overrides of [{ expectedTitle: "Another title" }, { expectedAmountMinor: FIRST_ITEM + 1 }, { expectedExpenseSystemKey: "RENT_EXPENSE" }, { expectedTermMonths: 7 }]) {
    expect(await codeOf(s.reviewer.mutation(approveCorrection, approveArgs(s, correctionId, overrides)))).toBe("EXP_PREPAID_FIGURES_CHANGED");
  }
  expect(await ledgerCounts(s)).toEqual(counts);
});

// The tenancy helper answers a row of another organisation exactly like a missing one (it never confirms the row exists); it carries no code.
const NOT_FOUND = "UNCODED:ConvexError: Record not found in this organization.";
test("another organisation's row can be neither approved nor dismissed, even by that organisation's owner with its own opening", async () => {
  const s = await seed({ otherOrgOpening: true });
  const { correctionId } = await s.preparer.mutation(requestCorrection, requestArgs(s));
  const counts = await ledgerCounts(s);
  expect(await codeOf(s.crossOrgAdmin.mutation(dismissCorrection, { orgId: s.otherOrgId, correctionId }))).toBe(NOT_FOUND);
  expect(await codeOf(s.crossOrgAdmin.mutation(approveCorrection, { ...approveArgs(s, correctionId), orgId: s.otherOrgId }))).toBe(NOT_FOUND);
  expect(await ledgerCounts(s)).toEqual(counts);
  expect(await rowStatus(s)).toEqual(["PENDING"]);
});

test("approval is refused when the opening's period is closed, and when the opening is no longer the current posted one", async () => {
  const closed = await seed();
  const first = await closed.preparer.mutation(requestCorrection, requestArgs(closed));
  expect(await codeOf(closed.preparer.mutation(requestCorrection, requestArgs(closed)))).toBeUndefined();
  await closed.t.run((ctx) => ctx.db.patch(closed.novemberPeriod._id, { status: "CLOSED" }));
  expect(await codeOf(closed.reviewer.mutation(approveCorrection, approveArgs(closed, first.correctionId)))).toBe("EXP_PREPAID_PERIOD");
  expect(await codeOf(closed.reviewer.mutation(dismissCorrection, { orgId: closed.orgId, correctionId: first.correctionId }))).toBeUndefined();
  expect(await codeOf(closed.preparer.mutation(requestCorrection, requestArgs(closed)))).toBe("EXP_PREPAID_PERIOD");
  expect((await ledgerCounts(closed)).journals).toBe(1);
  vi.useRealTimers();
  const stale = await seed();
  const second = await stale.preparer.mutation(requestCorrection, requestArgs(stale));
  await stale.t.run((ctx) => ctx.db.patch(stale.opening._id, { status: "VOIDED" }));
  expect(await codeOf(stale.reviewer.mutation(approveCorrection, approveArgs(stale, second.correctionId)))).toBe("EXP_PREPAID_NO_OPENING");
  expect(await codeOf(stale.preparer.mutation(requestCorrection, requestArgs(stale)))).toBe("EXP_PREPAID_NO_OPENING");
});

test("only a pending request can be approved or dismissed", async () => {
  const s = await seed();
  const { correctionId } = await s.preparer.mutation(requestCorrection, requestArgs(s));
  await s.reviewer.mutation(dismissCorrection, { orgId: s.orgId, correctionId });
  expect(await codeOf(s.reviewer.mutation(dismissCorrection, { orgId: s.orgId, correctionId }))).toBe("EXP_PREPAID_STATE");
  expect(await codeOf(s.reviewer.mutation(approveCorrection, approveArgs(s, correctionId)))).toBe("EXP_PREPAID_STATE");
  const done = await correctOnce(s);
  expect(await codeOf(s.reviewer.mutation(dismissCorrection, { orgId: s.orgId, correctionId: done.correctionId }))).toBe("EXP_PREPAID_STATE");
});

test("dismissing needs finance management, and a support session may not dismiss", async () => {
  const s = await seed();
  const { correctionId } = await s.preparer.mutation(requestCorrection, requestArgs(s));
  expect(await codeOf(s.viewer.mutation(dismissCorrection, { orgId: s.orgId, correctionId }))).toBe("FORBIDDEN");
  await supportSession(s, s.reviewerId);
  expect(await codeOf(s.reviewer.mutation(dismissCorrection, { orgId: s.orgId, correctionId }))).toBe("EXP_PREPAID_AUTHORITY");
  expect(await rowStatus(s)).toEqual(["PENDING"]);
});

test("the preview of a blocked correction says why, and writes nothing", async () => {
  const s = await seed();
  const counts = await ledgerCounts(s);
  const base = { orgId: s.orgId, amountMinor: FIRST_ITEM, expenseSystemKey: "GENERAL_EXPENSE", termMonths: 6 };
  expect(await s.preparer.query(previewCorrection, { ...base, expenseSystemKey: "CASH_ON_HAND" })).toMatchObject({ available: false, blockedReason: "EXP_PREPAID_KEY", journalLines: [], monthlyAmountsMinor: [] });
  expect(await s.preparer.query(previewCorrection, { ...base, amountMinor: GENERAL_DEBIT + 1 })).toMatchObject({ available: false, blockedReason: "EXP_PREPAID_CEILING" });
  expect(await s.preparer.query(previewCorrection, { ...base, termMonths: 61 })).toMatchObject({ available: false, blockedReason: "EXP_PREPAID_FIGURES" });
  await s.t.run((ctx) => ctx.db.patch(s.opening._id, { status: "VOIDED" }));
  expect(await s.preparer.query(previewCorrection, base)).toMatchObject({ available: false, blockedReason: "EXP_PREPAID_NO_OPENING", openingDate: null });
  expect(await ledgerCounts(s)).toEqual(counts);
});

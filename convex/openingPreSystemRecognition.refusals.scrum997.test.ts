// @vitest-environment node
// SCRUM-997 PR A: every refusal is coded, and a refused call writes nothing.
import { afterEach, expect, test, vi } from "vitest";
import { convexTestWithComponents } from "../test-utils/convexTest";
import {
  approveArgs, approveRecognition, codeOf, COST, dismissRecognition, ledgerCounts, MARGIN, OPENING_RETAINED, previewRecognition, recognitionStatus, recogniseOnce,
  requestArgs, requestRecognition, SALES, seedPreSystem, type Seed,
} from "../test-utils/preSystemRecognitionFixture";
import schema from "./schema";

afterEach(() => { vi.useRealTimers(); });
async function seed(options: { openingDay?: number; otherOrgOpening?: boolean } = {}) {
  await import("./accountingOutbox");
  return seedPreSystem(convexTestWithComponents(schema, import.meta.glob("./**/*.*s")), options);
}
async function supportSession(s: Seed, userId: Seed["reviewerId"]) {
  await s.t.run(async (ctx) => {
    const membership = (await ctx.db.query("memberships").collect()).find((row) => row.orgId === s.orgId && row.userId === userId);
    if (!membership) throw new Error("Missing membership");
    const grantId = await ctx.db.insert("impersonationGrants", { actorUserId: userId, targetUserId: s.ownerId, orgId: s.orgId,
      membershipId: membership._id, reason: "Synthetic support session", grantedAt: Date.now(), expiresAt: Date.now() + 60_000 });
    await ctx.db.patch(membership._id, { impersonationGrantId: grantId });
  });
}

test.each([
  ["cost equals sales", { salesMinor: 5_000, costMinor: 5_000 }, "PRE_SYSTEM_FIGURES"],
  ["cost above sales", { salesMinor: 5_000, costMinor: 6_000 }, "PRE_SYSTEM_FIGURES"],
  ["zero cost", { costMinor: 0 }, "PRE_SYSTEM_FIGURES"],
  ["zero sales", { salesMinor: 0 }, "PRE_SYSTEM_FIGURES"],
  ["negative sales", { salesMinor: -1 }, "PRE_SYSTEM_FIGURES"],
  ["fractional sales", { salesMinor: 1.5 }, "PRE_SYSTEM_FIGURES"],
  ["unsafe integer sales", { salesMinor: Number.MAX_SAFE_INTEGER + 2 }, "PRE_SYSTEM_FIGURES"],
  ["a margin above the opening's retained earnings credit", { salesMinor: 60_000_000, costMinor: 49_000_000 }, "PRE_SYSTEM_CEILING"],
  ["a blank reason", { reason: "   " }, "PRE_SYSTEM_REASON"],
  ["an over-long reason", { reason: "x".repeat(501) }, "PRE_SYSTEM_REASON"],
])("request refuses %s and writes nothing", async (_label, overrides, code) => {
  const s = await seed();
  const counts = await ledgerCounts(s);
  expect(await codeOf(s.preparer.mutation(requestRecognition, requestArgs(s, overrides)))).toBe(code);
  expect(await ledgerCounts(s)).toEqual(counts);
});

test("request needs finance management, and a support session may not write", async () => {
  const s = await seed();
  expect(await codeOf(s.viewer.mutation(requestRecognition, requestArgs(s)))).toBe("FORBIDDEN");
  await supportSession(s, s.preparerId);
  expect(await codeOf(s.preparer.mutation(requestRecognition, requestArgs(s)))).toBe("PRE_SYSTEM_AUTHORITY");
  expect((await ledgerCounts(s)).rows).toBe(0);
});

test("readers need the income statement's cost permission", async () => {
  const s = await seed();
  const setViewerPermissions = (permissions: string[]) => s.t.run(async (ctx) => {
    const role = (await ctx.db.query("roles").collect()).find((row) => row.name === "VIEWER");
    if (!role) throw new Error("Missing VIEWER role");
    await ctx.db.patch(role._id, { permissions });
  });
  // Control: both permissions read; the status read is refused only when one of the two is missing.
  expect(await s.viewer.query(recognitionStatus, { orgId: s.orgId })).toEqual({ pending: null, recognised: [] });
  for (const permissions of [["view:finance"], ["view:cost_price"]]) {
    await setViewerPermissions(permissions);
    expect(await codeOf(s.viewer.query(previewRecognition, { orgId: s.orgId }))).toBe("FORBIDDEN");
    expect(await codeOf(s.viewer.query(recognitionStatus, { orgId: s.orgId }))).toBe("FORBIDDEN");
  }
  await setViewerPermissions(["view:finance", "view:cost_price"]);
  expect(await s.viewer.query(recognitionStatus, { orgId: s.orgId })).toEqual({ pending: null, recognised: [] });
});

test("an opening dated on the first of a month has an empty window and is refused", async () => {
  const s = await seed({ openingDay: 1 });
  expect(await s.preparer.query(previewRecognition, { orgId: s.orgId })).toMatchObject({ available: false, blockedReason: "PRE_SYSTEM_WINDOW" });
  expect(await codeOf(s.preparer.mutation(requestRecognition, requestArgs(s)))).toBe("PRE_SYSTEM_WINDOW");
});

test("a second pending request is refused; a different person's identical figures are not a replay", async () => {
  const s = await seed();
  await s.preparer.mutation(requestRecognition, requestArgs(s));
  expect(await codeOf(s.preparer.mutation(requestRecognition, requestArgs(s, { salesMinor: SALES + 1 })))).toBe("PRE_SYSTEM_PENDING");
  expect(await codeOf(s.reviewer.mutation(requestRecognition, requestArgs(s)))).toBe("PRE_SYSTEM_PENDING");
  expect((await ledgerCounts(s)).rows).toBe(1);
});

test("the live recognised margin plus a new margin may not pass the opening's retained earnings credit", async () => {
  const s = await seed();
  await recogniseOnce(s);
  // Remaining ceiling is OPENING_RETAINED - MARGIN = 1,974,750: a margin of 2,000,000 is over it, 1,974,750 is exactly at it.
  expect(OPENING_RETAINED - MARGIN).toBe(1_974_750);
  expect(await codeOf(s.preparer.mutation(requestRecognition, requestArgs(s, { salesMinor: 5_000_000, costMinor: 3_000_000 })))).toBe("PRE_SYSTEM_CEILING");
  expect(await codeOf(s.preparer.mutation(requestRecognition, requestArgs(s, { salesMinor: 5_000_000, costMinor: 3_025_250 })))).toBeUndefined();
});

test("approval is refused for the requester, a support session, a stranger, and wrong figures; nothing is posted", async () => {
  const s = await seed();
  const { recognitionId } = await s.preparer.mutation(requestRecognition, requestArgs(s));
  const counts = await ledgerCounts(s);
  expect(await codeOf(s.t.mutation(approveRecognition, approveArgs(s, recognitionId, s.preparerId)))).toBe("PRE_SYSTEM_SECOND_PERSON");
  expect(await codeOf(s.t.mutation(approveRecognition, approveArgs(s, recognitionId, s.viewerId)))).toBe("PRE_SYSTEM_AUTHORITY");
  expect(await codeOf(s.t.mutation(approveRecognition, approveArgs(s, recognitionId, s.crossOrgAdminId)))).toBe("PRE_SYSTEM_AUTHORITY");
  for (const overrides of [{ expectedSalesMinor: SALES + 1 }, { expectedCostMinor: COST - 1 }, { expectedWindowStart: s.windowStart + 1 }, { expectedWindowEnd: s.windowEnd - 1 }]) {
    expect(await codeOf(s.t.mutation(approveRecognition, approveArgs(s, recognitionId, s.reviewerId, overrides)))).toBe("PRE_SYSTEM_FIGURES_CHANGED");
  }
  await supportSession(s, s.reviewerId);
  expect(await codeOf(s.t.mutation(approveRecognition, approveArgs(s, recognitionId, s.reviewerId)))).toBe("PRE_SYSTEM_AUTHORITY");
  expect(await ledgerCounts(s)).toEqual(counts);
});

// The tenancy helper answers a row of another organisation exactly like a missing one (it never confirms the row exists); it carries no code.
const NOT_FOUND = "UNCODED:ConvexError: Record not found in this organization.";
test("another organisation's row can be neither approved nor dismissed, even by that organisation's owner with its own opening", async () => {
  const s = await seed({ otherOrgOpening: true });
  const { recognitionId } = await s.preparer.mutation(requestRecognition, requestArgs(s));
  expect(await codeOf(s.crossOrgAdmin.mutation(dismissRecognition, { orgId: s.otherOrgId, recognitionId }))).toBe(NOT_FOUND);
  expect(await codeOf(s.t.mutation(approveRecognition, { ...approveArgs(s, recognitionId, s.crossOrgAdminId), orgId: s.otherOrgId }))).toBe(NOT_FOUND);
  expect((await s.t.run((ctx) => ctx.db.query("openingPreSystemRecognitions").unique()))?.status).toBe("PENDING");
});

test("approval is refused when the opening's period is closed, and when the opening is no longer the current posted one", async () => {
  const closed = await seed();
  const first = await closed.preparer.mutation(requestRecognition, requestArgs(closed));
  await closed.t.run((ctx) => ctx.db.patch(closed.novemberPeriod._id, { status: "CLOSED" }));
  expect(await codeOf(closed.t.mutation(approveRecognition, approveArgs(closed, first.recognitionId, closed.reviewerId)))).toBe("PRE_SYSTEM_PERIOD");
  expect((await ledgerCounts(closed)).journals).toBe(1);
  vi.useRealTimers();
  const stale = await seed();
  const second = await stale.preparer.mutation(requestRecognition, requestArgs(stale));
  await stale.t.run((ctx) => ctx.db.patch(stale.opening._id, { status: "VOIDED" }));
  expect(await codeOf(stale.t.mutation(approveRecognition, approveArgs(stale, second.recognitionId, stale.reviewerId)))).toBe("PRE_SYSTEM_NO_OPENING");
  expect(await codeOf(stale.preparer.mutation(requestRecognition, requestArgs(stale)))).toBe("PRE_SYSTEM_NO_OPENING");
});

test("a code clash on either system account is shown by the preview and refuses the request", async () => {
  const s = await seed();
  await s.t.run((ctx) => ctx.db.insert("chartOfAccounts", { orgId: s.orgId, code: "5190", name: "Custom", type: "EXPENSE", normalBalance: "DEBIT",
    isControlAccount: false, allowManualPosting: true, active: true, createdAt: Date.now(), updatedAt: Date.now() }));
  expect(await s.preparer.query(previewRecognition, { orgId: s.orgId })).toMatchObject({ codeClash: true });
  expect(await codeOf(s.preparer.mutation(requestRecognition, requestArgs(s)))).toBe("PRE_SYSTEM_CODE_CLASH");
  expect((await ledgerCounts(s)).rows).toBe(0);
});

test("only a pending request can be approved or dismissed", async () => {
  const s = await seed();
  const { recognitionId } = await s.preparer.mutation(requestRecognition, requestArgs(s));
  await s.reviewer.mutation(dismissRecognition, { orgId: s.orgId, recognitionId });
  expect(await codeOf(s.reviewer.mutation(dismissRecognition, { orgId: s.orgId, recognitionId }))).toBe("PRE_SYSTEM_STATE");
  expect(await codeOf(s.t.mutation(approveRecognition, approveArgs(s, recognitionId, s.reviewerId)))).toBe("PRE_SYSTEM_STATE");
  const done = await recogniseOnce(s);
  expect(await codeOf(s.reviewer.mutation(dismissRecognition, { orgId: s.orgId, recognitionId: done.recognitionId }))).toBe("PRE_SYSTEM_STATE");
});

test("dismissing needs finance management, and a support session may not dismiss", async () => {
  const s = await seed();
  const { recognitionId } = await s.preparer.mutation(requestRecognition, requestArgs(s));
  expect(await codeOf(s.viewer.mutation(dismissRecognition, { orgId: s.orgId, recognitionId }))).toBe("FORBIDDEN");
  await supportSession(s, s.reviewerId);
  expect(await codeOf(s.reviewer.mutation(dismissRecognition, { orgId: s.orgId, recognitionId }))).toBe("PRE_SYSTEM_AUTHORITY");
  expect((await s.t.run((ctx) => ctx.db.query("openingPreSystemRecognitions").unique()))?.status).toBe("PENDING");
});

test("approval is refused for a member who is being offboarded, and posts nothing", async () => {
  const s = await seed();
  const { recognitionId } = await s.preparer.mutation(requestRecognition, requestArgs(s));
  const counts = await ledgerCounts(s);
  await s.t.run(async (ctx) => {
    const membership = (await ctx.db.query("memberships").collect()).find((row) => row.orgId === s.orgId && row.userId === s.reviewerId);
    if (!membership) throw new Error("Missing membership");
    await ctx.db.patch(membership._id, { offboardingStatus: "PENDING_EXTERNAL_REMOVAL" });
  });
  expect(await codeOf(s.t.mutation(approveRecognition, approveArgs(s, recognitionId, s.reviewerId)))).toBe("PRE_SYSTEM_AUTHORITY");
  expect(await ledgerCounts(s)).toEqual(counts);
});
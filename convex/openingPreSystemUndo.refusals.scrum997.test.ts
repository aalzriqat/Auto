// @vitest-environment node
// SCRUM-997 PR B: every undo refusal is coded, and a refused call writes nothing.
import { afterEach, expect, test, vi } from "vitest";
import { convexTestWithComponents } from "../test-utils/convexTest";
import {
  approveArgs, approveRecognition, approveUndo, codeOf, COST, dismissRecognition, dismissUndo, ledgerCounts, recogniseOnce, requestArgs,
  requestRecognition, requestUndo, SALES, seedPreSystem, supportSession, undoArgs, type Seed, type SeedOptions,
} from "../test-utils/preSystemRecognitionFixture";
import type { Id } from "./_generated/dataModel";
import schema from "./schema";

afterEach(() => { vi.useRealTimers(); });
async function seed(options: SeedOptions = {}) {
  await import("./accountingOutbox");
  return seedPreSystem(convexTestWithComponents(schema, import.meta.glob("./**/*.*s")), options);
}
const status = async (s: Seed, id: string) => (await s.t.run((ctx) => ctx.db.get(id as Id<"openingPreSystemRecognitions">)))?.status;

test("requestUndo needs finance management, a reason, and refuses a support session", async () => {
  const s = await seed();
  const { recognitionId } = await recogniseOnce(s);
  const counts = await ledgerCounts(s);
  expect(await codeOf(s.viewer.mutation(requestUndo, undoArgs(s, recognitionId)))).toBe("FORBIDDEN");
  expect(await codeOf(s.reviewer.mutation(requestUndo, undoArgs(s, recognitionId, "   ")))).toBe("PRE_SYSTEM_REASON");
  expect(await codeOf(s.reviewer.mutation(requestUndo, undoArgs(s, recognitionId, "x".repeat(501))))).toBe("PRE_SYSTEM_REASON");
  await supportSession(s, s.reviewerId);
  expect(await codeOf(s.reviewer.mutation(requestUndo, undoArgs(s, recognitionId)))).toBe("PRE_SYSTEM_AUTHORITY");
  expect(await status(s, recognitionId)).toBe("APPROVED");
  expect(await ledgerCounts(s)).toEqual(counts);
});

test("requestUndo is refused from PENDING, DISMISSED, UNDO_PENDING (another reason) and UNDONE", async () => {
  const s = await seed();
  const pending = await s.preparer.mutation(requestRecognition, requestArgs(s));
  expect(await codeOf(s.reviewer.mutation(requestUndo, undoArgs(s, pending.recognitionId)))).toBe("PRE_SYSTEM_UNDO_STATE");
  await s.reviewer.mutation(dismissRecognition, { orgId: s.orgId, recognitionId: pending.recognitionId });
  expect(await codeOf(s.reviewer.mutation(requestUndo, undoArgs(s, pending.recognitionId)))).toBe("PRE_SYSTEM_UNDO_STATE");
  const { recognitionId } = await recogniseOnce(s);
  await s.reviewer.mutation(requestUndo, undoArgs(s, recognitionId));
  expect(await codeOf(s.preparer.mutation(requestUndo, undoArgs(s, recognitionId, "Another person, another reason")))).toBe("PRE_SYSTEM_UNDO_STATE");
  await s.preparer.mutation(approveUndo, approveArgs(s, recognitionId));
  expect(await codeOf(s.reviewer.mutation(requestUndo, undoArgs(s, recognitionId)))).toBe("PRE_SYSTEM_UNDO_STATE");
  expect(await status(s, recognitionId)).toBe("UNDONE");
});

test("approveUndo refuses the undo requester, a support session, a non-finance user, an outsider and wrong figures; nothing is posted", async () => {
  const s = await seed();
  const { recognitionId } = await recogniseOnce(s);
  await s.reviewer.mutation(requestUndo, undoArgs(s, recognitionId));
  const counts = await ledgerCounts(s);
  expect(await codeOf(s.reviewer.mutation(approveUndo, approveArgs(s, recognitionId)))).toBe("PRE_SYSTEM_SECOND_PERSON");
  expect(await codeOf(s.viewer.mutation(approveUndo, approveArgs(s, recognitionId)))).toBe("FORBIDDEN");
  expect(await codeOf(s.crossOrgAdmin.mutation(approveUndo, approveArgs(s, recognitionId)))).toBe("UNAUTHORIZED");
  for (const overrides of [{ expectedSalesMinor: SALES + 1 }, { expectedCostMinor: COST - 1 }, { expectedWindowStart: s.windowStart + 1 }, { expectedWindowEnd: s.windowEnd - 1 }]) {
    expect(await codeOf(s.preparer.mutation(approveUndo, approveArgs(s, recognitionId, overrides)))).toBe("PRE_SYSTEM_FIGURES_CHANGED");
  }
  await supportSession(s, s.preparerId);
  expect(await codeOf(s.preparer.mutation(approveUndo, approveArgs(s, recognitionId)))).toBe("PRE_SYSTEM_AUTHORITY");
  expect(await ledgerCounts(s)).toEqual(counts);
  expect(await status(s, recognitionId)).toBe("UNDO_PENDING");
});

test("the person who approved the recognition may be the undo requester or the undo approver: only requester and approver of the undo must differ", async () => {
  const s = await seed();
  const { recognitionId } = await recogniseOnce(s);
  await s.preparer.mutation(requestUndo, undoArgs(s, recognitionId));
  expect(await codeOf(s.preparer.mutation(approveUndo, approveArgs(s, recognitionId)))).toBe("PRE_SYSTEM_SECOND_PERSON");
  await s.reviewer.mutation(approveUndo, approveArgs(s, recognitionId));
  expect(await status(s, recognitionId)).toBe("UNDONE");
});

test("approveUndo is refused from APPROVED, PENDING and DISMISSED, and posts nothing", async () => {
  const s = await seed();
  const { recognitionId } = await recogniseOnce(s);
  const counts = await ledgerCounts(s);
  expect(await codeOf(s.preparer.mutation(approveUndo, approveArgs(s, recognitionId)))).toBe("PRE_SYSTEM_STATE");
  const pending = await s.preparer.mutation(requestRecognition, requestArgs(s, { salesMinor: 5_000_000, costMinor: 4_000_000 }));
  expect(await codeOf(s.reviewer.mutation(approveUndo, approveArgs(s, pending.recognitionId, { expectedSalesMinor: 5_000_000, expectedCostMinor: 4_000_000 })))).toBe("PRE_SYSTEM_STATE");
  await s.reviewer.mutation(dismissRecognition, { orgId: s.orgId, recognitionId: pending.recognitionId });
  expect(await codeOf(s.reviewer.mutation(approveUndo, approveArgs(s, pending.recognitionId, { expectedSalesMinor: 5_000_000, expectedCostMinor: 4_000_000 })))).toBe("PRE_SYSTEM_STATE");
  expect((await ledgerCounts(s)).journals).toBe(counts.journals);
  expect((await ledgerCounts(s)).events).toBe(counts.events);
});

test("an undo is refused, with its own code and nothing posted, when the opening's month is closed", async () => {
  const s = await seed();
  const { recognitionId } = await recogniseOnce(s);
  await s.reviewer.mutation(requestUndo, undoArgs(s, recognitionId));
  await s.t.run((ctx) => ctx.db.patch(s.novemberPeriod._id, { status: "CLOSED" }));
  const counts = await ledgerCounts(s);
  expect(await codeOf(s.preparer.mutation(approveUndo, approveArgs(s, recognitionId)))).toBe("PRE_SYSTEM_PERIOD");
  expect(await ledgerCounts(s)).toEqual(counts);
  expect(await status(s, recognitionId)).toBe("UNDO_PENDING");
  // The request itself is refused early too, while the month is closed.
  await s.preparer.mutation(dismissUndo, { orgId: s.orgId, recognitionId });
  expect(await codeOf(s.reviewer.mutation(requestUndo, undoArgs(s, recognitionId)))).toBe("PRE_SYSTEM_PERIOD");
});

test("dismissUndo needs a pending undo, refuses a support session and a non-finance user, and is open to the requester and to anyone else authorised", async () => {
  const s = await seed();
  const { recognitionId } = await recogniseOnce(s);
  expect(await codeOf(s.reviewer.mutation(dismissUndo, { orgId: s.orgId, recognitionId }))).toBe("PRE_SYSTEM_STATE");
  await s.reviewer.mutation(requestUndo, undoArgs(s, recognitionId));
  expect(await codeOf(s.viewer.mutation(dismissUndo, { orgId: s.orgId, recognitionId }))).toBe("FORBIDDEN");
  await supportSession(s, s.preparerId);
  expect(await codeOf(s.preparer.mutation(dismissUndo, { orgId: s.orgId, recognitionId }))).toBe("PRE_SYSTEM_AUTHORITY");
  expect(await status(s, recognitionId)).toBe("UNDO_PENDING");
  await s.reviewer.mutation(dismissUndo, { orgId: s.orgId, recognitionId });
  expect(await status(s, recognitionId)).toBe("APPROVED");
  await s.reviewer.mutation(requestUndo, undoArgs(s, recognitionId));
  await s.owner.mutation(dismissUndo, { orgId: s.orgId, recognitionId });
  expect(await status(s, recognitionId)).toBe("APPROVED");
});

const NOT_FOUND = "UNCODED:ConvexError: Record not found in this organization.";

test("another organisation's admin can neither request, approve nor dismiss an undo of this organisation's row: the tenancy refusal, nothing changes", async () => {
  const s = await seed({ otherOrgOpening: true });
  const { recognitionId } = await recogniseOnce(s);
  const foreign = { ...undoArgs(s, recognitionId), orgId: s.otherOrgId };
  const beforeRequest = await ledgerCounts(s);
  expect(await codeOf(s.crossOrgAdmin.mutation(requestUndo, foreign))).toBe(NOT_FOUND);
  await s.reviewer.mutation(requestUndo, undoArgs(s, recognitionId));
  const beforeRefusals = await ledgerCounts(s);
  expect(beforeRefusals.journals).toBe(beforeRequest.journals);
  expect(await codeOf(s.crossOrgAdmin.mutation(approveUndo, { ...approveArgs(s, recognitionId), orgId: s.otherOrgId }))).toBe(NOT_FOUND);
  expect(await codeOf(s.crossOrgAdmin.mutation(dismissUndo, { orgId: s.otherOrgId, recognitionId }))).toBe(NOT_FOUND);
  expect(await status(s, recognitionId)).toBe("UNDO_PENDING");
  expect(await ledgerCounts(s)).toEqual(beforeRefusals);
});
test("public approval takes the approver from the session: a support session, the requester and a non-finance user are refused", async () => {
  const s = await seed();
  const { recognitionId } = await s.preparer.mutation(requestRecognition, requestArgs(s));
  expect(await codeOf(s.preparer.mutation(approveRecognition, approveArgs(s, recognitionId)))).toBe("PRE_SYSTEM_SECOND_PERSON");
  expect(await codeOf(s.viewer.mutation(approveRecognition, approveArgs(s, recognitionId)))).toBe("FORBIDDEN");
  await supportSession(s, s.reviewerId);
  expect(await codeOf(s.reviewer.mutation(approveRecognition, approveArgs(s, recognitionId)))).toBe("PRE_SYSTEM_AUTHORITY");
  expect(await status(s, recognitionId)).toBe("PENDING");
  expect((await ledgerCounts(s)).journals).toBe(1);
});

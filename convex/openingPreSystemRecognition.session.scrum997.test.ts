// @vitest-environment node
// SCRUM-997 PR B: every state-changing door authenticates the acting person from the session, never from an argument.
// A disabled account and an offboarding member are refused by requireTenantAuth before any state is read or written.
import { afterEach, expect, test, vi } from "vitest";
import { convexTestWithComponents } from "../test-utils/convexTest";
import {
  approveArgs, approveRecognition, approveUndo, codeOf, dismissRecognition, dismissUndo, ledgerCounts, recogniseOnce, requestArgs,
  requestRecognition, requestUndo, seedPreSystem, undoArgs, type Seed,
} from "../test-utils/preSystemRecognitionFixture";
import type { Id } from "./_generated/dataModel";
import schema from "./schema";

afterEach(() => { vi.useRealTimers(); });
async function seed() {
  await import("./accountingOutbox");
  return seedPreSystem(convexTestWithComponents(schema, import.meta.glob("./**/*.*s")));
}

interface Door { userId: Id<"users">; call: () => Promise<unknown> }
/** Each door is set up healthy, so the only thing that can refuse the call is the state of the acting person. */
const DOORS: Array<[string, (s: Seed) => Promise<Door>]> = [
  ["requestRecognition", async (s) => ({ userId: s.preparerId, call: () => s.preparer.mutation(requestRecognition, requestArgs(s)) })],
  ["dismissRecognition", async (s) => {
    const { recognitionId } = await s.preparer.mutation(requestRecognition, requestArgs(s));
    return { userId: s.reviewerId, call: () => s.reviewer.mutation(dismissRecognition, { orgId: s.orgId, recognitionId }) };
  }],
  ["approveRecognition", async (s) => {
    const { recognitionId } = await s.preparer.mutation(requestRecognition, requestArgs(s));
    return { userId: s.reviewerId, call: () => s.reviewer.mutation(approveRecognition, approveArgs(s, recognitionId)) };
  }],
  ["requestUndo", async (s) => {
    const { recognitionId } = await recogniseOnce(s);
    return { userId: s.reviewerId, call: () => s.reviewer.mutation(requestUndo, undoArgs(s, recognitionId)) };
  }],
  ["approveUndo", async (s) => {
    const { recognitionId } = await recogniseOnce(s);
    await s.reviewer.mutation(requestUndo, undoArgs(s, recognitionId));
    return { userId: s.preparerId, call: () => s.preparer.mutation(approveUndo, approveArgs(s, recognitionId)) };
  }],
  ["dismissUndo", async (s) => {
    const { recognitionId } = await recogniseOnce(s);
    await s.reviewer.mutation(requestUndo, undoArgs(s, recognitionId));
    return { userId: s.preparerId, call: () => s.preparer.mutation(dismissUndo, { orgId: s.orgId, recognitionId }) };
  }],
];

test("every state-changing door refuses a disabled account and an offboarding member, and writes nothing", async () => {
  for (const [name, setup] of DOORS) {
    vi.useRealTimers();
    const s = await seed();
    const door = await setup(s);
    const counts = await ledgerCounts(s);
    const rows = await s.t.run((ctx) => ctx.db.query("openingPreSystemRecognitions").collect());
    await s.t.run((ctx) => ctx.db.patch(door.userId, { disabled: true }));
    expect(await codeOf(door.call()), `${name} disabled`).toBe("FORBIDDEN");
    await s.t.run((ctx) => ctx.db.patch(door.userId, { disabled: false }));
    const membership = await s.t.run(async (ctx) => (await ctx.db.query("memberships").collect()).find((row) => row.orgId === s.orgId && row.userId === door.userId));
    if (!membership) throw new Error("Missing membership");
    await s.t.run((ctx) => ctx.db.patch(membership._id, { offboardingStatus: "PENDING_EXTERNAL_REMOVAL" }));
    expect(await codeOf(door.call()), `${name} offboarding`).toBe("UNAUTHORIZED");
    expect(await ledgerCounts(s), `${name} ledger`).toEqual(counts);
    expect(await s.t.run((ctx) => ctx.db.query("openingPreSystemRecognitions").collect()), `${name} rows`).toEqual(rows);
    // Control: the same call succeeds for the same person once the account is healthy again.
    await s.t.run((ctx) => ctx.db.patch(membership._id, { offboardingStatus: undefined }));
    await door.call();
  }
});
test("no door takes the acting person from its arguments: an actorId is rejected by the validator and nothing changes", async () => {
  const s = await seed();
  const { recognitionId } = await s.preparer.mutation(requestRecognition, requestArgs(s));
  const counts = await ledgerCounts(s);
  const smuggled: Record<string, unknown> = { actorId: s.ownerId };
  expect(await codeOf(s.reviewer.mutation(approveRecognition, { ...approveArgs(s, recognitionId), ...smuggled } as never))).toMatch(/Unexpected field `actorId`/);
  expect(await ledgerCounts(s)).toEqual(counts);
  await s.reviewer.mutation(approveRecognition, approveArgs(s, recognitionId));
  expect(await codeOf(s.reviewer.mutation(requestUndo, { ...undoArgs(s, recognitionId), ...smuggled } as never))).toMatch(/Unexpected field `actorId`/);
  await s.reviewer.mutation(requestUndo, undoArgs(s, recognitionId));
  expect(await codeOf(s.preparer.mutation(approveUndo, { ...approveArgs(s, recognitionId), ...smuggled } as never))).toMatch(/Unexpected field `actorId`/);
  expect(await codeOf(s.preparer.mutation(dismissUndo, { orgId: s.orgId, recognitionId, ...smuggled } as never))).toMatch(/Unexpected field `actorId`/);
});
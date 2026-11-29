// @vitest-environment node
// SCRUM-997 PR A: gaps found by mutation proof. Approval re-checks the ceiling and the opening itself with their own
// codes, and the posting engine refuses a recognition command that does not match the stored request, whoever sends it.
import { afterEach, expect, test, vi } from "vitest";
import { convexTestWithComponents } from "../test-utils/convexTest";
import {
  approveArgs, approveRecognition, codeOf, COST, ledgerCounts, requestArgs, requestRecognition, SALES, seedPreSystem, type Seed,
} from "../test-utils/preSystemRecognitionFixture";
import { PRE_SYSTEM_EVENT, PRE_SYSTEM_SOURCE, PRE_SYSTEM_VERSION, preSystemKey } from "./accounting/preSystemRecognition";
import { postAccountingEvent } from "./accounting/postingEngine";
import type { Id } from "./_generated/dataModel";
import schema from "./schema";

afterEach(() => { vi.useRealTimers(); });
async function seed() {
  await import("./accountingOutbox");
  return seedPreSystem(convexTestWithComponents(schema, import.meta.glob("./**/*.*s")));
}

function command(s: Seed, recognitionId: string, overrides: Record<string, unknown> = {}) {
  return { orgId: s.orgId, eventType: PRE_SYSTEM_EVENT, sourceType: PRE_SYSTEM_SOURCE, sourceId: recognitionId, eventVersion: PRE_SYSTEM_VERSION,
    accountingDate: s.asOfDate, occurredAt: Date.now(), currency: "JOD", actorId: s.reviewerId, idempotencyKey: preSystemKey(recognitionId),
    payload: { recognitionId, openingDraftId: String(s.opening._id), salesMinor: SALES, costMinor: COST }, ...overrides };
}
const UNVERIFIED = /could not be verified/;

test("approval re-checks the ceiling at decision time with its own code, and posts nothing", async () => {
  const s = await seed();
  const { recognitionId } = await s.preparer.mutation(requestRecognition, requestArgs(s));
  // The request passed the ceiling; the stored figures now exceed it (11,000,000 margin against 9,974,750).
  await s.t.run((ctx) => ctx.db.patch(recognitionId as Id<"openingPreSystemRecognitions">, { salesMinor: 60_000_000, costMinor: 49_000_000 }));
  const counts = await ledgerCounts(s);
  const args = approveArgs(s, recognitionId, s.reviewerId, { expectedSalesMinor: 60_000_000, expectedCostMinor: 49_000_000 });
  expect(await codeOf(s.t.mutation(approveRecognition, args))).toBe("PRE_SYSTEM_CEILING");
  expect(await ledgerCounts(s)).toEqual(counts);
});

test("approval refuses a request that was made against a different opening, with its own code", async () => {
  const s = await seed();
  const { recognitionId } = await s.preparer.mutation(requestRecognition, requestArgs(s));
  const otherDraft = await s.t.run(async (ctx) => {
    const { _id, _creationTime, ...copy } = s.opening;
    void _id; void _creationTime;
    return ctx.db.insert("openingBalanceDrafts", { ...copy, status: "VOIDED" });
  });
  await s.t.run((ctx) => ctx.db.patch(recognitionId as Id<"openingPreSystemRecognitions">, { openingDraftId: otherDraft }));
  const counts = await ledgerCounts(s);
  expect(await codeOf(s.t.mutation(approveRecognition, approveArgs(s, recognitionId, s.reviewerId)))).toBe("PRE_SYSTEM_NO_OPENING");
  expect(await ledgerCounts(s)).toEqual(counts);
});

test("the posting engine refuses a recognition command with another date, whoever sends it", async () => {
  const s = await seed();
  const { recognitionId } = await s.preparer.mutation(requestRecognition, requestArgs(s));
  const counts = await ledgerCounts(s);
  await expect(s.t.run((ctx) => postAccountingEvent(ctx, command(s, recognitionId, { accountingDate: s.asOfDate + 86_400_000 })))).rejects.toThrow(UNVERIFIED);
  expect(await ledgerCounts(s)).toEqual(counts);
});

test("the posting engine refuses a recognition whose stored figures exceed the ceiling, whoever sends it", async () => {
  const s = await seed();
  const { recognitionId } = await s.preparer.mutation(requestRecognition, requestArgs(s));
  await s.t.run((ctx) => ctx.db.patch(recognitionId as Id<"openingPreSystemRecognitions">, { salesMinor: 60_000_000, costMinor: 49_000_000 }));
  const counts = await ledgerCounts(s);
  const payload = { recognitionId, openingDraftId: String(s.opening._id), salesMinor: 60_000_000, costMinor: 49_000_000 };
  await expect(s.t.run((ctx) => postAccountingEvent(ctx, command(s, recognitionId, { payload })))).rejects.toThrow(UNVERIFIED);
  expect(await ledgerCounts(s)).toEqual(counts);
});

test("the posting engine refuses a recognition command that names no stored request", async () => {
  const s = await seed();
  const { recognitionId } = await s.preparer.mutation(requestRecognition, requestArgs(s));
  const counts = await ledgerCounts(s);
  await s.t.run((ctx) => ctx.db.patch(recognitionId as Id<"openingPreSystemRecognitions">, { status: "DISMISSED" }));
  await expect(s.t.run((ctx) => postAccountingEvent(ctx, command(s, recognitionId)))).rejects.toThrow(UNVERIFIED);
  expect(await ledgerCounts(s)).toEqual(counts);
});

test("the posting engine refuses a recognition command that does not match the stored request, whoever sends it", async () => {
  const s = await seed();
  const { recognitionId } = await s.preparer.mutation(requestRecognition, requestArgs(s));
  const payload = { recognitionId, openingDraftId: String(s.opening._id), salesMinor: SALES, costMinor: COST };
  const mismatches: Array<[string, Record<string, unknown>]> = [
    ["a source id that is not the request's", { sourceId: "not-the-request" }],
    ["an idempotency key that is not the request's", { idempotencyKey: "s997-wrong-key" }],
    ["another currency", { currency: "USD" }],
    ["another organisation than the one that owns the row", { orgId: s.otherOrgId }],
    ["a sales figure that differs from the stored one", { payload: { ...payload, salesMinor: SALES + 1 } }],
    ["a cost figure that differs from the stored one", { payload: { ...payload, costMinor: COST - 1 } }],
  ];
  const counts = await ledgerCounts(s);
  for (const [label, overrides] of mismatches) {
    await expect(s.t.run((ctx) => postAccountingEvent(ctx, command(s, recognitionId, overrides))), label).rejects.toThrow(UNVERIFIED);
  }
  expect(await ledgerCounts(s)).toEqual(counts);
});

test("the posting engine checks the command's currency against both the stored request and the opening", async () => {
  const s = await seed();
  const { recognitionId } = await s.preparer.mutation(requestRecognition, requestArgs(s));
  await s.t.run((ctx) => ctx.db.patch(recognitionId as Id<"openingPreSystemRecognitions">, { currency: "USD" }));
  const counts = await ledgerCounts(s);
  // The command agrees with the opening (JOD) but not with the stored request (USD), and the other way round.
  await expect(s.t.run((ctx) => postAccountingEvent(ctx, command(s, recognitionId, { currency: "JOD" })))).rejects.toThrow(UNVERIFIED);
  await expect(s.t.run((ctx) => postAccountingEvent(ctx, command(s, recognitionId, { currency: "USD" })))).rejects.toThrow(UNVERIFIED);
  expect(await ledgerCounts(s)).toEqual(counts);
});
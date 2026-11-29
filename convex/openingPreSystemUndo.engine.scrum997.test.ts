// @vitest-environment node
// SCRUM-997 PR B: the posting engine refuses an undo command that does not match the stored undo request and the
// recognition's own journal, whoever sends it. A control posts the exact command, so each refusal is for its own cause.
import { afterEach, expect, test, vi } from "vitest";
import { convexTestWithComponents } from "../test-utils/convexTest";
import { ledgerCounts, MARGIN, recogniseOnce, requestUndo, COST, SALES, seedPreSystem, undoArgs, type Seed } from "../test-utils/preSystemRecognitionFixture";
import { PRE_SYSTEM_SOURCE, PRE_SYSTEM_VERSION } from "./accounting/preSystemRecognition";
import { postAccountingEvent } from "./accounting/postingEngine";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx } from "./_generated/server";
import { PRE_SYSTEM_UNDO_EVENT, preSystemUndoKey } from "./utils/preSystemRecognitionProof";
import schema from "./schema";

afterEach(() => { vi.useRealTimers(); });
async function seed() {
  await import("./accountingOutbox");
  return seedPreSystem(convexTestWithComponents(schema, import.meta.glob("./**/*.*s")));
}
const UNVERIFIED = /could not be verified/;
const rowId = (id: string) => id as Id<"openingPreSystemRecognitions">;

/** A recognition that is posted and has an undo waiting, plus the exact command an honest caller would send. */
async function undoWaiting() {
  const s = await seed();
  const { recognitionId } = await recogniseOnce(s);
  await s.reviewer.mutation(requestUndo, undoArgs(s, recognitionId));
  return { s, recognitionId };
}
function command(s: Seed, recognitionId: string, overrides: Record<string, unknown> = {}) {
  return { orgId: s.orgId, eventType: PRE_SYSTEM_UNDO_EVENT, sourceType: PRE_SYSTEM_SOURCE, sourceId: recognitionId, eventVersion: PRE_SYSTEM_VERSION,
    accountingDate: s.asOfDate, occurredAt: Date.now(), currency: "JOD", actorId: s.preparerId, idempotencyKey: preSystemUndoKey(recognitionId),
    payload: { recognitionId, openingDraftId: String(s.opening._id), salesMinor: SALES, costMinor: COST }, ...overrides };
}
const post = (s: Seed, cmd: ReturnType<typeof command>) => s.t.run((ctx) => postAccountingEvent(ctx, cmd));
async function refused(s: Seed, cmd: ReturnType<typeof command>) {
  const counts = await ledgerCounts(s);
  await expect(post(s, cmd)).rejects.toThrow(UNVERIFIED);
  expect(await ledgerCounts(s)).toEqual(counts);
}

test("control: the exact command an honest caller would send posts one mirror journal", async () => {
  const { s, recognitionId } = await undoWaiting();
  const posted = await post(s, command(s, recognitionId));
  expect(posted.journalEntryId).toBeTruthy();
});

test("an undo sent under the recognition's own key is the stored recognition replayed and posts nothing", async () => {
  const { s, recognitionId } = await undoWaiting();
  const counts = await ledgerCounts(s);
  const replay = await post(s, command(s, recognitionId, { idempotencyKey: `opening_pre_system_recognition_${recognitionId}` }));
  expect(replay.alreadyPosted).toBe(true);
  expect(await ledgerCounts(s)).toEqual(counts);
});

test("the engine refuses an undo command with another date, whoever sends it", async () => {
  const { s, recognitionId } = await undoWaiting();
  await refused(s, command(s, recognitionId, { accountingDate: s.asOfDate + 86_400_000 }));
});

test("the engine refuses an undo whose payload amounts differ from the stored request", async () => {
  const { s, recognitionId } = await undoWaiting();
  const payload = { recognitionId, openingDraftId: String(s.opening._id), salesMinor: SALES - 1_000, costMinor: COST - 1_000 };
  await refused(s, command(s, recognitionId, { payload }));
});

test("the engine refuses an undo whose stored request no longer equals the recognition's own journal", async () => {
  const { s, recognitionId } = await undoWaiting();
  // The row now claims a margin that equals the payload but not what was posted: the journal is the proof, not the row.
  await s.t.run((ctx) => ctx.db.patch(rowId(recognitionId), { salesMinor: SALES + MARGIN, costMinor: COST }));
  const payload = { recognitionId, openingDraftId: String(s.opening._id), salesMinor: SALES + MARGIN, costMinor: COST };
  await refused(s, command(s, recognitionId, { payload }));
});

test("the engine refuses an undo of a recognition that is not waiting for an undo decision", async () => {
  const s = await seed();
  const { recognitionId } = await recogniseOnce(s);
  await refused(s, command(s, recognitionId));
});

test("the engine refuses an undo command that names no stored request", async () => {
  const { s, recognitionId } = await undoWaiting();
  await s.t.run((ctx) => ctx.db.patch(rowId(recognitionId), { status: "DISMISSED" }));
  await refused(s, command(s, recognitionId));
});

test("the engine refuses an undo with another key, version or source", async () => {
  const { s, recognitionId } = await undoWaiting();
  await refused(s, command(s, recognitionId, { eventVersion: 2 }));
  await refused(s, command(s, recognitionId, { sourceType: "journalEntries" }));
});

// Defence in depth: the engine's checks overlap on purpose, so each test below changes exactly one thing the engine reads
// (the recognition's own journal or row) while the command stays the one an honest caller would send.
async function tamper(s: Seed, recognitionId: string, edit: (ctx: MutationCtx, row: Doc<"openingPreSystemRecognitions">, lines: Doc<"journalLines">[]) => Promise<void>) {
  await s.t.run(async (ctx) => {
    const row = await ctx.db.get(rowId(recognitionId));
    if (!row?.journalEntryId) throw new Error("Missing recognition journal");
    const journalId = row.journalEntryId;
    const lines = await ctx.db.query("journalLines").withIndex("by_journal_entry", (q) => q.eq("journalEntryId", journalId)).collect();
    await edit(ctx, row, lines);
  });
}

test.each([
  ["margin", (line: Doc<"journalLines">) => line.debitMinor === MARGIN, { debitMinor: MARGIN + 1_000 }],
  ["cost", (line: Doc<"journalLines">) => line.debitMinor === COST, { debitMinor: COST + 1_000 }],
  ["sales", (line: Doc<"journalLines">) => line.creditMinor === SALES, { creditMinor: SALES + 1_000 }],
])("the engine refuses an undo when the recognition's own %s line carries another amount", async (_name, pick, change) => {
  const { s, recognitionId } = await undoWaiting();
  await tamper(s, recognitionId, async (ctx, _row, lines) => {
    const line = lines.find(pick);
    if (!line) throw new Error("Missing line");
    await ctx.db.patch(line._id, change);
  });
  await refused(s, command(s, recognitionId));
});

test("the engine refuses an undo when the recognition's journal has a fourth, empty line", async () => {
  const { s, recognitionId } = await undoWaiting();
  await tamper(s, recognitionId, async (ctx, _row, lines) => {
    const { _id, _creationTime, ...copy } = lines[0];
    await ctx.db.insert("journalLines", { ...copy, lineNumber: 4, debitMinor: 0, creditMinor: 0 });
  });
  await refused(s, command(s, recognitionId));
});

test("the engine refuses an undo when the recognition's journal is no longer POSTED", async () => {
  const { s, recognitionId } = await undoWaiting();
  await tamper(s, recognitionId, async (ctx, row) => { await ctx.db.patch(row.journalEntryId!, { status: "DRAFT" }); });
  await refused(s, command(s, recognitionId));
});

test("the engine refuses an undo when the recognition's journal is dated differently from the command", async () => {
  const { s, recognitionId } = await undoWaiting();
  await tamper(s, recognitionId, async (ctx, row) => { await ctx.db.patch(row.journalEntryId!, { accountingDate: s.asOfDate + 86_400_000 }); });
  await refused(s, command(s, recognitionId));
});

test("the engine refuses an undo whose date is the journal's date but not the stored window's end", async () => {
  const { s, recognitionId } = await undoWaiting();
  await tamper(s, recognitionId, async (ctx, row) => { await ctx.db.patch(row._id, { windowEnd: row.windowEnd + 86_400_000 }); });
  await refused(s, command(s, recognitionId));
});

test("the engine refuses an undo under any key other than the undo key of that recognition", async () => {
  const { s, recognitionId } = await undoWaiting();
  await refused(s, command(s, recognitionId, { idempotencyKey: `opening_pre_system_recognition_undo_other_${recognitionId}` }));
});
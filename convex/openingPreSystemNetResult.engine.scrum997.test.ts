// @vitest-environment node
// SCRUM-997 "net result only": the posting engine refuses a recognition or undo command whose figures do not match the
// stored row's shape and amount, whoever sends it. A control posts the exact command, so each refusal is for its own cause.
import { afterEach, expect, test, vi } from "vitest";
import { convexTestWithComponents } from "../test-utils/convexTest";
import {
  COST, ledgerCounts, NET_RESULT, netRequestArgs, requestArgs, requestRecognition, requestUndo, SALES, seedPreSystem, undoArgs, approveRecognition, netApproveArgs,
  type Seed,
} from "../test-utils/preSystemRecognitionFixture";
import { PRE_SYSTEM_SOURCE, PRE_SYSTEM_VERSION } from "./accounting/preSystemRecognition";
import { postAccountingEvent } from "./accounting/postingEngine";
import type { Id } from "./_generated/dataModel";
import { PRE_SYSTEM_EVENT, PRE_SYSTEM_UNDO_EVENT, preSystemKey, preSystemUndoKey } from "./utils/preSystemRecognitionProof";
import schema from "./schema";

afterEach(() => { vi.useRealTimers(); });
async function seed() {
  await import("./accountingOutbox");
  return seedPreSystem(convexTestWithComponents(schema, import.meta.glob("./**/*.*s")), { provisioned: true });
}
const UNVERIFIED = /could not be verified/;
type Figures = { salesMinor?: number; costMinor?: number; netResultMinor?: number };
const NET: Figures = { netResultMinor: NET_RESULT };
const SALES_COST: Figures = { salesMinor: SALES, costMinor: COST };

function command(s: Seed, eventType: string, recognitionId: string, figures: Figures) {
  const key = eventType === PRE_SYSTEM_EVENT ? preSystemKey(recognitionId) : preSystemUndoKey(recognitionId);
  return { orgId: s.orgId, eventType, sourceType: PRE_SYSTEM_SOURCE, sourceId: recognitionId, eventVersion: PRE_SYSTEM_VERSION, accountingDate: s.asOfDate,
    occurredAt: Date.now(), currency: "JOD", actorId: s.preparerId, idempotencyKey: key,
    payload: { recognitionId, openingDraftId: String(s.opening._id), ...figures } };
}
const post = (s: Seed, cmd: ReturnType<typeof command>) => s.t.run((ctx) => postAccountingEvent(ctx, cmd));
async function refused(s: Seed, cmd: ReturnType<typeof command>) {
  const counts = await ledgerCounts(s);
  await expect(post(s, cmd)).rejects.toThrow(UNVERIFIED);
  expect(await ledgerCounts(s)).toEqual(counts);
}

test("the engine refuses a recognition command whose figures do not match the stored row, in either shape, and accepts the exact command", async () => {
  const s = await seed();
  const net = (await s.preparer.mutation(requestRecognition, netRequestArgs(s))).recognitionId;
  await refused(s, command(s, PRE_SYSTEM_EVENT, net, SALES_COST));
  await refused(s, command(s, PRE_SYSTEM_EVENT, net, { ...NET, ...SALES_COST }));
  await refused(s, command(s, PRE_SYSTEM_EVENT, net, { netResultMinor: NET_RESULT + 1 }));
  await refused(s, command(s, PRE_SYSTEM_EVENT, net, { netResultMinor: 0 }));
  await refused(s, command(s, PRE_SYSTEM_EVENT, net, { netResultMinor: -NET_RESULT }));
  await refused(s, command(s, PRE_SYSTEM_EVENT, net, { salesMinor: SALES }));
  await refused(s, command(s, PRE_SYSTEM_EVENT, net, {}));
  await s.preparer.mutation(approveRecognition, netApproveArgs(s, net)).catch(() => undefined);
  vi.useRealTimers();
  const t = await seed();
  const both = (await t.preparer.mutation(requestRecognition, requestArgs(t))).recognitionId;
  await refused(t, command(t, PRE_SYSTEM_EVENT, both, NET));
  await refused(t, command(t, PRE_SYSTEM_EVENT, both, { ...NET, ...SALES_COST }));
  await refused(t, command(t, PRE_SYSTEM_EVENT, both, { salesMinor: SALES, costMinor: COST + 1 }));
  const posted = await post(t, command(t, PRE_SYSTEM_EVENT, both, SALES_COST));
  expect(posted.journalEntryId).toBeTruthy();
});

test("the engine accepts the exact net-only recognition command and posts two lines", async () => {
  const s = await seed();
  const net = (await s.preparer.mutation(requestRecognition, netRequestArgs(s))).recognitionId;
  const before = await ledgerCounts(s);
  const posted = await post(s, command(s, PRE_SYSTEM_EVENT, net, NET));
  const after = await ledgerCounts(s);
  expect(posted.journalEntryId).toBeTruthy();
  expect(after.journals - before.journals).toBe(1);
  expect(after.lines - before.lines).toBe(2);
});

async function netUndoWaiting() {
  const s = await seed();
  const { recognitionId } = await s.preparer.mutation(requestRecognition, netRequestArgs(s));
  await s.reviewer.mutation(approveRecognition, netApproveArgs(s, recognitionId));
  await s.reviewer.mutation(requestUndo, undoArgs(s, recognitionId));
  return { s, recognitionId };
}

test("the engine refuses an undo command whose figures do not match the stored row, in either shape, and accepts the exact command", async () => {
  const { s, recognitionId } = await netUndoWaiting();
  await refused(s, command(s, PRE_SYSTEM_UNDO_EVENT, recognitionId, SALES_COST));
  await refused(s, command(s, PRE_SYSTEM_UNDO_EVENT, recognitionId, { ...NET, ...SALES_COST }));
  await refused(s, command(s, PRE_SYSTEM_UNDO_EVENT, recognitionId, { netResultMinor: NET_RESULT - 1 }));
  await refused(s, command(s, PRE_SYSTEM_UNDO_EVENT, recognitionId, {}));
  const before = await ledgerCounts(s);
  const posted = await post(s, command(s, PRE_SYSTEM_UNDO_EVENT, recognitionId, NET));
  const after = await ledgerCounts(s);
  expect(posted.journalEntryId).toBeTruthy();
  expect(after.lines - before.lines).toBe(2);
});

test("the engine refuses a sales-and-cost undo command's reverse: a net undo payload for a sales-and-cost row", async () => {
  const s = await seed();
  const { recognitionId } = await s.preparer.mutation(requestRecognition, requestArgs(s));
  await s.reviewer.mutation(approveRecognition, { orgId: s.orgId, recognitionId, expectedSalesMinor: SALES, expectedCostMinor: COST, expectedWindowStart: s.windowStart, expectedWindowEnd: s.windowEnd });
  await s.reviewer.mutation(requestUndo, undoArgs(s, recognitionId));
  await refused(s, command(s, PRE_SYSTEM_UNDO_EVENT, recognitionId, NET));
  await refused(s, command(s, PRE_SYSTEM_UNDO_EVENT, recognitionId, { ...NET, ...SALES_COST }));
  const posted = await post(s, command(s, PRE_SYSTEM_UNDO_EVENT, recognitionId, SALES_COST));
  expect(posted.journalEntryId).toBeTruthy();
});

test("the engine refuses the undo of a net-only recognition whose own journal has a third line, another amount or another account", async () => {
  for (const tamper of ["fourth-line", "amount", "account"] as const) {
    vi.useRealTimers();
    const { s, recognitionId } = await netUndoWaiting();
    await s.t.run(async (ctx) => {
      const row = await ctx.db.get(recognitionId as Id<"openingPreSystemRecognitions">);
      const lines = await ctx.db.query("journalLines").withIndex("by_journal_entry", (q) => q.eq("journalEntryId", row!.journalEntryId!)).collect();
      const credit = lines.find((line) => line.creditMinor > 0)!;
      if (tamper === "fourth-line") {
        const { _id, _creationTime, ...copy } = credit;
        await ctx.db.insert("journalLines", { ...copy, creditMinor: 0, debitMinor: 0 });
      } else if (tamper === "amount") {
        await ctx.db.patch(credit._id, { creditMinor: credit.creditMinor + 1 });
      } else {
        const other = (await ctx.db.query("chartOfAccounts").withIndex("by_org_systemKey", (q) => q.eq("orgId", s.orgId).eq("systemKey", "PRE_SYSTEM_SALES")).take(1))[0]!;
        await ctx.db.patch(credit._id, { accountId: other._id });
      }
    });
    await refused(s, command(s, PRE_SYSTEM_UNDO_EVENT, recognitionId, NET));
  }
});

test("the engine refuses a net-only recognition command once the system account on code 4191 no longer holds that code", async () => {
  const s = await seed();
  const net = (await s.preparer.mutation(requestRecognition, netRequestArgs(s))).recognitionId;
  await s.t.run(async (ctx) => {
    const own = (await ctx.db.query("chartOfAccounts").withIndex("by_org_systemKey", (q) => q.eq("orgId", s.orgId).eq("systemKey", "PRE_SYSTEM_NET_RESULT")).take(1))[0]!;
    await ctx.db.patch(own._id, { systemKey: undefined });
  });
  await refused(s, command(s, PRE_SYSTEM_EVENT, net, NET));
});
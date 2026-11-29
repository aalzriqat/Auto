// @vitest-environment node
// SCRUM-997 PR B: the other doors that could reverse or strand an undo refuse it, coded.
import { afterEach, expect, test, vi } from "vitest";
import { convexTestWithComponents } from "../test-utils/convexTest";
import { codeOf, ledgerCounts, recogniseOnce, seedPreSystem, undoOnce, type Seed } from "../test-utils/preSystemRecognitionFixture";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import schema from "./schema";

afterEach(() => { vi.useRealTimers(); });
async function seed() {
  await import("./accountingOutbox");
  return seedPreSystem(convexTestWithComponents(schema, import.meta.glob("./**/*.*s")));
}
const reverse = (s: Seed, originalEventId: Id<"accountingEvents">, key: string) => s.preparer.mutation(internal.accountingLedger.reverse,
  { orgId: s.orgId, originalEventId, reversalDate: s.asOfDate, reason: "Synthetic generic reversal", idempotencyKey: key });
const voidRequest = (s: Seed) => s.preparer.mutation(api.openingBalanceMaintenance.requestVoid, { orgId: s.orgId, draftId: s.opening._id, reason: "Synthetic void" });
const insertRow = (s: Seed, status: "UNDO_PENDING" | "DISMISSED") => s.t.run((ctx) => ctx.db.insert("openingPreSystemRecognitions", {
  orgId: s.orgId, openingDraftId: s.opening._id, status, salesMinor: 5_000_000, costMinor: 4_000_000, currency: "JOD", windowStart: s.windowStart,
  windowEnd: s.windowEnd, reason: "Synthetic row without ledger activity", requestedBy: s.preparerId, requestedAt: Date.now() }));

test("the generic reversal refuses the undo event, and still refuses the recognition's own event, and changes nothing", async () => {
  const s = await seed();
  const { recognitionId, eventId } = await recogniseOnce(s);
  const undone = await undoOnce(s, recognitionId);
  const counts = await ledgerCounts(s);
  expect(await codeOf(reverse(s, undone.eventId, "s997-reverse-undo"))).toBe("PRE_SYSTEM_NOT_REVERSIBLE");
  expect(await codeOf(reverse(s, eventId, "s997-reverse-original"))).toBe("PRE_SYSTEM_NOT_REVERSIBLE");
  expect(await ledgerCounts(s)).toEqual(counts);
});

test("the explicit void check refuses an UNDO_PENDING row on its own, and a DISMISSED row does not block (rows set up without ledger activity)", async () => {
  // A real undo request always has a posted recognition journal, which the ledger-activity rule refuses first; the rows
  // here carry no journal, so only the explicit status check can answer.
  const control = await seed();
  await insertRow(control, "DISMISSED");
  await voidRequest(control);
  vi.useRealTimers();
  const s = await seed();
  await insertRow(s, "UNDO_PENDING");
  expect(await codeOf(voidRequest(s))).toBe("OPENING_VOID_CONFLICT");
});

test("an UNDONE recognition's journals still block an opening void, through the existing ledger-activity rule rather than a status check", async () => {
  const s = await seed();
  const { recognitionId } = await recogniseOnce(s);
  await undoOnce(s, recognitionId);
  const counts = await ledgerCounts(s);
  expect(await codeOf(voidRequest(s))).toBe("OPENING_VOID_ACTIVITY");
  expect(await ledgerCounts(s)).toEqual(counts);
});

/**
 * SCRUM-1057 PR 1: the pilot switch is enforced by the posting engine itself, not only by the public doors.
 *
 * The switch is NOT mocked here: while MANUAL_JOURNALS_PILOT_DISABLED is true, no internal caller (internal.accountingLedger.post
 * / .reverse) can post or reverse a manual journal, even with an envelope or request the engine's own proofs would accept.
 * Rows are seeded directly with t.run because the doors refuse. The enabled-build suites mock the switch off.
 */
import { describe, expect, test } from "vitest";
import schema from "./schema";
import { internal } from "./_generated/api";
import { manualJournalReversalKey } from "./accounting/manualJournalReversalGuard";
import { dbSnapshot } from "../test-utils/dbSnapshot";
import { expectAppError } from "../test-utils/expectAppError";
import { seedManualJournalWorld } from "../test-utils/manualJournalPilotFixture";
import { MANUAL_JOURNALS_DISABLED_MESSAGE } from "./utils/manualJournalContainment";

const MODULE_GLOB = import.meta.glob("./**/*.*s");
const ALL_TABLES = Object.keys(schema.tables);
const CODE = "MANUAL_JOURNALS_DISABLED";

describe("SCRUM-1057 engine: the pilot switch holds for internal callers", () => {
  test("an internal engine post of an untampered envelope for a pending draft by a second person is refused and writes nothing", async () => {
    const w = await seedManualJournalWorld(MODULE_GLOB, "eng_post_off");
    const draft = (await w.t.run((ctx) => ctx.db.get(w.legacyDraftId)))!;
    const before = await dbSnapshot(w.t, ALL_TABLES);
    await expectAppError(w.asReviewer.mutation(internal.accountingLedger.post, {
      orgId: w.orgId, eventType: "MANUAL_JOURNAL_POSTED", sourceType: "manual", sourceId: String(w.legacyDraftId), eventVersion: 1,
      accountingDate: draft.accountingDate!, occurredAt: Date.now(), currency: "JOD", idempotencyKey: `manual_journal_${w.legacyDraftId}`,
      payload: { draftId: String(w.legacyDraftId), memo: draft.memo, lines: draft.lines.map((l) => ({ ...l })) } as Record<string, unknown>,
    }), CODE, MANUAL_JOURNALS_DISABLED_MESSAGE);
    expect(await dbSnapshot(w.t, ALL_TABLES)).toEqual(before);
    const counts = await w.t.run(async (ctx) => ({
      journals: (await ctx.db.query("journalEntries").take(5)).length,
      events: (await ctx.db.query("accountingEvents").take(5)).length,
      outbox: (await ctx.db.query("pendingAccountingEvents").take(5)).length,
    }));
    expect(counts).toEqual({ journals: 0, events: 0, outbox: 0 });
  });

  test("an internal engine reversal of a posted manual journal with a pending request is refused and writes nothing", async () => {
    const w = await seedManualJournalWorld(MODULE_GLOB, "eng_rev_off");
    const now = Date.now();
    const { eventId, requestId } = await w.t.run(async (ctx) => {
      const journalId = await ctx.db.insert("journalEntries", {
        orgId: w.orgId, journalNumber: "JE-ENG", accountingDate: now, periodId: w.period._id, sourceType: "manual", sourceId: String(w.legacyDraftId),
        category: "MANUAL", memo: "Seeded", status: "POSTED", currency: "JOD", postedBy: w.posterId, postedAt: now, createdAt: now,
      });
      const eventId = await ctx.db.insert("accountingEvents", {
        orgId: w.orgId, eventType: "MANUAL_JOURNAL_POSTED", sourceType: "manual", sourceId: String(w.legacyDraftId), eventVersion: 1,
        idempotencyKey: "eng_rev_event", occurredAt: now, accountingDate: now, currency: "JOD", payload: {}, status: "POSTED",
        journalEntryId: journalId, createdBy: w.posterId, createdAt: now,
      });
      await ctx.db.patch(journalId, { accountingEventId: eventId });
      for (const [i, line] of w.lines.entries()) {
        await ctx.db.insert("journalLines", { orgId: w.orgId, journalEntryId: journalId, lineNumber: i + 1, currency: "JOD", scale: 3, accountingDate: now, ...line });
      }
      const requestId = await ctx.db.insert("manualJournalReversalRequests", {
        orgId: w.orgId, journalEntryId: journalId, eventId, draftId: w.legacyDraftId, status: "PENDING", reversalDate: now, reason: "Engine off",
        idempotencyKey: "eng_rev_key", requestedBy: w.posterId, requestedAt: now,
      });
      return { eventId, requestId };
    });
    const before = await dbSnapshot(w.t, ALL_TABLES);
    await expectAppError(w.asReviewer.mutation(internal.accountingLedger.reverse, {
      orgId: w.orgId, originalEventId: eventId, reversalDate: now, reason: "Engine off", idempotencyKey: manualJournalReversalKey(requestId),
    }), CODE, MANUAL_JOURNALS_DISABLED_MESSAGE);
    expect(await dbSnapshot(w.t, ALL_TABLES)).toEqual(before);
    expect((await w.t.run((ctx) => ctx.db.get(eventId)))?.status).toBe("POSTED");
  });
});

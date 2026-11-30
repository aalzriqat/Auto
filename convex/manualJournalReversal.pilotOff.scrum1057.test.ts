/**
 * SCRUM-1057 stage B: the manual-journal reversal doors are OFF in the shipped build, exactly like create and approve.
 *
 * The pilot switch is NOT mocked here, so this suite fails if MANUAL_JOURNALS_PILOT_DISABLED is flipped without a
 * deliberate change. The enabled-build suite is manualJournalReversal.scrum1057.test.ts.
 */
import { describe, expect, test } from "vitest";
import schema from "./schema";
import { api } from "./_generated/api";
import { dbSnapshot } from "../test-utils/dbSnapshot";
import { expectAppError } from "../test-utils/expectAppError";
import { seedManualJournalWorld } from "../test-utils/manualJournalPilotFixture";
import { MANUAL_JOURNALS_PILOT_DISABLED } from "./utils/pilotSwitches";
import { MANUAL_JOURNALS_DISABLED_MESSAGE } from "./utils/manualJournalContainment";

const MODULE_GLOB = import.meta.glob("./**/*.*s");
const ALL_TABLES = Object.keys(schema.tables);
const CODE = "MANUAL_JOURNALS_DISABLED";

type World = Awaited<ReturnType<typeof seedManualJournalWorld>>;

/** A posted manual journal with its event and one PENDING reversal request, seeded directly because the doors refuse. */
async function seedRequest(w: World) {
  return w.t.run(async (ctx) => {
    const periodId = w.period._id;
    const journalId = await ctx.db.insert("journalEntries", {
      orgId: w.orgId, journalNumber: "JE-OFF", accountingDate: Date.now(), periodId, sourceType: "manual", sourceId: "off",
      category: "MANUAL", memo: "Off", status: "POSTED", currency: "JOD", postedBy: w.posterId, postedAt: Date.now(), createdAt: Date.now(),
    });
    const eventId = await ctx.db.insert("accountingEvents", {
      orgId: w.orgId, eventType: "MANUAL_JOURNAL_POSTED", sourceType: "manual", sourceId: String(w.legacyDraftId), eventVersion: 1,
      idempotencyKey: "off_event", occurredAt: Date.now(), accountingDate: Date.now(), currency: "JOD", payload: {}, status: "POSTED",
      journalEntryId: journalId, createdBy: w.posterId, createdAt: Date.now(),
    });
    const requestId = await ctx.db.insert("manualJournalReversalRequests", {
      orgId: w.orgId, journalEntryId: journalId, eventId, draftId: w.legacyDraftId, status: "PENDING", reversalDate: Date.now(), reason: "Off",
      idempotencyKey: "off_key", requestedBy: w.posterId, requestedAt: Date.now(),
    });
    return { journalId, requestId };
  });
}

describe("SCRUM-1057 stage B: the reversal doors are off in the shipped build", () => {
  test("the shipped default is ON", () => {
    expect(MANUAL_JOURNALS_PILOT_DISABLED).toBe(true);
  });

  test("request, approve and dismiss are each refused with the coded reason and write nothing", async () => {
    const w = await seedManualJournalWorld(MODULE_GLOB, "rev_off");
    const { journalId, requestId } = await seedRequest(w);
    const before = await dbSnapshot(w.t, ALL_TABLES);
    await expectAppError(w.asPoster.mutation(api.manualJournalReversal.requestManualJournalReversal, {
      orgId: w.orgId, journalEntryId: journalId, reversalDate: Date.now(), reason: "Off", idempotencyKey: "off_new",
    }), CODE, MANUAL_JOURNALS_DISABLED_MESSAGE);
    await expectAppError(w.asReviewer.mutation(api.manualJournalReversal.approveManualJournalReversal, { orgId: w.orgId, requestId }), CODE, MANUAL_JOURNALS_DISABLED_MESSAGE);
    await expectAppError(w.asReviewer.mutation(api.manualJournalReversal.dismissManualJournalReversal, { orgId: w.orgId, requestId }), CODE, MANUAL_JOURNALS_DISABLED_MESSAGE);
    expect(await dbSnapshot(w.t, ALL_TABLES)).toEqual(before);
    expect((await w.t.run((ctx) => ctx.db.get(requestId)))?.status).toBe("PENDING");
  });

  test("approve by the requester is refused with the pilot-off reason, before any other refusal", async () => {
    const w = await seedManualJournalWorld(MODULE_GLOB, "rev_off2");
    const { requestId } = await seedRequest(w);
    const before = await dbSnapshot(w.t, ALL_TABLES);
    await expectAppError(w.asPoster.mutation(api.manualJournalReversal.approveManualJournalReversal, { orgId: w.orgId, requestId }), CODE, MANUAL_JOURNALS_DISABLED_MESSAGE);
    expect(await dbSnapshot(w.t, ALL_TABLES)).toEqual(before);
  });
});

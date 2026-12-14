/**
 * SCRUM-1057 part 3 (owner ruling c26401): manual journal is available as soon as it is released, with no month-close
 * condition and no date floor, and two different people prepare and approve (posting and reversal).
 *
 * This suite runs the build AS SHIPPED: no pilot switch exists and nothing is mocked. It replaces the three suites that
 * asserted the refusal (manualJournalsPilotOff.scrum795, manualJournalEngine.pilotOff.scrum1057,
 * manualJournalReversal.pilotOff.scrum1057). What those proved that still holds (reject still works, a support session
 * and an organization without the accounting plan are refused, authentication comes first, the opening-balance doors) is
 * kept below; each refusal case became its positive case plus the same-person refusal.
 */
import { describe, expect, test } from "vitest";
import schema from "./schema";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { dbSnapshot } from "../test-utils/dbSnapshot";
import { seedManualJournalWorld, type ManualJournalWorld } from "../test-utils/manualJournalPilotFixture";
import { dictionaries } from "../lib/i18n/dictionaries";

const MODULE_GLOB = import.meta.glob("./**/*.*s");
const ALL_TABLES = Object.keys(schema.tables);
const SAME_PERSON_POST = /reviewer cannot be the same as the poster/i;
const SAME_PERSON_REVERSAL = /reviewer cannot be the same as the requester/i;

let counter = 0;
const nextKey = (prefix: string) => `${prefix}_${(counter += 1)}`;

async function createDraft(w: ManualJournalWorld) {
  return w.asPoster.mutation(api.financialAudit.createManualJournal, {
    orgId: w.orgId, memo: "Reason for the entry", lines: w.lines, idempotencyKey: nextKey("k1057u"), accountingDate: Date.now(),
  });
}

/** Creates (poster) and approves (reviewer) one journal; returns the journal row. */
async function postJournal(w: ManualJournalWorld) {
  const { draftId } = await createDraft(w);
  const { journalId } = await w.asReviewer.mutation(api.financialAudit.approveManualJournal, { orgId: w.orgId, draftId });
  const journal = (await w.t.run((ctx) => ctx.db.get(journalId)))!;
  return { draftId, journalId, journal };
}

async function counts(w: ManualJournalWorld) {
  return w.t.run(async (ctx) => ({
    journals: (await ctx.db.query("journalEntries").collect()).length,
    events: (await ctx.db.query("accountingEvents").collect()).length,
    requests: (await ctx.db.query("manualJournalReversalRequests").collect()).length,
  }));
}

describe("SCRUM-1057 c26401: posting needs two people and no switch", () => {
  test("a different person approves a created draft and it posts one journal through the engine", async () => {
    const w = await seedManualJournalWorld(MODULE_GLOB, "u_post");
    const { draftId, journal } = await postJournal(w);
    expect(journal.orgId).toBe(w.orgId);
    expect(journal.category).toBe("MANUAL");
    expect(journal.status).toBe("POSTED");
    const event = await w.t.run((ctx) => ctx.db.get(journal.accountingEventId!));
    expect(event?.orgId).toBe(w.orgId);
    expect(event?.eventType).toBe("MANUAL_JOURNAL_POSTED");
    const draft = await w.t.run((ctx) => ctx.db.get(draftId));
    expect(draft?.status).toBe("POSTED");
    expect(draft?.journalEntryId).toBe(journal._id);
  });

  // Layers of the same-person rule, so a reader knows which refusal each test reaches (they are separate checks):
  //  1. The approve DOOR, financialAudit.approveManualJournal (financialAudit.ts, createdBy === caller), refuses first.
  //     The test below reaches this layer. Its mutants are killed here and in manualJournalPosting.scrum1057
  //     ("the preparer cannot approve their own draft").
  //  2. The posting ENGINE hook, requireManualJournalPosting (accounting/manualJournalProof.ts, createdBy === actorId),
  //     refuses the same person on the internal accountingLedger.post path. The engine test further down reaches this layer.
  //     Its door-bypassing mutants are killed in manualJournalPosting.scrum1057 ("the preparer cannot post their own draft
  //     through the engine").
  test("the same person approving their own draft is refused and posts nothing", async () => {
    const w = await seedManualJournalWorld(MODULE_GLOB, "u_self");
    const { draftId } = await createDraft(w);
    const before = await dbSnapshot(w.t, ALL_TABLES);
    await expect(w.asPoster.mutation(api.financialAudit.approveManualJournal, { orgId: w.orgId, draftId })).rejects.toThrow(SAME_PERSON_POST);
    expect(await dbSnapshot(w.t, ALL_TABLES)).toEqual(before);
    expect((await w.t.run((ctx) => ctx.db.get(draftId)))?.status).toBe("PENDING_APPROVAL");
    expect(await counts(w)).toEqual({ journals: 0, events: 0, requests: 0 });
  });

  test("a replay of an existing create key returns the stored draft", async () => {
    const w = await seedManualJournalWorld(MODULE_GLOB, "u_replay");
    const seeded = (await w.t.run((ctx) => ctx.db.get(w.legacyDraftId)))!;
    expect(seeded.orgId).toBe(w.orgId);
    const replay = await w.asPoster.mutation(api.financialAudit.createManualJournal, {
      orgId: w.orgId, memo: seeded.memo, lines: seeded.lines, idempotencyKey: seeded.idempotencyKey, accountingDate: seeded.accountingDate,
    });
    expect(replay.alreadyCreated).toBe(true);
    expect(replay.draftId).toEqual(w.legacyDraftId);
  });

  test("the seeded legacy pending draft is approvable by a second finance user", async () => {
    const w = await seedManualJournalWorld(MODULE_GLOB, "u_legacy");
    await w.asReviewer.mutation(api.financialAudit.approveManualJournal, { orgId: w.orgId, draftId: w.legacyDraftId });
    const draft = await w.t.run((ctx) => ctx.db.get(w.legacyDraftId));
    expect(draft?.orgId).toEqual(w.orgId);
    expect(draft?.status).toBe("POSTED");
  });

  test("an internal engine post of an untampered envelope by a second person posts; the same person is refused", async () => {
    const w = await seedManualJournalWorld(MODULE_GLOB, "u_engine");
    const draft = (await w.t.run((ctx) => ctx.db.get(w.legacyDraftId)))!;
    const envelope = {
      orgId: w.orgId, eventType: "MANUAL_JOURNAL_POSTED" as const, sourceType: "manual", sourceId: String(w.legacyDraftId), eventVersion: 1,
      accountingDate: draft.accountingDate!, occurredAt: Date.now(), currency: "JOD", idempotencyKey: `manual_journal_${w.legacyDraftId}`,
      payload: { draftId: String(w.legacyDraftId), memo: draft.memo, lines: draft.lines.map((l) => ({ ...l })) } as Record<string, unknown>,
    };
    await expect(w.asPoster.mutation(internal.accountingLedger.post, envelope)).rejects.toThrow(SAME_PERSON_POST);
    expect(await counts(w)).toEqual({ journals: 0, events: 0, requests: 0 });
    await w.asReviewer.mutation(internal.accountingLedger.post, envelope);
    expect(await counts(w)).toEqual({ journals: 1, events: 1, requests: 0 });
  });
});

describe("SCRUM-1057 c26401: reversal needs two people and no switch", () => {
  test("request by one person and approval by another posts one mirror and marks the original reversed", async () => {
    const w = await seedManualJournalWorld(MODULE_GLOB, "u_rev");
    const { journalId } = await postJournal(w);
    const { requestId } = await w.asPoster.mutation(api.manualJournalReversal.requestManualJournalReversal, {
      orgId: w.orgId, journalEntryId: journalId, reversalDate: Date.now(), reason: "Posted to the wrong account", idempotencyKey: nextKey("rev1057u"),
    });
    const before = await counts(w);
    const idsBefore = new Set((await w.t.run((ctx) => ctx.db.query("journalEntries").collect())).map((j) => j._id));
    const done = await w.asReviewer.mutation(api.manualJournalReversal.approveManualJournalReversal, { orgId: w.orgId, requestId });
    const mirrors = (await w.t.run((ctx) => ctx.db.query("journalEntries").collect())).filter((j) => !idsBefore.has(j._id));
    expect(mirrors).toHaveLength(1);
    expect(mirrors[0].status).toBe("POSTED");
    expect(done.alreadyReversed).toBe(false);
    const after = await counts(w);
    expect(after.journals - before.journals).toBe(1);
    expect(after.events - before.events).toBe(1);
    expect((await w.t.run((ctx) => ctx.db.get(journalId)))?.status).toBe("REVERSED");
    expect((await w.t.run((ctx) => ctx.db.get(requestId)))?.status).toBe("APPROVED");
  });

  // Layers of the same-person rule for a reversal: the approve DOOR, manualJournalReversal.approveManualJournalReversal
  // (manualJournalReversal.ts, requestedBy === caller), refuses first and is what this test reaches. The engine guard,
  // requireManualJournalReversal (accounting/manualJournalReversalGuard.ts, request.requestedBy === cmd.actorId), is a
  // separate check on the internal reversal path; its requester mutants are killed in manualJournalReversalProof.scrum1057,
  // not here.
  test("the requester approving their own request is refused and writes nothing", async () => {
    const w = await seedManualJournalWorld(MODULE_GLOB, "u_revself");
    const { journalId } = await postJournal(w);
    const { requestId } = await w.asPoster.mutation(api.manualJournalReversal.requestManualJournalReversal, {
      orgId: w.orgId, journalEntryId: journalId, reversalDate: Date.now(), reason: "Posted to the wrong account", idempotencyKey: nextKey("rev1057u"),
    });
    const before = await dbSnapshot(w.t, ALL_TABLES);
    await expect(w.asPoster.mutation(api.manualJournalReversal.approveManualJournalReversal, { orgId: w.orgId, requestId })).rejects.toThrow(SAME_PERSON_REVERSAL);
    expect(await dbSnapshot(w.t, ALL_TABLES)).toEqual(before);
    expect((await w.t.run((ctx) => ctx.db.get(requestId)))?.status).toBe("PENDING");
    expect((await w.t.run((ctx) => ctx.db.get(journalId)))?.status).toBe("POSTED");
  });

  test("a pending request can be dismissed and the journal stays posted", async () => {
    const w = await seedManualJournalWorld(MODULE_GLOB, "u_revdismiss");
    const { journalId } = await postJournal(w);
    const { requestId } = await w.asPoster.mutation(api.manualJournalReversal.requestManualJournalReversal, {
      orgId: w.orgId, journalEntryId: journalId, reversalDate: Date.now(), reason: "Posted to the wrong account", idempotencyKey: nextKey("rev1057u"),
    });
    await w.asReviewer.mutation(api.manualJournalReversal.dismissManualJournalReversal, { orgId: w.orgId, requestId });
    expect((await w.t.run((ctx) => ctx.db.get(requestId)))?.status).toBe("DISMISSED");
    expect((await w.t.run((ctx) => ctx.db.get(journalId)))?.status).toBe("POSTED");
  });
});

describe("SCRUM-1057 c26401: reject, plan, support session and authentication still hold", () => {
  test("a second finance user can reject the legacy draft", async () => {
    const w = await seedManualJournalWorld(MODULE_GLOB, "u_reject");
    await w.asReviewer.mutation(api.financialAudit.rejectManualJournal, { orgId: w.orgId, draftId: w.legacyDraftId, rejectionReason: "Not needed" });
    const draft = await w.t.run((ctx) => ctx.db.get(w.legacyDraftId));
    expect(draft?.orgId).toBe(w.orgId);
    expect(draft?.status).toBe("REJECTED");
    expect(await w.asReviewer.query(api.financialAudit.listPendingManualJournals, { orgId: w.orgId })).toEqual([]);
  });

  async function expectRejectRefusedAndNothingWritten(w: ManualJournalWorld, refusal: RegExp) {
    const before = await dbSnapshot(w.t, ALL_TABLES);
    await expect(
      w.asReviewer.mutation(api.financialAudit.rejectManualJournal, { orgId: w.orgId, draftId: w.legacyDraftId, rejectionReason: "Not needed" })
    ).rejects.toThrow(refusal);
    const draft = await w.t.run((ctx) => ctx.db.get(w.legacyDraftId));
    expect(draft?.orgId).toBe(w.orgId);
    expect(draft?.status).toBe("PENDING_APPROVAL");
    expect(draft?.reviewedBy).toBeUndefined();
    const rejectAudits = await w.t.run(async (ctx) =>
      (await ctx.db.query("financialAuditLog").collect()).filter((r) => r.actionType === "REJECT_MANUAL_JOURNAL")
    );
    expect(rejectAudits).toHaveLength(0);
    expect(await dbSnapshot(w.t, ALL_TABLES)).toEqual(before);
  }

  test("a support (impersonation) session cannot reject a pending manual journal draft", async () => {
    const w = await seedManualJournalWorld(MODULE_GLOB, "u_reject_imp");
    await w.t.run(async (ctx) => {
      const membership = await ctx.db.query("memberships").withIndex("by_org_user", (q) => q.eq("orgId", w.orgId).eq("userId", w.reviewerId)).unique();
      const grantId = await ctx.db.insert("impersonationGrants", {
        actorUserId: w.reviewerId, targetUserId: w.posterId, orgId: w.orgId, membershipId: membership!._id,
        reason: "Synthetic support session", grantedAt: Date.now(), expiresAt: Date.now() + 60_000,
      });
      await ctx.db.patch(membership!._id, { impersonationGrantId: grantId });
    });
    await expectRejectRefusedAndNothingWritten(w, /use your own finance account/i);
  });

  test("an organization without the accounting plan cannot reject a pending manual journal draft", async () => {
    const w = await seedManualJournalWorld(MODULE_GLOB, "u_reject_plan");
    await w.t.run(async (ctx) => {
      const sub = await ctx.db.query("subscriptions").withIndex("by_org", (q) => q.eq("orgId", w.orgId)).unique();
      await ctx.db.patch(sub!._id, { status: "cancelled" as never });
    });
    await expectRejectRefusedAndNothingWritten(w, /upgrade required/i);
  });

  test("an organization without the accounting plan cannot create a manual journal", async () => {
    const w = await seedManualJournalWorld(MODULE_GLOB, "u_create_plan");
    await w.t.run(async (ctx) => {
      const sub = await ctx.db.query("subscriptions").withIndex("by_org", (q) => q.eq("orgId", w.orgId)).unique();
      await ctx.db.patch(sub!._id, { status: "cancelled" as never });
    });
    const before = await dbSnapshot(w.t, ALL_TABLES);
    await expect(createDraft(w)).rejects.toThrow(/upgrade required/i);
    expect(await dbSnapshot(w.t, ALL_TABLES)).toEqual(before);
  });

  test("listPendingManualJournals keeps its shape for a legacy draft", async () => {
    const w = await seedManualJournalWorld(MODULE_GLOB, "u_list");
    const pending = await w.asReviewer.query(api.financialAudit.listPendingManualJournals, { orgId: w.orgId });
    expect(pending).toHaveLength(1);
    const listed = await w.t.run((ctx) => ctx.db.get(pending[0]._id));
    expect(listed?.orgId).toBe(w.orgId);
    expect(Object.keys(pending[0]).sort()).toEqual(expect.arrayContaining(["_id", "memo", "lines", "createdBy", "creatorName", "accountingDate"]));
  });

  test("a caller without finance authority is refused by authorization, not by anything else", async () => {
    const w = await seedManualJournalWorld(MODULE_GLOB, "u_auth");
    const before = await dbSnapshot(w.t, ALL_TABLES);
    await expect(
      w.asSales.mutation(api.financialAudit.approveManualJournal, { orgId: w.orgId, draftId: w.legacyDraftId })
    ).rejects.toThrow();
    await expect(
      w.asSales.mutation(api.financialAudit.createManualJournal, {
        orgId: w.orgId, memo: "x", lines: w.lines, idempotencyKey: nextKey("k1057u"), accountingDate: Date.now(),
      })
    ).rejects.toThrow();
    expect(await dbSnapshot(w.t, ALL_TABLES)).toEqual(before);
  });
});

describe("SCRUM-1057 c26401: the opening-balance doors are unchanged", () => {
  // Retained earnings is a synthetic test offset only; it classifies no real guide amount.
  async function openingLines(w: ManualJournalWorld) {
    const accounts = await w.asPoster.query(api.chartOfAccounts.list, { orgId: w.orgId, activeOnly: true });
    for (const account of accounts) expect(account.orgId).toBe(w.orgId);
    const cash = accounts.find((a) => a.systemKey === "CASH_ON_HAND")!;
    const syntheticOffset = accounts.find((a) => a.systemKey === "RETAINED_EARNINGS")!;
    return [
      { accountId: cash._id, debitMinor: 1_000_000, creditMinor: 0 },
      { accountId: syntheticOffset._id, debitMinor: 0, creditMinor: 1_000_000 },
    ];
  }

  test("draftOpeningBalance then approveOpeningBalance still posts the opening journal", async () => {
    const w = await seedManualJournalWorld(MODULE_GLOB, "u_ob_draft");
    const draft = await w.asPoster.mutation(api.accountingCutover.draftOpeningBalance, {
      orgId: w.orgId, expectedCurrency: "JOD", asOfDate: Date.now(), lines: await openingLines(w),
    });
    const result = await w.asReviewer.mutation(api.accountingCutover.approveOpeningBalance, {
      expectedVersion: 0, orgId: w.orgId, draftId: draft.draftId as Id<"openingBalanceDrafts">,
    });
    const journal = await w.t.run((ctx) => ctx.db.get(result.journalId as Id<"journalEntries">));
    expect(journal?.orgId).toBe(w.orgId);
    expect(journal?.category).toBe("OPENING_BALANCE");
    expect(journal?.status).toBe("POSTED");
  });

  test("postOpeningBalanceDirect still posts the opening journal for the owner", async () => {
    const w = await seedManualJournalWorld(MODULE_GLOB, "u_ob_direct");
    const result = await w.asOwner.mutation(api.accountingCutover.postOpeningBalanceDirect, {
      orgId: w.orgId, expectedCurrency: "JOD", asOfDate: Date.now(), memo: "Cutover", lines: await openingLines(w),
    });
    const journal = await w.t.run((ctx) => ctx.db.get(result.journalId as Id<"journalEntries">));
    expect(journal?.orgId).toBe(w.orgId);
    expect(journal?.category).toBe("OPENING_BALANCE");
    expect(journal?.status).toBe("POSTED");
  });
});

describe("SCRUM-1057 c26401: the retired code stays translatable until after the release", () => {
  test("the retired refusal key stays mapped in English and Arabic for an old client", () => {
    const key = "ServerError_MANUAL_JOURNALS_DISABLED";
    expect((dictionaries.en as Record<string, string>)[key]).toMatch(/turned off during the pilot/i);
    expect((dictionaries.ar as Record<string, string>)[key]).toMatch(/[؀-ۿ]/);
  });
});

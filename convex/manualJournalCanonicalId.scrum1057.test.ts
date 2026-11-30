/**
 * NON-PILOT-CERTIFYING: opens the manual-journal doors by mocking the pilot switch off (SCRUM-1057; the switch stays on in the shipped build).
 *
 * SCRUM-1057 PR 1 remediation batch 2: a draft's journal is bound to the CANONICAL draft id (Seat 2 B3), an internally
 * posted draft converges at approve instead of stranding (round 2), and rejection looks at the event family (R3).
 *
 * convex-test's `normalizeId` returns the string unchanged or null, so a second spelling cannot arise on its own. The
 * helper the hook calls (utils/manualJournalDraftId) is stood in for here: the text "alias:<id>" normalizes to <id>,
 * which is what a real backend does when it accepts a second (legacy) spelling of one id. Everything else is real.
 */
import { describe, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { seedManualJournalWorld } from "../test-utils/manualJournalPilotFixture";

vi.mock("./utils/pilotSwitches", async (importOriginal) => ({ ...(await importOriginal<typeof import("./utils/pilotSwitches")>()), MANUAL_JOURNALS_PILOT_DISABLED: false }));
vi.mock("./utils/manualJournalDraftId", async (importOriginal) => {
  const real = await importOriginal<typeof import("./utils/manualJournalDraftId")>();
  return { ...real, canonicalManualJournalDraftId: (ctx: never, raw: string) => real.canonicalManualJournalDraftId(ctx, raw.replace(/^alias:/, "")) };
});

const MODULE_GLOB = import.meta.glob("./**/*.*s");
const EVENT = "MANUAL_JOURNAL_POSTED";

async function world(tag: string) {
  const w = await seedManualJournalWorld(MODULE_GLOB, tag);
  const accounts = await w.asPoster.query(api.chartOfAccounts.list, { orgId: w.orgId });
  const bankControl = accounts.find((a) => a.systemKey === "BANK_ACCOUNT")!;
  const restricted = accounts.find((a) => !a.allowManualPosting && a.systemKey !== "BANK_ACCOUNT" && a.active)!;
  const bank = await w.t.run((ctx) => ctx.db.insert("bankAccounts", {
    orgId: w.orgId, name: "Bank JOD", currency: "JOD", openingBalanceMinor: 0, openingBalanceDate: Date.now(),
    isActive: true, isReconciliationTarget: false, createdBy: w.posterId, createdAt: Date.now(), updatedAt: Date.now(),
  }));
  return { ...w, bankControl, restricted, bank };
}
type W = Awaited<ReturnType<typeof world>>;

let counter = 0;
async function createDraft(w: W) {
  counter += 1;
  return w.asPoster.mutation(api.financialAudit.createManualJournal, {
    orgId: w.orgId, memo: "Reason for the entry", idempotencyKey: `kc1057_${counter}`, accountingDate: Date.now(),
    lines: [
      { accountId: w.bankControl._id, bankAccountId: w.bank, debitMinor: 7_000, creditMinor: 0, description: "Cash in" },
      { accountId: w.restricted._id, debitMinor: 0, creditMinor: 7_000, description: "Source" },
    ],
  } as never);
}

/** The envelope for a draft; each of the three places the hook compares the id can be given another spelling. */
async function envelope(w: W, draftId: Id<"manualJournalDrafts">, spell: { payload?: string; source?: string; key?: string } = {}) {
  const draft = (await w.t.run((ctx) => ctx.db.get(draftId)))!;
  return {
    orgId: w.orgId, eventType: EVENT, sourceType: "manual", sourceId: spell.source ?? String(draftId), eventVersion: 1,
    accountingDate: draft.accountingDate!, occurredAt: Date.now(), currency: "JOD", idempotencyKey: `manual_journal_${spell.key ?? draftId}`,
    payload: { draftId: spell.payload ?? String(draftId), memo: draft.memo, lines: draft.lines.map((l) => ({ ...l })) } as Record<string, unknown>,
  };
}

async function counts(w: W) {
  return w.t.run(async (ctx) => ({
    journals: (await ctx.db.query("journalEntries").collect()).length,
    events: (await ctx.db.query("accountingEvents").collect()).length,
    posts: (await ctx.db.query("financialAuditLog").collect()).filter((a) => a.actionType === "POST_MANUAL_JOURNAL").length,
  }));
}
const approve = (w: W, draftId: Id<"manualJournalDrafts">, as: "asPoster" | "asReviewer" = "asReviewer") =>
  w[as].mutation(api.financialAudit.approveManualJournal, { orgId: w.orgId, draftId });

describe("SCRUM-1057 (Seat 2 B3): the hook binds the envelope to the canonical draft id", () => {
  const spellings: Array<[string, (alias: string) => { payload?: string; source?: string; key?: string }]> = [
    ["everywhere", (a) => ({ payload: a, source: a, key: a })],
    ["only in the payload", (a) => ({ payload: a })],
    ["only as the source id", (a) => ({ source: a })],
    ["only in the idempotency key", (a) => ({ key: a })],
  ];
  test.each(spellings)("a second spelling of the draft id %s is refused, posts nothing, and leaves the draft pending", async (_where, spell) => {
    const w = await world("c1");
    const { draftId } = await createDraft(w);
    await expect(w.asReviewer.mutation(internal.accountingLedger.post, await envelope(w, draftId, spell(`alias:${draftId}`))))
      .rejects.toThrow(/could not be verified/i);
    expect(await counts(w)).toEqual({ journals: 0, events: 0, posts: 0 });
    expect((await w.t.run((ctx) => ctx.db.get(draftId)))?.status).toBe("PENDING_APPROVAL");
  });

  test("control: the canonical spelling still posts", async () => {
    const w = await world("c2");
    const { draftId } = await createDraft(w);
    const out = await w.asReviewer.mutation(internal.accountingLedger.post, await envelope(w, draftId));
    expect(out.alreadyPosted).toBe(false);
    expect((await counts(w)).journals).toBe(1);
  });
});

describe("SCRUM-1057 (round 2): a draft whose journal was posted internally converges at approve", () => {
  const strandings: Array<[string, (w: W) => Promise<unknown>]> = [
    ["the period closed", (w) => w.t.run((ctx) => ctx.db.patch(w.period._id, { status: "CLOSED" }))],
    ["a bank of the draft was deactivated", (w) => w.t.run((ctx) => ctx.db.patch(w.bank, { isActive: false }))],
  ];
  test.each(strandings)("after %s, approve adopts the internal journal, posts nothing, and a reversal request is accepted", async (_title, strand) => {
    const w = await world("c3");
    const { draftId } = await createDraft(w);
    const posted = await w.asReviewer.mutation(internal.accountingLedger.post, await envelope(w, draftId));
    await strand(w);
    const done = await approve(w, draftId);
    expect(done.journalId).toBe(posted.journalEntryId);
    expect(await w.t.run((ctx) => ctx.db.get(draftId))).toMatchObject({ status: "POSTED", journalEntryId: posted.journalEntryId!, reviewedBy: w.reviewerId });
    expect(await counts(w)).toEqual({ journals: 1, events: 1, posts: 1 });
    const draft = (await w.t.run((ctx) => ctx.db.get(draftId)))!;
    const asked = await w.asPoster.mutation(api.manualJournalReversal.requestManualJournalReversal, {
      orgId: w.orgId, journalEntryId: posted.journalEntryId!, reversalDate: draft.accountingDate!, reason: "Posted in error", idempotencyKey: "rev_c3",
    });
    expect(asked.alreadyRequested).toBe(false);
  });

  test.each([
    ["event type", { eventType: "OTHER_FAMILY_EVENT" }],
    ["source type", { sourceType: "other" }],
    ["source id", { sourceId: "x" }],
  ])("an event under the draft's key that differs in its %s is not adopted: approve refuses and writes nothing", async (_title, over) => {
    const w = await world("c4");
    const { draftId } = await createDraft(w);
    await w.t.run((ctx) => ctx.db.insert("accountingEvents", {
      orgId: w.orgId, eventType: EVENT, sourceType: "manual", sourceId: String(draftId), eventVersion: 1, idempotencyKey: `manual_journal_${draftId}`,
      occurredAt: Date.now(), accountingDate: Date.now(), currency: "JOD", payload: {}, status: "POSTED", createdBy: w.posterId, createdAt: Date.now(), ...over,
    } as never));
    await w.t.run((ctx) => ctx.db.patch(w.period._id, { status: "CLOSED" }));
    await expect(approve(w, draftId)).rejects.toThrow(/held by another accounting event/i);
    expect(await w.t.run((ctx) => ctx.db.get(draftId))).toMatchObject({ status: "PENDING_APPROVAL" });
    expect(await counts(w)).toEqual({ journals: 0, events: 1, posts: 0 });
  });

  test("an event of the draft's own family that is REVERSED is adopted too", async () => {
    const w = await world("c7");
    const { draftId } = await createDraft(w);
    const posted = await w.asReviewer.mutation(internal.accountingLedger.post, await envelope(w, draftId));
    const eventId = (await w.t.run((ctx) => ctx.db.get(posted.journalEntryId!)))!.accountingEventId!;
    await w.t.run((ctx) => ctx.db.patch(eventId, { status: "REVERSED" }));
    await w.t.run((ctx) => ctx.db.patch(w.period._id, { status: "CLOSED" }));
    expect((await approve(w, draftId)).journalId).toBe(posted.journalEntryId);
    expect((await w.t.run((ctx) => ctx.db.get(draftId)))?.status).toBe("POSTED");
  });

  test.each([
    ["PENDING", true],
    ["FAILED", true],
    ["POSTED", false],
  ])("an own-family event that is %s (journal kept: %s) is not adopted: approve takes its normal path", async (status, keepJournal) => {
    const w = await world("c8");
    const { draftId } = await createDraft(w);
    const posted = await w.asReviewer.mutation(internal.accountingLedger.post, await envelope(w, draftId));
    const eventId = (await w.t.run((ctx) => ctx.db.get(posted.journalEntryId!)))!.accountingEventId!;
    await w.t.run((ctx) => ctx.db.patch(eventId, { status: status as "PENDING", ...(keepJournal ? {} : { journalEntryId: undefined }) }));
    await w.t.run((ctx) => ctx.db.patch(w.period._id, { status: "CLOSED" }));
    await expect(approve(w, draftId)).rejects.toThrow(/period covering .* is CLOSED/i);
    expect((await w.t.run((ctx) => ctx.db.get(draftId)))?.status).toBe("PENDING_APPROVAL");
  });

  test("control: a draft nothing has posted is approved normally, once", async () => {
    const w = await world("c9");
    const { draftId } = await createDraft(w);
    const done = await approve(w, draftId);
    expect(await w.t.run((ctx) => ctx.db.get(draftId))).toMatchObject({ status: "POSTED", journalEntryId: done.journalId });
    expect(await counts(w)).toEqual({ journals: 1, events: 1, posts: 1 });
  });

  test("the preparer still cannot approve after the internal post", async () => {
    const w = await world("c5");
    const { draftId } = await createDraft(w);
    await w.asReviewer.mutation(internal.accountingLedger.post, await envelope(w, draftId));
    await expect(approve(w, draftId, "asPoster")).rejects.toThrow(/cannot be the same as the poster/i);
    expect((await w.t.run((ctx) => ctx.db.get(draftId)))?.status).toBe("PENDING_APPROVAL");
  });
});

describe("SCRUM-1057 (round 2, R3): rejection looks at the event family", () => {
  test("an event of another family under the draft's key does not stop the rejection", async () => {
    const w = await world("c6");
    const { draftId } = await createDraft(w);
    await w.t.run((ctx) => ctx.db.insert("accountingEvents", {
      orgId: w.orgId, eventType: "OTHER_FAMILY_EVENT", sourceType: "manual", sourceId: String(draftId), eventVersion: 1, idempotencyKey: `manual_journal_${draftId}`,
      occurredAt: Date.now(), accountingDate: Date.now(), currency: "JOD", payload: {}, status: "POSTED", createdBy: w.posterId, createdAt: Date.now(),
    } as never));
    await w.asReviewer.mutation(api.financialAudit.rejectManualJournal, { orgId: w.orgId, draftId, rejectionReason: "Not needed" });
    expect((await w.t.run((ctx) => ctx.db.get(draftId)))?.status).toBe("REJECTED");
  });
});

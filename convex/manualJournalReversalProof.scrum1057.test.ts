/**
 * NON-PILOT-CERTIFYING: opens the manual-journal doors by mocking the pilot switch off (SCRUM-1057 stage B; the switch stays on in the shipped build).
 *
 * SCRUM-1057 PR 1 remediation (round 1): the engine's mirror rule (the mirror of a manual journal is never reversed again) and the
 * dismiss guard (a request whose mirror the engine already posted is never dismissed), each proved conjunct by conjunct.
 * The helpers repeat those of manualJournalReversal.scrum1057.test.ts so that file stays under the size cap.
 */
import { describe, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { manualJournalReversalKey } from "./accounting/manualJournalReversalGuard";
import { incrementAccountSnapshot } from "./accounting/accountSnapshots";
import { seedManualJournalWorld } from "../test-utils/manualJournalPilotFixture";
vi.mock("./utils/pilotSwitches", async (importOriginal) => ({ ...(await importOriginal<typeof import("./utils/pilotSwitches")>()), MANUAL_JOURNALS_PILOT_DISABLED: false }));

const MODULE_GLOB = import.meta.glob("./**/*.*s");
const YEAR = new Date().getUTCFullYear();
const JOURNAL_DATE = Date.UTC(YEAR, 0, 10);
const REVERSAL_DATE = Date.UTC(YEAR, 0, 15);

async function world(tag: string) {
  const w = await seedManualJournalWorld(MODULE_GLOB, tag);
  const accounts = await w.asPoster.query(api.chartOfAccounts.list, { orgId: w.orgId });
  const bankControl = accounts.find((a) => a.systemKey === "BANK_ACCOUNT")!;
  const other = accounts.find((a) => !a.allowManualPosting && a.systemKey !== "BANK_ACCOUNT" && a.active)!;
  // Through the public door so the bank's balance aggregate exists (a raw insert leaves the book balance unavailable).
  const bank = await w.asOwner.mutation(api.bankAccounts.create, {
    orgId: w.orgId, name: "Bank JOD", currency: "JOD", openingBalanceMinor: 0, openingBalanceDate: Date.now(), isReconciliationTarget: true,
  });
  return { ...w, accounts, bankControl, other, bank };
}
type W = Awaited<ReturnType<typeof world>>;

let counter = 0;
const nextKey = (prefix: string) => `${prefix}_${(counter += 1)}`;

/** Creates (poster) and approves (reviewer) one bank-line manual journal; returns the ids the reversal door needs. */
async function postJournal(w: W) {
  const { draftId } = await w.asPoster.mutation(api.financialAudit.createManualJournal, {
    orgId: w.orgId, memo: "Reason for the entry", idempotencyKey: nextKey("k1057b"), accountingDate: JOURNAL_DATE,
    lines: [
      { accountId: w.bankControl._id, bankAccountId: w.bank, debitMinor: 7_000, creditMinor: 0, description: "Cash in" },
      { accountId: w.other._id, debitMinor: 0, creditMinor: 7_000, description: "Source" },
    ],
  });
  const { journalId } = await w.asReviewer.mutation(api.financialAudit.approveManualJournal, { orgId: w.orgId, draftId });
  const journal = await w.t.run((ctx) => ctx.db.get(journalId));
  return { draftId, journalId, eventId: journal!.accountingEventId! };
}
type Posted = Awaited<ReturnType<typeof postJournal>>;

const REASON = "Posted to the wrong account";
function request(w: W, journalId: Id<"journalEntries">, over: Record<string, unknown> = {}, as: "asPoster" | "asReviewer" = "asPoster") {
  return w[as].mutation(api.manualJournalReversal.requestManualJournalReversal, {
    orgId: w.orgId, journalEntryId: journalId, reversalDate: REVERSAL_DATE, reason: REASON, idempotencyKey: nextKey("rev1057"), ...over,
  } as never);
}
const approve = (w: W, requestId: Id<"manualJournalReversalRequests">, as: "asPoster" | "asReviewer" = "asReviewer") =>
  w[as].mutation(api.manualJournalReversal.approveManualJournalReversal, { orgId: w.orgId, requestId });
const dismiss = (w: W, requestId: Id<"manualJournalReversalRequests">, as: "asPoster" | "asReviewer" = "asReviewer") =>
  w[as].mutation(api.manualJournalReversal.dismissManualJournalReversal, { orgId: w.orgId, requestId });

/** A requested reversal: journal posted, one pending request by the poster. */
async function requested(w: W) {
  const posted = await postJournal(w);
  const { requestId } = await request(w, posted.journalId);
  return { ...posted, requestId };
}

async function counts(w: W) {
  return w.t.run(async (ctx) => ({
    journals: (await ctx.db.query("journalEntries").collect()).length,
    events: (await ctx.db.query("accountingEvents").collect()).length,
    lines: (await ctx.db.query("journalLines").collect()).length,
    audit: (await ctx.db.query("financialAuditLog").collect()).length,
  }));
}
async function requestRows(w: W) {
  return w.t.run((ctx) => ctx.db.query("manualJournalReversalRequests").collect());
}

/** A POSTED event of another family (not a manual journal) with a two-line journal, seeded directly. */
async function seedOtherFamily(w: W) {
  return w.t.run(async (ctx) => {
    const now = Date.now();
    const eventId = await ctx.db.insert("accountingEvents", {
      orgId: w.orgId, eventType: "SCRUM1057_CONTROL", sourceType: "scrum1057Test", sourceId: "control-1", eventVersion: 1,
      idempotencyKey: "scrum1057-control-1", occurredAt: now, accountingDate: JOURNAL_DATE, currency: "JOD", payload: {}, status: "POSTED",
      createdBy: w.posterId, createdAt: now,
    });
    const journalId = await ctx.db.insert("journalEntries", {
      orgId: w.orgId, accountingEventId: eventId, journalNumber: "JE-CONTROL", accountingDate: JOURNAL_DATE, periodId: w.period._id,
      sourceType: "scrum1057Test", sourceId: "control-1", category: "SYSTEM", memo: "Control", status: "POSTED", currency: "JOD",
      postedBy: w.posterId, postedAt: now, createdAt: now,
    });
    await ctx.db.patch(eventId, { journalEntryId: journalId });
    const specs = [{ accountId: w.other._id, debitMinor: 300, creditMinor: 0 }, { accountId: w.accounts.find((a) => a.systemKey === "PARTNER_CAPITAL")!._id, debitMinor: 0, creditMinor: 300 }];
    for (const [i, s] of specs.entries()) {
      await ctx.db.insert("journalLines", { orgId: w.orgId, journalEntryId: journalId, lineNumber: i + 1, currency: "JOD", scale: 3, accountingDate: JOURNAL_DATE, ...s });
      await incrementAccountSnapshot(ctx, { orgId: w.orgId, accountId: s.accountId, currency: "JOD", periodId: w.period._id, debitMinor: s.debitMinor, creditMinor: s.creditMinor });
    }
    return { eventId, journalId };
  });
}

describe("SCRUM-1057 D4: the engine mirror rule (reverseAccountingEvent)", () => {
  const viaLedger = (w: W, eventId: Id<"accountingEvents">, over: Record<string, unknown> = {}, as: "asPoster" | "asReviewer" = "asReviewer") =>
    w[as].mutation(internal.accountingLedger.reverse, { orgId: w.orgId, originalEventId: eventId, reversalDate: REVERSAL_DATE, reason: REASON, idempotencyKey: nextKey("ledger1057"), ...over });

  // Seat 2 B1: the mirror of a manual journal is a JOURNAL_REVERSAL event, so the manual-journal guard returned at once for it
  // and reversing the mirror put the journal back with no second person.
  test("reversing the mirror of a reversed manual journal is refused for every caller and posts nothing", async () => {
    const w = await world("d4m1");
    const { draftId, journalId, eventId, requestId } = await requested(w);
    const done = await approve(w, requestId);
    const before = await counts(w);
    await expect(viaLedger(w, done.reversalEventId, { reversalDate: JOURNAL_DATE })).rejects.toThrow(/mirror of a manual journal cannot be reversed/i);
    await expect(viaLedger(w, done.reversalEventId, { reversalDate: JOURNAL_DATE }, "asPoster")).rejects.toThrow(/mirror of a manual journal cannot be reversed/i);
    expect(await counts(w)).toEqual(before);
    expect((await w.t.run((ctx) => ctx.db.get(eventId)))?.status).toBe("REVERSED");
    expect((await w.t.run((ctx) => ctx.db.get(done.reversalEventId)))?.status).toBe("POSTED");
    expect((await w.t.run((ctx) => ctx.db.get(journalId)))?.status).toBe("REVERSED");
    expect((await w.t.run((ctx) => ctx.db.get(draftId)))?.reversalRequestId).toBe(requestId);
  });

  test("control: the mirror of another event family can still be reversed (R1 -> R2)", async () => {
    const w = await world("d4m2");
    const { eventId } = await seedOtherFamily(w);
    const r1 = await viaLedger(w, eventId);
    const r2 = await viaLedger(w, r1.reversalEventId, { reversalDate: JOURNAL_DATE });
    expect(r2.alreadyReversed).toBe(false);
    expect((await w.t.run((ctx) => ctx.db.get(r1.reversalEventId)))?.status).toBe("REVERSED");
  });
});

describe("SCRUM-1057 (Seat 2 B2, reversal side): a request whose mirror the engine already posted", () => {
  const viaLedgerDerived = (w: W, eventId: Id<"accountingEvents">, requestId: Id<"manualJournalReversalRequests">) =>
    w.asReviewer.mutation(internal.accountingLedger.reverse, {
      orgId: w.orgId, originalEventId: eventId, reversalDate: REVERSAL_DATE, reason: REASON, idempotencyKey: manualJournalReversalKey(requestId),
    });

  test("dismissing the request after the engine reversed the journal under the derived key is refused, and approve then converges", async () => {
    const w = await world("d4n1");
    const { draftId, eventId, requestId } = await requested(w);
    const direct = await viaLedgerDerived(w, eventId, requestId);
    const before = await counts(w);
    await expect(dismiss(w, requestId)).rejects.toThrow(/already been reversed and the request cannot be dismissed/i);
    expect((await requestRows(w))[0].status).toBe("PENDING");
    const done = await approve(w, requestId);
    expect(done).toMatchObject({ reversalEventId: direct.reversalEventId, reversalJournalEntryId: direct.reversalJournalEntryId });
    expect(await w.t.run((ctx) => ctx.db.get(requestId))).toMatchObject({ status: "APPROVED", reversalEventId: direct.reversalEventId, reversalJournalEntryId: direct.reversalJournalEntryId });
    expect((await w.t.run((ctx) => ctx.db.get(draftId)))?.reversalRequestId).toBe(requestId);
    const after = await counts(w);
    expect(after.journals).toBe(before.journals);
    expect(after.events).toBe(before.events);
  });

  test("control: a request nothing has reversed can still be dismissed", async () => {
    const w = await world("d4n2");
    const { requestId } = await requested(w);
    await dismiss(w, requestId);
    expect((await requestRows(w))[0].status).toBe("DISMISSED");
  });

  // Conjunct-level tests for the guards above: each seeds the one state in which only that condition decides the outcome.
  const seedEvent = (w: W, over: Record<string, unknown>) => w.t.run((ctx) => ctx.db.insert("accountingEvents", {
    orgId: w.orgId, eventType: "JOURNAL_REVERSAL", sourceType: "scrum1057Test", sourceId: nextKey("seeded_source"), eventVersion: 1,
    idempotencyKey: nextKey("seeded_key"), occurredAt: Date.now(), accountingDate: JOURNAL_DATE, currency: "JOD", payload: {}, status: "POSTED",
    createdBy: w.posterId, createdAt: Date.now(), ...over,
  } as never));

  test("a mirror event holding the derived key refuses the dismissal even while the original still reads POSTED", async () => {
    const w = await world("d4n3");
    const { eventId, requestId } = await requested(w);
    await seedEvent(w, { idempotencyKey: manualJournalReversalKey(requestId), reversalOfEventId: eventId });
    await expect(dismiss(w, requestId)).rejects.toThrow(/request cannot be dismissed/i);
    expect((await requestRows(w))[0].status).toBe("PENDING");
  });

  test("an original that is already REVERSED refuses the dismissal even when no event holds the derived key", async () => {
    const w = await world("d4n4");
    const { eventId, requestId } = await requested(w);
    await w.t.run((ctx) => ctx.db.patch(eventId, { status: "REVERSED" }));
    await expect(dismiss(w, requestId)).rejects.toThrow(/request cannot be dismissed/i);
    expect((await requestRows(w))[0].status).toBe("PENDING");
  });

  test.each([
    ["an event of another type", () => ({ eventType: "SCRUM1057_OTHER" })],
    ["a mirror of another event", (other: Id<"accountingEvents">) => ({ reversalOfEventId: other })],
  ])("%s under the derived key does not stop the dismissal", async (_title, over) => {
    const w = await world("d4n5");
    const { eventId, requestId } = await requested(w);
    const other = (await seedOtherFamily(w)).eventId;
    await seedEvent(w, { idempotencyKey: manualJournalReversalKey(requestId), reversalOfEventId: eventId, ...over(other) });
    await dismiss(w, requestId);
    expect((await requestRows(w))[0].status).toBe("DISMISSED");
  });

  test.each([
    ["another organization's manual journal event", async (w: W) => w.t.run(async (ctx) => {
      const org = await ctx.db.insert("organizations", { name: "Other", createdAt: Date.now() });
      return ctx.db.insert("accountingEvents", {
        orgId: org, eventType: "MANUAL_JOURNAL_POSTED", sourceType: "manual", sourceId: "x", eventVersion: 1, idempotencyKey: "foreign_manual", occurredAt: Date.now(),
        accountingDate: JOURNAL_DATE, currency: "JOD", payload: {}, status: "POSTED", createdBy: w.posterId, createdAt: Date.now(),
      });
    })],
    ["a missing event", async (w: W) => w.t.run(async (ctx) => {
      const id = await ctx.db.insert("accountingEvents", {
        orgId: w.orgId, eventType: "MANUAL_JOURNAL_POSTED", sourceType: "manual", sourceId: "y", eventVersion: 1, idempotencyKey: "gone_manual", occurredAt: Date.now(),
        accountingDate: JOURNAL_DATE, currency: "JOD", payload: {}, status: "POSTED", createdBy: w.posterId, createdAt: Date.now(),
      });
      await ctx.db.delete(id);
      return id;
    })],
  ])("a mirror whose original is %s is not refused by the manual-journal mirror rule", async (_title, target) => {
    const w = await world("d4m3");
    const { eventId } = await seedOtherFamily(w);
    const targetId = await target(w);
    await w.t.run((ctx) => ctx.db.patch(eventId, { eventType: "JOURNAL_REVERSAL", reversalOfEventId: targetId }));
    const done = await w.asReviewer.mutation(internal.accountingLedger.reverse, {
      orgId: w.orgId, originalEventId: eventId, reversalDate: JOURNAL_DATE, reason: REASON, idempotencyKey: nextKey("ledger1057"),
    });
    expect(done.alreadyReversed).toBe(false);
  });
  test("an event that is not a mirror is not refused by the mirror rule even if it points at a manual journal event", async () => {
    const w = await world("d4m4");
    const { eventId: manualEventId } = await postJournal(w);
    const { eventId } = await seedOtherFamily(w);
    await w.t.run((ctx) => ctx.db.patch(eventId, { reversalOfEventId: manualEventId }));
    const done = await w.asReviewer.mutation(internal.accountingLedger.reverse, {
      orgId: w.orgId, originalEventId: eventId, reversalDate: JOURNAL_DATE, reason: REASON, idempotencyKey: nextKey("ledger1057"),
    });
    expect(done.alreadyReversed).toBe(false);
  });
});

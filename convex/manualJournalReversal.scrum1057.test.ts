/**
 * NON-PILOT-CERTIFYING: opens the manual-journal doors by mocking the pilot switch off (SCRUM-1057 stage B; the switch stays on in the shipped build).
 *
 * SCRUM-1057 PR 1 stage B (ADR D4): a posted manual journal is undone only by one mirrored journal, requested by one
 * finance person and approved by another, through requestManualJournalReversal / approveManualJournalReversal /
 * dismissManualJournalReversal. `reverseAccountingEvent` refuses a manual journal for every other caller.
 *
 * Double approve is proven serially; it rests on Convex mutations being serializable, not on a race test.
 * Ledger, bank and snapshot proofs go through the public mutations (triggers fire only through ./functions).
 */
import { describe, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import type { MutationCtx } from "./_generated/server";
import { reverseAccountingEvent } from "./accounting/reversals";
import { manualJournalReversalKey } from "./accounting/manualJournalReversalGuard";
import { incrementAccountSnapshot } from "./accounting/accountSnapshots";
import { seedManualJournalWorld } from "../test-utils/manualJournalPilotFixture";

vi.mock("./utils/pilotSwitches", async (importOriginal) => ({ ...(await importOriginal<typeof import("./utils/pilotSwitches")>()), MANUAL_JOURNALS_PILOT_DISABLED: false }));

const MODULE_GLOB = import.meta.glob("./**/*.*s");
const YEAR = new Date().getUTCFullYear();
const JOURNAL_DATE = Date.UTC(YEAR, 0, 10);
const REVERSAL_DATE = Date.UTC(YEAR, 0, 15);
const AS_OF = Date.UTC(YEAR, 11, 31);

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
async function linesOf(w: W, journalId: Id<"journalEntries">) {
  return w.t.run((ctx) => ctx.db.query("journalLines").withIndex("by_journal_entry", (q) => q.eq("journalEntryId", journalId)).collect());
}
async function setImpersonation(w: W, userId: Id<"users">) {
  await w.t.run(async (ctx) => {
    const membership = await ctx.db.query("memberships").withIndex("by_org_user", (q) => q.eq("orgId", w.orgId).eq("userId", userId)).unique();
    const grantId = await ctx.db.insert("impersonationGrants", {
      actorUserId: userId, targetUserId: userId, orgId: w.orgId, membershipId: membership!._id,
      reason: "Synthetic support session", grantedAt: Date.now(), expiresAt: Date.now() + 600_000,
    });
    await ctx.db.patch(membership!._id, { impersonationGrantId: grantId });
  });
}
async function matchStatementLine(w: W, journalId: Id<"journalEntries">) {
  const [line] = await linesOf(w, journalId);
  await w.t.run((ctx) => ctx.db.insert("bankStatementLines", {
    orgId: w.orgId, bankAccountId: w.bank, importBatchId: "b1", statementDate: JOURNAL_DATE, description: "Matched", amountMinor: 7_000,
    status: "MATCHED", matchedJournalLineId: line._id, matchedAt: Date.now(), matchedBy: w.posterId, createdAt: Date.now(), createdBy: w.posterId,
  }));
}

describe("SCRUM-1057 D4: request then approve posts one mirror", () => {
  test("request then approve posts one mirror that nets the ledger, the snapshots and the bank to zero", async () => {
    const w = await world("d4a");
    const { journalId, eventId, requestId } = await requested(w);
    expect((await w.asOwner.query(api.bankAccounts.getBookBalance, { orgId: w.orgId, asOf: AS_OF }))?.balanceMinor).toBe(7_000);
    const snapshotNetOf = async (id: Id<"chartOfAccounts">) => (await w.t.run((ctx) => ctx.db.query("accountBalanceSnapshots").collect()))
      .filter((s) => s.accountId === id).reduce((n, s) => n + s.runningDebitMinor - s.runningCreditMinor, 0);
    expect(await snapshotNetOf(w.bankControl._id)).toBe(7_000); // control: the posted journal really moved the snapshot
    const before = await counts(w);
    const done = await approve(w, requestId);
    expect(done.alreadyReversed).toBe(false);
    const after = await counts(w);
    expect(after.journals - before.journals).toBe(1);
    expect(after.events - before.events).toBe(1);
    const original = await linesOf(w, journalId);
    const mirror = await linesOf(w, done.reversalJournalEntryId);
    expect(mirror).toHaveLength(original.length);
    const net = new Map<string, number>();
    for (const l of [...original, ...mirror]) net.set(String(l.accountId), (net.get(String(l.accountId)) ?? 0) + l.debitMinor - l.creditMinor);
    expect([...net.values()]).toEqual([0, 0]);
    const snapshots = await w.t.run((ctx) => ctx.db.query("accountBalanceSnapshots").collect());
    const snapshotNet = snapshots.filter((s) => s.accountId === w.bankControl._id || s.accountId === w.other._id).reduce((n, s) => n + s.runningDebitMinor - s.runningCreditMinor, 0);
    expect(snapshotNet).toBe(0);
    // Per account too (rows are sharded, so net per account rather than per row).
    for (const id of [w.bankControl._id, w.other._id]) {
      expect(snapshots.filter((s) => s.accountId === id).reduce((n, s) => n + s.runningDebitMinor - s.runningCreditMinor, 0)).toBe(0);
    }
    expect(await w.asOwner.query(api.bankAccounts.getBookBalance, { orgId: w.orgId, asOf: AS_OF })).toMatchObject({ status: "OK", balanceMinor: 0, unattributedLineCount: 0 });
    expect((await w.t.run((ctx) => ctx.db.get(eventId)))?.reversedByEventId).toBe(done.reversalEventId);
  });

  test("the mirror is category REVERSAL on the reversal date, copies each line's bank, and marks the original and the draft reversed", async () => {
    const w = await world("d4b");
    const { journalId, eventId, draftId, requestId } = await requested(w);
    const done = await approve(w, requestId);
    const rows = await w.t.run(async (ctx) => ({
      original: await ctx.db.get(journalId), mirror: await ctx.db.get(done.reversalJournalEntryId),
      event: await ctx.db.get(eventId), draft: await ctx.db.get(draftId), req: await ctx.db.get(requestId),
    }));
    expect(rows.mirror).toMatchObject({ category: "REVERSAL", accountingDate: REVERSAL_DATE, reversalOfJournalEntryId: journalId, status: "POSTED" });
    expect(rows.original).toMatchObject({ status: "REVERSED", reversedByJournalEntryId: done.reversalJournalEntryId });
    expect(rows.event).toMatchObject({ status: "REVERSED", reversedByEventId: done.reversalEventId });
    const mirrorBank = (await linesOf(w, done.reversalJournalEntryId)).find((l) => l.accountId === w.bankControl._id);
    expect(mirrorBank).toMatchObject({ bankAccountId: w.bank, debitMinor: 0, creditMinor: 7_000 });
    expect(rows.req).toMatchObject({ status: "APPROVED", decidedBy: w.reviewerId, reversalEventId: done.reversalEventId, reversalJournalEntryId: done.reversalJournalEntryId });
    expect(rows.draft?.reversalRequestId).toBe(requestId);
    const audit = await w.t.run((ctx) => ctx.db.query("financialAuditLog").collect());
    expect(audit.map((a) => a.actionType)).toEqual(expect.arrayContaining(["REQUEST_MANUAL_JOURNAL_REVERSAL", "REVERSE_MANUAL_JOURNAL"]));
    expect(audit.filter((a) => a.actionType === "REVERSE_MANUAL_JOURNAL")[0]).toMatchObject({ actorId: w.reviewerId, resourceId: String(done.reversalJournalEntryId) });
  });
});

describe("SCRUM-1057 D4: who may use the door", () => {
  test("the requester cannot approve their own request", async () => {
    const w = await world("d4c");
    const { requestId } = await requested(w);
    const before = await counts(w);
    await expect(approve(w, requestId, "asPoster")).rejects.toThrow(/cannot be the same as the requester/i);
    expect(await counts(w)).toEqual(before);
    expect((await requestRows(w))[0].status).toBe("PENDING");
  });

  test("a support (impersonation) session is refused at request, approve and dismiss", async () => {
    const w = await world("d4d");
    const { journalId, requestId } = await requested(w);
    await setImpersonation(w, w.reviewerId);
    const before = await counts(w);
    await expect(request(w, journalId, {}, "asReviewer")).rejects.toThrow(/use your own finance account/i);
    await expect(approve(w, requestId)).rejects.toThrow(/use your own finance account/i);
    await expect(dismiss(w, requestId)).rejects.toThrow(/use your own finance account/i);
    expect(await counts(w)).toEqual(before);
    expect((await requestRows(w))[0].status).toBe("PENDING");
  });

  test("an organization without the accounting plan is refused at request, approve and dismiss", async () => {
    const w = await world("d4e");
    const { journalId, requestId } = await requested(w);
    await w.t.run(async (ctx) => {
      const sub = await ctx.db.query("subscriptions").withIndex("by_org", (q) => q.eq("orgId", w.orgId)).unique();
      await ctx.db.patch(sub!._id, { status: "cancelled" as never });
    });
    const before = await counts(w);
    await expect(request(w, journalId)).rejects.toThrow(/upgrade required/i);
    await expect(approve(w, requestId)).rejects.toThrow(/upgrade required/i);
    await expect(dismiss(w, requestId)).rejects.toThrow(/upgrade required/i);
    expect(await counts(w)).toEqual(before);
  });

  test("a member without manage:finance is refused at request, approve and dismiss", async () => {
    const w = await world("d4f");
    const { journalId, requestId } = await requested(w);
    const before = await counts(w);
    await expect(w.asSales.mutation(api.manualJournalReversal.requestManualJournalReversal, { orgId: w.orgId, journalEntryId: journalId, reversalDate: REVERSAL_DATE, reason: REASON, idempotencyKey: "perm_1" })).rejects.toThrow(/forbidden/i);
    await expect(w.asSales.mutation(api.manualJournalReversal.approveManualJournalReversal, { orgId: w.orgId, requestId })).rejects.toThrow(/forbidden/i);
    await expect(w.asSales.mutation(api.manualJournalReversal.dismissManualJournalReversal, { orgId: w.orgId, requestId })).rejects.toThrow(/forbidden/i);
    expect(await counts(w)).toEqual(before);
  });
});

describe("SCRUM-1057 D4: tenancy", () => {
  async function foreignOrg(w: W) {
    return w.t.run(async (ctx) => {
      const other = await ctx.db.insert("organizations", { name: "Other", createdAt: Date.now() });
      const role = await ctx.db.insert("roles", { orgId: other, name: "Finance", permissions: ["manage:finance", "view:finance"] });
      await ctx.db.insert("memberships", { orgId: other, userId: w.reviewerId, roleId: role });
      await ctx.db.insert("subscriptions", { orgId: other, plan: "professional", status: "active", createdAt: Date.now(), updatedAt: Date.now() });
      return other;
    });
  }

  test("a journal of another organization is refused at request", async () => {
    const w = await world("d4g");
    const { journalId } = await postJournal(w);
    const other = await foreignOrg(w);
    await expect(w.asReviewer.mutation(api.manualJournalReversal.requestManualJournalReversal, { orgId: other, journalEntryId: journalId, reversalDate: REVERSAL_DATE, reason: REASON, idempotencyKey: "foreign_1" })).rejects.toThrow(/not found in this organization/i);
    expect(await requestRows(w)).toHaveLength(0);
  });

  test("a request of another organization is refused at approve and dismiss", async () => {
    const w = await world("d4h");
    const { requestId } = await requested(w);
    const other = await foreignOrg(w);
    const before = await counts(w);
    await expect(w.asReviewer.mutation(api.manualJournalReversal.approveManualJournalReversal, { orgId: other, requestId })).rejects.toThrow(/reversal request not found in this organization/i);
    await expect(w.asReviewer.mutation(api.manualJournalReversal.dismissManualJournalReversal, { orgId: other, requestId })).rejects.toThrow(/not found in this organization/i);
    expect(await counts(w)).toEqual(before);
    expect((await requestRows(w))[0].status).toBe("PENDING");
  });
});

describe("SCRUM-1057 D4: rules", () => {
  test("a reversal date before the original's accounting date is refused", async () => {
    const w = await world("d4i");
    const { journalId } = await postJournal(w);
    await expect(request(w, journalId, { reversalDate: JOURNAL_DATE - 1 })).rejects.toThrow(/before the journal's accounting date/i);
    await expect(request(w, journalId, { reversalDate: Number.NaN })).rejects.toThrow();
    expect(await requestRows(w)).toHaveLength(0);
    await expect(request(w, journalId, { reversalDate: JOURNAL_DATE })).resolves.toMatchObject({ alreadyRequested: false });
  });

  test("a reversal date in a CLOSED period is refused by the engine at approve and posts nothing", async () => {
    const w = await world("d4j");
    const { requestId } = await requested(w);
    await w.t.run((ctx) => ctx.db.patch(w.period._id, { status: "CLOSED" }));
    const before = await counts(w);
    await expect(approve(w, requestId)).rejects.toThrow(/clos/i);
    expect(await counts(w)).toEqual(before);
    expect((await requestRows(w))[0]).toMatchObject({ status: "PENDING" });
  });

  test("a reason is required and is at most 500 characters after trimming", async () => {
    const w = await world("d4k");
    const { journalId } = await postJournal(w);
    await expect(request(w, journalId, { reason: "   " })).rejects.toThrow(/reason/i);
    await expect(request(w, journalId, { reason: "x".repeat(501) })).rejects.toThrow(/reason/i);
    expect(await requestRows(w)).toHaveLength(0);
    await expect(request(w, journalId, { reason: `  ${"x".repeat(500)}  ` })).resolves.toMatchObject({ alreadyRequested: false });
    expect((await requestRows(w))[0].reason).toBe("x".repeat(500));
  });

  test("a statement-matched line refuses the request", async () => {
    const w = await world("d4l");
    const { journalId } = await postJournal(w);
    await matchStatementLine(w, journalId);
    await expect(request(w, journalId)).rejects.toThrow(/unmatch the bank statement lines/i);
    expect(await requestRows(w)).toHaveLength(0);
  });

  test("a match that appears after the request refuses the approval and posts nothing", async () => {
    const w = await world("d4m");
    const { journalId, requestId } = await requested(w);
    await matchStatementLine(w, journalId);
    const before = await counts(w);
    await expect(approve(w, requestId)).rejects.toThrow(/unmatch the bank statement lines/i);
    expect(await counts(w)).toEqual(before);
    expect((await requestRows(w))[0].status).toBe("PENDING");
  });

  test("approving twice posts one mirror and returns the stored result", async () => {
    const w = await world("d4n");
    const { requestId } = await requested(w);
    const first = await approve(w, requestId);
    const afterFirst = await counts(w);
    const second = await approve(w, requestId);
    expect(second).toMatchObject({ reversalEventId: first.reversalEventId, reversalJournalEntryId: first.reversalJournalEntryId, alreadyReversed: true });
    expect(await counts(w)).toEqual(afterFirst);
  });

  test("a second request for an already reversed journal is refused", async () => {
    const w = await world("d4o");
    const { journalId, requestId } = await requested(w);
    await approve(w, requestId);
    await expect(request(w, journalId)).rejects.toThrow(/already been reversed/i);
    expect(await requestRows(w)).toHaveLength(1);
  });

  test("two pending requests for one journal are refused, and the same key with the same content replays the first", async () => {
    const w = await world("d4p");
    const { journalId } = await postJournal(w);
    const first = await request(w, journalId, { idempotencyKey: "rev_same_key" });
    await expect(request(w, journalId, { idempotencyKey: "rev_other_key" })).rejects.toThrow(/already waiting for approval/i);
    await expect(request(w, journalId, { idempotencyKey: "rev_same_key" })).resolves.toMatchObject({ requestId: first.requestId, alreadyRequested: true });
    await expect(request(w, journalId, { idempotencyKey: "rev_same_key", reason: "A different reason" })).rejects.toThrow(/idempotency key/i);
    expect(await requestRows(w)).toHaveLength(1);
  });

  test("a replay of a dismissed request with the same key and content is refused, and a new key makes a new request", async () => {
    const w = await world("d4p2");
    const { journalId } = await postJournal(w);
    const first = await request(w, journalId, { idempotencyKey: "rev_dismissed_key" });
    await dismiss(w, first.requestId);
    const before = await requestRows(w);
    await expect(request(w, journalId, { idempotencyKey: "rev_dismissed_key" })).rejects.toThrow(/was dismissed\. Make a new request/i);
    expect(await requestRows(w)).toEqual(before);
    const fresh = await request(w, journalId, { idempotencyKey: "rev_fresh_key" });
    expect(fresh).toMatchObject({ alreadyRequested: false });
    expect(fresh.requestId).not.toBe(first.requestId);
    // An APPROVED request still replays its stored result.
    await approve(w, fresh.requestId);
    await expect(request(w, journalId, { idempotencyKey: "rev_fresh_key" })).resolves.toMatchObject({ requestId: fresh.requestId, alreadyRequested: true });
  });

  test("dismiss then approve is refused; dismiss lets a new request be made", async () => {
    const w = await world("d4q");
    const { journalId, requestId } = await requested(w);
    await expect(dismiss(w, requestId)).resolves.toBeNull();
    const before = await counts(w);
    await expect(approve(w, requestId)).rejects.toThrow(/already been resolved/i);
    await expect(dismiss(w, requestId)).rejects.toThrow(/already been resolved/i);
    expect(await counts(w)).toEqual(before);
    const again = await request(w, journalId);
    expect(again.requestId).not.toBe(requestId);
    await expect(approve(w, again.requestId)).resolves.toMatchObject({ alreadyReversed: false });
    const rows = await requestRows(w);
    expect(rows.map((r) => r.status).sort()).toEqual(["APPROVED", "DISMISSED"]);
    const audit = await w.t.run((ctx) => ctx.db.query("financialAuditLog").collect());
    expect(audit.filter((a) => a.actionType === "DISMISS_MANUAL_JOURNAL_REVERSAL")).toHaveLength(1);
  });

  test("a legacy manual journal with no accounting event cannot be reversed here", async () => {
    const w = await world("d4r");
    const legacyId = await w.t.run((ctx) => ctx.db.insert("journalEntries", {
      orgId: w.orgId, journalNumber: "MJ-LEGACY", accountingDate: JOURNAL_DATE, periodId: w.period._id, sourceType: "manual", sourceId: String(w.posterId),
      category: "MANUAL", memo: "Legacy", status: "POSTED", currency: "JOD", postedBy: w.posterId, postedAt: Date.now(), createdAt: Date.now(),
    }));
    await expect(request(w, legacyId)).rejects.toThrow(/before manual journals recorded an accounting event/i);
    expect(await requestRows(w)).toHaveLength(0);
  });

  test("a journal that is not a manual journal is refused", async () => {
    const w = await world("d4s");
    const { journalId } = await seedOtherFamily(w);
    await expect(request(w, journalId)).rejects.toThrow(/only a posted manual journal/i);
    expect(await requestRows(w)).toHaveLength(0);
  });
});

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

describe("SCRUM-1057 D4: the request proves the whole chain, one broken link at a time", () => {
  type Ids = { draftId: Id<"manualJournalDrafts">; journalId: Id<"journalEntries">; eventId: Id<"accountingEvents"> };
  async function refusedWhen(tag: string, tamper: (ctx: MutationCtx, ids: Ids, w: W) => Promise<void>) {
    const w = await world(tag);
    const ids = await postJournal(w);
    await w.t.run((ctx) => tamper(ctx, ids, w));
    await expect(request(w, ids.journalId)).rejects.toThrow(/only a posted manual journal/i);
    expect(await requestRows(w)).toHaveLength(0);
  }
  const foreignOrgId = (ctx: MutationCtx) => ctx.db.insert("organizations", { name: "Other chain org", createdAt: Date.now() });

  test("a request is refused when the journal's event belongs to another organization", () =>
    refusedWhen("c1", async (ctx, ids) => { await ctx.db.patch(ids.eventId, { orgId: await foreignOrgId(ctx) }); }));
  test("a request is refused when the journal's event is not a manual journal event", () =>
    refusedWhen("c2", async (ctx, ids) => { await ctx.db.patch(ids.eventId, { eventType: "SCRUM1057_OTHER" }); }));
  test("a request is refused when the journal's event points at another journal", () =>
    refusedWhen("c3", async (ctx, ids, w) => {
      const other = await ctx.db.insert("journalEntries", {
        orgId: w.orgId, journalNumber: "JE-C3", accountingDate: JOURNAL_DATE, periodId: w.period._id, sourceType: "scrum1057Test", sourceId: "c3",
        category: "SYSTEM", memo: "Other", status: "POSTED", currency: "JOD", postedBy: w.posterId, postedAt: Date.now(), createdAt: Date.now(),
      });
      await ctx.db.patch(ids.eventId, { journalEntryId: other });
    }));
  test("a request is refused when the journal's event is not POSTED", () =>
    refusedWhen("c4", async (ctx, ids) => { await ctx.db.patch(ids.eventId, { status: "FAILED" }); }));
  test("a request is refused when the journal itself is not POSTED", () =>
    refusedWhen("c5", async (ctx, ids) => { await ctx.db.patch(ids.journalId, { status: "DRAFT" }); }));
  test("a request is refused when the draft that produced the journal is missing", () =>
    refusedWhen("c6", async (ctx, ids) => { await ctx.db.delete(ids.draftId); }));
  test("a request is refused when the draft that produced the journal belongs to another organization", () =>
    refusedWhen("c7", async (ctx, ids) => { await ctx.db.patch(ids.draftId, { orgId: await foreignOrgId(ctx) }); }));
  test("a request is refused when the draft that produced the journal points at another journal", () =>
    refusedWhen("c8", async (ctx, ids, w) => {
      const other = await ctx.db.insert("journalEntries", {
        orgId: w.orgId, journalNumber: "JE-C8", accountingDate: JOURNAL_DATE, periodId: w.period._id, sourceType: "scrum1057Test", sourceId: "c8",
        category: "SYSTEM", memo: "Other", status: "POSTED", currency: "JOD", postedBy: w.posterId, postedAt: Date.now(), createdAt: Date.now(),
      });
      await ctx.db.patch(ids.draftId, { journalEntryId: other });
    }));

  test("a non-integer or out-of-range reversal date, and an empty or over-long idempotency key, are refused", async () => {
    const w = await world("c9");
    const { journalId } = await postJournal(w);
    for (const reversalDate of [Number.NaN, REVERSAL_DATE + 0.5, 8.64e15 + 10]) {
      await expect(request(w, journalId, { reversalDate })).rejects.toThrow(/valid reversal date/i);
    }
    for (const idempotencyKey of ["   ", "k".repeat(201)]) {
      await expect(request(w, journalId, { idempotencyKey })).rejects.toThrow(/idempotency key is required/i);
    }
    expect(await requestRows(w)).toHaveLength(0);
    await expect(request(w, journalId, { idempotencyKey: `  ${"k".repeat(200)}  ` })).resolves.toMatchObject({ alreadyRequested: false });
    expect((await requestRows(w))[0].idempotencyKey).toBe("k".repeat(200));
  });

  test("the same key from another person is refused, not replayed", async () => {
    const w = await world("c10");
    const { journalId } = await postJournal(w);
    await request(w, journalId, { idempotencyKey: "rev_person_key" });
    await expect(request(w, journalId, { idempotencyKey: "rev_person_key" }, "asReviewer")).rejects.toThrow(/idempotency key reused/i);
    expect(await requestRows(w)).toHaveLength(1);
  });

  test("the same key for another journal is refused, not replayed", async () => {
    const w = await world("c11");
    const first = await postJournal(w);
    const second = await postJournal(w);
    await request(w, first.journalId, { idempotencyKey: "rev_journal_key" });
    await expect(request(w, second.journalId, { idempotencyKey: "rev_journal_key" })).rejects.toThrow(/idempotency key reused/i);
    expect(await requestRows(w)).toHaveLength(1);
  });
});

describe("SCRUM-1057 D4: the engine guard (reverseAccountingEvent)", () => {
  const viaLedger = (w: W, eventId: Id<"accountingEvents">, over: Record<string, unknown> = {}, as: "asPoster" | "asReviewer" = "asReviewer") =>
    w[as].mutation(internal.accountingLedger.reverse, { orgId: w.orgId, originalEventId: eventId, reversalDate: REVERSAL_DATE, reason: REASON, idempotencyKey: nextKey("ledger1057"), ...over });

  test("accountingLedger.reverse on a manual journal with no request is refused and posts nothing", async () => {
    const w = await world("d4t");
    const { eventId } = await postJournal(w);
    const before = await counts(w);
    await expect(viaLedger(w, eventId)).rejects.toThrow(/only through its approved reversal request/i);
    expect(await counts(w)).toEqual(before);
    expect((await w.t.run((ctx) => ctx.db.get(eventId)))?.status).toBe("POSTED");
  });

  test("a request with a different date or a different reason does not authorize the engine", async () => {
    const w = await world("d4u");
    const { eventId } = await requested(w);
    const before = await counts(w);
    await expect(viaLedger(w, eventId, { reversalDate: REVERSAL_DATE + 86_400_000 })).rejects.toThrow(/only through its approved reversal request/i);
    await expect(viaLedger(w, eventId, { reason: "Another reason" })).rejects.toThrow(/only through its approved reversal request/i);
    expect(await counts(w)).toEqual(before);
  });

  // The tests above send a caller-chosen key, so the derived-key check alone refuses them. These send the derived key, so each
  // remaining condition of the guard is the only thing that can refuse.
  const refusal = /only through its approved reversal request/i;

  test("with the derived key, a different date does not authorize the engine", async () => {
    const w = await world("d4u2");
    const { eventId, requestId } = await requested(w);
    const before = await counts(w);
    await expect(viaLedger(w, eventId, { idempotencyKey: manualJournalReversalKey(requestId), reversalDate: REVERSAL_DATE + 86_400_000 })).rejects.toThrow(refusal);
    expect(await counts(w)).toEqual(before);
  });

  test("with the derived key, a different reason does not authorize the engine", async () => {
    const w = await world("d4u3");
    const { eventId, requestId } = await requested(w);
    const before = await counts(w);
    await expect(viaLedger(w, eventId, { idempotencyKey: manualJournalReversalKey(requestId), reason: "Another reason" })).rejects.toThrow(refusal);
    expect(await counts(w)).toEqual(before);
  });

  test("with the derived key, the requester as actor does not authorize the engine", async () => {
    const w = await world("d4u4");
    const { eventId, requestId } = await requested(w);
    const before = await counts(w);
    await expect(viaLedger(w, eventId, { idempotencyKey: manualJournalReversalKey(requestId) }, "asPoster")).rejects.toThrow(refusal);
    expect(await counts(w)).toEqual(before);
  });

  test("with the derived key, two pending requests for one event authorize nothing", async () => {
    const w = await world("d4u6");
    const { eventId, requestId } = await requested(w);
    // The door never creates a second pending request (it refuses), so the row is seeded to prove the engine alone refuses an ambiguous state.
    await w.t.run(async (ctx) => {
      const { _id, _creationTime, ...row } = (await ctx.db.get(requestId))!;
      await ctx.db.insert("manualJournalReversalRequests", { ...row, idempotencyKey: "rev_seeded_duplicate" });
    });
    const before = await counts(w);
    await expect(viaLedger(w, eventId, { idempotencyKey: manualJournalReversalKey(requestId) })).rejects.toThrow(refusal);
    expect(await counts(w)).toEqual(before);
    expect((await w.t.run((ctx) => ctx.db.get(eventId)))?.status).toBe("POSTED");
  });

  test("with the derived key, a request stored for another journal does not authorize the engine", async () => {
    const w = await world("d4u5");
    const { eventId, requestId } = await requested(w);
    const other = await seedOtherFamily(w);
    await w.t.run((ctx) => ctx.db.patch(requestId, { journalEntryId: other.journalId }));
    const before = await counts(w);
    await expect(viaLedger(w, eventId, { idempotencyKey: manualJournalReversalKey(requestId) })).rejects.toThrow(refusal);
    expect(await counts(w)).toEqual(before);
    expect((await w.t.run((ctx) => ctx.db.get(eventId)))?.status).toBe("POSTED");
  });

  test("the requester as actor does not authorize the engine", async () => {
    const w = await world("d4v");
    const { eventId } = await requested(w);
    const before = await counts(w);
    await expect(viaLedger(w, eventId, {}, "asPoster")).rejects.toThrow(/only through its approved reversal request/i);
    expect(await counts(w)).toEqual(before);
  });

  test("a dismissed request no longer authorizes the engine", async () => {
    const w = await world("d4w");
    const { eventId, requestId } = await requested(w);
    await dismiss(w, requestId);
    const before = await counts(w);
    // The derived key, the request's own date and reason and a non-requester: only the request's DISMISSED status can refuse.
    await expect(viaLedger(w, eventId, { idempotencyKey: manualJournalReversalKey(requestId) })).rejects.toThrow(refusal);
    expect(await counts(w)).toEqual(before);
    expect((await w.t.run((ctx) => ctx.db.get(eventId)))?.status).toBe("POSTED");
  });


  test("a matching request authorizes only the key derived from that request", async () => {
    const w = await world("d4x");
    const { eventId } = await requested(w);
    const before = await counts(w);
    await expect(w.t.run((ctx) => reverseAccountingEvent(ctx, {
      orgId: w.orgId, originalEventId: eventId, reversalDate: REVERSAL_DATE, reason: REASON, actorId: w.reviewerId, idempotencyKey: "caller_chosen_key",
    }))).rejects.toThrow(/only through its approved reversal request/i);
    expect(await counts(w)).toEqual(before);
  });

  test("a statement match that appears after the request refuses the engine even for the approver", async () => {
    const w = await world("d4y");
    const { journalId, eventId, requestId } = await requested(w);
    await matchStatementLine(w, journalId);
    const before = await counts(w);
    // The derived key, the request's own date and reason and a non-requester: only the statement match can refuse.
    await expect(viaLedger(w, eventId, { idempotencyKey: manualJournalReversalKey(requestId) })).rejects.toThrow(/Unmatch the bank statement lines/i);
    expect(await counts(w)).toEqual(before);
    expect((await w.t.run((ctx) => ctx.db.get(eventId)))?.status).toBe("POSTED");

  });

  test("control: another event family still reverses through accountingLedger.reverse", async () => {
    const w = await world("d4z");
    const { eventId } = await seedOtherFamily(w);
    const done = await viaLedger(w, eventId);
    expect(done.alreadyReversed).toBe(false);
    expect((await w.t.run((ctx) => ctx.db.get(eventId)))?.status).toBe("REVERSED");
  });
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

/**
 * SCRUM-1057 PR 4a (ADR "PR 4a"): the approver must be able to SEE the reversal requests waiting for a decision.
 * listPendingManualJournalReversals is read-only, MANAGE_FINANCE only (the guard of listPendingManualJournals),
 * tenant-scoped, PENDING rows only, and verifies each request's journal belongs to the named organization.
 */
import { describe, expect, test } from "vitest";
import { api } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { seedManualJournalWorld } from "../test-utils/manualJournalPilotFixture";

const MODULE_GLOB = import.meta.glob("./**/*.*s");
const YEAR = new Date().getUTCFullYear();
const JOURNAL_DATE = Date.UTC(YEAR, 0, 10);
const REVERSAL_DATE = Date.UTC(YEAR, 0, 15);

async function world(tag: string) {
  const w = await seedManualJournalWorld(MODULE_GLOB, tag);
  const accounts = await w.asPoster.query(api.chartOfAccounts.list, { orgId: w.orgId });
  return { ...w, a: w.manualAccounts[0], b: w.manualAccounts[1], accounts };
}
type W = Awaited<ReturnType<typeof world>>;

let counter = 0;
const nextKey = (p: string) => `${p}_${(counter += 1)}`;

async function postJournal(w: W, memo: string) {
  const { draftId } = await w.asPoster.mutation(api.financialAudit.createManualJournal, {
    orgId: w.orgId, memo, idempotencyKey: nextKey("k1057c"), accountingDate: JOURNAL_DATE,
    lines: [
      { accountId: w.a._id, debitMinor: 4_000, creditMinor: 0 },
      { accountId: w.b._id, debitMinor: 0, creditMinor: 4_000 },
    ],
  });
  const { journalId } = await w.asReviewer.mutation(api.financialAudit.approveManualJournal, { orgId: w.orgId, draftId });
  return journalId;
}

async function request(w: W, journalId: Id<"journalEntries">, reason: string) {
  const { requestId } = await w.asPoster.mutation(api.manualJournalReversal.requestManualJournalReversal, {
    orgId: w.orgId, journalEntryId: journalId, reversalDate: REVERSAL_DATE, reason, idempotencyKey: nextKey("rev1057c"),
  });
  return requestId;
}

const list = (w: W, as: "asPoster" | "asReviewer" | "asSales" = "asReviewer", orgId?: Id<"organizations">) =>
  w[as].query(api.manualJournalReversal.listPendingManualJournalReversals, { orgId: orgId ?? w.orgId });

describe("SCRUM-1057 PR 4a: listPendingManualJournalReversals", () => {
  test("a member without MANAGE_FINANCE is refused", async () => {
    const w = await world("l4a_perm");
    await expect(list(w, "asSales")).rejects.toThrow(/FORBIDDEN/);
  });

  test("returns only PENDING requests, with the fields the approver needs", async () => {
    const w = await world("l4a_pending");
    const j1 = await postJournal(w, "First");
    const j2 = await postJournal(w, "Second");
    const j3 = await postJournal(w, "Third");
    const pendingId = await request(w, j1, "Pending reason");
    const approvedId = await request(w, j2, "Approved reason");
    const dismissedId = await request(w, j3, "Dismissed reason");
    await w.asReviewer.mutation(api.manualJournalReversal.approveManualJournalReversal, { orgId: w.orgId, requestId: approvedId });
    await w.asReviewer.mutation(api.manualJournalReversal.dismissManualJournalReversal, { orgId: w.orgId, requestId: dismissedId });

    const rows = await list(w);
    expect(rows).toHaveLength(1);
    const journal = await w.t.run((ctx) => ctx.db.get(j1));
    expect(rows[0]).toMatchObject({
      requestId: pendingId,
      journalEntryId: j1,
      journalNumber: journal!.journalNumber,
      journalMemo: "First",
      accountingDate: JOURNAL_DATE,
      reversalDate: REVERSAL_DATE,
      reason: "Pending reason",
      requestedBy: w.posterId,
      requesterName: "Poster",
    });
    expect(typeof rows[0].requestedAt).toBe("number");
    expect(Object.keys(rows[0]).sort()).toEqual([
      "accountingDate", "journalEntryId", "journalMemo", "journalNumber", "reason", "requestId",
      "requestedAt", "requestedBy", "requesterName", "reversalDate",
    ]);
  });

  test("another organization's requests are invisible, and a row whose journal is another organization's is dropped", async () => {
    const w = await world("l4a_tenant");
    const journalId = await postJournal(w, "Mine");
    await request(w, journalId, "Mine pending");
    const { otherOrg, foreignJournal } = await w.t.run(async (ctx) => {
      const otherOrg = await ctx.db.insert("organizations", { name: "Other org", createdAt: Date.now() });
      const roleId = await ctx.db.insert("roles", { orgId: otherOrg, name: "Finance", permissions: ["manage:finance", "view:finance"] });
      await ctx.db.insert("memberships", { orgId: otherOrg, userId: w.reviewerId, roleId });
      const mine = (await ctx.db.get(journalId))!;
      const { _id, _creationTime, ...rest } = mine;
      void _id; void _creationTime;
      const foreignJournal = await ctx.db.insert("journalEntries", { ...rest, orgId: otherOrg });
      return { otherOrg, foreignJournal };
    });
    // Nothing of mine is visible through the other organization.
    expect(await list(w, "asReviewer", otherOrg)).toEqual([]);
    // A request row of MY organization that points at the other organization's journal is not served.
    await w.t.run(async (ctx) => {
      const own = (await ctx.db.query("manualJournalReversalRequests").collect())[0];
      const { _id, _creationTime, ...rest } = own;
      void _id; void _creationTime;
      await ctx.db.insert("manualJournalReversalRequests", { ...rest, idempotencyKey: "tampered", journalEntryId: foreignJournal });
    });
    const rows = await list(w);
    expect(rows).toHaveLength(1);
    expect(rows[0].journalMemo).toBe("Mine");
  });

  test("a requester can see their own pending request (the screen disables Approve for them)", async () => {
    const w = await world("l4a_own");
    const journalId = await postJournal(w, "Own");
    await request(w, journalId, "Own request");
    expect(await list(w, "asPoster")).toHaveLength(1);
  });
});

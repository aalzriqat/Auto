/**
 * NON-PILOT-CERTIFYING: opens the manual-journal doors by mocking the pilot switch off (SCRUM-1057 PR 2; the switch stays on in the shipped build).
 *
 * SCRUM-1057 PR 2, ADR D5: what proves a journal is a manual journal, one claim at a time. Each row below breaks exactly ONE
 * fact of the proof on an otherwise valid journal (or mirror) and expects the journal to stop being manual. A door-posted
 * journal and its door-posted mirror are the valid controls. The free-text source type proves nothing.
 *
 * Part 3a: the loader this file used to test (bounds, per-organization load, cutoff cut) is removed. The readers take their
 * manual amount from the mark on the lines and the manual fields on the snapshot rows (manualJournalMark suite); `isManualJournal`
 * stays as the read-time PROOF the legacy backfill uses. The amount, sign and period tests below are re-bound to the new
 * primitives (`manualNetOfLines`, the close warning).
 * Evidence boundary: convex-test only (no Convex runtime limits, no OCC).
 */
import { describe, expect, test, vi } from "vitest";
import { api } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx } from "./_generated/server";
import { seedManualJournalWorld } from "../test-utils/manualJournalPilotFixture";
import { combineGlAndSubledger, isManualJournal, manualControlMovementWarnings } from "./accounting/manualJournalAmounts";
import { manualNetOfLines } from "./accounting/manualMark";
import { reconciledCurrencyFields } from "./accounting/manualJournalReaderBridge";

vi.mock("./utils/pilotSwitches", async (importOriginal) => ({ ...(await importOriginal<typeof import("./utils/pilotSwitches")>()), MANUAL_JOURNALS_PILOT_DISABLED: false }));

const MODULE_GLOB = import.meta.glob("./**/*.*s");
const YEAR = new Date().getUTCFullYear();
const JOURNAL_DATE = Date.UTC(YEAR, 0, 10);
const REVERSAL_DATE = Date.UTC(YEAR, 0, 15);
const AMOUNT = 5_000;

let counter = 0;
const nextKey = () => `k1057p_${(counter += 1)}`;

async function world(tag: string) {
  const w = await seedManualJournalWorld(MODULE_GLOB, tag);
  const accounts = await w.asPoster.query(api.chartOfAccounts.list, { orgId: w.orgId });
  const counterAccount = accounts.find((a) => a.systemKey === "MISCELLANEOUS_INCOME")!;
  const payables = accounts.find((a) => a.systemKey === "ACCOUNTS_PAYABLE_SUPPLIERS")!;
  const otherOrg = await w.t.run((ctx) => ctx.db.insert("organizations", { name: "Other", createdAt: Date.now() }));
  return { ...w, accounts, counterAccount, payables, otherOrg };
}
type World = Awaited<ReturnType<typeof world>>;

async function post(w: World, date = JOURNAL_DATE, accountId: Id<"chartOfAccounts"> = w.payables._id) {
  const { draftId } = await w.asPoster.mutation(api.financialAudit.createManualJournal, {
    orgId: w.orgId, memo: "Reason for the entry", idempotencyKey: nextKey(), accountingDate: date,
    lines: [{ accountId, debitMinor: 0, creditMinor: AMOUNT, description: "control" }, { accountId: w.counterAccount._id, debitMinor: AMOUNT, creditMinor: 0, description: "counter" }],
  });
  return (await w.asReviewer.mutation(api.financialAudit.approveManualJournal, { orgId: w.orgId, draftId })).journalId;
}
async function reverse(w: World, journalId: Id<"journalEntries">) {
  const { requestId } = await w.asPoster.mutation(api.manualJournalReversal.requestManualJournalReversal, {
    orgId: w.orgId, journalEntryId: journalId, reversalDate: REVERSAL_DATE, reason: "Posted to the wrong account", idempotencyKey: nextKey(),
  });
  await w.asReviewer.mutation(api.manualJournalReversal.approveManualJournalReversal, { orgId: w.orgId, requestId });
}

/** The rows of one posted journal and, when reversed, of its mirror. */
async function rows(ctx: MutationCtx, journalId: Id<"journalEntries">) {
  const journal = (await ctx.db.get(journalId))!;
  const event = (await ctx.db.get(journal.accountingEventId!))!;
  const mirrorEvent = event.reversedByEventId ? (await ctx.db.get(event.reversedByEventId))! : null;
  const mirror = mirrorEvent?.journalEntryId ? (await ctx.db.get(mirrorEvent.journalEntryId))! : null;
  return { journal, event, mirrorEvent, mirror };
}
type Rows = Awaited<ReturnType<typeof rows>>;
type Tamper = (ctx: MutationCtx, r: Rows, w: World, spare: Rows) => Promise<void>;
const kindOf = (w: World, target: "journal" | "mirror", orgId?: Id<"organizations">) => async (ctx: MutationCtx, id: Id<"journalEntries">) => {
  const entry = (await ctx.db.get(id)) as Doc<"journalEntries">;
  return isManualJournal(ctx as never, orgId ?? w.orgId, entry);
};

const POSTED_CASES: Array<[string, Tamper, "POSTED" | null, Id<"organizations"> | "other" | undefined]> = [
  ["valid door-posted journal", async () => {}, "POSTED", undefined],
  ["a REVERSED journal still counts", async (ctx, r) => { await ctx.db.patch(r.journal._id, { status: "REVERSED" }); }, "POSTED", undefined],
  ["a DRAFT journal is not in the ledger", async (ctx, r) => { await ctx.db.patch(r.journal._id, { status: "DRAFT" }); }, null, undefined],
  ["a VALIDATED journal is not in the ledger", async (ctx, r) => { await ctx.db.patch(r.journal._id, { status: "VALIDATED" }); }, null, undefined],
  ["read for another organization", async () => {}, null, "other"],
  ["its event is gone", async (ctx, r) => { await ctx.db.delete(r.event._id); }, null, undefined],
  ["its event belongs to another organization", async (ctx, r, w) => { await ctx.db.patch(r.event._id, { orgId: w.otherOrg }); }, null, undefined],
  ["its event names another journal", async (ctx, r, _w, spare) => { await ctx.db.patch(r.event._id, { journalEntryId: spare.journal._id }); }, null, undefined],
  ["its event is not a manual posting", async (ctx, r) => { await ctx.db.patch(r.event._id, { eventType: "EXPENSE_POSTED" }); }, null, undefined],
  ["a manual event on a SYSTEM journal", async (ctx, r) => { await ctx.db.patch(r.journal._id, { category: "SYSTEM" }); }, null, undefined],
  ["no event and category MANUAL is a legacy manual journal", async (ctx, r) => { await ctx.db.patch(r.journal._id, { accountingEventId: undefined }); }, "POSTED", undefined],
  ["a legacy manual journal read for another organization", async (ctx, r) => { await ctx.db.patch(r.journal._id, { accountingEventId: undefined }); }, null, "other"],
  ["no event and category SYSTEM is not manual", async (ctx, r) => { await ctx.db.patch(r.journal._id, { accountingEventId: undefined, category: "SYSTEM" }); }, null, undefined],
];

describe("SCRUM-1057 D5 provenance: a posted manual journal", () => {
  test.each(POSTED_CASES)("%s", async (name, tamper, expected, orgChoice) => {
    const w = await world(`prov_${nextKey()}`);
    const [id, spareId] = [await post(w), await post(w)];
    const kind = await w.t.run(async (ctx) => {
      await tamper(ctx, await rows(ctx, id), w, await rows(ctx, spareId));
      return kindOf(w, "journal", orgChoice === "other" ? w.otherOrg : undefined)(ctx, id);
    });
    // The legacy case reports LEGACY, a proven posting reports POSTED: both are "manual", with different proof.
    const normalised = kind === "LEGACY" ? "POSTED" : kind;
    expect(normalised).toBe(expected);
    if (name.startsWith("no event and category MANUAL")) expect(kind).toBe("LEGACY");
    if (name.startsWith("valid")) expect(kind).toBe("POSTED");
  });
});

const MIRROR_CASES: Array<[string, Tamper, "MIRROR" | null]> = [
  ["valid door-posted mirror", async () => {}, "MIRROR"],
  ["the mirror event is not a reversal", async (ctx, r) => { await ctx.db.patch(r.mirrorEvent!._id, { eventType: "EXPENSE_POSTED" }); }, null],
  ["the mirror is not in category REVERSAL", async (ctx, r) => { await ctx.db.patch(r.mirror!._id, { category: "SYSTEM" }); }, null],
  ["the mirror event names no original event", async (ctx, r) => { await ctx.db.patch(r.mirrorEvent!._id, { reversalOfEventId: undefined }); }, null],
  ["the mirror names no original journal", async (ctx, r) => { await ctx.db.patch(r.mirror!._id, { reversalOfJournalEntryId: undefined }); }, null],
  ["the original event belongs to another organization", async (ctx, r, w) => { await ctx.db.patch(r.event._id, { orgId: w.otherOrg }); }, null],
  ["the original event is not a manual posting", async (ctx, r) => { await ctx.db.patch(r.event._id, { eventType: "EXPENSE_POSTED" }); }, null],
  ["the original event names another journal", async (ctx, r, _w, spare) => { await ctx.db.patch(r.event._id, { journalEntryId: spare.journal._id }); }, null],
  ["the mirror's event is gone", async (ctx, r) => { await ctx.db.delete(r.mirrorEvent!._id); }, null],
  ["the mirror's event names another journal", async (ctx, r, _w, spare) => { await ctx.db.patch(r.mirrorEvent!._id, { journalEntryId: spare.journal._id }); }, null],
];

describe("SCRUM-1057 D5 provenance: the mirror of a reversed manual journal", () => {
  test.each(MIRROR_CASES)("%s", async (_name, tamper, expected) => {
    const w = await world(`provm_${nextKey()}`);
    const [id, spareId] = [await post(w), await post(w)];
    await reverse(w, id);
    const kind = await w.t.run(async (ctx) => {
      const r = await rows(ctx, id);
      await tamper(ctx, r, w, await rows(ctx, spareId));
      return kindOf(w, "mirror")(ctx, r.mirror!._id);
    });
    expect(kind).toBe(expected);
  });
});

// Part 3a: the former "loader" and "combine when the manual journals cannot be read in full" describes are retired with the
// loader (`loadManualJournals`, `manualMinorByCurrency`, `manualMovementInPeriod`, `combineWithManualOrExhaust/OrUnnamed`).
// Their bound, per-organization and unknown-amount contracts have no counterpart: nothing is loaded, so nothing can run over.

describe("SCRUM-1057 D5 amounts: the sign and the mark (re-bound to manualNetOfLines)", () => {
  const line = (accountId: Id<"chartOfAccounts">, debitMinor: number, creditMinor: number, manualJournal?: true) => ({ accountId, currency: "JOD", debitMinor, creditMinor, manualJournal });

  test("only marked lines on the asked accounts count, in the reader's sign", () => {
    const a = "a" as Id<"chartOfAccounts">;
    const b = "b" as Id<"chartOfAccounts">;
    const lines = [line(a, 0, 5_000, true), line(a, 0, 700), line(b, 5_000, 0, true)];
    expect(Object.fromEntries(manualNetOfLines(lines, new Set([a]), "CREDIT"))).toEqual({ JOD: 5_000 });
    expect(Object.fromEntries(manualNetOfLines(lines, new Set([a]), "DEBIT"))).toEqual({ JOD: -5_000 });
    expect(Object.fromEntries(manualNetOfLines(lines, new Set([b]), "CREDIT"))).toEqual({ JOD: -5_000 });
    expect(Object.fromEntries(manualNetOfLines(lines, new Set(), "CREDIT"))).toEqual({});
  });
});

describe("SCRUM-1057 D5 close warning: the period is inclusive at both ends and only control accounts count", () => {
  test("a manual journal on the payables control is named for a period that contains its date, inclusive, and not outside it", async () => {
    const w = await world("amt4");
    await post(w, JOURNAL_DATE);
    const warn = (from: number, to: number) => w.t.run((ctx) => manualControlMovementWarnings(ctx as never, w.orgId, { startDate: from, endDate: to }));
    expect(await warn(JOURNAL_DATE, JOURNAL_DATE)).toEqual([expect.stringContaining("supplier payables")]);
    expect(await warn(JOURNAL_DATE + 1, JOURNAL_DATE + 5)).toEqual([]);
    expect(await warn(JOURNAL_DATE - 5, JOURNAL_DATE - 1)).toEqual([]);
  });
});

describe("SCRUM-1057 D5 combine: the residual", () => {
  test("residual is gl minus sub minus manual; reconciled follows the residual; a manual-only currency still appears", () => {
    const out = combineGlAndSubledger(new Map([["JOD", 8_000]]), new Map([["JOD", 3_000]]), new Map([["JOD", 5_000], ["USD", 100]]));
    expect(out.currencies).toEqual(["JOD", "USD"]);
    expect(out.byCurrency.JOD).toEqual({ glBalanceMinor: 8_000, subledgerBalanceMinor: 3_000, discrepancyMinor: 5_000, manualMinor: 5_000, residualMinor: 0, isReconciled: true });
    expect(out.byCurrency.USD).toMatchObject({ discrepancyMinor: 0, manualMinor: 100, residualMinor: -100, isReconciled: false });
    expect(out.isReconciled).toBe(false);
  });

  // convex-test does not enforce a query's `returns` validator, so the validator is tied to the produced shape here.
  test("the shared return validator names exactly the fields a reconciled currency carries", () => {
    const produced = combineGlAndSubledger(new Map([["JOD", 1]]), new Map()).byCurrency.JOD;
    expect(Object.keys(reconciledCurrencyFields).sort()).toEqual(Object.keys(produced).sort());
  });

  test("with no manual amount every figure is today's", () => {
    const out = combineGlAndSubledger(new Map([["JOD", 7]]), new Map());
    expect(out.byCurrency.JOD).toEqual({ glBalanceMinor: 7, subledgerBalanceMinor: 0, discrepancyMinor: 7, manualMinor: 0, residualMinor: 7, isReconciled: false });
  });
});

describe("SCRUM-1057 D5 close warning: direction per family", () => {
  test("partner capital counts credits as plus for the capital and the drawings account alike", async () => {
    const w = await world("warn1");
    const drawings = w.accounts.find((a) => a.systemKey === "PARTNER_DRAWINGS")!;
    expect(drawings.normalBalance).toBe("DEBIT");
    await post(w, JOURNAL_DATE, drawings._id);
    const out = await w.t.run((ctx) => manualControlMovementWarnings(ctx as never, w.orgId, { startDate: Date.UTC(YEAR, 0, 1), endDate: Date.UTC(YEAR, 11, 31) }));
    expect(out.filter((text) => text.includes("partner capital"))).toEqual([expect.stringContaining("net 5.000 JOD")]);
  });
});

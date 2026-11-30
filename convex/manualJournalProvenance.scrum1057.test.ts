/**
 * NON-PILOT-CERTIFYING: opens the manual-journal doors by mocking the pilot switch off (SCRUM-1057 PR 2; the switch stays on in the shipped build).
 *
 * SCRUM-1057 PR 2, ADR D5: what proves a journal is a manual journal, one claim at a time. Each row below breaks exactly ONE
 * fact of the proof on an otherwise valid journal (or mirror) and expects the journal to stop being manual. A door-posted
 * journal and its door-posted mirror are the valid controls. The free-text source type proves nothing.
 *
 * Also the loader's own contract: bounds give OVER_LIMIT (never a partial sum), the load is per organization and shared
 * inside one transaction context, and the amounts are cut at the cutoff the reader asks for.
 * Evidence boundary: convex-test only (no Convex runtime limits, no OCC).
 */
import { describe, expect, test, vi } from "vitest";
import { api } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx } from "./_generated/server";
import { seedManualJournalWorld } from "../test-utils/manualJournalPilotFixture";
import {
  MANUAL_EVENT_LIMIT, MANUAL_LEGACY_SCAN_LIMIT, MANUAL_LINE_LIMIT, combineGlAndSubledger, isManualJournal, loadManualJournals,
  manualMinorByCurrency, manualMovementInPeriod, manualControlMovementWarnings, combineWithManualOrExhaust, combineWithManualOrUnnamed,
} from "./accounting/manualJournalAmounts";
import { ReadHeadroomExhausted } from "./accounting/accountSnapshots";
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

describe("SCRUM-1057 D5 loader: discovery, org scoping, bounds", () => {
  // convex-test only returns Convex values, so the id Set crosses the boundary as an array.
  const load = (w: World, orgId: Id<"organizations"> = w.orgId) => w.t.run(async (ctx) => {
    const out = await loadManualJournals(ctx as never, orgId);
    return out.status === "OK" ? { status: "OK" as const, journals: out.journals, ids: [...out.ids] } : out;
  });

  test("posted, mirror and legacy journals are found, each once, and nothing else", async () => {
    const w = await world("load1");
    const plain = await post(w);
    const reversed = await post(w);
    await reverse(w, reversed);
    await w.t.run(async (ctx) => {
      const period = (await ctx.db.query("accountingPeriods").first())!;
      const base = { orgId: w.orgId, periodId: period._id, accountingDate: JOURNAL_DATE, memo: "seeded", status: "POSTED" as const, currency: "JOD", postedBy: w.posterId, postedAt: Date.now(), createdAt: Date.now() };
      await ctx.db.insert("journalEntries", { ...base, journalNumber: "L-1", sourceType: "manual", sourceId: "legacy", category: "MANUAL" });
      await ctx.db.insert("journalEntries", { ...base, journalNumber: "L-2", sourceType: "manual", sourceId: "sys", category: "SYSTEM" });
    });
    const out = await load(w);
    if (out.status !== "OK") throw new Error("expected OK");
    expect(out.journals.map((j) => j.kind).sort()).toEqual(["LEGACY", "MIRROR", "POSTED", "POSTED"]);
    expect(out.ids).toContain(plain);
    expect(out.journals).toHaveLength(out.ids.length);
  });

  test("another organization's journals are not in this organization's load", async () => {
    const w = await world("load2");
    await post(w);
    const other = await load(w, w.otherOrg);
    expect(other).toEqual({ status: "OK", journals: [], ids: [] });
  });

  test("a foreign-organization line leaves the journal unattributed", async () => {
    const w = await world("load3");
    const id = await post(w);
    await w.t.run(async (ctx) => {
      const line = (await ctx.db.query("journalLines").withIndex("by_journal_entry", (q) => q.eq("journalEntryId", id)).first())!;
      await ctx.db.patch(line._id, { orgId: w.otherOrg });
    });
    const out = await load(w);
    if (out.status !== "OK") throw new Error("expected OK");
    expect(out.ids).not.toContain(id);
  });

  test("one transaction context loads once and per organization", async () => {
    const w = await world("load4");
    await post(w);
    const same = await w.t.run(async (ctx) => {
      const a = loadManualJournals(ctx as never, w.orgId);
      const b = loadManualJournals(ctx as never, w.orgId);
      const c = loadManualJournals(ctx as never, w.otherOrg);
      return { shared: a === b, perOrg: a !== c, own: (await a).status, other: (await c).status };
    });
    expect(same).toEqual({ shared: true, perOrg: true, own: "OK", other: "OK" });
  });

  test("more posted manual events than the bound gives OVER_LIMIT, not a partial sum", async () => {
    const w = await world("load5");
    await w.t.run(async (ctx) => {
      for (let i = 0; i <= MANUAL_EVENT_LIMIT; i += 1) {
        await ctx.db.insert("accountingEvents", {
          orgId: w.orgId, eventType: "MANUAL_JOURNAL_POSTED", sourceType: "manual", sourceId: `bulk${i}`, eventVersion: 1, idempotencyKey: `bulk_${i}`,
          occurredAt: JOURNAL_DATE, accountingDate: JOURNAL_DATE, currency: "JOD", payload: {}, status: "POSTED", createdBy: w.posterId, createdAt: Date.now(),
        });
      }
    });
    expect(await load(w)).toEqual({ status: "OVER_LIMIT" });
  });

  test("more journals of source type manual than the legacy scan bound gives OVER_LIMIT", async () => {
    const w = await world("load6");
    await w.t.run(async (ctx) => {
      const period = (await ctx.db.query("accountingPeriods").first())!;
      for (let i = 0; i <= MANUAL_LEGACY_SCAN_LIMIT; i += 1) {
        await ctx.db.insert("journalEntries", {
          orgId: w.orgId, periodId: period._id, journalNumber: `LS-${i}`, accountingDate: JOURNAL_DATE, sourceType: "manual", sourceId: `s${i}`, category: "SYSTEM", memo: "seeded",
          status: "POSTED", currency: "JOD", postedBy: w.posterId, postedAt: Date.now(), createdAt: Date.now(),
        });
      }
    });
    expect(await load(w)).toEqual({ status: "OVER_LIMIT" });
  });

  test("a journal with more lines than the line bound gives OVER_LIMIT", async () => {
    const w = await world("load7");
    const id = await post(w);
    await w.t.run(async (ctx) => {
      for (let i = 0; i <= MANUAL_LINE_LIMIT; i += 1) {
        await ctx.db.insert("journalLines", { orgId: w.orgId, journalEntryId: id, lineNumber: 10 + i, accountId: w.payables._id, debitMinor: 0, creditMinor: 0, currency: "JOD", scale: 3, accountingDate: JOURNAL_DATE });
      }
    });
    expect(await load(w)).toEqual({ status: "OVER_LIMIT" });
  });
});

describe("SCRUM-1057 D5 amounts: the cutoff, the sign, the period", () => {
  const amountOf = (w: World, accounts: Id<"chartOfAccounts">[], sign: "DEBIT" | "CREDIT" | "ACCOUNT", cutoff?: number) =>
    w.t.run(async (ctx) => {
      const out = await manualMinorByCurrency(ctx as never, w.orgId, new Set(accounts), sign, cutoff);
      return out instanceof Map ? Object.fromEntries(out) : out;
    });

  test("a journal dated exactly on the cutoff counts; one day later does not", async () => {
    const w = await world("amt1");
    await post(w);
    expect(await amountOf(w, [w.payables._id], "CREDIT", JOURNAL_DATE)).toEqual({ JOD: AMOUNT });
    expect(await amountOf(w, [w.payables._id], "CREDIT", JOURNAL_DATE - 1)).toEqual({});
    expect(await amountOf(w, [w.payables._id], "CREDIT", undefined)).toEqual({ JOD: AMOUNT });
  });

  test("the sign is the reader's: CREDIT counts a credit as plus, DEBIT as minus, ACCOUNT follows the account's own normal side", async () => {
    const w = await world("amt2");
    await post(w);
    expect(await amountOf(w, [w.payables._id], "DEBIT")).toEqual({ JOD: -AMOUNT });
    // payables is credit-normal; the counter account (MISCELLANEOUS_INCOME) is credit-normal too, with a debit line
    expect(await amountOf(w, [w.payables._id], "ACCOUNT")).toEqual({ JOD: AMOUNT });
    expect(await amountOf(w, [w.counterAccount._id], "ACCOUNT")).toEqual({ JOD: -AMOUNT });
  });

  test("an account of another organization is not read", async () => {
    const w = await world("amt3");
    await post(w);
    const foreign = await w.t.run((ctx) => ctx.db.insert("chartOfAccounts", {
      orgId: w.otherOrg, code: "9999", name: "Foreign", type: "LIABILITY", normalBalance: "CREDIT", isControlAccount: false, active: true, allowManualPosting: true, createdAt: Date.now(), updatedAt: Date.now(),
    } as never));
    expect(await amountOf(w, [foreign], "ACCOUNT")).toEqual({});
  });

  test("manual movement in a period is inclusive at both ends and only on the asked accounts", async () => {
    const w = await world("amt4");
    await post(w, JOURNAL_DATE);
    const move = (from: number, to: number, accounts = [w.payables._id]) => w.t.run((ctx) => manualMovementInPeriod(ctx as never, { orgId: w.orgId, accountIds: new Set(accounts), fromDate: from, toDate: to }));
    const one = [{ accountId: w.payables._id, currency: "JOD", debitMinor: 0, creditMinor: AMOUNT }];
    expect(await move(JOURNAL_DATE, JOURNAL_DATE)).toEqual(one);
    expect(await move(JOURNAL_DATE + 1, JOURNAL_DATE + 5)).toEqual([]);
    expect(await move(JOURNAL_DATE - 5, JOURNAL_DATE - 1)).toEqual([]);
    expect(await move(JOURNAL_DATE - 5, JOURNAL_DATE + 5, [w.counterAccount._id])).toEqual([{ accountId: w.counterAccount._id, currency: "JOD", debitMinor: AMOUNT, creditMinor: 0 }]);
  });
});

describe("SCRUM-1057 D5 combine: when the manual journals cannot be read in full", () => {
  async function overLimitWorld() {
    const w = await world(`over_${nextKey()}`);
    await w.t.run(async (ctx) => {
      for (let i = 0; i <= MANUAL_EVENT_LIMIT; i += 1) {
        await ctx.db.insert("accountingEvents", {
          orgId: w.orgId, eventType: "MANUAL_JOURNAL_POSTED", sourceType: "manual", sourceId: `o${i}`, eventVersion: 1, idempotencyKey: `over_${i}`,
          occurredAt: JOURNAL_DATE, accountingDate: JOURNAL_DATE, currency: "JOD", payload: {}, status: "POSTED", createdBy: w.posterId, createdAt: Date.now(),
        });
      }
    });
    return w;
  }
  const request = (w: World) => ({ orgId: w.orgId, accounts: new Set([w.payables._id]), sign: "ACCOUNT" as const, cutoff: undefined });

  test("a reader under verifyOpeningRead is refused, not given a zero manual amount", async () => {
    const w = await overLimitWorld();
    const outcome = await w.t.run(async (ctx) => combineWithManualOrExhaust(ctx as never, request(w), new Map([["JOD", 9]]), new Map()).then(() => "returned", (error: unknown) => error instanceof ReadHeadroomExhausted ? "exhausted" : "other"));
    expect(outcome).toBe("exhausted");
  });

  test("a reader with no unavailable state shows the whole difference as the residual", async () => {
    const w = await overLimitWorld();
    const out = await w.t.run((ctx) => combineWithManualOrUnnamed(ctx as never, request(w), new Map([["JOD", 9]]), new Map()));
    expect(out.byCurrency.JOD).toEqual({ glBalanceMinor: 9, subledgerBalanceMinor: 0, discrepancyMinor: 9, manualMinor: 0, residualMinor: 9, isReconciled: false });
  });

  // Seat 2 B2: ledger equal to sub-ledger proves nothing while the manual amount is unknown, because a manual line may be
  // the very thing that makes an unposted sub-ledger amount look posted.
  test("an unknown manual amount is never reported reconciled, even when the two sides agree", async () => {
    const w = await overLimitWorld();
    const out = await w.t.run((ctx) => combineWithManualOrUnnamed(ctx as never, request(w), new Map([["JOD", 5_000]]), new Map([["JOD", 5_000]])));
    expect(out.byCurrency.JOD).toEqual({ glBalanceMinor: 5_000, subledgerBalanceMinor: 5_000, discrepancyMinor: 0, manualMinor: 0, residualMinor: 0, isReconciled: false });
    expect(out.isReconciled).toBe(false);
  });

  test("with nothing on the ledger side at all there is nothing a manual line could hide", async () => {
    const w = await overLimitWorld();
    const out = await w.t.run((ctx) => combineWithManualOrUnnamed(ctx as never, request(w), new Map(), new Map()));
    expect(out).toEqual({ currencies: [], byCurrency: {}, isReconciled: true });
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

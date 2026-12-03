// @vitest-environment node
// SCRUM-1083 (commit 3): the permanent opening-payable increase event. Its rule is pure; its engine proof refuses anything
// that is not the reviewed item, for the pinned organisation, on a row the door has already raised; the payable basis counts
// the verified increase and nothing else (a proof that fails is UNAVAILABLE, never zero); the as-of rebuild counts it only
// from its own date; the event cannot be reversed at either reversal site; and both supplier payment doors are bounded by
// the effective (undated) amount while stamping the day of the payment.
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { dbSnapshot } from "../test-utils/dbSnapshot";
import {
  DEC_2_NOON, HARNESS_MODULES, PAYABLE_BASE_MINOR, PAYABLE_INCREASE_MINOR, postEventRef, raisePayableRow, reverseDirectRef,
  reverseWorkflowRef, seedCloseWorld, seedOpeningPayable, type CloseWorld, type PayableWorld,
} from "../test-utils/scrum1083Fixture";
import { api } from "./_generated/api";
import schema from "./schema";
import type { MutationCtx } from "./_generated/server";
import { ruleOpeningPayableIncrease } from "./accounting/openingPayableIncrease";
import {
  OPENING_PAYABLE_INCREASE_EVENT, OPENING_PAYABLE_INCREASE_SOURCE, OPENING_PAYABLE_INCREASE_VERSION, openingPayableIncreaseKey,
} from "./utils/openingPayableIncreasePayload";
import { openingPayableBasis } from "./utils/openingSupplierBasis";
import { SCRUM1083_PAID_AT } from "./utils/scrum1083Targets";

const allow = vi.hoisted(() => ({ org: undefined as string | undefined, item: undefined as Record<string, unknown> | undefined }));
vi.mock("./utils/scrum1083Targets", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./utils/scrum1083Targets")>();
  return {
    ...actual,
    get SCRUM1083_ORG_ID() { return allow.org ?? actual.SCRUM1083_ORG_ID; },
    get SCRUM1083_PAYABLE_INCREASE() { return allow.item ?? actual.SCRUM1083_PAYABLE_INCREASE; },
  };
});
const MODULES = { ...import.meta.glob("./**/*.*s"), ...HARNESS_MODULES };
const allTables = Object.keys(schema.tables);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(DEC_2_NOON));
});
afterEach(() => {
  vi.useRealTimers();
  allow.org = undefined;
  allow.item = undefined;
});

async function world(suffix: string): Promise<{ w: CloseWorld; p: PayableWorld }> {
  const w = await seedCloseWorld(MODULES, suffix);
  allow.org = w.orgId;
  const p = await seedOpeningPayable(w, SCRUM1083_PAID_AT);
  allow.item = p.item;
  return { w, p };
}
const payloadOf = (p: PayableWorld, over: Record<string, unknown> = {}) => ({
  itemId: "E9", payableId: String(p.payableId), openingDraftId: String(p.draftId), openingRowKey: p.item.openingRowKey,
  increaseMinor: PAYABLE_INCREASE_MINOR, ...over,
});
const command = (w: CloseWorld, p: PayableWorld, over: Record<string, unknown> = {}, payloadOver: Record<string, unknown> = {}) => ({
  orgId: w.orgId, eventType: OPENING_PAYABLE_INCREASE_EVENT, sourceType: OPENING_PAYABLE_INCREASE_SOURCE, sourceId: String(p.payableId),
  eventVersion: OPENING_PAYABLE_INCREASE_VERSION, accountingDate: SCRUM1083_PAID_AT, currency: "JOD",
  idempotencyKey: openingPayableIncreaseKey(String(p.payableId)), payload: payloadOf(p, payloadOver), actorId: w.ownerId, ...over,
});
const post = (w: CloseWorld, p: PayableWorld, over: Record<string, unknown> = {}, payloadOver: Record<string, unknown> = {}) =>
  w.t.mutation(postEventRef, command(w, p, over, payloadOver) as never);
const eventOf = (w: CloseWorld, p: PayableWorld) => w.t.run(async (ctx) => (await ctx.db.query("accountingEvents")
  .withIndex("by_org_event_source_version", (q) => q.eq("orgId", w.orgId).eq("eventType", OPENING_PAYABLE_INCREASE_EVENT)
    .eq("sourceType", OPENING_PAYABLE_INCREASE_SOURCE).eq("sourceId", String(p.payableId))).collect())[0] ?? null);
const basisOf = (w: CloseWorld, p: PayableWorld) => w.t.run(async (ctx) => {
  const row = await ctx.db.get(p.payableId);
  return await openingPayableBasis(ctx, w.orgId, row!);
});
const refusesWithoutWriting = async (w: CloseWorld, attempt: () => Promise<unknown>, pattern: RegExp) => {
  const snapshot = await dbSnapshot(w.t, allTables);
  await expect(attempt()).rejects.toThrow(pattern);
  expect(await dbSnapshot(w.t, allTables)).toEqual(snapshot);
};
const UNVERIFIED = /could not be verified/;
const UNAVAILABLE = /cannot be verified/;

describe("the rule", () => {
  test("is pure: Dr Retained Earnings, Cr the row's own opening control by the increase, and refuses a malformed payload", () => {
    const rule = ruleOpeningPayableIncrease({ itemId: "E9", payableId: "p", openingDraftId: "d", openingRowKey: "oballoc-10", increaseMinor: 1_500_000 });
    expect(rule.category).toBe("ADJUSTMENT");
    expect(rule.lines).toMatchObject([
      { accountSystemKey: "RETAINED_EARNINGS", debitMinor: 1_500_000, creditMinor: 0 },
      { openingSource: { draftId: "d", rowKey: "oballoc-10" }, debitMinor: 0, creditMinor: 1_500_000 },
    ]);
    for (const bad of [{ itemId: "E9" }, { itemId: "E9", payableId: "p", openingDraftId: "d", openingRowKey: "k", increaseMinor: -1 },
      { itemId: "E9", payableId: "p", openingDraftId: "d", openingRowKey: "k", increaseMinor: 1, extra: 1 }, null]) {
      expect(() => ruleOpeningPayableIncrease(bad)).toThrow(UNVERIFIED);
    }
  });
});

describe("the engine proof", () => {
  test("refuses every posting that is not the reviewed item on a raised row, and writes nothing", async () => {
    const { w, p } = await world("hook");
    // The row is NOT yet raised: the stored amount must already hold the increase.
    await refusesWithoutWriting(w, () => post(w, p), UNVERIFIED);
    await raisePayableRow(w, p);
    const refusals: Array<[string, Record<string, unknown>, Record<string, unknown>]> = [
      ["a different increase", {}, { increaseMinor: PAYABLE_INCREASE_MINOR + 1 }],
      ["an unregistered item id", {}, { itemId: "E8" }],
      ["a different row key", {}, { openingRowKey: "oballoc-11" }],
      ["a date other than the item's", { accountingDate: SCRUM1083_PAID_AT - 1000 }, {}],
      ["an unexpected key", { idempotencyKey: "other-key" }, {}],
      ["an unexpected version", { eventVersion: 2 }, {}],
      ["an unexpected source type", { sourceType: "sourcingPayables" }, {}],
      ["a foreign currency", { currency: "USD" }, {}],
    ];
    for (const [, over, payloadOver] of refusals) await refusesWithoutWriting(w, () => post(w, p, over, payloadOver), UNVERIFIED);
  });

  test("refuses another organisation and an unregistered row", async () => {
    const { w, p } = await world("org");
    await raisePayableRow(w, p);
    allow.org = "not-this-org";
    await refusesWithoutWriting(w, () => post(w, p), UNVERIFIED);
    allow.org = w.orgId;
    allow.item = { ...p.item, payableId: "another-row" };
    await refusesWithoutWriting(w, () => post(w, p), UNVERIFIED);
  });

  test("refuses when the stored row has drifted from the pinned base", async () => {
    const { w, p } = await world("drift");
    await w.t.run((ctx) => ctx.db.patch(p.payableId, { amountDue: (PAYABLE_BASE_MINOR + PAYABLE_INCREASE_MINOR) / 1000 + 1 }));
    await refusesWithoutWriting(w, () => post(w, p), UNVERIFIED);
  });

  test("posts the owner-approved journal: Dr Retained Earnings 1,500.000, Cr the opening control account, on the pinned date", async () => {
    const { w, p } = await world("post");
    await raisePayableRow(w, p);
    await post(w, p);
    const event = (await eventOf(w, p))!;
    expect(event.status).toBe("POSTED");
    const journal = (await w.t.run((ctx) => ctx.db.get(event.journalEntryId!)))!;
    expect(journal).toMatchObject({ status: "POSTED", category: "ADJUSTMENT", accountingDate: SCRUM1083_PAID_AT });
    const lines = await w.t.run((ctx) => ctx.db.query("journalLines").withIndex("by_journal_entry", (q) => q.eq("journalEntryId", journal._id)).collect());
    expect(lines).toHaveLength(2);
    expect(lines.find((l) => l.debitMinor === PAYABLE_INCREASE_MINOR)?.accountId).not.toBe(p.controlAccountId);
    expect(lines.find((l) => l.creditMinor === PAYABLE_INCREASE_MINOR)?.accountId).toBe(p.controlAccountId);
  });
  test("refuses a posting when an event of the type already exists for the row, even under another key", async () => {
    const { w, p } = await world("prior");
    await raisePayableRow(w, p);
    await post(w, p);
    const event = (await eventOf(w, p))!;
    // Only the stray copy remains: the key no longer replays, so the hook itself must see the prior event.
    await w.t.run(async (ctx) => {
      const { _id, _creationTime, ...copy } = event;
      void _creationTime;
      await ctx.db.insert("accountingEvents", { ...copy, eventVersion: 2, idempotencyKey: "stray" });
      await ctx.db.delete(_id);
    });
    await refusesWithoutWriting(w, () => post(w, p), UNVERIFIED);
  });
});

describe("the payable basis", () => {
  test("counts the verified increase, and a raised row without a verified event is unavailable", async () => {
    const { w, p } = await world("basis");
    expect(await basisOf(w, p)).toMatchObject({ amountMinor: PAYABLE_BASE_MINOR, baseAmountMinor: PAYABLE_BASE_MINOR });
    await raisePayableRow(w, p);
    // Raised by hand, no event: the row exceeds its allocation without proof.
    await expect(basisOf(w, p)).rejects.toThrow(UNAVAILABLE);
    await post(w, p);
    expect(await basisOf(w, p)).toMatchObject({
      amountMinor: PAYABLE_BASE_MINOR + PAYABLE_INCREASE_MINOR, baseAmountMinor: PAYABLE_BASE_MINOR,
      increase: { increaseMinor: PAYABLE_INCREASE_MINOR, accountingDate: SCRUM1083_PAID_AT },
    });
  });

  test("a proof that fails makes the payable UNAVAILABLE, never zero: every tamper of the stored proof is refused", async () => {
    const { w, p } = await world("proof");
    await raisePayableRow(w, p);
    await post(w, p);
    const event = (await eventOf(w, p))!;
    const journalId = event.journalEntryId!;
    const lineIds = (await w.t.run((ctx) => ctx.db.query("journalLines").withIndex("by_journal_entry", (q) => q.eq("journalEntryId", journalId)).collect())).map((l) => l._id);
    const tamper = async (change: (ctx: MutationCtx) => Promise<void>, undo: (ctx: MutationCtx) => Promise<void>) => {
      await w.t.run(change);
      await expect(basisOf(w, p)).rejects.toThrow(UNAVAILABLE);
      await w.t.run(undo);
      expect(await basisOf(w, p)).toMatchObject({ amountMinor: PAYABLE_BASE_MINOR + PAYABLE_INCREASE_MINOR });
    };
    await tamper((ctx) => ctx.db.patch(journalId, { status: "REVERSED" }), (ctx) => ctx.db.patch(journalId, { status: "POSTED" }));
    await tamper((ctx) => ctx.db.patch(event._id, { status: "FAILED" }), (ctx) => ctx.db.patch(event._id, { status: "POSTED" }));
    await tamper((ctx) => ctx.db.patch(lineIds[0], { debitMinor: 1, creditMinor: 0 }),
      (ctx) => ctx.db.patch(lineIds[0], { debitMinor: PAYABLE_INCREASE_MINOR, creditMinor: 0 }));
  });

  test("a second event for the row is a contradiction and makes it unavailable", async () => {
    const { w, p } = await world("twice");
    await raisePayableRow(w, p);
    await post(w, p);
    const event = (await eventOf(w, p))!;
    await w.t.run(async (ctx) => {
      const { _id, _creationTime, ...copy } = event;
      void _id; void _creationTime;
      await ctx.db.insert("accountingEvents", { ...copy, eventVersion: 2, idempotencyKey: "second" });
    });
    await expect(basisOf(w, p)).rejects.toThrow(UNAVAILABLE);
  });
});

describe("the as-of rebuild", () => {
  test("counts the increase on its own date, and is unavailable (never wrong) before it", async () => {
    const { w, p } = await world("asof");
    await raisePayableRow(w, p);
    await post(w, p);
    const onDate = await w.asOwner.query(api.accountingReports.supplierPayablesReconciliation, { orgId: w.orgId, toDate: SCRUM1083_PAID_AT });
    expect(onDate).toMatchObject({ isReconciled: true });
    expect(onDate.byCurrency.JOD).toMatchObject({ glBalanceMinor: PAYABLE_BASE_MINOR + PAYABLE_INCREASE_MINOR, subledgerBalanceMinor: PAYABLE_BASE_MINOR + PAYABLE_INCREASE_MINOR });
    // Before the increase's date the control account holds a later line: the report says so instead of comparing unlike things.
    const before = await w.asOwner.query(api.accountingReports.supplierPayablesReconciliation, { orgId: w.orgId, toDate: SCRUM1083_PAID_AT - 86_400_000 });
    expect(before).toMatchObject({ status: "UNAVAILABLE", unavailableReason: "POST_CUTOFF_ACTIVITY", isReconciled: false });
  });
});
describe("reversal", () => {
  const NOT_REVERSIBLE = /cannot be reversed here/;
  async function posted(suffix: string) {
    const { w, p } = await world(suffix);
    await raisePayableRow(w, p);
    await post(w, p);
    return { w, p, original: (await eventOf(w, p))! };
  }
  test("the direct reversal door refuses and writes nothing", async () => {
    const { w, original } = await posted("rev-direct");
    await refusesWithoutWriting(w, () => w.t.mutation(reverseDirectRef, { orgId: w.orgId, originalEventId: original._id, reversalDate: DEC_2_NOON, actorId: w.ownerId, key: "rev-direct" }), NOT_REVERSIBLE);
  });
  test("the workflow reversal door refuses and writes nothing", async () => {
    const { w, p } = await posted("rev-workflow");
    await refusesWithoutWriting(w, () => w.t.mutation(reverseWorkflowRef, {
      orgId: w.orgId, sourceType: OPENING_PAYABLE_INCREASE_SOURCE, sourceId: String(p.payableId), eventType: OPENING_PAYABLE_INCREASE_EVENT,
      eventVersion: OPENING_PAYABLE_INCREASE_VERSION, reversalDate: DEC_2_NOON, actorId: w.ownerId, key: "rev-workflow",
    }), NOT_REVERSIBLE);
  });
});

describe("the supplier payment doors", () => {
  async function paid(suffix: string) {
    const { w, p } = await world(suffix);
    await raisePayableRow(w, p);
    await post(w, p);
    return { w, p };
  }
  const partial = (w: CloseWorld, p: PayableWorld, amount: number, key: string) =>
    w.asOwner.mutation(api.sourcingPayables.recordPartialPayment, { orgId: w.orgId, payableId: p.payableId, amount, paymentMethod: "CASH", idempotencyKey: key });

  test("recordPartialPayment is bounded by the effective amount (undated) and stamps the day of payment, not the increase date", async () => {
    const { w, p } = await paid("partial");
    // Above the opening allocation (18,986.350) but within the effective amount (20,486.350).
    await partial(w, p, 19_000, "k1");
    const payment = (await w.t.run((ctx) => ctx.db.query("openingPayablePayments").collect())).find((row) => row.payableId === p.payableId)!;
    expect(payment.amountMinor).toBe(19_000_000);
    expect(payment.occurredAt).toBe(DEC_2_NOON);
    expect(payment.occurredAt).toBeGreaterThan(SCRUM1083_PAID_AT);
    // Past the effective amount: refused, nothing written.
    await refusesWithoutWriting(w, () => partial(w, p, 1_486.351, "k2"), /./);
  });

  test("markPaid settles exactly the effective amount still owed", async () => {
    const { w, p } = await paid("markpaid");
    await partial(w, p, 19_000, "k1");
    await w.asOwner.mutation(api.sourcingPayables.markPaid, { orgId: w.orgId, payableId: p.payableId, paymentMethod: "CASH", expectedSettlementAmountMinor: 1_486_350, idempotencyKey: "k2" });
    const row = (await w.t.run((ctx) => ctx.db.get(p.payableId)))!;
    expect(row).toMatchObject({ status: "PAID", amountDue: 20_486.35, amountPaid: 20_486.35 });
    const payments = (await w.t.run((ctx) => ctx.db.query("openingPayablePayments").collect())).filter((r) => r.payableId === p.payableId);
    expect(payments.map((r) => r.amountMinor).sort((x, y) => x - y)).toEqual([1_486_350, 19_000_000]);
    expect(payments.every((r) => r.occurredAt === DEC_2_NOON)).toBe(true);
  });
});

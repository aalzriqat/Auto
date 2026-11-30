import { makeFunctionReference } from "convex/server";
import { afterEach, describe, expect, test, vi } from "vitest";
import { dbSnapshot } from "../test-utils/dbSnapshot";
import {
  ALLOCATION, claimEvents, claimRow, CORRECTED, door, ledgerSoundProblems, net, OPENING_DATE, plan, receive, REDUCTION, RETAINED,
  seedClaimWorld, SUSPENSE, SUSPENSE_SIDE, type ClaimWorld,
} from "../test-utils/openingClaimFixture";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import schema from "./schema";
import { openingRecoveryBasis } from "./utils/openingSupplierBasis";

/**
 * SCRUM-1019 opening supplier-claim correction (2 of 4): refusals. Every refusal leaves the database exactly as it was.
 */
const allow = vi.hoisted(() => ({ org: undefined as string | undefined, items: undefined as unknown, owners: undefined as string[] | undefined }));
vi.mock("./utils/scrum1019Items", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./utils/scrum1019Items")>();
  return {
    ...actual,
    get SCRUM1019_ORG_ID() { return allow.org ?? actual.SCRUM1019_ORG_ID; },
    get SCRUM1019_OWNER_IDS() { return allow.owners ?? actual.SCRUM1019_OWNER_IDS; },
  };
});
vi.mock("./utils/scrum1019OpeningClaimItems", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./utils/scrum1019OpeningClaimItems")>();
  return { ...actual, get SCRUM1019_OPENING_CLAIM_ITEMS() { return (allow.items as typeof actual.SCRUM1019_OPENING_CLAIM_ITEMS | undefined) ?? actual.SCRUM1019_OPENING_CLAIM_ITEMS; } };
});

const MODULES = {
  ...import.meta.glob("./**/*.*s"),
  "./__scrum1019WrappedHarness.ts": () => import("../test-utils/scrum1019WrappedHarness"),
};
const tables = Object.keys(schema.tables);
const reverseDirectRef = makeFunctionReference<"mutation", {
  orgId: Id<"organizations">; originalEventId: Id<"accountingEvents">; reversalDate: number; actorId: Id<"users">; key: string;
}, unknown>("__scrum1019WrappedHarness:reverseDirect");
const reverseWorkflowRef = makeFunctionReference<"mutation", {
  orgId: Id<"organizations">; sourceType: string; sourceId: string; eventType: string; eventVersion?: number;
  reversalDate: number; actorId: Id<"users">; key: string;
}, unknown>("__scrum1019WrappedHarness:reverseWorkflow");

async function seedWorld(label: string, items?: (item: ClaimWorld["item"]) => unknown[]): Promise<ClaimWorld> {
  const w = await seedClaimWorld(MODULES, label);
  allow.org = w.orgId;
  allow.items = items ? items(w.item) : [w.item];
  allow.owners = [w.ownerId, w.owner2Id];
  return w;
}
afterEach(() => {
  vi.useRealTimers();
  allow.org = undefined;
  allow.items = undefined;
  allow.owners = undefined;
});

async function refused(w: ClaimWorld, call: () => Promise<unknown>, text: RegExp): Promise<void> {
  const before = await dbSnapshot(w.t, tables);
  await expect(call()).rejects.toThrow(text);
  expect(await dbSnapshot(w.t, tables)).toEqual(before);
}
const NOW_PLUS = Date.UTC(2026, 10, 21);
const tamperRow = (w: ClaimWorld, patch: Record<string, unknown>) => w.t.run((ctx) => ctx.db.patch(w.recoveries["oballoc-5"], patch as never));

describe("the registry and the pinned row state", () => {
  test("opening claim correction refuses when the registry contradicts itself", async () => {
    const w = await seedWorld("registry", (item) => [{ ...item, suspenseMinor: item.suspenseMinor + 1 }]);
    await refused(w, () => door(w, "apply"), /registry contradicts itself/);
    expect((await plan(w)).registryProblems.length).toBeGreaterThan(0);
  });

  test("opening claim correction refuses when the reduction is not below the allocation", async () => {
    const w = await seedWorld("registry-high", (item) => [{ ...item, reductionMinor: ALLOCATION, retainedEarningsMinor: ALLOCATION + SUSPENSE }]);
    await refused(w, () => door(w, "apply"), /registry contradicts itself/);
  });

  test("opening claim correction refuses a row whose due amount is not the pinned amount", async () => {
    const w = await seedWorld("wrong-due");
    await tamperRow(w, { amountDueMinor: 2_000_000 });
    await refused(w, () => door(w, "apply"), /cannot be applied/);
  });

  test("opening claim correction refuses a row of another supplier", async () => {
    const w = await seedWorld("wrong-supplier");
    const other = await w.t.run((ctx) => ctx.db.insert("suppliers", {
      orgId: w.orgId, displayName: "Someone else", displayNameKey: "someone else", status: "ACTIVE", version: 1, origin: "MANUAL", createdBy: w.ownerId,
      createdAt: 1, updatedBy: w.ownerId, updatedAt: 1,
    }));
    await tamperRow(w, { supplierId: other });
    await refused(w, () => door(w, "apply"), /cannot be applied/);
  });

  test("opening claim correction refuses a row that is not a claim", async () => {
    const w = await seedWorld("wrong-purpose");
    await tamperRow(w, { purpose: "REFUNDABLE_DEPOSIT" });
    await refused(w, () => door(w, "apply"), /cannot be applied/);
  });

  test("opening claim correction refuses a reversed row", async () => {
    const w = await seedWorld("reversed");
    await tamperRow(w, { status: "REVERSED" });
    await refused(w, () => door(w, "apply"), /cannot be applied/);
  });

  test("the opening basis refuses a claim row with no receipt count, never reading it as zero", async () => {
    const w = await seedWorld("no-receipt-seq");
    // The schema makes receiptSeq required, so the database itself refuses to store such a row (the write is rejected).
    await expect(tamperRow(w, { receiptSeq: undefined })).rejects.toThrow(/Validator error/);
    // A row copy without the counter (a legacy shape read some other way) is unavailable to the basis: it throws, it is not 0.
    await expect(w.t.run(async (ctx) => {
      const stored = (await ctx.db.get(w.recoveries["oballoc-5"]))!;
      const { receiptSeq: _dropped, ...legacy } = stored;
      return openingRecoveryBasis(ctx, w.orgId, legacy as typeof stored);
    })).rejects.toThrow(/opening obligation cannot be verified/);
    // The real row is untouched and the door still plans the correction.
    expect((await plan(w)).items[0].reasons).toEqual([]);
  });

  test("opening claim correction refuses when the opening settlement basis is unavailable", async () => {
    const w = await seedWorld("no-basis");
    await w.t.run((ctx) => ctx.db.patch(w.draftId, { status: "VOIDED" }));
    await refused(w, () => door(w, "apply"), /cannot be applied/);
  });

  test("opening claim correction refuses a row of another organisation", async () => {
    const w = await seedWorld("foreign-row");
    allow.items = [{ ...w.item, recoveryId: String(w.other.recoveries["oballoc-5"]) }];
    await refused(w, () => door(w, "apply"), /cannot be applied/);
  });

  test("opening claim correction refuses to apply after a receipt above the corrected amount", async () => {
    const w = await seedWorld("over-received");
    await receive(w, 1_482_000, "oc-over");
    await refused(w, () => door(w, "apply"), /cannot be applied/);
    expect((await plan(w)).items[0].reasons.join(" ")).toMatch(/more is recovered/);
  });

  test("opening claim correction accepts a receipt of exactly the corrected amount before the apply", async () => {
    const w = await seedWorld("exact-received");
    await receive(w, CORRECTED, "oc-exact");
    const result = await door(w, "apply");
    expect(result.row).toEqual({ amountDueMinor: CORRECTED, amountRecoveredMinor: CORRECTED, status: "RECOVERED" });
    expect(await ledgerSoundProblems(w)).toEqual([]);
  });
});

describe("who may call and what may be undone", () => {
  test("opening claim correction refuses an actor who is not a pinned owner", async () => {
    const w = await seedWorld("actor-preparer");
    await refused(w, () => door(w, "apply", { actorId: w.preparerId }), /not one of the pinned owners/);
  });

  test("opening claim correction refuses a pinned user who belongs to no organisation role", async () => {
    const w = await seedWorld("actor-outsider");
    allow.owners = [w.ownerId, w.outsiderId];
    await refused(w, () => door(w, "apply", { actorId: w.outsiderId }), /not a member/);
  });

  test("opening claim correction accepts the second pinned owner", async () => {
    const w = await seedWorld("actor-owner2");
    const result = await door(w, "apply", { actorId: w.owner2Id });
    expect(result.alreadyApplied).toBe(false);
  });

  test("opening claim correction undo before an apply is refused", async () => {
    const w = await seedWorld("undo-first");
    await refused(w, () => door(w, "undo"), /only an applied item is undone/);
  });

  test("opening claim correction undo after the period is closed is refused with the row and the ledger unchanged", async () => {
    const w = await seedWorld("closed");
    await door(w, "apply");
    await w.t.run((ctx) => ctx.db.patch(w.novemberPeriodId, { status: "CLOSED" }));
    const rowBefore = await claimRow(w);
    const netBefore = await net(w);
    await refused(w, () => door(w, "undo"), /period of the opening date is not open/);
    expect(await claimRow(w)).toEqual(rowBefore);
    expect(await net(w)).toEqual(netBefore);
    expect(await claimEvents(w)).toHaveLength(1);
  });

  test("opening claim correction apply in a closed period is refused", async () => {
    const w = await seedWorld("closed-apply");
    await w.t.run((ctx) => ctx.db.patch(w.novemberPeriodId, { status: "CLOSED" }));
    await refused(w, () => door(w, "apply"), /cannot be applied/);
  });
});

describe("no other door can post the event", () => {
  const payload = (w: ClaimWorld, over: Record<string, unknown> = {}) => ({
    itemId: "OC1", direction: "apply", recoveryId: w.item.recoveryId, openingDraftId: w.item.openingDraftId, openingRowKey: w.item.openingRowKey,
    reductionMinor: REDUCTION, retainedEarningsMinor: RETAINED, suspenseMinor: SUSPENSE, suspenseSide: SUSPENSE_SIDE, ...over,
  });
  const command = (w: ClaimWorld, over: Record<string, unknown> = {}, payloadOver: Record<string, unknown> = {}) => ({
    orgId: w.orgId, eventType: "OPENING_SUPPLIER_CLAIM_CORRECTED", sourceType: "openingSupplierClaimCorrections", sourceId: w.item.recoveryId, eventVersion: 1,
    accountingDate: OPENING_DATE, occurredAt: OPENING_DATE, currency: "JOD",
    idempotencyKey: `opening_supplier_claim_correction_${w.item.recoveryId}_apply`, payload: payload(w, payloadOver), ...over,
  });

  test("opening claim correction posting through the generic internal entry point is refused while the row is unchanged", async () => {
    const w = await seedWorld("generic");
    await refused(w, () => w.owner.mutation(internal.accountingLedger.post, command(w)), /could not be verified/);
    expect((await claimRow(w))?.amountDueMinor).toBe(ALLOCATION);
    expect(await claimEvents(w)).toHaveLength(0);
  });

  test("opening claim correction posting through the generic internal entry point after the door ran replays the stored journal", async () => {
    const w = await seedWorld("generic-replay");
    const first = await door(w, "apply");
    const before = await dbSnapshot(w.t, tables);
    const replay = await w.owner.mutation(internal.accountingLedger.post, command(w)) as { alreadyPosted: boolean; journalEntryId: string };
    expect(replay).toMatchObject({ alreadyPosted: true, journalEntryId: first.journalEntryId });
    expect(await dbSnapshot(w.t, tables)).toEqual(before);
  });

  test("opening claim correction posting with another key is refused once the row is corrected and an event exists", async () => {
    const w = await seedWorld("generic-second");
    await door(w, "apply");
    await refused(w, () => w.owner.mutation(internal.accountingLedger.post, command(w, { eventVersion: 3, idempotencyKey: "other" })), /could not be verified/);
  });

  test("opening claim correction undo posted through the generic entry point is refused while the row still holds the corrected amount", async () => {
    const w = await seedWorld("generic-undo");
    await door(w, "apply");
    const undo = command(w, {
      eventVersion: 2, idempotencyKey: `opening_supplier_claim_correction_${w.item.recoveryId}_undo`,
    }, { direction: "undo" });
    const before = await dbSnapshot(w.t, tables);
    await expect(w.owner.mutation(internal.accountingLedger.post, undo)).rejects.toThrow(/could not be verified/);
    expect(await dbSnapshot(w.t, tables)).toEqual(before);
    expect((await claimRow(w))?.amountDueMinor).toBe(CORRECTED);
    expect(await claimEvents(w)).toHaveLength(1);
  });

  test("opening claim correction apply is refused while a FAILED event of the type holds the row, even with the row corrected", async () => {
    const w = await seedWorld("generic-failed-event");
    // Two independent guards refuse this: the hook's "no event of this type exists" check and the recognisable-ceiling proof
    // (an unprovable stored event makes the ceiling unavailable). Removing either alone leaves this test green; removing both turns it red.
    await w.t.run(async (ctx) => {
      await ctx.db.insert("accountingEvents", {
        orgId: w.orgId, eventType: "OPENING_SUPPLIER_CLAIM_CORRECTED", sourceType: "openingSupplierClaimCorrections", sourceId: w.item.recoveryId,
        eventVersion: 9, idempotencyKey: "failed-earlier-attempt", occurredAt: OPENING_DATE, accountingDate: OPENING_DATE, currency: "JOD",
        payload: {}, status: "FAILED", createdBy: w.ownerId, createdAt: OPENING_DATE,
      });
      await ctx.db.patch(w.recoveries["oballoc-5"], { amountDueMinor: CORRECTED });
    });
    const before = await dbSnapshot(w.t, tables);
    await expect(w.owner.mutation(internal.accountingLedger.post, command(w))).rejects.toThrow(/could not be verified/);
    expect(await dbSnapshot(w.t, tables)).toEqual(before);
    expect((await claimEvents(w)).map((event) => event.status)).toEqual(["FAILED"]);
  });

  test("opening claim correction posting of an item the registry does not name is refused", async () => {
    const w = await seedWorld("generic-unregistered");
    await tamperRow(w, { amountDueMinor: ALLOCATION - 1_000 });
    await refused(w, () => w.owner.mutation(internal.accountingLedger.post, command(w, {}, { reductionMinor: 1_000, retainedEarningsMinor: 1_000, suspenseMinor: 0, suspenseSide: "DEBIT" })), /could not be verified/);
  });

  test("opening claim correction posting with a registry-less deployment is refused", async () => {
    const w = await seedWorld("generic-no-registry", () => []);
    await tamperRow(w, { amountDueMinor: CORRECTED });
    await refused(w, () => w.owner.mutation(internal.accountingLedger.post, command(w)), /could not be verified/);
  });

  test("opening claim correction posting against another organisation is refused", async () => {
    const w = await seedWorld("generic-cross-org");
    await refused(w, () => w.other.owner.mutation(internal.accountingLedger.post, command(w, { orgId: w.other.orgId })), /could not be verified/);
    expect((await w.t.run((ctx) => ctx.db.get(w.other.recoveries["oballoc-5"])))?.amountDueMinor).toBe(ALLOCATION);
  });

  test("opening claim correction posting on another date is refused", async () => {
    const w = await seedWorld("generic-date");
    await tamperRow(w, { amountDueMinor: CORRECTED });
    await refused(w, () => w.owner.mutation(internal.accountingLedger.post, command(w, { accountingDate: OPENING_DATE + 86_400_000, occurredAt: OPENING_DATE + 86_400_000 })), /could not be verified/);
  });

  test("opening claim correction posting with a changed payload figure is refused", async () => {
    const w = await seedWorld("generic-figures");
    await tamperRow(w, { amountDueMinor: CORRECTED });
    await refused(w, () => w.owner.mutation(internal.accountingLedger.post, command(w, {}, { retainedEarningsMinor: RETAINED + 4_000, suspenseMinor: SUSPENSE + 4_000 })), /could not be verified/);
  });

  test("opening claim correction posting with an unknown version is refused", async () => {
    const w = await seedWorld("generic-version");
    await tamperRow(w, { amountDueMinor: CORRECTED });
    await refused(w, () => w.owner.mutation(internal.accountingLedger.post, command(w, { eventVersion: 3 })), /could not be verified/);
  });
});

describe("the generic reversal", () => {
  test("opening claim correction cannot be reversed through the direct reversal door", async () => {
    const w = await seedWorld("reverse-direct");
    const applied = await door(w, "apply");
    await refused(w, () => w.t.mutation(reverseDirectRef, {
      orgId: w.orgId, originalEventId: applied.eventId as Id<"accountingEvents">, reversalDate: NOW_PLUS, actorId: w.ownerId, key: "rev-direct",
    }), /undone through the correction itself/);
  });

  test("opening claim correction cannot be reversed or queued through the workflow reversal door", async () => {
    const w = await seedWorld("reverse-workflow");
    await door(w, "apply");
    await refused(w, () => w.t.mutation(reverseWorkflowRef, {
      orgId: w.orgId, sourceType: "openingSupplierClaimCorrections", sourceId: w.item.recoveryId, eventType: "OPENING_SUPPLIER_CLAIM_CORRECTED",
      eventVersion: 1, reversalDate: NOW_PLUS, actorId: w.ownerId, key: "rev-workflow",
    }), /undone through the correction itself/);
  });

  test("opening claim correction is refused, not queued, by the workflow reversal door when no period is open at the reversal date", async () => {
    const w = await seedWorld("reverse-workflow-no-period");
    await door(w, "apply");
    const before = await dbSnapshot(w.t, tables);
    await expect(w.t.mutation(reverseWorkflowRef, {
      orgId: w.orgId, sourceType: "openingSupplierClaimCorrections", sourceId: w.item.recoveryId, eventType: "OPENING_SUPPLIER_CLAIM_CORRECTED",
      eventVersion: 1, reversalDate: Date.UTC(2031, 5, 1), actorId: w.ownerId, key: "rev-workflow-no-period",
    })).rejects.toThrow(/undone through the correction itself/);
    expect(await dbSnapshot(w.t, tables)).toEqual(before);
  });

  test("opening claim correction undo event cannot be reversed either", async () => {
    const w = await seedWorld("reverse-undo");
    await door(w, "apply");
    const undone = await door(w, "undo");
    await refused(w, () => w.t.mutation(reverseDirectRef, {
      orgId: w.orgId, originalEventId: undone.eventId as Id<"accountingEvents">, reversalDate: NOW_PLUS, actorId: w.ownerId, key: "rev-undo",
    }), /undone through the correction itself/);
  });
});

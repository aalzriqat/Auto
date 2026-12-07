import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { makeFunctionReference } from "convex/server";
import { dbSnapshot } from "../test-utils/dbSnapshot";
import { applyRef, newAllow, NOV_END, planRef, seedEstarWorld, type EstarWorld } from "../test-utils/scrum1082Fixture";
import { DEC_2_NOON, HARNESS_MODULES, postEventRef, reverseDirectRef, reverseWorkflowRef } from "../test-utils/scrum1083Fixture";
import { api, internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { enqueuePendingReversal } from "./accounting/outboxIngress";
import schema from "./schema";

/**
 * SCRUM-1082 (2 of 2): what must be refused, each time with nothing written. The retirement event cannot be reversed at any door, A1
 * cannot be undone under it, row A cannot be restored out of ARCHIVED, the engine refuses a tampered or off-pin posting, and the door
 * refuses every drifted baseline, wrong actor, wrong confirm and unpinned organisation.
 */
const allow = vi.hoisted(() => ({
  org: undefined as string | undefined, items: undefined as unknown, owners: undefined as string[] | undefined,
  targets: undefined as unknown, owner: undefined as string | undefined,
}));
vi.mock("./utils/scrum1019Items", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./utils/scrum1019Items")>();
  return {
    ...actual,
    get SCRUM1019_ORG_ID() { return allow.org ?? actual.SCRUM1019_ORG_ID; },
    get SCRUM1019_ITEMS() { return (allow.items as typeof actual.SCRUM1019_ITEMS | undefined) ?? actual.SCRUM1019_ITEMS; },
    get SCRUM1019_OWNER_IDS() { return allow.owners ?? actual.SCRUM1019_OWNER_IDS; },
  };
});
vi.mock("./utils/scrum1082Targets", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./utils/scrum1082Targets")>();
  return {
    ...actual,
    get SCRUM1082_ORG_ID() { return allow.org ?? actual.SCRUM1082_ORG_ID; },
    get SCRUM1082_OWNER_ID() { return allow.owner ?? actual.SCRUM1082_OWNER_ID; },
    get SCRUM1082_TARGETS() { return (allow.targets as typeof actual.SCRUM1082_TARGETS | undefined) ?? actual.SCRUM1082_TARGETS; },
  };
});
vi.mock("./rateLimit", () => ({
  rateLimiter: { limit: vi.fn().mockResolvedValue({ ok: true }), check: vi.fn().mockResolvedValue({ ok: true, retryAfter: 0 }) },
  checkTenantWriteLimit: vi.fn().mockResolvedValue({ ok: true, retryAfter: 0 }),
}));

const MODULES = { ...import.meta.glob("./**/*.*s"), ...HARNESS_MODULES, "./__scrum1019WrappedHarness.ts": () => import("../test-utils/scrum1019WrappedHarness") };
const allTables = Object.keys(schema.tables);
const undoRef = makeFunctionReference<"mutation", { actorId: Id<"users">; mode: "rehearse" | "apply"; direction: "apply" | "undo"; itemIds: string[]; now: number }, unknown>("__scrum1019WrappedHarness:runWrapped");
const NOT_REVERSIBLE = "ESTAR_RETIRED_NOT_REVERSIBLE";
const STAYS_ARCHIVED = "ESTAR_RETIRED_VEHICLE_STAYS_ARCHIVED";
const NOT_DELETABLE = "ESTAR_RETIRED_VEHICLE_NOT_DELETABLE";

let counter = 0;
const seed = async (): Promise<EstarWorld> => {
  counter += 1;
  Object.assign(allow, newAllow());
  return await seedEstarWorld(MODULES, allow as ReturnType<typeof newAllow>, `r${counter}`);
};
beforeEach(() => { vi.useFakeTimers({ toFake: ["Date"] }); });
afterEach(() => {
  vi.useRealTimers();
  Object.assign(allow, { org: undefined, items: undefined, owners: undefined, targets: undefined, owner: undefined });
});

const applied = async (): Promise<EstarWorld> => {
  const w = await seed();
  await w.t.mutation(applyRef, { actorId: w.ownerId, confirm: "SCRUM-1082", mode: "apply" });
  vi.setSystemTime(new Date(DEC_2_NOON));
  return w;
};
type Refusal = { data?: { code?: string; message?: string } | string; message?: string };
const dataText = (data: Refusal["data"]): string => (typeof data === "string" ? data : [data?.code, data?.message].join(" "));
const textOf = (e: Refusal | null): string => [dataText(e?.data), e?.message].join(" ");

/** The attempt must be refused (matching `pattern`) and leave every table exactly as it was. */
async function refuses(w: EstarWorld, attempt: () => Promise<unknown>, pattern: RegExp | string): Promise<void> {
  const before = await dbSnapshot(w.t, allTables);
  const error = await attempt().then(() => null, (e: unknown) => e as Refusal);
  expect(error, "the attempt must be refused").not.toBeNull();
  const text = textOf(error);
  expect(typeof pattern === "string" ? text.includes(pattern) : pattern.test(text), `refusal text was: ${text}`).toBe(true);
  expect(await dbSnapshot(w.t, allTables)).toEqual(before);
}
/** Another stock car bought for cash after the retirement date: the books and the stock list both gain it. */
const otherCar = (w: EstarWorld, tag: string) => w.asOwner.mutation(api.vehicles.create, {
  orgId: w.orgId, idempotencyKey: `other-${tag}`, vin: `KAB${tag.toUpperCase().replace(/[IOQ]/g, "X")}00000000000`.slice(0, 17), make: "Other", model: "Car", year: 2023, mileage: 0, color: "White",
  fuelType: "Petrol", transmission: "Automatic", sellingPrice: 2000, status: "AVAILABLE", sourceType: "STOCK", purchasePrice: 1000, purchasePaymentMethod: "CASH",
});
const retirementEvent = async (w: EstarWorld): Promise<Doc<"accountingEvents">> =>
  (await w.t.run((ctx) => ctx.db.query("accountingEvents").withIndex("by_org", (q) => q.eq("orgId", w.orgId)).collect())).find((e) => e.eventType === "OPENING_STOCK_DUPLICATE_RETIRED")!;

describe("the retirement event cannot be reversed at any door", () => {
  test("the internal ledger door refuses", async () => {
    const w = await applied();
    const event = await retirementEvent(w);
    await refuses(w, () => w.asOwner.mutation(internal.accountingLedger.reverse, { orgId: w.orgId, originalEventId: event._id, reversalDate: DEC_2_NOON, reason: "attempt", idempotencyKey: "rev-ledger" }), NOT_REVERSIBLE);
  });
  test("the engine refuses a direct reversal", async () => {
    const w = await applied();
    const event = await retirementEvent(w);
    await refuses(w, () => w.t.mutation(reverseDirectRef, { orgId: w.orgId, originalEventId: event._id, reversalDate: DEC_2_NOON, actorId: w.ownerId, key: "rev-direct" }), NOT_REVERSIBLE);
  });
  test("the workflow reversal refuses in an open period", async () => {
    const w = await applied();
    const event = await retirementEvent(w);
    await refuses(w, () => w.t.mutation(reverseWorkflowRef, {
      orgId: w.orgId, sourceType: event.sourceType, sourceId: event.sourceId, eventType: event.eventType, eventVersion: event.eventVersion, reversalDate: DEC_2_NOON, actorId: w.ownerId, key: "rev-wf",
    }), NOT_REVERSIBLE);
  });
  test("the deferred workflow reversal refuses where no period is open, before queueing anything", async () => {
    const w = await applied();
    const event = await retirementEvent(w);
    await refuses(w, () => w.t.mutation(reverseWorkflowRef, {
      orgId: w.orgId, sourceType: event.sourceType, sourceId: event.sourceId, eventType: event.eventType, eventVersion: event.eventVersion, reversalDate: Date.UTC(2027, 5, 1), actorId: w.ownerId, key: "rev-wf-deferred",
    }), NOT_REVERSIBLE);
    expect(await w.t.run((ctx) => ctx.db.query("pendingAccountingEvents").collect())).toEqual([]);
  });
  test("a REVERSE row already in the outbox is refused by the worker and reverses nothing", async () => {
    const w = await applied();
    const event = await retirementEvent(w);
    const rowId = await w.t.run((ctx) => ctx.db.insert("pendingAccountingEvents", {
      orgId: w.orgId, kind: "REVERSE", status: "PENDING", idempotencyKey: "rev-outbox", accountingDate: DEC_2_NOON, actorId: w.ownerId,
      reason: "attempt", attempts: 0, createdAt: Date.now(), sourceType: event.sourceType, sourceId: event.sourceId, originalEventId: event._id,
    }));
    const claim = await w.t.mutation(internal.accountingOutbox.claimOutboxRow, { rowId });
    if (!claim.claimed) throw new Error("the row was not claimed");
    await refuses(w, () => w.t.mutation(internal.accountingOutbox.postOutboxRow, { rowId, attemptId: claim.attemptId, generation: claim.generation }), NOT_REVERSIBLE);
    expect((await w.t.run((ctx) => ctx.db.get(event._id)))?.status).toBe("POSTED");
    expect(typeof enqueuePendingReversal).toBe("function");
  });
});

describe("A1 cannot be undone under the retirement, and row A cannot be restored", () => {
  test("the SCRUM-1019 door refuses to undo A1 once the retirement exists", async () => {
    const w = await applied();
    await refuses(w, () => w.t.mutation(undoRef, { actorId: w.ownerId, mode: "apply", direction: "undo", itemIds: ["A1"], now: Date.now() }), /SCRUM-1019|retire|A1/i);
  });
  test("vehicles.update refuses to restore row A", async () => {
    const w = await applied();
    await refuses(w, () => w.asOwner.mutation(api.vehicles.update, { orgId: w.orgId, vehicleId: w.rowA, status: "AVAILABLE" }), STAYS_ARCHIVED);
  });
  test("vehicleEdits.requestUpdate refuses to restore row A", async () => {
    const w = await applied();
    await refuses(w, () => w.asOwner.mutation(api.vehicleEdits.requestUpdate, { orgId: w.orgId, vehicleId: w.rowA, payload: { status: "AVAILABLE" } }), STAYS_ARCHIVED);
  });
  test("vehicleRequests.create refuses to restore row A", async () => {
    const w = await applied();
    await refuses(w, () => w.asOwner.mutation(api.vehicleRequests.create, { orgId: w.orgId, vehicleId: w.rowA, requestedStatus: "AVAILABLE" }), STAYS_ARCHIVED);
  });
  test("a status request written before the retirement is refused when approved after it", async () => {
    const w = await seed();
    await w.asOwner.mutation(api.vehicleRequests.create, { orgId: w.orgId, vehicleId: w.rowA, requestedStatus: "IN_REPAIR" });
    const requestId = (await w.t.run((ctx) => ctx.db.query("vehicleStatusRequests").collect()))[0]._id;
    await w.t.mutation(applyRef, { actorId: w.ownerId, confirm: "SCRUM-1082", mode: "apply" });
    await refuses(w, () => w.asOwner.mutation(api.vehicleRequests.resolve, { orgId: w.orgId, requestId, status: "APPROVED" }), STAYS_ARCHIVED);
  });
  test("control: an archived vehicle that was never retired can still be restored, and its status is AVAILABLE afterwards", async () => {
    const w = await applied();
    const other = await otherCar(w, "restore");
    await w.asOwner.mutation(api.vehicles.update, { orgId: w.orgId, vehicleId: other, status: "ARCHIVED" });
    expect((await w.t.run((ctx) => ctx.db.get(other)))?.status).toBe("ARCHIVED");
    await w.asOwner.mutation(api.vehicles.update, { orgId: w.orgId, vehicleId: other, status: "AVAILABLE" });
    expect((await w.t.run((ctx) => ctx.db.get(other)))?.status).toBe("AVAILABLE");
  });
  test("the retired row cannot be soft-deleted and its opening allocation still reads back", async () => {
    const w = await applied();
    await refuses(w, () => w.asOwner.mutation(api.vehicles.softDelete, { orgId: w.orgId, vehicleId: w.rowA }), NOT_DELETABLE);
    expect(await w.asOwner.query(api.accountingCutover.postedOpeningAllocationReadback, { orgId: w.orgId })).toMatchObject({ rows: [{ recordAvailable: true }] });
    expect((await w.t.run((ctx) => ctx.db.get(w.rowA)))?.isDeleted).toBeUndefined();
  });
  test("control: an archived vehicle that was never retired can still be soft-deleted", async () => {
    const w = await applied();
    const other = await otherCar(w, "delete");
    await w.asOwner.mutation(api.vehicles.update, { orgId: w.orgId, vehicleId: other, status: "ARCHIVED" });
    await w.asOwner.mutation(api.vehicles.softDelete, { orgId: w.orgId, vehicleId: other });
    expect((await w.t.run((ctx) => ctx.db.get(other)))?.isDeleted).toBe(true);
  });
});

describe("the admin hard-delete door", () => {
  const asSuperAdmin = async (w: EstarWorld) => {
    await w.t.run((ctx) => ctx.db.insert("users", { clerkId: "r3-admin", email: "r3-admin@autoflow.dev" }));
    vi.stubEnv("SUPER_ADMIN_EMAILS", "r3-admin@autoflow.dev");
    return w.t.withIdentity({ subject: "r3-admin" });
  };
  afterEach(() => { vi.unstubAllEnvs(); });
  test("cannot hard-delete the retired row, and its opening allocation still reads back", async () => {
    const w = await applied();
    const admin = await asSuperAdmin(w);
    await refuses(w, () => admin.mutation(api.adminData.adminHardDelete, { table: "vehicles", id: String(w.rowA) }), NOT_DELETABLE);
    expect(await w.asOwner.query(api.accountingCutover.postedOpeningAllocationReadback, { orgId: w.orgId })).toMatchObject({ rows: [{ recordAvailable: true }] });
  });
  test("control: an ordinary vehicle is still hard-deleted by a super-admin", async () => {
    const w = await applied();
    const other = await otherCar(w, "harddel");
    const admin = await asSuperAdmin(w);
    await admin.mutation(api.adminData.adminHardDelete, { table: "vehicles", id: String(other) });
    expect(await w.t.run((ctx) => ctx.db.get(other))).toBeNull();
  });
});
describe("the engine refuses a tampered or off-pin posting of the event", () => {
  const post = (w: EstarWorld, over: Record<string, unknown> = {}, payload: Record<string, unknown> = {}) => w.t.mutation(postEventRef, {
    orgId: w.orgId, eventType: "OPENING_STOCK_DUPLICATE_RETIRED", sourceType: "openingStockDuplicateRetirements", sourceId: String(w.rowA), eventVersion: 1,
    accountingDate: w.targets.accountingDate, currency: "JOD", idempotencyKey: `opening_stock_duplicate_retired_${w.rowA}`, actorId: w.ownerId,
    payload: { retiredVehicleId: String(w.rowA), keptVehicleId: String(w.rowB), a1EventId: String(w.a1EventId), amountMinor: w.targets.amountMinor, accountingDate: w.targets.accountingDate, ...payload },
    ...over,
  } as never);
  const UNVERIFIED = /could not be verified/;
  test("the untampered posting is accepted by the engine (the control for the refusals below)", async () => {
    const w = await seed();
    await post(w);
    expect(await retirementEvent(w)).toMatchObject({ status: "POSTED" });
  });
  test.each([
    ["a different amount", {}, { amountMinor: 1 }],
    ["a different retired vehicle", {}, { retiredVehicleId: "x" }],
    ["a different kept vehicle", {}, { keptVehicleId: "x" }],
    ["a different A1 event", {}, { a1EventId: "x" }],
    ["a different accounting date", {}, { accountingDate: 1 }],
    ["an unknown extra field", {}, { extra: 1 }],
    ["a wrong source type", { sourceType: "vehicles" }, {}],
    ["a wrong event version", { eventVersion: 2 }, {}],
    ["a wrong idempotency key", { idempotencyKey: "other" }, {}],
    ["a wrong source id", { sourceId: "other" }, {}],
    ["a wrong currency", { currency: "USD" }, {}],
    ["a date that differs from the payload", { accountingDate: NOV_END }, {}],
  ])("%s", async (_name, over, payload) => {
    const w = await seed();
    await refuses(w, () => post(w, over, payload), UNVERIFIED);
  });
  test("the engine refuses when row A has already changed since the pins", async () => {
    const w = await seed();
    await w.t.run((ctx) => ctx.db.patch(w.rowA, { status: "RESERVED" }));
    await refuses(w, () => post(w), UNVERIFIED);
  });
});

describe("the door refuses every drifted baseline and writes nothing", () => {
  const apply = (w: EstarWorld) => () => w.t.mutation(applyRef, { actorId: w.ownerId, confirm: "SCRUM-1082", mode: "apply" });
  test.each<[string, (w: EstarWorld) => Promise<void>]>([
    ["row A status changed", (w) => w.t.run(async (ctx) => { await ctx.db.patch(w.rowA, { status: "RESERVED" }); })],
    ["row A VIN changed", (w) => w.t.run(async (ctx) => { await ctx.db.patch(w.rowA, { vin: "OTHERVIN0000000000" }); })],
    ["row A cost changed", (w) => w.t.run(async (ctx) => { await ctx.db.patch(w.rowA, { purchasePrice: 9000 }); })],
    ["row A carries a sale", (w) => w.t.run(async (ctx) => { await ctx.db.patch(w.rowA, { soldBySaleId: w.saleId }); })],
    ["row B cost changed", (w) => w.t.run(async (ctx) => { await ctx.db.patch(w.rowB, { purchasePrice: 9000 }); })],
    ["row B back in stock", (w) => w.t.run(async (ctx) => { await ctx.db.patch(w.rowB, { status: "AVAILABLE" }); })],
    ["the sale is not completed", (w) => w.t.run(async (ctx) => { await ctx.db.patch(w.saleId, { status: "CANCELLED" } as never); })],
    ["A1 was undone", async (w) => { await w.t.mutation(undoRef, { actorId: w.ownerId, mode: "apply", direction: "undo", itemIds: ["A1"], now: Date.now() }); }],
    ["the pinned 1400 balance differs", async (w) => { allow.targets = { ...w.targets, before: { ...w.targets.before, inventoryMinor: w.targets.before.inventoryMinor + 1 } }; }],
    ["the pinned 1900 balance differs", async (w) => { allow.targets = { ...w.targets, before: { ...w.targets.before, suspenseMinor: w.targets.before.suspenseMinor + 1 } }; }],
    ["row A and row B are the same pin", async (w) => { allow.targets = { ...w.targets, kept: { ...w.targets.kept, vehicleId: w.targets.retired.vehicleId } }; }],
    ["the A1 event pin is another event", async (w) => { allow.targets = { ...w.targets, a1: { ...w.targets.a1, eventId: String(w.rowA) } }; }],
    ["the accounting period is closed", (w) => w.t.run(async (ctx) => {
      for (const period of await ctx.db.query("accountingPeriods").withIndex("by_org", (q) => q.eq("orgId", w.orgId)).collect()) await ctx.db.patch(period._id, { status: "CLOSED" });
    })],
  ])("%s", async (_name, drift) => {
    const w = await seed();
    await drift(w);
    await refuses(w, apply(w), /SCRUM-1082|SCRUM-1019|could not be verified/);
  });

  test("another stock car archived without a ledger entry makes the tie-out fail, and apply refuses", async () => {
    const w = await seed();
    const other = await otherCar(w, "tie");
    await w.asOwner.mutation(api.vehicles.update, { orgId: w.orgId, vehicleId: other, status: "ARCHIVED" });
    expect((await w.t.query(planRef, { confirm: "SCRUM-1082" })).problems.filter((p) => p.startsWith("the inventory-vs-ledger tie-out does not reconcile"))).toHaveLength(2);
    await refuses(w, apply(w), /tie-out does not reconcile/);
  });
  test("control: another stock car that is booked and still in stock does not block the apply", async () => {
    const w = await seed();
    await otherCar(w, "booked");
    expect(await w.t.mutation(applyRef, { actorId: w.ownerId, confirm: "SCRUM-1082", mode: "apply" })).toMatchObject({ alreadyApplied: false });
  });
  test("more stock vehicles than the bound is TRUNCATED evidence and apply refuses", async () => {
    const w = await seed();
    const row = (await w.t.run((ctx) => ctx.db.get(w.rowB)))!;
    await w.t.run(async (ctx) => {
      const { _id, _creationTime, ...copy } = row;
      void _id; void _creationTime;
      for (let i = 0; i < 401; i += 1) await ctx.db.insert("vehicles", { ...copy, vin: `TRUNC${String(i).padStart(12, "0")}`, status: "AVAILABLE", soldBySaleId: undefined });
    });
    await refuses(w, apply(w), /truncated/);
  });
  describe.each([["sourced", { sourceType: "SOURCED" as const }], ["soft-deleted", { isDeleted: true }]] as const)("%s filler beyond the bound", (_name, filler) => {
    const fill = (w: EstarWorld, count: number) => w.t.run(async (ctx) => {
      const { _id, _creationTime, ...copy } = (await ctx.db.get(w.rowB))!;
      void _id; void _creationTime;
      for (let i = 0; i < count; i += 1) await ctx.db.insert("vehicles", { ...copy, vin: `FILL${String(i).padStart(12, "0")}`, status: "AVAILABLE", soldBySaleId: undefined, ...filler });
      await ctx.db.insert("vehicles", { ...copy, vin: "UNBOOKED00000000X", status: "AVAILABLE", sourceType: "STOCK", isDeleted: undefined, purchasePrice: 1000, soldBySaleId: undefined });
    });
    test("cannot hide an unbooked owned car: apply refuses and writes nothing", async () => {
      const w = await seed();
      await fill(w, 401);
      await refuses(w, apply(w), /truncated/);
    });
    test("control: the same unbooked owned car without filler refuses as a tie-out failure", async () => {
      const w = await seed();
      await fill(w, 0);
      await refuses(w, apply(w), /tie-out does not reconcile/);
    });
  });
  test("control: a clean book still applies", async () => {
    const w = await seed();
    expect(await w.t.mutation(applyRef, { actorId: w.ownerId, confirm: "SCRUM-1082", mode: "apply" })).toMatchObject({ alreadyApplied: false });
  });
  describe.each(["ACTIVE", "RELEASED"] as const)("a %s commitment claim on row A", (status) => {
    const claim = (w: EstarWorld) => w.t.run(async (ctx) => {
      const customerId = await ctx.db.insert("customers", { orgId: w.orgId, firstName: "Probe", lastName: "Customer" });
      const rootId = await ctx.db.insert("commitmentRoots", { orgId: w.orgId, vehicleId: w.rowA, customerId, status: status === "ACTIVE" ? "OPEN" : "RELEASED", openedAt: Date.now(), openedBy: w.ownerId } as never);
      await ctx.db.insert("vehicleCommitmentClaims", { orgId: w.orgId, rootId, vehicleId: w.rowA, evidenceKind: "RESERVATION", status, createdAt: Date.now(), createdBy: w.ownerId } as never);
    });
    test(status === "ACTIVE" ? "refuses the apply and writes nothing" : "control: does not block the apply", async () => {
      const w = await seed();
      await claim(w);
      if (status === "ACTIVE") await refuses(w, apply(w), /live commitment/);
      else expect(await w.t.mutation(applyRef, { actorId: w.ownerId, confirm: "SCRUM-1082", mode: "apply" })).toMatchObject({ alreadyApplied: false });
    });
  });
  test.each<[string, (w: EstarWorld) => Promise<void>]>([
    ["row A is deleted", (w) => w.t.run(async (ctx) => { await ctx.db.patch(w.rowA, { isDeleted: true }); })],
    ["row A's opening row link changed", (w) => w.t.run(async (ctx) => { await ctx.db.patch(w.rowA, { openingStockRowId: 99 }); })],
    ["row A's opening import link changed", (w) => w.t.run(async (ctx) => { await ctx.db.patch(w.rowA, { openingStockImportId: "another-import" }); })],
    ["the acquisition event pin is another event", async (w) => { allow.targets = { ...w.targets, kept: { ...w.targets.kept, acquisitionEventId: String(w.a1EventId) } }; }],
    ["the acquisition journal number pin differs", async (w) => { allow.targets = { ...w.targets, kept: { ...w.targets.kept, acquisitionJournalNumber: "JE-WRONG" } }; }],
    ["the sale journal number pin differs", async (w) => { allow.targets = { ...w.targets, kept: { ...w.targets.kept, saleJournalNumber: "JE-WRONG" } }; }],
  ])("%s", async (_name, drift) => {
    const w = await seed();
    await drift(w);
    await refuses(w, apply(w), /SCRUM-1082|could not be verified/);
  });
  test("a wrong confirm, a stranger, a disabled owner and an unpinned organisation are each refused", async () => {
    const w = await seed();
    await refuses(w, () => w.t.mutation(applyRef, { actorId: w.ownerId, confirm: "SCRUM-1081", mode: "apply" }), /confirm/);
    await refuses(w, () => w.t.mutation(applyRef, { actorId: w.strangerId, confirm: "SCRUM-1082", mode: "apply" }), /not the pinned owner/);
    await w.t.run((ctx) => ctx.db.patch(w.ownerId, { disabled: true }));
    await refuses(w, () => w.t.mutation(applyRef, { actorId: w.ownerId, confirm: "SCRUM-1082", mode: "apply" }), /disabled/);
    await w.t.run((ctx) => ctx.db.patch(w.ownerId, { disabled: false }));
    allow.org = "not-an-org-of-this-deployment";
    await refuses(w, () => w.t.mutation(applyRef, { actorId: w.ownerId, confirm: "SCRUM-1082", mode: "apply" }), /does not exist/);
  });

  test("a suspended organisation is refused", async () => {
    const w = await seed();
    await w.t.run((ctx) => ctx.db.patch(w.orgId, { suspended: true }));
    await refuses(w, apply(w), /suspended/);
  });

  test("a half-applied state (row A archived, no event) is refused and writes nothing", async () => {
    const w = await seed();
    await w.t.run((ctx) => ctx.db.patch(w.rowA, { status: "ARCHIVED" }));
    await refuses(w, apply(w), /partly applied/);
  });

  test("an applied retirement whose books later drifted is refused, not reported as applied", async () => {
    const w = await applied();
    allow.targets = { ...w.targets, amountMinor: w.targets.amountMinor };
    await w.t.run((ctx) => ctx.db.patch(w.rowB, { purchasePrice: 9000 }));
    await refuses(w, apply(w), /differ from the pins/);
  });

  test("a second apply writes nothing and says it was already applied", async () => {
    const w = await applied();
    const before = await dbSnapshot(w.t, allTables);
    expect(await w.t.mutation(applyRef, { actorId: w.ownerId, confirm: "SCRUM-1082", mode: "apply" })).toMatchObject({ alreadyApplied: true });
    expect(await dbSnapshot(w.t, allTables)).toEqual(before);
    expect(typeof NOV_END).toBe("number");
  });
});

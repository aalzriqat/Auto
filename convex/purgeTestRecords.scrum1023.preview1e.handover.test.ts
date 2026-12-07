import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { seedWorld as seedWorldWith, OCT_20 } from "../test-utils/scrum987Fixture";
import type { World } from "../test-utils/scrum987Fixture";
import { codes, preview, reverseDeal } from "../test-utils/purgePreview";
import type { Id } from "./_generated/dataModel";

/**
 * SCRUM-1023 phase 1e-B: an approved HANDED_OVER application whose vehicle is SOLD to a kept sale (I16, purgeHandover.ts).
 * A SOLD vehicle passes only when the database proves the sale that owns it came AFTER the application was cancelled and is
 * unrelated to it (every condition is one twin below). Ordering uses `_creationTime`, which convex-test sets from Date.now()
 * at insert (node_modules/convex-test/dist/index.js:105, monotonic within a millisecond), so a test cannot choose it. The world's own
 * clock moves while it is built, so `cancelledAt` is placed relative to the owning sale's REAL `_creationTime` (read back after the
 * insert) to choose the order; the fake Date of beforeEach only keeps the run deterministic.
 */

const MODULES = import.meta.glob("./**/*.*s");
const seedWorld = (suffix: string) => seedWorldWith(MODULES, suffix, {});

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(OCT_20));
});
afterEach(() => { vi.useRealTimers(); });

const ONE_MINUTE = 60_000;

interface H {
  w: World;
  app: Id<"financeApplications">;
  keptApp: Id<"financeApplications">;
  car: Id<"vehicles">;
  otherCar: Id<"vehicles">;
  sale: Id<"sales">;
  customer: Id<"customers">;
  keptQuote: Id<"quotes">;
  /** The owning sale's `_creationTime`, as the database set it. */
  saleCreated: number;
}

/** Production shape: a cancelled application marked HANDED_OVER; its car was later sold by a real COMPLETED sale of the same customer. */
async function sold(suffix: string): Promise<H> {
  const w = await seedWorld(suffix);
  await reverseDeal(w, 0);
  const app = w.targets[0].applicationId as Id<"financeApplications">;
  const keptApp = w.targets[1].applicationId as Id<"financeApplications">;
  const ids = await w.t.run(async (ctx) => {
    const a =(await ctx.db.get(app))!;
    const k = (await ctx.db.get(keptApp))!;
    const sale = await ctx.db.insert("sales", {
      orgId: w.orgId, vehicleId: a.vehicleId, customerId: a.customerId, salespersonId: w.actorId, salePrice: 10_500, saleDate: 1,
      status: "COMPLETED", quoteId: k.quoteId,
    } as never);
    const saleCreated = (await ctx.db.get(sale))!._creationTime;
    // The world's own clock has moved on while it was built, so the cancellation is placed relative to the sale's REAL creation time.
    await ctx.db.patch(app, { handoverStatus: "HANDED_OVER", vehicleHandoverAt: 5, cancelledAt: saleCreated - ONE_MINUTE });
    await ctx.db.patch(a.vehicleId, { status: "SOLD", soldBySaleId: sale });
    return { car: a.vehicleId, otherCar: k.vehicleId, sale, customer: a.customerId, keptQuote: k.quoteId, saleCreated };
  });
  return { w, app, keptApp, ...ids };
}

const run = (h: H, approved = true, extraRoots: { saleIds?: string[] } = {}) =>
  preview(h.w, { applicationIds: [h.app], ...extraRoots }, [], approved ? [h.app] : []);

describe("1e-B: a purged HANDED_OVER application whose vehicle is SOLD to a kept sale", () => {
  test("production shape: ok, the override lists the owning sale and the same customer, and the sale and the vehicle are kept", async () => {
    const h = await sold("1e-ho-ok");
    const m = await run(h);
    expect(m.refusals).toEqual([]);
    expect(m.ok).toBe(true);
    expect(m.handoverOverrides).toEqual([{
      applicationId: h.app, vehicleId: h.car, vehicleStatus: "SOLD",
      vehicles: [{ vehicleId: h.car, status: "SOLD", owningSaleId: h.sale, sameCustomerAsOwningSale: true }], liveConsequences: [],
    }]);
    const ids = Object.values(m.idsByTable).flat();
    expect(ids).not.toContain(h.sale);
    expect(ids).not.toContain(h.car);
  });

  test("the owning sale of ANOTHER customer is itemized with sameCustomerAsOwningSale false (and also passes)", async () => {
    const h = await sold("1e-ho-othercustomer");
    const other = await h.w.t.run((ctx) => ctx.db.insert("customers", { orgId: h.w.orgId, firstName: "O", lastName: "Other" }));
    await h.w.t.run((ctx) => ctx.db.patch(h.sale, { customerId: other }));
    const m = await run(h);
    expect(m.refusals).toEqual([]);
    expect(m.handoverOverrides[0].vehicles[0]).toEqual({ vehicleId: h.car, status: "SOLD", owningSaleId: h.sale, sameCustomerAsOwningSale: false });
  });

  test("without the approval the application refuses LIVE_STATE_ROW as today", async () => {
    const h = await sold("1e-ho-unapproved");
    const m = await run(h, false);
    expect(m.refusals.map((r) => [r.code, r.table])).toEqual([["LIVE_STATE_ROW", "financeApplications"]]);
  });

  test("control: an AVAILABLE vehicle still passes exactly as before", async () => {
    const h = await sold("1e-ho-available");
    await h.w.t.run((ctx) => ctx.db.patch(h.car, { status: "AVAILABLE", soldBySaleId: undefined }));
    await h.w.t.run((ctx) => ctx.db.delete(h.sale));
    const m = await run(h);
    expect(m.refusals).toEqual([]);
    expect(m.handoverOverrides[0].vehicles).toEqual([{ vehicleId: h.car, status: "AVAILABLE" }]);
  });

  type Twin = [name: string, reason: RegExp, mutate: (h: H) => Promise<{ saleIds?: string[] } | void>];
  const patch = <T extends Id<"sales"> | Id<"vehicles"> | Id<"financeApplications">>(h: H, id: T, fields: Record<string, unknown>) =>
    h.w.t.run((ctx) => ctx.db.patch(id as Id<"sales">, fields as never));
  const insertSale = (h: H, fields: Record<string, unknown>): Promise<Id<"sales">> =>
    h.w.t.run((ctx) => ctx.db.insert("sales", {
      orgId: h.w.orgId, vehicleId: h.car, customerId: h.customer, salespersonId: h.w.actorId, salePrice: 1, saleDate: 1, status: "COMPLETED", ...fields,
    } as never));
  const deal = (h: H) => h.w.t.run((ctx) => ctx.db.insert("commercialDeals", { orgId: h.w.orgId, createdBy: h.w.actorId, kind: "DETACHED" }));

  const twins: Twin[] = [
    ["soldBySaleId is absent", /soldBySaleId is absent/, (h) => patch(h, h.car, { soldBySaleId: undefined })],
    ["soldBySaleId names a sale whose vehicleId is another car", /does not name this vehicle/, async (h) => {
      const t = await insertSale(h, { vehicleId: h.otherCar });
      await patch(h, h.car, { soldBySaleId: t });
    }],
    ["soldBySaleId names a sale that is not in this organization (never read)", /was not read/, async (h) => {
      const org = await h.w.t.run((ctx) => ctx.db.insert("organizations", { name: "Other", createdAt: 1 }));
      const t = await h.w.t.run((ctx) => ctx.db.insert("sales", {
        orgId: org, vehicleId: h.car, customerId: h.customer, salespersonId: h.w.actorId, salePrice: 1, saleDate: 1, status: "COMPLETED",
      } as never));
      await patch(h, h.car, { soldBySaleId: t });
    }],
    ["the owning sale is PENDING", /is not COMPLETED/, (h) => patch(h, h.sale, { status: "PENDING" })],
    ["the owning sale is CANCELLED", /is not COMPLETED/, (h) => patch(h, h.sale, { status: "CANCELLED" })],
    ["the owning sale is deleted", /is deleted/, (h) => patch(h, h.sale, { isDeleted: true })],
    ["the sale names the car only as tradeInVehicleId", /does not name this vehicle/, (h) => patch(h, h.sale, { vehicleId: h.otherCar, tradeInVehicleId: h.car })],
    ["two COMPLETED sales are on the car", /only COMPLETED sale/, async (h) => { await insertSale(h, {}); }],
    ["the sale is on the application's quote", /quote/, (h) => h.w.t.run(async (ctx) => {
      const a = (await ctx.db.get(h.app))!;
      await ctx.db.patch(h.sale, { quoteId: a.quoteId });
    })],
    ["the sale and the application share a dealId", /deal/, async (h) => {
      const d = await deal(h);
      await patch(h, h.sale, { dealId: d });
      await patch(h, h.app, { dealId: d });
    }],
    ["the application has no cancelledAt", /no cancelledAt/, (h) => patch(h, h.app, { cancelledAt: undefined })],
    ["the sale was created BEFORE the cancellation but carries a later saleDate", /before the application was cancelled/, async (h) => {
      await patch(h, h.app, { cancelledAt: h.saleCreated + ONE_MINUTE });
      await patch(h, h.sale, { saleDate: h.saleCreated + 100 * ONE_MINUTE });
    }],
    // A sale root must be deleted and CANCELLED, so the purged twin also fails the status clause; the reason text proves the purge clause too.
    ["the sale is created after but is purged too (in the set)", /in the purge/, async (h) => {
      await patch(h, h.sale, { status: "CANCELLED", isDeleted: true });
      return { saleIds: [h.sale] };
    }],
    ["the sale's applicationId is the application", /names this application/, (h) => patch(h, h.sale, { applicationId: h.app })],
    ["the application's finalizedSaleId is the sale", /finalizedSaleId/, (h) => patch(h, h.app, { finalizedSaleId: h.sale })],
  ];

  test.each(twins)("twin refuses HANDOVER_LIVE_CONSEQUENCE: %s", async (name, reason, mutate) => {
    const h = await sold(`1e-ho-${name.replace(/\W+/g, "-").slice(0, 40)}`);
    const extra = (await mutate(h)) ?? {};
    const m = await run(h, true, extra);
    expect(m.ok).toBe(false);
    expect(codes(m)).toContain("HANDOVER_LIVE_CONSEQUENCE");
    expect(codes(m)).not.toContain("LIVE_STATE_ROW");
    expect(m.handoverOverrides[0].liveConsequences.join(" | ")).toMatch(reason);
  });

  test("a two-vehicle application (vehicleItems) with one vehicle proven and one SOLD without an owner refuses", async () => {
    const h = await sold("1e-ho-two-bad");
    await h.w.t.run(async (ctx) => {
      await ctx.db.patch(h.app, { vehicleItems: [{ vehicleId: h.car, unitPrice: 1 }, { vehicleId: h.otherCar, unitPrice: 1 }] });
      await ctx.db.patch(h.otherCar, { status: "SOLD" });
    });
    const m = await run(h);
    expect(codes(m)).toContain("HANDOVER_LIVE_CONSEQUENCE");
    expect(m.handoverOverrides[0].liveConsequences.join(" | ")).toMatch(/soldBySaleId is absent/);
  });

  test("a two-vehicle application with one vehicle proven SOLD and one AVAILABLE passes and itemizes both", async () => {
    const h = await sold("1e-ho-two-ok");
    await h.w.t.run((ctx) => ctx.db.patch(h.app, { vehicleItems: [{ vehicleId: h.car, unitPrice: 1 }, { vehicleId: h.otherCar, unitPrice: 1 }] }));
    const m = await run(h);
    expect(m.refusals).toEqual([]);
    expect(m.handoverOverrides[0].vehicles).toHaveLength(2);
    expect(m.handoverOverrides[0].vehicles.filter((v) => v.owningSaleId === h.sale)).toHaveLength(1);
  });
});

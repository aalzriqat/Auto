import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api } from "./_generated/api";
import { PROJECTION_DOORS } from "../test-utils/websiteDoorCoverage";
import {
  HOST,
  OWNER,
  answerTurnstile,
  expectNoRival,
  publishedDealer,
  seedWebsiteCell,
  submitLead,
  type DoorCell,
} from "../test-utils/websiteDoorFixture";

/**
 * SCRUM-1126 round 4 (ADR 2026-12-09 b). Two doors, publish and preview, run the public projection
 * (convex/websiteProjection.ts), which makes five tenant-scoped reads: the primary domain by org, the
 * sections by settings, orgSettings by org, branches by org and vehicles by org. Each test below
 * seeds the RIVAL's row so that a lost org or settings term returns the rival's row FIRST (older, or
 * newer where "last wins"), and proves the projection shows this dealership's data only. The same
 * tests run for both doors, read from the preview result or from the snapshot publish stores.
 *
 * The last describe proves the three-field indexes: a hand-seeded row whose orgId disagrees with its
 * websiteSettingsId. Dropping only the org term from the section upsert, the routing upsert or the
 * lead routing lookup would follow it, and the rival's row is then patched or obeyed.
 */

vi.mock("./rateLimit", () => ({
  rateLimiter: { limit: vi.fn().mockResolvedValue({ ok: true }) },
  checkTenantWriteLimit: vi.fn().mockResolvedValue({ ok: true, retryAfter: 0 }),
}));

const MODULES = import.meta.glob("./**/*.*s");
const turnstileFetch = vi.fn();

const ORIGINAL_SECRET = process.env.TURNSTILE_SECRET_KEY;
const ORIGINAL_REGISTRAR_MODE = process.env.DOMAIN_REGISTRAR_MODE;

beforeEach(() => {
  process.env.TURNSTILE_SECRET_KEY = "test_turnstile_secret_123456";
  process.env.DOMAIN_REGISTRAR_MODE = "mock";
  answerTurnstile(turnstileFetch, { success: true, action: "turnstile-spin-v1" });
  vi.stubGlobal("fetch", turnstileFetch);
});
afterEach(() => {
  vi.unstubAllGlobals();
  if (ORIGINAL_SECRET === undefined) delete process.env.TURNSTILE_SECRET_KEY;
  else process.env.TURNSTILE_SECRET_KEY = ORIGINAL_SECRET;
  if (ORIGINAL_REGISTRAR_MODE === undefined) delete process.env.DOMAIN_REGISTRAR_MODE;
  else process.env.DOMAIN_REGISTRAR_MODE = ORIGINAL_REGISTRAR_MODE;
});

type Vehicle = { id: string; vin: string | null; trim: string | null; mileage: number | null; price: number | null; transmission: string | null; fuelType: string | null; exteriorColor: string | null };
type Projection = {
  settings: { domain: string | null };
  sections: Record<string, boolean>;
  profile: { dealershipName: string; phone: string | null; address: string | null; branches: Array<{ name: string }> };
  financeCompany: { _id: string } | null;
  vehicles: Vehicle[];
};

const owner = () => seedWebsiteCell(MODULES, { caller: OWNER });
const ownSettingsId = (cell: DoorCell) =>
  cell.t.run(async (ctx) => (await ctx.db.query("websiteSettings").withIndex("by_org", (q) => q.eq("orgId", cell.orgId)).unique())!._id);

const VEHICLE = { make: "Kia", model: "Rio", year: 2022, mileage: 5, color: "Red", fuelType: "Gasoline", transmission: "Automatic", sellingPrice: 7000, status: "AVAILABLE" } as const;
const addVehicle = (cell: DoorCell, vin: string, extra: Record<string, unknown> = {}) =>
  cell.t.run((ctx) => ctx.db.insert("vehicles", { orgId: cell.orgId, vin, ...VEHICLE, ...extra }));

/** What the door publishes: the preview result, or the snapshot the publish call stores. */
async function rawProjection(cell: DoorCell, door: (typeof PROJECTION_DOORS)[number]): Promise<Projection> {
  if (door === "preview") return (await cell.as.query(api.websites.preview, { orgId: cell.orgId })) as unknown as Projection;
  await cell.as.mutation(api.websites.publish, { orgId: cell.orgId });
  const snapshots = await cell.t.run((ctx) => ctx.db.query("websitePublishSnapshots").collect());
  const own = snapshots.filter((row) => row.orgId === cell.orgId).sort((a, b) => a._creationTime - b._creationTime);
  return own[own.length - 1].snapshotJson as unknown as Projection;
}

/** What the door publishes, scanned for every value and id of both rivals (older and newer than this dealership). */
async function projectionOf(cell: DoorCell, door: (typeof PROJECTION_DOORS)[number]): Promise<Projection> {
  const projection = await rawProjection(cell, door);
  expectNoRival(projection, cell, `${door} projection`);
  return projection;
}

/** The org of the older or the newer rival. */
const rivalOrgOf = (cell: DoorCell, which: "older" | "newer") => (which === "older" ? cell.rivalOrgId : cell.newerRival.rivalOrgId);
const rivalSettingsOf = (cell: DoorCell, which: "older" | "newer") => (which === "older" ? cell.rivalSettingsId : cell.newerRival.rivalSettingsId);
const RIVAL_AGES = ["older", "newer"] as const;

const VEHICLE_SWITCHES = ["vehicle.vinChassis", "vehicle.trim", "vehicle.mileage", "vehicle.price", "vehicle.transmission", "vehicle.fuelType", "vehicle.exteriorColor"];

const setSections = (cell: DoorCell, sections: Record<string, boolean>) =>
  cell.as.mutation(api.websites.saveDraft, { orgId: cell.orgId, sections: Object.entries(sections).map(([sectionKey, enabled]) => ({ sectionKey, enabled })) });

describe("the public projection that publish and preview run reads this dealership's rows only", () => {
  for (const door of PROJECTION_DOORS) {
    test(`${door} | projection primary domain read: the address served is this dealership's, never the rival's primary domain`, async () => {
      const cell = await owner();
      const projection = await projectionOf(cell, door);
      expect(projection.settings.domain).toBe(HOST);
      expect(JSON.stringify(projection)).not.toContain("rivalmotors");
    });

    test(`${door} | projection sections read: a rival's later switch for a section never changes what this dealership publishes`, async () => {
      const cell = await owner();
      // Both rivals switch the VIN on, one before and one after this dealership's rows: an unscoped read lets the first or the last row win.
      for (const age of RIVAL_AGES) {
        await cell.t.run((ctx) => ctx.db.insert("websitePublishedSections", { orgId: rivalOrgOf(cell, age), websiteSettingsId: rivalSettingsOf(cell, age), sectionKey: "vehicle.vinChassis", enabled: true }));
      }
      await addVehicle(cell, "OWNSECRETVIN0001");
      const projection = await projectionOf(cell, door);
      expect(projection.sections["vehicle.vinChassis"]).toBe(false);
      expect(JSON.stringify(projection.vehicles)).not.toContain("OWNSECRETVIN0001");
    });

    test(`${door} | projection orgSettings read: the profile is this dealership's, not the rival's profile, whether the rival's row is older or newer`, async () => {
      // The dealership's profile sits between an older and a newer rival profile, so first() and order("desc") both land on a rival.
      const cell = await owner();
      const profiles = await cell.t.run((ctx) => ctx.db.query("orgSettings").collect());
      expect(profiles.map((row) => row.dealershipName)).toEqual(["Rival Motors", "Premium Cars", "Rival Motors"]);
      const projection = await projectionOf(cell, door);
      expect(projection.profile.dealershipName).toBe("Premium Cars");
      expect(projection.profile.phone).toBe("+962799999999");
      expect(projection.profile.address).toBe("Amman");
    });

    test(`${door} | projection organization read: a dealership with no profile row is named after its own organization, never a rival's`, async () => {
      const cell = await owner();
      // Without its profile row the name comes from the organization row, which sits between an older and a newer rival organization.
      await cell.t.run(async (ctx) => {
        const own = await ctx.db.query("orgSettings").withIndex("by_org", (q) => q.eq("orgId", cell.orgId)).unique();
        await ctx.db.delete(own!._id);
      });
      const projection = await projectionOf(cell, door);
      expect(projection.profile.dealershipName).toBe("Premium Cars");
    });

    test(`${door} | projection branches read: only this dealership's active branches are published, never the rival's`, async () => {
      const cell = await owner();
      await cell.t.run(async (ctx) => {
        await ctx.db.insert("branches", { orgId: cell.orgId, name: "Own branch", isActive: true });
        await ctx.db.insert("branches", { orgId: cell.orgId, name: "Closed branch", isActive: false });
      });
      const projection = await projectionOf(cell, door);
      expect(projection.profile.branches.map((branch) => branch.name)).toEqual(["Own branch"]);
    });

    test(`${door} | projection vehicles read: only this dealership's available vehicles are published, never the rival's, and a deleted one is hidden`, async () => {
      const cell = await owner();
      const ownId = await addVehicle(cell, "OWNVIN000000001");
      const deletedId = await addVehicle(cell, "OWNVIN000000002", { isDeleted: true });
      const projection = await projectionOf(cell, door);
      const ids = projection.vehicles.map((vehicle) => vehicle.id);
      expect(ids).toEqual([ownId]);
      expect(ids).not.toContain(deletedId);
      expect(ids).not.toContain(cell.rivalVehicleId);
      expect(ids).not.toContain(cell.newerRival.rivalVehicleId);
    });

    test(`${door} | projection finance company: an inactive company is not published and an active one of this dealership is`, async () => {
      const cell = await owner();
      const companyId = await cell.t.run((ctx) =>
        ctx.db.insert("financeCompanies", { orgId: cell.orgId, name: "Own Finance", profitRate: 4, maxTermMonths: 48, gracePeriodMonths: 0, isActive: true }),
      );
      await cell.as.mutation(api.websites.saveDraft, { orgId: cell.orgId, activeFinanceCompanyId: companyId });
      expect((await projectionOf(cell, door)).financeCompany?._id).toBe(companyId);
      const second = await owner();
      const secondCompany = await second.t.run((ctx) =>
        ctx.db.insert("financeCompanies", { orgId: second.orgId, name: "Own Finance", profitRate: 4, maxTermMonths: 48, gracePeriodMonths: 0, isActive: true }),
      );
      await second.as.mutation(api.websites.saveDraft, { orgId: second.orgId, activeFinanceCompanyId: secondCompany });
      await second.t.run((ctx) => ctx.db.patch(secondCompany, { isActive: false }));
      expect((await projectionOf(second, door)).financeCompany).toBeNull();
    });

    test(`${door} | projection switches: each vehicle field is published only when its switch is on, and unphotographed or unpriced vehicles hide on request`, async () => {
      const cell = await owner();
      await addVehicle(cell, "SWITCHVIN000001", { trim: "GT" });
      await setSections(cell, Object.fromEntries(VEHICLE_SWITCHES.map((key) => [key, false])));
      await addVehicle(cell, "SOLDVIN00000001", { status: "SOLD" });
      const off = await projectionOf(cell, door);
      expect(off.vehicles).toHaveLength(1);
      expect(off.vehicles[0]).toMatchObject({ vin: null, trim: null, mileage: null, price: null, transmission: null, fuelType: null, exteriorColor: null });
      const on = await owner();
      await addVehicle(on, "SWITCHVIN000002", { trim: "GT" });
      await addVehicle(on, "SOLDVIN00000002", { status: "SOLD" });
      await setSections(on, { ...Object.fromEntries(VEHICLE_SWITCHES.map((key) => [key, true])), "inventory.soldVehicles": true });
      const shown = (await projectionOf(on, door)).vehicles;
      expect(shown).toHaveLength(2);
      expect(shown.find((vehicle) => vehicle.vin === "SWITCHVIN000002")).toMatchObject({ vin: "SWITCHVIN000002", trim: "GT", mileage: 5, price: 7000, transmission: "Automatic", fuelType: "Gasoline", exteriorColor: "Red" });
      const hiding = await owner();
      await addVehicle(hiding, "SWITCHVIN000003");
      await setSections(hiding, { "inventory.hideMissingPhotos": true });
      expect((await projectionOf(hiding, door)).vehicles).toEqual([]);
      const unpriced = await owner();
      await addVehicle(unpriced, "SWITCHVIN000004");
      await setSections(unpriced, { "inventory.hideMissingPrice": true, "vehicle.price": false });
      expect((await projectionOf(unpriced, door)).vehicles).toEqual([]);
    });
  }
});

describe("three-field indexes: a row whose orgId disagrees with its settings link is never followed", () => {
  test("saveDraft | section upsert read: a section row filed under the rival but linked to this settings row is not patched", async () => {
    for (const age of RIVAL_AGES) {
      const cell = await owner();
      const settingsId = await ownSettingsId(cell);
      const crossId = await cell.t.run(async (ctx) => {
        const own = await ctx.db
          .query("websitePublishedSections")
          .withIndex("by_org_settings_section", (q) => q.eq("orgId", cell.orgId).eq("websiteSettingsId", settingsId).eq("sectionKey", "forms.contact"))
          .unique();
        await ctx.db.delete(own!._id);
        return await ctx.db.insert("websitePublishedSections", { orgId: rivalOrgOf(cell, age), websiteSettingsId: settingsId, sectionKey: "forms.contact", enabled: false });
      });
      await cell.as.mutation(api.websites.saveDraft, { orgId: cell.orgId, sections: [{ sectionKey: "forms.contact", enabled: true }] });
      expect((await cell.t.run((ctx) => ctx.db.get(crossId)))?.enabled, `${age} rival`).toBe(false);
    }
  });

  test("saveDraft | routing upsert read: a routing row filed under the rival but linked to this settings row is not patched", async () => {
    for (const age of RIVAL_AGES) {
      const cell = await owner();
      const settingsId = await ownSettingsId(cell);
      const crossId = await cell.t.run(async (ctx) => {
        const own = await ctx.db
          .query("websiteLeadRouting")
          .withIndex("by_org_settings_form", (q) => q.eq("orgId", cell.orgId).eq("websiteSettingsId", settingsId).eq("formType", "contact"))
          .unique();
        await ctx.db.delete(own!._id);
        return await ctx.db.insert("websiteLeadRouting", { orgId: rivalOrgOf(cell, age), websiteSettingsId: settingsId, formType: "contact", createTask: true, notifyByEmail: false, notifyByWhatsApp: true });
      });
      await cell.as.mutation(api.websites.saveDraft, { orgId: cell.orgId, routing: [{ formType: "contact", createTask: false, notifyByEmail: true, notifyByWhatsApp: false }] });
      expect((await cell.t.run((ctx) => ctx.db.get(crossId)))?.createTask, `${age} rival`).toBe(true);
    }
  });

  test("createPublicLead | routing read: a route filed under the rival but linked to this settings row is not followed", async () => {
    for (const age of RIVAL_AGES) {
      const cell = await publishedDealer(MODULES);
      const settingsId = await ownSettingsId(cell);
      await cell.t.run(async (ctx) => {
        const own = await ctx.db
          .query("websiteLeadRouting")
          .withIndex("by_org_settings_form", (q) => q.eq("orgId", cell.orgId).eq("websiteSettingsId", settingsId).eq("formType", "contact"))
          .unique();
        await ctx.db.delete(own!._id);
        await ctx.db.insert("websiteLeadRouting", {
          orgId: rivalOrgOf(cell, age),
          websiteSettingsId: settingsId,
          formType: "contact",
          routeToBranchId: age === "older" ? cell.foreignBranchId : cell.newerRival.foreignBranchId,
          createTask: false,
          notifyByEmail: false,
          notifyByWhatsApp: false,
        });
      });
      const { leadId } = await submitLead(cell, { host: HOST });
      expect((await cell.t.run((ctx) => ctx.db.get(leadId)))?.branchId, `${age} rival`).toBeUndefined();
    }
  });
});

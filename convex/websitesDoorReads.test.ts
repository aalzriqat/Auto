import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import { domainRegistrarService } from "./domainRegistrar";
import { platformDomainForSlug } from "./websiteConfig";
import { DRIVERS, driverRuns } from "../test-utils/websiteDoorDrivers";
import { WEBSITE_DOOR_TABLE } from "../test-utils/websiteDoorTable";
import {
  HOST,
  OWNER,
  VISITOR,
  answerTurnstile,
  expectNoRival,
  expectRefusedNothingWritten,
  publishedDealer,
  refusalOf,
  rivalFootprint,
  seedWebsiteCell,
  snapshotEverything,
  submitLead,
  type DoorCell,
} from "../test-utils/websiteDoorFixture";

/**
 * SCRUM-1126, owner ruling 2026-11-10 (tenancy). Every table a website door reads
 * also holds a matching row of a RIVAL dealership (sections, routing, customers with
 * the visitor's own email, phone and WhatsApp, blocklist entries for the visitor,
 * snapshots, vehicles, domains, settings). A read whose dealership term is lost
 * returns or patches one of those rows; each test below names the door and the read
 * it guards and proves the rival's rows are never returned and never written
 * (rivalFootprint is the text of every row that names the rival or one of its rows).
 */

vi.mock("./rateLimit", () => ({
  rateLimiter: { limit: vi.fn().mockResolvedValue({ ok: true }) },
  checkTenantWriteLimit: vi.fn().mockResolvedValue({ ok: true, retryAfter: 0 }),
}));

const MODULES = import.meta.glob("./**/*.*s");
const OTHER_HOST = "premiumcarsjo.com";
const ORIGINAL_SECRET = process.env.TURNSTILE_SECRET_KEY;
const ORIGINAL_REGISTRAR_MODE = process.env.DOMAIN_REGISTRAR_MODE;
const turnstileFetch = vi.fn();
const registrarSpies = [
  vi.spyOn(domainRegistrarService, "searchDomain"),
  vi.spyOn(domainRegistrarService, "purchaseDomain"),
  vi.spyOn(domainRegistrarService, "configureDns"),
];

beforeEach(() => {
  process.env.TURNSTILE_SECRET_KEY = "test_turnstile_secret_123456";
  process.env.DOMAIN_REGISTRAR_MODE = "mock";
  answerTurnstile(turnstileFetch, { success: true, action: "turnstile-spin-v1" });
  vi.stubGlobal("fetch", turnstileFetch);
  for (const spy of registrarSpies) spy.mockClear();
});

afterEach(() => {
  vi.unstubAllGlobals();
  if (ORIGINAL_SECRET === undefined) delete process.env.TURNSTILE_SECRET_KEY;
  else process.env.TURNSTILE_SECRET_KEY = ORIGINAL_SECRET;
  if (ORIGINAL_REGISTRAR_MODE === undefined) delete process.env.DOMAIN_REGISTRAR_MODE;
  else process.env.DOMAIN_REGISTRAR_MODE = ORIGINAL_REGISTRAR_MODE;
});

const owner = (bootstrap = true) => seedWebsiteCell(MODULES, { caller: OWNER, bootstrap });

const ownSettingsId = (cell: DoorCell) =>
  cell.t.run(async (ctx) => (await ctx.db.query("websiteSettings").withIndex("by_org", (q) => q.eq("orgId", cell.orgId)).unique())!._id);

// Two rivals: one older and one newer than every row of the dealership, so neither first() nor order("desc") can land on a rival unseen.
const bothRivals = (cell: DoorCell) => [cell, cell.newerRival];

// ─── Every gated door, run as the dealership's owner, leaves the rival byte-identical ───

describe("website doors: the rival dealership is never read into a result or written", () => {
  for (const door of WEBSITE_DOOR_TABLE.filter((row) => row.permissions.length > 0).map((row) => row.door)) {
    test(`${door} | reads and writes only this dealership's rows; the rival's rows are byte-identical afterwards`, async () => {
      // One cell per argument shape: each shape reaches its own writes, and the footprint is the one taken before any setup.
      for (const [shape, run] of driverRuns(DRIVERS[door])) {
        const cell = await owner(DRIVERS[door].bootstrap);
        const result = await run(cell);
        expectNoRival(result, cell, `${door} | ${shape}`);
        expect(await rivalFootprint(cell), `${door} | ${shape}: the rival's rows changed`).toBe(cell.seedFootprint);
      }
    });
  }
});

// ─── getStatus: one test per read ────────────────────────────────────────────

describe("getStatus: each read returns this dealership's rows only", () => {
  const status = async () => {
    const cell = await owner();
    return { cell, status: await cell.as.query(api.websites.getStatus, { orgId: cell.orgId }), settingsId: await ownSettingsId(cell) };
  };

  test("getStatus | settings read: returns this dealership's settings row, never the rival's", async () => {
    const { cell, status: result, settingsId } = await status();
    expect(result.settings?._id).toBe(settingsId);
    for (const rival of bothRivals(cell)) expect(result.settings?._id).not.toBe(rival.rivalSettingsId);
    expectNoRival(result, cell, "getStatus");
  });

  test("getStatus | domains read: returns exactly this dealership's domains", async () => {
    const { cell, status: result } = await status();
    const own = await cell.t.run((ctx) => ctx.db.query("websiteDomains").withIndex("by_org", (q) => q.eq("orgId", cell.orgId)).collect());
    expect(own.length).toBeGreaterThan(0);
    expect(result.domains.map((row) => row._id).sort()).toEqual(own.map((row) => row._id).sort());
    expectNoRival(result.domains, cell, "domains");
  });

  test("getStatus | primary domain read: returns this dealership's primary domain, never the rival's", async () => {
    const { cell, status: result } = await status();
    expect(result.primaryDomain?.orgId).toBe(cell.orgId);
    expect(result.primaryDomain?.domain).toBe(HOST);
    // A dealership with a setup but no domain has no primary domain, whatever the rival holds.
    const fresh = await owner(false);
    await fresh.as.mutation(api.websites.startSetup, { orgId: fresh.orgId });
    expect((await fresh.as.query(api.websites.getStatus, { orgId: fresh.orgId })).primaryDomain).toBeNull();
  });

  test("getStatus | sections read: returns this dealership's sections, never a rival section", async () => {
    const { cell, status: result, settingsId } = await status();
    const own = await cell.t.run((ctx) => ctx.db.query("websitePublishedSections").withIndex("by_settings", (q) => q.eq("websiteSettingsId", settingsId)).collect());
    expect(own.length).toBeGreaterThan(0);
    const returned = result.sections as Array<{ _id: string; websiteSettingsId: string; orgId: string }>;
    expect(returned.map((row) => row._id).sort()).toEqual(own.map((row) => row._id).sort());
    expect(returned.every((row) => row.websiteSettingsId === settingsId && row.orgId === cell.orgId)).toBe(true);
  });

  test("getStatus | routing read: returns this dealership's routes, never a rival route", async () => {
    const { cell, status: result, settingsId } = await status();
    const own = await cell.t.run((ctx) => ctx.db.query("websiteLeadRouting").withIndex("by_settings", (q) => q.eq("websiteSettingsId", settingsId)).collect());
    expect(own.length).toBeGreaterThan(0);
    expect(result.routing.map((row) => (row as { _id: string })._id).sort()).toEqual(own.map((row) => row._id).sort());
    expect(result.routing.every((row) => (row as { orgId?: string }).orgId === cell.orgId)).toBe(true);
    expectNoRival(result.routing, cell, "routing");
  });
});

// ─── startSetup and saveDraft: section, routing and settings rows ────────────

describe("startSetup and saveDraft: rows with the same key as the rival's are this dealership's own", () => {
  test("startSetup | settings, sections and routing reads: creates this dealership's setup beside the rival's and leaves the rival's untouched", async () => {
    const cell = await owner(false);
    const before = cell.seedFootprint;
    const settingsId = await cell.as.mutation(api.websites.startSetup, { orgId: cell.orgId });
    for (const rival of bothRivals(cell)) expect(settingsId).not.toBe(rival.rivalSettingsId);
    const own = await cell.t.run(async (ctx) => ({
      settings: await ctx.db.get(settingsId),
      sections: await ctx.db.query("websitePublishedSections").withIndex("by_settings", (q) => q.eq("websiteSettingsId", settingsId)).collect(),
      routing: await ctx.db.query("websiteLeadRouting").withIndex("by_settings", (q) => q.eq("websiteSettingsId", settingsId)).collect(),
    }));
    expect(own.settings?.orgId).toBe(cell.orgId);
    expect(own.sections.some((row) => row.sectionKey === "forms.contact")).toBe(true);
    expect(own.routing.some((row) => row.formType === "contact")).toBe(true);
    expect(await rivalFootprint(cell)).toBe(before);
  });

  test("saveDraft | sections and routing reads: patches this dealership's rows for a key the rival also holds, never the rival's", async () => {
    const cell = await owner();
    const before = cell.seedFootprint;
    await cell.as.mutation(api.websites.saveDraft, {
      orgId: cell.orgId,
      sections: [{ sectionKey: "forms.contact", enabled: true }],
      routing: [{ formType: "contact", createTask: false, notifyByEmail: true, notifyByWhatsApp: false }],
    });
    const settingsId = await ownSettingsId(cell);
    const own = await cell.t.run(async (ctx) => ({
      section: await ctx.db.query("websitePublishedSections").withIndex("by_org_settings_section", (q) => q.eq("orgId", cell.orgId).eq("websiteSettingsId", settingsId).eq("sectionKey", "forms.contact")).unique(),
      route: await ctx.db.query("websiteLeadRouting").withIndex("by_org_settings_form", (q) => q.eq("orgId", cell.orgId).eq("websiteSettingsId", settingsId).eq("formType", "contact")).unique(),
    }));
    expect(own.section?.enabled).toBe(true);
    expect(own.route).toMatchObject({ createTask: false, notifyByEmail: true, notifyByWhatsApp: false });
    expect(await rivalFootprint(cell)).toBe(before);
  });

  test("saveDraft | settings read: edits this dealership's settings row, never the rival's", async () => {
    const cell = await owner();
    const before = cell.seedFootprint;
    await cell.as.mutation(api.websites.saveDraft, { orgId: cell.orgId, heroTitle: "Our own hero" });
    const settingsId = await ownSettingsId(cell);
    expect((await cell.t.run((ctx) => ctx.db.get(settingsId)))?.heroTitle).toBe("Our own hero");
    expect(await rivalFootprint(cell)).toBe(before);
  });
});

// ─── Public lead intake: the write path, with the rival holding the same visitor ───

describe("createPublicLead: the visitor's email, phone and WhatsApp also belong to a rival customer", () => {
  const contactOnly = (field: "email" | "phone" | "whatsapp") => ({ email: undefined, phone: undefined, whatsapp: undefined, [field]: VISITOR[field] });

  /** Every row, in every table, that carries the rival customer's id: the customer and what links to it. */
  async function linkedToRivalCustomer(cell: DoorCell): Promise<string[]> {
    const { tables } = await snapshotEverything(cell.t);
    return Object.values(tables).flatMap((rows) => rows.map((row) => JSON.stringify(row)).filter((text) => bothRivals(cell).some((rival) => text.includes(rival.rivalCustomerId))));
  }

  async function attachesToOwnCustomer(field: "email" | "phone" | "whatsapp") {
    const cell = await publishedDealer(MODULES);
    const linkedBefore = await linkedToRivalCustomer(cell);
    expect(linkedBefore.length, "the rival customer, its lead and its task must be there to be protected").toBeGreaterThanOrEqual(3);
    const footprintBefore = cell.seedFootprint;
    const { leadId } = await submitLead(cell, contactOnly(field));
    const lead = await cell.t.run((ctx) => ctx.db.get(leadId));
    const customer = await cell.t.run((ctx) => ctx.db.get(lead!.customerId));
    expect(lead?.orgId).toBe(cell.orgId);
    for (const rival of bothRivals(cell)) expect(lead?.customerId).not.toBe(rival.rivalCustomerId);
    expect(customer?.orgId, "the new lead links to a customer of another dealership").toBe(cell.orgId);
    expect(customer?.[field]).toBe(VISITOR[field]);
    expect(await linkedToRivalCustomer(cell), "the rival customer or a row linked to it changed").toEqual(linkedBefore);
    expect(await rivalFootprint(cell)).toBe(footprintBefore);
  }

  test("createPublicLead | customers read by email: the lead attaches to a customer of this dealership and the rival's customer and every row linked to it are byte-identical", () =>
    attachesToOwnCustomer("email"));
  test("createPublicLead | customers read by phone: the lead attaches to a customer of this dealership and the rival's customer and every row linked to it are byte-identical", () =>
    attachesToOwnCustomer("phone"));
  test("createPublicLead | customers read by whatsapp: the lead attaches to a customer of this dealership and the rival's customer and every row linked to it are byte-identical", () =>
    attachesToOwnCustomer("whatsapp"));

  test("createPublicLead | customers read: an existing customer of this dealership with the same email is reused, not the rival's", async () => {
    const cell = await publishedDealer(MODULES);
    const ownCustomerId = await cell.t.run((ctx) =>
      ctx.db.insert("customers", { orgId: cell.orgId, firstName: "Lina", lastName: "Saleh", email: VISITOR.email }),
    );
    const before = cell.seedFootprint;
    const { leadId } = await submitLead(cell);
    expect((await cell.t.run((ctx) => ctx.db.get(leadId)))?.customerId).toBe(ownCustomerId);
    expect(await rivalFootprint(cell)).toBe(before);
  });

  test("createPublicLead | leads read: a rival lead that points at this customer is never taken as the duplicate", async () => {
    const cell = await publishedDealer(MODULES);
    const ownCustomerId = await cell.t.run((ctx) =>
      ctx.db.insert("customers", { orgId: cell.orgId, firstName: "Lina", lastName: "Saleh", email: VISITOR.email }),
    );
    // One rival lead older and one newer than the dealership's own customer, both pointing at it.
    const rivalLeadIds: string[] = [];
    for (const rival of bothRivals(cell)) {
      rivalLeadIds.push(await cell.t.run((ctx) =>
        ctx.db.insert("leads", { orgId: rival.rivalOrgId, customerId: ownCustomerId, source: "Dealer website: contact", stage: "NEW" }),
      ));
    }
    const result = await submitLead(cell);
    expect(result.duplicate).toBeUndefined();
    expect(rivalLeadIds).not.toContain(result.leadId);
    expect((await cell.t.run((ctx) => ctx.db.get(result.leadId)))?.orgId).toBe(cell.orgId);
  });

  test("createPublicLead | routing read: the lead follows this dealership's route for the form, not the rival's branch or task", async () => {
    const cell = await publishedDealer(MODULES);
    const { leadId } = await submitLead(cell);
    const lead = await cell.t.run((ctx) => ctx.db.get(leadId));
    expect(lead?.branchId).toBeUndefined();
    expectNoRival(lead, cell, "lead");
    const tasks = await cell.t.run((ctx) => ctx.db.query("tasks").collect());
    expect(tasks.filter((task) => task.orgId === cell.orgId)).toEqual([]);
  });

  test("createPublicLead | blocklist read: entries the rival made for this visitor's email, mail domain and phone do not block this dealership's lead", async () => {
    const cell = await publishedDealer(MODULES);
    const { leadId } = await submitLead(cell, { phone: VISITOR.phone });
    expect((await cell.t.run((ctx) => ctx.db.get(leadId)))?.orgId).toBe(cell.orgId);
  });

  test("createPublicLead | vehicle read: a vehicle of the rival is refused and a vehicle of this dealership is accepted", async () => {
    const cell = await publishedDealer(MODULES);
    for (const rival of bothRivals(cell)) {
      await expectRefusedNothingWritten(cell, () => submitLead(cell, { vehicleId: rival.rivalVehicleId }), "rival vehicle", "Vehicle not found.");
    }
    const own = await cell.t.run((ctx) =>
      ctx.db.insert("vehicles", { orgId: cell.orgId, vin: "OWNSEEDVIN0001", make: "Kia", model: "Rio", year: 2022, mileage: 1, color: "Red", fuelType: "Gasoline", transmission: "Automatic", sellingPrice: 1, status: "AVAILABLE" }),
    );
    const { leadId } = await submitLead(cell, { vehicleId: own });
    expect((await cell.t.run((ctx) => ctx.db.get(leadId)))?.vehicleId).toBe(own);
  });
});

// ─── Blocklist reads and writes ──────────────────────────────────────────────

describe("blocklist: the rival's entries are never matched, merged into or listed", () => {
  test("addLeadBlocklistEntry | blocklist read: a value the rival already blocks is added for this dealership as its own entry, never merged into the rival's", async () => {
    const cell = await owner();
    const before = cell.seedFootprint;
    const entryId = await cell.as.mutation(api.websites.addLeadBlocklistEntry, { orgId: cell.orgId, kind: "email", value: VISITOR.email });
    expect((await cell.t.run((ctx) => ctx.db.get(entryId)))?.orgId).toBe(cell.orgId);
    expect(await rivalFootprint(cell)).toBe(before);
  });

  test("listLeadBlocklist | blocklist read: lists this dealership's entries and none of the rival's", async () => {
    const cell = await owner();
    const rows = await cell.as.query(api.websites.listLeadBlocklist, { orgId: cell.orgId });
    expect(rows.map((row) => row._id)).toEqual([cell.entryId]);
    const everyone = await cell.t.run((ctx) => ctx.db.query("websiteLeadBlocklist").collect());
    expect(everyone.length, "the rival must hold entries for the list to be proven scoped").toBeGreaterThan(rows.length);
  });

  test("addLeadBlocklistEntry | host-scoped row: an org-wide re-block of a value that has a host-scoped row blocks every host", async () => {
    const cell = await publishedDealer(MODULES);
    // A second host of the same dealership, published like the first.
    await cell.t.run(async (ctx) => {
      const first = await ctx.db.query("websiteDomains").withIndex("by_domain", (q) => q.eq("domain", HOST)).unique();
      const { _id: _snapshotId, _creationTime: _snapshotTime, ...snapshot } = (await ctx.db.get(first!.publishedSnapshotId!))!;
      const snapshotId = await ctx.db.insert("websitePublishSnapshots", { ...snapshot, domain: OTHER_HOST });
      const { _id: _domainId, _creationTime: _domainTime, ...domain } = first!;
      await ctx.db.insert("websiteDomains", { ...domain, domain: OTHER_HOST, isPrimary: false, publishedSnapshotId: snapshotId });
    });
    const block = (extra: Record<string, unknown>) =>
      cell.asSeedOwner.mutation(api.websites.addLeadBlocklistEntry, { orgId: cell.orgId, kind: "email", value: "spam@example.org", ...extra } as never);
    const hostEntry = await block({ host: HOST });
    expect((await refusalOf(submitLead(cell, { host: OTHER_HOST, email: "spam@example.org" })))).toBeNull();
    const orgWide = await block({});
    expect(orgWide, "the org-wide block was merged into the host-scoped row").not.toBe(hostEntry);
    for (const host of [HOST, OTHER_HOST]) {
      expect((await refusalOf(submitLead(cell, { host, email: "spam@example.org", clientFingerprint: `visitor-${host}` })))?.message).toMatch(/cannot be accepted/i);
    }
  });
});

// ─── Domain resolution and the snapshot linkage ──────────────────────────────

describe("resolveDomain and createPublicLead: a mismatched settings or snapshot row is never served", () => {
  const snapshotOf = (cell: DoorCell) =>
    cell.t.run(async (ctx) => {
      const domain = await ctx.db.query("websiteDomains").withIndex("by_domain", (q) => q.eq("domain", HOST)).unique();
      return domain!.publishedSnapshotId!;
    });

  async function expectNotServed(cell: DoorCell, label: string) {
    expect(await cell.t.query(api.websites.resolveDomain, { host: HOST }), `${label}: resolveDomain served it`).toBeNull();
    await expectRefusedNothingWritten(cell, () => submitLead(cell), `${label}: createPublicLead`, "Website is not active.");
  }

  test("resolveDomain | control: a correctly linked site is served and accepts the lead", async () => {
    const cell = await publishedDealer(MODULES);
    expect(await cell.t.query(api.websites.resolveDomain, { host: HOST })).not.toBeNull();
    expect((await submitLead(cell)).success).toBe(true);
  });

  test("resolveDomain | settings.orgId linkage: a settings row filed under another dealership is not served", async () => {
    const cell = await publishedDealer(MODULES);
    const settingsId = await ownSettingsId(cell);
    await cell.t.run((ctx) => ctx.db.patch(settingsId, { orgId: cell.rivalOrgId }));
    expect(await cell.t.query(api.websites.resolveDomain, { host: HOST })).toBeNull();
  });

  test("resolveDomain and createPublicLead | snapshot.orgId linkage: a snapshot filed under another dealership is not served and nothing is written", async () => {
    const cell = await publishedDealer(MODULES);
    const snapshotId = await snapshotOf(cell);
    await cell.t.run((ctx) => ctx.db.patch(snapshotId, { orgId: cell.rivalOrgId }));
    await expectNotServed(cell, "snapshot.orgId");
  });

  test("resolveDomain and createPublicLead | snapshot.websiteSettingsId linkage: a snapshot of another settings row is not served and nothing is written", async () => {
    const cell = await publishedDealer(MODULES);
    const snapshotId = await snapshotOf(cell);
    await cell.t.run((ctx) => ctx.db.patch(snapshotId, { websiteSettingsId: cell.rivalSettingsId }));
    await expectNotServed(cell, "snapshot.websiteSettingsId");
  });

  test("resolveDomain and createPublicLead | snapshot.domain linkage: a snapshot published for another host is not served and nothing is written", async () => {
    const cell = await publishedDealer(MODULES);
    const snapshotId = await snapshotOf(cell);
    await cell.t.run((ctx) => ctx.db.patch(snapshotId, { domain: "rivalmotors.autoflowdealer.com" }));
    await expectNotServed(cell, "snapshot.domain");
  });

  test("resolveDomain and createPublicLead | snapshot.domain linkage: after publishing, choosing a new subdomain does not serve the old snapshot under the new host", async () => {
    const cell = await publishedDealer(MODULES);
    // The reachable path: the owner publishes, then picks another subdomain. The new host is a
    // fresh active primary domain, and the settings row still names the snapshot made for the old host.
    const newHost = platformDomainForSlug("brandnewname");
    await cell.asSeedOwner.mutation(api.websites.saveDraft, { orgId: cell.orgId, subdomainSlug: "brandnewname" });
    expect(await cell.t.query(api.websites.resolveDomain, { host: newHost }), "resolveDomain served the old snapshot under the new host").toBeNull();
    await expectRefusedNothingWritten(cell, () => submitLead(cell, { host: newHost }), "a lead on the new host", "Website is not active.");
  });

  test("resolveDomain and createPublicLead | domain.publishedSnapshotId: the domain's own snapshot is served in preference to the settings row's", async () => {
    const cell = await publishedDealer(MODULES);
    const settingsId = await ownSettingsId(cell);
    // The domain points at a snapshot that is not the settings row's: the other one is not what is served.
    const currentId = await snapshotOf(cell);
    const serving = await cell.t.run(async (ctx) => {
      const current = (await ctx.db.get(currentId))!;
      const { _id, _creationTime, ...rest } = current;
      void _id;
      void _creationTime;
      return await ctx.db.insert("websitePublishSnapshots", { ...rest, version: "domain-snapshot" });
    });
    await cell.t.run(async (ctx) => {
      const domain = await ctx.db.query("websiteDomains").withIndex("by_domain", (q) => q.eq("domain", HOST)).unique();
      await ctx.db.patch(domain!._id, { publishedSnapshotId: serving });
      await ctx.db.patch(settingsId, { publishedSnapshotId: cell.rivalSnapshotId });
    });
    const served = await cell.t.query(api.websites.resolveDomain, { host: HOST });
    expect(served?.publishedSnapshot.id).toBe(serving);
    expect((await submitLead(cell)).success).toBe(true);
  });

  test("resolveOrgIdForHost | domain.orgId: names the dealership that owns each host", async () => {
    const cell = await publishedDealer(MODULES);
    expect(await cell.t.query(internal.websites.resolveOrgIdForHost, { host: HOST })).toBe(cell.orgId);
    expect(await cell.t.query(internal.websites.resolveOrgIdForHost, { host: "rivalmotors.com" })).toBe(cell.rivalOrgId);
    expect(await cell.t.query(internal.websites.resolveOrgIdForHost, { host: "nobody.example" })).toBeNull();
  });

  test("resolveDomain | domain read: resolves each host to its own dealership's site", async () => {
    const cell = await publishedDealer(MODULES);
    const served = await cell.t.query(api.websites.resolveDomain, { host: HOST });
    expect(served?.publishedSnapshot.domain).toBe(HOST);
    expect(await cell.t.query(api.websites.resolveDomain, { host: "rivalmotors.autoflowdealer.com" })).toBeNull();
  });

  test("resolveDomain | domain: a host nobody owns serves nothing", async () => {
    const cell = await publishedDealer(MODULES);
    expect(await cell.t.query(api.websites.resolveDomain, { host: "nobody.example" })).toBeNull();
  });

  test("createPublicLead | domain: a host nobody owns is refused as not found and nothing is written", async () => {
    const cell = await publishedDealer(MODULES);
    await expectRefusedNothingWritten(cell, () => submitLead(cell, { host: "nobody.example" }), "unknown host", "Website not found.");
  });

  test("resolveDomain | settings: a domain whose settings row is gone serves nothing", async () => {
    const cell = await publishedDealer(MODULES);
    const settingsId = await ownSettingsId(cell);
    await cell.t.run((ctx) => ctx.db.delete(settingsId));
    expect(await cell.t.query(api.websites.resolveDomain, { host: HOST })).toBeNull();
  });

  test("createPublicLead | settings: a domain whose settings row is gone is refused and nothing is written", async () => {
    const cell = await publishedDealer(MODULES);
    const settingsId = await ownSettingsId(cell);
    await cell.t.run((ctx) => ctx.db.delete(settingsId));
    await expectRefusedNothingWritten(cell, () => submitLead(cell), "settings gone", "Website is not active.");
  });

  test("resolveDomain | snapshot: a site with no published snapshot serves nothing", async () => {
    const cell = await publishedDealer(MODULES);
    const settingsId = await ownSettingsId(cell);
    await cell.t.run(async (ctx) => {
      const domain = await ctx.db.query("websiteDomains").withIndex("by_domain", (q) => q.eq("domain", HOST)).unique();
      await ctx.db.patch(domain!._id, { publishedSnapshotId: undefined });
      await ctx.db.patch(settingsId, { publishedSnapshotId: undefined });
    });
    expect(await cell.t.query(api.websites.resolveDomain, { host: HOST })).toBeNull();
  });

  test("createPublicLead | vehicle: a vehicle id that no longer exists is refused and nothing is written", async () => {
    const cell = await publishedDealer(MODULES);
    const vehicleId = await cell.t.run(async (ctx) => {
      const id = await ctx.db.insert("vehicles", { orgId: cell.orgId, vin: "GONEVIN000001", make: "Kia", model: "Rio", year: 2022, mileage: 1, color: "Red", fuelType: "Gasoline", transmission: "Automatic", sellingPrice: 1, status: "AVAILABLE" });
      await ctx.db.delete(id);
      return id;
    });
    await expectRefusedNothingWritten(cell, () => submitLead(cell, { vehicleId }), "vehicle gone", "Vehicle not found.");
  });

  test("addLeadBlocklistEntry | domain: a host that does not exist is refused and nothing is written", async () => {
    const cell = await owner();
    await expectRefusedNothingWritten(
      cell,
      () => cell.as.mutation(api.websites.addLeadBlocklistEntry, { orgId: cell.orgId, kind: "email", value: "spam@example.org", host: "nobody.example" }),
      "unknown host",
      "That website address does not belong to this organization.",
    );
  });

  test("listLeadBlocklist | row.expiresAt: an entry past its expiry is listed as expired and one in the future is not", async () => {
    const cell = await owner();
    const [past, future] = await cell.t.run(async (ctx) => [
      await ctx.db.insert("websiteLeadBlocklist", { orgId: cell.orgId, kind: "email", valueHash: "b".repeat(64), createdAt: 1, expiresAt: Date.now() - 1000 }),
      await ctx.db.insert("websiteLeadBlocklist", { orgId: cell.orgId, kind: "email", valueHash: "c".repeat(64), createdAt: 1, expiresAt: Date.now() + 86_400_000 }),
    ]);
    const rows = await cell.as.query(api.websites.listLeadBlocklist, { orgId: cell.orgId });
    expect(rows.find((row) => row._id === past)?.expired).toBe(true);
    expect(rows.find((row) => row._id === future)?.expired).toBe(false);
  });

  test("preview | settings read: previews this dealership's website, not the rival's", async () => {
    const cell = await owner();
    await cell.as.mutation(api.websites.saveDraft, { orgId: cell.orgId, heroTitle: "OWN PREVIEW HERO" });
    const preview = await cell.as.query(api.websites.preview, { orgId: cell.orgId });
    expect(JSON.stringify(preview)).toContain("OWN PREVIEW HERO");
    expect(preview.previewedBy).toBe(cell.actorUserId);
    expectNoRival(preview, cell, "preview");
  });
});

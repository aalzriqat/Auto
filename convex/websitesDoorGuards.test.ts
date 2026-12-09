import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api } from "./_generated/api";
import { domainRegistrarService } from "./domainRegistrar";
import { SETUP_REQUIRED_DOORS } from "../test-utils/websiteDoorCoverage";
import { DRIVERS } from "../test-utils/websiteDoorDrivers";
import {
  HOST,
  rivalFootprint,
  OWNER,
  answerTurnstile,
  changedTables,
  expectRefusedNothingWritten,
  publishedDealer,
  seedWebsiteCell,
  snapshotEverything,
  submitLead,
  type DoorCell,
} from "../test-utils/websiteDoorFixture";

/**
 * SCRUM-1126: the document-state and input branches of the website doors that the
 * census derives, one named test per (door, branch), so a branch is credited to the
 * door that evaluates it and to no other. Each test drives the refusal (or the
 * other side of the branch) through the real door with the rival dealership seeded.
 */

vi.mock("./rateLimit", () => ({
  rateLimiter: { limit: vi.fn().mockResolvedValue({ ok: true }) },
  checkTenantWriteLimit: vi.fn().mockResolvedValue({ ok: true, retryAfter: 0 }),
}));

const MODULES = import.meta.glob("./**/*.*s");
const ORIGINAL_SECRET = process.env.TURNSTILE_SECRET_KEY;
const ORIGINAL_REGISTRAR_MODE = process.env.DOMAIN_REGISTRAR_MODE;
const registrarSpies = {
  searchDomain: vi.spyOn(domainRegistrarService, "searchDomain"),
  purchaseDomain: vi.spyOn(domainRegistrarService, "purchaseDomain"),
  configureDns: vi.spyOn(domainRegistrarService, "configureDns"),
};
const turnstileFetch = vi.fn();

beforeEach(() => {
  process.env.TURNSTILE_SECRET_KEY = "test_turnstile_secret_123456";
  process.env.DOMAIN_REGISTRAR_MODE = "mock";
  answerTurnstile(turnstileFetch, { success: true, action: "turnstile-spin-v1" });
  vi.stubGlobal("fetch", turnstileFetch);
  for (const spy of Object.values(registrarSpies)) spy.mockClear();
});

afterEach(() => {
  vi.unstubAllGlobals();
  if (ORIGINAL_SECRET === undefined) delete process.env.TURNSTILE_SECRET_KEY;
  else process.env.TURNSTILE_SECRET_KEY = ORIGINAL_SECRET;
  if (ORIGINAL_REGISTRAR_MODE === undefined) delete process.env.DOMAIN_REGISTRAR_MODE;
  else process.env.DOMAIN_REGISTRAR_MODE = ORIGINAL_REGISTRAR_MODE;
});

const owner = (bootstrap = true) => seedWebsiteCell(MODULES, { caller: OWNER, bootstrap });
const settingsOf = (cell: DoorCell) =>
  cell.t.run(async (ctx) => (await ctx.db.query("websiteSettings").withIndex("by_org", (q) => q.eq("orgId", cell.orgId)).unique())!);
const company = (cell: DoorCell, isActive: boolean) =>
  cell.t.run((ctx) =>
    ctx.db.insert("financeCompanies", { orgId: cell.orgId, name: "Own Finance", profitRate: 5, maxTermMonths: 60, gracePeriodMonths: 0, isActive }),
  );

describe("saveDraft: finance company and site status", () => {
  test("saveDraft | company.isActive: an inactive finance company of this dealership is refused and nothing is written", async () => {
    const cell = await owner();
    const inactive = await company(cell, false);
    await expectRefusedNothingWritten(
      cell,
      () => cell.as.mutation(api.websites.saveDraft, { orgId: cell.orgId, activeFinanceCompanyId: inactive }),
      "inactive company",
      "Finance company not found.",
      registrarSpies,
    );
    const active = await company(cell, true);
    await cell.as.mutation(api.websites.saveDraft, { orgId: cell.orgId, activeFinanceCompanyId: active });
    expect((await settingsOf(cell)).activeFinanceCompanyId).toBe(active);
  });

  test("saveDraft | company: a finance company id that no longer exists is refused and nothing is written", async () => {
    const cell = await owner();
    const gone = await company(cell, true);
    await cell.t.run((ctx) => ctx.db.delete(gone));
    await expectRefusedNothingWritten(
      cell,
      () => cell.as.mutation(api.websites.saveDraft, { orgId: cell.orgId, activeFinanceCompanyId: gone }),
      "deleted company",
      "Finance company not found.",
    );
  });

  test("saveDraft | settings.status: a disabled site returns to draft when saved and an active site stays active", async () => {
    const cell = await publishedDealer(MODULES);
    await cell.asSeedOwner.mutation(api.websites.saveDraft, { orgId: cell.orgId, heroTitle: "Still live" });
    expect((await settingsOf(cell)).status).toBe("active");
    const settings = await settingsOf(cell);
    await cell.t.run((ctx) => ctx.db.patch(settings._id, { status: "disabled" }));
    await cell.asSeedOwner.mutation(api.websites.saveDraft, { orgId: cell.orgId, heroTitle: "Back to draft" });
    expect((await settingsOf(cell)).status).toBe("draft");
  });

  test("saveDraft | validation.ok: a reserved subdomain and an invalid custom domain are refused and nothing is written", async () => {
    const cell = await owner();
    await expectRefusedNothingWritten(
      cell,
      () => cell.as.mutation(api.websites.saveDraft, { orgId: cell.orgId, subdomainSlug: "admin" }),
      "reserved subdomain",
      "This subdomain is reserved.",
    );
    await expectRefusedNothingWritten(
      cell,
      () => cell.as.mutation(api.websites.saveDraft, { orgId: cell.orgId, purchasedDomain: "not a domain" }),
      "invalid custom domain",
      "Enter a valid domain like premiumcarsjo.com.",
    );
  });

  test("saveDraft | existing: choosing this dealership's own subdomain again reuses its row instead of adding a second domain", async () => {
    const cell = await owner();
    const domains = () => cell.t.run((ctx) => ctx.db.query("websiteDomains").withIndex("by_org", (q) => q.eq("orgId", cell.orgId)).collect());
    const before = await domains();
    await cell.as.mutation(api.websites.saveDraft, { orgId: cell.orgId, subdomainSlug: "premiumcars" });
    expect((await domains()).map((row) => row._id).sort()).toEqual(before.map((row) => row._id).sort());
  });

  test("saveDraft | existingPrimary.domain: choosing another subdomain demotes the old primary and promotes the new one", async () => {
    const cell = await owner();
    await cell.as.mutation(api.websites.saveDraft, { orgId: cell.orgId, subdomainSlug: "premiumcarsamman" });
    const rows = await cell.t.run((ctx) => ctx.db.query("websiteDomains").withIndex("by_org", (q) => q.eq("orgId", cell.orgId)).collect());
    expect(rows.filter((row) => row.isPrimary).map((row) => row.domain)).toEqual(["premiumcarsamman.autoflowdealer.com"]);
    // The rival's primary domain is neither demoted nor linked to: its rows are byte-identical to before ANY setup.
    expect(await rivalFootprint(cell)).toBe(cell.seedFootprint);
  });
});

describe("startSetup, checkSubdomain, searchDomain and purchaseDomain: existing rows and input", () => {
  test("startSetup | existing: a second call returns the first setup and writes no second website", async () => {
    const cell = await owner(false);
    const first = await cell.as.mutation(api.websites.startSetup, { orgId: cell.orgId });
    const before = await snapshotEverything(cell.t);
    expect(await cell.as.mutation(api.websites.startSetup, { orgId: cell.orgId })).toBe(first);
    expect(changedTables(before, await snapshotEverything(cell.t))).toEqual([]);
  });

  test("checkSubdomain | validation.ok: a reserved subdomain is reported unavailable without looking at any domain", async () => {
    const cell = await owner();
    const result = await cell.as.mutation(api.websites.checkSubdomain, { orgId: cell.orgId, slug: "admin" });
    expect(result).toMatchObject({ available: false, error: "This subdomain is reserved.", previewUrl: null });
  });

  test("checkSubdomain | existing: this dealership's own subdomain is reported available", async () => {
    const cell = await owner();
    const result = await cell.as.mutation(api.websites.checkSubdomain, { orgId: cell.orgId, slug: "premiumcars" });
    expect(result).toMatchObject({ available: true, error: null, domain: HOST });
  });

  test("searchDomain | validation.ok: an invalid domain is reported unavailable, the registrar is not asked and nothing is written", async () => {
    const cell = await owner();
    const before = await snapshotEverything(cell.t);
    const result = await cell.as.mutation(api.websites.searchDomain, { orgId: cell.orgId, domain: "not a domain" });
    expect(result).toMatchObject({ available: false, error: "Enter a valid domain like premiumcarsjo.com." });
    expect(changedTables(before, await snapshotEverything(cell.t))).toEqual([]);
    expect(registrarSpies.searchDomain).not.toHaveBeenCalled();
  });

  test("searchDomain | existing: a domain this dealership already holds is still searched at the registrar", async () => {
    const cell = await owner();
    const domain = await cell.t.run(async (ctx) => (await ctx.db.query("websiteDomains").withIndex("by_domain", (q) => q.eq("domain", HOST)).unique())!);
    await cell.t.run((ctx) => ctx.db.patch(domain._id, { domain: "ourdealer.com" }));
    await cell.as.mutation(api.websites.searchDomain, { orgId: cell.orgId, domain: "ourdealer.com" });
    expect(registrarSpies.searchDomain).toHaveBeenCalledTimes(1);
  });

  test("purchaseDomain | validation.ok: an invalid domain is refused, nothing is bought and nothing is written", async () => {
    const cell = await owner();
    await expectRefusedNothingWritten(
      cell,
      () => cell.as.mutation(api.websites.purchaseDomain, { orgId: cell.orgId, domain: "not a domain" }),
      "invalid domain",
      "Enter a valid domain like premiumcarsjo.com.",
      registrarSpies,
    );
  });

  test("purchaseDomain | existing: a domain this dealership already holds is not refused as taken", async () => {
    const cell = await owner();
    await cell.as.mutation(api.websites.purchaseDomain, { orgId: cell.orgId, domain: "ourdealer.com" });
    const again = await refusalOfPurchase(cell, "ourdealer.com");
    expect(again, "a repeat purchase of the dealership's own domain is accepted, with no refusal at all").toBeNull();
  });
});

async function refusalOfPurchase(cell: DoorCell, domain: string) {
  try {
    await cell.as.mutation(api.websites.purchaseDomain, { orgId: cell.orgId, domain });
    return null;
  } catch (error) {
    return { message: String((error as { data?: unknown })?.data ?? (error as Error).message) };
  }
}

describe("createPublicLead: sections the snapshot switches off", () => {
  async function switchOff(cell: DoorCell, sections: Record<string, boolean>) {
    await cell.t.run(async (ctx) => {
      const domain = await ctx.db.query("websiteDomains").withIndex("by_domain", (q) => q.eq("domain", HOST)).unique();
      const snapshot = (await ctx.db.get(domain!.publishedSnapshotId!))!;
      const json = (snapshot.snapshotJson ?? {}) as { sections?: Record<string, boolean> };
      await ctx.db.patch(snapshot._id, { snapshotJson: { ...json, sections: { ...(json.sections ?? {}), ...sections } } });
    });
  }

  test("createPublicLead | sections[formSectionKey]: a form the published site switches off is refused and nothing is written", async () => {
    const cell = await publishedDealer(MODULES);
    await switchOff(cell, { "forms.contact": false });
    await expectRefusedNothingWritten(cell, () => submitLead(cell), "form switched off", "This form is not enabled.");
  });

  test("createPublicLead | sections[formSectionKey]: switching off one form leaves the others open", async () => {
    const cell = await publishedDealer(MODULES);
    await switchOff(cell, { "forms.contact": false });
    expect((await submitLead(cell, { formType: "vehicle_inquiry" })).success).toBe(true);
  });
});

describe("a dealership whose setup is missing or incomplete", () => {
  test("getStatus | settings: a dealership that never started its setup gets an empty status, not the rival's", async () => {
    const cell = await owner(false);
    const status = await cell.as.query(api.websites.getStatus, { orgId: cell.orgId });
    expect(status.settings).toBeNull();
    expect(status.primaryDomain).toBeNull();
    expect(JSON.stringify(status)).not.toContain(cell.rivalSettingsId);
  });

  test("saveDraft | existingPrimary: choosing a subdomain from a dealership with no setup never demotes the rival's primary domain", async () => {
    const cell = await owner(false);
    await cell.as.mutation(api.websites.saveDraft, { orgId: cell.orgId, subdomainSlug: "freshdealer" });
    expect(await rivalFootprint(cell)).toBe(cell.seedFootprint);
  });

  test("saveDraft | settings: a dealership with no setup yet gets its own settings row and the rival's is untouched", async () => {
    const cell = await owner(false);
    const before = cell.seedFootprint;
    await cell.as.mutation(api.websites.saveDraft, { orgId: cell.orgId, heroTitle: "Fresh start" });
    expect((await settingsOf(cell)).heroTitle).toBe("Fresh start");
    expect(await rivalFootprint(cell)).toBe(before);
  });

  for (const door of SETUP_REQUIRED_DOORS) {
    test(`${door} | settings: a dealership that never started its setup is refused and nothing is written`, async () => {
      const cell = await owner(false);
      await expectRefusedNothingWritten(cell, () => DRIVERS[door].run(cell), `${door} without setup`, "Create the website setup first.", registrarSpies);
    });
  }

  test("purchaseDomain | existingPrimary: buying a domain demotes the old primary and makes the bought one primary", async () => {
    const cell = await owner();
    const bought = await cell.as.mutation(api.websites.purchaseDomain, { orgId: cell.orgId, domain: "freshdealer.com" });
    const rows = await cell.t.run((ctx) => ctx.db.query("websiteDomains").withIndex("by_org", (q) => q.eq("orgId", cell.orgId)).collect());
    expect(rows.filter((row) => row.isPrimary).map((row) => row._id)).toEqual([bought]);
    expect(rows.length).toBeGreaterThan(1);
    expect(await rivalFootprint(cell)).toBe(cell.seedFootprint);
  });

  test("publish | primaryDomain: a setup with no website address is refused and nothing is written", async () => {
    const cell = await owner();
    await cell.t.run(async (ctx) => {
      for (const domain of await ctx.db.query("websiteDomains").withIndex("by_org", (q) => q.eq("orgId", cell.orgId)).collect()) await ctx.db.delete(domain._id);
    });
    await expectRefusedNothingWritten(cell, () => cell.as.mutation(api.websites.publish, { orgId: cell.orgId }), "publish without address", "Choose a website address before publishing.", registrarSpies);
  });

  test("saveDraft | settings.defaultSubdomain: saving without choosing an address keeps the chosen address and the active domain", async () => {
    const cell = await owner();
    const before = await settingsOf(cell);
    expect(before.defaultSubdomain, "the seed must have chosen an address").toBeTruthy();
    await cell.as.mutation(api.websites.saveDraft, { orgId: cell.orgId, heroTitle: "Only the hero changes" });
    const after = await settingsOf(cell);
    expect(after.defaultSubdomain).toBe(before.defaultSubdomain);
    expect(after.activeDomainId).toBe(before.activeDomainId);
    expect(after.heroTitle).toBe("Only the hero changes");
  });
});

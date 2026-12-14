import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { domainRegistrarService } from "./domainRegistrar";
import {
  HOST,
  OWNER,
  answerTurnstile,
  changedTables,
  expectRefusedNothingWritten,
  publishedDealer,
  refusalOf,
  seedWebsiteCell,
  snapshotEverything,
  submitLead,
  type DoorCell,
} from "../test-utils/websiteDoorFixture";

/**
 * SCRUM-1126 (coordinator scope addition): the document-state branches of the
 * website doors. A site, domain or entry in the wrong state must refuse, and a
 * blocklist entry must apply exactly to the host and value it names.
 */

vi.mock("./rateLimit", () => ({
  rateLimiter: { limit: vi.fn().mockResolvedValue({ ok: true }) },
  checkTenantWriteLimit: vi.fn().mockResolvedValue({ ok: true, retryAfter: 0 }),
}));

const MODULES = import.meta.glob("./**/*.*s");
const OTHER_HOST = "premiumcarsjo.com";
const CANNOT_BE_ACCEPTED = /cannot be accepted/i;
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

const dealer = () => publishedDealer(MODULES);
const seedOwner = (bootstrap = true) => seedWebsiteCell(MODULES, { caller: OWNER, bootstrap });
const leadCount = async (cell: DoorCell) =>
  (await cell.t.run((ctx) => ctx.db.query("leads").collect())).filter((row) => row.orgId === cell.orgId).length;

const patchSettings = (cell: DoorCell, patch: { status?: "draft" | "disabled" | "suspended"; enabled?: boolean }) =>
  cell.t.run(async (ctx) => {
    const settings = await ctx.db.query("websiteSettings").withIndex("by_org", (q) => q.eq("orgId", cell.orgId)).unique();
    await ctx.db.patch(settings!._id, patch);
  });
const patchDomain = (
  cell: DoorCell,
  patch: { status?: "pending" | "failed" | "suspended"; isPrimary?: boolean },
) =>
  cell.t.run(async (ctx) => {
    const domain = await ctx.db.query("websiteDomains").withIndex("by_domain", (q) => q.eq("domain", HOST)).unique();
    await ctx.db.patch(domain!._id, patch);
  });

test("a public lead and its follow-up are recorded in the host dealership", async () => {
  const cell = await dealer();
  const assignee = cell.actorUserId;
  if (!assignee) throw new Error("The website owner fixture needs a user");
  await cell.t.run(async (ctx) => {
    const settings = await ctx.db.query("websiteSettings").withIndex("by_org", (q) => q.eq("orgId", cell.orgId)).unique();
    if (!settings) throw new Error("The published site needs website settings");
    const route = await ctx.db.query("websiteLeadRouting")
      .withIndex("by_org_settings_form", (q) => q.eq("orgId", cell.orgId).eq("websiteSettingsId", settings._id).eq("formType", "contact"))
      .unique();
    if (!route) throw new Error("The published site needs a contact form route");
    await ctx.db.patch(route._id, { routeToUserId: assignee, createTask: true });
  });

  const result = await submitLead(cell);
  if (!result.success || !result.leadId) throw new Error("The published site did not accept the contact form");
  const leadId = result.leadId;
  const followUp = await cell.t.run(async (ctx) => ({
    lead: await ctx.db.get(leadId),
    activities: (await ctx.db.query("leadActivities").collect()).filter((row) => row.leadId === leadId),
    notifications: (await ctx.db.query("notifications").collect()).filter((row) => row.type === "lead.assigned"),
    tasks: (await ctx.db.query("tasks").collect()).filter((row) => row.leadId === leadId),
  }));

  expect(followUp.lead).toMatchObject({ orgId: cell.orgId, assignedUserId: assignee });
  expect(followUp.activities.map(({ action, orgId }) => ({ action, orgId }))).toEqual([
    { action: "CREATED", orgId: cell.orgId },
    { action: "ASSIGNED", orgId: cell.orgId },
  ]);
  expect(followUp.notifications).toEqual([expect.objectContaining({
    orgId: cell.orgId,
    userId: assignee,
    link: `/${cell.orgId}/leads?highlightId=${leadId}`,
  })]);
  expect(followUp.tasks).toEqual([expect.objectContaining({ orgId: cell.orgId, assignedTo: assignee, leadId })]);
});

type CellUser = Id<"users">;

/** Points the contact form route at `userId` (task on) and, optionally, switches the dealership's lead auto-assignment on. */
const routeContactTo = (cell: DoorCell, userId: CellUser | undefined) =>
  cell.t.run(async (ctx) => {
    const settings = await ctx.db.query("websiteSettings").withIndex("by_org", (q) => q.eq("orgId", cell.orgId)).unique();
    if (!settings) throw new Error("The published site needs website settings");
    const route = await ctx.db.query("websiteLeadRouting")
      .withIndex("by_org_settings_form", (q) => q.eq("orgId", cell.orgId).eq("websiteSettingsId", settings._id).eq("formType", "contact"))
      .unique();
    if (!route) throw new Error("The published site needs a contact form route");
    await ctx.db.patch(route._id, { routeToUserId: userId, createTask: true });
  });

const setAutoAssignment = (cell: DoorCell, enabled: boolean, orgId: Id<"organizations"> = cell.orgId) =>
  cell.t.run(async (ctx) => {
    const settings = await ctx.db.query("orgSettings").withIndex("by_org", (q) => q.eq("orgId", orgId)).unique();
    if (!settings) throw new Error("The dealership needs org settings");
    await ctx.db.patch(settings._id, { generatedLeadAutoAssignmentEnabled: enabled });
  });

/** A user with a SALES membership in `orgId`, so round-robin considers them for generated leads. */
const seedSalesUser = (cell: DoorCell, orgId: Id<"organizations">, clerkId: string, disabled = false) =>
  cell.t.run(async (ctx) => {
    const userId = await ctx.db.insert("users", { clerkId, email: `${clerkId}@example.com`, ...(disabled ? { disabled: true } : {}) });
    const roleId = await ctx.db.insert("roles", { orgId, name: "SALES", permissions: [] });
    await ctx.db.insert("memberships", { orgId, userId, roleId });
    return userId;
  });

const cursorOf = (cell: DoorCell, orgId: Id<"organizations">) =>
  cell.t.run(async (ctx) => await ctx.db.query("leadAssignmentCursors").withIndex("by_org", (q) => q.eq("orgId", orgId)).collect());

/** Submits the public contact form and reads everything the lead set in motion. */
async function submitAndFollowUp(cell: DoorCell) {
  const result = await submitLead(cell);
  if (!result.success || !result.leadId) throw new Error("The published site did not accept the contact form");
  const leadId = result.leadId;
  return cell.t.run(async (ctx) => ({
    lead: await ctx.db.get(leadId),
    notifications: (await ctx.db.query("notifications").collect()).filter((row) => row.type === "lead.assigned"),
    tasks: (await ctx.db.query("tasks").collect()).filter((row) => row.leadId === leadId),
  }));
}

type FollowUp = Awaited<ReturnType<typeof submitAndFollowUp>>;
function expectNothingFor(followUp: FollowUp, userId: CellUser) {
  expect(followUp.lead?.assignedUserId).not.toBe(userId);
  expect(followUp.notifications.filter((row) => row.userId === userId)).toEqual([]);
  expect(followUp.tasks.filter((row) => row.assignedTo === userId)).toEqual([]);
}

describe("public lead: a routed or round-robin assignee must be an active member of the host dealership", () => {
  const ineligibleRoutes: Array<{ name: string; seed: (cell: DoorCell) => Promise<CellUser> }> = [
    {
      name: "a user who has left the dealership (no membership left)",
      seed: async (cell) => {
        const departed = cell.actorUserId;
        if (!departed) throw new Error("The website owner fixture needs a user");
        await cell.t.run(async (ctx) => {
          const membership = await ctx.db.query("memberships")
            .withIndex("by_org_user", (q) => q.eq("orgId", cell.orgId).eq("userId", departed))
            .unique();
          if (!membership) throw new Error("The website owner fixture needs a membership to remove");
          await ctx.db.delete(membership._id);
        });
        return departed;
      },
    },
    {
      name: "a user whose only membership is in a rival dealership",
      seed: async (cell) => cell.rivalOwnerId,
    },
    {
      name: "a disabled member of the host dealership",
      seed: (cell) => seedSalesUser(cell, cell.orgId, "wd_disabled_member", true),
    },
  ];

  test.each(ineligibleRoutes)("a contact route to $name assigns, notifies and tasks nobody for them", async ({ seed }) => {
    const cell = await dealer();
    const ineligible = await seed(cell);
    await routeContactTo(cell, ineligible);

    const followUp = await submitAndFollowUp(cell);

    expect(followUp.lead?.orgId).toBe(cell.orgId);
    expectNothingFor(followUp, ineligible);
  });

  test("round-robin never picks a sales member of a rival dealership", async () => {
    const cell = await dealer();
    const rivalSales = await seedSalesUser(cell, cell.rivalOrgId, "wd_rival_sales");
    await setAutoAssignment(cell, true);
    await routeContactTo(cell, undefined);

    const followUp = await submitAndFollowUp(cell);

    expect(followUp.lead?.orgId).toBe(cell.orgId);
    expectNothingFor(followUp, rivalSales);
  });

  test("round-robin reads and advances only the host dealership's cursor, never a rival's", async () => {
    const cell = await dealer();
    const hostSales = await seedSalesUser(cell, cell.orgId, "wd_host_sales");
    const rivalSales = await seedSalesUser(cell, cell.rivalOrgId, "wd_rival_sales");
    await cell.t.run((ctx) => ctx.db.insert("leadAssignmentCursors", { orgId: cell.rivalOrgId, lastAssignedUserId: rivalSales, updatedAt: 1 }));
    const rivalCursorBefore = await cursorOf(cell, cell.rivalOrgId);
    await setAutoAssignment(cell, true);
    await routeContactTo(cell, undefined);

    const followUp = await submitAndFollowUp(cell);

    expect(followUp.lead).toMatchObject({ orgId: cell.orgId, assignedUserId: hostSales });
    expect(await cursorOf(cell, cell.rivalOrgId)).toEqual(rivalCursorBefore);
    expect(await cursorOf(cell, cell.orgId)).toEqual([expect.objectContaining({ orgId: cell.orgId, lastAssignedUserId: hostSales })]);
  });

  test("round-robin follows the host cursor when a rival also has one", async () => {
    const cell = await dealer();
    const first = await seedSalesUser(cell, cell.orgId, "wd_host_sales_1");
    const second = await seedSalesUser(cell, cell.orgId, "wd_host_sales_2");
    const rivalSales = await seedSalesUser(cell, cell.rivalOrgId, "wd_rival_sales");
    await cell.t.run(async (ctx) => {
      await ctx.db.insert("leadAssignmentCursors", { orgId: cell.rivalOrgId, lastAssignedUserId: rivalSales, updatedAt: 1 });
      await ctx.db.insert("leadAssignmentCursors", { orgId: cell.orgId, lastAssignedUserId: first, updatedAt: 1 });
    });
    await setAutoAssignment(cell, true);
    await routeContactTo(cell, undefined);

    const followUp = await submitAndFollowUp(cell);

    expect(followUp.lead?.assignedUserId).toBe(second);
  });

  test("a rival dealership's auto-assignment switch does not switch it on for the host", async () => {
    const cell = await dealer();
    const hostSales = await seedSalesUser(cell, cell.orgId, "wd_host_sales");
    await setAutoAssignment(cell, true, cell.rivalOrgId);
    await setAutoAssignment(cell, false);
    await routeContactTo(cell, undefined);

    const followUp = await submitAndFollowUp(cell);

    expect(followUp.lead?.orgId).toBe(cell.orgId);
    expectNothingFor(followUp, hostSales);
  });

  test("round-robin skips a disabled host sales member and picks the active one", async () => {
    const cell = await dealer();
    const disabled = await seedSalesUser(cell, cell.orgId, "wd_host_sales_disabled", true);
    const active = await seedSalesUser(cell, cell.orgId, "wd_host_sales_active");
    await setAutoAssignment(cell, true);
    await routeContactTo(cell, undefined);

    const followUp = await submitAndFollowUp(cell);

    expect(followUp.lead?.assignedUserId).toBe(active);
    expectNothingFor(followUp, disabled);
  });
  test("round-robin gives the lead to the host dealership's own sales member", async () => {
    const cell = await dealer();
    const hostSales = await seedSalesUser(cell, cell.orgId, "wd_host_sales");
    await seedSalesUser(cell, cell.rivalOrgId, "wd_rival_sales");
    await setAutoAssignment(cell, true);
    await routeContactTo(cell, undefined);

    const followUp = await submitAndFollowUp(cell);

    expect(followUp.lead).toMatchObject({ orgId: cell.orgId, assignedUserId: hostSales });
    expect(followUp.notifications).toEqual([expect.objectContaining({ orgId: cell.orgId, userId: hostSales })]);
    expect(followUp.tasks.every((row) => row.assignedTo === hostSales && row.orgId === cell.orgId)).toBe(true);
  });
});
describe("public lead: the site must be live", () => {
  for (const status of ["draft", "disabled", "suspended"] as const) {
    test(`a site whose settings are ${status} refuses the lead and writes nothing`, async () => {
      const cell = await dealer();
      await patchSettings(cell, { status });
      await expectRefusedNothingWritten(cell, () => submitLead(cell), `settings ${status}`, "Website is not active.");
      expect(await cell.t.query(api.websites.resolveDomain, { host: HOST })).toBeNull();
    });
  }

  test("a site switched off (enabled false) refuses the lead and writes nothing", async () => {
    const cell = await dealer();
    await patchSettings(cell, { enabled: false });
    await expectRefusedNothingWritten(cell, () => submitLead(cell), "settings disabled", "Website is not active.");
    expect(await cell.t.query(api.websites.resolveDomain, { host: HOST })).toBeNull();
  });

  for (const status of ["pending", "failed", "suspended"] as const) {
    test(`a ${status} domain refuses the lead as not found and writes nothing`, async () => {
      const cell = await dealer();
      await patchDomain(cell, { status });
      await expectRefusedNothingWritten(cell, () => submitLead(cell), `domain ${status}`, "Website not found.");
      expect(await cell.t.query(api.websites.resolveDomain, { host: HOST })).toBeNull();
    });
  }

  test("a site that was never published refuses the lead", async () => {
    const cell = await seedOwner();
    await expectRefusedNothingWritten(cell, () => submitLead(cell), "never published", "Website is not active.");
  });
});

describe("public lead: the blocklist applies to the host and value it names", () => {
  async function dealerWithSecondHost(): Promise<DoorCell> {
    const cell = await dealer();
    await cell.t.run(async (ctx) => {
      const first = await ctx.db.query("websiteDomains").withIndex("by_domain", (q) => q.eq("domain", HOST)).unique();
      const { _id: _snapshotId, _creationTime: _snapshotTime, ...snapshot } = (await ctx.db.get(first!.publishedSnapshotId!))!;
      const snapshotId = await ctx.db.insert("websitePublishSnapshots", { ...snapshot, domain: OTHER_HOST });
      const { _id: _domainId, _creationTime: _domainTime, ...domain } = first!;
      await ctx.db.insert("websiteDomains", { ...domain, domain: OTHER_HOST, isPrimary: false, publishedSnapshotId: snapshotId });
    });
    return cell;
  }
  const block = (cell: DoorCell, extra: Record<string, unknown>) =>
    cell.asSeedOwner.mutation(api.websites.addLeadBlocklistEntry, { orgId: cell.orgId, kind: "email", value: "lina@example.com", ...extra } as never);

  test("an entry for host A blocks host A and lets the same visitor in on host B", async () => {
    const cell = await dealerWithSecondHost();
    await block(cell, { host: HOST });
    expect((await refusalOf(submitLead(cell)))?.message).toMatch(CANNOT_BE_ACCEPTED);
    await submitLead(cell, { host: OTHER_HOST });
    expect(await leadCount(cell)).toBe(1);
  });

  test("an entry for host B does not block host A", async () => {
    const cell = await dealerWithSecondHost();
    await block(cell, { host: OTHER_HOST });
    await submitLead(cell);
    expect(await leadCount(cell)).toBe(1);
    expect((await refusalOf(submitLead(cell, { host: OTHER_HOST })))?.message).toMatch(CANNOT_BE_ACCEPTED);
  });

  test("an entry with no host blocks every host of the dealership", async () => {
    const cell = await dealerWithSecondHost();
    await block(cell, {});
    expect((await refusalOf(submitLead(cell)))?.message).toMatch(CANNOT_BE_ACCEPTED);
    expect((await refusalOf(submitLead(cell, { host: OTHER_HOST })))?.message).toMatch(CANNOT_BE_ACCEPTED);
    expect(await leadCount(cell)).toBe(0);
  });

  test("a browser fingerprint on the blocklist is refused by the intake and another fingerprint is not", async () => {
    const cell = await dealer();
    await block(cell, { kind: "fingerprint", value: "bad-visitor" });
    const before = await snapshotEverything(cell.t);
    expect((await refusalOf(submitLead(cell, { clientFingerprint: "bad-visitor" })))?.message).toMatch(CANNOT_BE_ACCEPTED);
    // The refusal is recorded as a monitoring event and changes nothing else.
    expect(changedTables(before, await snapshotEverything(cell.t))).toEqual(["websiteLeadAbuseEvents"]);
    const events = (await cell.t.run((ctx) => ctx.db.query("websiteLeadAbuseEvents").collect())).filter((e) => e.orgId === cell.orgId);
    expect(events.map((event) => [event.reason, event.detail])).toEqual([["blocked", "fingerprint"]]);
    expect(await leadCount(cell)).toBe(0);
    await submitLead(cell, { clientFingerprint: "good-visitor" });
    expect(await leadCount(cell)).toBe(1);
  });

  test("a client IP hash on the blocklist is refused by the intake", async () => {
    const cell = await dealer();
    await block(cell, { kind: "ipHash", value: "ip-hash-bad" });
    expect((await refusalOf(submitLead(cell, { clientIpHash: "ip-hash-bad" })))?.message).toMatch(CANNOT_BE_ACCEPTED);
    expect(await leadCount(cell)).toBe(0);
    await submitLead(cell, { clientIpHash: "ip-hash-good" });
    expect(await leadCount(cell)).toBe(1);
  });

  test("a WhatsApp number on the phone blocklist is refused by the intake", async () => {
    const cell = await dealer();
    await block(cell, { kind: "phone", value: "+962 79 111 2222" });
    expect((await refusalOf(submitLead(cell, { email: undefined, whatsapp: "+962791112222" })))?.message).toMatch(CANNOT_BE_ACCEPTED);
    expect(await leadCount(cell)).toBe(0);
  });
});

describe("publish and purchaseDomain: document state", () => {
  const publishAs = (cell: DoorCell) => cell.as.mutation(api.websites.publish, { orgId: cell.orgId });
  const purchase = (cell: DoorCell, domain: string) => cell.as.mutation(api.websites.purchaseDomain, { orgId: cell.orgId, domain });

  for (const status of ["pending", "failed", "suspended"] as const) {
    test(`publish refuses a ${status} primary domain and writes nothing`, async () => {
      const cell = await seedOwner();
      await patchDomain(cell, { status });
      await expectRefusedNothingWritten(cell, () => publishAs(cell), `${status} primary domain`, "The selected domain is not active yet.");
    });
  }

  test("publish refuses when no domain is primary and writes nothing", async () => {
    const cell = await seedOwner();
    await patchDomain(cell, { isPrimary: false });
    await expectRefusedNothingWritten(cell, () => publishAs(cell), "no primary domain", "Choose a website address before publishing.");
  });

  test("publish refuses before the website setup exists and writes nothing", async () => {
    const cell = await seedOwner(false);
    await expectRefusedNothingWritten(cell, () => publishAs(cell), "no setup", "Create the website setup first.");
  });

  test("purchaseDomain refuses a domain the registrar reports unavailable, buys nothing and writes nothing", async () => {
    const cell = await seedOwner();
    await expectRefusedNothingWritten(cell, () => purchase(cell, "taken-cars.com"), "unavailable domain", "This domain is unavailable.", {
      "registrar purchase": registrarSpies.purchaseDomain,
      "registrar DNS setup": registrarSpies.configureDns,
    });
    expect(registrarSpies.searchDomain).toHaveBeenCalledTimes(1);
  });

  test("purchaseDomain refuses before the website setup exists and never reaches the registrar", async () => {
    const cell = await seedOwner(false);
    await expectRefusedNothingWritten(cell, () => purchase(cell, "freshdealer.com"), "no setup", "Create the website setup first.", registrarSpies);
  });

  test("unpublish takes the site off the public host", async () => {
    const cell = await dealer();
    expect(await cell.t.query(api.websites.resolveDomain, { host: HOST })).not.toBeNull();
    await cell.as.mutation(api.websites.unpublish, { orgId: cell.orgId });
    expect(await cell.t.query(api.websites.resolveDomain, { host: HOST })).toBeNull();
  });
});

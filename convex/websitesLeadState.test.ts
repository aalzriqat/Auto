import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api } from "./_generated/api";
import { domainRegistrarService } from "./domainRegistrar";
import {
  changedTables,
  refusalOf,
  seedWebsiteCell,
  snapshotEverything,
  type CallerSpec,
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
const HOST = "premiumcars.autoflowdealer.com";
const OTHER_HOST = "premiumcarsjo.com";
const ORIGINAL_SECRET = process.env.TURNSTILE_SECRET_KEY;
const ORIGINAL_REGISTRAR_MODE = process.env.DOMAIN_REGISTRAR_MODE;
const OWNER: CallerSpec = { kind: "role", label: "owner", name: "OWNER", permissions: [], owner: true };
const registrarSpies = {
  searchDomain: vi.spyOn(domainRegistrarService, "searchDomain"),
  purchaseDomain: vi.spyOn(domainRegistrarService, "purchaseDomain"),
  configureDns: vi.spyOn(domainRegistrarService, "configureDns"),
};
const turnstileFetch = vi.fn(
  async () =>
    new Response(JSON.stringify({ success: true, action: "turnstile-spin-v1" }), {
      headers: { "Content-Type": "application/json" },
    }),
);

beforeEach(() => {
  process.env.TURNSTILE_SECRET_KEY = "test_turnstile_secret_123456";
  process.env.DOMAIN_REGISTRAR_MODE = "mock";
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

async function publishedDealer(): Promise<DoorCell> {
  const cell = await seedWebsiteCell(MODULES, { caller: OWNER });
  await cell.asSeedOwner.mutation(api.websites.publish, { orgId: cell.orgId });
  return cell;
}
const submit = (cell: DoorCell, extra: Record<string, unknown> = {}) =>
  cell.t.action(api.websites.submitPublicLead, {
    host: HOST,
    formType: "contact",
    firstName: "Lina",
    clientFingerprint: "visitor-1",
    turnstileToken: "valid-token",
    email: "lina@example.com",
    ...extra,
  } as never);
async function leadCount(cell: DoorCell) {
  return (await cell.t.run((ctx) => ctx.db.query("leads").collect())).filter((row) => row.orgId === cell.orgId).length;
}
async function mutateRows(cell: DoorCell, apply: (ctx: Parameters<Parameters<DoorCell["t"]["run"]>[0]>[0]) => Promise<void>) {
  await cell.t.run(apply);
}

describe("public lead: the site must be live", () => {
  for (const status of ["draft", "disabled", "suspended"] as const) {
    test(`a site whose settings are ${status} refuses the lead and writes nothing`, async () => {
      const cell = await publishedDealer();
      await mutateRows(cell, async (ctx) => {
        const settings = await ctx.db.query("websiteSettings").withIndex("by_org", (q) => q.eq("orgId", cell.orgId)).unique();
        await ctx.db.patch(settings!._id, { status });
      });
      const before = await snapshotEverything(cell.t);
      expect((await refusalOf(submit(cell)))?.message).toBe("Website is not active.");
      expect(changedTables(before, await snapshotEverything(cell.t))).toEqual([]);
      expect(await cell.t.query(api.websites.resolveDomain, { host: HOST })).toBeNull();
    });
  }

  test("a site switched off (enabled false) refuses the lead and writes nothing", async () => {
    const cell = await publishedDealer();
    await mutateRows(cell, async (ctx) => {
      const settings = await ctx.db.query("websiteSettings").withIndex("by_org", (q) => q.eq("orgId", cell.orgId)).unique();
      await ctx.db.patch(settings!._id, { enabled: false });
    });
    const before = await snapshotEverything(cell.t);
    expect((await refusalOf(submit(cell)))?.message).toBe("Website is not active.");
    expect(changedTables(before, await snapshotEverything(cell.t))).toEqual([]);
    expect(await cell.t.query(api.websites.resolveDomain, { host: HOST })).toBeNull();
  });

  for (const status of ["pending", "failed", "suspended"] as const) {
    test(`a ${status} domain refuses the lead as not found and writes nothing`, async () => {
      const cell = await publishedDealer();
      await mutateRows(cell, async (ctx) => {
        const domain = await ctx.db.query("websiteDomains").withIndex("by_domain", (q) => q.eq("domain", HOST)).unique();
        await ctx.db.patch(domain!._id, { status });
      });
      const before = await snapshotEverything(cell.t);
      expect((await refusalOf(submit(cell)))?.message).toBe("Website not found.");
      expect(changedTables(before, await snapshotEverything(cell.t))).toEqual([]);
      expect(await cell.t.query(api.websites.resolveDomain, { host: HOST })).toBeNull();
    });
  }

  test("a site that was never published refuses the lead", async () => {
    const cell = await seedWebsiteCell(MODULES, { caller: OWNER });
    const before = await snapshotEverything(cell.t);
    expect((await refusalOf(submit(cell)))?.message).toBe("Website is not active.");
    expect(changedTables(before, await snapshotEverything(cell.t))).toEqual([]);
  });
});

describe("public lead: the blocklist applies to the host and value it names", () => {
  async function dealerWithSecondHost(): Promise<DoorCell> {
    const cell = await publishedDealer();
    await mutateRows(cell, async (ctx) => {
      const first = await ctx.db.query("websiteDomains").withIndex("by_domain", (q) => q.eq("domain", HOST)).unique();
      const snapshot = (await ctx.db.get(first!.publishedSnapshotId!))!;
      const { _id, _creationTime, ...copy } = snapshot;
      void _id;
      void _creationTime;
      const snapshotId = await ctx.db.insert("websitePublishSnapshots", { ...copy, domain: OTHER_HOST });
      const { _id: _d, _creationTime: _c, ...domainCopy } = first!;
      void _d;
      void _c;
      await ctx.db.insert("websiteDomains", {
        ...domainCopy,
        domain: OTHER_HOST,
        isPrimary: false,
        publishedSnapshotId: snapshotId,
      });
    });
    return cell;
  }
  const block = (cell: DoorCell, extra: Record<string, unknown>) =>
    cell.asSeedOwner.mutation(api.websites.addLeadBlocklistEntry, { orgId: cell.orgId, kind: "email", value: "lina@example.com", ...extra } as never);

  test("an entry for host A blocks host A and lets the same visitor in on host B", async () => {
    const cell = await dealerWithSecondHost();
    await block(cell, { host: HOST });
    expect((await refusalOf(submit(cell)))?.message).toMatch(/cannot be accepted/i);
    await submit(cell, { host: OTHER_HOST });
    expect(await leadCount(cell)).toBe(1);
  });

  test("an entry for host B does not block host A", async () => {
    const cell = await dealerWithSecondHost();
    await block(cell, { host: OTHER_HOST });
    await submit(cell);
    expect(await leadCount(cell)).toBe(1);
    expect((await refusalOf(submit(cell, { host: OTHER_HOST, email: "lina@example.com", firstName: "Lina" })))?.message).toMatch(
      /cannot be accepted/i,
    );
  });

  test("an entry with no host blocks every host of the dealership", async () => {
    const cell = await dealerWithSecondHost();
    await block(cell, {});
    expect((await refusalOf(submit(cell)))?.message).toMatch(/cannot be accepted/i);
    expect((await refusalOf(submit(cell, { host: OTHER_HOST })))?.message).toMatch(/cannot be accepted/i);
    expect(await leadCount(cell)).toBe(0);
  });

  test("a browser fingerprint on the blocklist is refused by the intake and another fingerprint is not", async () => {
    const cell = await publishedDealer();
    await block(cell, { kind: "fingerprint", value: "bad-visitor" });
    const before = await snapshotEverything(cell.t);
    expect((await refusalOf(submit(cell, { clientFingerprint: "bad-visitor" })))?.message).toMatch(/cannot be accepted/i);
    const events = (await cell.t.run((ctx) => ctx.db.query("websiteLeadAbuseEvents").collect())).filter((e) => e.orgId === cell.orgId);
    expect(events.map((event) => [event.reason, event.detail])).toEqual([["blocked", "fingerprint"]]);
    expect(await leadCount(cell)).toBe(0);
    await submit(cell, { clientFingerprint: "good-visitor" });
    expect(await leadCount(cell)).toBe(1);
    expect(before).toBeDefined();
  });

  test("a client IP hash on the blocklist is refused by the intake", async () => {
    const cell = await publishedDealer();
    await block(cell, { kind: "ipHash", value: "ip-hash-bad" });
    expect((await refusalOf(submit(cell, { clientIpHash: "ip-hash-bad" })))?.message).toMatch(/cannot be accepted/i);
    expect(await leadCount(cell)).toBe(0);
    await submit(cell, { clientIpHash: "ip-hash-good" });
    expect(await leadCount(cell)).toBe(1);
  });

  test("a WhatsApp number on the phone blocklist is refused by the intake", async () => {
    const cell = await publishedDealer();
    await block(cell, { kind: "phone", value: "+962 79 111 2222" });
    expect((await refusalOf(submit(cell, { email: undefined, whatsapp: "+962791112222" })))?.message).toMatch(/cannot be accepted/i);
    expect(await leadCount(cell)).toBe(0);
  });
});

describe("publish and purchaseDomain: document state", () => {
  const publishAs = (cell: DoorCell) => cell.as.mutation(api.websites.publish, { orgId: cell.orgId });
  const purchase = (cell: DoorCell, domain: string) =>
    cell.as.mutation(api.websites.purchaseDomain, { orgId: cell.orgId, domain });

  for (const status of ["pending", "failed", "suspended"] as const) {
    test(`publish refuses a ${status} primary domain and writes nothing`, async () => {
      const cell = await seedWebsiteCell(MODULES, { caller: OWNER });
      await mutateRows(cell, async (ctx) => {
        const domain = await ctx.db.query("websiteDomains").withIndex("by_domain", (q) => q.eq("domain", HOST)).unique();
        await ctx.db.patch(domain!._id, { status });
      });
      const before = await snapshotEverything(cell.t);
      expect((await refusalOf(publishAs(cell)))?.message).toBe("The selected domain is not active yet.");
      expect(changedTables(before, await snapshotEverything(cell.t))).toEqual([]);
    });
  }

  test("publish refuses when no domain is primary and writes nothing", async () => {
    const cell = await seedWebsiteCell(MODULES, { caller: OWNER });
    await mutateRows(cell, async (ctx) => {
      const domain = await ctx.db.query("websiteDomains").withIndex("by_domain", (q) => q.eq("domain", HOST)).unique();
      await ctx.db.patch(domain!._id, { isPrimary: false });
    });
    const before = await snapshotEverything(cell.t);
    expect((await refusalOf(publishAs(cell)))?.message).toBe("Choose a website address before publishing.");
    expect(changedTables(before, await snapshotEverything(cell.t))).toEqual([]);
  });

  test("publish refuses before the website setup exists and writes nothing", async () => {
    const cell = await seedWebsiteCell(MODULES, { caller: OWNER, bootstrap: false });
    const before = await snapshotEverything(cell.t);
    expect((await refusalOf(publishAs(cell)))?.message).toBe("Create the website setup first.");
    expect(changedTables(before, await snapshotEverything(cell.t))).toEqual([]);
  });

  test("purchaseDomain refuses a domain the registrar reports unavailable, buys nothing and writes nothing", async () => {
    const cell = await seedWebsiteCell(MODULES, { caller: OWNER });
    const before = await snapshotEverything(cell.t);
    expect((await refusalOf(purchase(cell, "taken-cars.com")))?.message).toBe("This domain is unavailable.");
    expect(registrarSpies.searchDomain).toHaveBeenCalledTimes(1);
    expect(registrarSpies.purchaseDomain).not.toHaveBeenCalled();
    expect(registrarSpies.configureDns).not.toHaveBeenCalled();
    expect(changedTables(before, await snapshotEverything(cell.t))).toEqual([]);
  });

  test("purchaseDomain refuses before the website setup exists and never reaches the registrar", async () => {
    const cell = await seedWebsiteCell(MODULES, { caller: OWNER, bootstrap: false });
    expect((await refusalOf(purchase(cell, "freshdealer.com")))?.message).toBe("Create the website setup first.");
    for (const spy of Object.values(registrarSpies)) expect(spy).not.toHaveBeenCalled();
  });

  test("unpublish takes the site off the public host", async () => {
    const cell = await publishedDealer();
    expect(await cell.t.query(api.websites.resolveDomain, { host: HOST })).not.toBeNull();
    await cell.as.mutation(api.websites.unpublish, { orgId: cell.orgId });
    expect(await cell.t.query(api.websites.resolveDomain, { host: HOST })).toBeNull();
  });
});

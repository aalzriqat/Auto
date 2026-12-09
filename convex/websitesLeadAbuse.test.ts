import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { PLANS } from "./utils/subscriptionFeatures";
import {
  changedTables,
  refusalOf,
  seedWebsiteCell,
  snapshotEverything,
  type CallerSpec,
  type DoorCell,
} from "../test-utils/websiteDoorFixture";

/**
 * SCRUM-1126: the public lead intake, which has no signed-in caller, so its
 * doors are the Turnstile check, four rate limits, the plan gate and the
 * duplicate window. Only the system boundaries are replaced: `fetch` (Cloudflare)
 * and the rate limiter component, which here can be told to answer "limited" for
 * one named limit, optionally for one key.
 */

const limiter = vi.hoisted(() => ({
  limited: new Set<string>(),
  calls: [] as Array<{ name: string; key: string | undefined }>,
}));

vi.mock("./rateLimit", () => ({
  rateLimiter: {
    limit: async (_ctx: unknown, name: string, options?: { key?: string }) => {
      limiter.calls.push({ name, key: options?.key });
      const limited = limiter.limited.has(name) || limiter.limited.has(`${name}:${options?.key}`);
      return limited ? { ok: false, retryAfter: 60_000 } : { ok: true };
    },
  },
  checkTenantWriteLimit: async () => ({ ok: true, retryAfter: 0 }),
}));

const MODULES = import.meta.glob("./**/*.*s");
const HOST = "premiumcars.autoflowdealer.com";
const SECRET = "test_turnstile_secret_123456";
const ORIGINAL_SECRET = process.env.TURNSTILE_SECRET_KEY;
const ORIGINAL_DEPLOYMENT_CLASS = process.env.AUTOFLOW_DEPLOYMENT_CLASS;
const WINDOW_MS = 24 * 60 * 60 * 1000;
const TOO_MANY = "Too many submissions. Please try again later.";

const turnstileFetch = vi.fn<(url: string, init?: { body?: URLSearchParams }) => Promise<Response>>();
function turnstileAnswers(body: unknown, init: ResponseInit = {}) {
  turnstileFetch.mockImplementation(
    async () => new Response(JSON.stringify(body), { ...init, headers: { "Content-Type": "application/json" } }),
  );
}

beforeEach(() => {
  limiter.limited.clear();
  limiter.calls.length = 0;
  process.env.TURNSTILE_SECRET_KEY = SECRET;
  delete process.env.AUTOFLOW_DEPLOYMENT_CLASS;
  turnstileFetch.mockReset();
  turnstileAnswers({ success: true, action: "turnstile-spin-v1" });
  vi.stubGlobal("fetch", turnstileFetch);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  if (ORIGINAL_SECRET === undefined) delete process.env.TURNSTILE_SECRET_KEY;
  else process.env.TURNSTILE_SECRET_KEY = ORIGINAL_SECRET;
  if (ORIGINAL_DEPLOYMENT_CLASS === undefined) delete process.env.AUTOFLOW_DEPLOYMENT_CLASS;
  else process.env.AUTOFLOW_DEPLOYMENT_CLASS = ORIGINAL_DEPLOYMENT_CLASS;
});

const OWNER: CallerSpec = { kind: "role", label: "owner", name: "OWNER", permissions: [], owner: true };

async function publishedDealer(): Promise<DoorCell> {
  const cell = await seedWebsiteCell(MODULES, { caller: OWNER });
  await cell.asSeedOwner.mutation(api.websites.publish, { orgId: cell.orgId });
  return cell;
}

const lead = { host: HOST, formType: "contact", firstName: "Lina", clientFingerprint: "visitor-1" } as const;
const submit = (cell: DoorCell, extra: Record<string, unknown> = {}) =>
  cell.t.action(api.websites.submitPublicLead, {
    ...lead,
    turnstileToken: "valid-token",
    email: "lina@example.com",
    ...extra,
  } as never);

async function leadsOf(cell: DoorCell) {
  const rows = await cell.t.run((ctx) => ctx.db.query("leads").collect());
  return rows.filter((row) => row.orgId === cell.orgId);
}
async function abuseEventsOf(cell: DoorCell) {
  const rows = await cell.t.run((ctx) => ctx.db.query("websiteLeadAbuseEvents").collect());
  return rows.filter((row) => row.orgId === cell.orgId);
}

describe("public lead: Turnstile", () => {
  test("a rejected challenge (success false) is refused and creates nothing", async () => {
    const cell = await publishedDealer();
    turnstileAnswers({ success: false, "error-codes": ["invalid-input-response"] });
    const before = await snapshotEverything(cell.t);
    expect((await refusalOf(submit(cell)))?.message).toMatch(/Request verification failed/);
    expect(turnstileFetch).toHaveBeenCalledTimes(1);
    expect(changedTables(before, await snapshotEverything(cell.t))).toEqual([]);
  });

  for (const [what, body] of [
    ["an answer with no success field", {}],
    ['success given as the string "true"', { success: "true" }],
    ["success given as 1", { success: 1 }],
  ] as const) {
    test(`${what} is refused and creates nothing`, async () => {
      const cell = await publishedDealer();
      turnstileAnswers(body);
      expect((await refusalOf(submit(cell)))?.message).toMatch(/Request verification failed/);
      expect(await leadsOf(cell)).toHaveLength(0);
    });
  }

  test("a failed siteverify request (HTTP 500) is refused and creates nothing", async () => {
    const cell = await publishedDealer();
    turnstileAnswers({ success: true }, { status: 500 });
    expect((await refusalOf(submit(cell)))?.message).toMatch(/Request verification failed/);
    expect(await leadsOf(cell)).toHaveLength(0);
  });

  test("a missing secret is refused as unavailable, Cloudflare is never called and nothing is created", async () => {
    const cell = await publishedDealer();
    delete process.env.TURNSTILE_SECRET_KEY;
    const before = await snapshotEverything(cell.t);
    expect((await refusalOf(submit(cell)))?.message).toMatch(/Request verification is unavailable/);
    expect(turnstileFetch).not.toHaveBeenCalled();
    expect(changedTables(before, await snapshotEverything(cell.t))).toEqual([]);
  });

  test("an unexpected action is refused and creates nothing", async () => {
    const cell = await publishedDealer();
    turnstileAnswers({ success: true, action: "some-other-form" });
    expect((await refusalOf(submit(cell)))?.message).toMatch(/Request verification failed/);
    expect(await leadsOf(cell)).toHaveLength(0);
  });

  test("the Cloudflare test action is refused by a deployment that is not a marked preview", async () => {
    const cell = await publishedDealer();
    turnstileAnswers({ success: true, action: "test" });
    expect((await refusalOf(submit(cell)))?.message).toMatch(/Request verification failed/);
    expect(await leadsOf(cell)).toHaveLength(0);
  });

  test("an empty token is refused before Cloudflare is asked", async () => {
    const cell = await publishedDealer();
    expect((await refusalOf(submit(cell, { turnstileToken: "   " })))?.message).toBe(
      "Please complete the verification challenge.",
    );
    expect((await refusalOf(submit(cell, { turnstileToken: "x".repeat(4097) })))?.message).toBe(
      "Please complete the verification challenge.",
    );
    expect(turnstileFetch).not.toHaveBeenCalled();
  });

  test("a failed challenge is refused before any rate limit is spent", async () => {
    const cell = await publishedDealer();
    turnstileAnswers({ success: false });
    await refusalOf(submit(cell));
    expect(limiter.calls).toEqual([]);
  });

  test("a good challenge reaches Cloudflare with the secret and the token and creates the lead", async () => {
    const cell = await publishedDealer();
    await submit(cell, { turnstileToken: "  token-123  " });
    expect(turnstileFetch).toHaveBeenCalledTimes(1);
    const [url, init] = turnstileFetch.mock.calls[0];
    expect(url).toBe("https://challenges.cloudflare.com/turnstile/v0/siteverify");
    expect(init?.body?.get("secret")).toBe(SECRET);
    expect(init?.body?.get("response")).toBe("token-123");
    expect(await leadsOf(cell)).toHaveLength(1);
  });
});

describe("public lead: rate limits", () => {
  const limits = [
    { name: "websiteLeadHost", key: HOST },
    { name: "websiteLeadOrg", key: "ORG" },
    { name: "websiteLeadContact", key: "lina@example.com" },
  ] as const;

  async function limitedLeadIsRefused(limit: (typeof limits)[number]) {
    const cell = await publishedDealer();
    limiter.limited.add(limit.name);
    const refusal = await refusalOf(submit(cell));
    expect(refusal?.message).toBe(TOO_MANY);
    expect(await leadsOf(cell)).toHaveLength(0);
    const events = await abuseEventsOf(cell);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ reason: "rate_limited", host: HOST, formType: "contact", detail: TOO_MANY });
    const expectedKey = limit.key === "ORG" ? cell.orgId : limit.key;
    expect(limiter.calls).toContainEqual({ name: limit.name, key: expectedKey });
    expect(await cell.t.run((ctx) => ctx.db.query("customers").collect())).toHaveLength(0);
  }

  test("websiteLeadHost limited: the lead is refused, a rate_limited event is recorded and no lead is created", () =>
    limitedLeadIsRefused(limits[0]));
  test("websiteLeadOrg limited: the lead is refused, a rate_limited event is recorded and no lead is created", () =>
    limitedLeadIsRefused(limits[1]));
  test("websiteLeadContact limited: the lead is refused, a rate_limited event is recorded and no lead is created", () =>
    limitedLeadIsRefused(limits[2]));

  test("websiteLeadFingerprint limited on the browser fingerprint: the action refuses before the mutation runs", async () => {
    const cell = await publishedDealer();
    limiter.limited.add("websiteLeadFingerprint:visitor-1");
    expect((await refusalOf(submit(cell)))?.message).toBe(TOO_MANY);
    expect(await leadsOf(cell)).toHaveLength(0);
    // Raised in the action, so nothing was recorded: the monitoring table stays empty.
    expect(await abuseEventsOf(cell)).toHaveLength(0);
    expect(limiter.calls).toEqual([{ name: "websiteLeadFingerprint", key: "visitor-1" }]);
  });

  test("websiteLeadFingerprint limited on the client IP hash: refused, rate_limited event recorded, no lead", async () => {
    const cell = await publishedDealer();
    limiter.limited.add("websiteLeadFingerprint:ip-hash-1");
    expect((await refusalOf(submit(cell, { clientIpHash: "ip-hash-1" })))?.message).toBe(TOO_MANY);
    expect(await leadsOf(cell)).toHaveLength(0);
    const events = await abuseEventsOf(cell);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ reason: "rate_limited", clientIpHash: "ip-hash-1" });
  });

  test("the intake mutation hands the refusal back instead of throwing, so the abuse record commits", async () => {
    const cell = await publishedDealer();
    limiter.limited.add("websiteLeadContact");
    const outcome = await cell.t.mutation(internal.websites.createPublicLead, {
      ...lead,
      email: "lina@example.com",
    });
    expect(outcome).toEqual({ success: false, message: TOO_MANY });
    expect((await abuseEventsOf(cell)).map((event) => event.reason)).toEqual(["rate_limited"]);
  });

  test("an accepted lead spends every limit once, on the right key, in order", async () => {
    const cell = await publishedDealer();
    await submit(cell, { clientIpHash: "ip-hash-1" });
    expect(limiter.calls).toEqual([
      { name: "websiteLeadFingerprint", key: "visitor-1" },
      { name: "websiteLeadHost", key: HOST },
      { name: "websiteLeadOrg", key: cell.orgId },
      { name: "websiteLeadContact", key: "lina@example.com" },
      { name: "websiteLeadFingerprint", key: "ip-hash-1" },
    ]);
    expect(await leadsOf(cell)).toHaveLength(1);
  });

  test("a limit named for another key does not refuse this lead", async () => {
    const cell = await publishedDealer();
    limiter.limited.add("websiteLeadContact:someone-else@example.com");
    await submit(cell);
    expect(await leadsOf(cell)).toHaveLength(1);
    expect(await abuseEventsOf(cell)).toHaveLength(0);
  });
});

describe("public lead: duplicate window", () => {
  // After every seeded row, so the first lead gets exactly this millisecond as its _creationTime
  // (convex-test adds fractions to a row created in the same or an earlier millisecond).
  const T0 = Date.UTC(2027, 0, 15, 9, 0, 0);

  async function firstLeadAt(cell: DoorCell, extra: Record<string, unknown> = {}) {
    // The customer already exists, so the lead is the only row written at T0 and keeps T0 exactly.
    await cell.t.run((ctx) =>
      ctx.db.insert("customers", { orgId: cell.orgId, firstName: "Lina", lastName: "Saleh", email: "lina@example.com" }),
    );
    vi.setSystemTime(T0);
    return await submit(cell, extra);
  }

  test("the same lead inside the window is suppressed and points at the open lead", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const cell = await publishedDealer();
    const first = await firstLeadAt(cell);
    vi.setSystemTime(T0 + 60 * 60 * 1000);
    const second = await submit(cell);
    expect(second).toEqual({ success: true, leadId: first.leadId, duplicate: true });
    expect(await leadsOf(cell)).toHaveLength(1);
    expect((await abuseEventsOf(cell)).map((event) => event.reason)).toEqual(["duplicate_suppressed"]);
  });

  test("the same lead exactly one window later is still suppressed", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const cell = await publishedDealer();
    const first = await firstLeadAt(cell);
    const created = (await leadsOf(cell))[0]._creationTime;
    expect(created).toBe(T0);
    vi.setSystemTime(created + WINDOW_MS);
    const second = await submit(cell);
    expect(second).toMatchObject({ leadId: first.leadId, duplicate: true });
    expect(await leadsOf(cell)).toHaveLength(1);
  });

  test("the same lead one millisecond past the window is accepted as a new lead for the same customer", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const cell = await publishedDealer();
    const first = await firstLeadAt(cell);
    const created = (await leadsOf(cell))[0]._creationTime;
    expect(created).toBe(T0);
    vi.setSystemTime(created + WINDOW_MS + 1);
    const second = await submit(cell);
    expect(second.success).toBe(true);
    expect(second).not.toHaveProperty("duplicate");
    expect(second.leadId).not.toBe(first.leadId);
    const leads = await leadsOf(cell);
    expect(leads).toHaveLength(2);
    expect(new Set(leads.map((row) => row.customerId)).size).toBe(1);
    expect(await abuseEventsOf(cell)).toHaveLength(0);
  });

  test("a different form is not a duplicate", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const cell = await publishedDealer();
    await firstLeadAt(cell);
    vi.setSystemTime(T0 + 60 * 60 * 1000);
    await submit(cell, { formType: "vehicle_inquiry" });
    expect((await leadsOf(cell)).map((row) => row.source).sort()).toEqual([
      "Dealer website: contact",
      "Dealer website: vehicle_inquiry",
    ]);
  });

  test("a closed lead is not a duplicate", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const cell = await publishedDealer();
    await firstLeadAt(cell);
    const [open] = await leadsOf(cell);
    await cell.t.run((ctx) => ctx.db.patch(open._id, { stage: "LOST" }));
    vi.setSystemTime(T0 + 60 * 60 * 1000);
    await submit(cell);
    expect(await leadsOf(cell)).toHaveLength(2);
  });
});

describe("public lead: plan gate and site state", () => {
  const withoutBuilder = (Object.keys(PLANS) as Array<keyof typeof PLANS>).filter(
    (id) => !PLANS[id].gates.websiteBuilder,
  );

  for (const plan of withoutBuilder) {
    test(`a site on the ${plan} plan refuses the lead as not found and writes nothing`, async () => {
      const cell = await publishedDealer();
      await cell.t.run(async (ctx) => {
        const subscription = await ctx.db
          .query("subscriptions")
          .withIndex("by_org", (q) => q.eq("orgId", cell.orgId))
          .unique();
        await ctx.db.patch(subscription!._id, { plan });
      });
      const before = await snapshotEverything(cell.t);
      expect((await refusalOf(submit(cell)))?.message).toBe("Website not found.");
      expect(changedTables(before, await snapshotEverything(cell.t))).toEqual([]);
      expect(await cell.t.query(api.websites.resolveDomain, { host: HOST })).toBeNull();
    });
  }

  test("a site with no subscription refuses the lead as not found and resolves to nothing", async () => {
    const cell = await publishedDealer();
    await cell.t.run(async (ctx) => {
      const subscription = await ctx.db
        .query("subscriptions")
        .withIndex("by_org", (q) => q.eq("orgId", cell.orgId))
        .unique();
      await ctx.db.delete(subscription!._id);
    });
    const before = await snapshotEverything(cell.t);
    expect((await refusalOf(submit(cell)))?.message).toBe("Website not found.");
    expect(changedTables(before, await snapshotEverything(cell.t))).toEqual([]);
    expect(await cell.t.query(api.websites.resolveDomain, { host: HOST })).toBeNull();
  });

  test("on the enterprise plan the same lead is accepted and the site resolves", async () => {
    const cell = await publishedDealer();
    expect(await cell.t.query(api.websites.resolveDomain, { host: HOST })).not.toBeNull();
    await submit(cell);
    expect(await leadsOf(cell)).toHaveLength(1);
  });

  test("an unpublished site refuses the lead and writes nothing", async () => {
    const cell = await publishedDealer();
    await cell.asSeedOwner.mutation(api.websites.unpublish, { orgId: cell.orgId });
    const before = await snapshotEverything(cell.t);
    expect((await refusalOf(submit(cell)))?.message).toBe("Website is not active.");
    expect(changedTables(before, await snapshotEverything(cell.t))).toEqual([]);
  });

  test("a vehicle that belongs to another dealership is refused and nothing is written", async () => {
    const cell = await publishedDealer();
    const rivalVehicleId = await cell.t.run((ctx) =>
      ctx.db.insert("vehicles", {
        orgId: cell.rivalOrgId,
        vin: "RIVALVIN1",
        make: "Kia",
        model: "Rio",
        year: 2022,
        mileage: 10,
        color: "Red",
        fuelType: "Gasoline",
        transmission: "Automatic",
        sellingPrice: 9000,
        status: "AVAILABLE",
      }),
    );
    const before = await snapshotEverything(cell.t);
    expect((await refusalOf(submit(cell, { vehicleId: rivalVehicleId as Id<"vehicles"> })))?.message).toBe(
      "Vehicle not found.",
    );
    expect(changedTables(before, await snapshotEverything(cell.t))).toEqual([]);
  });

  test("a deleted vehicle of this dealership is refused and nothing is written", async () => {
    const cell = await publishedDealer();
    const deletedVehicleId = await cell.t.run((ctx) =>
      ctx.db.insert("vehicles", {
        orgId: cell.orgId,
        vin: "OWNVIN0001",
        make: "Kia",
        model: "Rio",
        year: 2022,
        mileage: 10,
        color: "Red",
        fuelType: "Gasoline",
        transmission: "Automatic",
        sellingPrice: 9000,
        status: "AVAILABLE",
        isDeleted: true,
      }),
    );
    const before = await snapshotEverything(cell.t);
    expect((await refusalOf(submit(cell, { vehicleId: deletedVehicleId as Id<"vehicles"> })))?.message).toBe(
      "Vehicle not found.",
    );
    expect(changedTables(before, await snapshotEverything(cell.t))).toEqual([]);
  });
});

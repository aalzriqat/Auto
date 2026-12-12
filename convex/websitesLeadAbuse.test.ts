import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import { PLANS } from "./utils/subscriptionFeatures";
import { TURNSTILE_ALWAYS_PASS_TEST_SECRET } from "./websites";
import {
  HOST,
  answerTurnstile,
  expectRefusedNothingWritten,
  insertVehicle,
  publishedDealer,
  refusalOf,
  setPlan,
  submitLead,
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
const SECRET = "test_turnstile_secret_123456";
const ORIGINAL_SECRET = process.env.TURNSTILE_SECRET_KEY;
const ORIGINAL_DEPLOYMENT_CLASS = process.env.AUTOFLOW_DEPLOYMENT_CLASS;
const WINDOW_MS = 24 * 60 * 60 * 1000;
const TOO_MANY = "Too many submissions. Please try again later.";
const VERIFICATION_FAILED = /Request verification failed/;

const turnstileFetch = vi.fn<(url: string, init?: { body?: URLSearchParams }) => Promise<Response>>();

beforeEach(() => {
  limiter.limited.clear();
  limiter.calls.length = 0;
  process.env.TURNSTILE_SECRET_KEY = SECRET;
  delete process.env.AUTOFLOW_DEPLOYMENT_CLASS;
  turnstileFetch.mockReset();
  answerTurnstile(turnstileFetch, { success: true, action: "turnstile-spin-v1" });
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

const dealer = () => publishedDealer(MODULES);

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
    const cell = await dealer();
    answerTurnstile(turnstileFetch, { success: false, "error-codes": ["invalid-input-response"] });
    await expectRefusedNothingWritten(cell, () => submitLead(cell), "rejected challenge", VERIFICATION_FAILED);
    expect(turnstileFetch).toHaveBeenCalledTimes(1);
  });

  for (const [what, body] of [
    ["an answer with no success field", {}],
    ['success given as the string "true"', { success: "true" }],
    ["success given as 1", { success: 1 }],
  ] as const) {
    test(`${what} is refused and creates nothing`, async () => {
      const cell = await dealer();
      answerTurnstile(turnstileFetch, body);
      await expectRefusedNothingWritten(cell, () => submitLead(cell), what, VERIFICATION_FAILED);
    });
  }

  test("a failed siteverify request (HTTP 500) is refused and creates nothing", async () => {
    const cell = await dealer();
    answerTurnstile(turnstileFetch, { success: true }, { status: 500 });
    await expectRefusedNothingWritten(cell, () => submitLead(cell), "HTTP 500", VERIFICATION_FAILED);
  });

  test("a missing secret is refused as unavailable, Cloudflare is never called and nothing is created", async () => {
    const cell = await dealer();
    delete process.env.TURNSTILE_SECRET_KEY;
    await expectRefusedNothingWritten(cell, () => submitLead(cell), "missing secret", /Request verification is unavailable/);
    expect(turnstileFetch).not.toHaveBeenCalled();
  });

  test("an unexpected action is refused and creates nothing", async () => {
    const cell = await dealer();
    answerTurnstile(turnstileFetch, { success: true, action: "some-other-form" });
    await expectRefusedNothingWritten(cell, () => submitLead(cell), "unexpected action", VERIFICATION_FAILED);
  });

  test("the Cloudflare test action is refused by a deployment that is not a marked preview", async () => {
    const cell = await dealer();
    answerTurnstile(turnstileFetch, { success: true, action: "test" });
    await expectRefusedNothingWritten(cell, () => submitLead(cell), "test action", VERIFICATION_FAILED);
  });

  describe("the Cloudflare always-pass test secret", () => {
    const asPreview = (secret: string) => {
      process.env.AUTOFLOW_DEPLOYMENT_CLASS = "preview";
      process.env.TURNSTILE_SECRET_KEY = secret;
    };

    test("on a marked preview with the always-pass secret the Cloudflare test action is accepted", async () => {
      const cell = await dealer();
      asPreview(TURNSTILE_ALWAYS_PASS_TEST_SECRET);
      answerTurnstile(turnstileFetch, { success: true, action: "test" });
      await submitLead(cell);
      expect(await leadsOf(cell)).toHaveLength(1);
    });

    test("on a marked preview with the always-pass secret the production action is refused", async () => {
      const cell = await dealer();
      asPreview(TURNSTILE_ALWAYS_PASS_TEST_SECRET);
      await expectRefusedNothingWritten(cell, () => submitLead(cell), "production action on a preview", VERIFICATION_FAILED);
    });

    test("on a marked preview with a real secret the Cloudflare test action is refused", async () => {
      const cell = await dealer();
      asPreview(SECRET);
      answerTurnstile(turnstileFetch, { success: true, action: "test" });
      await expectRefusedNothingWritten(cell, () => submitLead(cell), "test action with a real secret", VERIFICATION_FAILED);
    });

    test("off a marked preview the always-pass secret does not make the Cloudflare test action acceptable", async () => {
      const cell = await dealer();
      process.env.TURNSTILE_SECRET_KEY = TURNSTILE_ALWAYS_PASS_TEST_SECRET;
      answerTurnstile(turnstileFetch, { success: true, action: "test" });
      await expectRefusedNothingWritten(cell, () => submitLead(cell), "test action off a preview", VERIFICATION_FAILED);
    });
  });

  test("an empty token is refused before Cloudflare is asked", async () => {
    const cell = await dealer();
    const message = "Please complete the verification challenge.";
    await expectRefusedNothingWritten(cell, () => submitLead(cell, { turnstileToken: "   " }), "blank token", message);
    await expectRefusedNothingWritten(cell, () => submitLead(cell, { turnstileToken: "x".repeat(4097) }), "oversize token", message);
    expect(turnstileFetch).not.toHaveBeenCalled();
  });

  test("a failed challenge is refused before any rate limit is spent", async () => {
    const cell = await dealer();
    answerTurnstile(turnstileFetch, { success: false });
    await expectRefusedNothingWritten(cell, () => submitLead(cell), "failed challenge");
    expect(limiter.calls).toEqual([]);
  });

  test("a good challenge reaches Cloudflare with the secret and the token and creates the lead", async () => {
    const cell = await dealer();
    await submitLead(cell, { turnstileToken: "  token-123  " });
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
    const cell = await dealer();
    limiter.limited.add(limit.name);
    // The refusal itself is recorded as an abuse event, so this call does write: check exactly what.
    expect((await refusalOf(submitLead(cell)))?.message, `${limit.name}: refusal`).toBe(TOO_MANY);
    expect(await leadsOf(cell)).toHaveLength(0);
    const events = await abuseEventsOf(cell);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ reason: "rate_limited", host: HOST, formType: "contact", detail: TOO_MANY });
    const expectedKey = limit.key === "ORG" ? cell.orgId : limit.key;
    expect(limiter.calls).toContainEqual({ name: limit.name, key: expectedKey });
    // Only the two rivals' seeded customers exist: the refused visitor created none.
    expect((await cell.t.run((ctx) => ctx.db.query("customers").collect())).map((row) => row._id)).toEqual([cell.rivalCustomerId, cell.newerRival.rivalCustomerId]);
  }

  test("websiteLeadHost limited: the lead is refused, a rate_limited event is recorded and no lead is created", () =>
    limitedLeadIsRefused(limits[0]));
  test("websiteLeadOrg limited: the lead is refused, a rate_limited event is recorded and no lead is created", () =>
    limitedLeadIsRefused(limits[1]));
  test("websiteLeadContact limited: the lead is refused, a rate_limited event is recorded and no lead is created", () =>
    limitedLeadIsRefused(limits[2]));

  test("websiteLeadFingerprint limited on the browser fingerprint: the action refuses before the mutation runs", async () => {
    const cell = await dealer();
    limiter.limited.add("websiteLeadFingerprint:visitor-1");
    // Raised in the action, so nothing at all was recorded: the monitoring table stays empty too.
    await expectRefusedNothingWritten(cell, () => submitLead(cell), "browser fingerprint limit", TOO_MANY);
    expect(limiter.calls).toEqual([{ name: "websiteLeadFingerprint", key: "visitor-1" }]);
  });

  test("websiteLeadFingerprint limited on the client IP hash: refused, rate_limited event recorded, no lead", async () => {
    const cell = await dealer();
    limiter.limited.add("websiteLeadFingerprint:ip-hash-1");
    expect((await refusalOf(submitLead(cell, { clientIpHash: "ip-hash-1" })))?.message).toBe(TOO_MANY);
    expect(await leadsOf(cell)).toHaveLength(0);
    const events = await abuseEventsOf(cell);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ reason: "rate_limited", clientIpHash: "ip-hash-1" });
  });

  test("the intake mutation hands the refusal back instead of throwing, so the abuse record commits", async () => {
    const cell = await dealer();
    limiter.limited.add("websiteLeadContact");
    const outcome = await cell.t.mutation(internal.websites.createPublicLead, {
      host: HOST,
      formType: "contact",
      firstName: "Lina",
      clientFingerprint: "visitor-1",
      email: "lina@example.com",
    });
    expect(outcome).toEqual({ success: false, message: TOO_MANY });
    expect((await abuseEventsOf(cell)).map((event) => event.reason)).toEqual(["rate_limited"]);
  });

  test("an accepted lead spends every limit once, on the right key, in order", async () => {
    const cell = await dealer();
    await submitLead(cell, { clientIpHash: "ip-hash-1" });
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
    const cell = await dealer();
    limiter.limited.add("websiteLeadContact:someone-else@example.com");
    await submitLead(cell);
    expect(await leadsOf(cell)).toHaveLength(1);
    expect(await abuseEventsOf(cell)).toHaveLength(0);
  });
});

describe("public lead: duplicate window", () => {
  // After every seeded row, so the first lead gets exactly this millisecond as its _creationTime
  // (convex-test adds fractions to a row created in the same or an earlier millisecond).
  const T0 = Date.UTC(2027, 0, 15, 9, 0, 0);
  const HOUR = 60 * 60 * 1000;

  async function firstLeadAt(cell: DoorCell) {
    // The customer already exists, so the lead is the only row written at T0 and keeps T0 exactly.
    await cell.t.run((ctx) =>
      ctx.db.insert("customers", { orgId: cell.orgId, firstName: "Lina", lastName: "Saleh", email: "lina@example.com" }),
    );
    vi.setSystemTime(T0);
    return await submitLead(cell);
  }

  test("the same lead inside the window is suppressed and points at the open lead", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const cell = await dealer();
    const first = await firstLeadAt(cell);
    vi.setSystemTime(T0 + HOUR);
    const second = await submitLead(cell);
    expect(second).toEqual({ success: true, leadId: first.leadId, duplicate: true });
    expect(await leadsOf(cell)).toHaveLength(1);
    expect((await abuseEventsOf(cell)).map((event) => event.reason)).toEqual(["duplicate_suppressed"]);
  });

  test("the same lead exactly one window later is still suppressed", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const cell = await dealer();
    const first = await firstLeadAt(cell);
    const created = (await leadsOf(cell))[0]._creationTime;
    expect(created).toBe(T0);
    vi.setSystemTime(created + WINDOW_MS);
    const second = await submitLead(cell);
    expect(second).toMatchObject({ leadId: first.leadId, duplicate: true });
    expect(await leadsOf(cell)).toHaveLength(1);
  });

  test("the same lead one millisecond past the window is accepted as a new lead for the same customer", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const cell = await dealer();
    const first = await firstLeadAt(cell);
    const created = (await leadsOf(cell))[0]._creationTime;
    expect(created).toBe(T0);
    vi.setSystemTime(created + WINDOW_MS + 1);
    const second = await submitLead(cell);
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
    const cell = await dealer();
    await firstLeadAt(cell);
    vi.setSystemTime(T0 + HOUR);
    await submitLead(cell, { formType: "vehicle_inquiry" });
    expect((await leadsOf(cell)).map((row) => row.source).sort()).toEqual([
      "Dealer website: contact",
      "Dealer website: vehicle_inquiry",
    ]);
  });

  test("the same lead about a different vehicle is not a duplicate", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const cell = await dealer();
    await firstLeadAt(cell);
    vi.setSystemTime(T0 + HOUR);
    const vehicleId = await insertVehicle(cell, "own");
    await submitLead(cell, { vehicleId });
    expect((await leadsOf(cell)).map((row) => row.vehicleId ?? null).sort()).toEqual([null, vehicleId].sort());
  });

  test("a closed lead is not a duplicate", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const cell = await dealer();
    await firstLeadAt(cell);
    const [open] = await leadsOf(cell);
    await cell.t.run((ctx) => ctx.db.patch(open._id, { stage: "LOST" }));
    vi.setSystemTime(T0 + HOUR);
    await submitLead(cell);
    expect(await leadsOf(cell)).toHaveLength(2);
  });

  test("a deleted lead is not a duplicate", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const cell = await dealer();
    await firstLeadAt(cell);
    const [open] = await leadsOf(cell);
    await cell.t.run((ctx) => ctx.db.patch(open._id, { isDeleted: true }));
    vi.setSystemTime(T0 + HOUR);
    await submitLead(cell);
    expect(await leadsOf(cell)).toHaveLength(2);
  });
});

describe("public lead: plan gate and site state", () => {
  const withoutBuilder = (Object.keys(PLANS) as Array<keyof typeof PLANS>).filter((id) => !PLANS[id].gates.websiteBuilder);

  for (const plan of withoutBuilder) {
    test(`a site on the ${plan} plan refuses the lead as not found and writes nothing`, async () => {
      const cell = await dealer();
      await setPlan(cell.t, cell.orgId, { kind: "plan", plan });
      await expectRefusedNothingWritten(cell, () => submitLead(cell), `${plan} plan`, "Website not found.");
      expect(await cell.t.query(api.websites.resolveDomain, { host: HOST })).toBeNull();
    });
  }

  test("a site with no subscription refuses the lead as not found and resolves to nothing", async () => {
    const cell = await dealer();
    await setPlan(cell.t, cell.orgId, { kind: "noSubscription" });
    await expectRefusedNothingWritten(cell, () => submitLead(cell), "no subscription", "Website not found.");
    expect(await cell.t.query(api.websites.resolveDomain, { host: HOST })).toBeNull();
  });

  test("on the enterprise plan the same lead is accepted and the site resolves", async () => {
    const cell = await dealer();
    expect(await cell.t.query(api.websites.resolveDomain, { host: HOST })).not.toBeNull();
    await submitLead(cell);
    expect(await leadsOf(cell)).toHaveLength(1);
  });

  test("an unpublished site refuses the lead and writes nothing", async () => {
    const cell = await dealer();
    await cell.asSeedOwner.mutation(api.websites.unpublish, { orgId: cell.orgId });
    await expectRefusedNothingWritten(cell, () => submitLead(cell), "unpublished site", "Website is not active.");
  });

  test("a vehicle that belongs to another dealership is refused and nothing is written", async () => {
    const cell = await dealer();
    const vehicleId = await insertVehicle(cell, "rival");
    await expectRefusedNothingWritten(cell, () => submitLead(cell, { vehicleId }), "rival vehicle", "Vehicle not found.");
  });

  test("a deleted vehicle of this dealership is refused and nothing is written", async () => {
    const cell = await dealer();
    const vehicleId = await insertVehicle(cell, "own", { isDeleted: true });
    await expectRefusedNothingWritten(cell, () => submitLead(cell, { vehicleId }), "deleted vehicle", "Vehicle not found.");
  });
});

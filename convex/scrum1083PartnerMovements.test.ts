// @vitest-environment node
// SCRUM-1083 (commit 4): the registered partner-movement wrapper. It is the only way past the pilot containment of profit
// distributions, and it opens nothing else: the movement (partner, type, amount, date) comes from the reviewed registry, a
// movement outside the registry or another organisation is refused, a movement cannot be recorded twice, and the DRAW
// balance check of the public door is repeated. The public profit-distribution door still refuses.
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { dbSnapshot } from "../test-utils/dbSnapshot";
import {
  DEC_2_NOON, HARNESS_MODULES, netBySystemKey, recordPartnerRef, seedCloseWorld, seedPartners, type CloseWorld,
} from "../test-utils/scrum1083Fixture";
import { api } from "./_generated/api";
import schema from "./schema";
import { SCRUM1083_PAID_AT, SCRUM1083_PARTNER_MOVEMENTS, type PartnerMovementTarget } from "./utils/scrum1083Targets";

const allow = vi.hoisted(() => ({ org: undefined as string | undefined, movements: undefined as unknown as ReadonlyArray<PartnerMovementTarget> | undefined }));
vi.mock("./utils/scrum1083Targets", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./utils/scrum1083Targets")>();
  return {
    ...actual,
    get SCRUM1083_ORG_ID() { return allow.org ?? actual.SCRUM1083_ORG_ID; },
    get SCRUM1083_PARTNER_MOVEMENTS() { return allow.movements ?? actual.SCRUM1083_PARTNER_MOVEMENTS; },
  };
});
const MODULES = { ...import.meta.glob("./**/*.*s"), ...HARNESS_MODULES };
const allTables = Object.keys(schema.tables);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(DEC_2_NOON));
});
afterEach(() => {
  vi.useRealTimers();
  allow.org = undefined;
  allow.movements = undefined;
});

/** The production registry, re-pointed at the fixture's partner rows. */
async function world(suffix: string, openingMinor?: number) {
  const w = await seedCloseWorld(MODULES, suffix);
  allow.org = w.orgId;
  const partners = await seedPartners(w, openingMinor);
  // Production ids by role: Thaer, Alaa, Haymon.
  const ids = new Map<string, string>([
    [SCRUM1083_PARTNER_MOVEMENTS[0].partnerId, String(partners.thaer)],
    [SCRUM1083_PARTNER_MOVEMENTS[1].partnerId, String(partners.alaa)],
    [SCRUM1083_PARTNER_MOVEMENTS[2].partnerId, String(partners.haymon)],
  ]);
  allow.movements = SCRUM1083_PARTNER_MOVEMENTS.map((m) => ({ ...m, partnerId: ids.get(m.partnerId)! }));
  return { w, partners };
}
const record = (w: CloseWorld, itemId: string) => w.t.mutation(recordPartnerRef, { orgId: w.orgId, itemId, actorId: w.ownerId });
const refusesWithoutWriting = async (w: CloseWorld, attempt: () => Promise<unknown>, pattern: RegExp) => {
  const snapshot = await dbSnapshot(w.t, allTables);
  await expect(attempt()).rejects.toThrow(pattern);
  expect(await dbSnapshot(w.t, allTables)).toEqual(snapshot);
};

describe("the registry", () => {
  test("is the owner-approved set: three distributions of 3,262.000 in all, then two draws of 1,500.000, all dated 30/11", () => {
    const items = SCRUM1083_PARTNER_MOVEMENTS;
    expect(items.map((m) => [m.itemId, m.type, m.amountMinor])).toEqual([
      ["M1", "PROFIT_DISTRIBUTION", 1_587_333], ["M2", "PROFIT_DISTRIBUTION", 1_587_333], ["M3", "PROFIT_DISTRIBUTION", 87_334],
      ["M4", "DRAW", 1_500_000], ["M5", "DRAW", 1_500_000],
    ]);
    expect(items.filter((m) => m.type === "PROFIT_DISTRIBUTION").reduce((sum, m) => sum + m.amountMinor, 0)).toBe(3_262_000);
    expect(items.every((m) => m.occurredAt === SCRUM1083_PAID_AT)).toBe(true);
  });
});

describe("the wrapper", () => {
  test("records the registered movements and posts Dr 3100 / Cr 3200 and Dr 3300 / Cr cash, dated 30/11, with the exact capital after", async () => {
    const { w, partners } = await world("ok");
    for (const item of ["M1", "M2", "M3", "M4", "M5"]) await record(w, item);
    const net = await netBySystemKey(w);
    expect(net.RETAINED_EARNINGS).toBe(3_262_000);
    expect(net.PARTNER_CAPITAL).toBe(-3_262_000);
    expect(net.PARTNER_DRAWINGS).toBe(3_000_000);
    expect(net.CASH_ON_HAND).toBe(-3_000_000);
    const rows = await w.t.run((ctx) => ctx.db.query("partnerEquityTransactions").collect());
    expect(rows).toHaveLength(5);
    expect(rows.every((row) => row.occurredAt === SCRUM1083_PAID_AT)).toBe(true);
    const capital = async (id: typeof partners.thaer) => {
      const own = rows.filter((row) => row.partnerId === id);
      return 27_220_900 + own.reduce((sum, row) => sum + (row.type === "DRAW" ? -row.amountMinor : row.amountMinor), 0);
    };
    expect([await capital(partners.thaer), await capital(partners.alaa)]).toEqual([27_308_233, 27_308_233]);
    expect(27_220_900 + 87_334).toBe(27_308_234);
    const journals = await w.t.run((ctx) => ctx.db.query("journalEntries").withIndex("by_org", (q) => q.eq("orgId", w.orgId)).collect());
    expect(journals.every((j) => j.status === "POSTED" && j.accountingDate === SCRUM1083_PAID_AT)).toBe(true);
  });

  test("refuses an item that is not in the registry, another organisation, and a partner of another organisation, and writes nothing", async () => {
    const { w } = await world("refuse");
    await refusesWithoutWriting(w, () => record(w, "M9"), /not part of the reviewed set/);
    await refusesWithoutWriting(w, () => record(w, ""), /not part of the reviewed set/);
    allow.org = "not-this-org";
    await refusesWithoutWriting(w, () => record(w, "M1"), /not part of the reviewed set/);
    allow.org = w.orgId;
    const foreign = await w.t.run(async (ctx) => {
      const otherOrg = await ctx.db.insert("organizations", { name: "other", createdAt: Date.now() });
      return await ctx.db.insert("partnerEquity", { orgId: otherOrg, partnerName: "Foreign", openingBalanceMinor: 27_220_900 });
    });
    allow.movements = allow.movements!.map((m) => (m.itemId === "M1" ? { ...m, partnerId: String(foreign) } : m));
    await refusesWithoutWriting(w, () => record(w, "M1"), /not part of the reviewed set/);
  });

  test("refuses a movement that was already recorded, and writes nothing", async () => {
    const { w } = await world("twice");
    await record(w, "M1");
    await refusesWithoutWriting(w, () => record(w, "M1"), /already recorded/);
  });

  test("repeats the DRAW balance check: a draw above the partner's balance is refused", async () => {
    const { w } = await world("balance", 1_000_000);
    await refusesWithoutWriting(w, () => record(w, "M4"), /exceeds this partner's equity balance/);
    // After the distribution the same draw fits (1,000.000 + 1,587.333 >= 1,500.000).
    await record(w, "M1");
    await record(w, "M4");
  });

  test("the public profit-distribution door still refuses (pilot containment untouched)", async () => {
    const { w, partners } = await world("public");
    await refusesWithoutWriting(w, () => w.asOwner.mutation(api.partnerEquity.recordEquityMovement, {
      orgId: w.orgId, partnerId: partners.thaer, type: "PROFIT_DISTRIBUTION", amountMinor: 1_000, idempotencyKey: "pd-1",
    }), /Profit distribution is not available during the pilot/);
  });
});

// @vitest-environment node
// NON-PILOT-CERTIFYING: the one-time door posts partner and payroll movements the pilot switches keep closed; it is not a pilot door and certifies nothing about them.
// SCRUM-1083: the door's E10 partner draws (Dr 3300) must leave the balance sheet balanced (SCRUM-1084 contra-sign fix); same fixture as the door suite.
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { applyRef, seedDoorWorld, type DoorWorld } from "../test-utils/scrum1083DoorFixture";
import { DEC_2_NOON, HARNESS_MODULES } from "../test-utils/scrum1083Fixture";
import { api } from "./_generated/api";
import { netByCode } from "./utils/scrum1083DoorLedger";
import type { DoorTargets } from "./utils/scrum1083DoorTargets";
import { SCRUM1083_PAID_AT, type PartnerMovementTarget } from "./utils/scrum1083Targets";

const allow = vi.hoisted(() => ({
  door: undefined as unknown, org: undefined as string | undefined, movements: undefined as unknown, increase: undefined as unknown,
}));
vi.mock("./utils/scrum1083DoorTargets", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./utils/scrum1083DoorTargets")>();
  return { ...actual, get SCRUM1083_DOOR() { return (allow.door as DoorTargets | undefined) ?? actual.SCRUM1083_DOOR; } };
});
vi.mock("./utils/scrum1083Targets", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./utils/scrum1083Targets")>();
  return {
    ...actual,
    get SCRUM1083_ORG_ID() { return allow.org ?? actual.SCRUM1083_ORG_ID; },
    get SCRUM1083_PARTNER_MOVEMENTS() { return (allow.movements as ReadonlyArray<PartnerMovementTarget> | undefined) ?? actual.SCRUM1083_PARTNER_MOVEMENTS; },
    get SCRUM1083_PAYABLE_INCREASE() { return (allow.increase as typeof actual.SCRUM1083_PAYABLE_INCREASE | undefined) ?? actual.SCRUM1083_PAYABLE_INCREASE; },
  };
});
const MODULES = { ...import.meta.glob("./**/*.*s"), ...HARNESS_MODULES };
const CONFIRM = "SCRUM-1083";

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(DEC_2_NOON));
});
afterEach(() => {
  vi.useRealTimers();
  allow.door = undefined; allow.org = undefined; allow.movements = undefined; allow.increase = undefined;
});

let counter = 0;
async function world(): Promise<DoorWorld> {
  counter += 1;
  const w = await seedDoorWorld(MODULES, `d${counter}`);
  allow.door = w.targets; allow.org = String(w.orgId); allow.movements = w.movements; allow.increase = w.increase;
  return w;
}
const apply = (w: DoorWorld, mode: "rehearse" | "apply") => w.t.mutation(applyRef, { actorId: w.ownerId, confirm: CONFIRM, mode });

describe("the balance sheet after the close", () => {
  test("E10 partner draws are posted to 3300 and the balance sheet balances at 30/11 and 1/12", async () => {
    const w = await world();
    await apply(w, "apply");
    const drawTotal = w.movements.filter((m) => m.type === "DRAW").reduce((sum, m) => sum + m.amountMinor, 0);
    expect(drawTotal).toBeGreaterThan(0);
    const net = await w.t.run(async (ctx) => Object.fromEntries(await netByCode(ctx as never, w.orgId, SCRUM1083_PAID_AT)));
    expect(net["3300"]).toBe(drawTotal);
    for (const asOfDate of [SCRUM1083_PAID_AT, w.targets.firstOfDecemberEnd]) {
      const sheet = await w.asOwner.query(api.accountingReports.balanceSheet, { orgId: w.orgId, asOfDate });
      expect(sheet.isBalanced).toBe(true);
      expect(sheet.totalsByCurrency.every((c) => c.isBalanced)).toBe(true);
    }
  }, 180_000);
});
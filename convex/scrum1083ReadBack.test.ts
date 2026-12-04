// @vitest-environment node
// NON-PILOT-CERTIFYING: the one-time door posts partner and payroll movements the pilot switches keep closed; it is not a pilot door and certifies nothing about them.
// SCRUM-1083 fix round 1: what the read-back must assert (the real balance sheet, every partner exactly, the accounts the door moves)
// and what the door must record (the direct repayment E7 in its audit row, CASH on the partner draws). Each test failed first.
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { dbSnapshot } from "../test-utils/dbSnapshot";
import { applyRef, journal, planRef, seedDoorWorld, type DoorWorld } from "../test-utils/scrum1083DoorFixture";
import { DEC_2_NOON, DEC_END, DEC_START, HARNESS_MODULES } from "../test-utils/scrum1083Fixture";
import type { Id } from "./_generated/dataModel";
import { incrementAccountSnapshot } from "./accounting/accountSnapshots";
import schema from "./schema";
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
const allTables = Object.keys(schema.tables);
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
  const w = await seedDoorWorld(MODULES, `r${counter}`);
  allow.door = w.targets; allow.org = String(w.orgId); allow.movements = w.movements; allow.increase = w.increase;
  return w;
}
const apply = (w: DoorWorld, mode: "rehearse" | "apply") => w.t.mutation(applyRef, { actorId: w.ownerId, confirm: CONFIRM, mode });
const problems = async (w: DoorWorld) => (await w.t.query(planRef, { confirm: CONFIRM })).problems;
const accountId = (w: DoorWorld, code: string) => w.t.run(async (ctx) => (await ctx.db.query("chartOfAccounts").collect()).find((a) => a.orgId === w.orgId && a.code === code)!._id);

/** The text of a refusal: the message and the detail the door attached. */
async function refusal(run: Promise<unknown>): Promise<string> {
  try { await run; } catch (error) { const e = error as { message?: string; data?: unknown }; return `${e.message ?? ""} ${JSON.stringify(e.data ?? "")}`; }
  throw new Error("the door did not refuse");
}
const refusedWithNothingWritten = async (w: DoorWorld, pattern: RegExp, mode: "rehearse" | "apply" = "apply") => {
  const before = await dbSnapshot(w.t, allTables);
  expect(await refusal(apply(w, mode))).toMatch(pattern);
  expect(await dbSnapshot(w.t, allTables)).toEqual(before);
};

describe("B1: the read-back asserts the balance sheet an accountant reads", () => {
  // Since the round-3 finding (B2) a balance in another currency is refused where the ledger is read, before the balance sheet is
  // built, so these two journals are now stopped one step earlier than they were; they remain the proof that they are stopped.
  test("a one-sided foreign-currency journal leaves the ledger sum at zero but the report unbalanced: the door refuses and writes nothing", async () => {
    const w = await world();
    // Dr 1200 100.000 JOD / Cr 2220 100.000 USD: every account sums to zero across currencies, but neither currency balances on its own.
    await journal(w, {
      number: "MULTI-CCY", date: SCRUM1083_PAID_AT - 86_400_000, periodId: w.novPeriodId, category: "SYSTEM", sourceType: "fixture", sourceId: "multi-ccy",
      lines: [{ accountId: await accountId(w, "1200"), minor: 100_000, currency: "JOD" }, { accountId: await accountId(w, "2220"), minor: -100_000, currency: "USD" }],
    });
    expect(await refusal(w.t.query(planRef, { confirm: CONFIRM }))).toMatch(/organisation currency JOD/);
    await refusedWithNothingWritten(w, /organisation currency JOD/);
    await refusedWithNothingWritten(w, /organisation currency JOD/, "rehearse");
  }, 180_000);

  test("the same one-sided journal dated 1/12 in December leaves 30/11 balanced but the 1/12 report unbalanced: the door refuses and writes nothing", async () => {
    const w = await world();
    await journal(w, {
      number: "MULTI-CCY-DEC", date: DEC_START + 36_000_000, periodId: w.decPeriodId, category: "SYSTEM", sourceType: "fixture", sourceId: "multi-ccy-dec",
      lines: [{ accountId: await accountId(w, "1200"), minor: 100_000, currency: "JOD" }, { accountId: await accountId(w, "2220"), minor: -100_000, currency: "USD" }],
    });
    await refusedWithNothingWritten(w, /organisation currency JOD/);
    await refusedWithNothingWritten(w, /organisation currency JOD/, "rehearse");
  }, 180_000);
});

describe("B2: books held in more than one currency are never added together (IAS 21)", () => {
  // Two balanced journals of 100.000: JOD Dr 1100 / Cr 4100 and USD Dr 4100 / Cr 1100. Every per-code net is unchanged, yet the JOD books moved.
  const crossCurrencyPair = async (w: DoorWorld, date: number, periodId: Id<"accountingPeriods">, tag: string) => {
    const cash = await accountId(w, "1100");
    const sales = await accountId(w, "4100");
    await journal(w, { number: `JOD-${tag}`, date, periodId, category: "SYSTEM", sourceType: "fixture", sourceId: `jod-${tag}`, lines: [{ accountId: cash, minor: 100_000, currency: "JOD" }, { accountId: sales, minor: -100_000, currency: "JOD" }] });
    await journal(w, { number: `USD-${tag}`, date, periodId, category: "SYSTEM", sourceType: "fixture", sourceId: `usd-${tag}`, lines: [{ accountId: sales, minor: 100_000, currency: "USD" }, { accountId: cash, minor: -100_000, currency: "USD" }] });
  };

  test("a balanced USD journal that cancels a JOD one in the per-code sum is refused, in the plan and in both modes, and nothing is written", async () => {
    const w = await world();
    await crossCurrencyPair(w, SCRUM1083_PAID_AT - 86_400_000, w.novPeriodId, "NOV");
    expect(await refusal(w.t.query(planRef, { confirm: CONFIRM }))).toMatch(/organisation currency JOD/);
    await refusedWithNothingWritten(w, /organisation currency JOD/);
    await refusedWithNothingWritten(w, /organisation currency JOD/, "rehearse");
  }, 180_000);

  test("the same pair dated in December is refused too (the 1/12 read is a ledger read as well)", async () => {
    const w = await world();
    await crossCurrencyPair(w, DEC_START + 36_000_000, w.decPeriodId, "DEC");
    await refusedWithNothingWritten(w, /organisation currency JOD/);
    await refusedWithNothingWritten(w, /organisation currency JOD/, "rehearse");
  }, 180_000);
});

describe("B-1: the read-back refuses a balance sheet that does not balance, in the organisation currency", () => {
  // Dr 1200 100.000 JOD with no credit, on an account the baseline does not pin: every per-code pin, the P&L and cash stay untouched, so
  // the plan is clean and only the balance-sheet check of the read-back can stop it.
  test("a one-sided JOD journal in November is refused by the 30/11 balance-sheet check, in both modes, and nothing is written", async () => {
    const w = await world();
    await journal(w, {
      number: "ONE-SIDED-NOV", date: SCRUM1083_PAID_AT - 86_400_000, periodId: w.novPeriodId, category: "SYSTEM", sourceType: "fixture", sourceId: "one-sided-nov",
      lines: [{ accountId: await accountId(w, "1200"), minor: 100_000, currency: "JOD" }],
    });
    expect(await problems(w)).toEqual([]);
    await refusedWithNothingWritten(w, /the balance sheet at 30\/11 does not balance/);
    await refusedWithNothingWritten(w, /the balance sheet at 30\/11 does not balance/, "rehearse");
  }, 180_000);

  test("the same one-sided JOD journal dated 1/12 is refused by the 1/12 balance-sheet check, in both modes, and nothing is written", async () => {
    const w = await world();
    await journal(w, {
      number: "ONE-SIDED-DEC", date: DEC_START + 36_000_000, periodId: w.decPeriodId, category: "SYSTEM", sourceType: "fixture", sourceId: "one-sided-dec",
      lines: [{ accountId: await accountId(w, "1200"), minor: 100_000, currency: "JOD" }],
    });
    await refusedWithNothingWritten(w, /the balance sheet at 1\/12 does not balance/);
    await refusedWithNothingWritten(w, /the balance sheet at 1\/12 does not balance/, "rehearse");
  }, 180_000);
});

describe("H-1: every entry lands in the pinned period, never in another period that also covers the date", () => {
  // The posting engine files an entry into the FIRST period by start date that covers the date (postingPeriod.findFirstPeriodStartingBy).
  // accountingPeriods.create refuses overlap, but a direct insert does not, so the door checks the resolution itself.
  const rogue = (w: DoorWorld, startDate: number, endDate: number) => w.t.run((ctx) => ctx.db.insert("accountingPeriods", {
    orgId: w.orgId, startDate, endDate, fiscalYear: 2026, periodNumber: 9, status: "OPEN", createdAt: 2,
  }));

  test("an earlier-starting OPEN period that also covers 30/11 is refused before any write, in the plan and in both modes", async () => {
    const w = await world();
    await rogue(w, Date.UTC(2026, 8, 1), DEC_END);
    expect((await problems(w)).join(" ")).toMatch(/resolves to .* not the pinned/);
    await refusedWithNothingWritten(w, /resolves to .* not the pinned/);
    await refusedWithNothingWritten(w, /resolves to .* not the pinned/, "rehearse");
  }, 180_000);

  test("an earlier-starting OPEN period that covers only 1/12 (it starts on the last millisecond of November) is refused before any write", async () => {
    const w = await world();
    await rogue(w, SCRUM1083_PAID_AT, DEC_END);
    expect((await problems(w)).join(" ")).toMatch(/resolves to .* not the pinned/);
    await refusedWithNothingWritten(w, /resolves to .* not the pinned/);
    await refusedWithNothingWritten(w, /resolves to .* not the pinned/, "rehearse");
  }, 180_000);
});

describe("R1: the direct advance repayment (E7) is checked and audited like every other entry", () => {
  test("the posted repayment is in the result entries (date, period and journal checked) and in the audit row", async () => {
    const w = await world();
    const result = await apply(w, "apply") as { entries: Array<{ key: string; journalNumber: string }> };
    const keys = result.entries.map((e) => e.key);
    expect(keys.filter((k) => k.startsWith("employee_advance_recovered_"))).toHaveLength(1);
    expect(result.entries.find((e) => e.key.startsWith("employee_advance_recovered_"))?.journalNumber).not.toBe("?");
    const audit = await w.t.run(async (ctx) => (await ctx.db.query("adminAuditLog").collect()).find((row) => row.action === "SCRUM1083_NOVEMBER_CLOSE"));
    expect(audit).toBeDefined();
    const logged = (audit?.after as { entries: Array<{ key: string }> }).entries.map((e) => e.key);
    expect(logged.filter((k) => k.startsWith("employee_advance_recovered_"))).toHaveLength(1);
  }, 180_000);
});

describe("R2: every partner closes at its exact pinned balance", () => {
  test("the three balances are 27,308.234 (Haymon), 27,308.233 (Thaer) and 27,308.233 (Alaa) in the result", async () => {
    const w = await world();
    const result = await apply(w, "apply") as { readBack: { partnerBalances: Record<string, number> } };
    const byProduction = (id: string) => result.readBack.partnerBalances[w.ids.get(id) as string];
    expect(byProduction("yd7bpxakcq7t0tg7ggpxb3asvh8hsfj1")).toBe(27_308_234);
    expect(byProduction("yd7cbbpy5jpa684r4603egc02d8hsqpx")).toBe(27_308_233);
    expect(byProduction("yd76w47b1m1d8hm0v770y66rb58hsfvc")).toBe(27_308_233);
  }, 180_000);

  test("a registry that moves the same total to the other partners leaves the ledger identical but is refused on the partner balances", async () => {
    const w = await world();
    // 1,587.334 to Thaer and 87.333 to Haymon: 3,262.000 in total, so 3100/3200 and every ledger pin are unchanged.
    allow.movements = w.movements.map((m) => (m.itemId === "M1" ? { ...m, amountMinor: 1_587_334 } : m.itemId === "M3" ? { ...m, amountMinor: 87_333 } : m));
    await refusedWithNothingWritten(w, /closes at/);
  }, 180_000);
});

describe("R3: the accounts the door moves are pinned exactly", () => {
  test("6100, 6300 and 4400 close at 865.000, 3,137.081 and -2,035.697; 6300 stands at the production sum 3,202.081 before the door", async () => {
    const w = await world();
    const pins = new Map(w.targets.closing.at30.map((p) => [p.code, p.minor]));
    expect(pins.get("6100")).toBe(865_000);
    expect(pins.get("6300")).toBe(3_137_081);
    expect(pins.get("4400")).toBe(-2_035_697);
    const baseline = new Map(w.targets.baseline.balances.map((p) => [p.code, p.minor]));
    expect(baseline.get("6300")).toBe(3_202_081); // production journalLines on 6300 up to 30/11, re-read 2026-12-04
    expect((await w.t.run(async (ctx) => Object.fromEntries(await netByCode(ctx as never, w.orgId, SCRUM1083_PAID_AT))))["6300"]).toBe(3_202_081);
    expect(await problems(w)).toEqual([]);
    expect(baseline.get("4400")).toBe(0);
  }, 120_000);

  test.each([["6300"], ["4400"]])("account %s moved before the door ran: the baseline refuses and nothing is written", async (code) => {
    const w = await world();
    const id = await accountId(w, code);
    await w.t.run(async (ctx) => { await incrementAccountSnapshot(ctx as never, { orgId: w.orgId, accountId: id as Id<"chartOfAccounts">, currency: "JOD", periodId: w.novPeriodId, debitMinor: 1, creditMinor: 0 }); });
    expect((await problems(w)).join(" ")).toContain(`${code} is`);
    await refusedWithNothingWritten(w, /SCRUM-1083/);
  }, 120_000);

  test.each([["GENERAL_EXPENSE", "6300"], ["MISCELLANEOUS_INCOME", "4400"]])("the system key %s must resolve to code %s here, or the door refuses", async (systemKey, code) => {
    const w = await world();
    const row = await w.t.run(async (ctx) => (await ctx.db.query("chartOfAccounts").collect()).find((a) => a.orgId === w.orgId && a.systemKey === systemKey)!);
    await w.t.run(async (ctx) => { await ctx.db.patch(row._id, { code: `${code}9` }); });
    expect((await problems(w)).join(" ")).toContain(`${systemKey} does not resolve to exactly one active account with code ${code}`);
    await refusedWithNothingWritten(w, /SCRUM-1083/);
  }, 120_000);
});

describe("R4: the registered draws are cash", () => {
  test("both DRAW rows carry paymentMethod CASH; the profit distributions carry none", async () => {
    const w = await world();
    await apply(w, "apply");
    const rows = await w.t.run(async (ctx) => await ctx.db.query("partnerEquityTransactions").collect());
    const draws = rows.filter((r) => r.type === "DRAW");
    expect(draws).toHaveLength(2);
    expect(draws.every((r) => r.paymentMethod === "CASH")).toBe(true);
    expect(rows.filter((r) => r.type === "PROFIT_DISTRIBUTION").every((r) => r.paymentMethod === undefined)).toBe(true);
  }, 180_000);
});

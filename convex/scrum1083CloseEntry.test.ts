// @vitest-environment node
// SCRUM-1083 (commit 2): the permanent close-entry event. Its rule is pure and balanced; its engine proof refuses anything
// that is not a row of the reviewed registry for the pinned organisation; its entries cannot be reversed at either
// reversal site; and the registry entries post the figures the owner approved.
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { dbSnapshot } from "../test-utils/dbSnapshot";
import {
  DEC_2_NOON, ensure1910Ref, HARNESS_MODULES, netBySystemKey, postEventRef, reverseDirectRef, reverseWorkflowRef, seedCloseWorld,
  type CloseWorld,
} from "../test-utils/scrum1083Fixture";
import { api } from "./_generated/api";
import schema from "./schema";
import type { Id } from "./_generated/dataModel";
import { ruleCloseEntry } from "./accounting/scrum1083CloseEntry";
import { SCRUM1083_CLOSE_ENTRIES } from "./utils/scrum1083CloseEntries";
import {
  closeEntryKey, parseCloseEntryPayload, SCRUM1083_CLOSE_EVENT, SCRUM1083_CLOSE_SOURCE, SCRUM1083_CLOSE_VERSION,
  type CloseEntryPayload,
} from "./utils/scrum1083CloseEntryPayload";
import { CLOSE_DIFFERENCE_OPEN_WARNING, CLOSE_DIFFERENCE_UNAVAILABLE_WARNING } from "./utils/closeWarnings";
import { SCRUM1083_DECEMBER_DATE, SCRUM1083_PAID_AT } from "./utils/scrum1083Targets";

const allow = vi.hoisted(() => ({ org: undefined as string | undefined, snapshotsUnavailable: false }));
vi.mock("./utils/scrum1083Targets", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./utils/scrum1083Targets")>();
  return { ...actual, get SCRUM1083_ORG_ID() { return allow.org ?? actual.SCRUM1083_ORG_ID; } };
});
vi.mock("./accounting/accountSnapshots", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./accounting/accountSnapshots")>();
  return {
    ...actual,
    getControlAccountBalancesAsOf: (...args: Parameters<typeof actual.getControlAccountBalancesAsOf>) =>
      allow.snapshotsUnavailable ? Promise.resolve({ status: "LIMIT_EXCEEDED", balances: [] } as never) : actual.getControlAccountBalancesAsOf(...args),
  };
});
const MODULES = { ...import.meta.glob("./**/*.*s"), ...HARNESS_MODULES };
const allTables = Object.keys(schema.tables);

async function world(suffix: string): Promise<CloseWorld> {
  const w = await seedCloseWorld(MODULES, suffix);
  allow.org = w.orgId;
  await w.t.mutation(ensure1910Ref, { orgId: w.orgId, actorId: w.ownerId });
  return w;
}
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(DEC_2_NOON));
});
afterEach(() => {
  vi.useRealTimers();
  allow.org = undefined;
  allow.snapshotsUnavailable = false;
});

const entry = (id: string): CloseEntryPayload => SCRUM1083_CLOSE_ENTRIES.find((candidate) => candidate.entryId === id)!;
const command = (w: CloseWorld, payload: CloseEntryPayload, over: Record<string, unknown> = {}) => ({
  orgId: w.orgId, eventType: SCRUM1083_CLOSE_EVENT, sourceType: SCRUM1083_CLOSE_SOURCE, sourceId: payload.entryId,
  eventVersion: SCRUM1083_CLOSE_VERSION, accountingDate: payload.accountingDate, currency: "JOD", idempotencyKey: closeEntryKey(payload.entryId),
  payload, actorId: w.ownerId, ...over,
});
const post = (w: CloseWorld, payload: CloseEntryPayload, over: Record<string, unknown> = {}) =>
  w.t.mutation(postEventRef, command(w, payload, over) as never);
const eventOf = (w: CloseWorld, entryId: string) => w.t.run(async (ctx) => (await ctx.db.query("accountingEvents")
  .withIndex("by_org_event_source_version", (q) => q.eq("orgId", w.orgId).eq("eventType", SCRUM1083_CLOSE_EVENT).eq("sourceType", SCRUM1083_CLOSE_SOURCE).eq("sourceId", entryId))
  .collect())[0] ?? null);
const refusesWithoutWriting = async (w: CloseWorld, attempt: () => Promise<unknown>, pattern: RegExp) => {
  const snapshot = await dbSnapshot(w.t, allTables);
  await expect(attempt()).rejects.toThrow(pattern);
  expect(await dbSnapshot(w.t, allTables)).toEqual(snapshot);
};

describe("the payload and the rule", () => {
  test("every registry entry is a well-formed, balanced payload and its rule posts exactly its lines", () => {
    expect(SCRUM1083_CLOSE_ENTRIES.map((e) => e.entryId)).toEqual(["E1", "E6", "E11", "E12", "E13"]);
    for (const e of SCRUM1083_CLOSE_ENTRIES) {
      expect(parseCloseEntryPayload(e)).toEqual(e);
      const { lines } = ruleCloseEntry(e);
      expect(lines.reduce((s, l) => s + l.debitMinor, 0)).toBe(lines.reduce((s, l) => s + l.creditMinor, 0));
      expect(lines).toHaveLength(e.lines.length);
    }
    expect(entry("E12").lines.map((l) => [l.account, l.side, l.amountMinor])).toEqual([
      ["CASH_ON_HAND", "DEBIT", 386474], ["UNEXPLAINED_CLOSE_DIFFERENCE", "DEBIT", 1649223], ["MISCELLANEOUS_INCOME", "CREDIT", 2035697],
    ]);
    expect(entry("E13").accountingDate).toBe(SCRUM1083_DECEMBER_DATE);
    expect(SCRUM1083_CLOSE_ENTRIES.filter((e) => e.entryId !== "E13").every((e) => e.accountingDate === SCRUM1083_PAID_AT)).toBe(true);
  });

  test("an unbalanced, one-sided, repeated-line or off-list-account payload is not a payload, and the rule refuses it", () => {
    const base = entry("E1");
    const bad: unknown[] = [
      { ...base, lines: [base.lines[0], { ...base.lines[1], amountMinor: 999 }] },
      { ...base, lines: [base.lines[0], { ...base.lines[0] }] },
      { ...base, lines: [base.lines[0], { ...base.lines[1], account: "BANK_ACCOUNT" }] },
      { ...base, lines: [base.lines[0]] },
      { ...base, extra: 1 },
    ];
    for (const value of bad) {
      expect(parseCloseEntryPayload(value)).toBeNull();
      expect(() => ruleCloseEntry(value)).toThrow(/could not be verified/);
    }
  });
});

describe("the engine proof", () => {
  test("the five registry entries post, dated and balanced, and move exactly the approved figures", async () => {
    const w = await world("post");
    for (const id of ["E1", "E6", "E11", "E12", "E13"]) await post(w, entry(id));
    const journals = await w.t.run((ctx) => ctx.db.query("journalEntries").collect());
    expect(journals).toHaveLength(5);
    expect(journals.every((j) => j.status === "POSTED" && j.category === "ADJUSTMENT")).toBe(true);
    const byDate = (id: string) => journals.filter((j) => j.accountingDate === entry(id).accountingDate).length;
    expect(byDate("E1")).toBe(4);
    expect(byDate("E13")).toBe(1);
    const periodOf = (date: number) => journals.find((j) => j.accountingDate === date)!.periodId;
    expect(periodOf(SCRUM1083_PAID_AT)).toBe(w.novPeriodId);
    expect(periodOf(SCRUM1083_DECEMBER_DATE)).toBe(w.decPeriodId);
    const net = await netBySystemKey(w);
    expect(net.COMMISSION_PAYABLE).toBe(1000);
    expect(net.COMMISSION_EXPENSE).toBe(-1000);
    expect(net.RETAINED_EARNINGS).toBe(540000);
    expect(net.CASH_ON_HAND).toBe(-540000 + 65000 + 386474 - 65000);
    expect(net.GENERAL_EXPENSE).toBe(0);
    expect(net.MISCELLANEOUS_INCOME).toBe(-2035697);
    expect(net.UNEXPLAINED_CLOSE_DIFFERENCE).toBe(1649223);
    const atPaidAt = await netBySystemKey(w, SCRUM1083_PAID_AT);
    expect(atPaidAt.GENERAL_EXPENSE).toBe(-65000);
  });

  test("a second posting of the same entry is the same event, not a second journal", async () => {
    const w = await world("replay");
    await post(w, entry("E1"));
    await post(w, entry("E1"));
    expect(await w.t.run((ctx) => ctx.db.query("journalEntries").collect())).toHaveLength(1);
  });

  test("a payload that is not a registry row is refused and writes nothing (amount, account, description, date)", async () => {
    const w = await world("registry");
    const base = entry("E1");
    const variants: CloseEntryPayload[] = [
      { ...base, lines: [{ ...base.lines[0], amountMinor: 2000 }, { ...base.lines[1], amountMinor: 2000 }] },
      { ...base, lines: [{ ...base.lines[0], account: "GENERAL_EXPENSE" }, base.lines[1]] },
      { ...base, lines: [{ ...base.lines[0], description: "something else" }, base.lines[1]] },
      { ...base, entryId: "E2" },
    ];
    for (const payload of variants) await refusesWithoutWriting(w, () => post(w, payload), /could not be verified/);
    await refusesWithoutWriting(w, () => post(w, base, { accountingDate: base.accountingDate - 86_400_000 }), /could not be verified/);
  });

  test("a wrong key, source id, version, source or currency is refused", async () => {
    const w = await world("envelope");
    const base = entry("E1");
    for (const over of [{ idempotencyKey: "scrum1083_close_entry_E6" }, { sourceId: "E6" }, { eventVersion: 2 }, { sourceType: "other" }, { currency: "USD" }]) {
      await refusesWithoutWriting(w, () => post(w, base, over), /could not be verified/);
    }
  });

  test("another organisation is refused even with a registry payload", async () => {
    const w = await world("other-org");
    allow.org = undefined;
    await refusesWithoutWriting(w, () => post(w, entry("E1")), /could not be verified/);
  });

});

describe("the entries cannot be reversed", () => {
  const NOT_REVERSIBLE = /cannot be reversed here/;
  async function posted(suffix: string) {
    const w = await world(suffix);
    await post(w, entry("E1"));
    const original = (await eventOf(w, "E1"))!;
    return { w, original };
  }
  const direct = (w: CloseWorld, id: Id<"accountingEvents">) =>
    w.t.mutation(reverseDirectRef, { orgId: w.orgId, originalEventId: id, reversalDate: DEC_2_NOON, actorId: w.ownerId, key: "rev-direct" });
  const workflow = (w: CloseWorld, reversalDate: number) =>
    w.t.mutation(reverseWorkflowRef, {
      orgId: w.orgId, sourceType: SCRUM1083_CLOSE_SOURCE, sourceId: "E1", eventType: SCRUM1083_CLOSE_EVENT, eventVersion: SCRUM1083_CLOSE_VERSION,
      reversalDate, actorId: w.ownerId, key: "rev-workflow",
    });

  test("the direct reversal door refuses and writes nothing", async () => {
    const { w, original } = await posted("rev-direct");
    await refusesWithoutWriting(w, () => direct(w, original._id), NOT_REVERSIBLE);
  });

  test("the workflow reversal door refuses in an open period and writes nothing", async () => {
    const { w } = await posted("rev-open");
    await refusesWithoutWriting(w, () => workflow(w, DEC_2_NOON), NOT_REVERSIBLE);
  });

  test("the workflow reversal door refuses where no period is open, before queueing anything", async () => {
    const { w } = await posted("rev-deferred");
    await refusesWithoutWriting(w, () => workflow(w, Date.UTC(2027, 5, 1)), NOT_REVERSIBLE);
    expect(await w.t.run((ctx) => ctx.db.query("pendingAccountingEvents").collect())).toEqual([]);
  });
});

describe("the period close warns while account 1910 is non-zero", () => {
  const checklist = (w: CloseWorld) => w.asOwner.query(api.accountingPeriods.closeChecklist, { orgId: w.orgId, periodId: w.novPeriodId });

  test("no warning before the close adjustment, the warning after it, and never the unavailable warning", async () => {
    const w = await world("warn");
    expect((await checklist(w)).warnings).not.toContain(CLOSE_DIFFERENCE_OPEN_WARNING);
    await post(w, entry("E12"));
    const after = (await checklist(w)).warnings;
    expect(after).toContain(CLOSE_DIFFERENCE_OPEN_WARNING);
    expect(after).not.toContain(CLOSE_DIFFERENCE_UNAVAILABLE_WARNING);
  });

  test("a balance that cannot be read in full warns UNAVAILABLE, never clear and never open", async () => {
    const w = await world("warn-unavailable");
    await post(w, entry("E12"));
    allow.snapshotsUnavailable = true;
    const warnings = (await checklist(w)).warnings;
    expect(warnings).toContain(CLOSE_DIFFERENCE_UNAVAILABLE_WARNING);
    expect(warnings).not.toContain(CLOSE_DIFFERENCE_OPEN_WARNING);
  });

  test("an organisation that never had account 1910 is not warned", async () => {
    const w = await seedCloseWorld(MODULES, "warn-none");
    const warnings = (await checklist(w)).warnings;
    expect(warnings).not.toContain(CLOSE_DIFFERENCE_OPEN_WARNING);
    expect(warnings).not.toContain(CLOSE_DIFFERENCE_UNAVAILABLE_WARNING);
  });

  test("the warning is fixed text the close dialog translates, and its translation exists in English and Arabic", async () => {
    const { dictionaries } = await import("../lib/i18n/dictionaries");
    for (const locale of ["en", "ar"] as const) {
      expect(dictionaries[locale].ClosePeriodWarnCloseDifferenceOpen).toBeTruthy();
      expect(dictionaries[locale].ClosePeriodWarnCloseDifferenceUnavailable).toBeTruthy();
    }
    expect(dictionaries.en.ClosePeriodWarnCloseDifferenceOpen).toBe(CLOSE_DIFFERENCE_OPEN_WARNING);
  });
});
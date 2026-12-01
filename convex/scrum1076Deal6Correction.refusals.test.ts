import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { makeFunctionReference } from "convex/server";
import { dbSnapshot } from "../test-utils/dbSnapshot";
import {
  allTables, applyDated, datedArgs, DEC_01, NOV_19, NOV_24, NOV_30, planDated, seedDeal6, type World6,
} from "../test-utils/scrum1076Fixture";
import type { Id } from "./_generated/dataModel";
import { POST_CUTOVER_APPLY_VERSION, POST_CUTOVER_EVENT, POST_CUTOVER_SOURCE } from "./utils/postCutoverCorrectionPayload";
import { applyCorrection, datedBatchConfig } from "./scrum987CancelledDealReversal";
import { describeDatedPlan } from "./utils/scrum1076Report";
import { inspectTarget } from "./utils/scrum987Inspection";
import { SCRUM987_ORG_ID } from "./utils/scrum987Targets";
import { SCRUM1076_CONFIRM, SCRUM1076_POLICY, SCRUM1076_REASON } from "./utils/scrum1076Targets";
/**
 * SCRUM-1076 (2 of 2) — every refusal leaves the database identical: period, clock, actor, pins, the engine's own
 * refusals, a stale plan (M3), and the door's confirm literal (L6).
 */
const MODULES = {
  ...import.meta.glob("./**/*.*s"),
  "./__scrum1076WrappedHarness.ts": () => import("../test-utils/scrum1076WrappedHarness"),
};
const seed = (suffix: string) => seedDeal6(MODULES, suffix);
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(NOV_24));
});
afterEach(() => {
  vi.useRealTimers();
});
type Extra = Partial<Parameters<typeof applyCorrection>[1]>;

const refused = async (w: World6, pattern: RegExp, extra: Extra = {}) => {
  const snapshot = await dbSnapshot(w.t, allTables);
  await expect(applyDated(w, extra)).rejects.toThrow(pattern);
  expect(await dbSnapshot(w.t, allTables)).toEqual(snapshot);
};
const problemsOf = (w: World6, extra: Extra = {}) => {
  const a = datedArgs(w, extra);
  return w.t.run((ctx) => describeDatedPlan(ctx, { orgId: a.orgId, targets: a.targets, dated: a.dated!, now: a.now, actorId: a.actorId }));
};
const ORIGINAL = /not all in the expected original state/;

describe("period (M5)", () => {
  test("a CLOSED November refuses", async () => {
    const w = await seed("closed");
    await w.t.run((ctx) => ctx.db.patch(w.novPeriodId, { status: "CLOSED" }));
    await refused(w, /is CLOSED/);
  });
  test("no period covering the date refuses", async () => {
    const w = await seed("none");
    await w.t.run((ctx) => ctx.db.patch(w.novPeriodId, { startDate: Date.UTC(2020, 0, 1), endDate: Date.UTC(2020, 0, 31) }));
    await refused(w, /no accounting period covers/);
  });
  test("two periods covering the date refuse", async () => {
    const w = await seed("two");
    await w.t.run((ctx) => ctx.db.insert("accountingPeriods", {
      orgId: w.orgId, fiscalYear: 2026, periodNumber: 12, startDate: Date.UTC(2026, 10, 15), endDate: Date.UTC(2026, 11, 15), status: "OPEN", createdAt: NOV_24,
    }));
    await refused(w, /more than one accounting period/);
  });
  test.each([
    ["fiscal year", { fiscalYear: 2027 }], ["period number", { periodNumber: 12 }],
    ["start", { startMs: Date.UTC(2026, 10, 1) + 1 }], ["end", { endMs: Date.UTC(2026, 10, 30, 23, 59, 59, 998) }],
  ])("a differing %s pin refuses", async (_name, change) => {
    const w = await seed(`pin${_name}`);
    await refused(w, /does not match the pinned period/, { dated: { ...w.policy, period: { ...w.policy.period, ...change } } });
  });
});

describe("clock and date", () => {
  test("outside the allowed months fails closed", async () => {
    const w = await seed("jan");
    vi.setSystemTime(new Date(Date.UTC(2027, 0, 5)));
    await refused(w, /outside the allowed months/);
  });
  test("before the accounting date refuses", async () => {
    const w = await seed("early");
    vi.setSystemTime(new Date(Date.UTC(2026, 10, 29, 12)));
    await refused(w, /before the accounting date/);
  });
  test("a reversal dated before its original refuses", async () => {
    const w = await seed("before");
    await refused(w, /before the original/, { dated: { ...w.policy, accountingDateMs: Date.UTC(2026, 10, 18) } });
  });
  test("a date outside the pinned period refuses", async () => {
    const w = await seed("outside");
    await refused(w, /not inside the pinned period/, { dated: { ...w.policy, accountingDateMs: Date.UTC(2026, 11, 2) } });
  });
  test("the apply date must be the one the originals were posted at (pin of the 19 Nov original)", async () => {
    const w = await seed("origdate");
    await refused(w, ORIGINAL, { dated: { ...w.policy, originalAccountingDateMs: NOV_19 + 86_400_000 } });
  });
});

describe("actor (M6)", () => {
  test("another owner is not the pinned owner", async () => {
    const w = await seed("other");
    await refused(w, /pinned owner/, { actorId: w.otherOwnerId });
  });
  test("the pinned owner without MANAGE_FINANCE refuses", async () => {
    const w = await seed("nofin");
    await refused(w, /MANAGE_FINANCE/, { actorId: w.noFinanceId, dated: { ...w.policy, ownerUserId: w.noFinanceId } });
  });
  test("the custodian cannot be the actor even when pinned", async () => {
    const w = await seed("cust");
    await refused(w, /custodian/, { actorId: w.custodianId, dated: { ...w.policy, ownerUserId: w.custodianId } });
  });
});

describe("pins (M7)", () => {
  const withPins = (w: World6, change: Record<string, unknown>) => [{ ...w.target, pins: { ...w.target.pins!, ...change } }];
  test.each([
    ["deal number", { dealNumber: 7 }], ["fee version", { feeVersion: 2 }], ["fee journal number", { feeJournalNumber: "JE-WRONG00000" }],
    ["issue journal number", { issueJournalNumber: "JE-WRONG00000" }],
  ])("a wrong %s refuses", async (_name, change) => {
    const w = await seed(`p${_name}`);
    await refused(w, ORIGINAL, { targets: withPins(w, change) });
    expect((await problemsOf(w, { targets: withPins(w, change) })).problems.join(" ")).toMatch(/pin/);
  });
  test("swapped event ids refuse", async () => {
    const w = await seed("swap");
    const p = w.target.pins!;
    await refused(w, ORIGINAL, { targets: withPins(w, { feeEventId: p.issueEventId, issueEventId: p.feeEventId }) });
  });
  test("a target without pins refuses a dated run", async () => {
    const w = await seed("nopins");
    await refused(w, ORIGINAL, { targets: [{ ...w.target, pins: undefined }] });
  });
  test("a wrong currency pin refuses", async () => {
    const w = await seed("cur");
    await refused(w, ORIGINAL, { dated: { ...w.policy, currency: "USD" } });
  });
  test("an original journal not dated at 19 Nov refuses", async () => {
    const w = await seed("jdate");
    await w.t.run(async (ctx) => {
      const ev = (await ctx.db.get(w.target.pins!.feeEventId as Id<"accountingEvents">))!;
      await ctx.db.patch(ev.journalEntryId!, { accountingDate: NOV_19 + 86_400_000 });
    });
    await refused(w, ORIGINAL);
  });
  test("a bank account on the cash line refuses", async () => {
    const w = await seed("bank");
    await w.t.run(async (ctx) => {
      const bankId = await ctx.db.insert("bankAccounts", {
        orgId: w.orgId, name: "B", currency: "JOD", openingBalanceMinor: 0, openingBalanceDate: NOV_19, isActive: true, isReconciliationTarget: false,
        createdBy: w.actorId, createdAt: NOV_19, updatedAt: NOV_19,
      } as never);
      const ev = (await ctx.db.get(w.target.pins!.issueEventId as Id<"accountingEvents">))!;
      const lines = await ctx.db.query("journalLines").withIndex("by_journal_entry", (q) => q.eq("journalEntryId", ev.journalEntryId!)).collect();
      const cash = lines.find((l) => l.creditMinor > 0)!;
      await ctx.db.patch(cash._id, { bankAccountId: bankId as never });
    });
    await refused(w, ORIGINAL);
  });
  test("a cashNoCostCloseout declaration refuses and the plan says so (M1)", async () => {
    const w = await seed("closeout");
    await w.t.run((ctx) => ctx.db.patch(w.target.applicationId as Id<"financeApplications">, {
      cashNoCostCloseout: { version: 1, declaredBy: w.actorId, declaredAt: NOV_24 },
    } as never));
    await refused(w, ORIGINAL);
    const report = await problemsOf(w);
    expect(report.targets[0]?.cashNoCostCloseoutPresent).toBe(true);
    expect(report.problems.join(" ")).toMatch(/cashNoCostCloseout/);
  });
});

describe("state of the rows", () => {
  test("a partially applied state (fee already voided) refuses", async () => {
    const w = await seed("partial");
    await w.t.run((ctx) => ctx.db.patch(w.target.feeId as Id<"financeDealFees">, { voidedAt: NOV_24, voidedBy: w.actorId, voidReason: "x" }));
    await refused(w, ORIGINAL);
  });
  test("a prior reversal of the issuance refuses", async () => {
    const w = await seed("prior");
    await w.t.run((ctx) => ctx.db.insert("financeDealCustodyEntries", {
      orgId: w.orgId, custodyId: w.target.custodyId as Id<"financeDealCustody">, kind: "REVERSAL", reversesEntryId: w.target.entryId as Id<"financeDealCustodyEntries">,
      amountMinor: w.target.amountMinor, occurredAt: NOV_24, recordedBy: w.actorId, recordedAt: NOV_24,
    }));
    await refused(w, ORIGINAL);
  });
  test("an organization that is not active refuses", async () => {
    const w = await seed("suspended");
    await w.t.run((ctx) => ctx.db.patch(w.orgId, { suspended: true } as never));
    await refused(w, /suspended/);
  });
  test("L1: an active correction standing on the fee event is predicted by the plan, not found by the engine", async () => {
    const w = await seed("standson");
    await w.t.run((ctx) => ctx.db.insert("accountingEvents", {
      orgId: w.orgId, eventType: POST_CUTOVER_EVENT, sourceType: POST_CUTOVER_SOURCE, sourceId: "C1", eventVersion: POST_CUTOVER_APPLY_VERSION,
      idempotencyKey: "stands-on", occurredAt: NOV_24, accountingDate: NOV_24, currency: "JOD", payload: { standsOnEventId: w.target.pins!.feeEventId },
      payloadHash: "x", status: "POSTED", createdBy: w.actorId, createdAt: NOV_24,
    } as never));
    await refused(w, ORIGINAL);
    expect((await problemsOf(w)).problems.join(" ")).toMatch(/active correction/);
  });
});

/** Mutation-run follow-ups: each pin and each applied-state date check must show in the owner-readable plan. */
describe("the plan names every pin and every date it checks", () => {
  const eventOf = (w: World6, key: "feeEventId" | "issueEventId") => w.target.pins![key] as Id<"accountingEvents">;
  const journalOf = async (w: World6, key: "feeEventId" | "issueEventId") =>
    w.t.run(async (ctx) => (await ctx.db.get(eventOf(w, key)))!.journalEntryId!);
  const text = async (w: World6) => (await problemsOf(w)).problems.join(" | ");

  test("a policy date before the period start refuses even when it is after the original", async () => {
    const w = await seed("beforestart");
    await refused(w, /not inside the pinned period/, {
      dated: { ...w.policy, originalAccountingDateMs: Date.UTC(2026, 9, 1), accountingDateMs: Date.UTC(2026, 9, 15) },
    });
  });
  test("an event in another currency is named", async () => {
    const w = await seed("evcur");
    await w.t.run((ctx) => ctx.db.patch(eventOf(w, "feeEventId"), { currency: "USD" } as never));
    expect(await text(w)).toMatch(/fee event currency is USD/);
  });
  test("an event dated other than the original is named", async () => {
    const w = await seed("evdate");
    await w.t.run((ctx) => ctx.db.patch(eventOf(w, "issueEventId"), { accountingDate: NOV_19 + 86_400_000 }));
    expect(await text(w)).toMatch(/issue event is dated/);
  });
  test("an original journal that is not POSTED is named", async () => {
    const w = await seed("jstatus");
    const journalId = await journalOf(w, "feeEventId");
    await w.t.run((ctx) => ctx.db.patch(journalId, { status: "REVERSED" } as never));
    expect(await text(w)).toMatch(/fee journal is REVERSED, expected POSTED/);
  });
  test("an original journal outside the pinned period is named", async () => {
    const w = await seed("jperiod");
    const journalId = await journalOf(w, "issueEventId");
    await w.t.run(async (ctx) => {
      const other = await ctx.db.insert("accountingPeriods", {
        orgId: w.orgId, fiscalYear: 2026, periodNumber: 10, startDate: Date.UTC(2026, 9, 1), endDate: Date.UTC(2026, 9, 31, 23, 59, 59, 999), status: "OPEN", createdAt: NOV_24,
      });
      await ctx.db.patch(journalId, { periodId: other });
    });
    expect(await text(w)).toMatch(/issue journal is not in the pinned period/);
  });
  test("a line dated other than the original, or in another currency, is named", async () => {
    const w = await seed("linedate");
    const journalId = await journalOf(w, "feeEventId");
    const [line] = await w.t.run((ctx) => ctx.db.query("journalLines").withIndex("by_journal_entry", (q) => q.eq("journalEntryId", journalId)).take(1));
    await w.t.run((ctx) => ctx.db.patch(line._id, { accountingDate: NOV_19 + 86_400_000 }));
    expect(await text(w)).toMatch(/a line of the fee journal is dated/);
    await w.t.run((ctx) => ctx.db.patch(line._id, { accountingDate: NOV_19, currency: "USD" } as never));
    expect(await text(w)).toMatch(/a line of the fee journal is in USD/);
  });
  test("a CLOSED period is named by the plan itself", async () => {
    const w = await seed("plan-closed");
    await w.t.run((ctx) => ctx.db.patch(w.novPeriodId, { status: "CLOSED" }));
    expect(await text(w)).toMatch(/is CLOSED; the correction posts only into an OPEN period/);
  });

  describe("after the correction, a moved date or version is named", () => {
    const applied = async (suffix: string) => {
      const w = await seed(suffix);
      await applyDated(w);
      expect((await problemsOf(w)).problems).toEqual([]);
      return w;
    };
    const appliedText = async (w: World6) => {
      const a = datedArgs(w);
      const r = await w.t.run((ctx) => inspectTarget(ctx, a.orgId as Id<"organizations">, a.actorId, a.targets[0], w.novPeriodId, a.reason, a.dated));
      expect(r.state).toBe("INVALID");
      return (r as { appliedProblems: string[] }).appliedProblems.join(" | ");
    };
    const reversalEvents = (w: World6) => w.t.run(async (ctx) => (await ctx.db.query("accountingEvents").collect()).filter((e) => e.eventType === "JOURNAL_REVERSAL"));
    test("fee posting version", async () => {
      const w = await applied("a-version");
      await w.t.run((ctx) => ctx.db.patch(w.target.feeId as Id<"financeDealFees">, { custodyPostingVersion: 99 } as never));
      expect(await appliedText(w)).toMatch(/fee posting version is 99/);
    });
    test("custody REVERSAL entry date", async () => {
      const w = await applied("a-entry");
      await w.t.run(async (ctx) => {
        const entries = await ctx.db.query("financeDealCustodyEntries").collect();
        const reversal = entries.find((e) => e.kind === "REVERSAL")!;
        await ctx.db.patch(reversal._id, { occurredAt: NOV_24 });
      });
      expect(await appliedText(w)).toMatch(/custody REVERSAL entry is not dated at the accounting date/);
    });
    test("reversal event, journal and line dates", async () => {
      const w = await applied("a-dates");
      const [event] = await reversalEvents(w);
      await w.t.run((ctx) => ctx.db.patch(event._id, { accountingDate: NOV_24 }));
      expect(await appliedText(w)).toMatch(/reversal event is not dated at the accounting date/);
      await w.t.run((ctx) => ctx.db.patch(event._id, { accountingDate: NOV_30 }));
      await w.t.run((ctx) => ctx.db.patch(event.journalEntryId!, { accountingDate: NOV_24 }));
      expect(await appliedText(w)).toMatch(/reversal journal is not dated at the accounting date/);
      await w.t.run((ctx) => ctx.db.patch(event.journalEntryId!, { accountingDate: NOV_30 }));
      const [line] = await w.t.run((ctx) => ctx.db.query("journalLines").withIndex("by_journal_entry", (q) => q.eq("journalEntryId", event.journalEntryId!)).take(1));
      await w.t.run((ctx) => ctx.db.patch(line._id, { accountingDate: NOV_24 }));
      expect(await appliedText(w)).toMatch(/a reversal line is not dated at the accounting date/);
    });
  });
});

describe("M3: a stale plan cannot slip past the read-back", () => {
  const forced = makeFunctionReference<"mutation", Record<string, unknown>, unknown>("__scrum1076WrappedHarness:runForced");
  test.each(["CLOSED", "NO_PERIOD"] as const)("November %s after the plan: the write path throws and nothing is kept", async (sabotage) => {
    const w = await seed(`forced${sabotage}`);
    const snapshot = await dbSnapshot(w.t, allTables);
    const a = datedArgs(w);
    await expect(w.t.mutation(forced, {
      actorId: a.actorId, orgId: a.orgId, targets: a.targets, now: a.now, expectedUtcMonth: a.expectedUtcMonth, reason: a.reason, dated: a.dated, sabotage,
    })).rejects.toThrow(/read-back failed|is CLOSED|no accounting period/);
    expect(await dbSnapshot(w.t, allTables)).toEqual(snapshot);
  });
});

describe("the door (L6) and the production pins", () => {
  test("a confirm literal that does not match the batch is refused", () => {
    expect(() => datedBatchConfig("deal6", "SCRUM-987")).toThrow(/confirm/);
    expect(() => datedBatchConfig("d21", "SCRUM-1076")).toThrow(/confirm/);
    expect(() => datedBatchConfig(undefined, "SCRUM-1076")).toThrow(/confirm/);
    expect(datedBatchConfig("deal6", SCRUM1076_CONFIRM)).toMatchObject({ dated: SCRUM1076_POLICY, reason: SCRUM1076_REASON });
    expect(datedBatchConfig("d21", "SCRUM-987").dated).toBeUndefined();
    expect(datedBatchConfig(undefined, "SCRUM-987").dated).toBeUndefined();
  });
  test("the pinned production org is the 987 one", () => {
    expect(SCRUM987_ORG_ID).toBe("pd7pw6zrrz9q9ke4sdv6xtw6tn8g8v5n");
  });
  test("the shipped policy accepts the periods exactly as production numbers them (Oct 2026 = 1, CLOSED; Nov 2026 = 2, OPEN)", async () => {
    const w = await seed("production-numbering");
    await w.t.run(async (ctx) => {
      const [oct] = await ctx.db.query("accountingPeriods").withIndex("by_org_startDate", (q) => q.eq("orgId", w.orgId).eq("startDate", Date.UTC(2026, 9, 1))).take(1);
      await ctx.db.patch(oct._id, { status: "CLOSED" });
    });
    const shipped = { ...SCRUM1076_POLICY, ownerUserId: w.actorId };
    expect(shipped.period).toEqual({ fiscalYear: 2026, periodNumber: 2, startMs: 1_793_491_200_000, endMs: 1_796_083_199_999 });
    expect((await planDated(w, { dated: shipped })).kind).toBe("READY");
    await expect(applyDated(w, { dated: shipped })).resolves.toBeDefined();
  });
  test("plan of a healthy world is READY (control for every refusal above)", async () => {
    const w = await seed("control");
    expect((await planDated(w)).kind).toBe("READY");
    expect(Date.now()).toBe(DEC_01);
    expect(NOV_30).toBeGreaterThan(NOV_19);
  });
});

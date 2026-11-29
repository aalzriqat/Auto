import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { dbSnapshot } from "../test-utils/dbSnapshot";
import {
  A_IDS, allTables, ALL_IDS, B_IDS, C_IDS, correctionEvents, journalNet, NOV_29_NOON, nz, run, seedWorld as seedWorldWith, type World,
} from "../test-utils/scrum1019Fixture";
import { bankTables, expectLedgerSound } from "../test-utils/scrum1019Invariants";
import { SYSTEM_KEYS } from "./utils/defaultChart";
import { planScrum1019Core } from "./scrum1019PostCutoverCorrection";

/**
 * SCRUM-1019 (1 of 2): the happy paths through the production builder: every item posts its pinned journal, a second apply
 * is idempotent, rehearse writes nothing, apply, undo and the ordering of B1/B2. Refusals are in the sibling file.
 */

// The doors bind the production org and registry. This file swaps them for the fixture through live getters; the
// production constant itself is pinned, unmocked, in scrum1019Registry.test.ts.
const allow = vi.hoisted(() => ({ org: undefined as string | undefined, items: undefined as unknown, owners: undefined as string[] | undefined }));
vi.mock("./utils/scrum1019Items", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./utils/scrum1019Items")>();
  return {
    ...actual,
    get SCRUM1019_ORG_ID() { return allow.org ?? actual.SCRUM1019_ORG_ID; },
    get SCRUM1019_ITEMS() { return (allow.items as typeof actual.SCRUM1019_ITEMS | undefined) ?? actual.SCRUM1019_ITEMS; },
    get SCRUM1019_OWNER_IDS() { return allow.owners ?? actual.SCRUM1019_OWNER_IDS; },
  };
});

const MODULES = {
  ...import.meta.glob("./**/*.*s"),
  "./__scrum1019WrappedHarness.ts": () => import("../test-utils/scrum1019WrappedHarness"),
};
async function seedWorld(suffix: string): Promise<World> {
  const w = await seedWorldWith(MODULES, suffix);
  allow.org = w.orgId;
  allow.items = w.registry;
  allow.owners = [w.ownerId, w.secondOwnerId, w.limitedId, w.outsiderId, w.impersonatorId];
  return w;
}
const bankSnapshot = (w: World) => dbSnapshot(w.t, bankTables);
const CASH = SYSTEM_KEYS.CASH_ON_HAND;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(NOV_29_NOON));
});
afterEach(() => {
  vi.useRealTimers();
  allow.org = undefined;
  allow.items = undefined;
  allow.owners = undefined;
});

describe("each item posts exactly its pinned journal through the engine", () => {
  test.each(ALL_IDS)("%s", async (id) => {
    const w = await seedWorld(`item-${id}`);
    const item = w.registry.find((candidate) => candidate.id === id)!;
    const bank = await bankSnapshot(w);
    const result = await run(w, "apply", id === "B2" ? ["B1", "B2"] : [id]);
    const posted = result.items.find((row) => row.itemId === id)!;
    expect(posted.alreadyApplied).toBe(false);
    await w.t.run(async (ctx) => {
      const journal = (await ctx.db.get(posted.journalEntryId as never)) as { category: string; status: string; accountingDate: number; sourceType: string; sourceId: string; periodId: string } | null;
      expect(journal).toMatchObject({
        category: "ADJUSTMENT", status: "POSTED", accountingDate: item.accountingDateMs, sourceType: "postCutoverCorrections",
        sourceId: item.original?.accountingEventId ?? id, periodId: w.novPeriodId,
      });
      const lines = await ctx.db.query("journalLines").withIndex("by_journal_entry", (q) => q.eq("journalEntryId", posted.journalEntryId as never)).collect();
      expect(lines).toHaveLength(2);
      for (const want of item.lines) {
        const account = (await ctx.db.query("chartOfAccounts").withIndex("by_org", (q) => q.eq("orgId", w.orgId)).collect()).find((a) => a.systemKey === SYSTEM_KEYS[want.account])!;
        const line = lines.find((l) => l.accountId === account._id)!;
        expect([line.debitMinor, line.creditMinor]).toEqual(want.side === "DEBIT" ? [want.amountMinor, 0] : [0, want.amountMinor]);
        expect(line.description).toBe(want.description);
        expect(line.financeCompanyId).toBe(want.financeCompanyId);
        expect(line.bankAccountId).toBeUndefined();
      }
      const event = (await ctx.db.get(posted.eventId as never)) as { eventVersion: number; idempotencyKey: string; status: string };
      expect([event.eventVersion, event.idempotencyKey, event.status]).toEqual([1, `post_cutover_correction_${id}_apply`, "POSTED"]);
      const audit = (await ctx.db.query("adminAuditLog").collect()).filter((a) => a.action === "SCRUM-1019_POST_CUTOVER_CORRECTION_APPLY");
      const mine = audit.find((a) => (a.before as { itemId: string }).itemId === id)!;
      expect(mine.before).toMatchObject({ itemId: id, originalJournalNumber: item.original?.journalNumber ?? item.forward?.journalNumber ?? null });
      expect(mine.after).toMatchObject({ journalNumber: posted.journalNumber, approval: "SCRUM-1019 owner approval" });
    });
    await expectLedgerSound(w, bank);
  });
});

describe("all fourteen together", () => {
  test("net cash +8,507,000, balances read through every path, and the plan reports each item APPLIED afterwards", async () => {
    const w = await seedWorld("all");
    const bank = await bankSnapshot(w);
    const before = await journalNet(w);
    const plan = await w.t.run((ctx) => planScrum1019Core(ctx, { now: Date.now() }));
    // B2's prerequisite B1 is READY earlier in the same plan, so B2 reads READY and the "after" carries its cash.
    expect(plan.items.map((row) => row.state)).toEqual(ALL_IDS.map(() => "READY"));
    // Plan order is registry order, not date order: B1 (14 Nov) is planned before B2 (15 Nov), and each row reports its own pinned date.
    expect(plan.items.filter((row) => row.itemId === "B1" || row.itemId === "B2").map((row) => [row.itemId, new Date(row.accountingDateMs).toISOString()])).toEqual([["B1", "2026-11-14T00:00:00.000Z"], ["B2", "2026-11-15T00:00:00.000Z"]]);
    expect(plan.balances.afterReadyItems[CASH] - plan.balances.now[CASH]).toBe(8_507_000);
    expect(plan.registryCheck).toMatchObject({ ok: true, netCashMinor: 8_507_000 });
    expect(plan.report).toHaveLength(ALL_IDS.length);
    expect(plan.balances.now[CASH]).toBe(nz(before, CASH));
    // A READY item set that excludes the dependent B2: the plan's "after" is the real after of those items.
    const result = await run(w, "apply", ALL_IDS);
    expect(result.items).toHaveLength(ALL_IDS.length);
    const after = await journalNet(w);
    expect(nz(after, CASH) - nz(before, CASH)).toBe(8_507_000);
    expect(nz(after, SYSTEM_KEYS.THIRD_PARTY_FUNDS_HELD)).toBe(-47_000);
    expect(nz(after, SYSTEM_KEYS.LOANS_FROM_INDIVIDUALS)).toBe(-2_150_000);
    expect(nz(after, SYSTEM_KEYS.SALES_CONSIDERATION_REDUCTIONS)).toBe(100_000);
    expect(nz(after, SYSTEM_KEYS.OPENING_SUSPENSE)).toBe(-6_410_000);
    await expectLedgerSound(w, bank);
    const planAfter = await w.t.run((ctx) => planScrum1019Core(ctx, { now: Date.now() }));
    expect(planAfter.items.every((row) => row.state === "APPLIED" && row.reasons.length === 0)).toBe(true);
    expect(planAfter.balances.now[CASH]).toBe(nz(after, CASH));
  });

  test("the plan's 'after' balances equal the real balances after applying the READY items", async () => {
    const w = await seedWorld("plan-after");
    const plan = await w.t.run((ctx) => planScrum1019Core(ctx, { now: Date.now() }));
    const ready = plan.items.filter((row) => row.state === "READY").map((row) => row.itemId);
    await run(w, "apply", ready);
    const real = await w.t.run((ctx) => planScrum1019Core(ctx, { now: Date.now() }));
    expect(real.balances.now).toEqual(plan.balances.afterReadyItems);
  });
});

describe("idempotency, rehearse and undo", () => {
  test("a second apply returns the same journals and writes nothing", async () => {
    const w = await seedWorld("idem");
    const first = await run(w, "apply", ["A1", "B1", "B2", "C1"]);
    const snapshot = await dbSnapshot(w.t, allTables);
    const second = await run(w, "apply", ["A1", "B1", "B2", "C1"]);
    expect(second.items.every((row) => row.alreadyApplied)).toBe(true);
    expect(second.items.map((row) => row.journalEntryId)).toEqual(first.items.map((row) => row.journalEntryId));
    expect(await dbSnapshot(w.t, allTables)).toEqual(snapshot);
    expect(await correctionEvents(w)).toHaveLength(4);
  });

  test("rehearse does every write and read-back, throws the result, and leaves a full DB snapshot identical", async () => {
    const w = await seedWorld("rehearse");
    const snapshot = await dbSnapshot(w.t, allTables);
    let thrown: unknown;
    await run(w, "apply", ALL_IDS, { mode: "rehearse" }).catch((e: unknown) => { thrown = e; });
    const data = (thrown as { data?: { code?: string; result?: { items?: unknown[] } } }).data;
    expect(data?.code).toBe("SCRUM1019_REHEARSAL_ROLLED_BACK");
    expect(data?.result?.items).toHaveLength(ALL_IDS.length);
    expect(await dbSnapshot(w.t, allTables)).toEqual(snapshot);
  });

  test("undo posts the mirror dated now, read back, leaving every account where it started; the originals' reversal is then allowed", async () => {
    const w = await seedWorld("undo");
    const bank = await bankSnapshot(w);
    const before = await journalNet(w);
    await run(w, "apply", ["A1", "A2", "B1", "B2", "B3", "C1", "C2"]);
    const undone = await run(w, "undo", ["B2", "B1", "A2", "A1", "B3", "C1", "C2"]);
    expect(undone.items).toHaveLength(7);
    const after = await journalNet(w);
    for (const key of [CASH, SYSTEM_KEYS.OPENING_SUSPENSE, SYSTEM_KEYS.THIRD_PARTY_FUNDS_HELD, SYSTEM_KEYS.LOANS_FROM_INDIVIDUALS, SYSTEM_KEYS.SALES_CONSIDERATION_REDUCTIONS]) {
      expect(nz(after, key), key).toBe(nz(before, key));
    }
    const events = await correctionEvents(w);
    expect(events.filter((e) => e.eventVersion === 2).every((e) => e.accountingDate === NOV_29_NOON && e.idempotencyKey.endsWith("_undo"))).toBe(true);
    await expectLedgerSound(w, bank);
  });

  test("apply, undo, apply again refuses and writes nothing", async () => {
    const w = await seedWorld("reapply");
    await run(w, "apply", ["A3"]);
    await run(w, "undo", ["A3"]);
    const snapshot = await dbSnapshot(w.t, allTables);
    await expect(run(w, "apply", ["A3"])).rejects.toThrow(/applied and undone/);
    expect(await dbSnapshot(w.t, allTables)).toEqual(snapshot);
  });

  test("undo of an item that was never applied refuses; undo twice refuses", async () => {
    const w = await seedWorld("undo-twice");
    await expect(run(w, "undo", ["A4"])).rejects.toThrow(/only an applied item is undone/);
    await run(w, "apply", ["A4"]);
    await run(w, "undo", ["A4"]);
    await expect(run(w, "undo", ["A4"])).rejects.toThrow(/only an applied item is undone/);
  });
});

describe("B2 stands on B1", () => {
  test("B2 before B1 (same call) refuses and writes nothing", async () => {
    const w = await seedWorld("b2-first");
    const snapshot = await dbSnapshot(w.t, allTables);
    await expect(run(w, "apply", ["B2", "B1"])).rejects.toThrow(/B1 must be applied first/);
    expect(await dbSnapshot(w.t, allTables)).toEqual(snapshot);
  });

  test("B2 alone with B1 not applied refuses; with B1 applied earlier (a separate call) it posts", async () => {
    const w = await seedWorld("b2-alone");
    await expect(run(w, "apply", ["B2"])).rejects.toThrow(/B1 must be applied first/);
    await run(w, "apply", ["B1"]);
    await expect(run(w, "apply", ["B2"])).resolves.toBeTruthy();
  });

  test("undo of B1 is refused while B2 is applied, and allowed once B2 is undone", async () => {
    const w = await seedWorld("b1-undo");
    await run(w, "apply", ["B1", "B2"]);
    await expect(run(w, "undo", ["B1"])).rejects.toThrow(/B2 is applied and stands on B1/);
    await run(w, "undo", ["B2"]);
    await expect(run(w, "undo", ["B1"])).resolves.toBeTruthy();
  });
});

describe("the accounts the correction needs", () => {
  test("an organization without 2690 / 2695 gets them (insert-if-missing) before the first B item posts", async () => {
    const w = await seedWorld("ensure");
    await w.t.run(async (ctx) => {
      const rows = await ctx.db.query("chartOfAccounts").withIndex("by_org", (q) => q.eq("orgId", w.orgId)).collect();
      for (const row of rows) if (row.systemKey === "THIRD_PARTY_FUNDS_HELD" || row.systemKey === "LOANS_FROM_INDIVIDUALS") await ctx.db.delete(row._id);
    });
    await run(w, "apply", ["B1", "B3"]);
    const codes = await w.t.run(async (ctx) => (await ctx.db.query("chartOfAccounts").withIndex("by_org", (q) => q.eq("orgId", w.orgId)).collect())
      .filter((row) => row.systemKey === "THIRD_PARTY_FUNDS_HELD" || row.systemKey === "LOANS_FROM_INDIVIDUALS").map((row) => [row.code, row.allowManualPosting]));
    expect(codes.sort()).toEqual([["2690", false], ["2695", false]]);
  });
});

test("the group constants name the right items", () => {
  expect([A_IDS.length, B_IDS.length, C_IDS.length]).toEqual([8, 4, 2]);
});

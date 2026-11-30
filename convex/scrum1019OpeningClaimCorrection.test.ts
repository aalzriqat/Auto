import { afterEach, describe, expect, test, vi } from "vitest";
import { dbSnapshot } from "../test-utils/dbSnapshot";
import {
  ALLOCATION, claimEvents, claimRow, CORRECTED, door, ledgerSoundProblems, net, NOW, OPENING_DATE, OPENING_RETAINED, plan, RECEIVABLE, receive, REDUCTION,
  RETAINED, RETAINED_KEY, rowsSum, seedClaimWorld, SUSPENSE, SUSPENSE_KEY, type ClaimWorld,
} from "../test-utils/openingClaimFixture";
import schema from "./schema";

/**
 * SCRUM-1019 opening supplier-claim correction (1 of 4): the happy paths through the production builder. A real opening entry
 * with supplier rows is posted through the real opening path; the door then corrects the pinned claim row. Refusals are in
 * `.refusals.test.ts`, the readers in `.readers.test.ts`, the engine and the pre-system ceiling in `.engine.test.ts`.
 */
const allow = vi.hoisted(() => ({ org: undefined as string | undefined, items: undefined as unknown, owners: undefined as string[] | undefined }));
vi.mock("./utils/scrum1019Items", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./utils/scrum1019Items")>();
  return {
    ...actual,
    get SCRUM1019_ORG_ID() { return allow.org ?? actual.SCRUM1019_ORG_ID; },
    get SCRUM1019_OWNER_IDS() { return allow.owners ?? actual.SCRUM1019_OWNER_IDS; },
  };
});
vi.mock("./utils/scrum1019OpeningClaimItems", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./utils/scrum1019OpeningClaimItems")>();
  return { ...actual, get SCRUM1019_OPENING_CLAIM_ITEMS() { return (allow.items as typeof actual.SCRUM1019_OPENING_CLAIM_ITEMS | undefined) ?? actual.SCRUM1019_OPENING_CLAIM_ITEMS; } };
});

const MODULES = import.meta.glob("./**/*.*s");
const tables = Object.keys(schema.tables);
async function seedWorld(label: string): Promise<ClaimWorld> {
  const w = await seedClaimWorld(MODULES, label);
  allow.org = w.orgId;
  allow.items = [w.item];
  allow.owners = [w.ownerId, w.owner2Id];
  return w;
}
afterEach(() => {
  vi.useRealTimers();
  allow.org = undefined;
  allow.items = undefined;
  allow.owners = undefined;
});

describe("apply", () => {
  test("opening claim correction apply posts the three lines and changes the row in one transaction", async () => {
    const w = await seedWorld("happy");
    const before = await net(w);
    expect(before[RECEIVABLE]).toBe(24_185_000);
    expect(before[RETAINED_KEY]).toBe(-OPENING_RETAINED);
    expect(await rowsSum(w)).toBe(24_185_000);
    const result = await door(w, "apply");
    expect(result).toMatchObject({ itemId: "OC1", direction: "apply", alreadyApplied: false, row: { amountDueMinor: CORRECTED, amountRecoveredMinor: 0, status: "OPEN" } });
    await w.t.run(async (ctx) => {
      const event = (await ctx.db.get(result.eventId as never)) as { eventType: string; sourceType: string; sourceId: string; eventVersion: number; accountingDate: number; status: string; idempotencyKey: string } | null;
      expect(event).toMatchObject({
        eventType: "OPENING_SUPPLIER_CLAIM_CORRECTED", sourceType: "openingSupplierClaimCorrections", sourceId: String(w.recoveries["oballoc-5"]),
        eventVersion: 1, accountingDate: OPENING_DATE, status: "POSTED", idempotencyKey: `opening_supplier_claim_correction_${w.recoveries["oballoc-5"]}_apply`,
      });
      const journal = (await ctx.db.get(result.journalEntryId as never)) as { category: string; status: string; accountingDate: number; periodId: string } | null;
      expect(journal).toMatchObject({ category: "ADJUSTMENT", status: "POSTED", accountingDate: OPENING_DATE, periodId: w.novemberPeriodId });
      const lines = await ctx.db.query("journalLines").withIndex("by_journal_entry", (q) => q.eq("journalEntryId", result.journalEntryId as never)).collect();
      const keyed = await Promise.all(lines.map(async (line) => ({
        key: (await ctx.db.get(line.accountId))?.systemKey, debit: line.debitMinor, credit: line.creditMinor, date: line.accountingDate,
      })));
      expect(keyed).toHaveLength(3);
      expect(keyed).toEqual(expect.arrayContaining([
        { key: RETAINED_KEY, debit: RETAINED, credit: 0, date: OPENING_DATE },
        { key: SUSPENSE_KEY, debit: 0, credit: SUSPENSE, date: OPENING_DATE },
        { key: RECEIVABLE, debit: 0, credit: REDUCTION, date: OPENING_DATE },
      ]));
    });
    const row = await claimRow(w);
    expect(row).toMatchObject({ amountDueMinor: CORRECTED, amountRecoveredMinor: 0, status: "OPEN", updatedAt: NOW });
    const after = await net(w);
    expect(after[RECEIVABLE]).toBe(23_081_000);
    expect(after[RETAINED_KEY]).toBe(-(OPENING_RETAINED - RETAINED));
    expect(after[SUSPENSE_KEY]).toBe(-SUSPENSE);
    expect(await rowsSum(w)).toBe(after[RECEIVABLE]);
    expect(result.controlAccount).toEqual({ balanceMinor: 23_081_000, rowsMinor: 23_081_000 });
    expect(await ledgerSoundProblems(w)).toEqual([]);
    const audit = await w.t.run(async (ctx) => (await ctx.db.query("adminAuditLog").collect()).filter((a) => a.action === "SCRUM-1019_OPENING_CLAIM_CORRECTION_APPLY"));
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ actorUserId: w.ownerId, orgId: w.orgId, targetTable: "accountingEvents", targetId: result.eventId });
  });

  test("opening claim correction plan reports ready, the journal and the balances before and after", async () => {
    const w = await seedWorld("plan");
    const before = await dbSnapshot(w.t, tables);
    const report = await plan(w);
    expect(report.items).toEqual([expect.objectContaining({ itemId: "OC1", state: "READY", reasons: [], row: { amountDueMinor: ALLOCATION, amountRecoveredMinor: 0, status: "OPEN" } })]);
    expect(report.registryProblems).toEqual([]);
    expect(report.balances.now[RECEIVABLE]).toBe(24_185_000);
    expect(report.balances.afterReadyItems).toMatchObject({ [RECEIVABLE]: 23_081_000, [RETAINED_KEY]: -(OPENING_RETAINED - RETAINED), [SUSPENSE_KEY]: -SUSPENSE });
    expect(await dbSnapshot(w.t, tables)).toEqual(before);
    await door(w, "apply");
    expect((await plan(w)).items[0]).toMatchObject({ state: "APPLIED", reasons: [] });
  });

  test("opening claim correction second apply returns the same journal with no engine call and no row write", async () => {
    const w = await seedWorld("again");
    const first = await door(w, "apply");
    const before = await dbSnapshot(w.t, tables);
    const second = await door(w, "apply");
    expect(second).toMatchObject({ alreadyApplied: true, eventId: first.eventId, journalEntryId: first.journalEntryId, journalNumber: first.journalNumber });
    expect(await dbSnapshot(w.t, tables)).toEqual(before);
    expect(await claimEvents(w)).toHaveLength(1);
  });

  test("opening claim correction rehearse rolls back every write", async () => {
    const w = await seedWorld("rehearse");
    const before = await dbSnapshot(w.t, tables);
    await expect(door(w, "apply", { mode: "rehearse" })).rejects.toMatchObject({
      data: { code: "SCRUM1019_OC1_REHEARSAL_ROLLED_BACK", result: { itemId: "OC1", direction: "apply", alreadyApplied: false, row: { amountDueMinor: CORRECTED } } },
    });
    expect(await dbSnapshot(w.t, tables)).toEqual(before);
    expect((await claimRow(w))?.amountDueMinor).toBe(ALLOCATION);
    expect(await claimEvents(w)).toHaveLength(0);
  });

  test("opening claim correction apply after a receipt of 500 keeps the receipt and recomputes the status", async () => {
    const w = await seedWorld("partial");
    await receive(w, 500_000, "oc-r500");
    const result = await door(w, "apply");
    expect(result.row).toEqual({ amountDueMinor: CORRECTED, amountRecoveredMinor: 500_000, status: "PARTIALLY_RECOVERED" });
    const after = await net(w);
    expect(after[RECEIVABLE]).toBe(24_185_000 - 500_000 - REDUCTION);
    expect(await rowsSum(w)).toBe(after[RECEIVABLE]);
    expect(await ledgerSoundProblems(w)).toEqual([]);
  });
});

describe("undo", () => {
  test("opening claim correction undo restores the row and the ledger", async () => {
    const w = await seedWorld("undo");
    const original = await net(w);
    await door(w, "apply");
    const undone = await door(w, "undo");
    expect(undone).toMatchObject({ direction: "undo", alreadyApplied: false, row: { amountDueMinor: ALLOCATION, amountRecoveredMinor: 0, status: "OPEN" } });
    expect(await net(w)).toEqual({ ...original, [SUSPENSE_KEY]: 0 });
    expect((await claimRow(w))?.amountDueMinor).toBe(ALLOCATION);
    expect(await rowsSum(w)).toBe(24_185_000);
    expect((await claimEvents(w)).map((e) => [e.eventVersion, e.status])).toEqual([[1, "POSTED"], [2, "POSTED"]]);
    await w.t.run(async (ctx) => {
      const lines = await ctx.db.query("journalLines").withIndex("by_journal_entry", (q) => q.eq("journalEntryId", undone.journalEntryId as never)).collect();
      const keyed = await Promise.all(lines.map(async (line) => ({ key: (await ctx.db.get(line.accountId))?.systemKey, debit: line.debitMinor, credit: line.creditMinor, date: line.accountingDate })));
      expect(keyed).toEqual(expect.arrayContaining([
        { key: RETAINED_KEY, debit: 0, credit: RETAINED, date: OPENING_DATE },
        { key: SUSPENSE_KEY, debit: SUSPENSE, credit: 0, date: OPENING_DATE },
        { key: RECEIVABLE, debit: REDUCTION, credit: 0, date: OPENING_DATE },
      ]));
      expect(keyed).toHaveLength(3);
    });
    expect(await ledgerSoundProblems(w)).toEqual([]);
  });

  test("opening claim correction undo after a partial receipt restores the due amount and recomputes the status", async () => {
    const w = await seedWorld("undo-partial");
    await door(w, "apply");
    await receive(w, 700_000, "oc-r700");
    const undone = await door(w, "undo");
    expect(undone.row).toEqual({ amountDueMinor: ALLOCATION, amountRecoveredMinor: 700_000, status: "PARTIALLY_RECOVERED" });
    const after = await net(w);
    expect(after[RECEIVABLE]).toBe(24_185_000 - 700_000);
    expect(await rowsSum(w)).toBe(after[RECEIVABLE]);
    expect(await ledgerSoundProblems(w)).toEqual([]);
  });

  test("opening claim correction apply then undo then apply is refused and writes nothing", async () => {
    const w = await seedWorld("again-after-undo");
    await door(w, "apply");
    await door(w, "undo");
    const before = await dbSnapshot(w.t, tables);
    await expect(door(w, "apply")).rejects.toThrow(/not applied again/);
    expect(await dbSnapshot(w.t, tables)).toEqual(before);
  });

  test("opening claim correction rehearse of an undo rolls back and leaves the correction applied", async () => {
    const w = await seedWorld("undo-rehearse");
    await door(w, "apply");
    const before = await dbSnapshot(w.t, tables);
    await expect(door(w, "undo", { mode: "rehearse" })).rejects.toMatchObject({ data: { code: "SCRUM1019_OC1_REHEARSAL_ROLLED_BACK", result: { direction: "undo" } } });
    expect(await dbSnapshot(w.t, tables)).toEqual(before);
    expect((await plan(w)).items[0]).toMatchObject({ state: "APPLIED" });
  });
});

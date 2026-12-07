import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { ConvexError } from "convex/values";
import { dbSnapshot } from "../test-utils/dbSnapshot";
import {
  AMOUNT_MINOR, applyRef, newAllow, planRef, seedEstarWorld, type EstarWorld,
} from "../test-utils/scrum1082Fixture";
import { estarGlCount, physicalEstarCount } from "../test-utils/scrum1082Oracle";
import { api } from "./_generated/api";
import type { Doc } from "./_generated/dataModel";
import schema from "./schema";

/**
 * SCRUM-1082 (1 of 2): the retirement of the duplicated E-Star opening row, through the production builders, on a world built through the
 * real doors (opening import, duplicate acquisition, SCRUM-1019 A1, the sale). The invariant, judged against the physical car and not
 * against the code: after the apply every as-of date shows exactly the cars that physically stood in stock. Refusals and drift are in
 * scrum1082EstarRefusals.test.ts.
 */
const allow = vi.hoisted(() => ({
  org: undefined as string | undefined, items: undefined as unknown, owners: undefined as string[] | undefined,
  targets: undefined as unknown, owner: undefined as string | undefined,
}));
vi.mock("./utils/scrum1019Items", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./utils/scrum1019Items")>();
  return {
    ...actual,
    get SCRUM1019_ORG_ID() { return allow.org ?? actual.SCRUM1019_ORG_ID; },
    get SCRUM1019_ITEMS() { return (allow.items as typeof actual.SCRUM1019_ITEMS | undefined) ?? actual.SCRUM1019_ITEMS; },
    get SCRUM1019_OWNER_IDS() { return allow.owners ?? actual.SCRUM1019_OWNER_IDS; },
  };
});
vi.mock("./utils/scrum1082Targets", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./utils/scrum1082Targets")>();
  return {
    ...actual,
    get SCRUM1082_ORG_ID() { return allow.org ?? actual.SCRUM1082_ORG_ID; },
    get SCRUM1082_OWNER_ID() { return allow.owner ?? actual.SCRUM1082_OWNER_ID; },
    get SCRUM1082_TARGETS() { return (allow.targets as typeof actual.SCRUM1082_TARGETS | undefined) ?? actual.SCRUM1082_TARGETS; },
  };
});
vi.mock("./rateLimit", () => ({
  rateLimiter: { limit: vi.fn().mockResolvedValue({ ok: true }), check: vi.fn().mockResolvedValue({ ok: true, retryAfter: 0 }) },
  checkTenantWriteLimit: vi.fn().mockResolvedValue({ ok: true, retryAfter: 0 }),
}));

const MODULES = { ...import.meta.glob("./**/*.*s"), "./__scrum1019WrappedHarness.ts": () => import("../test-utils/scrum1019WrappedHarness") };
const seed = (suffix: string) => {
  Object.assign(allow, newAllow());
  return seedEstarWorld(MODULES, allow as ReturnType<typeof newAllow>, suffix);
};
const allTables = Object.keys(schema.tables);

beforeEach(() => { vi.useFakeTimers({ toFake: ["Date"] }); });
afterEach(() => {
  vi.useRealTimers();
  Object.assign(allow, { org: undefined, items: undefined, owners: undefined, targets: undefined, owner: undefined });
});

const day = (iso: string) => Date.parse(`${iso}T23:59:59.999Z`);
const AS_OF = ["2026-11-10", "2026-11-13", "2026-11-14", "2026-11-20", "2026-11-25", "2026-11-26", "2026-11-30", "2026-12-06"].map(day);

async function counts(w: EstarWorld) {
  return await Promise.all(AS_OF.map(async (asOf) => ({ asOf: new Date(asOf).toISOString().slice(0, 10), gl: await estarGlCount(w, asOf), physical: physicalEstarCount(asOf) })));
}

describe("the world before the apply: the phantom car", () => {
  test("from 14 Nov the books show two E-Stars while the car stood once, and one after it was sold", async () => {
    const w = await seed("before");
    const rows = await counts(w);
    expect(rows.filter((r) => r.gl !== r.physical).map((r) => r.asOf)).toEqual(["2026-11-14", "2026-11-20", "2026-11-25", "2026-11-26", "2026-11-30", "2026-12-06"]);
    expect(rows.find((r) => r.asOf === "2026-11-20")).toMatchObject({ gl: 2, physical: 1 });
    expect(rows.find((r) => r.asOf === "2026-12-06")).toMatchObject({ gl: 1, physical: 0 });
  });

  test("the plan reads every pin clean and prints the signed balances before and after", async () => {
    const w = await seed("plan");
    const plan = await w.t.query(planRef, { confirm: "SCRUM-1082" });
    expect(plan.problems).toEqual([]);
    expect(plan.alreadyApplied).toBe(false);
    expect(plan.ledgerNow).toMatchObject({ inventoryMinor: AMOUNT_MINOR, suspenseMinor: -AMOUNT_MINOR });
    expect(plan.ledgerAfterApply).toMatchObject({ inventoryMinor: 0, suspenseMinor: 0 });
  });
});

async function applyDoor(suffix: string) {
  const w = await seed(suffix);
  const before = await dbSnapshot(w.t, allTables);
  const result = await w.t.mutation(applyRef, { actorId: w.ownerId, confirm: "SCRUM-1082", mode: "apply" });
  const after = await dbSnapshot(w.t, allTables);
  return { w, before, after, result };
}
const byName = (a: string, b: string): number => a.localeCompare(b);
const changedTables = (a: Record<string, unknown[]>, b: Record<string, unknown[]>) => Object.keys(a).filter((name) => JSON.stringify(a[name]) !== JSON.stringify(b[name])).sort(byName);
const keys = (row: unknown) => Object.keys(row as object);
const added = <T extends { _id: string }>(a: Record<string, unknown[]>, b: Record<string, unknown[]>, table: string) =>
  (b[table] as T[]).filter((row) => !(a[table] as T[]).some((old) => old._id === row._id));
const balanceSheet = (w: EstarWorld, asOfDate: number) => w.asOwner.query(api.accountingReports.balanceSheet, { orgId: w.orgId, asOfDate });
const NOV_30 = day("2026-11-30");

describe("apply", () => {
  test("rehearse does every write and rolls all of them back", async () => {
    const w = await seed("rehearse");
    const before = await dbSnapshot(w.t, allTables);
    const error = await w.t.mutation(applyRef, { actorId: w.ownerId, confirm: "SCRUM-1082", mode: "rehearse" }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ConvexError);
    expect((error as ConvexError<{ code: string; result: { alreadyApplied: boolean; after: { inventoryMinor: number } } }>).data).toMatchObject({
      code: "SCRUM1082_REHEARSAL_ROLLED_BACK", result: { alreadyApplied: false, after: { inventoryMinor: 0, suspenseMinor: 0 } },
    });
    expect(await dbSnapshot(w.t, allTables)).toEqual(before);
  });

  test("after the apply every as-of date shows exactly the cars that physically stood in stock", async () => {
    const { w, result } = await applyDoor("oracle");
    expect(result).toMatchObject({ alreadyApplied: false, before: { inventoryMinor: AMOUNT_MINOR, suspenseMinor: -AMOUNT_MINOR }, after: { inventoryMinor: 0, suspenseMinor: 0 } });
    expect((await counts(w)).filter((r) => r.gl !== r.physical)).toEqual([]);
  });

  test("it writes the allow-listed rows and nothing else: one event, one journal of two lines, row A's status, one audit row", async () => {
    const { w, before, after, result } = await applyDoor("rows");
    expect(changedTables(before, after)).toEqual(["accountBalanceSnapshots", "accountingEvents", "adminAuditLog", "financialAuditLog", "journalEntries", "journalLines", "vehicles"].sort(byName));
    const [event] = added<Doc<"accountingEvents">>(before, after, "accountingEvents");
    expect(added(before, after, "accountingEvents")).toHaveLength(1);
    expect(event).toMatchObject({
      eventType: "OPENING_STOCK_DUPLICATE_RETIRED", sourceType: "openingStockDuplicateRetirements", sourceId: String(w.rowA), status: "POSTED", currency: "JOD",
      accountingDate: w.targets.accountingDate, occurredAt: w.targets.accountingDate, createdBy: w.ownerId, idempotencyKey: `opening_stock_duplicate_retired_${w.rowA}`,
      payload: { retiredVehicleId: String(w.rowA), keptVehicleId: String(w.rowB), a1EventId: String(w.a1EventId), amountMinor: AMOUNT_MINOR, accountingDate: w.targets.accountingDate },
    });
    const [journal] = added<Doc<"journalEntries">>(before, after, "journalEntries");
    expect(added(before, after, "journalEntries")).toHaveLength(1);
    expect(journal).toMatchObject({ status: "POSTED", category: "ADJUSTMENT", accountingDate: w.targets.accountingDate, sourceType: "openingStockDuplicateRetirements", sourceId: String(w.rowA) });
    expect(String(journal.journalNumber)).toBe(result.journalNumber);
    const accounts = new Map((after.chartOfAccounts as Doc<"chartOfAccounts">[]).map((a) => [a._id, a.systemKey] as const));
    const lines = added<Doc<"journalLines">>(before, after, "journalLines").sort((a, b) => a.lineNumber - b.lineNumber);
    expect(lines.map((l) => ({ key: accounts.get(l.accountId), dr: l.debitMinor, cr: l.creditMinor, vehicleId: l.vehicleId, bank: l.bankAccountId }))).toEqual([
      { key: "OPENING_SUSPENSE", dr: AMOUNT_MINOR, cr: 0, vehicleId: undefined, bank: undefined },
      { key: "VEHICLE_INVENTORY", dr: 0, cr: AMOUNT_MINOR, vehicleId: w.rowA, bank: undefined },
    ]);
    const rowBefore = (before.vehicles as Doc<"vehicles">[]).find((v) => v._id === w.rowA)!;
    const rowAfter = (after.vehicles as Doc<"vehicles">[]).find((v) => v._id === w.rowA)!;
    expect(rowAfter).toMatchObject({ status: "ARCHIVED", updatedBy: w.ownerId });
    expect(rowAfter.isDeleted).toBeUndefined();
    const changedKeys = keys(rowAfter).filter((k) => JSON.stringify((rowAfter as never)[k]) !== JSON.stringify((rowBefore as never)[k])).sort(byName);
    expect(changedKeys).toEqual((rowBefore.updatedBy === w.ownerId ? ["status", "updatedAt"] : ["status", "updatedAt", "updatedBy"]).sort(byName));
    expect((after.vehicles as Doc<"vehicles">[]).filter((v) => v._id !== w.rowA)).toEqual((before.vehicles as Doc<"vehicles">[]).filter((v) => v._id !== w.rowA));
    // The period snapshots (running balances) change for 1400 and 1900 only, in every period the entry reaches.
    const oldSnapshots = before.accountBalanceSnapshots as Doc<"accountBalanceSnapshots">[];
    const moved = (after.accountBalanceSnapshots as Doc<"accountBalanceSnapshots">[]).filter((row) => JSON.stringify(row) !== JSON.stringify(oldSnapshots.find((old) => old._id === row._id)));
    expect([...new Set(moved.map((row) => String(accounts.get(row.accountId))))].sort(byName)).toEqual(["OPENING_SUSPENSE", "VEHICLE_INVENTORY"]);
    expect(added(before, after, "financialAuditLog")).toHaveLength(1);
    const audit = added<Doc<"adminAuditLog">>(before, after, "adminAuditLog");
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ actorUserId: w.ownerId, action: "SCRUM1082_ESTAR_RETIRED", targetTable: "accountingEvents", targetId: String(event._id), orgId: w.orgId });
  });

  test("cash, deal 23's sale and its cost of sale, and every 30 Nov total are unchanged; only 1400 and 1900 move, and A1 plus the retirement net to zero on 1900", async () => {
    const w = await seed("totals");
    const sheetBefore = await balanceSheet(w, NOV_30);
    const snapBefore = await dbSnapshot(w.t, allTables);
    await w.t.mutation(applyRef, { actorId: w.ownerId, confirm: "SCRUM-1082", mode: "apply" });
    const snapAfter = await dbSnapshot(w.t, allTables);
    const sheetAfter = await balanceSheet(w, NOV_30);
    const trialAfter = await w.asOwner.query(api.accountingReports.trialBalance, { orgId: w.orgId, toDate: NOV_30 });
    const pick = (s: typeof sheetBefore) => ({ a: s.totalAssets, l: s.totalLiabilities, e: s.totalEquity, n: s.netIncomeMinor, balanced: s.isBalanced });
    expect(pick(sheetAfter)).toEqual(pick(sheetBefore));
    expect(sheetAfter.isBalanced).toBe(true);
    const rows = (s: typeof sheetBefore) => Object.fromEntries(s.assetRows.map((r) => [r.code, r.netMinor]));
    expect(rows(sheetBefore)["1400"]).toBe(AMOUNT_MINOR);
    expect(rows(sheetBefore)["1900"]).toBe(-AMOUNT_MINOR);
    expect(rows(sheetAfter)["1400"]).toBeUndefined();
    expect(rows(sheetAfter)["1900"]).toBeUndefined();
    const otherRows = (s: typeof sheetBefore) => s.assetRows.filter((r) => r.code !== "1400" && r.code !== "1900");
    expect(otherRows(sheetAfter)).toEqual(otherRows(sheetBefore));
    expect(JSON.stringify(trialAfter).includes('"isBalanced":false')).toBe(false);
    // The sale row and every journal line of the sale and of the acquisition are the very rows they were.
    expect((snapAfter.sales as Doc<"sales">[]).find((s) => s._id === w.saleId)).toEqual((snapBefore.sales as Doc<"sales">[]).find((s) => s._id === w.saleId));
    const saleJournals = (snapBefore.journalEntries as Doc<"journalEntries">[]).filter((j) => j.sourceType === "sales" || j.sourceType === "vehicles").map((j) => j._id);
    const linesOf = (s: Record<string, unknown[]>) => (s.journalLines as Doc<"journalLines">[]).filter((l) => saleJournals.includes(l.journalEntryId));
    expect(linesOf(snapAfter)).toEqual(linesOf(snapBefore));
    const suspense = (snapAfter.chartOfAccounts as Doc<"chartOfAccounts">[]).find((a) => a.systemKey === "OPENING_SUSPENSE")!._id;
    const net = (snapAfter.journalLines as Doc<"journalLines">[]).filter((l) => l.accountId === suspense).reduce((sum, l) => sum + l.debitMinor - l.creditMinor, 0);
    expect(net).toBe(0);
  });

  test("a second apply writes nothing and says it was already applied", async () => {
    const { w, after } = await applyDoor("again");
    const again = await w.t.mutation(applyRef, { actorId: w.ownerId, confirm: "SCRUM-1082", mode: "apply" });
    expect(again).toMatchObject({ alreadyApplied: true });
    expect(await dbSnapshot(w.t, allTables)).toEqual(after);
    expect((await w.t.query(planRef, { confirm: "SCRUM-1082" })).alreadyApplied).toBe(true);
  });
});

describe("the readers after the apply", () => {
  test("row A leaves the inventory list, value and count, the sales picker and the tie-out, and stays under Archived; the opening allocation still reads back", async () => {
    const w = await seed("readers");
    const orgId = w.orgId;
    const report = () => w.asOwner.query(api.reports.getInventoryReport, { orgId });
    const reconciled = async () => (await w.asOwner.query(api.accountingReports.vehicleInventoryReconciliation, { orgId })).isReconciled;
    const available = async () => (await w.asOwner.query(api.vehicles.listAll, { orgId, status: "AVAILABLE" })).map((v) => String(v._id));
    const picker = async () => (await w.asOwner.query(api.vehicles.selectorOptions, { orgId, search: "Estar" })).filter((v) => v.status !== "ARCHIVED").map((v) => String(v._id));
    expect(await available()).toContain(String(w.rowA));
    expect(await picker()).toContain(String(w.rowA));
    expect(await report()).toMatchObject({ ownedCount: 1 });
    expect(await reconciled()).toBe(true);
    await w.t.mutation(applyRef, { actorId: w.ownerId, confirm: "SCRUM-1082", mode: "apply" });
    expect(await available()).not.toContain(String(w.rowA));
    expect(await picker()).not.toContain(String(w.rowA));
    expect(await report()).toMatchObject({ ownedCount: 0, availableCount: 0, totalValue: 0 });
    expect(await reconciled()).toBe(true);
    const archived = await w.asOwner.query(api.vehicles.list, { orgId, status: "ARCHIVED", paginationOpts: { numItems: 20, cursor: null } });
    expect(archived.page.map((v) => String(v._id))).toEqual([String(w.rowA)]);
    expect(await w.asOwner.query(api.accountingCutover.postedOpeningAllocationReadback, { orgId })).toMatchObject({ journalStatus: "POSTED", rows: [{ kind: "VEHICLE_INVENTORY", recordAvailable: true }] });
  });
});

describe("negative controls: the shortcuts that look like the fix are not", () => {
  test("soft-deleting row A breaks the opening allocation readback and leaves the ledger holding two cars", async () => {
    const w = await seed("softdelete");
    await w.t.run((ctx) => ctx.db.patch(w.rowA, { isDeleted: true }));
    const readback = await w.asOwner.query(api.accountingCutover.postedOpeningAllocationReadback, { orgId: w.orgId });
    expect(readback).toMatchObject({ rows: [{ kind: "VEHICLE_INVENTORY", recordAvailable: false }] });
    expect((await counts(w)).filter((r) => r.gl !== r.physical).length).toBeGreaterThan(0);
  });

  test("archiving row A alone, without the ledger event, leaves the books and the stock list disagreeing", async () => {
    const w = await seed("archiveonly");
    await w.t.run((ctx) => ctx.db.patch(w.rowA, { status: "ARCHIVED" }));
    expect((await w.asOwner.query(api.accountingReports.vehicleInventoryReconciliation, { orgId: w.orgId })).isReconciled).toBe(false);
    expect((await counts(w)).filter((r) => r.gl !== r.physical).length).toBeGreaterThan(0);
  });
});

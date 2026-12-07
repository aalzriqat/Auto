// SCRUM-1082 fixture: the duplicated E-Star, built through the real doors in the order production lived it. Opening import of row A
// (10 Nov), the duplicate acquisition of the same car as row B (14 Nov, cash), SCRUM-1019 item A1 through its own door, deal 23's sale
// of row B (26 Nov). The production constants are never edited: the test swaps pins for this world through live vi.mock getters.
import { vi } from "vitest";
import { makeFunctionReference } from "convex/server";
import schema from "../convex/schema";
import { api } from "../convex/_generated/api";
import type { Id } from "../convex/_generated/dataModel";
import type { MutationCtx } from "../convex/_generated/server";
import { completeSale } from "../convex/utils/saleCompletion";
import { SYSTEM_KEYS } from "../convex/utils/defaultChart";
import { ALL_PERMISSIONS } from "../convex/utils/permissions";
import type { PinnedJournal, Scrum1019Item } from "../convex/utils/scrum1019Items";
import type { Scrum1082Targets } from "../convex/utils/scrum1082Targets";
import { payFullPriceByDeposit } from "./cashDealerFixture";
import { convexTestWithComponents } from "./convexTest";

export type TestConvex = ReturnType<typeof convexTestWithComponents<typeof schema>>;

const at = (iso: string): number => Date.parse(iso);
export const OPENING_AT = at("2026-11-10T00:00:00.000Z");
export const ACQUIRED_AT = at("2026-11-14T14:00:53.424Z");
export const SOLD_AT = at("2026-11-26T08:55:09.960Z");
export const NOV_END = at("2026-11-30T23:59:59.999Z");
export const DEC_6 = at("2026-12-06T12:00:00.000Z");
export const PRICE = 9250;
export const AMOUNT_MINOR = 9_250_000;

/** Mutable pins the test file's live vi.mock getters read. */
export interface Allow {
  org: string | undefined; items: unknown; owners: string[] | undefined;
  targets: Scrum1082Targets | undefined; owner: string | undefined;
}
export const newAllow = (): Allow => ({ org: undefined, items: undefined, owners: undefined, targets: undefined, owner: undefined });

export interface EstarWorld {
  t: TestConvex;
  orgId: Id<"organizations">;
  ownerId: Id<"users">;
  strangerId: Id<"users">;
  asOwner: ReturnType<TestConvex["withIdentity"]>;
  rowA: Id<"vehicles">;
  rowB: Id<"vehicles">;
  saleId: Id<"sales">;
  a1EventId: Id<"accountingEvents">;
  targets: Scrum1082Targets;
  registry: Scrum1019Item[];
}

export const applyRef = makeFunctionReference<"mutation", { actorId: Id<"users">; confirm: string; mode: "rehearse" | "apply" }, {
  mode: string; alreadyApplied: boolean; eventId: string | null; journalNumber: string | null;
  before: { inventoryMinor: number; suspenseMinor: number; cashMinor: number }; after: { inventoryMinor: number; suspenseMinor: number; cashMinor: number };
}>("scrum1082EstarRetire:applyScrum1082");
export const planRef = makeFunctionReference<"query", { confirm: string }, {
  alreadyApplied: boolean; problems: string[]; ledgerNow: { inventoryMinor: number; suspenseMinor: number }; ledgerAfterApply: { inventoryMinor: number; suspenseMinor: number };
}>("scrum1082EstarRetire:planScrum1082");
export const runWrappedRef = makeFunctionReference<"mutation", {
  actorId: Id<"users">; mode: "rehearse" | "apply"; direction: "apply" | "undo"; itemIds: string[]; now: number;
}, unknown>("__scrum1019WrappedHarness:runWrapped");

export async function seedEstarWorld(modules: Record<string, () => Promise<unknown>>, allow: Allow, suffix: string): Promise<EstarWorld> {
  const actual = await vi.importActual<typeof import("../convex/utils/scrum1019Items")>("../convex/utils/scrum1019Items");
  vi.setSystemTime(new Date(OPENING_AT));
  const t = convexTestWithComponents(schema, modules);
  const orgId = await t.run((ctx) => ctx.db.insert("organizations", { name: `S1082 ${suffix}`, createdAt: Date.now() }));
  await t.run((ctx) => ctx.db.insert("subscriptions", { orgId, plan: "professional", status: "active", createdAt: Date.now(), updatedAt: Date.now() }));
  await t.run((ctx) => ctx.db.insert("orgSettings", { orgId, currency: "JOD", currencySymbol: "JD", enabledPaymentTypes: ["CASH"] }));
  const ownerId = await t.run((ctx) => ctx.db.insert("users", { clerkId: `s1082_owner_${suffix}`, email: `owner${suffix}@x.com`, name: "owner" }));
  const strangerId = await t.run((ctx) => ctx.db.insert("users", { clerkId: `s1082_stranger_${suffix}`, email: `stranger${suffix}@x.com`, name: "stranger" }));
  const ownerRole = await t.run((ctx) => ctx.db.insert("roles", { orgId, name: "OWNER", permissions: ALL_PERMISSIONS, isSystemOwnerRole: true }));
  await t.run((ctx) => ctx.db.insert("memberships", { orgId, userId: ownerId, roleId: ownerRole }));
  await t.run((ctx) => ctx.db.insert("memberships", { orgId, userId: strangerId, roleId: ownerRole }));
  const asOwner = t.withIdentity({ subject: `s1082_owner_${suffix}`, clerkId: `s1082_owner_${suffix}` });
  await asOwner.mutation(api.chartOfAccounts.initialize, { orgId });
  for (const [periodNumber, month] of [[2, 10], [3, 11]] as const) {
    await asOwner.mutation(api.accountingPeriods.create, {
      orgId, fiscalYear: 2026, periodNumber, startDate: Date.UTC(2026, month, 1), endDate: Date.UTC(2026, month + 1, 0, 23, 59, 59, 999), openImmediately: true,
    });
  }
  allow.org = String(orgId);
  allow.owner = String(ownerId);
  allow.owners = [String(ownerId), String(strangerId)];

  // 10 Nov, the opening: row A is imported as opening stock and counted in the opening entry (Dr 1400 / Cr Retained Earnings).
  const accounts = await asOwner.query(api.chartOfAccounts.list, { orgId, activeOnly: true });
  const account = (key: string) => accounts.find((row) => row.systemKey === key)!._id;
  const importId = `s1082-import-${suffix}`;
  await asOwner.mutation(api.vehicles.importBulk, {
    orgId, acquisitionPosting: "OPENING_STOCK", importId,
    vehicles: [{ rowId: 14, vin: "1234567890000XXXX", make: "Changan", model: "Estar", year: 2023, color: "ابيض", fuelType: "Petrol", transmission: "Automatic", sellingPrice: 10500, purchasePrice: PRICE, sourceType: "STOCK" }],
  });
  const choices = await asOwner.query(api.accountingCutover.listOpeningStockChoices, { orgId });
  const rowA = choices[0].vehicleId;
  await asOwner.mutation(api.accountingCutover.postOpeningBalanceDirect, {
    orgId, expectedCurrency: "JOD", asOfDate: OPENING_AT,
    lines: [
      { accountId: account(SYSTEM_KEYS.VEHICLE_INVENTORY), debitMinor: AMOUNT_MINOR, creditMinor: 0 },
      { accountId: account(SYSTEM_KEYS.RETAINED_EARNINGS), debitMinor: 0, creditMinor: AMOUNT_MINOR },
    ],
    allocations: [{ kind: "VEHICLE_INVENTORY", rowKey: "oballoc-22", accountId: account(SYSTEM_KEYS.VEHICLE_INVENTORY), vehicleId: rowA, amountMinor: AMOUNT_MINOR }],
  });

  // 14 Nov, the duplicate: the same physical car is acquired again for cash, as row B.
  vi.setSystemTime(new Date(ACQUIRED_AT));
  const rowB = await asOwner.mutation(api.vehicles.create, {
    idempotencyKey: `s1082-acq-${suffix}`, orgId, vin: "KDDKJASDFGH12345", make: "Changan", model: "e star", year: 2022, mileage: 166000, color: "white",
    fuelType: "Electric", transmission: "Automatic", sellingPrice: 10500, status: "AVAILABLE", sourceType: "STOCK", purchasePrice: PRICE, purchasePaymentMethod: "CASH",
  });
  const pin = await t.run(async (ctx) => {
    const event = (await ctx.db.query("accountingEvents").withIndex("by_org_source", (q) => q.eq("orgId", orgId).eq("sourceType", "vehicles").eq("sourceId", String(rowB))).take(10))
      .find((row) => row.eventType === "VEHICLE_ACQUIRED")!;
    const journal = (await ctx.db.get(event.journalEntryId!))!;
    const cashLine = (await ctx.db.query("journalLines").withIndex("by_journal_entry", (q) => q.eq("journalEntryId", journal._id)).take(10))
      .find((line) => line.creditMinor === AMOUNT_MINOR && line.accountId === account(SYSTEM_KEYS.CASH_ON_HAND))!;
    const made: PinnedJournal = {
      journalNumber: journal.journalNumber, journalEntryId: String(journal._id), accountingEventId: String(event._id), eventType: event.eventType,
      sourceType: event.sourceType, sourceId: event.sourceId, idempotencyKey: event.idempotencyKey, accountingDateMs: event.accountingDate,
      periodId: String(journal.periodId), cashLineId: String(cashLine._id), cashSide: "CREDIT", cashAmountMinor: AMOUNT_MINOR,
    };
    return made;
  });
  // The injectable registry: the real A1 item, standing on the acquisition this world really posted.
  const registry: Scrum1019Item[] = actual.SCRUM1019_ITEMS.filter((item) => item.id === "A1").map((item) => ({
    ...item, lines: [{ ...item.lines[0] }, { ...item.lines[1] }], original: pin, accountingDateMs: pin.accountingDateMs,
  }));
  allow.items = registry;

  // A1, through its own SCRUM-1019 door.
  await t.mutation(runWrappedRef, { actorId: ownerId, mode: "apply", direction: "apply", itemIds: ["A1"], now: Date.now() });
  const a1EventId = (await t.run((ctx) => ctx.db.query("accountingEvents").withIndex("by_org", (q) => q.eq("orgId", orgId)).collect())).find((e) => e.eventType === "POST_CUTOVER_CORRECTION")!._id;

  // 26 Nov, deal 23: row B is sold; its cost of 9,250 leaves 1400.
  vi.setSystemTime(new Date(SOLD_AT));
  const customerId = await t.run((ctx) => ctx.db.insert("customers", { orgId, firstName: "Deal", lastName: "Twenty-three" }));
  const quoteId = await payFullPriceByDeposit(asOwner, { orgId, customerId, vehicleId: rowB, price: 10500 });
  const saleId = await t.run((ctx) => completeSale(ctx as unknown as MutationCtx, {
    orgId, vehicleId: rowB, customerId, salespersonId: ownerId, salePrice: 10500, saleDate: Date.now(), status: "COMPLETED", financingType: "CASH",
    actorId: ownerId, quoteId, depositResolution: { treatment: "APPLY_TO_DEALER_AMOUNT" },
  }));

  const targets = await t.run(async (ctx) => {
    const a = (await ctx.db.get(rowA))!;
    const saleEvent = (await ctx.db.query("accountingEvents").withIndex("by_org_event_source_version", (q) => q.eq("orgId", orgId).eq("eventType", "SALE_COMPLETED").eq("sourceType", "sales").eq("sourceId", String(saleId))).take(5))[0];
    const saleJournal = (await ctx.db.get(saleEvent.journalEntryId!))!;
    const made: Scrum1082Targets = {
      retired: { vehicleId: String(rowA), vin: "1234567890000XXXX", purchasePrice: PRICE, openingBalanceDraftId: String(a.openingBalanceDraftId), openingStockImportId: importId, openingStockRowId: 14 },
      kept: {
        vehicleId: String(rowB), vin: "KDDKJASDFGH12345", purchasePrice: PRICE, soldBySaleId: String(saleId), acquisitionEventId: pin.accountingEventId,
        acquisitionJournalNumber: pin.journalNumber, saleJournalNumber: saleJournal.journalNumber,
      },
      a1: { itemId: "A1", eventId: String(a1EventId) },
      accountingDate: pin.accountingDateMs, amountMinor: AMOUNT_MINOR, readAt: NOV_END,
      // Worked out by hand, not read back: 1400 = A's opening 9,250 + B's acquisition 9,250 - B's cost of sale 9,250; 1900 = A1's credit of 9,250.
      before: { inventoryMinor: AMOUNT_MINOR, suspenseMinor: -AMOUNT_MINOR },
    };
    return made;
  });
  allow.targets = targets;
  vi.setSystemTime(new Date(DEC_6));
  return { t, orgId, ownerId, strangerId, asOwner, rowA, rowB, saleId, a1EventId, targets, registry };
}

// SCRUM-1019 — shared fixture for the post-cutover correction tests. Reproduces the pinned production SHAPES (eight
// original journals the opening already counted, one finance-company forward, an open November and December) in a
// convex-test database and builds an injectable copy of the registry that points at the created ids. The production
// registry constant is never edited: test files swap it through live vi.mock getters.
import { vi } from "vitest";
import { makeFunctionReference } from "convex/server";
import schema from "../convex/schema";
import { api } from "../convex/_generated/api";
import type { Id } from "../convex/_generated/dataModel";
import { ALL_PERMISSIONS, PERMISSIONS } from "../convex/utils/permissions";
import { SYSTEM_KEYS } from "../convex/utils/defaultChart";
import { getCumulativeBalancesAsOf, incrementAccountSnapshot } from "../convex/accounting/accountSnapshots";
import type { PinnedJournal, Scrum1019Item } from "../convex/utils/scrum1019Items";
import { convexTestWithComponents } from "./convexTest";

export type TestConvex = ReturnType<typeof convexTestWithComponents<typeof schema>>;
export const NOV_29_NOON = Date.UTC(2026, 10, 29, 12, 0, 0);
export const DEC_2 = Date.UTC(2026, 11, 2, 9, 0, 0);

export interface World {
  t: TestConvex;
  orgId: Id<"organizations">;
  ownerId: Id<"users">;
  secondOwnerId: Id<"users">;
  limitedId: Id<"users">;
  outsiderId: Id<"users">;
  impersonatorId: Id<"users">;
  novPeriodId: Id<"accountingPeriods">;
  decPeriodId: Id<"accountingPeriods">;
  registry: Scrum1019Item[];
  /** Original accounting event id by item id (A items). */
  originals: Record<string, Id<"accountingEvents">>;
  asOwner: ReturnType<TestConvex["withIdentity"]>;
  otherOrgId: Id<"organizations">;
  otherCompanyId: Id<"financeCompanies">;
}

export async function seedWorld(modules: Record<string, () => Promise<unknown>>, suffix: string): Promise<World> {
  const actual = await vi.importActual<typeof import("../convex/utils/scrum1019Items")>("../convex/utils/scrum1019Items");
  const t = convexTestWithComponents(schema, modules);
  const orgId = await t.run((ctx) => ctx.db.insert("organizations", { name: `S1019 ${suffix}`, createdAt: Date.now() }));
  const otherOrgId = await t.run((ctx) => ctx.db.insert("organizations", { name: `S1019 other ${suffix}`, createdAt: Date.now() }));
  await t.run((ctx) => ctx.db.insert("subscriptions", { orgId, plan: "professional", status: "active", createdAt: Date.now(), updatedAt: Date.now() }));
  const mk = (key: string) => t.run((ctx) => ctx.db.insert("users", { clerkId: `s1019_${key}_${suffix}`, email: `${key}${suffix}@x.com`, name: key }));
  const [ownerId, secondOwnerId, limitedId, outsiderId, impersonatorId] = [
    await mk("owner"), await mk("owner2"), await mk("limited"), await mk("outsider"), await mk("imp"),
  ];
  const ownerRole = await t.run((ctx) => ctx.db.insert("roles", { orgId, name: "OWNER", permissions: ALL_PERMISSIONS, isSystemOwnerRole: true }));
  const salesRole = await t.run((ctx) => ctx.db.insert("roles", { orgId, name: "SALES", permissions: [PERMISSIONS.CREATE_FINANCE_APPLICATION] }));
  await t.run((ctx) => ctx.db.insert("memberships", { orgId, userId: ownerId, roleId: ownerRole }));
  await t.run((ctx) => ctx.db.insert("memberships", { orgId, userId: secondOwnerId, roleId: ownerRole }));
  await t.run((ctx) => ctx.db.insert("memberships", { orgId, userId: limitedId, roleId: salesRole }));
  const grantMembership = await t.run((ctx) => ctx.db.insert("memberships", { orgId, userId: impersonatorId, roleId: ownerRole }));
  const grantId = await t.run((ctx) => ctx.db.insert("impersonationGrants", {
    actorUserId: impersonatorId, targetUserId: ownerId, orgId, membershipId: grantMembership, reason: "test", grantedAt: Date.now(), expiresAt: Date.now() + 3_600_000,
  }));
  await t.run((ctx) => ctx.db.patch(grantMembership, { impersonationGrantId: grantId }));
  const asOwner = t.withIdentity({ subject: `s1019_owner_${suffix}` });
  await asOwner.mutation(api.chartOfAccounts.initialize, { orgId });
  await asOwner.mutation(api.accountingPeriods.create, {
    orgId, fiscalYear: 2026, periodNumber: 11, startDate: Date.UTC(2026, 10, 1), endDate: Date.UTC(2026, 10, 30, 23, 59, 59, 999), openImmediately: true,
  });
  await asOwner.mutation(api.accountingPeriods.create, {
    orgId, fiscalYear: 2026, periodNumber: 12, startDate: Date.UTC(2026, 11, 1), endDate: Date.UTC(2026, 11, 31, 23, 59, 59, 999), openImmediately: true,
  });
  const periods = await t.run((ctx) => ctx.db.query("accountingPeriods").collect());
  const novPeriodId = periods.find((p) => p.periodNumber === 11)!._id;
  const decPeriodId = periods.find((p) => p.periodNumber === 12)!._id;

  const accounts = await t.run(async (ctx) => {
    const rows = await ctx.db.query("chartOfAccounts").withIndex("by_org", (q) => q.eq("orgId", orgId)).collect();
    return Object.fromEntries(rows.filter((r) => r.systemKey !== undefined).map((r) => [r.systemKey as string, r._id] as const)) as Record<string, Id<"chartOfAccounts">>;
  });
  const cashAccount = accounts[SYSTEM_KEYS.CASH_ON_HAND];
  const counterAccount = accounts[SYSTEM_KEYS.GENERAL_EXPENSE];

  // The dimension rows of the C items.
  const { customerId, companyId, applicationId, otherCompanyId } = await t.run(async (ctx) => {
    const vehicleId = await ctx.db.insert("vehicles", {
      orgId, vin: `S1019VIN${suffix}`, make: "Toyota", model: "Camry", year: 2024, mileage: 10, color: "White",
      fuelType: "Gas", transmission: "Auto", sellingPrice: 10_500, status: "AVAILABLE",
    });
    const customerId = await ctx.db.insert("customers", { orgId, firstName: "S", lastName: "Customer" });
    const quoteId = await ctx.db.insert("quotes", {
      orgId, customerId, vehicleId, vehiclePrice: 10_500, downPayment: 500, termMonths: 48, status: "ACCEPTED", createdBy: ownerId, createdAt: Date.now(),
    });
    const applicationId = await ctx.db.insert("financeApplications", {
      orgId, quoteId, customerId, vehicleId, salespersonId: ownerId, status: "APPROVED", createdAt: Date.now(), updatedAt: Date.now(),
    });
    const company = { name: "Finance Co", profitRate: 5, maxTermMonths: 60, gracePeriodMonths: 0, isActive: true };
    const companyId = await ctx.db.insert("financeCompanies", { orgId, ...company });
    const otherCompanyId = await ctx.db.insert("financeCompanies", { orgId: otherOrgId, ...company });
    return { customerId, companyId, applicationId, otherCompanyId };
  });

  const originals: Record<string, Id<"accountingEvents">> = {};
  const created = new Map<string, PinnedJournal>();
  async function createJournal(pin: PinnedJournal, key: string): Promise<PinnedJournal> {
    const done = created.get(pin.journalNumber);
    if (done) return done;
    const ids = await t.run(async (ctx) => {
      const eventId = await ctx.db.insert("accountingEvents", {
        orgId, eventType: pin.eventType, sourceType: pin.sourceType, sourceId: pin.sourceId, eventVersion: 1, idempotencyKey: pin.idempotencyKey,
        occurredAt: pin.accountingDateMs, accountingDate: pin.accountingDateMs, currency: "JOD", payload: {}, status: "POSTED",
        createdBy: ownerId, createdAt: pin.accountingDateMs,
      });
      const journalId = await ctx.db.insert("journalEntries", {
        orgId, accountingEventId: eventId, journalNumber: pin.journalNumber, accountingDate: pin.accountingDateMs, periodId: novPeriodId,
        sourceType: pin.sourceType, sourceId: pin.sourceId, category: "SYSTEM", memo: `original ${key}`, status: "POSTED", currency: "JOD",
        postedBy: ownerId, postedAt: pin.accountingDateMs, createdAt: pin.accountingDateMs,
      });
      await ctx.db.patch(eventId, { journalEntryId: journalId });
      const cashDebit = pin.cashSide === "DEBIT" ? pin.cashAmountMinor : 0;
      const cashCredit = pin.cashSide === "CREDIT" ? pin.cashAmountMinor : 0;
      const base = { orgId, journalEntryId: journalId, currency: "JOD", scale: 3, accountingDate: pin.accountingDateMs, reportPosted: true };
      const cashLineId = await ctx.db.insert("journalLines", { ...base, lineNumber: 1, accountId: cashAccount, debitMinor: cashDebit, creditMinor: cashCredit, description: "cash" });
      await ctx.db.insert("journalLines", { ...base, lineNumber: 2, accountId: counterAccount, debitMinor: cashCredit, creditMinor: cashDebit, description: "counter" });
      await incrementAccountSnapshot(ctx as never, { orgId, accountId: cashAccount, currency: "JOD", periodId: novPeriodId, debitMinor: cashDebit, creditMinor: cashCredit });
      await incrementAccountSnapshot(ctx as never, { orgId, accountId: counterAccount, currency: "JOD", periodId: novPeriodId, debitMinor: cashCredit, creditMinor: cashDebit });
      return { eventId, journalId, cashLineId };
    });
    const made: PinnedJournal = {
      ...pin, accountingEventId: ids.eventId, journalEntryId: ids.journalId, cashLineId: ids.cashLineId, periodId: novPeriodId,
    };
    created.set(pin.journalNumber, made);
    return made;
  }

  const registry: Scrum1019Item[] = [];
  for (const item of actual.SCRUM1019_ITEMS) {
    const next: Scrum1019Item = { ...item, lines: [{ ...item.lines[0] }, { ...item.lines[1] }] };
    if (item.original) {
      next.original = await createJournal(item.original, item.id);
      originals[item.id] = next.original.accountingEventId as Id<"accountingEvents">;
    }
    if (item.forward) {
      next.forward = await createJournal(item.forward, item.id);
      next.customerId = customerId;
      next.applicationId = applicationId;
      next.financeCompanyId = companyId;
      next.lines = next.lines.map((line) => (line.financeCompanyId === undefined ? line : { ...line, financeCompanyId: companyId })) as typeof next.lines;
    }
    registry.push(next);
  }
  // The clock is on the day of the backup, after every pinned date.
  vi.setSystemTime(new Date(NOV_29_NOON));
  return { t, orgId, ownerId, secondOwnerId, limitedId, outsiderId, impersonatorId, novPeriodId, decPeriodId, registry, originals, asOwner, otherOrgId, otherCompanyId };
}

export const runWrappedRef = makeFunctionReference<"mutation", {
  actorId: Id<"users">; mode: "rehearse" | "apply"; direction: "apply" | "undo"; itemIds: string[]; now: number;
}, { mode: string; direction: string; items: Array<{ itemId: string; alreadyApplied: boolean; eventId: string; journalEntryId: string; journalNumber: string }> }>(
  "__scrum1019WrappedHarness:runWrapped");
export const reverseDirectRef = makeFunctionReference<"mutation", {
  orgId: Id<"organizations">; originalEventId: Id<"accountingEvents">; reversalDate: number; actorId: Id<"users">; key: string;
}, unknown>("__scrum1019WrappedHarness:reverseDirect");
export const reverseWorkflowRef = makeFunctionReference<"mutation", {
  orgId: Id<"organizations">; sourceType: string; sourceId: string; eventType: string; eventVersion?: number;
  reversalDate: number; actorId: Id<"users">; key: string;
}, unknown>("__scrum1019WrappedHarness:reverseWorkflow");

export const run = (w: World, direction: "apply" | "undo", itemIds: string[], opts: { mode?: "rehearse" | "apply"; actorId?: Id<"users">; now?: number } = {}) =>
  w.t.mutation(runWrappedRef, { actorId: opts.actorId ?? w.ownerId, mode: opts.mode ?? "apply", direction, itemIds, now: opts.now ?? Date.now() });
export const ids = (...list: string[]) => list;
export const A_IDS = ["A1", "A2", "A3", "A4", "A5", "A6", "A7", "A8"];
export const B_IDS = ["B1", "B2", "B3", "B4"];
export const C_IDS = ["C1", "C2"];
export const ALL_IDS = [...A_IDS, ...B_IDS, ...C_IDS];
export const allTables = Object.keys(schema.tables);

/** Net debit-positive movement per system key from the journal lines of the whole org. */
export async function journalNet(w: World): Promise<Record<string, number>> {
  return await w.t.run(async (ctx) => {
    const keyByAccount = new Map<string, string>();
    for (const a of await ctx.db.query("chartOfAccounts").withIndex("by_org", (q) => q.eq("orgId", w.orgId)).collect()) if (a.systemKey) keyByAccount.set(a._id, a.systemKey);
    const totals: Record<string, number> = {};
    for (const l of await ctx.db.query("journalLines").withIndex("by_org", (q) => q.eq("orgId", w.orgId)).collect()) {
      const key = keyByAccount.get(l.accountId);
      if (key) totals[key] = (totals[key] ?? 0) + l.debitMinor - l.creditMinor;
    }
    return totals;
  });
}

/** Running snapshot net per system key, summed over every period. */
export async function snapshotNet(w: World): Promise<Record<string, number>> {
  return await w.t.run(async (ctx) => {
    const keyByAccount = new Map<string, string>();
    for (const a of await ctx.db.query("chartOfAccounts").withIndex("by_org", (q) => q.eq("orgId", w.orgId)).collect()) if (a.systemKey) keyByAccount.set(a._id, a.systemKey);
    const totals: Record<string, number> = {};
    for (const periodId of [w.novPeriodId, w.decPeriodId]) {
      for (const s of await ctx.db.query("accountBalanceSnapshots").withIndex("by_org_period", (q) => q.eq("orgId", w.orgId).eq("periodId", periodId)).collect()) {
        const key = keyByAccount.get(s.accountId);
        if (key) totals[key] = (totals[key] ?? 0) + s.runningDebitMinor - s.runningCreditMinor;
      }
    }
    return totals;
  });
}

/** The GL report helper's per-key balance as of a date. */
export async function reportNet(w: World, asOf: number): Promise<Record<string, number>> {
  return await w.t.run(async (ctx) => {
    const keyByAccount = new Map<string, string>();
    for (const a of await ctx.db.query("chartOfAccounts").withIndex("by_org", (q) => q.eq("orgId", w.orgId)).collect()) if (a.systemKey) keyByAccount.set(a._id, a.systemKey);
    const totals: Record<string, number> = {};
    for (const b of await getCumulativeBalancesAsOf(ctx, w.orgId, asOf)) {
      const key = keyByAccount.get(b.accountId);
      if (key) totals[key] = (totals[key] ?? 0) + b.debitMinor - b.creditMinor;
    }
    return totals;
  });
}

export const nz = (r: Record<string, number>, key: string) => r[key] ?? 0;
export const eventsOf = (w: World) => w.t.run((ctx) => ctx.db.query("accountingEvents").withIndex("by_org", (q) => q.eq("orgId", w.orgId)).collect());
export const correctionEvents = async (w: World) => (await eventsOf(w)).filter((e) => e.eventType === "POST_CUTOVER_CORRECTION");

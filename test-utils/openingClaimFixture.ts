// SCRUM-1019 (opening supplier-claim correction) — shared fixture. Posts a REAL opening entry through the real opening-balance
// path with three supplier rows on Receivable from Suppliers (the claim of the item, a second claim, a refundable deposit),
// builds an injectable copy of the one-time registry that points at the created ids, and offers the helpers the four test
// files share. The production registry constant is never edited: test files swap it through live vi.mock getters.
import { vi } from "vitest";
import { makeFunctionReference } from "convex/server";
import schema from "../convex/schema";
import { api } from "../convex/_generated/api";
import type { Id } from "../convex/_generated/dataModel";
import { SYSTEM_KEYS } from "../convex/utils/defaultChart";
import { ALL_PERMISSIONS } from "../convex/utils/permissions";
import type { OpeningClaimItem } from "../convex/utils/scrum1019OpeningClaimItems";
import { convexTestWithComponents, registerRateLimiter } from "./convexTest";
import { seedSupplier } from "./supplierFixture";

export type TestConvex = ReturnType<typeof convexTestWithComponents<typeof schema>>;
export const OPENING_DATE = Date.UTC(2026, 10, 10);
export const NOW = Date.UTC(2026, 10, 20, 12);
export const ALLOCATION = 2_585_000;
export const REDUCTION = 1_104_000;
/** The item's own shape: the Opening Balance Suspense part is CREDITED, so the retained part exceeds the reduction. */
export const RETAINED = 1_686_000;
export const SUSPENSE = 582_000;
export const SUSPENSE_SIDE: "DEBIT" | "CREDIT" = "CREDIT";
/** A test-only shape with the suspense part DEBITED: the two parts add up to the reduction. */
export const DEBIT_SHAPE = { retainedEarningsMinor: 1_000_000, suspenseMinor: 104_000, suspenseSide: "DEBIT" as const };
export const CORRECTED = ALLOCATION - REDUCTION;
export const OPENING_RETAINED = 5_393_700;
const CLAIM_ROW_4 = 11_600_000;
const DEPOSIT_ROW_6 = 10_000_000;
const RECEIVABLE_TOTAL = CLAIM_ROW_4 + ALLOCATION + DEPOSIT_ROW_6;
const ACCOUNTANT = ["view:finance", "manage:finance", "view:cost_price", "view:reports"];

export interface OrgSeed {
  orgId: Id<"organizations">; ownerId: Id<"users">; owner: ReturnType<TestConvex["withIdentity"]>;
  account: (key: string) => Id<"chartOfAccounts">; supplierId: Id<"suppliers">; draftId: Id<"openingBalanceDrafts">;
  periodIds: Id<"accountingPeriods">[]; recoveries: Record<string, Id<"supplierCostRecoveries">>;
}

/** One organisation with a posted opening entry carrying the given supplier rows on Receivable from Suppliers. */
export async function seedOrg(
  t: TestConvex, label: string, rows: ReadonlyArray<{ rowKey: string; amountMinor: number; purpose: "CLAIM" | "REFUNDABLE_DEPOSIT" }>,
  retainedMinor: number, extraUsers: ReadonlyArray<{ key: string; permissions: string[] }> = [],
): Promise<OrgSeed & { extra: Record<string, Id<"users">> }> {
  const total = rows.reduce((sum, row) => sum + row.amountMinor, 0);
  const ids = await t.run(async (ctx) => {
    const now = Date.now();
    const orgId = await ctx.db.insert("organizations", { name: `QA TEST SCRUM-1019 OC ${label}`, createdAt: now });
    const ownerId = await ctx.db.insert("users", { clerkId: `oc-${label}-owner`, email: `oc-${label}-owner@example.test` });
    const ownerRole = await ctx.db.insert("roles", { orgId, name: "OWNER", isSystemOwnerRole: true, permissions: ALL_PERMISSIONS });
    await ctx.db.insert("memberships", { orgId, userId: ownerId, roleId: ownerRole });
    const extra: Record<string, Id<"users">> = {};
    for (const user of extraUsers) {
      const userId = await ctx.db.insert("users", { clerkId: `oc-${label}-${user.key}`, email: `oc-${label}-${user.key}@example.test` });
      const roleId = await ctx.db.insert("roles", { orgId, name: user.key.toUpperCase(), permissions: user.permissions });
      await ctx.db.insert("memberships", { orgId, userId, roleId });
      extra[user.key] = userId;
    }
    await ctx.db.insert("subscriptions", { orgId, plan: "professional", status: "active", createdAt: now, updatedAt: now });
    await ctx.db.insert("orgSettings", { orgId, currency: "JOD", currencySymbol: "JD", enabledPaymentTypes: ["CASH"] });
    await ctx.db.insert("supplierRegistryState", { orgId, version: 0 });
    // READY is certified before any journal exists, so every line this fixture writes is flagged by the real trigger.
    await ctx.db.insert("journalReportEligibility", { orgId, phase: "READY", cursor: null });
    return { orgId, ownerId, extra };
  });
  const owner = t.withIdentity({ subject: `oc-${label}-owner` });
  await owner.mutation(api.chartOfAccounts.initialize, { orgId: ids.orgId });
  const bounds = [[Date.UTC(2026, 0, 1), Date.UTC(2026, 9, 31, 23, 59, 59, 999)], [Date.UTC(2026, 10, 1), Date.UTC(2027, 11, 31, 23, 59, 59, 999)]];
  for (const [index, [startDate, endDate]] of bounds.entries()) {
    await owner.mutation(api.accountingPeriods.create, { orgId: ids.orgId, startDate, endDate, fiscalYear: 2026, periodNumber: index + 1 });
  }
  const periods = await owner.query(api.accountingPeriods.list, { orgId: ids.orgId });
  for (const row of periods) await owner.mutation(api.accountingPeriods.open, { orgId: ids.orgId, periodId: row._id });
  const accounts = await owner.query(api.chartOfAccounts.list, { orgId: ids.orgId, activeOnly: true });
  const account = (key: string): Id<"chartOfAccounts"> => {
    const row = accounts.find((candidate) => candidate.systemKey === key);
    if (!row) throw new Error(`Missing system account ${key}`);
    return row._id;
  };
  const supplierId = await seedSupplier(t, { orgId: ids.orgId, userId: ids.ownerId, displayName: `Supplier ${label}`, version: 3 });
  const allocations = rows.map((row) => ({
    rowKey: row.rowKey, accountId: account(SYSTEM_KEYS.RECEIVABLE_FROM_SUPPLIERS), amountMinor: row.amountMinor, counterpartyName: `Supplier ${label}`,
    title: `Opening ${row.rowKey}`, supplierId, supplierSnapshotVersion: 3, kind: "SUPPLIER_RECOVERABLE" as const, purpose: row.purpose,
  }));
  await owner.mutation(api.accountingCutover.postOpeningBalanceDirect, {
    orgId: ids.orgId, expectedCurrency: "JOD", asOfDate: OPENING_DATE, allocations, lines: [
      { accountId: account(SYSTEM_KEYS.RECEIVABLE_FROM_SUPPLIERS), debitMinor: total, creditMinor: 0 },
      { accountId: account(SYSTEM_KEYS.RETAINED_EARNINGS), debitMinor: 0, creditMinor: retainedMinor },
      { accountId: account(SYSTEM_KEYS.SALES_TAX_PAYABLE), debitMinor: 0, creditMinor: total - retainedMinor },
    ],
  });
  const stored = await t.run(async (ctx) => ({
    draft: (await ctx.db.query("openingBalanceDrafts").collect()).find((draft) => draft.orgId === ids.orgId),
    recoveries: (await ctx.db.query("supplierCostRecoveries").collect()).filter((row) => row.orgId === ids.orgId),
  }));
  if (!stored.draft) throw new Error("Missing synthetic posted opening");
  const recoveries: Record<string, Id<"supplierCostRecoveries">> = {};
  for (const row of stored.recoveries) if (row.origin === "OPENING") recoveries[row.openingRowKey] = row._id;
  return { orgId: ids.orgId, ownerId: ids.ownerId, owner, account, supplierId, draftId: stored.draft._id, periodIds: periods.map((p) => p._id), recoveries, extra: ids.extra };
}

export interface ClaimWorld extends OrgSeed {
  t: TestConvex;
  owner2Id: Id<"users">; outsiderId: Id<"users">; preparerId: Id<"users">; reviewerId: Id<"users">;
  preparer: ReturnType<TestConvex["withIdentity"]>; reviewer: ReturnType<TestConvex["withIdentity"]>; owner2: ReturnType<TestConvex["withIdentity"]>;
  /** The reviewed registry item pointing at the created rows. */
  item: OpeningClaimItem;
  other: OrgSeed;
  novemberPeriodId: Id<"accountingPeriods">;
}

/**
 * Builds the world. `rows` defaults to the production shape: a second claim, the item's claim (oballoc-5, 2,585) and a
 * refundable deposit, 24,185 in all, with 5,393.700 credited to Retained Earnings.
 */
export async function seedClaimWorld(modules: Record<string, () => Promise<unknown>>, label: string): Promise<ClaimWorld> {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  const t = convexTestWithComponents(schema, modules);
  registerRateLimiter(t);
  const main = await seedOrg(t, label, [
    { rowKey: "oballoc-4", amountMinor: CLAIM_ROW_4, purpose: "CLAIM" },
    { rowKey: "oballoc-5", amountMinor: ALLOCATION, purpose: "CLAIM" },
    { rowKey: "oballoc-6", amountMinor: DEPOSIT_ROW_6, purpose: "REFUNDABLE_DEPOSIT" },
  ], OPENING_RETAINED, [{ key: "owner2", permissions: ALL_PERMISSIONS }, { key: "preparer", permissions: ACCOUNTANT }, { key: "reviewer", permissions: ACCOUNTANT }, { key: "outsider", permissions: [] }]);
  const other = await seedOrg(t, `${label}-other`, [{ rowKey: "oballoc-5", amountMinor: ALLOCATION, purpose: "CLAIM" }], OPENING_RETAINED - 4_000_000);
  // The outsider belongs to no organisation of the pinned pair for the door: drop the membership the helper gave it.
  await t.run(async (ctx) => {
    const memberships = await ctx.db.query("memberships").collect();
    for (const membership of memberships) if (membership.userId === main.extra.outsider) await ctx.db.delete(membership._id);
    // Make the second owner a real system owner of the organisation.
    const roles = await ctx.db.query("roles").collect();
    for (const role of roles) if (role.orgId === main.orgId && role.name === "OWNER2") await ctx.db.patch(role._id, { isSystemOwnerRole: true });
  });
  const claim = main.recoveries["oballoc-5"];
  if (!claim) throw new Error("Missing the item's claim row");
  const novemberPeriod = (await main.owner.query(api.accountingPeriods.list, { orgId: main.orgId })).find((p) => p.startDate === Date.UTC(2026, 10, 1));
  if (!novemberPeriod) throw new Error("Missing November period");
  const item: OpeningClaimItem = {
    id: "OC1", recoveryId: String(claim), openingDraftId: String(main.draftId), openingRowKey: "oballoc-5", supplierId: String(main.supplierId),
    allocationMinor: ALLOCATION, reductionMinor: REDUCTION, retainedEarningsMinor: RETAINED, suspenseMinor: SUSPENSE, suspenseSide: SUSPENSE_SIDE,
  };
  return {
    t, ...main, owner2Id: main.extra.owner2, outsiderId: main.extra.outsider, preparerId: main.extra.preparer, reviewerId: main.extra.reviewer,
    preparer: t.withIdentity({ subject: `oc-${label}-preparer` }), reviewer: t.withIdentity({ subject: `oc-${label}-reviewer` }),
    owner2: t.withIdentity({ subject: `oc-${label}-owner2` }), item, other, novemberPeriodId: novemberPeriod._id,
  };
}

type DoorArgs = { actorId: Id<"users">; confirm: "SCRUM-1019-OC1"; mode: "rehearse" | "apply"; direction: "apply" | "undo" };
export type DoorResult = {
  mode: string; direction: string; itemId: string; alreadyApplied: boolean; eventId: string; journalEntryId: string; journalNumber: string;
  row: { amountDueMinor: number; amountRecoveredMinor: number; status: string }; controlAccount: { balanceMinor: number; rowsMinor: number };
};
export const applyDoorRef = makeFunctionReference<"mutation", DoorArgs, DoorResult>("scrum1019OpeningClaimCorrection:applyScrum1019OpeningClaim");
export const planDoorRef = makeFunctionReference<"query", { actorId: Id<"users"> }, {
  items: Array<{ itemId: string; state: string; reasons: string[]; row: { amountDueMinor: number; amountRecoveredMinor: number; status: string } | null }>;
  balances: { now: Record<string, number>; afterReadyItems: Record<string, number> }; registryProblems: string[];
}>("scrum1019OpeningClaimCorrection:planScrum1019OpeningClaim");

export const door = (w: ClaimWorld, direction: "apply" | "undo", opts: { mode?: "rehearse" | "apply"; actorId?: Id<"users"> } = {}) =>
  w.t.mutation(applyDoorRef, { actorId: opts.actorId ?? w.ownerId, confirm: "SCRUM-1019-OC1", mode: opts.mode ?? "apply", direction });
export const plan = (w: ClaimWorld) => w.t.query(planDoorRef, { actorId: w.ownerId });

/** The public receipt command on the item's claim row, as the owner. */
export const receive = (w: ClaimWorld, amountMinor: number, key: string, recoveryId: Id<"supplierCostRecoveries"> = w.recoveries["oballoc-5"]) =>
  w.owner.mutation(api.supplierCostRecoveries.recordReceipt, { orgId: w.orgId, recoveryId, amountMinor, method: "CASH", receivedDate: Date.now() - 60_000, idempotencyKey: key });

export const claimRow = (w: ClaimWorld) => w.t.run((ctx) => ctx.db.get(w.recoveries["oballoc-5"]));
export const claimEvents = (w: ClaimWorld) => w.t.run(async (ctx) =>
  (await ctx.db.query("accountingEvents").withIndex("by_org", (q) => q.eq("orgId", w.orgId)).collect()).filter((e) => e.eventType === "OPENING_SUPPLIER_CLAIM_CORRECTED"));

/** Net debit-positive movement per system key from the journal lines of one organisation. */
export async function net(w: ClaimWorld, orgId: Id<"organizations"> = w.orgId): Promise<Record<string, number>> {
  return await w.t.run(async (ctx) => {
    const keyByAccount = new Map<string, string>();
    for (const a of await ctx.db.query("chartOfAccounts").withIndex("by_org", (q) => q.eq("orgId", orgId)).collect()) if (a.systemKey) keyByAccount.set(a._id, a.systemKey);
    const totals: Record<string, number> = {};
    for (const l of await ctx.db.query("journalLines").withIndex("by_org", (q) => q.eq("orgId", orgId)).collect()) {
      const key = keyByAccount.get(l.accountId);
      if (key) totals[key] = (totals[key] ?? 0) + l.debitMinor - l.creditMinor;
    }
    return totals;
  });
}
/** Sum of due minus recovered over every non-REVERSED supplier recovery row of the organisation: what 1240 must equal. */
export const rowsSum = (w: ClaimWorld, orgId: Id<"organizations"> = w.orgId) => w.t.run(async (ctx) =>
  (await ctx.db.query("supplierCostRecoveries").withIndex("by_org", (q) => q.eq("orgId", orgId)).collect())
    .filter((row) => row.status !== "REVERSED").reduce((sum, row) => sum + row.amountDueMinor - row.amountRecoveredMinor, 0));
export const RECEIVABLE = SYSTEM_KEYS.RECEIVABLE_FROM_SUPPLIERS;
export const RETAINED_KEY = SYSTEM_KEYS.RETAINED_EARNINGS;
export const SUSPENSE_KEY = SYSTEM_KEYS.OPENING_SUSPENSE;
export const RECEIVABLE_BEFORE = RECEIVABLE_TOTAL;

/** What must hold after every case: the trial balance is zero, the control account equals its rows, snapshots equal journal sums. */
export async function ledgerSoundProblems(w: ClaimWorld): Promise<string[]> {
  const problems: string[] = [];
  const lines = await w.t.run((ctx) => ctx.db.query("journalLines").withIndex("by_org", (q) => q.eq("orgId", w.orgId)).collect());
  if (lines.reduce((sum, l) => sum + l.debitMinor, 0) !== lines.reduce((sum, l) => sum + l.creditMinor, 0)) problems.push("trial balance is not zero");
  if (!lines.every((l) => l.reportPosted === true)) problems.push("a line is not report-eligible");
  const totals = await net(w);
  const rows = await rowsSum(w);
  if ((totals[RECEIVABLE] ?? 0) !== rows) problems.push(`1240 holds ${totals[RECEIVABLE] ?? 0}, its rows sum to ${rows}`);
  const snapshots = await w.t.run(async (ctx) => {
    const keyByAccount = new Map<string, string>();
    for (const a of await ctx.db.query("chartOfAccounts").withIndex("by_org", (q) => q.eq("orgId", w.orgId)).collect()) if (a.systemKey) keyByAccount.set(a._id, a.systemKey);
    const out: Record<string, number> = {};
    for (const periodId of w.periodIds) {
      for (const s of await ctx.db.query("accountBalanceSnapshots").withIndex("by_org_period", (q) => q.eq("orgId", w.orgId).eq("periodId", periodId)).collect()) {
        const key = keyByAccount.get(s.accountId);
        if (key) out[key] = (out[key] ?? 0) + s.runningDebitMinor - s.runningCreditMinor;
      }
    }
    return out;
  });
  for (const key of [RECEIVABLE, RETAINED_KEY, SUSPENSE_KEY]) {
    if ((snapshots[key] ?? 0) !== (totals[key] ?? 0)) problems.push(`${key} snapshot ${snapshots[key] ?? 0} differs from journal sum ${totals[key] ?? 0}`);
  }
  return problems;
}

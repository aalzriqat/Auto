// SCRUM-1076 — fixture for the dated correction of cancelled deal 6. Seeds ONE deal through the REAL handlers:
// custody issued and fee paid on 19 Nov (November OPEN, October CLOSED), custody reconciled, deal cancelled; the
// clock then moves to 1 Dec, the day the correction runs.
import { vi } from "vitest";
import { makeFunctionReference } from "convex/server";
import schema from "../convex/schema";
import { api } from "../convex/_generated/api";
import type { Id } from "../convex/_generated/dataModel";
import { ALL_PERMISSIONS, PERMISSIONS } from "../convex/utils/permissions";
import { applyCorrection } from "../convex/scrum987CancelledDealReversal";
import { planCorrection } from "../convex/utils/scrum987Inspection";
import { SCRUM987_EXPECTED_UTC_MONTH, type CorrectionTarget } from "../convex/utils/scrum987Targets";
import { SCRUM1076_REASON, type DatedPolicy } from "../convex/utils/scrum1076Targets";
import { convexTestWithComponents } from "./convexTest";

export type TestConvex = ReturnType<typeof convexTestWithComponents<typeof schema>>;
export const NOV_19 = Date.UTC(2026, 10, 19);
export const NOV_24 = Date.UTC(2026, 10, 24, 10, 0, 0);
export const NOV_30 = Date.UTC(2026, 10, 30);
export const DEC_01 = Date.UTC(2026, 11, 1, 9, 0, 0);
export const AMOUNT = 468_500;

export interface World6 {
  t: TestConvex;
  orgId: Id<"organizations">;
  actorId: Id<"users">;
  custodianId: Id<"users">;
  otherOwnerId: Id<"users">;
  noFinanceId: Id<"users">;
  octPeriodId: Id<"accountingPeriods">;
  novPeriodId: Id<"accountingPeriods">;
  target: CorrectionTarget;
  policy: DatedPolicy;
  asActor: ReturnType<TestConvex["withIdentity"]>;
}

export async function seedDeal6(modules: Record<string, () => Promise<unknown>>, suffix: string): Promise<World6> {
  const t = convexTestWithComponents(schema, modules);
  const orgId = await t.run((ctx) => ctx.db.insert("organizations", { name: `S1076 ${suffix}`, createdAt: Date.now() }));
  await t.run((ctx) => ctx.db.insert("subscriptions", { orgId, plan: "professional", status: "active", createdAt: Date.now(), updatedAt: Date.now() }));
  const mk = (key: string) => t.run((ctx) => ctx.db.insert("users", { clerkId: `s1076_${key}_${suffix}`, email: `${key}${suffix}@x.com`, name: key }));
  const [actorId, custodianId, otherOwnerId, noFinanceId] = [await mk("actor"), await mk("cust"), await mk("other"), await mk("nofin")];
  const ownerRole = await t.run((ctx) => ctx.db.insert("roles", { orgId, name: "OWNER", permissions: ALL_PERMISSIONS, isSystemOwnerRole: true }));
  const noFinanceRole = await t.run((ctx) => ctx.db.insert("roles", {
    orgId, name: "ALMOST", permissions: ALL_PERMISSIONS.filter((p) => p !== PERMISSIONS.MANAGE_FINANCE),
  }));
  await t.run((ctx) => ctx.db.insert("memberships", { orgId, userId: actorId, roleId: ownerRole }));
  await t.run((ctx) => ctx.db.insert("memberships", { orgId, userId: custodianId, roleId: ownerRole }));
  await t.run((ctx) => ctx.db.insert("memberships", { orgId, userId: otherOwnerId, roleId: ownerRole }));
  await t.run((ctx) => ctx.db.insert("memberships", { orgId, userId: noFinanceId, roleId: noFinanceRole }));
  const asActor = t.withIdentity({ subject: `s1076_actor_${suffix}` });
  vi.setSystemTime(new Date(NOV_24));
  await asActor.mutation(api.chartOfAccounts.initialize, { orgId });
  await asActor.mutation(api.accountingPeriods.create, {
    orgId, fiscalYear: 2026, periodNumber: 10, startDate: Date.UTC(2026, 9, 1), endDate: Date.UTC(2026, 9, 31, 23, 59, 59, 999), openImmediately: true,
  });
  await asActor.mutation(api.accountingPeriods.create, {
    orgId, fiscalYear: 2026, periodNumber: 11, startDate: Date.UTC(2026, 10, 1), endDate: Date.UTC(2026, 10, 30, 23, 59, 59, 999), openImmediately: true,
  });
  const periods = await t.run((ctx) => ctx.db.query("accountingPeriods").collect());
  const octPeriodId = periods.find((p) => p.periodNumber === 10)!._id;
  const novPeriodId = periods.find((p) => p.periodNumber === 11)!._id;

  const { applicationId } = await t.run(async (ctx) => {
    const vehicleId = await ctx.db.insert("vehicles", {
      orgId, vin: `S1076VIN${suffix}`, make: "Toyota", model: "Camry", year: 2024, mileage: 10, color: "White",
      fuelType: "Gas", transmission: "Auto", sellingPrice: 10_500, status: "AVAILABLE",
    });
    const customerId = await ctx.db.insert("customers", { orgId, firstName: "S", lastName: "Customer6" });
    const quoteId = await ctx.db.insert("quotes", {
      orgId, customerId, vehicleId, vehiclePrice: 10_500, downPayment: 500, termMonths: 48, status: "ACCEPTED", createdBy: actorId, createdAt: Date.now(),
    });
    const applicationId = await ctx.db.insert("financeApplications", {
      orgId, quoteId, customerId, vehicleId, salespersonId: actorId, status: "APPROVED", dealNumber: 6, createdAt: Date.now(), updatedAt: Date.now(),
    });
    return { applicationId };
  });
  const custodyId = await asActor.mutation(api.financeDealCosts.openDealCustody, {
    idempotencyKey: `open-${suffix}`, orgId, applicationId, userId: custodianId, issuedMinor: AMOUNT, method: "CASH", occurredAt: NOV_19,
  });
  const feeId = await asActor.mutation(api.financeDealCosts.recordDealFee, {
    expectedCurrency: "JOD", idempotencyKey: `fee-${suffix}`, orgId, applicationId,
    feeType: "FINANCE_COMPANY_FEE", paidBy: "EMPLOYEE", paidTo: "FINANCE_COMPANY",
    accountingTreatment: "FINANCE_COMPANY_COMMISSION", deductedFromSettlement: false,
    actualAmountMinor: AMOUNT, custodyId, paidAt: NOV_19,
  });
  await asActor.mutation(api.financeDealCosts.reconcileDealCustody, { idempotencyKey: `rec-${suffix}`, orgId, custodyId, notes: "Matches the receipt." });
  await asActor.mutation(api.applications.cancelApplication, { orgId, applicationId, idempotencyKey: `cancel-${suffix}` });

  const pinned = await t.run(async (ctx) => {
    const entry = (await ctx.db.query("financeDealCustodyEntries").withIndex("by_custody", (q) => q.eq("custodyId", custodyId)).collect())[0];
    const fee = (await ctx.db.get(feeId))!;
    const eventOf = async (sourceType: string, sourceId: string) =>
      (await ctx.db.query("accountingEvents").withIndex("by_org_source", (q) => q.eq("orgId", orgId).eq("sourceType", sourceType).eq("sourceId", sourceId)).collect())[0];
    const feeEvent = await eventOf("financeDealFees", feeId);
    const issueEvent = await eventOf("financeDealCustodyEntries", entry._id);
    const numberOf = async (e: typeof feeEvent) => (await ctx.db.get(e.journalEntryId!))!.journalNumber;
    return {
      entryId: entry._id, version: fee.custodyPosted!.version, feeEventId: feeEvent._id, issueEventId: issueEvent._id,
      feeJournalNumber: await numberOf(feeEvent), issueJournalNumber: await numberOf(issueEvent),
    };
  });
  const target: CorrectionTarget = {
    label: "D-000006", applicationId, feeId, custodyId, entryId: pinned.entryId, amountMinor: AMOUNT, finalized: false,
    pins: {
      dealNumber: 6, feeVersion: pinned.version, feeEventId: pinned.feeEventId, issueEventId: pinned.issueEventId,
      feeJournalNumber: pinned.feeJournalNumber, issueJournalNumber: pinned.issueJournalNumber,
    },
  };
  const policy: DatedPolicy = {
    confirm: "SCRUM-1076", accountingDateMs: NOV_30, originalAccountingDateMs: NOV_19,
    period: { fiscalYear: 2026, periodNumber: 11, startMs: Date.UTC(2026, 10, 1), endMs: Date.UTC(2026, 10, 30, 23, 59, 59, 999) },
    allowedUtcMonths: ["2026-11", "2026-12"], ownerUserId: actorId, currency: "JOD",
  };
  // October closes behind the postings; the clock moves to the correction day.
  await t.run((ctx) => ctx.db.patch(octPeriodId, { status: "CLOSED" }));
  vi.setSystemTime(new Date(DEC_01));
  return { t, orgId, actorId, custodianId, otherOwnerId, noFinanceId, octPeriodId, novPeriodId, target, policy, asActor };
}

type Args = Parameters<typeof applyCorrection>[1];
export const datedArgs = (w: World6, extra: Partial<Args> = {}): Args => ({
  orgId: w.orgId as string, actorId: w.actorId, targets: [w.target], reason: SCRUM1076_REASON, now: Date.now(),
  expectedUtcMonth: SCRUM987_EXPECTED_UTC_MONTH, dated: w.policy, ...extra,
});
export const applyDated = (w: World6, extra: Partial<Args> = {}) => w.t.run((ctx) => applyCorrection(ctx, datedArgs(w, extra)));
export const planDated = (w: World6, extra: Partial<Args> = {}) => w.t.run((ctx) => planCorrection(ctx, datedArgs(w, extra)));

export const allTables = Object.keys(schema.tables);

/** Net debit-positive movement per system key in this org, restricted to one period (or all). */
export async function net6(w: World6, periodId?: Id<"accountingPeriods">): Promise<Record<string, number>> {
  return await w.t.run(async (ctx) => {
    const keyByAccount = new Map<string, string>();
    for (const a of await ctx.db.query("chartOfAccounts").withIndex("by_org", (q) => q.eq("orgId", w.orgId)).collect()) if (a.systemKey) keyByAccount.set(a._id, a.systemKey);
    const totals: Record<string, number> = {};
    for (const entry of (await ctx.db.query("journalEntries").collect()).filter((e) => e.orgId === w.orgId)) {
      if (periodId !== undefined && entry.periodId !== periodId) continue;
      for (const l of await ctx.db.query("journalLines").withIndex("by_journal_entry", (q) => q.eq("journalEntryId", entry._id)).collect()) {
        const key = keyByAccount.get(l.accountId);
        if (key) totals[key] = (totals[key] ?? 0) + l.debitMinor - l.creditMinor;
      }
    }
    return totals;
  });
}
export const nz6 = (r: Record<string, number>, key: string) => r[key] ?? 0;

/** Every journal line of this org with its entry, for date and shape assertions. */
export const linesOf = (w: World6) => w.t.run(async (ctx) => {
  const out: Array<{ number: string; status: string; periodId?: Id<"accountingPeriods">; entryDate: number; lineDate: number; key: string; debit: number; credit: number; reversalOf?: string }> = [];
  const keyByAccount = new Map<string, string>();
  for (const a of await ctx.db.query("chartOfAccounts").withIndex("by_org", (q) => q.eq("orgId", w.orgId)).collect()) if (a.systemKey) keyByAccount.set(a._id, a.systemKey);
  for (const entry of (await ctx.db.query("journalEntries").collect()).filter((e) => e.orgId === w.orgId)) {
    for (const l of await ctx.db.query("journalLines").withIndex("by_journal_entry", (q) => q.eq("journalEntryId", entry._id)).collect()) {
      out.push({
        number: entry.journalNumber, status: entry.status, periodId: entry.periodId, entryDate: entry.accountingDate, lineDate: l.accountingDate,
        key: keyByAccount.get(l.accountId) ?? "?", debit: l.debitMinor, credit: l.creditMinor, reversalOf: entry.reversalOfJournalEntryId,
      });
    }
  }
  return out;
});

export const runWrappedRef =makeFunctionReference<"mutation", {
  actorId: Id<"users">; mode: "rehearse" | "apply"; orgId: string; targets: unknown; now: number; expectedUtcMonth: string;
  reason: string; dated: unknown;
}, { alreadyApplied: boolean; targets: unknown[] }>("__scrum1076WrappedHarness:runWrapped");
/** Through the PRODUCTION internalMutation builder, so the production triggers fire exactly as in `applyScrum987`. */
export const wrappedDated = (w: World6, mode: "rehearse" | "apply" = "apply", extra: Partial<Args> = {}) => {
  const a = datedArgs(w, extra);
  return w.t.mutation(runWrappedRef, {
    actorId: a.actorId, mode, orgId: a.orgId, targets: a.targets, now: a.now, expectedUtcMonth: a.expectedUtcMonth, reason: a.reason, dated: a.dated,
  });
};

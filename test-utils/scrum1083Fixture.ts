// SCRUM-1083 shared fixture: an organisation with the default chart, an owner, and the two periods of the close
// (2026-11 = period 2 and 2026-12 = period 3 of a fiscal year that starts in October), both open. The one-time modules
// (pinned org id) are replaced by live vi.mock getters in the test files; the production constants are never edited.
import { makeFunctionReference } from "convex/server";
import schema from "../convex/schema";
import { api } from "../convex/_generated/api";
import type { Id } from "../convex/_generated/dataModel";
import { ALL_PERMISSIONS } from "../convex/utils/permissions";
import { convexTestWithComponents } from "./convexTest";

export type TestConvex = ReturnType<typeof convexTestWithComponents<typeof schema>>;
export const NOV_START = Date.UTC(2026, 10, 1);
export const NOV_END = Date.UTC(2026, 10, 30, 23, 59, 59, 999);
export const DEC_START = Date.UTC(2026, 11, 1);
export const DEC_END = Date.UTC(2026, 11, 31, 23, 59, 59, 999);
/** The day the door runs: after the pinned December date of E13 (2026-12-01T23:00:43.640Z). */
export const DEC_2_NOON = Date.UTC(2026, 11, 2, 9, 0, 0);

export interface CloseWorld {
  t: TestConvex;
  orgId: Id<"organizations">;
  ownerId: Id<"users">;
  asOwner: ReturnType<TestConvex["withIdentity"]>;
  novPeriodId: Id<"accountingPeriods">;
  decPeriodId: Id<"accountingPeriods">;
}

export const HARNESS_MODULES = {
  "./__scrum1083WrappedHarness.ts": () => import("./scrum1083WrappedHarness"),
};

export async function seedCloseWorld(modules: Record<string, () => Promise<unknown>>, suffix: string): Promise<CloseWorld> {
  const t = convexTestWithComponents(schema, modules);
  const orgId = await t.run((ctx) => ctx.db.insert("organizations", { name: `S1083 ${suffix}`, createdAt: Date.now() }));
  await t.run((ctx) => ctx.db.insert("subscriptions", { orgId, plan: "professional", status: "active", createdAt: Date.now(), updatedAt: Date.now() }));
  const ownerId = await t.run((ctx) => ctx.db.insert("users", { clerkId: `s1083_owner_${suffix}`, email: `owner${suffix}@x.com`, name: "owner" }));
  const ownerRole = await t.run((ctx) => ctx.db.insert("roles", { orgId, name: "OWNER", permissions: ALL_PERMISSIONS, isSystemOwnerRole: true }));
  await t.run((ctx) => ctx.db.insert("memberships", { orgId, userId: ownerId, roleId: ownerRole }));
  await t.run((ctx) => ctx.db.insert("orgSettings", { orgId, currency: "JOD", currencySymbol: "JD", enabledPaymentTypes: ["CASH"] }));
  const asOwner = t.withIdentity({ subject: `s1083_owner_${suffix}` });
  await asOwner.mutation(api.chartOfAccounts.initialize, { orgId });
  await asOwner.mutation(api.accountingPeriods.create, { orgId, fiscalYear: 2026, periodNumber: 2, startDate: NOV_START, endDate: NOV_END, openImmediately: true });
  await asOwner.mutation(api.accountingPeriods.create, { orgId, fiscalYear: 2026, periodNumber: 3, startDate: DEC_START, endDate: DEC_END, openImmediately: true });
  const periods = await t.run((ctx) => ctx.db.query("accountingPeriods").collect());
  return {
    t, orgId, ownerId, asOwner,
    novPeriodId: periods.find((p) => p.periodNumber === 2)!._id,
    decPeriodId: periods.find((p) => p.periodNumber === 3)!._id,
  };
}

export const postEventRef = makeFunctionReference<"mutation", {
  orgId: Id<"organizations">; eventType: string; sourceType: string; sourceId: string; eventVersion: number; accountingDate: number;
  currency: string; idempotencyKey: string; payload: unknown; actorId: Id<"users">;
}, unknown>("__scrum1083WrappedHarness:postEvent");
export const ensure1910Ref = makeFunctionReference<"mutation", { orgId: Id<"organizations">; actorId: Id<"users"> }, string>("__scrum1083WrappedHarness:ensure1910");
export const reverseDirectRef = makeFunctionReference<"mutation", {
  orgId: Id<"organizations">; originalEventId: Id<"accountingEvents">; reversalDate: number; actorId: Id<"users">; key: string;
}, unknown>("__scrum1083WrappedHarness:reverseDirect");
export const reverseWorkflowRef = makeFunctionReference<"mutation", {
  orgId: Id<"organizations">; sourceType: string; sourceId: string; eventType: string; eventVersion?: number; reversalDate: number;
  actorId: Id<"users">; key: string;
}, unknown>("__scrum1083WrappedHarness:reverseWorkflow");

/** Debit minus credit per system key over the posted journal lines of the organisation up to `asOf` (inclusive). */
export async function netBySystemKey(w: CloseWorld, asOf = Number.MAX_SAFE_INTEGER): Promise<Record<string, number>> {
  return await w.t.run(async (ctx) => {
    const accounts = await ctx.db.query("chartOfAccounts").withIndex("by_org", (q) => q.eq("orgId", w.orgId)).collect();
    const key = new Map(accounts.map((a) => [String(a._id), a.systemKey ?? a.code] as const));
    const out: Record<string, number> = {};
    const journals = await ctx.db.query("journalEntries").withIndex("by_org", (q) => q.eq("orgId", w.orgId)).collect();
    for (const journal of journals) {
      if (journal.status !== "POSTED" && journal.status !== "REVERSED") continue;
      if (journal.accountingDate > asOf) continue;
      const lines = await ctx.db.query("journalLines").withIndex("by_journal_entry", (q) => q.eq("journalEntryId", journal._id)).collect();
      for (const line of lines) out[key.get(String(line.accountId)) ?? "?"] = (out[key.get(String(line.accountId)) ?? "?"] ?? 0) + line.debitMinor - line.creditMinor;
    }
    return out;
  });
}

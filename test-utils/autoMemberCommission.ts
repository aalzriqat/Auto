// SCRUM-778 (owner ruling c23819): an organisation that never stored a commission mode is MANUAL, so a test whose
// premise is an AUTOMATICALLY decided commission must store AUTO_MEMBER explicitly. These helpers are that one
// explicit opt-in, shared so each suite states it on a line it already had.
import type { Id } from "../convex/_generated/dataModel";
import { api } from "../convex/_generated/api";
import type { TestConvex } from "convex-test";
import type schema from "../convex/schema";

type Harness = TestConvex<typeof schema>;

/** An `orgSettings` insert row, with AUTO_MEMBER stored only when the caller asks (omitted = never chosen). */
export function withCommissionMode<Row extends object>(row: Row, mode?: "AUTO_MEMBER"): Row & { commissionMode?: "AUTO_MEMBER" } {
  return mode ? { ...row, commissionMode: mode } : row;
}

/** After a seed: store AUTO_MEMBER on the seeded organisation's settings row, inserting a minimal row if none exists. */
export async function withAutoMemberCommission<Seeded extends { orgId: Id<"organizations"> }>(
  t: Harness,
  seeded: Promise<Seeded>,
): Promise<Seeded> {
  const s = await seeded;
  await t.run(async (ctx) => {
    const row = await ctx.db.query("orgSettings").withIndex("by_org", (q) => q.eq("orgId", s.orgId)).unique();
    if (row) await ctx.db.patch(row._id, { commissionMode: "AUTO_MEMBER" });
    else await ctx.db.insert("orgSettings", { orgId: s.orgId, currency: "USD", currencySymbol: "$", enabledPaymentTypes: ["CASH"], commissionMode: "AUTO_MEMBER" });
  });
  return s;
}

/** Owner-chosen AUTO_MEMBER (the audited writer) plus the owner member's rate, for a seeded financed-deal org. */
export async function setOwnerAutomaticCommission(
  s: {
    t: Harness;
    orgId: Id<"organizations">;
    owner: { userId: Id<"users">; as: { mutation: (fn: typeof api.orgSettings.setCommissionMode, args: { orgId: Id<"organizations">; commissionMode: "AUTO_MEMBER" }) => Promise<unknown> } };
  },
  percent: number,
): Promise<void> {
  await s.owner.as.mutation(api.orgSettings.setCommissionMode, { orgId: s.orgId, commissionMode: "AUTO_MEMBER" });
  await s.t.run(async (ctx) => {
    const membership = (await ctx.db.query("memberships").collect()).find((m) => m.orgId === s.orgId && m.userId === s.owner.userId)!;
    await ctx.db.patch(membership._id, { commissionRate: percent });
  });
}

import { v } from "convex/values";
// The PRODUCTION builder: its ctx.db is wrapOwnNumberDB(ctx, aggregateTriggers), exactly what applyScrum987 receives.
// Test-only: lives outside convex/ so it is never deployed.
import { internalMutation } from "../convex/functions";
import { runScrum987 } from "../convex/scrum987CancelledDealReversal";

import { applyPlanned } from "../convex/scrum987CancelledDealReversal";
import { planCorrection } from "../convex/utils/scrum987Inspection";

/**
 * M3: proves the planner, then breaks the period, then runs the write path with the (now stale) plan. The read-back
 * must throw; the whole mutation, including the sabotage, rolls back.
 */
export const runForced = internalMutation({
  args: {
    actorId: v.id("users"),
    orgId: v.string(),
    targets: v.any(),
    now: v.number(),
    expectedUtcMonth: v.string(),
    reason: v.string(),
    dated: v.any(),
    sabotage: v.union(v.literal("CLOSED"), v.literal("NO_PERIOD")),
  },
  returns: v.any(),
  handler: async (ctx, { sabotage, ...args }) => {
    const plan = await planCorrection(ctx, args);
    if (plan.kind !== "READY") throw new Error(`the plan was ${plan.kind}, not READY`);
    await ctx.db.patch(plan.periodId, sabotage === "CLOSED" ? { status: "CLOSED" } : { startDate: Date.UTC(2020, 0, 1), endDate: Date.UTC(2020, 0, 31) });
    return await applyPlanned(ctx, plan, args);
  },
});

export const runWrapped =internalMutation({
  args: {
    actorId: v.id("users"),
    mode: v.union(v.literal("rehearse"), v.literal("apply")),
    orgId: v.string(),
    targets: v.any(),
    now: v.number(),
    expectedUtcMonth: v.string(),
    reason: v.string(),
    dated: v.any(),
  },
  returns: v.any(),
  handler: async (ctx, args) => await runScrum987(ctx, args),
});

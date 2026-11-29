import { v } from "convex/values";
// The PRODUCTION builder: its ctx.db is wrapOwnNumberDB(ctx, aggregateTriggers), exactly what applyScrum1019 receives.
// Test-only: lives outside convex/ so it is never deployed.
import { internalMutation } from "../convex/functions";
import { reverseEventIfPosted } from "../convex/accounting/workflow/reversal";
import { reverseAccountingEvent } from "../convex/accounting/reversals";
import { runScrum1019 } from "../convex/scrum1019PostCutoverCorrection";

export const runWrapped = internalMutation({
  args: {
    actorId: v.id("users"),
    mode: v.union(v.literal("rehearse"), v.literal("apply")),
    direction: v.union(v.literal("apply"), v.literal("undo")),
    itemIds: v.array(v.string()),
    now: v.number(),
  },
  returns: v.any(),
  handler: async (ctx, args) => await runScrum1019(ctx, args),
});

/** The direct generic reversal door, on the production builder. */
export const reverseDirect = internalMutation({
  args: { orgId: v.id("organizations"), originalEventId: v.id("accountingEvents"), reversalDate: v.number(), actorId: v.id("users"), key: v.string() },
  returns: v.any(),
  handler: async (ctx, a) => await reverseAccountingEvent(ctx, {
    orgId: a.orgId, originalEventId: a.originalEventId, reversalDate: a.reversalDate, reason: "test", actorId: a.actorId, idempotencyKey: a.key,
  }),
});

/** The workflow (deferred-capable) reversal door, on the production builder. */
export const reverseWorkflow = internalMutation({
  args: {
    orgId: v.id("organizations"), sourceType: v.string(), sourceId: v.string(), eventType: v.string(), eventVersion: v.optional(v.number()),
    reversalDate: v.number(), actorId: v.id("users"), key: v.string(),
  },
  returns: v.any(),
  handler: async (ctx, a) => await reverseEventIfPosted(ctx, {
    orgId: a.orgId, sourceType: a.sourceType, sourceId: a.sourceId, eventType: a.eventType as never, eventVersion: a.eventVersion,
    reversalDate: a.reversalDate, reason: "test", actorId: a.actorId, reversalIdempotencyKey: a.key, pendingPostIdempotencyKey: `pending_${a.key}`,
  }),
});

import { v } from "convex/values";
// The PRODUCTION builder: its ctx.db is wrapOwnNumberDB(ctx, aggregateTriggers), exactly what the SCRUM-1083 door receives.
// Test-only: lives outside convex/ so it is never deployed.
import { internalMutation } from "../convex/functions";
import { postAccountingEvent } from "../convex/accounting/postingEngine";
import { reverseEventIfPosted } from "../convex/accounting/workflow/reversal";
import { reverseAccountingEvent } from "../convex/accounting/reversals";
import { ensureCloseDifferenceAccount } from "../convex/accounting/closeDifferenceAccount";
import { recordRegisteredPartnerMovement } from "../convex/utils/partnerMovementRecord";
import {
  hookCommissionAccrued, hookCommissionAdjusted, hookDealCommissionLineAccrued, hookEmployeeAdvancePaid, hookEmployeeAdvanceRecovered,
  hookPayrollAccrued, hookPayrollPaid,
} from "../convex/accounting/workflowHooks";

/** Posts one command through the engine on the production builder. */
export const postEvent = internalMutation({
  args: {
    orgId: v.id("organizations"), eventType: v.string(), sourceType: v.string(), sourceId: v.string(), eventVersion: v.number(),
    accountingDate: v.number(), currency: v.string(), idempotencyKey: v.string(), payload: v.any(), actorId: v.id("users"),
  },
  returns: v.any(),
  handler: async (ctx, a) => await postAccountingEvent(ctx, {
    orgId: a.orgId, eventType: a.eventType, sourceType: a.sourceType, sourceId: a.sourceId, eventVersion: a.eventVersion,
    accountingDate: a.accountingDate, occurredAt: a.accountingDate, currency: a.currency, idempotencyKey: a.idempotencyKey,
    payload: a.payload as Record<string, unknown>, actorId: a.actorId,
  }),
});

/** Creates account 1910 for the organisation (the door does this itself). */
export const ensure1910 = internalMutation({
  args: { orgId: v.id("organizations"), actorId: v.id("users") },
  returns: v.string(),
  handler: async (ctx, a) => await ensureCloseDifferenceAccount(ctx, a.orgId, a.actorId),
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

/** The production domain hooks the door's baseline needs (commission accruals, advance issuances), on the production builder. */
export const seedHook = internalMutation({
  args: { kind: v.string(), args: v.any() },
  returns: v.null(),
  handler: async (ctx, a) => {
    const x = a.args as Record<string, never>;
    if (a.kind === "saleAccrued") await hookCommissionAccrued(ctx, x as never);
    else if (a.kind === "lineAccrued") await hookDealCommissionLineAccrued(ctx, x as never);
    else if (a.kind === "saleAdjusted") await hookCommissionAdjusted(ctx, x as never);
    else if (a.kind === "advancePaid") await hookEmployeeAdvancePaid(ctx, x as never);
    else if (a.kind === "advanceRecovered") await hookEmployeeAdvanceRecovered(ctx, x as never);
    else if (a.kind === "payrollAccrued") await hookPayrollAccrued(ctx, x as never);
    else if (a.kind === "payrollPaid") await hookPayrollPaid(ctx, x as never);
    else throw new Error(`unknown hook ${a.kind}`);
    return null;
  },
});

/** One reviewed partner movement, on the production builder. */
export const recordPartner = internalMutation({
  args: { orgId: v.id("organizations"), itemId: v.string(), actorId: v.id("users") },
  returns: v.string(),
  handler: async (ctx, a) => String(await recordRegisteredPartnerMovement(ctx, a.orgId, a.itemId, a.actorId)),
});

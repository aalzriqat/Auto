import { ConvexError, v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx, QueryCtx } from "./_generated/server";
// Read-only builder: it cannot write, so it may come from the raw module.
import { internalQuery } from "./_generated/server";
// The WRAPPED builder, never the raw one: its ctx.db fires the aggregate triggers (aggregateWiring.test.ts enforces it).
import { internalMutation } from "./functions";
import { postAccountingEvent } from "./accounting/postingEngine";
import { computeVehicleInventoryReconciliation } from "./utils/supplierPaymentsReconciliation";
import { writeAuditLog } from "./utils/auditLog";
import { AppErrorCode } from "./utils/errors";
import { isSystemOwnerRole } from "./utils/permissions";
import { refuse } from "./utils/scrum1019Inspection";
import { ESTAR_RETIRED_EVENT, ESTAR_RETIRED_SOURCE, ESTAR_RETIRED_VERSION, estarRetiredKey } from "./utils/scrum1082EstarPayload";
import { estarLedger, estarProblems, type EstarLedger } from "./utils/scrum1082Inspection";
import { SCRUM1082_CURRENCY, SCRUM1082_ORG_ID, SCRUM1082_OWNER_ID, SCRUM1082_TARGETS } from "./utils/scrum1082Targets";
import { requireOrgMember } from "./utils/tenancy";

/**
 * SCRUM-1082 (ONE-TIME, removable): retires the duplicated E-Star opening row of one organisation. The operator runs `planScrum1082`
 * (reads only, full inventory tie-out), then `applyScrum1082` with mode "rehearse" (does every write and the read-back, then throws,
 * rolling EVERYTHING back) and, once the owner has seen the rehearsal, mode "apply". Every figure comes from the reviewed pins, never
 * from the caller. The rehearsal throws and is never wrapped in a catch: Convex commits a caught exception.
 * Design record: docs/adr/2026-12-07-scrum1082-estar-duplicate-opening-retired.md.
 */
export interface Scrum1082Result {
  mode: "rehearse" | "apply";
  alreadyApplied: boolean;
  eventId: string | null;
  journalNumber: string | null;
  /** Signed (debit minus credit) balances at the end of November, before and after. */
  before: EstarLedger;
  after: EstarLedger;
}

async function loadOrg(ctx: Pick<QueryCtx, "db">): Promise<Doc<"organizations">> {
  const id = ctx.db.normalizeId("organizations", SCRUM1082_ORG_ID);
  const org = id === null ? null : await ctx.db.get(id);
  return org ?? refuse("SCRUM-1082: the pinned organization does not exist in this deployment.");
}

async function requireDoorActor(ctx: MutationCtx, org: Doc<"organizations">, actorId: Id<"users">): Promise<Doc<"users">> {
  const user = await ctx.db.get(actorId);
  if (user === null) return refuse("SCRUM-1082: the actor does not exist.");
  if (user.disabled) return refuse("SCRUM-1082: the actor's account is disabled.");
  if (org.suspended) return refuse("SCRUM-1082: the organization is suspended.");
  if (String(actorId) !== SCRUM1082_OWNER_ID) return refuse("SCRUM-1082: the actor is not the pinned owner.");
  const membership = await requireOrgMember(ctx, org._id, actorId, AppErrorCode.FORBIDDEN, "SCRUM-1082: the actor is not a member of this organization.");
  if (membership.impersonationGrantId !== undefined) return refuse("SCRUM-1082: an impersonation membership cannot run the retirement.");
  const role = await ctx.db.get(membership.roleId);
  if (role === null || role.isDeleted || role.orgId !== org._id || !isSystemOwnerRole(role)) return refuse("SCRUM-1082: the actor is not an owner of this organization.");
  return user;
}

/** The retirement event of the pinned row, when POSTED. Reads one event by its key. */
async function retirementEvent(ctx: Pick<QueryCtx, "db">, orgId: Id<"organizations">): Promise<Doc<"accountingEvents"> | null> {
  const event = await ctx.db.query("accountingEvents").withIndex("by_org_idempotency", (q) => q.eq("orgId", orgId).eq("idempotencyKey", estarRetiredKey(SCRUM1082_TARGETS.retired.vehicleId))).first();
  return event !== null && event.status === "POSTED" ? event : null;
}

async function journalNumberOf(ctx: Pick<QueryCtx, "db">, event: Doc<"accountingEvents">): Promise<string | null> {
  const journal = event.journalEntryId === undefined ? null : await ctx.db.get(event.journalEntryId);
  return journal?.journalNumber ?? null;
}

/** The whole door in one transaction. Returns the result; the wrapper decides whether it commits. */
export async function runScrum1082(ctx: MutationCtx, args: { actorId: Id<"users">; confirm: string; mode: "rehearse" | "apply" }): Promise<Scrum1082Result> {
  if (args.confirm !== "SCRUM-1082") return refuse('SCRUM-1082: pass confirm "SCRUM-1082" to run the retirement.');
  const org = await loadOrg(ctx);
  const actor = await requireDoorActor(ctx, org, args.actorId);
  const T = SCRUM1082_TARGETS;
  const vehicleId = ctx.db.normalizeId("vehicles", T.retired.vehicleId) ?? refuse("SCRUM-1082: row A is not an id of this deployment.");
  const existing = await retirementEvent(ctx, org._id);
  const row = await ctx.db.get(vehicleId);
  if (existing !== null || row?.status === "ARCHIVED") {
    // Already applied: both halves must stand and the ledger must read back exactly. A half-applied state refuses; nothing is written.
    if (existing === null || row?.status !== "ARCHIVED") return refuse("SCRUM-1082: the retirement is partly applied (the event or the archived row exists, not both); nothing was written.");
    const drift = await estarProblems(ctx, org._id, "after");
    if (drift.length > 0) return refuse("SCRUM-1082: the retirement is applied but the books differ from the pins.", drift);
    const after = await estarLedger(ctx, org._id, T.readAt);
    return { mode: args.mode, alreadyApplied: true, eventId: String(existing._id), journalNumber: await journalNumberOf(ctx, existing), before: after, after };
  }
  const problems = await estarProblems(ctx, org._id, "before");
  if (problems.length > 0) return refuse("SCRUM-1082: the baseline differs from the pinned production state; nothing was written.", problems);
  const before = await estarLedger(ctx, org._id, T.readAt);
  const posted = await postAccountingEvent(ctx, {
    orgId: org._id, eventType: ESTAR_RETIRED_EVENT, sourceType: ESTAR_RETIRED_SOURCE, sourceId: T.retired.vehicleId, eventVersion: ESTAR_RETIRED_VERSION,
    accountingDate: T.accountingDate, occurredAt: T.accountingDate, currency: SCRUM1082_CURRENCY, idempotencyKey: estarRetiredKey(T.retired.vehicleId),
    payload: { retiredVehicleId: T.retired.vehicleId, keptVehicleId: T.kept.vehicleId, a1EventId: T.a1.eventId, amountMinor: T.amountMinor, accountingDate: T.accountingDate },
    actorId: actor._id,
  });
  if (posted.eventId === null || posted.journalEntryId === null || posted.alreadyPosted) return refuse("SCRUM-1082: the retirement was not posted as a new journal.");
  // Row A leaves stock: status, updatedAt and updatedBy only. ARCHIVED, never deleted (a deleted row breaks the opening allocation readback).
  await ctx.db.patch(vehicleId, { status: "ARCHIVED", updatedAt: Date.now(), updatedBy: actor._id });
  const drift = await estarProblems(ctx, org._id, "after");
  const after = await estarLedger(ctx, org._id, T.readAt);
  if (after.cashMinor !== before.cashMinor) drift.push("cash on hand moved");
  if (drift.length > 0) return refuse("SCRUM-1082: read-back failed; the books differ from the pins. Rolled back.", drift);
  const journal = await ctx.db.get(posted.journalEntryId);
  const summary: Scrum1082Result = { mode: args.mode, alreadyApplied: false, eventId: String(posted.eventId), journalNumber: journal?.journalNumber ?? null, before, after };
  await writeAuditLog(ctx, actor, {
    action: "SCRUM1082_ESTAR_RETIRED", targetTable: "accountingEvents", targetId: String(posted.eventId), orgId: org._id,
    before: { retiredVehicleStatus: "AVAILABLE", ...before }, after: { mode: args.mode, retiredVehicleStatus: "ARCHIVED", journalNumber: summary.journalNumber, ...after },
  });
  // The rehearsal must END IN A THROW: it is the rollback. It is never inside a try/catch (a caught exception commits).
  if (args.mode === "rehearse") throw new ConvexError({ code: "SCRUM1082_REHEARSAL_ROLLED_BACK", result: JSON.parse(JSON.stringify(summary)) as Record<string, never> });
  return summary;
}

/** Reads only: every pin against the live rows (with the whole inventory tie-out), the signed balances before and after, and whether it was applied. */
export const planScrum1082 = internalQuery({
  args: { confirm: v.string() },
  returns: v.any(),
  handler: async (ctx, args) => {
    if (args.confirm !== "SCRUM-1082") return refuse('SCRUM-1082: pass confirm "SCRUM-1082".');
    const org = await loadOrg(ctx);
    const event = await retirementEvent(ctx, org._id);
    const T = SCRUM1082_TARGETS;
    const ledger = await estarLedger(ctx, org._id, T.readAt);
    const problems = await estarProblems(ctx, org._id, event === null ? "before" : "after");
    // The whole inventory-vs-ledger tie-out (the report the owner reads) joins the plan only: it is too heavy for the transaction that writes.
    if (!(await computeVehicleInventoryReconciliation(ctx, org._id, undefined)).isReconciled) problems.push("the inventory-vs-ledger tie-out does not reconcile");
    return {
      orgId: String(org._id), alreadyApplied: event !== null, problems, ledgerNow: ledger, pinnedBefore: T.before,
      ledgerAfterApply: event === null ? { ...ledger, inventoryMinor: ledger.inventoryMinor - T.amountMinor, suspenseMinor: ledger.suspenseMinor + T.amountMinor } : ledger,
      entry: { debit: "Opening Balance Suspense (1900)", credit: "Vehicle Inventory (1400), vehicle A", amountMinor: T.amountMinor, accountingDate: T.accountingDate },
    };
  },
});

export const applyScrum1082 = internalMutation({
  args: { actorId: v.id("users"), confirm: v.string(), mode: v.union(v.literal("rehearse"), v.literal("apply")) },
  returns: v.any(),
  handler: async (ctx, args) => await runScrum1082(ctx, args),
});

import { ConvexError, v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx, QueryCtx } from "./_generated/server";
// Read-only builder: it cannot write, so it may come from the raw module.
import { internalQuery } from "./_generated/server";
// The WRAPPED builder, never the raw one: its ctx.db fires the aggregate triggers (aggregateWiring.test.ts enforces it).
import { internalMutation } from "./functions";
import { ensureCloseDifferenceAccount } from "./accounting/closeDifferenceAccount";
import { postAccountingEvent } from "./accounting/postingEngine";
import { isPostableNow } from "./accounting/workflowHooks";
import { checkPostingAllowed } from "./utils/postingPeriod";
import { recordRegisteredPartnerMovement } from "./utils/partnerMovementRecord";
import { writeAuditLog } from "./utils/auditLog";
import { isSystemOwnerRole } from "./utils/permissions";
import { requireOrgMember } from "./utils/tenancy";
import { AppErrorCode } from "./utils/errors";
import { OPENING_PAYABLE_INCREASE_EVENT, OPENING_PAYABLE_INCREASE_SOURCE, OPENING_PAYABLE_INCREASE_VERSION, openingPayableIncreaseKey } from "./utils/openingPayableIncreasePayload";
import { boundedRows } from "./utils/scrum1083DoorReads";
import { refuse } from "./utils/scrum1019Inspection";
import { baselineProblems } from "./utils/scrum1083DoorChecks";
import { pinnedPeriodIdFor } from "./utils/scrum1083DoorPeriods";
import { accrualAndIssuanceProblems, owedCommissionProblems, payrollBaselineProblems, postedEvent, requirePosted, type Writer } from "./utils/scrum1083DoorPayroll";
import { createRunAndAccruals, issueNewAdvance, payItems, recordDirectRecovery, recordPayslipRecoveries, stampWaivedSale } from "./utils/scrum1083DoorPayrollWrites";
import { type PostedMarker, readBack, untouchedSnapshot, type ReadBackResult } from "./utils/scrum1083DoorReadBack";
import { SCRUM1083_DOOR } from "./utils/scrum1083DoorTargets";
import { SCRUM1083_CLOSE_EVENT, SCRUM1083_CLOSE_SOURCE, SCRUM1083_CLOSE_VERSION, closeEntryKey } from "./utils/scrum1083CloseEntryPayload";
import { closeEntries } from "./utils/scrum1083CloseEntries";
import {
  SCRUM1083_CURRENCY, SCRUM1083_ORG_ID, SCRUM1083_PAID_AT, SCRUM1083_PARTNER_MOVEMENTS, SCRUM1083_PAYABLE_INCREASE,
} from "./utils/scrum1083Targets";

/**
 * SCRUM-1083 (ONE-TIME, removable): the November 2026 close of one organisation. The operator runs `planScrum1083` (reads only), then
 * `applyScrum1083` with mode "rehearse" (does every write and the whole read-back, then throws, rolling EVERYTHING back) and, once the
 * owner has seen the rehearsal, mode "apply". Every figure comes from the reviewed pins, never from the caller. The rehearsal throws
 * and is never wrapped in a catch: Convex commits a caught exception. Design record: docs/adr/2026-12-02-scrum1083-november-2026-close.md.
 */
export interface Scrum1083Result {
  mode: "rehearse" | "apply";
  alreadyApplied: boolean;
  runId: string;
  entries: Array<{ key: string; journalNumber: string }>;
  readBack: ReadBackResult | null;
}

const PAID_AT = SCRUM1083_PAID_AT;
const CLOSE_IDS = ["E1", "E6", "E11", "E12", "E13"] as const;

async function requireDoorActor(ctx: MutationCtx, org: Doc<"organizations">, actorId: Id<"users">): Promise<Doc<"users">> {
  const user = await ctx.db.get(actorId);
  if (user === null) return refuse("SCRUM-1083: the actor does not exist.");
  if (user.disabled) return refuse("SCRUM-1083: the actor's account is disabled.");
  if (org.suspended) return refuse("SCRUM-1083: the organization is suspended.");
  if (String(actorId) !== SCRUM1083_DOOR.ownerId) return refuse("SCRUM-1083: the actor is not the pinned owner.");
  const membership = await requireOrgMember(ctx, org._id, actorId, AppErrorCode.FORBIDDEN, "SCRUM-1083: the actor is not a member of this organization.");
  if (membership.impersonationGrantId !== undefined) return refuse("SCRUM-1083: an impersonation membership cannot run the close.");
  const role = await ctx.db.get(membership.roleId);
  if (role === null || role.isDeleted || role.orgId !== org._id || !isSystemOwnerRole(role)) return refuse("SCRUM-1083: the actor is not an owner of this organization.");
  return user;
}

async function loadOrg(ctx: Pick<QueryCtx, "db">): Promise<Doc<"organizations">> {
  const id = ctx.db.normalizeId("organizations", SCRUM1083_ORG_ID);
  const org = id === null ? null : await ctx.db.get(id);
  return org ?? refuse("SCRUM-1083: the pinned organization does not exist in this deployment.");
}

async function systemAccountId(ctx: Pick<MutationCtx, "db">, orgId: Id<"organizations">, key: string): Promise<Id<"chartOfAccounts">> {
  const rows = await boundedRows(ctx.db.query("chartOfAccounts").withIndex("by_org", (q) => q.eq("orgId", orgId)), "chartOfAccounts");
  const row = rows.find((account) => account.systemKey === key && account.active);
  return row?._id ?? refuse(`SCRUM-1083: the system account ${key} is missing; the door never creates it.`);
}

async function postClose(ctx: MutationCtx, w: Writer, entryId: string, markers: PostedMarker[]): Promise<void> {
  const entry = closeEntries().find((row) => row.entryId === entryId) ?? refuse(`SCRUM-1083: close entry ${entryId} is not registered.`);
  await postAccountingEvent(ctx, {
    orgId: w.orgId, eventType: SCRUM1083_CLOSE_EVENT, sourceType: SCRUM1083_CLOSE_SOURCE, sourceId: entryId, eventVersion: SCRUM1083_CLOSE_VERSION,
    accountingDate: entry.accountingDate, occurredAt: entry.accountingDate, currency: SCRUM1083_CURRENCY, idempotencyKey: closeEntryKey(entryId),
    payload: entry, actorId: w.actor._id,
  });
  await mark(ctx, w.orgId, closeEntryKey(entryId), entry.accountingDate, markers);
}

async function mark(ctx: MutationCtx, orgId: Id<"organizations">, key: string, accountingDate: number, markers: PostedMarker[]): Promise<void> {
  const event = await requirePosted(ctx, orgId, key);
  const journal = event.journalEntryId === undefined ? null : await ctx.db.get(event.journalEntryId);
  if (journal === null) return refuse(`SCRUM-1083: ${key} has no journal.`);
  // The expected period comes from the owner-approved pins, never from the row just written (that would compare the period with itself).
  markers.push({ key, accountingDate, periodId: pinnedPeriodIdFor(accountingDate) });
}

async function movePartner(ctx: MutationCtx, w: Writer, itemId: string, markers: PostedMarker[]): Promise<void> {
  const rowId = await recordRegisteredPartnerMovement(ctx, w.orgId, itemId, w.actor._id);
  const row = await ctx.db.get(rowId);
  if (row === null) return refuse(`SCRUM-1083: partner movement ${itemId} was not recorded.`);
  // The hook keys its event `<event type>_<transaction id>` (accounting/workflow/partnerEquity.ts).
  const eventType = row.type === "DRAW" ? "partner_drew" : "profit_distributed";
  await mark(ctx, w.orgId, `${eventType}_${rowId}`, PAID_AT, markers);
}

/** E9: Haymon's 1,500.000 is added to his dues. The row is raised first, then the registry-proven increase event posts (it checks the row). */
async function raisePayable(ctx: MutationCtx, w: Writer, markers: PostedMarker[]): Promise<void> {
  const item = SCRUM1083_PAYABLE_INCREASE;
  const id = ctx.db.normalizeId("vehicleSupplierPayables", item.payableId) ?? refuse("SCRUM-1083: the payable is not an id of this deployment.");
  await ctx.db.patch(id, { amountDue: (item.baseAmountMinor + item.increaseMinor) / 1000, updatedAt: PAID_AT });
  await postAccountingEvent(ctx, {
    orgId: w.orgId, eventType: OPENING_PAYABLE_INCREASE_EVENT, sourceType: OPENING_PAYABLE_INCREASE_SOURCE, sourceId: item.payableId, eventVersion: OPENING_PAYABLE_INCREASE_VERSION,
    accountingDate: item.accountingDate, occurredAt: item.accountingDate, currency: SCRUM1083_CURRENCY, idempotencyKey: openingPayableIncreaseKey(item.payableId),
    payload: { itemId: item.itemId, payableId: item.payableId, openingDraftId: item.openingDraftId, openingRowKey: item.openingRowKey, increaseMinor: item.increaseMinor },
    actorId: w.actor._id,
  });
  await mark(ctx, w.orgId, openingPayableIncreaseKey(item.payableId), item.accountingDate, markers);
}

async function allProblems(ctx: MutationCtx, orgId: Id<"organizations">): Promise<string[]> {
  const problems = [...(await baselineProblems(ctx, orgId)), ...(await payrollBaselineProblems(ctx, orgId))];
  // payRun R3 (cash, no bank) is fixed by construction; R4: the period of the close date accepts a posting now, not a queued one.
  const allowed = await checkPostingAllowed(ctx, orgId, PAID_AT);
  if (!allowed.ok || !(await isPostableNow(ctx, orgId, PAID_AT))) problems.push("the period of the close date does not accept a posting");
  return problems;
}

/** All of E1..E13 in one transaction. Returns the result; the wrapper decides whether it commits. */
export async function runScrum1083(ctx: MutationCtx, args: { actorId: Id<"users">; confirm: string; mode: "rehearse" | "apply" }): Promise<Scrum1083Result> {
  if (args.confirm !== "SCRUM-1083") return refuse('SCRUM-1083: pass confirm "SCRUM-1083" to run the close.');
  const org = await loadOrg(ctx);
  const actor = await requireDoorActor(ctx, org, args.actorId);
  const w: Writer = { orgId: org._id, actor };
  const applied = await alreadyApplied(ctx, w.orgId);
  if (applied !== null) return { mode: args.mode, alreadyApplied: true, runId: applied, entries: [], readBack: null };
  const problems = await allProblems(ctx, w.orgId);
  if (problems.length > 0) return refuse("SCRUM-1083: the baseline differs from the pinned production state; nothing was written.", problems);

  const untouched = await untouchedSnapshot(ctx);
  const markers: PostedMarker[] = [];
  // E0: account 1910 is created here (never in the default chart); the income account must already exist.
  await ensureCloseDifferenceAccount(ctx, w.orgId, actor._id);
  await systemAccountId(ctx, w.orgId, "MISCELLANEOUS_INCOME");
  await systemAccountId(ctx, w.orgId, "GENERAL_EXPENSE");
  // E1: the waived placeholder commission leaves Commission Payable and is stamped paid, THEN the owed set must equal the pinned set (R2).
  await stampWaivedSale(ctx, w);
  await postClose(ctx, w, "E1", markers);
  const drift = await owedCommissionProblems(ctx, w.orgId);
  if (drift.length > 0) return refuse("SCRUM-1083: the owed commissions differ from the approved payslips (payRun R2).", drift);
  // E2, E3 (+R5/R6), E4, E5.
  const newAdvanceId = await issueNewAdvance(ctx, w);
  markers.push(...(await advanceMarker(ctx, w.orgId, newAdvanceId)));
  const { runId, items } = await createRunAndAccruals(ctx, w);
  for (const item of items) await mark(ctx, w.orgId, `payroll_accrued_${item.itemId}`, PAID_AT, markers);
  const unposted = await accrualAndIssuanceProblems(ctx, w.orgId, items);
  if (unposted.length > 0) return refuse("SCRUM-1083: an accrual or advance issuance behind the payment is not posted (payRun R5/R6).", unposted);
  await recordPayslipRecoveries(ctx, w, items, newAdvanceId);
  await payItems(ctx, w, runId, items);
  for (const item of items) await mark(ctx, w.orgId, `payroll_paid_${item.itemId}`, PAID_AT, markers);
  // E6, E7, E8, E9, E10, E11, E12, E13.
  await postClose(ctx, w, "E6", markers);
  await mark(ctx, w.orgId, await recordDirectRecovery(ctx, w), PAID_AT, markers);
  for (const m of SCRUM1083_PARTNER_MOVEMENTS.filter((row) => row.type === "PROFIT_DISTRIBUTION")) await movePartner(ctx, w, m.itemId, markers);
  await raisePayable(ctx, w, markers);
  for (const m of SCRUM1083_PARTNER_MOVEMENTS.filter((row) => row.type === "DRAW")) await movePartner(ctx, w, m.itemId, markers);
  for (const id of ["E11", "E12", "E13"]) await postClose(ctx, w, id, markers);
  // E14: read-back and audit.
  const result = await readBack(ctx, w.orgId, markers, untouched);
  const entries = await journalNumbers(ctx, w.orgId, markers);
  const summary: Scrum1083Result = { mode: args.mode, alreadyApplied: false, runId: String(runId), entries, readBack: result };
  await writeAuditLog(ctx, actor, { action: "SCRUM1083_NOVEMBER_CLOSE", targetTable: "payrollRuns", targetId: String(runId), orgId: w.orgId, after: { mode: args.mode, entries, profitMinor: result.profitMinor, cashAndBanksMinor: result.cashAndBanksMinor } });
  // The rehearsal must END IN A THROW: it is the rollback. It is never inside a try/catch (a caught exception commits).
  if (args.mode === "rehearse") throw new ConvexError({ code: "SCRUM1083_REHEARSAL_ROLLED_BACK", result: JSON.parse(JSON.stringify(summary)) as Record<string, never> });
  return summary;
}

async function advanceMarker(ctx: MutationCtx, orgId: Id<"organizations">, advanceId: Id<"employeeAdvances">): Promise<PostedMarker[]> {
  const markers: PostedMarker[] = [];
  await mark(ctx, orgId, `employee_advance_paid_${advanceId}`, PAID_AT, markers);
  return markers;
}

async function journalNumbers(ctx: MutationCtx, orgId: Id<"organizations">, markers: ReadonlyArray<PostedMarker>): Promise<Array<{ key: string; journalNumber: string }>> {
  const out: Array<{ key: string; journalNumber: string }> = [];
  for (const marker of markers) {
    const event = await ctx.db.query("accountingEvents").withIndex("by_org_idempotency", (q) => q.eq("orgId", orgId).eq("idempotencyKey", marker.key)).first();
    const journal = event?.journalEntryId === undefined ? null : await ctx.db.get(event.journalEntryId);
    out.push({ key: marker.key, journalNumber: journal?.journalNumber ?? "?" });
  }
  return out;
}

/** The close was already applied: every registered close entry is POSTED and the run is PAID. A partial marker state refuses. */
async function alreadyApplied(ctx: MutationCtx, orgId: Id<"organizations">): Promise<string | null> {
  let posted = 0;
  for (const id of CLOSE_IDS) if ((await postedEvent(ctx, orgId, closeEntryKey(id))) !== null) posted += 1;
  const t = SCRUM1083_DOOR.payroll;
  const run = (await boundedRows(ctx.db.query("payrollRuns").withIndex("by_org_period", (q) => q.eq("orgId", orgId).eq("periodYear", t.periodYear).eq("periodMonth", t.periodMonth)), "payrollRuns")).find((row) => row.status === "PAID");
  if (posted === 0 && run === undefined) return null;
  if (posted === CLOSE_IDS.length && run !== undefined) return String(run._id);
  return refuse("SCRUM-1083: the close is partly applied (some entries or the run exist, not all); nothing was written.");
}

/** Reads only: the baseline problems the apply would refuse on, and whether the close was already applied. */
export const planScrum1083 = internalQuery({
  args: { confirm: v.string() },
  returns: v.any(),
  handler: async (ctx, args) => {
    if (args.confirm !== "SCRUM-1083") return refuse('SCRUM-1083: pass confirm "SCRUM-1083".');
    const org = await loadOrg(ctx);
    const problems = [...(await baselineProblems(ctx, org._id)), ...(await payrollBaselineProblems(ctx, org._id))];
    const closed = (await ctx.db.query("accountingEvents").withIndex("by_org_idempotency", (q) => q.eq("orgId", org._id).eq("idempotencyKey", closeEntryKey("E12"))).first()) !== null;
    return { orgId: String(org._id), alreadyApplied: closed, problems, entries: closeEntries().map((e) => ({ entryId: e.entryId, accountingDate: e.accountingDate, lines: e.lines.length })) };
  },
});

export const applyScrum1083 = internalMutation({
  args: { actorId: v.id("users"), confirm: v.string(), mode: v.union(v.literal("rehearse"), v.literal("apply")) },
  returns: v.any(),
  handler: async (ctx, args) => await runScrum1083(ctx, args),
});

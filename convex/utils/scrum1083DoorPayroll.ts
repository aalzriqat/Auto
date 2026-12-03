import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import {
  commissionEntriesOutstandingStatus, recognizedCommissionMinor, safeAdjustmentSeq,
} from "../accounting/workflowHooks";
import { isCommissionOwed } from "./commission";
import { saleHasActiveDealUnwind } from "./dealUnwindGuard";
import { toMinorUnits } from "./money";
import { openingAdvanceBasis } from "./openingAdvanceBasis";
import { boundedRows } from "./scrum1083DoorReads";
import { refuse } from "./scrum1019Inspection";
import { SCRUM1083_DOOR, type PinnedPayslip } from "./scrum1083DoorTargets";
import { SCRUM1083_CURRENCY, SCRUM1083_PAID_AT } from "./scrum1083Targets";

/**
 * SCRUM-1083 (ONE-TIME, removable): the payroll half of the November close. payroll.ts is not changed and its payRun cannot be
 * used (it dates everything `Date.now()`, sweeps the disabled employee out, recovers advances oldest-first, and would also recover
 * the owner's own bank advance), so this module re-implements what payRun/payItem do, step by step, from the PINNED figures, and
 * refuses unless the live rows equal the pins. The posting itself goes through the same hooks, dated PAID_AT.
 */
type Ctx = MutationCtx;
type ReadCtx = QueryCtx;
type Org = Id<"organizations">;

/** True when both id lists hold the same ids in the same quantities. Sorts copies with an explicit code-unit comparator (ids are opaque strings), never the caller's arrays. */
const sameIds = (a: readonly string[], b: readonly string[]): boolean => {
  const byCodeUnit = (x: string, y: string): number => (x < y ? -1 : x > y ? 1 : 0);
  return [...a].sort(byCodeUnit).join() === [...b].sort(byCodeUnit).join();
};
const CURRENCY = SCRUM1083_CURRENCY;
const PAID_AT = SCRUM1083_PAID_AT;
const outboxOpen = async (ctx: ReadCtx, orgId: Org, key: string): Promise<boolean> =>
  (await ctx.db.query("pendingAccountingEvents").withIndex("by_org_idempotency", (q) => q.eq("orgId", orgId).eq("idempotencyKey", key)).take(20)).some((row) => row.status !== "POSTED");

/** The POSTED accounting event with this idempotency key, or null. */
export async function postedEvent(ctx: ReadCtx, orgId: Org, key: string): Promise<Doc<"accountingEvents"> | null> {
  const row = await ctx.db.query("accountingEvents").withIndex("by_org_idempotency", (q) => q.eq("orgId", orgId).eq("idempotencyKey", key)).first();
  return row !== null && row.status === "POSTED" && row.journalEntryId !== undefined ? row : null;
}

/** The domain hooks may queue instead of post; the door never accepts a queued posting. */
export async function requirePosted(ctx: Ctx, orgId: Org, key: string): Promise<Doc<"accountingEvents">> {
  const row = await postedEvent(ctx, orgId, key);
  return row ?? refuse(`SCRUM-1083: the ledger entry ${key} did not post (it was queued or refused).`);
}

const ownedSale = async (ctx: ReadCtx, orgId: Org, raw: string): Promise<Doc<"sales"> | null> => {
  const id = ctx.db.normalizeId("sales", raw);
  const row = id === null ? null : await ctx.db.get(id);
  return row !== null && row.orgId === orgId ? row : null;
};

/** Why a pinned sale is not exactly the owed commission the pins say (empty when it is). */
async function saleProblem(ctx: ReadCtx, orgId: Org, userId: string, pin: { saleId: string; minor: number }): Promise<string | null> {
  const sale = await ownedSale(ctx, orgId, pin.saleId);
  if (sale === null) return `sale ${pin.saleId} is missing`;
  if (sale.isDeleted === true || sale.status !== "COMPLETED" || sale.commissionPaidAt !== undefined || !isCommissionOwed(sale)) return `sale ${pin.saleId} no longer owes its commission`;
  if (String(sale.salespersonId) !== userId || sale.saleDate > PAID_AT) return `sale ${pin.saleId} belongs to another salesperson or is dated after the period`;
  if (toMinorUnits(sale.commissionAmount, CURRENCY) !== pin.minor) return `sale ${pin.saleId} commission differs from ${pin.minor}`;
  return (await saleHasActiveDealUnwind(ctx, orgId, sale._id)) ? `sale ${pin.saleId} is being unwound` : null;
}

async function lineProblem(ctx: ReadCtx, orgId: Org, userId: string, pin: { lineId: string; minor: number }): Promise<string | null> {
  const id = ctx.db.normalizeId("dealCommissionLines", pin.lineId);
  const line = id === null ? null : await ctx.db.get(id);
  if (line === null || line.orgId !== orgId) return `commission line ${pin.lineId} is missing`;
  if (String(line.employeeId) !== userId || line.removedAt !== undefined || line.paidAt !== undefined || line.currency !== CURRENCY || line.amountMinor !== pin.minor) {
    return `commission line ${pin.lineId} is not the unpaid ${pin.minor} line of this employee`;
  }
  const sale = await ctx.db.get(line.saleId);
  if (sale === null || sale.orgId !== orgId || sale.isDeleted === true || sale.status !== "COMPLETED" || sale.saleDate > PAID_AT) return `the sale of commission line ${pin.lineId} is not a live completed sale`;
  return (await saleHasActiveDealUnwind(ctx, orgId, sale._id)) ? `the sale of commission line ${pin.lineId} is being unwound` : null;
}

async function advanceProblem(ctx: ReadCtx, orgId: Org, raw: string, expect: { userId: string; amountMinor: number; recoveredMinor: number; status: string; method: string | undefined }): Promise<string | null> {
  const id = ctx.db.normalizeId("employeeAdvances", raw);
  const row = id === null ? null : await ctx.db.get(id);
  if (row === null || row.orgId !== orgId || row.isDeleted === true) return `advance ${raw} is missing`;
  const same = String(row.userId) === expect.userId && row.amountMinor === expect.amountMinor && row.recoveredMinor === expect.recoveredMinor
    && row.status === expect.status && row.method === expect.method && row.currency === CURRENCY && row.date <= PAID_AT;
  return same ? null : `advance ${raw} is not in its pinned state (found user ${String(row.userId)}, amount ${row.amountMinor}, recovered ${row.recoveredMinor}, status ${row.status}, method ${String(row.method)}, expected user ${expect.userId}, amount ${expect.amountMinor}, recovered ${expect.recoveredMinor}, status ${expect.status}, method ${String(expect.method)})`;
}

/** Everything the payroll part of the baseline pins. Read-only: the plan reports it, the apply refuses on it. */
export async function payrollBaselineProblems(ctx: ReadCtx, orgId: Org): Promise<string[]> {
  const t = SCRUM1083_DOOR;
  const problems: string[] = [];
  const runs = await boundedRows(ctx.db.query("payrollRuns").withIndex("by_org_period", (q) => q.eq("orgId", orgId).eq("periodYear", t.payroll.periodYear).eq("periodMonth", t.payroll.periodMonth)), "payrollRuns");
  if (!sameIds(runs.map((r) => String(r._id)), t.payroll.cancelledRunIds) || runs.some((r) => r.status !== "CANCELLED")) {
    problems.push("the November payroll runs are not exactly the three cancelled ones");
  }
  for (const eventType of ["PAYROLL_ACCRUED", "PAYROLL_PAID"]) {
    if (await ctx.db.query("accountingEvents").withIndex("by_org_eventType", (q) => q.eq("orgId", orgId).eq("eventType", eventType)).first() !== null) problems.push(`a ${eventType} event already exists`);
  }
  const beforePosted = await ctx.db.query("pendingAccountingEvents").withIndex("by_org_status", (q) => q.eq("orgId", orgId).lt("status", "POSTED")).first();
  const afterPosted = await ctx.db.query("pendingAccountingEvents").withIndex("by_org_status", (q) => q.eq("orgId", orgId).gt("status", "POSTED")).first();
  if (beforePosted !== null || afterPosted !== null) {
    problems.push("the posting outbox holds a row that is not POSTED");
  }
  for (const slip of t.payroll.payslips) problems.push(...(await payslipProblems(ctx, orgId, slip)));
  const everyAdvance = (await boundedRows(ctx.db.query("employeeAdvances").withIndex("by_org", (q) => q.eq("orgId", orgId)), "employeeAdvances")).map((a) => String(a._id));
  if (!sameIds(everyAdvance, t.allAdvanceIds)) problems.push("the organisation's advances are not exactly the pinned seventeen");
  for (const keep of t.untouchedAdvances) {
    const bad = await advanceProblem(ctx, orgId, keep.advanceId, { userId: keep.userId, amountMinor: keep.amountMinor, recoveredMinor: 0, status: "OUTSTANDING", method: keep.method });
    if (bad !== null) problems.push(bad);
  }
  const direct = t.directRecovery;
  const directBad = await advanceProblem(ctx, orgId, direct.advanceId, { userId: direct.userId, amountMinor: direct.minor, recoveredMinor: 0, status: "OUTSTANDING", method: "CASH" });
  if (directBad !== null) problems.push(directBad);
  const touched = await boundedRows(ctx.db.query("employeeAdvanceRecoveries").withIndex("by_org", (q) => q.eq("orgId", orgId)), "employeeAdvanceRecoveries");
  const pinnedIds = new Set([direct.advanceId, ...t.payroll.payslips.flatMap((s) => s.recoveries.map((r) => r.advanceId))]);
  if (touched.some((row) => row.source === "PAYROLL" || pinnedIds.has(String(row.advanceId)))) problems.push("a recovery already exists for an advance the door recovers");
  const waived = t.waivedSale;
  const waivedSale = await ownedSale(ctx, orgId, waived.saleId);
  if (waivedSale === null || waivedSale.commissionPaidAt !== undefined || String(waivedSale.salespersonId) !== waived.salespersonId || toMinorUnits(waivedSale.commissionAmount ?? 0, CURRENCY) !== waived.minor) {
    problems.push("the waived deal-20 placeholder commission is not in its pinned state");
  }
  return problems;
}

async function payslipProblems(ctx: ReadCtx, orgId: Org, slip: PinnedPayslip): Promise<string[]> {
  const out: string[] = [];
  const userId = ctx.db.normalizeId("users", slip.userId);
  const user = userId === null ? null : await ctx.db.get(userId);
  if (userId === null || user === null || (user.disabled === true) !== slip.disabled) out.push(`employee ${slip.userId} is missing or differs in disabled state`);
  if (userId !== null) {
    const pay = (await boundedRows(ctx.db.query("employeeCompensation").withIndex("by_org_user", (q) => q.eq("orgId", orgId).eq("userId", userId)), "employeeCompensation"))
      .filter((row) => row.effectiveFrom <= PAID_AT).sort((a, b) => b.effectiveFrom - a.effectiveFrom)[0];
    if (pay === undefined || pay.monthlySalaryMinor !== slip.salaryMinor || pay.currency !== CURRENCY || !pay.active) out.push(`the salary in force for ${slip.userId} is not ${slip.salaryMinor}`);
  }
  for (const sale of slip.sales) { const bad = await saleProblem(ctx, orgId, slip.userId, sale); if (bad !== null) out.push(bad); }
  for (const line of slip.lines) { const bad = await lineProblem(ctx, orgId, slip.userId, line); if (bad !== null) out.push(bad); }
  for (const rec of slip.recoveries) {
    const bad = await advanceProblem(ctx, orgId, rec.advanceId, { userId: slip.userId, amountMinor: rec.minor, recoveredMinor: 0, status: "OUTSTANDING", method: "CASH" });
    if (bad !== null) out.push(bad);
  }
  return out;
}

/**
 * payRun R2 (drift): after E1 the live set of owed commissions of the seven employees is exactly the pinned set, so the amount the
 * engine would pay equals the approved snapshot. The door refuses instead of sending the run back for re-approval.
 */
export async function owedCommissionProblems(ctx: ReadCtx, orgId: Org): Promise<string[]> {
  const slips = SCRUM1083_DOOR.payroll.payslips;
  const people = new Set(slips.map((s) => s.userId));
  const sales = await boundedRows(ctx.db.query("sales").withIndex("by_org_status_live_commissionPaidAt_commissionAmount", (q) => q.eq("orgId", orgId).eq("status", "COMPLETED").eq("isDeleted", undefined).eq("commissionPaidAt", undefined)), "sales");
  const owed: string[] = [];
  for (const sale of sales) {
    if (isCommissionOwed(sale) && people.has(String(sale.salespersonId)) && sale.saleDate <= PAID_AT && !(await saleHasActiveDealUnwind(ctx, orgId, sale._id))) owed.push(String(sale._id));
  }
  const problems: string[] = [];
  if (!sameIds(owed, slips.flatMap((s) => s.sales.map((r) => r.saleId)))) problems.push("the owed sale commissions are not exactly the pinned ones");
  const lines: string[] = [];
  for (const slip of slips) {
    const userId = ctx.db.normalizeId("users", slip.userId);
    if (userId === null) continue;
    for (const line of await boundedRows(ctx.db.query("dealCommissionLines").withIndex("by_org_employee", (q) => q.eq("orgId", orgId).eq("employeeId", userId)), "dealCommissionLines")) {
      if (line.removedAt !== undefined || line.paidAt !== undefined || line.currency !== CURRENCY || !(line.amountMinor > 0)) continue;
      const sale = await ctx.db.get(line.saleId);
      if (sale !== null && sale.orgId === orgId && sale.isDeleted !== true && sale.status === "COMPLETED" && sale.saleDate <= PAID_AT && !(await saleHasActiveDealUnwind(ctx, orgId, sale._id))) lines.push(String(line._id));
    }
  }
  if (lines.sort().join() !== slips.flatMap((s) => s.lines.map((r) => r.lineId)).sort().join()) problems.push("the owed commission lines are not exactly the pinned ones");
  return problems;
}

export interface Writer { orgId: Org; actor: Doc<"users"> }
export interface ItemRef { userId: string; itemId: Id<"payrollItems">; slip: PinnedPayslip; recoveredMinor: number; netMinor: number }


/** payRun R5 and R6 as they apply to the pinned items (the engine's own helpers are private to payroll.ts). */
export async function accrualAndIssuanceProblems(ctx: Ctx, orgId: Org, items: ReadonlyArray<ItemRef>): Promise<string[]> {
  const problems: string[] = [];
  for (const item of items) {
    for (const line of item.slip.lines) {
      if (await outboxOpen(ctx, orgId, `commission_line_accrued_${line.lineId}`)) problems.push(`the accrual of commission line ${line.lineId} is not posted`);
    }
    if (item.slip.salaryMinor > 0 && await outboxOpen(ctx, orgId, `payroll_accrued_${item.itemId}`)) problems.push(`the salary accrual of ${item.userId} is queued`);
    for (const pin of item.slip.sales) {
      const sale = await ownedSale(ctx, orgId, pin.saleId);
      if (sale === null) { problems.push(`sale ${pin.saleId} is missing`); continue; }
      if (await commissionEntriesOutstandingStatus(ctx, orgId, sale) !== null) problems.push(`a commission entry of sale ${pin.saleId} is queued or failed`);
      if (safeAdjustmentSeq(sale.commissionAdjustmentSeq) === null || await recognizedCommissionMinor(ctx, orgId, sale, CURRENCY) !== pin.minor) problems.push(`the ledger did not recognize ${pin.minor} for sale ${pin.saleId}`);
    }
    for (const rec of item.slip.recoveries) {
      const id = ctx.db.normalizeId("employeeAdvances", rec.advanceId);
      const basis = id === null ? null : await openingAdvanceBasis(ctx, orgId, id);
      if (basis === null || basis.kind === "INVALID") problems.push(`advance ${rec.advanceId} has no valid basis`);
      else if (basis.kind === "ORDINARY" && (await postedEvent(ctx, orgId, `employee_advance_paid_${rec.advanceId}`)) === null) problems.push(`the issuance of advance ${rec.advanceId} is not posted`);
    }
  }
  return problems;
}


import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import {
  commissionEntriesOutstandingStatus, hookEmployeeAdvancePaid, hookEmployeeAdvanceRecovered, hookPayrollAccrued, hookPayrollPaid,
  recognizedCommissionMinor, safeAdjustmentSeq,
} from "../accounting/workflowHooks";
import { isCommissionOwed } from "./commission";
import { saleHasActiveDealUnwind } from "./dealUnwindGuard";
import { toMinorUnits } from "./money";
import { openingAdvanceBasis } from "./openingAdvanceBasis";
import { payrollPostingBlockedReason } from "./payrollSourceLedger";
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

const CURRENCY = SCRUM1083_CURRENCY;
const PAID_AT = SCRUM1083_PAID_AT;
const outboxOpen = async (ctx: ReadCtx, orgId: Org, key: string): Promise<boolean> =>
  (await ctx.db.query("pendingAccountingEvents").withIndex("by_org_idempotency", (q) => q.eq("orgId", orgId).eq("idempotencyKey", key))
    .filter((q) => q.neq(q.field("status"), "POSTED")).first()) !== null;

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
  const runs = await ctx.db.query("payrollRuns").withIndex("by_org_period", (q) => q.eq("orgId", orgId).eq("periodYear", t.payroll.periodYear).eq("periodMonth", t.payroll.periodMonth)).collect();
  if (runs.map((r) => String(r._id)).sort().join() !== [...t.payroll.cancelledRunIds].sort().join() || runs.some((r) => r.status !== "CANCELLED")) {
    problems.push("the November payroll runs are not exactly the three cancelled ones");
  }
  for (const eventType of ["PAYROLL_ACCRUED", "PAYROLL_PAID"]) {
    if (await ctx.db.query("accountingEvents").withIndex("by_org_eventType", (q) => q.eq("orgId", orgId).eq("eventType", eventType)).first() !== null) problems.push(`a ${eventType} event already exists`);
  }
  if (await ctx.db.query("pendingAccountingEvents").withIndex("by_org_status", (q) => q.eq("orgId", orgId)).filter((q) => q.neq(q.field("status"), "POSTED")).first() !== null) {
    problems.push("the posting outbox holds a row that is not POSTED");
  }
  for (const slip of t.payroll.payslips) problems.push(...(await payslipProblems(ctx, orgId, slip)));
  const everyAdvance = (await ctx.db.query("employeeAdvances").withIndex("by_org", (q) => q.eq("orgId", orgId)).collect()).map((a) => String(a._id)).sort();
  if (everyAdvance.join() !== [...t.allAdvanceIds].sort().join()) problems.push("the organisation's advances are not exactly the pinned seventeen");
  for (const keep of t.untouchedAdvances) {
    const bad = await advanceProblem(ctx, orgId, keep.advanceId, { userId: keep.userId, amountMinor: keep.amountMinor, recoveredMinor: 0, status: "OUTSTANDING", method: keep.method });
    if (bad !== null) problems.push(bad);
  }
  const direct = t.directRecovery;
  const directBad = await advanceProblem(ctx, orgId, direct.advanceId, { userId: direct.userId, amountMinor: direct.minor, recoveredMinor: 0, status: "OUTSTANDING", method: "CASH" });
  if (directBad !== null) problems.push(directBad);
  const touched = await ctx.db.query("employeeAdvanceRecoveries").withIndex("by_org", (q) => q.eq("orgId", orgId)).collect();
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
    const pay = (await ctx.db.query("employeeCompensation").withIndex("by_org_user", (q) => q.eq("orgId", orgId).eq("userId", userId)).collect())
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
  const sales = await ctx.db.query("sales").withIndex("by_org", (q) => q.eq("orgId", orgId))
    .filter((q) => q.and(q.neq(q.field("isDeleted"), true), q.eq(q.field("status"), "COMPLETED"), q.eq(q.field("commissionPaidAt"), undefined))).collect();
  const owed: string[] = [];
  for (const sale of sales) {
    if (isCommissionOwed(sale) && people.has(String(sale.salespersonId)) && sale.saleDate <= PAID_AT && !(await saleHasActiveDealUnwind(ctx, orgId, sale._id))) owed.push(String(sale._id));
  }
  const problems: string[] = [];
  if (owed.sort().join() !== slips.flatMap((s) => s.sales.map((r) => r.saleId)).sort().join()) problems.push("the owed sale commissions are not exactly the pinned ones");
  const lines: string[] = [];
  for (const slip of slips) {
    const userId = ctx.db.normalizeId("users", slip.userId);
    if (userId === null) continue;
    for (const line of await ctx.db.query("dealCommissionLines").withIndex("by_org_employee", (q) => q.eq("orgId", orgId).eq("employeeId", userId)).collect()) {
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

/** E3: the PAID run and its seven items (inserted APPROVED, flipped to PAID by `finishRun`), then the salary accruals. */
export async function createRunAndAccruals(ctx: Ctx, w: Writer): Promise<{ runId: Id<"payrollRuns">; items: ItemRef[] }> {
  const t = SCRUM1083_DOOR.payroll;
  const runId = await ctx.db.insert("payrollRuns", {
    orgId: w.orgId, periodYear: t.periodYear, periodMonth: t.periodMonth, currency: CURRENCY, status: "APPROVED", totalGrossMinor: t.grossMinor, totalNetMinor: t.netMinor,
    accountingDate: PAID_AT, approvedGrossMinor: t.grossMinor, approvedNetMinor: t.netMinor, createdBy: w.actor._id, createdAt: PAID_AT, approvedBy: w.actor._id, approvedAt: PAID_AT, updatedAt: PAID_AT,
  });
  const items: ItemRef[] = [];
  for (const slip of t.payslips) {
    const userId = ctx.db.normalizeId("users", slip.userId) ?? refuse(`SCRUM-1083: employee ${slip.userId} is not an id of this deployment.`);
    const grossMinor = slip.salaryMinor + slip.commissionMinor;
    const itemId = await ctx.db.insert("payrollItems", {
      orgId: w.orgId, runId, userId, baseSalaryMinor: slip.salaryMinor, commissionMinor: slip.commissionMinor, otherEarningsMinor: 0, advanceDeductionMinor: slip.recoveredMinor,
      otherDeductionMinor: 0, grossMinor, netMinor: slip.netMinor, approvedGrossMinor: grossMinor, approvedNetMinor: slip.netMinor, currency: CURRENCY,
      commissionSaleIds: slip.sales.map((s) => ctx.db.normalizeId("sales", s.saleId) ?? refuse(`SCRUM-1083: sale ${s.saleId} is not an id of this deployment.`)),
      commissionLineIds: slip.lines.map((l) => ctx.db.normalizeId("dealCommissionLines", l.lineId) ?? refuse(`SCRUM-1083: line ${l.lineId} is not an id of this deployment.`)),
      createdAt: PAID_AT,
    });
    items.push({ userId: slip.userId, itemId, slip, recoveredMinor: slip.recoveredMinor, netMinor: slip.netMinor });
    await hookPayrollAccrued(ctx, { orgId: w.orgId, itemId, runId, userId, amountMinor: slip.salaryMinor, currency: CURRENCY, actorId: w.actor._id, occurredAt: PAID_AT });
    await requirePosted(ctx, w.orgId, `payroll_accrued_${itemId}`);
  }
  return { runId, items };
}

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

/** E2: the 150.000 advance Barbari was given in November. Returns its id. */
export async function issueNewAdvance(ctx: Ctx, w: Writer): Promise<Id<"employeeAdvances">> {
  const spec = SCRUM1083_DOOR.newAdvance;
  const userId = ctx.db.normalizeId("users", spec.userId) ?? refuse("SCRUM-1083: the advance holder is not an id of this deployment.");
  const advanceId = await ctx.db.insert("employeeAdvances", {
    orgId: w.orgId, userId, amountMinor: spec.amountMinor, recoveredMinor: 0, currency: CURRENCY, date: PAID_AT, method: "CASH", status: "OUTSTANDING",
    note: "SCRUM-1083 November close: advance given in November, not entered at the time", createdBy: w.actor._id, createdAt: PAID_AT, updatedAt: PAID_AT,
  });
  await hookEmployeeAdvancePaid(ctx, { orgId: w.orgId, advanceId, userId, amountMinor: spec.amountMinor, currency: CURRENCY, paymentMethod: "CASH", actorId: w.actor._id, occurredAt: PAID_AT });
  await requirePosted(ctx, w.orgId, `employee_advance_paid_${advanceId}`);
  return advanceId;
}

/** E4: the recovery rows and advance patches of the payslips, by pinned advance id, each recovered in full. No journal (the payroll entry carries it). */
export async function recordPayslipRecoveries(ctx: Ctx, w: Writer, items: ReadonlyArray<ItemRef>, newAdvanceId: Id<"employeeAdvances">): Promise<void> {
  const barbari = SCRUM1083_DOOR.newAdvance.userId;
  for (const item of items) {
    const recoveries: Array<{ advanceId: Id<"employeeAdvances">; minor: number }> = item.slip.recoveries
      .map((r) => ({ advanceId: ctx.db.normalizeId("employeeAdvances", r.advanceId) ?? refuse(`SCRUM-1083: advance ${r.advanceId} is not an id of this deployment.`), minor: r.minor }));
    if (item.userId === barbari) recoveries.push({ advanceId: newAdvanceId, minor: SCRUM1083_DOOR.newAdvance.amountMinor });
    for (const rec of recoveries) {
      await ctx.db.patch(rec.advanceId, { recoveredMinor: rec.minor, status: "RECOVERED", updatedAt: PAID_AT });
      await ctx.db.insert("employeeAdvanceRecoveries", {
        orgId: w.orgId, advanceId: rec.advanceId, userId: ctx.db.normalizeId("users", item.userId) ?? refuse("SCRUM-1083: employee id."),
        amountMinor: rec.minor, currency: CURRENCY, source: "PAYROLL", payrollItemId: item.itemId, recoveredAt: PAID_AT, recoveredBy: w.actor._id,
      });
    }
  }
}

/**
 * E5: pay each payslip. For every item the engine's drain-time guard is called EXPLICITLY before the hook (the domain hook does not
 * run it on the direct path, and R5 reads only the outbox), the entry is posted dated PAID_AT, the commissions are stamped paid at
 * PAID_AT, and the guard is run again on the stored payload.
 */
export async function payItems(ctx: Ctx, w: Writer, runId: Id<"payrollRuns">, items: ReadonlyArray<ItemRef>): Promise<void> {
  for (const item of items) {
    const userId = ctx.db.normalizeId("users", item.userId) ?? refuse("SCRUM-1083: employee id.");
    const payload = {
      itemId: String(item.itemId), userId: String(userId), salaryMinor: item.slip.salaryMinor, commissionMinor: item.slip.commissionMinor,
      advanceRecoveredMinor: item.recoveredMinor, netMinor: item.netMinor, currency: CURRENCY, paymentMethod: "CASH",
    };
    const before = await payrollPostingBlockedReason(ctx, { orgId: w.orgId, eventType: "PAYROLL_PAID", payload });
    if (before !== null) refuse(`SCRUM-1083: the payment of ${item.userId} is blocked: ${before}.`);
    await hookPayrollPaid(ctx, {
      orgId: w.orgId, itemId: item.itemId, userId, salaryMinor: item.slip.salaryMinor, commissionMinor: item.slip.commissionMinor,
      advanceRecoveredMinor: item.recoveredMinor, netMinor: item.netMinor, currency: CURRENCY, paymentMethod: "CASH", actorId: w.actor._id, occurredAt: PAID_AT,
    });
    const event = await requirePosted(ctx, w.orgId, `payroll_paid_${item.itemId}`);
    for (const pin of item.slip.sales) {
      const saleId = ctx.db.normalizeId("sales", pin.saleId) ?? refuse("SCRUM-1083: sale id.");
      await ctx.db.patch(saleId, { commissionPaidAt: PAID_AT, commissionPaidBy: w.actor._id, commissionPaymentMethod: "CASH", commissionBankAccountId: undefined });
    }
    for (const pin of item.slip.lines) {
      const lineId = ctx.db.normalizeId("dealCommissionLines", pin.lineId) ?? refuse("SCRUM-1083: line id.");
      await ctx.db.patch(lineId, { paidAt: PAID_AT, paidBy: w.actor._id, payrollItemId: item.itemId });
    }
    const after = await payrollPostingBlockedReason(ctx, { orgId: w.orgId, eventType: "PAYROLL_PAID", payload: event.payload });
    if (after !== null) refuse(`SCRUM-1083: the stored payment of ${item.userId} fails its own guard: ${after}.`);
  }
  await ctx.db.patch(runId, { status: "PAID", paidBy: w.actor._id, paidAt: PAID_AT, paidMethod: "CASH", updatedAt: PAID_AT });
}

/** E1: the owner waived the 1.000 deal-20 placeholder commission; it is stamped paid at PAID_AT (no cash, no payment method). */
export async function stampWaivedSale(ctx: Ctx, w: Writer): Promise<void> {
  const saleId = ctx.db.normalizeId("sales", SCRUM1083_DOOR.waivedSale.saleId) ?? refuse("SCRUM-1083: the waived sale is not an id of this deployment.");
  await ctx.db.patch(saleId, { commissionPaidAt: PAID_AT, commissionPaidBy: w.actor._id });
}

/** E7: alaa's 100.000 advance is recorded as repaid in cash (a DIRECT recovery, outside payroll), after the guard on the payload the hook will post. */
export async function recordDirectRecovery(ctx: Ctx, w: Writer): Promise<void> {
  const spec = SCRUM1083_DOOR.directRecovery;
  const advanceId = ctx.db.normalizeId("employeeAdvances", spec.advanceId) ?? refuse("SCRUM-1083: the advance is not an id of this deployment.");
  const userId = ctx.db.normalizeId("users", spec.userId) ?? refuse("SCRUM-1083: the employee is not an id of this deployment.");
  await ctx.db.patch(advanceId, { recoveredMinor: spec.minor, status: "RECOVERED", updatedAt: PAID_AT });
  const recoveryId = await ctx.db.insert("employeeAdvanceRecoveries", {
    orgId: w.orgId, advanceId, userId, amountMinor: spec.minor, currency: CURRENCY, method: "CASH", source: "DIRECT", recoveredAt: PAID_AT, recoveredBy: w.actor._id,
    idempotencyKey: `scrum1083_E7_${advanceId}`,
  });
  const payload = { advanceId: String(advanceId), userId: String(userId), amountMinor: spec.minor, currency: CURRENCY, paymentMethod: "CASH" };
  const before = await payrollPostingBlockedReason(ctx, { orgId: w.orgId, eventType: "EMPLOYEE_ADVANCE_RECOVERED", payload });
  if (before !== null) refuse(`SCRUM-1083: the repayment of the advance is blocked: ${before}.`);
  await hookEmployeeAdvanceRecovered(ctx, { orgId: w.orgId, advanceId, recoveryId, userId, amountMinor: spec.minor, currency: CURRENCY, paymentMethod: "CASH", actorId: w.actor._id, occurredAt: PAID_AT });
  const event = await requirePosted(ctx, w.orgId, `employee_advance_recovered_${recoveryId}`);
  const after = await payrollPostingBlockedReason(ctx, { orgId: w.orgId, eventType: "EMPLOYEE_ADVANCE_RECOVERED", payload: event.payload });
  if (after !== null) refuse(`SCRUM-1083: the stored repayment fails its own guard: ${after}.`);
}

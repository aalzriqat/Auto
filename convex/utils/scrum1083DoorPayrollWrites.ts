import type { Id } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";
import { hookEmployeeAdvancePaid, hookEmployeeAdvanceRecovered, hookPayrollAccrued, hookPayrollPaid } from "../accounting/workflowHooks";
import { payrollPostingBlockedReason } from "./payrollSourceLedger";
import { refuse } from "./scrum1019Inspection";
import { requirePosted, type ItemRef, type Writer } from "./scrum1083DoorPayroll";
import { SCRUM1083_DOOR } from "./scrum1083DoorTargets";
import { SCRUM1083_CURRENCY, SCRUM1083_PAID_AT } from "./scrum1083Targets";

/** SCRUM-1083 (ONE-TIME, removable): the writing half of the payroll close (E1-E7). The readers and the baseline checks are in scrum1083DoorPayroll.ts. */
type Ctx = MutationCtx;
const CURRENCY = SCRUM1083_CURRENCY;
const PAID_AT = SCRUM1083_PAID_AT;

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
/** E7. Returns the event key of the posted repayment so the caller marks it for the date, period and audit checks. */
export async function recordDirectRecovery(ctx: Ctx, w: Writer): Promise<string> {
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
  const key = `employee_advance_recovered_${recoveryId}`;
  const event = await requirePosted(ctx, w.orgId, key);
  const after = await payrollPostingBlockedReason(ctx, { orgId: w.orgId, eventType: "EMPLOYEE_ADVANCE_RECOVERED", payload: event.payload });
  if (after !== null) refuse(`SCRUM-1083: the stored repayment fails its own guard: ${after}.`);
  return key;
}

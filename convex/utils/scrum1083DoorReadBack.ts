import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";
import { computeBalanceSheet } from "../accounting/balanceSheetReport";
import { boundedRows } from "./scrum1083DoorReads";
import { refuse } from "./scrum1019Inspection";
import {
  balanceDifferences, cashAndBanks, netByCode, netOf, pnlBetween, reconciliations,
} from "./scrum1083DoorLedger";
import { SCRUM1083_DOOR } from "./scrum1083DoorTargets";
import { sameIds } from "./scrum1083SameIds";
import { SCRUM1083_DECEMBER_DATE, SCRUM1083_PAID_AT, SCRUM1083_PARTNER_MOVEMENTS } from "./scrum1083Targets";

/**
 * SCRUM-1083 (ONE-TIME, removable): the read-back every apply and rehearsal runs before it may commit. It re-reads what the door
 * wrote through the same readers the reports use and REFUSES (rolling the whole transaction back) on any difference from the
 * owner-approved figures. It never repairs and never catches: a thrown refusal is the rollback.
 */
type Org = Id<"organizations">;

export interface PostedMarker { key: string; accountingDate: number; periodId: string }
export interface ReadBackResult {
  profitMinor: number;
  cashAndBanksMinor: number;
  nets30: Record<string, number>;
  reconciliations: Array<{ name: string; status: string; reconciled: boolean }>;
  partnerBalances: Record<string, number>;
}

/** Documents the door must leave byte-for-byte as they were (the owner's prepaid-reclassified advance and the two other untouched ones). */
export async function untouchedSnapshot(ctx: MutationCtx): Promise<string> {
  const docs: Array<Doc<"employeeAdvances"> | null> = [];
  for (const keep of SCRUM1083_DOOR.untouchedAdvances) {
    const id = ctx.db.normalizeId("employeeAdvances", keep.advanceId);
    docs.push(id === null ? null : await ctx.db.get(id));
  }
  return JSON.stringify(docs);
}

export async function readBack(ctx: MutationCtx, orgId: Org, markers: ReadonlyArray<PostedMarker>, untouchedBefore: string): Promise<ReadBackResult> {
  const t = SCRUM1083_DOOR;
  const problems: string[] = [];
  for (const marker of markers) {
    const event = await ctx.db.query("accountingEvents").withIndex("by_org_idempotency", (q) => q.eq("orgId", orgId).eq("idempotencyKey", marker.key)).first();
    const journal = event?.journalEntryId === undefined ? null : await ctx.db.get(event.journalEntryId);
    if (event === null || event.status !== "POSTED" || journal === null || journal.status !== "POSTED" || journal.accountingDate !== marker.accountingDate || String(journal.periodId) !== marker.periodId) {
      problems.push(`${marker.key} is not a POSTED journal dated ${marker.accountingDate} in its period`);
    }
  }
  const run = (await boundedRows(ctx.db.query("payrollRuns").withIndex("by_org_period", (q) => q.eq("orgId", orgId).eq("periodYear", t.payroll.periodYear).eq("periodMonth", t.payroll.periodMonth)), "payrollRuns")).filter((row) => row.status !== "CANCELLED");
  if (run.length !== 1 || run[0].status !== "PAID" || run[0].paidAt !== SCRUM1083_PAID_AT || run[0].totalGrossMinor !== t.payroll.grossMinor || run[0].totalNetMinor !== t.payroll.netMinor) problems.push("the November run is not the one PAID run of the pinned totals");
  const items = run.length === 1 ? await boundedRows(ctx.db.query("payrollItems").withIndex("by_run", (q) => q.eq("runId", run[0]._id)), "payrollItems") : [];
  if (!sameIds(items.map((i) => String(i.userId)), t.payroll.payslips.map((s) => s.userId))) problems.push("the run does not hold exactly the seven pinned employees");
  for (const slip of t.payroll.payslips) {
    for (const sale of slip.sales) {
      const id = ctx.db.normalizeId("sales", sale.saleId);
      const row = id === null ? null : await ctx.db.get(id);
      if (row === null || row.commissionPaidAt !== SCRUM1083_PAID_AT) problems.push(`sale ${sale.saleId} is not stamped paid at the close date`);
    }
    for (const recovery of slip.recoveries) {
      const id = ctx.db.normalizeId("employeeAdvances", recovery.advanceId);
      const row = id === null ? null : await ctx.db.get(id);
      if (row === null || row.recoveredMinor !== recovery.minor || row.status !== "RECOVERED") problems.push(`advance ${recovery.advanceId} is not recovered in full`);
    }
  }
  if (await untouchedSnapshot(ctx) !== untouchedBefore) problems.push("an untouched advance changed");
  const advances = await boundedRows(ctx.db.query("employeeAdvances").withIndex("by_org", (q) => q.eq("orgId", orgId)), "employeeAdvances");
  if (advances.some((a) => a.date > SCRUM1083_PAID_AT || a.updatedAt > SCRUM1083_PAID_AT)) problems.push("an advance row is dated after the close");
  const recoveries = await boundedRows(ctx.db.query("employeeAdvanceRecoveries").withIndex("by_org", (q) => q.eq("orgId", orgId)), "employeeAdvanceRecoveries");
  if (recoveries.some((r) => r.recoveredAt > SCRUM1083_PAID_AT)) problems.push("a recovery row is dated after the close");
  const partnerBalances: Record<string, number> = {};
  for (const partner of t.partners) {
    const id = ctx.db.normalizeId("partnerEquity", partner.partnerId);
    if (id === null) { problems.push(`partner ${partner.partnerId} is missing`); continue; }
    const moves = await boundedRows(ctx.db.query("partnerEquityTransactions").withIndex("by_org_partner_time", (q) => q.eq("orgId", orgId).eq("partnerId", id)), "partnerEquityTransactions");
    const registered = SCRUM1083_PARTNER_MOVEMENTS.filter((m) => m.partnerId === partner.partnerId);
    if (moves.length !== registered.length || moves.some((m) => m.occurredAt !== SCRUM1083_PAID_AT)) problems.push(`partner ${partner.partnerId} does not hold exactly its registered movements`);
    partnerBalances[partner.partnerId] = partner.openingMinor + moves.reduce((sum, m) => sum + (m.type === "DRAW" ? -m.amountMinor : m.amountMinor), 0);
    if (partnerBalances[partner.partnerId] !== partner.closingMinor) problems.push(`partner ${partner.partnerId} closes at ${partnerBalances[partner.partnerId]}, expected ${partner.closingMinor}`);
  }
  const nov = ctx.db.normalizeId("accountingPeriods", t.periods.novId);
  const novRow = nov === null ? null : await ctx.db.get(nov);
  if (novRow === null) return refuse("SCRUM-1083 read-back: the November period is missing.");
  const at30 = await netByCode(ctx, orgId, SCRUM1083_PAID_AT);
  const at01 = await netByCode(ctx, orgId, t.firstOfDecemberEnd);
  problems.push(...balanceDifferences(at30, t.closing.at30, "closing 30/11"), ...balanceDifferences(at01, t.closing.at01, "closing 1/12"));
  const profit = -pnlBetween(at30, await netByCode(ctx, orgId, novRow.startDate - 1));
  if (profit !== t.closing.profitMinor) problems.push(`November profit is ${profit}, expected ${t.closing.profitMinor}`);
  if (cashAndBanks(at30) !== t.closing.cashAndBanksMinor) problems.push(`cash and banks are ${cashAndBanks(at30)}, expected ${t.closing.cashAndBanksMinor}`);
  // The balance sheet an accountant reads (accountingReports.balanceSheet, same computation), in every currency, at both dates.
  for (const [asOfDate, label] of [[SCRUM1083_PAID_AT, "30/11"], [t.firstOfDecemberEnd, "1/12"]] as const) {
    const sheet = await computeBalanceSheet(ctx, { orgId, asOfDate });
    if (!sheet.isBalanced || !sheet.totalsByCurrency.every((row) => row.isBalanced)) problems.push(`the balance sheet at ${label} does not balance`);
  }
  if (netOf(at30, "2310") !== 0) problems.push("Salaries Payable is not zero");
  const recon = await reconciliations(ctx, orgId, SCRUM1083_PAID_AT, t.firstOfDecemberEnd);
  for (const row of recon) if (!row.reconciled || (row.status !== "AVAILABLE")) problems.push(`reconciliation ${row.name} is ${row.status} and ${row.reconciled ? "ties" : "does not tie"}`);
  if (problems.length > 0) return refuse("SCRUM-1083: the read-back refuses the result; nothing was kept.", problems);
  return { profitMinor: profit, cashAndBanksMinor: cashAndBanks(at30), nets30: Object.fromEntries(at30), reconciliations: recon, partnerBalances };
}

export const DECEMBER_DATE = SCRUM1083_DECEMBER_DATE;

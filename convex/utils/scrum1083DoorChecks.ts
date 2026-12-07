import type { Doc, Id } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import { boundedRows } from "./scrum1083DoorReads";
import { SCRUM1083_DOOR } from "./scrum1083DoorTargets";
import { periodResolutionProblems } from "./scrum1083DoorPeriods";
import { balanceDifferences, netByCode, pinnedAccounts, pnlBetween } from "./scrum1083DoorLedger";
import { SCRUM1083_DECEMBER_DATE, SCRUM1083_PAID_AT, SCRUM1083_PAYABLE_INCREASE } from "./scrum1083Targets";

/**
 * SCRUM-1083 (ONE-TIME, removable): the baseline the door refuses on. Everything here is read-only; the plan query reports the
 * problems and the apply door refuses (and writes nothing) while any exists. The ledger is pinned to the accounts the production
 * read gives exactly, plus the whole-month P&L and the zero-sum of the rest.
 */
const periodProblem = async (ctx: QueryCtx, orgId: Id<"organizations">, raw: string, expect: { status: string; number: number }): Promise<string | null> => {
  const id = ctx.db.normalizeId("accountingPeriods", raw);
  const row: Doc<"accountingPeriods"> | null = id === null ? null : await ctx.db.get(id);
  if (row === null || row.orgId !== orgId || row.status !== expect.status || row.periodNumber !== expect.number) return `accounting period ${expect.number} is not ${expect.status} as pinned`;
  return null;
};

export async function baselineProblems(ctx: QueryCtx, orgId: Id<"organizations">): Promise<string[]> {
  const t = SCRUM1083_DOOR;
  const problems: string[] = [];
  for (const [raw, expect] of [[t.periods.priorId, { status: "CLOSED", number: 1 }], [t.periods.novId, { status: "OPEN", number: 2 }], [t.periods.decId, { status: "OPEN", number: 3 }]] as const) {
    const bad = await periodProblem(ctx, orgId, raw, expect);
    if (bad !== null) problems.push(bad);
  }
  const nov = ctx.db.normalizeId("accountingPeriods", t.periods.novId);
  const novRow = nov === null ? null : await ctx.db.get(nov);
  const dec = ctx.db.normalizeId("accountingPeriods", t.periods.decId);
  const decRow = dec === null ? null : await ctx.db.get(dec);
  if (novRow === null || decRow === null || novRow.endDate !== SCRUM1083_PAID_AT || decRow.startDate !== SCRUM1083_PAID_AT + 1) {
    problems.push("the November period does not end at the pinned instant, or December does not start right after it");
    return problems;
  }
  // H-1: the engine files each entry into the first period by start date that covers its date; that must be exactly the pinned one.
  problems.push(...(await periodResolutionProblems(ctx, orgId)));
  await pinnedAccounts(ctx, orgId);
  // E11/E12/E13 post by system key, so the key must resolve to exactly the pinned chart code here (the pins below are by code).
  const chart = await boundedRows(ctx.db.query("chartOfAccounts").withIndex("by_org", (q) => q.eq("orgId", orgId)), "chartOfAccounts");
  for (const pin of t.systemKeyCodes) {
    const holders = chart.filter((account) => account.systemKey === pin.systemKey && account.active);
    if (holders.length !== 1 || holders[0].code !== pin.code) problems.push(`system account ${pin.systemKey} does not resolve to exactly one active account with code ${pin.code}`);
  }
  for (const bank of t.bankIds) {
    const id = ctx.db.normalizeId("bankAccounts", bank);
    const row = id === null ? null : await ctx.db.get(id);
    if (row === null || row.orgId !== orgId) problems.push(`bank account ${bank} is missing`);
  }
  const at30 = await netByCode(ctx, orgId, SCRUM1083_PAID_AT);
  problems.push(...balanceDifferences(at30, t.baseline.balances, "baseline 30/11"));
  const before = await netByCode(ctx, orgId, novRow.startDate - 1);
  const pnl = pnlBetween(at30, before);
  if (pnl !== t.baseline.novemberPnlMinor) problems.push(`November P&L is ${pnl}, expected ${t.baseline.novemberPnlMinor}`);
  if (at30.has("1910")) problems.push("account 1910 already carries a balance before the door ran");
  for (const partner of t.partners) {
    const id = ctx.db.normalizeId("partnerEquity", partner.partnerId);
    const row = id === null ? null : await ctx.db.get(id);
    if (row === null || row.orgId !== orgId || row.openingBalanceMinor !== partner.openingMinor) { problems.push(`partner ${partner.partnerId} is not in its pinned state`); continue; }
    if (id !== null && await ctx.db.query("partnerEquityTransactions").withIndex("by_org_partner_time", (q) => q.eq("orgId", orgId).eq("partnerId", id)).first() !== null) {
      problems.push(`partner ${partner.partnerId} already has movements`);
    }
  }
  const pay = SCRUM1083_PAYABLE_INCREASE;
  const payableId = ctx.db.normalizeId("vehicleSupplierPayables", pay.payableId);
  const payable = payableId === null ? null : await ctx.db.get(payableId);
  if (payable === null || payable.orgId !== orgId || payable.origin !== "OPENING" || payable.amountDue !== t.payable.amountDue || payable.amountPaid !== t.payable.amountPaid
    || payable.status !== "PENDING" || payable.paymentSeq !== 0 || payable.openingRowKey !== pay.openingRowKey || String(payable.openingBalanceDraftId) !== pay.openingDraftId) {
    problems.push("the opening supplier payable is not in its pinned state");
  }
  const expenseId = ctx.db.normalizeId("expenses", t.expenses.duplicateId);
  const expense = expenseId === null ? null : await ctx.db.get(expenseId);
  if (expense === null || expense.orgId !== orgId || expense.isDeleted !== true) problems.push("the duplicate 65 expense is not deleted as pinned");
  const reversal = (await boundedRows(ctx.db.query("journalEntries").withIndex("by_org_source", (q) => q.eq("orgId", orgId).eq("sourceType", "expenses").eq("sourceId", t.expenses.duplicateId)), "journalEntries"))
    .find((row) => row.journalNumber === t.expenses.reversalJournalNumber);
  if (reversal === undefined || reversal.status !== "POSTED" || reversal.category !== "REVERSAL" || reversal.accountingDate !== SCRUM1083_DECEMBER_DATE || String(reversal.periodId) !== t.periods.decId) {
    problems.push("the December reversal of the duplicate expense is not in its pinned state");
  }
  return problems;
}

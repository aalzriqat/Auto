import { ConvexError } from "convex/values";
import type { Id } from "../../_generated/dataModel";
import type { MutationCtx } from "../../_generated/server";
import { accrualStillQueued, assertSameCurrency } from "../payrollRunGuards";
import { openingAdvanceBasis } from "../openingAdvanceBasis";

// Employee advance balances, issuance-posted guards and payroll recovery. Moved verbatim out of convex/payroll.ts (SCRUM-1112 size split); behavior unchanged.

/**
 * Total outstanding advance (minor units) for one employee — used by the
 * payroll run engine. When a run currency is given, every outstanding advance
 * must be in it (payroll performs no conversion); a mismatch throws rather than
 * summing incomparable amounts.
 */
export async function outstandingAdvanceMinor(
  ctx: MutationCtx,
  orgId: Id<"organizations">,
  userId: Id<"users">,
  runCurrency?: string
): Promise<number> {
  const rows = await ctx.db
    .query("employeeAdvances")
    .withIndex("by_org_user", (q) => q.eq("orgId", orgId).eq("userId", userId))
    .filter((q) => q.and(q.eq(q.field("status"), "OUTSTANDING"), q.neq(q.field("isDeleted"), true)))
    .collect();
  let sum = 0;
  for (const r of rows) {
    if (runCurrency !== undefined) assertSameCurrency(r.currency, runCurrency, "an employee advance");
    sum += r.amountMinor - r.recoveredMinor;
  }
  return sum;
}

/** Blocks recovery until the advance's issuance debit is actually on the books. */
export async function assertAdvanceIssuancePosted(
  ctx: MutationCtx,
  orgId: Id<"organizations">,
  advanceId: Id<"employeeAdvances">
): Promise<void> {
  if (await accrualStillQueued(ctx, orgId, `employee_advance_paid_${advanceId}`)) {
    throw new ConvexError(
      "This advance's issuance hasn't posted to the ledger yet (its accounting period may be closed). Open the period so the issuance posts, then record the repayment."
    );
  }
}

/**
 * Payment-path counterpart of assertAccrualsPosted for advance recovery: every
 * outstanding advance the run could recover must have its issuance POSTED before
 * a payment that posts now credits Employee Advances — otherwise the asset is
 * credited below a debit that is still queued (issuance dated to a closed
 * period), driving it negative. Checked against the same outstanding-advance
 * population recoverItemAdvances will draw from.
 */
async function assertRecoverableAdvanceBasis(
  ctx: MutationCtx,
  request: Readonly<{
    orgId: Id<"organizations">;
    advanceId: Id<"employeeAdvances">;
    ordinaryIssuanceRequired: boolean;
    effectiveDate: number;
  }>,
): Promise<void> {
  const { orgId, advanceId, ordinaryIssuanceRequired, effectiveDate } = request;
  const basis = await openingAdvanceBasis(ctx, orgId, advanceId);
  if (basis.kind === "INVALID") throw new ConvexError(basis.reason);
  if (basis.kind === "OPENING" && !(effectiveDate >= basis.basisDate)) {
    throw new ConvexError("Payroll cannot recover an advance before its posted opening date. Nothing has changed.");
  }
  if (basis.kind === "ORDINARY" && ordinaryIssuanceRequired) await assertAdvanceIssuancePosted(ctx, orgId, advanceId);
}

export async function assertAdvanceIssuancesPosted(
  ctx: MutationCtx,
  orgId: Id<"organizations">,
  items: { userId: Id<"users">; currency: string }[],
  ordinaryIssuanceRequired: boolean,
  effectiveDate: number,
): Promise<void> {
  const seen = new Set<string>();
  for (const item of items) {
    const key = `${item.userId}:${item.currency}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const advances = await ctx.db
      .query("employeeAdvances")
      .withIndex("by_org_user", (q) => q.eq("orgId", orgId).eq("userId", item.userId))
      .filter((q) => q.and(q.eq(q.field("status"), "OUTSTANDING"), q.neq(q.field("isDeleted"), true)))
      .collect();
    for (const adv of advances) {
      if (adv.currency !== item.currency) continue;
      await assertRecoverableAdvanceBasis(ctx, { orgId, advanceId: adv._id, ordinaryIssuanceRequired, effectiveDate });
    }
  }
}

/**
 * Recovers outstanding advances oldest-first, up to `cap`, from CURRENT advance
 * balances (one may have been repaid or soft-deleted since drafting). Returns
 * the amount ACTUALLY recovered so the GL credit to Employee Advances can never
 * exceed reality.
 */
export async function recoverItemAdvances(
  ctx: MutationCtx,
  orgId: Id<"organizations">,
  userId: Id<"users">,
  currency: string,
  cap: number,
  itemId: Id<"payrollItems">,
  actorId: Id<"users">,
  now: number
): Promise<number> {
  let toRecover = Math.min(await outstandingAdvanceMinor(ctx, orgId, userId, currency), cap);
  if (toRecover <= 0) return 0;
  const advances = (
    await ctx.db
      .query("employeeAdvances")
      .withIndex("by_org_user", (q) => q.eq("orgId", orgId).eq("userId", userId))
      .filter((q) => q.and(q.eq(q.field("status"), "OUTSTANDING"), q.neq(q.field("isDeleted"), true)))
      .collect()
  ).sort((a, b) => a.date - b.date);
  let recovered = 0;
  for (const adv of advances) {
    if (toRecover <= 0) break;
    const remaining = adv.amountMinor - adv.recoveredMinor;
    const take = Math.min(remaining, toRecover);
    const newRecovered = adv.recoveredMinor + take;
    await ctx.db.patch(adv._id, {
      recoveredMinor: newRecovered,
      status: newRecovered >= adv.amountMinor ? "RECOVERED" : "OUTSTANDING",
      updatedAt: now,
    });
    // Allocation audit row (the GL credit itself rides on the single PAYROLL_PAID
    // event, so this posts no separate accounting event).
    await ctx.db.insert("employeeAdvanceRecoveries", {
      orgId,
      advanceId: adv._id,
      userId,
      amountMinor: take,
      currency,
      source: "PAYROLL",
      payrollItemId: itemId,
      recoveredAt: now,
      recoveredBy: actorId,
    });
    recovered += take;
    toRecover -= take;
  }
  return recovered;
}

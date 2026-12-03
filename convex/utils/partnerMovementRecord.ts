import { ConvexError } from "convex/values";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import type { Doc, Id } from "../_generated/dataModel";
import { requireOwnedRow } from "./tenancy";
import { toMinorSameCurrencyOrUndefined } from "./money";
import { hookCapitalContributed, hookPartnerDrew, hookProfitDistributed, getOrgCurrency, shouldPost } from "../accounting/workflowHooks";
import type { PaymentMethod } from "./paymentMethods";
import { loadPartnerOpening, openingPartnerBasis, type PartnerOpeningContext } from "./openingPartnerBasis";
import { boundedRows } from "./scrum1083DoorReads";
import { partnerMovementItem } from "./scrum1083PartnerMovements";

/**
 * GL Phase 12 balance model: the partner's opening base plus every movement
 * since is an immutable partnerEquityTransactions row. The live balance is
 * always base + Σtransactions — never a directly-patched number.
 *
 * GL Phase 17: the base itself prefers openingBalanceMinor (the backfilled
 * minor-unit value) when present, falling back to converting the legacy
 * major-unit currentBalance live for rows the backfill migration hasn't
 * reached yet — see accountingMigration.backfillPartnerEquityMinorUnits.
 */
export async function derivePartnerBalanceMinor(
  ctx: QueryCtx,
  partner: Doc<"partnerEquity">,
  orgCurrency: string,
  opening: PartnerOpeningContext
): Promise<{ balanceMinor: number | null; balanceStatus: "VERIFIED" | "UNAVAILABLE"; transactionCount: number }> {
  const transactions = await ctx.db
    .query("partnerEquityTransactions")
    .withIndex("by_org_partner_time", (q) =>
      q.eq("orgId", partner.orgId).eq("partnerId", partner._id)
    )
    .collect();

  let delta = 0;
  let validMovements = true;
  for (const tx of transactions) {
    if (tx.currency !== orgCurrency || !Number.isSafeInteger(tx.amountMinor) || tx.amountMinor <= 0 ||
        (opening.parent && tx.occurredAt < opening.parent.asOfDate)) validMovements = false;
    delta += tx.type === "DRAW" ? -tx.amountMinor : tx.amountMinor;
  }
  const legacyBaseMinor = partner.openingBalanceMinor ??
    toMinorSameCurrencyOrUndefined(partner.currentBalance ?? 0, orgCurrency, orgCurrency) ?? Number.NaN;
  const basis = openingPartnerBasis(partner, orgCurrency, opening, legacyBaseMinor);
  const balanceMinor = basis.kind === "INVALID" ? null : basis.amountMinor + delta;
  if (!validMovements || !Number.isSafeInteger(balanceMinor)) {
    return { balanceMinor: null, balanceStatus: "UNAVAILABLE", transactionCount: transactions.length };
  }
  return { balanceMinor, balanceStatus: "VERIFIED", transactionCount: transactions.length };
}

export async function recordMovement(
  ctx: MutationCtx,
  args: {
    orgId: Id<"organizations">;
    partnerId: Id<"partnerEquity">;
    type: "CONTRIBUTION" | "DRAW" | "PROFIT_DISTRIBUTION";
    amountMinor: number;
    paymentMethod?: PaymentMethod;
    bankAccountId?: Id<"bankAccounts">;
    notes?: string;
    occurredAt?: number;
    actorId: Id<"users">;
    opening?: PartnerOpeningContext;
  }
): Promise<Id<"partnerEquityTransactions">> {
  if (!Number.isSafeInteger(args.amountMinor) || args.amountMinor <= 0) {
    throw new ConvexError("Amount must be a positive integer minor-unit amount.");
  }

  const currency = await getOrgCurrency(ctx, args.orgId);
  const occurredAt = args.occurredAt ?? Date.now();
  if (!Number.isSafeInteger(occurredAt) || occurredAt < 0 || occurredAt > Date.now()) {
    throw new ConvexError("Choose a valid partner movement date that is not in the future.");
  }
  const opening = args.opening ?? await loadPartnerOpening(ctx, args.orgId);
  const partner = await requireOwnedRow(ctx, args.orgId, "partnerEquity", args.partnerId, "Partner not found in this organization.");
  const legacyBase = partner.openingBalanceMinor ??
    toMinorSameCurrencyOrUndefined(partner.currentBalance ?? 0, currency, currency) ?? Number.NaN;
  if (openingPartnerBasis(partner, currency, opening, legacyBase).kind === "INVALID") {
    throw new ConvexError("The partner opening balance cannot be verified. Ask finance to review it.");
  }
  if (opening.parent && occurredAt < opening.parent.asOfDate) {
    throw new ConvexError("A partner movement cannot precede the posted opening date.");
  }
  // Use the exact predicate that postOrEnqueue uses. A CLOSING period is not
  // postable even though the general period guard has not marked it CLOSED.
  if (!(await shouldPost(ctx, args.orgId, occurredAt))) {
    throw new ConvexError("Set up accounting and open the period before recording a partner movement.");
  }

  const transactionId = await ctx.db.insert("partnerEquityTransactions", {
    orgId: args.orgId,
    partnerId: args.partnerId,
    type: args.type,
    amountMinor: args.amountMinor,
    currency,
    paymentMethod: args.paymentMethod,
    bankAccountId: args.bankAccountId,
    occurredAt,
    notes: args.notes,
    actorId: args.actorId,
    createdAt: Date.now(),
  });

  const hookArgs = {
    orgId: args.orgId,
    transactionId,
    partnerId: args.partnerId,
    amountMinor: args.amountMinor,
    currency,
    paymentMethod: args.paymentMethod,
    bankAccountId: args.bankAccountId,
    actorId: args.actorId,
    occurredAt,
  };
  if (args.type === "CONTRIBUTION") await hookCapitalContributed(ctx, hookArgs);
  else if (args.type === "DRAW") await hookPartnerDrew(ctx, hookArgs);
  else await hookProfitDistributed(ctx, hookArgs);

  return transactionId;
}

/**
 * SCRUM-1083: the ONLY door to `recordMovement` that is not the public mutation. It takes a reviewed registry item id and
 * nothing else: the partner, type, amount and date come from the registry (utils/scrum1083PartnerMovements.ts), so a caller
 * cannot choose them. It repeats the DRAW balance check of `recordEquityMovement`, refuses a movement that is already
 * recorded (the note names the item), and leaves the pilot containment of the public profit-distribution door untouched.
 * With the registry module removed, it refuses every call.
 */
export async function recordRegisteredPartnerMovement(
  ctx: MutationCtx,
  orgId: Id<"organizations">,
  itemId: string,
  actorId: Id<"users">,
): Promise<Id<"partnerEquityTransactions">> {
  const item = partnerMovementItem(orgId, itemId);
  const partnerId = item === null ? null : ctx.db.normalizeId("partnerEquity", item.partnerId);
  const partner = partnerId === null ? null : await ctx.db.get(partnerId);
  if (item === null || partnerId === null || !partner || partner.orgId !== orgId || partner.isDeleted) {
    throw new ConvexError("This partner movement is not part of the reviewed set. Nothing was recorded.");
  }
  const note = `SCRUM-1083 ${item.itemId}`;
  const recorded = await boundedRows(ctx.db.query("partnerEquityTransactions").withIndex("by_org_partner_time", (q) => q.eq("orgId", orgId).eq("partnerId", partnerId)), "the partner movements");
  if (recorded.some((row) => row.notes === note)) {
    throw new ConvexError("This partner movement was already recorded. Nothing was recorded.");
  }
  const currency = await getOrgCurrency(ctx, orgId);
  const opening = await loadPartnerOpening(ctx, orgId);
  if (item.type === "DRAW") {
    const { balanceMinor } = await derivePartnerBalanceMinor(ctx, partner, currency, opening);
    if (balanceMinor === null) throw new ConvexError("The partner balance cannot be verified. Ask finance to review it.");
    if (item.amountMinor > balanceMinor) {
      throw new ConvexError("Draw exceeds this partner's equity balance. Record a profit distribution first if the partner is drawing against undistributed profit.");
    }
  }
  return await recordMovement(ctx, {
    orgId, partnerId, type: item.type, amountMinor: item.amountMinor, notes: note, occurredAt: item.occurredAt, actorId, opening,
    // R4: the registered draws are cash paid out of the till (E10 credits 1100); the row says so, like the public draw form's CASH.
    paymentMethod: item.type === "DRAW" ? "CASH" : undefined,
  });
}

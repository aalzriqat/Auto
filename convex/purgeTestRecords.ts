/**
 * SCRUM-1023 Phase 1: the READ-ONLY dry run of the one-time test-record purge.
 *
 * `previewPurge` writes nothing. It returns the exact manifest (ids per table,
 * per-account net, owner-approved exceptions itemized, snapshot adjustments,
 * surviving references, closed-period hits, totals) the owner approves BEFORE
 * any erase exists. It is an internalQuery: not callable from a client, and it
 * must be run by the operator against the named organization only.
 *
 * There is deliberately NO mutation in this file (Phase 2 is a separate,
 * separately reviewed change that can only act on a manifest this query
 * returned `ok: true` for).
 */
import { v } from "convex/values";
import { internalQuery } from "./_generated/server";
import { buildPurgeManifest, type PurgeManifest } from "./utils/purgeManifest";

// An owner-approved exception names the EXACT events and journals that may stay unreversed and the net it
// expects of THEM per (period, account, currency, bank); nothing else is exempt (PR #908 round 1, R3).
const approvedExceptionValidator = v.object({
  rootId: v.string(),
  eventIds: v.array(v.string()),
  journalIds: v.array(v.string()),
  expectedNets: v.array(
    v.object({
      periodId: v.string(),
      accountId: v.string(),
      currency: v.string(),
      bankAccountId: v.optional(v.string()),
      netMinor: v.number(),
    }),
  ),
});

export type PreviewPurgeResult =
  | { success: true; manifest: PurgeManifest }
  | { success: false; error: string };

export const previewPurge = internalQuery({
  args: {
    orgId: v.id("organizations"),
    saleIds: v.array(v.string()),
    applicationIds: v.array(v.string()),
    expenseIds: v.array(v.string()),
    transferEventIds: v.array(v.string()),
    // Phase 1b (owner rulings 2026-11-27, second set): a CANCELLED payroll run and a fully REFUNDED deposit are roots too.
    payrollRunIds: v.optional(v.array(v.string())),
    depositIds: v.optional(v.array(v.string())),
    approvedExceptions: v.array(approvedExceptionValidator),
    // Row ids the owner approved to be purged although they are in a live money state (R4); a row is exempt only by id.
    approvedLiveRowIds: v.optional(v.array(v.string())),
    // Kept-row ids whose link field the owner approved to be emptied (deposits.resolutionSaleId changes behaviour, so it needs this).
    approvedFieldClearIds: v.optional(v.array(v.string())),
    // Phase 1d: ids of collectionPayments / depositRequests / paymentVouchers the owner lists as trace rows of a purged deposit.
    // A listing is an id overlay, never a proof: each listed row must still be proven bound to a purged deposit root.
    approvedTraceIds: v.optional(v.array(v.string())),
    // Phase 1d: ids of rows that must never be purged (the three real refunded deposits and their rows).
    protectedIds: v.optional(v.array(v.string())),
  },
  // The manifest is a large nested report typed by `PurgeManifest`; v.any() here is
  // deliberate, the success/failure envelope is what the validator pins.
  returns: v.union(
    v.object({ success: v.literal(true), manifest: v.any() }),
    v.object({ success: v.literal(false), error: v.string() }),
  ),
  handler: async (ctx, args): Promise<PreviewPurgeResult> => {
    try {
      const manifest = await buildPurgeManifest(
        ctx,
        args.orgId,
        {
          saleIds: args.saleIds,
          applicationIds: args.applicationIds,
          expenseIds: args.expenseIds,
          transferEventIds: args.transferEventIds,
          payrollRunIds: args.payrollRunIds ?? [],
          depositIds: args.depositIds ?? [],
        },
        args.approvedExceptions,
        args.approvedLiveRowIds ?? [],
        args.approvedFieldClearIds ?? [],
        undefined,
        { approvedTraceIds: args.approvedTraceIds ?? [], protectedIds: args.protectedIds ?? [] },
      );
      return { success: true, manifest };
    } catch (error) {
      console.error(error);
      return { success: false, error: "An unexpected error occurred. Please try again later." };
    }
  },
});

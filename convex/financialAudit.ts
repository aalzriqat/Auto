/**
 * Phase 7 — Financial audit log + segregation of duties enforcement
 *
 * Every sensitive financial mutation writes an immutable audit log entry.
 * Segregation of duties (SoD) rules are checked before high-risk operations.
 * The audit log itself is append-only: no update or delete mutations are exposed.
 */
import { v, ConvexError } from "convex/values";
import { query } from "./_generated/server";
import { mutation } from "./functions";
import type { Id } from "./_generated/dataModel";
import { MutationCtx } from "./_generated/server";
import { requireTenantAuth } from "./utils/tenancy";
import { PERMISSIONS } from "./utils/permissions";
import { postAccountingEvent } from "./accounting/postingEngine";
import { MANUAL_JOURNAL_EVENT, MANUAL_JOURNAL_SOURCE, MANUAL_JOURNAL_VERSION, manualJournalKey, manualJournalPayloadOf } from "./utils/manualJournalPayload";
import { requireManualJournalMemo, resolveManualJournalCurrency, validateManualJournalLines } from "./utils/manualJournalValidation";
import { canonicalCurrency, refuseCurrencyNotAsEntered, requireDraftCurrencyUnchanged } from "./utils/manualJournalSnapshot";
import type { ManualJournalLine } from "./utils/manualJournalValidation";
import { requireManualJournalDoor } from "./utils/manualJournalDoorGuard";
import { requireManualJournalNotPosted, settleDraftFromPostedEvent } from "./accounting/manualJournalProof";
import { draftPayrollReader, projectAuditRow } from "./utils/financialAuditProjection";
import type { AuditActionType } from "./utils/financialAuditProjection";
import { hasPlanFeature } from "./utils/subscriptionFeatures";

// ─── Internal: write audit entry ─────────────────────────────────────────────

import { auditLog } from "./utils/financialAuditWriter";
export { auditLog } from "./utils/financialAuditWriter";

// ─── Segregation of duties guard ─────────────────────────────────────────────

export async function checkSegregationOfDuties(
  ctx: MutationCtx,
  args: {
    orgId: Id<"organizations">;
    actorId: Id<"users">;
    priorActorId: Id<"users"> | undefined;
    operationLabel: string;
  }
): Promise<void> {
  if (!args.priorActorId) return;
  if (args.actorId === args.priorActorId) {
    const settings = await ctx.db
      .query("orgSettings")
      .withIndex("by_org", (q) => q.eq("orgId", args.orgId))
      .unique();
    const allowBypass = (settings as unknown as { allowSoDBypasses?: boolean })?.allowSoDBypasses ?? false;
    if (!allowBypass) {
      throw new ConvexError(
        `Segregation of duties violation: the same person cannot both initiate and approve ${args.operationLabel}.`
      );
    }
  }
}

// ─── Queries ──────────────────────────────────────────────────────────────────

export const listAuditLog = query({
  args: {
    orgId: v.id("organizations"),
    actorId: v.optional(v.id("users")),
    actionType: v.optional(v.string()),
    fromDate: v.optional(v.number()),
    toDate: v.optional(v.number()),
    limit: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const { role } = await requireTenantAuth(ctx, args.orgId, [PERMISSIONS.MANAGE_FINANCE]);
    const requestedLimit = args.limit ?? 50;
    if (!Number.isSafeInteger(requestedLimit) || requestedLimit < 1) {
      throw new ConvexError("limit must be a positive integer.");
    }
    const limit = Math.min(requestedLimit, 200);
    const actionType = args.actionType as AuditActionType | undefined;

    // When date bounds are specified with the time index we can push the lower
    // bound into the index scan; for actor/action branches we over-fetch and
    // slice to avoid dropping valid matches before the in-memory date filter.
    const fetchLimit = args.fromDate || args.toDate ? limit * 5 : limit;

    let entries;
    if (args.actorId) {
      entries = await ctx.db
        .query("financialAuditLog")
        .withIndex("by_org_actor", (q) => q.eq("orgId", args.orgId).eq("actorId", args.actorId!))
        .order("desc")
        .take(fetchLimit);
    } else if (actionType) {
      entries = await ctx.db
        .query("financialAuditLog")
        .withIndex("by_org_action", (q) =>
          q.eq("orgId", args.orgId).eq("actionType", actionType)
        )
        .order("desc")
        .take(fetchLimit);
    } else if (args.fromDate) {
      // Use time index so fromDate is pushed into the scan, not post-filtered.
      entries = await ctx.db
        .query("financialAuditLog")
        .withIndex("by_org_time", (q) =>
          q.eq("orgId", args.orgId).gte("occurredAt", args.fromDate!)
        )
        .order("desc")
        .take(fetchLimit);
    } else {
      entries = await ctx.db
        .query("financialAuditLog")
        .withIndex("by_org_time", (q) => q.eq("orgId", args.orgId))
        .order("desc")
        .take(fetchLimit);
    }

    // Apply remaining date bounds in memory (after the index scan).
    if (args.fromDate || args.toDate) {
      entries = entries.filter((e) => {
        if (args.fromDate && e.occurredAt < args.fromDate) return false;
        if (args.toDate && e.occurredAt > args.toDate) return false;
        return true;
      });
    }

    let accounting: Promise<boolean> | undefined;
    const access = {
      needsPayroll: draftPayrollReader(ctx, args.orgId),
      hasAccounting: () => accounting ??= hasPlanFeature(ctx, args.orgId, "accounting"),
    };
    return Promise.all(entries.slice(0, limit).map(entry => projectAuditRow(ctx, role, entry, access)));
  },
});

// ─── Manual journal — true two-person approval (phase 10) ───────────────────

const manualJournalLineValidator = v.object({
  accountId: v.id("chartOfAccounts"),
  debitMinor: v.number(),
  creditMinor: v.number(),
  bankAccountId: v.optional(v.id("bankAccounts")),
  description: v.optional(v.string()),
});

// SCRUM-1057: moved unchanged (validateManualJournalLines) / rewritten (resolveManualJournalCurrency) into
// utils/manualJournalValidation.ts so this file stays under its size ceiling; re-exported for the other doors.
export { validateManualJournalLines } from "./utils/manualJournalValidation";
export type { ManualJournalLine } from "./utils/manualJournalValidation";

function manualJournalFingerprint(
  memo: string,
  lines: ManualJournalLine[],
  accountingDate: number | undefined
): string {
  // SCRUM-50: the accounting date is part of what makes a journal that journal.
  // Two drafts with identical memo and lines but different dates are DIFFERENT
  // journals, so leaving the date out would let a retried key silently return
  // the first draft and discard the second date — the same silent substitution
  // this ticket exists to remove, just relocated to the idempotency guard.
  return JSON.stringify({
    memo,
    accountingDate,
    lines: lines.map((l) => ({ a: l.accountId, b: l.bankAccountId ?? null, d: l.debitMinor, c: l.creditMinor, t: l.description ?? null })),
  });
}

export const createManualJournal = mutation({
  args: {
    orgId: v.id("organizations"),
    memo: v.string(),
    lines: v.array(manualJournalLineValidator),
    idempotencyKey: v.string(),
    // SCRUM-50 / c16529 — OPTIONAL AT THE TRANSPORT BOUNDARY, MANDATORY IN THE
    // HANDLER.
    //
    // ⚠️ WHAT THIS DOES *NOT* BUY, stated first because an earlier version of
    // this comment claimed it and was wrong. Optional does NOT make the two
    // deploys compatible. Once this backend is live, a call from the current
    // client — which sends no `accountingDate` at all — fails either way: a
    // required validator would reject it with an ArgumentValidationError, and
    // this optional one lets it reach the handler, which refuses it below.
    // Both outcomes are a 100% failure of manual-journal creation. The only
    // thing optional buys on that path is a readable business message instead
    // of a raw validator error. It is a better error, not availability.
    //
    // What actually prevents the skew is that Stage A ships NO client change:
    // `main` auto-deploys the frontend while the Convex backend deploy is
    // separately owner-gated, so merging this alone leaves the live client and
    // the live backend exactly as they were.
    //
    // The residual hazard is therefore OPERATIONAL, not structural, and it is
    // recorded against SCRUM-201 rather than papered over here:
    //
    //     backend activation WITHOUT the Stage-B client
    //       = manual-journal creation fully unavailable until Stage B ships.
    //
    // The rule itself is not weakened. The handler refuses a missing date
    // before any write, so no dateless draft can be created through the
    // backend whatever the caller sends — and softening that to restore
    // availability would reinstate the exact defect this ticket removes.
    accountingDate: v.optional(v.number()),
    // SCRUM-1142: the currency the caller converted its decimals with. Optional so an older client still works.
    expectedCurrency: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const { user, membership } = await requireTenantAuth(ctx, args.orgId, [PERMISSIONS.MANAGE_FINANCE]);
    await requireManualJournalDoor(ctx, args.orgId, membership);
    requireManualJournalMemo(args.memo);

    // FAIL CLOSED, BEFORE ANY WRITE.
    //
    // The accounting date is an assertion the preparer makes about which period
    // the economic event belongs to. It is never inferred, never defaulted and
    // never taken from the clock — that inference IS the defect this ticket
    // removes, so re-introducing it here as a convenience would undo the fix at
    // its own front door.
    if (args.accountingDate === undefined) {
      throw new ConvexError(
        "A manual journal must state the accounting date the entry belongs to. Supply the date explicitly and submit it again."
      );
    }

    // Refused here rather than at approval: a draft carrying an unusable date
    // could never be approved, and a draft that can only ever be rejected is a
    // dead end handed to the reviewer instead of to the person who can fix it.
    //
    // `Number.isFinite` alone is NOT enough, and both review seats found this
    // independently. JavaScript's Date domain stops at +/-8.64e15 ms, so
    // 8640000000000001 is a perfectly finite safe integer whose `toISOString()`
    // throws RangeError. Accepting one would persist a draft that can never be
    // approved and that counts against EVERY period-close checklist until
    // somebody rejects it.
    if (
      !Number.isFinite(args.accountingDate) ||
      Number.isNaN(new Date(args.accountingDate).getTime())
    ) {
      throw new ConvexError("The manual journal's accounting date is not a valid date.");
    }
    const accountingDate = args.accountingDate;

    validateManualJournalLines(args.lines);

    // SCRUM-1142: the idempotency lookup comes FIRST. A replay returns what was stored and compares `expectedCurrency`
    // only with the STORED currency; it never re-resolves today's currency, so a drift between create and a retry
    // cannot refuse (or re-denominate) a draft that already exists.
    const fingerprint = manualJournalFingerprint(args.memo, args.lines, accountingDate);
    const existing = await ctx.db
      .query("manualJournalDrafts")
      .withIndex("by_org_idempotency", (q) =>
        q.eq("orgId", args.orgId).eq("idempotencyKey", args.idempotencyKey)
      )
      .first();
    if (existing) {
      const priorFingerprint = manualJournalFingerprint(
        existing.memo,
        existing.lines,
        existing.accountingDate
      );
      if (priorFingerprint !== fingerprint) {
        throw new ConvexError("Idempotency key reused with different journal content.");
      }
      if (args.expectedCurrency !== undefined && existing.currency !== undefined) {
        const expected = canonicalCurrency(args.expectedCurrency);
        if (expected !== existing.currency) refuseCurrencyNotAsEntered(args.expectedCurrency.trim(), existing.currency);
      }
      return { alreadyCreated: true, draftId: existing._id };
    }

    // A fresh create: the currency the journal resolves to NOW is the one saved, and the amounts the caller converted
    // must have been converted in it.
    const resolved = await resolveManualJournalCurrency(ctx, args.orgId, args.lines);
    const draftCurrency = canonicalCurrency(resolved.currency);
    // Defensive guard, unreachable today: resolveManualJournalCurrency throws (scaleForCurrency) before it can return a code canonicalCurrency rejects; an equivalent mutant.
    if (draftCurrency === null) throw new ConvexError("This journal's currency is not supported, so it cannot be saved.");
    if (args.expectedCurrency !== undefined && canonicalCurrency(args.expectedCurrency) !== draftCurrency) {
      refuseCurrencyNotAsEntered(args.expectedCurrency.trim(), draftCurrency);
    }

    const now = Date.now();
    const draftId = await ctx.db.insert("manualJournalDrafts", {
      orgId: args.orgId,
      status: "PENDING_APPROVAL",
      memo: args.memo,
      lines: args.lines,
      accountingDate,
      currency: draftCurrency,
      idempotencyKey: args.idempotencyKey,
      createdBy: user._id,
      createdAt: now,
    });

    await auditLog(ctx, {
      orgId: args.orgId,
      actorId: user._id,
      actionType: "CREATE_MANUAL_JOURNAL_DRAFT",
      resourceType: "manualJournalDrafts",
      resourceId: draftId.toString(),
      description: `Manual journal draft submitted for approval: ${args.memo}`,
      after: { lines: args.lines.length, currency: draftCurrency },
      idempotencyKey: args.idempotencyKey,
    });

    return { alreadyCreated: false, draftId };
  },
});

export const approveManualJournal = mutation({
  args: {
    orgId: v.id("organizations"),
    draftId: v.id("manualJournalDrafts"),
  },
  handler: async (ctx, args) => {
    const { user, membership } = await requireTenantAuth(ctx, args.orgId, [PERMISSIONS.MANAGE_FINANCE]);
    await requireManualJournalDoor(ctx, args.orgId, membership);

    const draft = await ctx.db.get(args.draftId);
    if (!draft || draft.orgId !== args.orgId) {
      throw new ConvexError("Manual journal draft not found.");
    }
    if (draft.status !== "PENDING_APPROVAL") {
      throw new ConvexError("This manual journal has already been resolved.");
    }
    // Segregation of duties: the approver must differ from the creator. Hardcoded, not routed through
    // checkSegregationOfDuties/allowSoDBypasses: a manual journal is the unrestricted GL posting, so this
    // check (Phase 10) is unbypassable.
    if (draft.createdBy === user._id) {
      throw new ConvexError("Manual journal reviewer cannot be the same as the poster.");
    }
    // Round 2: a draft whose envelope the internal door already posted settles on that journal, before any precondition.
    const settled = await settleDraftFromPostedEvent(ctx, draft, user._id);
    if (settled) return { resourceId: settled.toString(), journalId: settled };

    const totalDebits = validateManualJournalLines(draft.lines);
    requireManualJournalMemo(draft.memo);
    // SCRUM-1142: post in the SAVED currency, and only when the live resolution still equals it (otherwise a coded
    // refusal; the draft stays pending and nothing is written).
    const effectiveCurrency = await requireDraftCurrencyUnchanged(ctx, args.orgId, draft);

    // `now` is approval-time AUDIT metadata only — postedAt, decidedAt,
    // createdAt. It is deliberately NOT the accounting date (SCRUM-50). Both
    // facts are real and they are not the same fact: one says when the money
    // moved, the other says when a human signed off.
    const now = Date.now();

    // A draft written before SCRUM-50 carries no declared date, and there is no
    // honest way to supply one here. `Date.now()` is the precise defect this
    // closes, and the draft's creation timestamp would invent an accounting
    // assertion the preparer never made. Refuse, and let the operator resubmit
    // with a date they actually chose.
    const accountingDate = draft.accountingDate;
    if (accountingDate === undefined) {
      throw new ConvexError(
        "This manual journal draft carries no accounting date, so it cannot be posted. It was prepared before the accounting date became explicit. Reject it and resubmit the journal with the date the entry belongs to."
      );
    }
    // Defence in depth, and NOT redundant with the guard in
    // createManualJournal: that one only protects drafts that came through
    // createManualJournal. A row written directly — a migration, an admin tool,
    // a future caller — would otherwise reach the formatting below and throw an
    // uncaught RangeError instead of a refusal an operator can act on.
    if (Number.isNaN(new Date(accountingDate).getTime())) {
      throw new ConvexError(
        "This manual journal draft carries an unusable accounting date, so it cannot be posted. Reject it and resubmit the journal with a valid date."
      );
    }
    const declaredDay = new Date(accountingDate).toISOString().slice(0, 10);

    // The period containing the DECLARED date, not today's; inline to avoid a
    // circular import with accountingPeriods.ts.
    const period = await ctx.db
      .query("accountingPeriods")
      .withIndex("by_org_startDate", (q) => q.eq("orgId", args.orgId))
      .filter((q) =>
        q.and(
          q.lte(q.field("startDate"), accountingDate),
          q.gte(q.field("endDate"), accountingDate)
        )
      )
      .first();
    if (!period) {
      throw new ConvexError(
        `No accounting period covers ${declaredDay}. Open the period for that date, or resubmit the journal with a date the books cover.`
      );
    }
    if (period.status === "CLOSED" || period.status === "LOCKED") {
      throw new ConvexError(
        `The accounting period covering ${declaredDay} is ${period.status}. Manual journal posting not allowed.`
      );
    }
    if (period.status === "FUTURE") {
      throw new ConvexError(`The accounting period covering ${declaredDay} has not been opened yet.`);
    }

    // SCRUM-1057 D3: one MANUAL_JOURNAL_POSTED event through the posting engine, the single writer of journal rows.
    // The engine's proof hook re-derives the whole envelope from the stored draft, so nothing here is trusted by it.
    const posted = await postAccountingEvent(ctx, {
      orgId: args.orgId,
      eventType: MANUAL_JOURNAL_EVENT,
      sourceType: MANUAL_JOURNAL_SOURCE,
      sourceId: draft._id,
      eventVersion: MANUAL_JOURNAL_VERSION,
      accountingDate,
      occurredAt: now,
      currency: effectiveCurrency,
      idempotencyKey: manualJournalKey(draft._id),
      payload: manualJournalPayloadOf(draft),
      actorId: user._id,
    });
    const journalId = posted.journalEntryId;
    if (!journalId) throw new ConvexError("The manual journal could not be posted. Nothing was posted.");
    await ctx.db.patch(draft._id, {
      status: "POSTED",
      reviewedBy: user._id,
      decidedAt: now,
      journalEntryId: journalId,
    });

    await auditLog(ctx, {
      orgId: args.orgId,
      actorId: user._id,
      actionType: "POST_MANUAL_JOURNAL",
      resourceType: "journalEntries",
      resourceId: journalId.toString(),
      description: `Manual journal posted: ${draft.memo}`,
      after: { lines: draft.lines.length, totalDebits, createdBy: draft.createdBy, draftId: draft._id, currency: effectiveCurrency },
    });

    return { resourceId: journalId.toString(), journalId };
  },
});

export const rejectManualJournal = mutation({
  args: {
    orgId: v.id("organizations"),
    draftId: v.id("manualJournalDrafts"),
    rejectionReason: v.string(),
  },
  handler: async (ctx, args) => {
    const { user, membership } = await requireTenantAuth(ctx, args.orgId, [PERMISSIONS.MANAGE_FINANCE]);
    await requireManualJournalDoor(ctx, args.orgId, membership);

    if (!args.rejectionReason.trim()) {
      throw new ConvexError("A rejection reason is required.");
    }

    const draft = await ctx.db.get(args.draftId);
    if (!draft || draft.orgId !== args.orgId) {
      throw new ConvexError("Manual journal draft not found.");
    }
    if (draft.status !== "PENDING_APPROVAL") {
      throw new ConvexError("This manual journal has already been resolved.");
    }
    // Hardcoded SoD, as in approveManualJournal (not checkSegregationOfDuties/allowSoDBypasses).
    if (draft.createdBy === user._id) {
      throw new ConvexError("Manual journal reviewer cannot be the same as the poster.");
    }
    await requireManualJournalNotPosted(ctx, args.orgId, draft._id);
    const now = Date.now();
    await ctx.db.patch(draft._id, {
      status: "REJECTED",
      reviewedBy: user._id,
      decidedAt: now,
      rejectionReason: args.rejectionReason,
    });

    await auditLog(ctx, {
      orgId: args.orgId,
      actorId: user._id,
      actionType: "REJECT_MANUAL_JOURNAL",
      resourceType: "manualJournalDrafts",
      resourceId: draft._id.toString(),
      description: `Manual journal rejected: ${draft.memo} — ${args.rejectionReason}`,
      after: { createdBy: draft.createdBy, rejectionReason: args.rejectionReason },
    });
  },
});

export const listPendingManualJournals = query({
  args: { orgId: v.id("organizations") },
  handler: async (ctx, args) => {
    await requireTenantAuth(ctx, args.orgId, [PERMISSIONS.MANAGE_FINANCE]);

    const drafts = await ctx.db
      .query("manualJournalDrafts")
      .withIndex("by_org_status", (q) => q.eq("orgId", args.orgId).eq("status", "PENDING_APPROVAL"))
      .order("desc")
      .collect();

    return Promise.all(
      drafts.map(async (draft) => {
        const creator = await ctx.db.get(draft.createdBy);
        return {
          ...draft,
          creatorName: creator?.name || creator?.email || "Unknown",
        };
      })
    );
  },
});

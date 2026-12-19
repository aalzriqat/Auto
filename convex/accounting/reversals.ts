// ⚠️ SCRUM-302 — imported FIRST, deliberately. `utils/orgLifecycle` and
// `utils/webhookLog` are leaves: neither imports anything from this
// application. Appended at the END of an import block, the binding was
// still uninitialized when a module cycle re-entered this file mid-init
// (`Cannot access '__vite_ssr_import_9__' before initialization`, thrown
// from enqueuePendingPost under full-suite ordering only). A leaf with no
// app edges is safe to initialize before anything that can participate in
// a cycle, so it goes above every local import.
import { assertOrgEconomicallyActive } from "../utils/orgLifecycle";
import { cashDepositRecoveryKey, matchesCashDepositRecoveryReversal, usesCashDepositRecoveryKey } from "../utils/cashDepositRecoveryLedger";
import {
  fixedAssetPostingRefusal,
  refuseFixedAssetLifecycle,
} from "../utils/fixedAssetLifecycleContainment";
import { ConvexError } from "convex/values";
import { Doc, Id } from "../_generated/dataModel";
import { MutationCtx } from "../_generated/server";
import { assertPostingAllowed } from "../accountingPeriods";
import { OPENING_DEPOSIT_REFUND_SOURCE } from "../utils/openingDepositRefundPosting";
import { scaleForCurrency } from "../utils/money";
import { simplePayloadHash, validateBalance, LineSpec } from "./postingRules";
import { auditLog } from "../utils/financialAuditWriter";
import { incrementAccountSnapshot } from "./accountSnapshots";
import { MANUAL_JOURNAL_EVENT } from "../utils/manualJournalPayload";
import { requireTreasuryReversal, TREASURY_TRANSFER_EVENT } from "./treasuryTransfer";
import { LATE_BANK_OPENING_EVENT, refuseLateBankOpening } from "./lateBankOpening";
import { PREPAID_RECLASS_EVENT, refusePrepaidReclass } from "./prepaidReclassification";
import { EXPENSE_PREPAID_EVENT, refuseExpensePrepaid } from "./openingExpenseCorrection";
import { PRE_SYSTEM_EVENT, refusePreSystem } from "./preSystemRecognition";
import { PRE_SYSTEM_UNDO_EVENT } from "./preSystemUndo";
import { requireManualJournalReversal } from "./manualJournalReversalGuard";
import { assertNoActiveCorrectionOn, POST_CUTOVER_EVENT, refusePostCutover } from "./postCutoverCorrection";
import { OPENING_CLAIM_CORRECTION_EVENT } from "../utils/openingSupplierClaimCorrectionPayload";
import { isScrum1083Event } from "../utils/scrum1083CloseEntryPayload";
import { refuseNovemberCloseReversal } from "./scrum1083CloseEntry";
import { isEstarRetiredEvent } from "../utils/scrum1082EstarPayload";
import { refuseEstarRetiredReversal } from "./scrum1082EstarEvent";
import { assertNotNovemberCloseOccurrence } from "./scrum1083CloseOccurrence";
import { AppErrorCode } from "../utils/errors";
import { resolvePrepaidScheduleSource } from "../utils/openingPrepaidBasis";
import {
  isReservedReceiptKey,
  isReservedReceiptTuple,
  occurrenceReversalIdempotencyKey,
  rehydrateReceiptOccurrence,
} from "./receiptOccurrence";

export interface ReversalCommand {
  orgId: Id<"organizations">;
  originalEventId: Id<"accountingEvents">;
  reversalDate: number;
  reason: string;
  actorId: Id<"users">;
  idempotencyKey: string;
  cashDepositRecovery?: true;
}

export interface ReversalResult {
  reversalEventId: Id<"accountingEvents">;
  reversalJournalEntryId: Id<"journalEntries">;
  alreadyReversed: boolean;
}

type PostedReversal = Doc<"accountingEvents"> & { journalEntryId: Id<"journalEntries"> };

/**
 * ⚠️ SCRUM-515 — "reversed" is a claim about the ledger, so the ledger must
 * prove it. Success is allowed only when the row in hand is a live, journaled
 * JOURNAL_REVERSAL of THIS original (or, in the outbox, a reversal of THIS
 * original is queued). A key or link that leads anywhere else — a forward
 * event, a reversal of a different event, a reversal that was itself reversed,
 * a PENDING/FAILED row — belongs to a different obligation and fails closed.
 */
export function isPostedReversalOf(
  e: Doc<"accountingEvents"> | null | undefined,
  originalId: Id<"accountingEvents">
): e is PostedReversal {
  return (
    e?.eventType === "JOURNAL_REVERSAL" &&
    e.reversalOfEventId === originalId &&
    e.status === "POSTED" &&
    !!e.journalEntryId
  );
}

function alreadyReversedResult(reversal: PostedReversal): ReversalResult {
  return {
    reversalEventId: reversal._id,
    reversalJournalEntryId: reversal.journalEntryId,
    alreadyReversed: true,
  };
}

/**
 * The error for a reversal idempotency key held by something other than a
 * reversal of `originalId`. Plain Error (internal invariant, server-side text
 * only), always thrown before any write.
 */
export function reversalKeyConflict(
  key: string,
  holder: string,
  originalId: Id<"accountingEvents">
): Error {
  return new Error(
    `Reversal idempotency key "${key}" is already held by ${holder}, ` +
      `not by a reversal of ${originalId} (SCRUM-515).`
  );
}

export async function reverseAccountingEvent(
  ctx: MutationCtx,
  cmd: ReversalCommand
): Promise<ReversalResult> {
  // ⚠️ SCRUM-302 — this function does NOT route through `postAccountingEvent`;
  // it writes its own accountingEvents, journalEntries and journalLines rows
  // directly (the standing note beside JOURNAL_REVERSAL in `postingRules.ts`
  // says so). So the engine's lifecycle refusal does not cover it, and a
  // reversal is a NEW economic footprint even though it unwinds an old one.
  // A suspended or destructively-purged organization must not acquire one.
  await assertOrgEconomicallyActive(ctx, cmd.orgId);

  const original = await ctx.db.get(cmd.originalEventId);
  if (!original || original.orgId !== cmd.orgId) {
    throw new ConvexError("Accounting event not found in this organization.");
  }
  if (cmd.cashDepositRecovery || usesCashDepositRecoveryKey(cmd.idempotencyKey)) {
    if (cmd.cashDepositRecovery !== true || original.sourceType !== "deposits" ||
      original.eventType !== "DEPOSIT_FORFEITED" || cmd.idempotencyKey !== cashDepositRecoveryKey(original.sourceId)) {
      throw new ConvexError("This journal key is reserved for the cash deposit recovery.");
    }
  }
  if (matchesCashDepositRecoveryReversal(original)) {
    throw new ConvexError("This deposit recovery requires an operational correction and cannot be reversed in the ledger.");
  }
  // ⚠️ SCRUM-560 / SCRUM-760 RULING 4 — NO FIXED-ASSET REVERSAL WHILE THE LIFECYCLE IS OFF.
  // The reversal of a capitalization, depreciation, impairment or disposal is part of the
  // lifecycle and would unwind only the journal, leaving the asset row, accumulated
  // depreciation and the derecognition state untouched. The ORIGINAL event is classified (by
  // its source or its four event types), so reversals of every other family stay available.
  // Before any write, so the refusal is atomic even for a caller that catches. Throws the
  // coded `FIXED_ASSET_LIFECYCLE_DISABLED` refusal.
  if (fixedAssetPostingRefusal({ eventType: original.eventType, sourceType: original.sourceType })) {
    refuseFixedAssetLifecycle("FIXED_ASSET_LIFECYCLE_DISABLED");
  }
  // Reversing just the journal would leave the customer deposit and payment records refunded.
  if (original.sourceType === OPENING_DEPOSIT_REFUND_SOURCE) {
    throw new ConvexError("Opening deposit refunds require finance review and cannot be reversed through the generic ledger.");
  }
  // No governed partner reversal exists. A journal-only reversal would leave the native movement unchanged.
  // Keep this in the shared engine so internal callers cannot split the books.
  if (original.sourceType === "partnerEquityTransactions") {
    throw new ConvexError("Partner movements cannot be reversed through the generic ledger.");
  }
  if (original.sourceType === "prepaidExpenseSchedules" &&
      ["PREPAID_EXPENSE_AMORTIZED", "PREPAID_EXPENSE_REFUNDED", "PREPAID_EXPENSE_WRITTEN_OFF"].includes(original.eventType)) {
    const rawScheduleId = (original.payload as { scheduleId?: unknown })?.scheduleId;
    const scheduleId = typeof rawScheduleId === "string" ? ctx.db.normalizeId("prepaidExpenseSchedules", rawScheduleId) : null;
    if (!scheduleId) throw new ConvexError("The prepaid source cannot be verified for a generic reversal.");
    const source = await resolvePrepaidScheduleSource(ctx, cmd.orgId, scheduleId);
    if (source.kind === "OPENING") {
      throw new ConvexError("Opening prepaid amortization requires a separate finance review before reversal.");
    }
    if (source.kind === "UNAVAILABLE") throw new ConvexError("The prepaid source cannot be verified for a generic reversal.");
  }
  // ⚠️ SCRUM-858 — THE OPENING-BALANCE JOURNAL IS NOT REVERSIBLE THROUGH THIS ENGINE.
  // The cutover journal is written with no accounting event, so no legitimate caller holds an event
  // that points at it. If one ever does (a mis-linked or legacy row), swapping its debits and credits
  // here would mark the opening journal REVERSED without touching the subledger rows it materialised
  // (advances, recoverables, payables, prepaid schedules, partner capital). Only the governed opening
  // reset may undo it. Before any write, so the refusal is atomic even for a caller that catches.
  if (original.journalEntryId) {
    const originalJournal = await ctx.db.get(original.journalEntryId);
    if (originalJournal?.category === "OPENING_BALANCE" || originalJournal?.sourceType === "openingBalanceVoid") {
      throw new ConvexError("The opening balance journal cannot be reversed through the generic ledger reversal.");
    }
  }

  // ⚠️ SCRUM-515 (S515-R1) — the key-holder lookups run BEFORE every success
  // path, including the REVERSED early return below: an idempotency key held by
  // a row of a different obligation must fail closed even when the requested
  // original is already reversed under some other key.
  const existingReversal = await ctx.db
    .query("accountingEvents")
    .withIndex("by_org_idempotency", (q) =>
      q.eq("orgId", cmd.orgId).eq("idempotencyKey", cmd.idempotencyKey)
    )
    .unique();
  const queuedHolder = await ctx.db
    .query("pendingAccountingEvents")
    .withIndex("by_org_idempotency", (q) =>
      q.eq("orgId", cmd.orgId).eq("idempotencyKey", cmd.idempotencyKey)
    )
    .unique();
  // A same-target reversal in ANY status stays here so the D1/D1c logic below
  // decides it; only a holder of a different obligation is refused outright.
  if (
    existingReversal &&
    !(existingReversal.eventType === "JOURNAL_REVERSAL" && existingReversal.reversalOfEventId === original._id)
  ) {
    throw reversalKeyConflict(
      cmd.idempotencyKey,
      `accounting event ${existingReversal._id} (${existingReversal.eventType}, ${existingReversal.status})`,
      cmd.originalEventId
    );
  }
  // The outbox's own REVERSE row for THIS original is the only legitimate queued holder.
  if (
    queuedHolder &&
    !(queuedHolder.kind === "REVERSE" && queuedHolder.originalEventId === original._id)
  ) {
    throw reversalKeyConflict(
      cmd.idempotencyKey,
      `queued outbox row ${queuedHolder._id} (${queuedHolder.kind}, ${queuedHolder.status})`,
      cmd.originalEventId
    );
  }

  if (original.status === "REVERSED") {
    if (original.reversedByEventId) {
      const reversalEvent = await ctx.db.get(original.reversedByEventId);
      // SCRUM-515: the link must prove a live reversal of THIS event.
      if (isPostedReversalOf(reversalEvent, original._id)) {
        return alreadyReversedResult(reversalEvent);
      }
    }
    throw new ConvexError("This accounting event has already been reversed.");
  }
  if (original.status !== "POSTED") {
    throw new ConvexError(`Cannot reverse an event with status "${original.status}".`);
  }
  if (!original.journalEntryId) {
    throw new ConvexError("Original event has no linked journal entry.");
  }
  if (original.eventType === TREASURY_TRANSFER_EVENT) await requireTreasuryReversal(ctx, original, cmd.reversalDate);
  // SCRUM-1012: a bank's late opening is permanent. A reversal would reopen the once-per-bank door on a stated figure
  // the books have since been built on, with no second reviewer. A correction needs its own owner ruling.
  if (original.eventType === LATE_BANK_OPENING_EVENT) refuseLateBankOpening(AppErrorCode.LATE_BANK_OPENING_NOT_REVERSIBLE);
  // SCRUM-961: no reversal door in v1. A journal-only reversal would leave the advance rows and the reduced schedule in place.
  if (original.eventType === PREPAID_RECLASS_EVENT) refusePrepaidReclass(AppErrorCode.PREPAID_RECLASS_REVERSAL);
  if (original.eventType === PRE_SYSTEM_EVENT || original.eventType === PRE_SYSTEM_UNDO_EVENT) refusePreSystem(AppErrorCode.PRE_SYSTEM_NOT_REVERSIBLE);
  // SCRUM-1054: the schedule it created would stay behind a journal-only reversal.
  if (original.eventType === EXPENSE_PREPAID_EVENT) refuseExpensePrepaid(AppErrorCode.EXP_PREPAID_NOT_REVERSIBLE);
  // SCRUM-1019: a correction is undone through itself; an original a live correction offsets cannot be reversed under it.
  if (original.eventType === POST_CUTOVER_EVENT || original.eventType === OPENING_CLAIM_CORRECTION_EVENT) refusePostCutover(AppErrorCode.POST_CUTOVER_NOT_REVERSIBLE);
  // SCRUM-1083: the November 2026 close entries are permanent; a reversal needs its own owner ruling.
  if (isScrum1083Event(original.eventType)) refuseNovemberCloseReversal();
  // SCRUM-1082: the retirement of the duplicated opening stock row is permanent too (reversing it would count the car twice again).
  if (isEstarRetiredEvent(original.eventType)) refuseEstarRetiredReversal();
  // SCRUM-1083: the payroll and advance events the close wrote through the ordinary hooks are just as permanent. They share
  // their event types with every other payroll event, so the original is classified by the row it points at, not by type.
  await assertNotNovemberCloseOccurrence(ctx, original);
  await assertNoActiveCorrectionOn(ctx, original.orgId, original._id);
  // SCRUM-1057 D4: a manual journal is undone only through its two-person request (engine-level, for every caller).
  await requireManualJournalReversal(ctx, { ...original, journalEntryId: original.journalEntryId }, cmd);

  // ⚠️ SCRUM-249 — THE RESERVED KEY NAMESPACE IS CLOSED ON THIS DOOR TOO.
  //
  // A reversal writes an `accountingEvents` row carrying the caller's
  // `idempotencyKey`, so `internal.accountingLedger.reverse` is a second way to
  // occupy the receipt authority's key space — and once a row holds
  // `collection_payment_<paymentId>`, `postOrEnqueue` drops the genuine receipt
  // silently, exactly as in the forward case. Reserving the namespace here as
  // well is what makes the forward guard's claim true rather than approximate.
  //
  // Stated precisely, because the boundary matters: this restricts WHICH KEY a
  // reversal may be written under, not WHICH EVENTS may be reversed. The only
  // reserved-namespace key any caller may use is the one derived from the
  // occurrence actually being reversed, proven from the ORIGINAL EVENT'S OWN
  // PERSISTED COLUMNS rather than from anything the caller supplied.
  // `reverseReceiptOccurrence` derives exactly that key and is unaffected;
  // `clearCheque`'s `cheque_return_after_clear_<chequeId>` lives outside the
  // namespace and is untouched.
  //
  // ⚠️ WHAT THIS DELIBERATELY DOES NOT DO: it does not decide whether a generic
  // operator may reverse a certified receipt occurrence at all. That is a real
  // and separate authority question, it would refuse `clearCheque`'s existing
  // direct reversal of a `collectionPayments`-sourced event, and that surface
  // belongs to SCRUM-130. Recorded as an open boundary rather than closed by
  // implication.
  if (isReservedReceiptKey(cmd.idempotencyKey)) {
    // Rehydration is attempted ONLY when the original really is a reserved
    // receipt occurrence. Calling it unconditionally also fails closed — the
    // cross-family check refuses a `JOURNAL_REVERSAL` or an `expenses` snapshot
    // — but it reports "snapshot is not a direct collection", which describes
    // the wrong problem to whoever hit it. Reversing an unrelated event under a
    // reserved key is not a malformed snapshot; it is taking a namespace that
    // is not yours, and the error should say so.
    const sanctioned = isReservedReceiptTuple(original.eventType, original.sourceType)
      ? occurrenceReversalIdempotencyKey(
          rehydrateReceiptOccurrence({
            orgId: cmd.orgId,
            snapshot: {
              eventType: original.eventType,
              sourceType: original.sourceType,
              sourceId: original.sourceId,
              eventVersion: original.eventVersion,
            },
          })
        )
      : null;
    if (cmd.idempotencyKey !== sanctioned) {
      throw new ConvexError(
        `Refusing a reversal under a reserved receipt idempotency key (SCRUM-249). ` +
          `"${cmd.idempotencyKey}" is inside the direct-collection receipt authority's key space, ` +
          `and the only sanctioned key for reversing ${original.eventType}/${original.sourceType}/` +
          `${original.sourceId}@v${original.eventVersion} is the one derived from that occurrence.`
      );
    }
  }

  // SCRUM-515: a held key counts only if its holder is a live reversal of THIS
  // original (holders of other obligations were already refused above).
  if (existingReversal) {
    if (isPostedReversalOf(existingReversal, original._id)) {
      return alreadyReversedResult(existingReversal);
    }
    throw reversalKeyConflict(
      cmd.idempotencyKey,
      `accounting event ${existingReversal._id} (${existingReversal.eventType}, ${existingReversal.status})`,
      cmd.originalEventId
    );
  }

  // Validate the reversal date falls in an open period
  const periodId = await assertPostingAllowed(ctx, cmd.orgId, cmd.reversalDate);

  // Load original journal lines
  const originalLines = await ctx.db
    .query("journalLines")
    .withIndex("by_journal_entry", (q) => q.eq("journalEntryId", original.journalEntryId!))
    .collect();

  if (originalLines.length === 0) {
    throw new ConvexError("Original journal entry has no lines — cannot reverse.");
  }

  // Build inverted lines (swap debits and credits)
  const invertedLines: (typeof originalLines[number])[] = originalLines.map((l) => ({
    ...l,
    debitMinor: l.creditMinor,
    creditMinor: l.debitMinor,
    accountingDate: cmd.reversalDate,
  }));

  // Validate balance of inverted lines
  const lineSpecs: LineSpec[] = invertedLines.map((l) => ({
    accountSystemKey: "CASH_ON_HAND" as never,
    debitMinor: l.debitMinor,
    creditMinor: l.creditMinor,
  }));
  validateBalance(lineSpecs);

  const currency = original.currency;
  const scale = scaleForCurrency(currency);
  const now = Date.now();

  // Build reversal payload
  const reversalPayload = {
    originalEventId: original._id.toString(),
    originalEventType: original.eventType,
    reason: cmd.reason,
  };

  // Create reversal accounting event
  const reversalEventId = await ctx.db.insert("accountingEvents", {
    orgId: cmd.orgId,
    eventType: "JOURNAL_REVERSAL",
    sourceType: original.sourceType,
    sourceId: original.sourceId,
    eventVersion: original.eventVersion + 1,
    idempotencyKey: cmd.idempotencyKey,
    occurredAt: now,
    accountingDate: cmd.reversalDate,
    currency,
    payload: reversalPayload,
    payloadHash: await simplePayloadHash(reversalPayload),
    status: "PENDING",
    reversalOfEventId: original._id,
    createdBy: cmd.actorId,
    createdAt: now,
  });

  // Create reversal journal entry
  const reversalJournalEntryId = await ctx.db.insert("journalEntries", {
    orgId: cmd.orgId,
    accountingEventId: reversalEventId,
    journalNumber: "pending",
    accountingDate: cmd.reversalDate,
    periodId,
    sourceType: original.sourceType,
    sourceId: original.sourceId,
    category: "REVERSAL",
    memo: `Reversal of journal for ${original.eventType}: ${cmd.reason}`,
    status: "POSTED",
    currency,
    reversalOfJournalEntryId: original.journalEntryId,
    postedBy: cmd.actorId,
    postedAt: now,
    createdAt: now,
  });

  const journalNumber = `JE-${reversalJournalEntryId.toString().replace(/[^a-z0-9]/gi, "").slice(-10).toUpperCase()}`;
  await ctx.db.patch(reversalJournalEntryId, { journalNumber });

  // Write inverted journal lines, incrementing the same running snapshots
  // (GL Phase 18) the original posting incremented — since debit/credit are
  // already swapped here, this naturally nets the reversed entry's effect
  // back out of the running balance.
  // SCRUM-1057 3a: a mirror line is marked exactly when the original line it undoes is marked (per line, in the same order), and only
  // under the manual event type of the loaded original (same organization, checked above). A manual journal posted before the mark
  // existed has unmarked lines: its mirror stays unmarked, so the readers never net half of it and hide an unrelated difference.
  const manualEvent = original.eventType === MANUAL_JOURNAL_EVENT;
  for (let i = 0; i < invertedLines.length; i++) {
    const l = invertedLines[i];
    const manual = manualEvent && originalLines[i].manualJournal === true;
    await ctx.db.insert("journalLines", {
      orgId: cmd.orgId,
      journalEntryId: reversalJournalEntryId,
      lineNumber: i + 1,
      accountId: l.accountId,
      debitMinor: l.debitMinor,
      creditMinor: l.creditMinor,
      currency,
      scale,
      accountingDate: cmd.reversalDate,
      branchId: l.branchId,
      vehicleId: l.vehicleId,
      customerId: l.customerId,
      salespersonId: l.salespersonId,
      cashierId: l.cashierId,
      financeCompanyId: l.financeCompanyId,
      // SCRUM-54: the reversal returns money to the SAME physical bank; an
      // unstamped reversal line would leave the bank's balance unattributable.
      bankAccountId: l.bankAccountId,
      payerNameSnapshot: l.payerNameSnapshot,
      description: l.description ? `[REVERSAL] ${l.description}` : "[REVERSAL]",
      ...(manual ? { manualJournal: true as const } : {}),
    });
    await incrementAccountSnapshot(ctx, {
      orgId: cmd.orgId,
      accountId: l.accountId,
      currency,
      periodId,
      debitMinor: l.debitMinor,
      creditMinor: l.creditMinor,
      manual,
    });
  }

  // Mark reversal event as posted
  await ctx.db.patch(reversalEventId, { status: "POSTED", journalEntryId: reversalJournalEntryId });

  // Mark original event as reversed and link the reversal journal
  await ctx.db.patch(original._id, { status: "REVERSED", reversedByEventId: reversalEventId });

  // Mark original journal entry as reversed
  await ctx.db.patch(original.journalEntryId!, {
    status: "REVERSED",
    reversedByJournalEntryId: reversalJournalEntryId,
  });

  // Immutable financial audit record for the reversal (REVERSE_EVENT).
  await auditLog(ctx, {
    orgId: cmd.orgId,
    actorId: cmd.actorId,
    actionType: "REVERSE_EVENT",
    resourceType: "journalEntries",
    resourceId: reversalJournalEntryId.toString(),
    description: `Reversed ${original.eventType} (${original.sourceType}/${original.sourceId}): ${cmd.reason}`,
    before: {
      originalEventId: original._id.toString(),
      originalJournalEntryId: original.journalEntryId!.toString(),
    },
    after: { reversalEventId: reversalEventId.toString(), journalNumber },
    idempotencyKey: cmd.idempotencyKey,
  });

  return { reversalEventId, reversalJournalEntryId, alreadyReversed: false };
}

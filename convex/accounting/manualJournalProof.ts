import { ConvexError } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";
import { assertManualJournalsEnabled } from "../utils/manualJournalContainment";
import {
  MANUAL_JOURNAL_EVENT, MANUAL_JOURNAL_SOURCE, MANUAL_JOURNAL_VERSION, manualJournalKey, manualJournalPayload,
} from "../utils/manualJournalPayload";
import { requireManualJournalMemo, resolveManualJournalCurrency, validateManualJournalLines } from "../utils/manualJournalValidation";
import type { LineSpec } from "./postingRules";

const unverified = () => new ConvexError("The manual journal could not be verified. Nothing was posted.");

/**
 * Account-id lines are accepted for this event type only. Resolves each to its chart row, proving it belongs to the
 * organization and is active; the engine reads the row's system key for the bank attribution check. Keyed by line index.
 */
export async function resolveAccountIdLines(
  ctx: MutationCtx,
  cmd: { orgId: Id<"organizations">; eventType: string },
  lines: ReadonlyArray<LineSpec>,
): Promise<Map<number, Doc<"chartOfAccounts">>> {
  const resolved = new Map<number, Doc<"chartOfAccounts">>();
  for (const [idx, spec] of lines.entries()) {
    if (spec.accountId === undefined) continue;
    if (cmd.eventType !== MANUAL_JOURNAL_EVENT) throw new ConvexError("This event type cannot post to an account by id.");
    const accountId = ctx.db.normalizeId("chartOfAccounts", spec.accountId);
    const account = accountId ? await ctx.db.get(accountId) : null;
    if (!account || account.orgId !== cmd.orgId || !account.active) throw unverified();
    resolved.set(idx, account);
  }
  return resolved;
}

/**
 * Engine-side proof, run by `postAccountingEvent` for this event type only. Whatever the caller sent, the envelope
 * must equal the stored PENDING_APPROVAL draft of the organization, so no caller chooses another account, amount,
 * bank, date or memo, and the poster is never the preparer.
 */
export async function requireManualJournalPosting(
  ctx: MutationCtx,
  command: {
    orgId: Id<"organizations">; currency: string; sourceType: string; sourceId: string; eventVersion: number;
    accountingDate: number; idempotencyKey: string; payload: unknown; actorId: Id<"users">; branchId?: Id<"branches">;
  },
): Promise<void> {
  // SCRUM-795/1057: the pilot switch holds for every caller of the engine, not only the public doors.
  assertManualJournalsEnabled();
  // The draft carries no branch, so an envelope that names one is not the stored draft. (occurredAt has no stored counterpart to pin.)
  if (command.branchId !== undefined) throw unverified();
  if (command.sourceType !== MANUAL_JOURNAL_SOURCE || command.eventVersion !== MANUAL_JOURNAL_VERSION) throw unverified();
  const parsed = manualJournalPayload.safeParse(command.payload);
  if (!parsed.success) throw unverified();
  const payload = parsed.data;
  const draftId = ctx.db.normalizeId("manualJournalDrafts", payload.draftId);
  if (!draftId || command.sourceId !== payload.draftId || command.idempotencyKey !== manualJournalKey(payload.draftId)) throw unverified();
  const draft = await ctx.db.get(draftId);
  if (!draft || draft.orgId !== command.orgId || draft.status !== "PENDING_APPROVAL") throw unverified();
  if (draft.createdBy === command.actorId) throw new ConvexError("Manual journal reviewer cannot be the same as the poster.");
  if (draft.accountingDate === undefined || draft.accountingDate !== command.accountingDate || draft.memo !== payload.memo) throw unverified();
  requireManualJournalMemo(draft.memo);
  validateManualJournalLines(draft.lines);
  if (payload.lines.length !== draft.lines.length) throw unverified();
  const same = draft.lines.every((line, idx) => {
    const sent = payload.lines[idx];
    return sent.accountId === line.accountId && sent.bankAccountId === line.bankAccountId && sent.debitMinor === line.debitMinor &&
      sent.creditMinor === line.creditMinor && sent.description === line.description;
  });
  if (!same) throw unverified();
  const { currency } = await resolveManualJournalCurrency(ctx, command.orgId, draft.lines);
  if (currency.toUpperCase() !== command.currency.toUpperCase()) throw unverified();
}

/**
 * SCRUM-1057 (Seat 2 B2): the internal post door can post a draft's untampered envelope without the draft leaving
 * PENDING_APPROVAL. Rejecting it then would leave a posted journal behind a REJECTED draft that no reversal door can find.
 * Looks the event up by the key the engine's own replay check uses.
 */
export async function requireManualJournalNotPosted(ctx: MutationCtx, orgId: Id<"organizations">, draftId: Id<"manualJournalDrafts">): Promise<void> {
  const held = await ctx.db.query("accountingEvents")
    .withIndex("by_org_idempotency", (q) => q.eq("orgId", orgId).eq("idempotencyKey", manualJournalKey(draftId))).unique();
  if (held && held.sourceType === MANUAL_JOURNAL_SOURCE && held.sourceId === draftId) {
    throw new ConvexError("This manual journal has already been posted and cannot be rejected.");
  }
}
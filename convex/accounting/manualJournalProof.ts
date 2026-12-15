import { ConvexError } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";
import { auditLog } from "../utils/financialAuditWriter";
import { assertOrgEconomicallyActive } from "../utils/orgLifecycle";
import { canonicalManualJournalDraftId } from "../utils/manualJournalDraftId";
import {
  MANUAL_JOURNAL_EVENT, MANUAL_JOURNAL_SOURCE, MANUAL_JOURNAL_VERSION, manualJournalKey, manualJournalPayload,
} from "../utils/manualJournalPayload";
import { requireManualJournalMemo, validateManualJournalLines } from "../utils/manualJournalValidation";
import { requireDraftCurrencyUnchanged } from "../utils/manualJournalSnapshot";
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
  // The draft carries no branch, so an envelope that names one is not the stored draft. (occurredAt has no stored counterpart to pin.)
  if (command.branchId !== undefined) throw unverified();
  if (command.sourceType !== MANUAL_JOURNAL_SOURCE || command.eventVersion !== MANUAL_JOURNAL_VERSION) throw unverified();
  const parsed = manualJournalPayload.safeParse(command.payload);
  if (!parsed.success) throw unverified();
  const payload = parsed.data;
  // Seat 2 B3: the id, the source id and the key must all be the CANONICAL id, never a second spelling of it.
  const draftId = canonicalManualJournalDraftId(ctx, payload.draftId);
  // (A null result never equals the string, so the equality below also refuses an unknown id.)
  if (draftId !== payload.draftId || command.sourceId !== draftId || command.idempotencyKey !== manualJournalKey(draftId)) throw unverified();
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
  // SCRUM-1142: the envelope must be in the draft's SAVED currency, and the live resolution must still equal it. The
  // same rule approveManualJournal uses, so the internal door cannot post a drifted or currency-less draft.
  const saved = await requireDraftCurrencyUnchanged(ctx, command.orgId, draft);
  // The envelope is compared EXACTLY, never normalised: the engine writes `command.currency` as sent, so " JOD " or "jod"
  // here would put a second spelling of the currency on the event, the journal and its lines.
  if (command.currency !== saved) throw unverified();
}

/**
 * SCRUM-1057 (Seat 2 B2): the internal post door can post a draft's untampered envelope without the draft leaving
 * PENDING_APPROVAL. Rejecting it then would leave a posted journal behind a REJECTED draft that no reversal door can find.
 * Looks the event up by the key the engine's own replay check uses.
 */
export async function requireManualJournalNotPosted(ctx: MutationCtx, orgId: Id<"organizations">, draftId: Id<"manualJournalDrafts">): Promise<void> {
  const held = await ctx.db.query("accountingEvents")
    .withIndex("by_org_idempotency", (q) => q.eq("orgId", orgId).eq("idempotencyKey", manualJournalKey(draftId))).unique();
  // Only this draft's own event blocks the rejection. An event of another family under the key is no journal of this
  // draft, so the invariant (a live journal is never behind a REJECTED draft) holds, and rejecting is the draft's only exit.
  if (held && held.eventType === MANUAL_JOURNAL_EVENT && held.sourceType === MANUAL_JOURNAL_SOURCE && held.sourceId === draftId) {
    throw new ConvexError("This manual journal has already been posted and cannot be rejected.");
  }
}

/**
 * SCRUM-1057 (round 2): the internal post door can post a draft's untampered envelope and leave the draft pending. If a
 * period then closes or an account is deactivated, approve's own precondition checks would refuse before the engine's
 * replay, stranding a posted journal. Called right after approve's ownership, status and segregation checks: when the
 * draft's own event is already posted, settles the draft on that journal (the writes a normal approve makes, once) and
 * returns its id; posts nothing. Returns null when nothing holds the key. An event of another family refuses.
 */
export async function settleDraftFromPostedEvent(
  ctx: MutationCtx,
  draft: Doc<"manualJournalDrafts">,
  reviewerId: Id<"users">,
): Promise<Id<"journalEntries"> | null> {
  // SCRUM-1057 3a (H5): settling writes the draft and an audit row, so it refuses a suspended or purging organization like the engine does.
  await assertOrgEconomicallyActive(ctx, draft.orgId);
  const held = await ctx.db.query("accountingEvents")
    .withIndex("by_org_idempotency", (q) => q.eq("orgId", draft.orgId).eq("idempotencyKey", manualJournalKey(draft._id))).unique();
  if (!held) return null;
  if (held.eventType !== MANUAL_JOURNAL_EVENT || held.sourceType !== MANUAL_JOURNAL_SOURCE || held.sourceId !== draft._id) {
    throw new ConvexError("This manual journal's posting key is held by another accounting event. Nothing was changed.");
  }
  if ((held.status !== "POSTED" && held.status !== "REVERSED") || !held.journalEntryId) return null;
  await ctx.db.patch(draft._id, { status: "POSTED", reviewedBy: reviewerId, decidedAt: Date.now(), journalEntryId: held.journalEntryId });
  await auditLog(ctx, {
    orgId: draft.orgId, actorId: reviewerId, actionType: "POST_MANUAL_JOURNAL", resourceType: "journalEntries",
    resourceId: held.journalEntryId.toString(), description: `Manual journal posted: ${draft.memo}`,
    after: { lines: draft.lines.length, totalDebits: draft.lines.reduce((sum, l) => sum + l.debitMinor, 0), createdBy: draft.createdBy, draftId: draft._id, currency: held.currency },
  });
  return held.journalEntryId;
}

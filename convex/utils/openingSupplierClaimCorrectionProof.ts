import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";
import { resolveSystemAccount } from "../accounting/chartAccountsRead";
import { SYSTEM_KEYS } from "./defaultChart";
import {
  createOpeningSettlementReader, resolveOpeningSettlementBasis, type OpeningSettlementBasis, type OpeningSettlementReader,
} from "./openingSettlementBasis";
import { openingDatabase, type OpeningReadCtx } from "./openingSourceIdentity";
import {
  claimCorrectionLegs, OPENING_CLAIM_APPLY_VERSION, OPENING_CLAIM_CORRECTION_EVENT, OPENING_CLAIM_CORRECTION_SOURCE, OPENING_CLAIM_UNDO_VERSION,
  openingClaimCorrectionKey, openingClaimCorrectionVersion, parseOpeningClaimCorrectionPayload,
  type ClaimCorrectionDirection, type OpeningClaimCorrectionPayload, type SuspenseSide,
} from "./openingSupplierClaimCorrectionPayload";

/**
 * SCRUM-1019: the ONE proof of "this opening claim row carries a verified reduction", shared by the row's basis reader
 * (receipts, receipt reversal, lists, both reconciliations) and by the pre-system ceiling. PERMANENT: it reads stored
 * events only and never the one-time registry, so it keeps working after the one-time doors are removed.
 *
 * Fail closed, in the way `verifiedPrepaidReduction` is: no event of the type for the row is a reduction of 0; an apply
 * that is POSTED, names this recovery, draft and row key, whose journal is POSTED, not reversed, dated at the opening
 * date and whose lines equal the payload (the credit on the row's own opening control account) is the reduction; an
 * apply and an undo that are both proven and agree are 0 again; anything else (an unknown version, a non-POSTED event,
 * an undo without an apply, a journal that differs) is `null`, which every caller treats as UNAVAILABLE, never as 0.
 */
type Ctx = OpeningReadCtx | MutationCtx;
type AvailableBasis = Extract<OpeningSettlementBasis, { kind: "AVAILABLE" }>;
type RecoveryRow = Doc<"supplierCostRecoveries">;

/** Every event of this type for one row is at most an apply and an undo; more than this is a contradiction. */
const EVENTS_PER_ROW_BOUND = 4;
/** `.take(n)` gives no signal that more rows exist, so a read that returns this many is treated as unprovable. */
export const CLAIM_CORRECTION_READ_BOUND = 100;
const LINES_BOUND = 10;

export interface ClaimCorrectionInForce {
  /** What the row is currently reduced by (0 when none, or when the correction was undone). */
  reductionMinor: number;
  /** The part of it that debited Retained Earnings, in force under the same condition. */
  retainedEarningsMinor: number;
  /** The Opening Balance Suspense part and its side (0 and DEBIT when nothing is in force). */
  suspenseMinor: number;
  suspenseSide: SuspenseSide;
  openingDraftId: string;
}

/** Nothing in force for the draft: no reduction, and no part of any kind. */
const none = (openingDraftId: string): ClaimCorrectionInForce =>
  ({ reductionMinor: 0, retainedEarningsMinor: 0, suspenseMinor: 0, suspenseSide: "DEBIT", openingDraftId });

type ExpectedLine = { accountId: Id<"chartOfAccounts">; debitMinor: number; creditMinor: number };

async function expectedLines(
  ctx: Ctx, orgId: Id<"organizations">, payload: OpeningClaimCorrectionPayload, basis: AvailableBasis,
): Promise<ExpectedLine[]> {
  const out: ExpectedLine[] = [];
  for (const leg of claimCorrectionLegs(payload, payload.direction)) {
    // The control leg is on the row's OWN opening control account, whatever that account is.
    const accountId = leg.kind === "CONTROL" ? basis.accountId
      : await resolveSystemAccount(ctx, orgId, leg.kind === "RETAINED" ? SYSTEM_KEYS.RETAINED_EARNINGS : SYSTEM_KEYS.OPENING_SUSPENSE);
    out.push({ accountId, debitMinor: leg.debitMinor, creditMinor: leg.creditMinor });
  }
  return out;
}

/** The event's payload when the event, its journal and its lines all agree with the row and its basis; else null. */
async function provenEventPayload(
  ctx: Ctx, orgId: Id<"organizations">, recovery: Extract<RecoveryRow, { origin: "OPENING" }>, basis: AvailableBasis,
  event: Doc<"accountingEvents">, direction: ClaimCorrectionDirection,
): Promise<OpeningClaimCorrectionPayload | null> {
  const payload = parseOpeningClaimCorrectionPayload(event.payload);
  const recoveryId = String(recovery._id);
  if (!payload || payload.direction !== direction || payload.recoveryId !== recoveryId ||
      payload.openingDraftId !== String(basis.draftId) || payload.openingRowKey !== basis.rowKey ||
      payload.reductionMinor >= basis.amountMinor) return null;
  if (event.orgId !== orgId || event.status !== "POSTED" || event.eventType !== OPENING_CLAIM_CORRECTION_EVENT ||
      event.sourceType !== OPENING_CLAIM_CORRECTION_SOURCE || event.sourceId !== recoveryId ||
      event.eventVersion !== openingClaimCorrectionVersion(direction) ||
      event.idempotencyKey !== openingClaimCorrectionKey(recoveryId, direction) ||
      event.currency.toUpperCase() !== basis.currency.toUpperCase() || event.accountingDate !== basis.asOfDate ||
      event.journalEntryId === undefined) return null;
  const db = openingDatabase(ctx);
  const journal = await db.get(event.journalEntryId);
  if (!journal || journal.orgId !== orgId || journal.status !== "POSTED" || journal.reversedByJournalEntryId !== undefined ||
      journal.category !== "ADJUSTMENT" || journal.sourceType !== OPENING_CLAIM_CORRECTION_SOURCE || journal.sourceId !== recoveryId ||
      journal.accountingEventId !== event._id || journal.accountingDate !== basis.asOfDate ||
      journal.currency?.toUpperCase() !== basis.currency.toUpperCase()) return null;
  const lines = await db.query("journalLines").withIndex("by_journal_entry", (q) => q.eq("journalEntryId", journal._id)).take(LINES_BOUND + 1);
  if (lines.length > LINES_BOUND) return null;
  let expected: ExpectedLine[];
  try { expected = await expectedLines(ctx, orgId, payload, basis); } catch { return null; }
  if (lines.length !== expected.length) return null;
  const used = new Set<number>();
  for (const line of lines) {
    if (line.orgId !== orgId || line.currency.toUpperCase() !== basis.currency.toUpperCase() || line.accountingDate !== basis.asOfDate) return null;
    const index = expected.findIndex((want, i) => !used.has(i) && want.accountId === line.accountId &&
      want.debitMinor === line.debitMinor && want.creditMinor === line.creditMinor);
    if (index < 0) return null;
    used.add(index);
  }
  return payload;
}

/** The state the stored events of ONE row prove, or null when they cannot be proven. `rows` is every event of the row. */
async function claimStateOf(
  ctx: Ctx, orgId: Id<"organizations">, recovery: Extract<RecoveryRow, { origin: "OPENING" }>,
  rows: ReadonlyArray<Doc<"accountingEvents">>, basis: AvailableBasis | null,
): Promise<ClaimCorrectionInForce | null> {
  if (rows.length === 0) return none(String(recovery.openingBalanceDraftId));
  if (rows.length > 2 || basis === null) return null;
  const apply = rows.filter((row) => row.eventVersion === OPENING_CLAIM_APPLY_VERSION);
  const undo = rows.filter((row) => row.eventVersion === OPENING_CLAIM_UNDO_VERSION);
  // An unknown version, a duplicated version or an undo without an apply is a contradiction.
  if (apply.length + undo.length !== rows.length || apply.length > 1 || undo.length > 1 || apply.length === 0) return null;
  const applied = await provenEventPayload(ctx, orgId, recovery, basis, apply[0], "apply");
  if (applied === null) return null;
  const draftId = String(basis.draftId);
  if (undo.length === 0) {
    return {
      reductionMinor: applied.reductionMinor, retainedEarningsMinor: applied.retainedEarningsMinor, suspenseMinor: applied.suspenseMinor,
      suspenseSide: applied.suspenseSide, openingDraftId: draftId,
    };
  }
  const undone = await provenEventPayload(ctx, orgId, recovery, basis, undo[0], "undo");
  if (undone === null || undone.itemId !== applied.itemId || undone.reductionMinor !== applied.reductionMinor ||
      undone.retainedEarningsMinor !== applied.retainedEarningsMinor || undone.suspenseMinor !== applied.suspenseMinor ||
      undone.suspenseSide !== applied.suspenseSide) return null;
  return none(draftId);
}

async function basisOf(
  ctx: Ctx, orgId: Id<"organizations">, recovery: Extract<RecoveryRow, { origin: "OPENING" }>, reader?: OpeningSettlementReader,
): Promise<AvailableBasis | null> {
  try {
    const basis = await resolveOpeningSettlementBasis(
      ctx, orgId, { draftId: recovery.openingBalanceDraftId, rowKey: recovery.openingRowKey }, "SUPPLIER_RECOVERABLE", reader);
    return basis.kind === "AVAILABLE" ? basis : null;
  } catch {
    return null;
  }
}

/** Every stored event of this type for one recovery row, bounded: the apply and the undo are at most two. */
export async function claimCorrectionEvents(ctx: Ctx, orgId: Id<"organizations">, recoveryId: string): Promise<Doc<"accountingEvents">[]> {
  return await openingDatabase(ctx).query("accountingEvents")
    .withIndex("by_org_event_source_version", (q) => q.eq("orgId", orgId).eq("eventType", OPENING_CLAIM_CORRECTION_EVENT)
      .eq("sourceType", OPENING_CLAIM_CORRECTION_SOURCE).eq("sourceId", recoveryId))
    .take(EVENTS_PER_ROW_BOUND + 1);
}

/** What the stored events prove for a row: the reduction in force, or null (unavailable). Only an OPENING row can carry one. */
export async function claimCorrectionInForce(
  ctx: Ctx, orgId: Id<"organizations">, recovery: RecoveryRow, known?: { basis?: AvailableBasis; reader?: OpeningSettlementReader },
): Promise<ClaimCorrectionInForce | null> {
  if (recovery.origin !== "OPENING") return none("");
  const rows = await claimCorrectionEvents(ctx, orgId, String(recovery._id));
  if (rows.length === 0) return none(String(recovery.openingBalanceDraftId));
  if (rows.length > EVENTS_PER_ROW_BOUND) return null;
  return await claimStateOf(ctx, orgId, recovery, rows, known?.basis ?? await basisOf(ctx, orgId, recovery, known?.reader));
}

/**
 * How much a verified correction takes out of this opening claim row's allocation: 0 when none exists (or it was
 * undone), the proven reduction when one is applied, and null when the history cannot be proven.
 * `known` carries a basis the caller already resolved, so a row is not proven twice.
 */
export async function verifiedClaimReduction(
  ctx: Ctx, orgId: Id<"organizations">, recovery: RecoveryRow, known?: { basis?: AvailableBasis; reader?: OpeningSettlementReader },
): Promise<number | null> {
  const state = await claimCorrectionInForce(ctx, orgId, recovery, known);
  return state === null ? null : state.reductionMinor;
}

/**
 * The part of the opening entry's credit to Retained Earnings that applied (not undone) claim corrections of ONE opening
 * draft have debited. One bounded range read over the organisation's events of this type, then each row's own proof; a
 * read that comes back full, or any proof that fails, is null (unavailable), never 0.
 */
export async function appliedRetainedCorrectionsMinor(ctx: Ctx, orgId: Id<"organizations">, draftId: Id<"openingBalanceDrafts">): Promise<number | null> {
  const db = openingDatabase(ctx);
  const events = await db.query("accountingEvents")
    .withIndex("by_org_event_source_version", (q) => q.eq("orgId", orgId).eq("eventType", OPENING_CLAIM_CORRECTION_EVENT)
      .eq("sourceType", OPENING_CLAIM_CORRECTION_SOURCE))
    .take(CLAIM_CORRECTION_READ_BOUND + 1);
  if (events.length > CLAIM_CORRECTION_READ_BOUND) return null;
  if (events.length === 0) return 0;
  const bySource = new Map<string, Doc<"accountingEvents">[]>();
  for (const event of events) bySource.set(event.sourceId, [...(bySource.get(event.sourceId) ?? []), event]);
  const reader = createOpeningSettlementReader(ctx, orgId);
  let total = 0;
  for (const [sourceId, rows] of bySource) {
    const recoveryId = db.normalizeId("supplierCostRecoveries", sourceId);
    const recovery = recoveryId === null ? null : await db.get(recoveryId);
    if (!recovery || recovery.orgId !== orgId || recovery.origin !== "OPENING") return null;
    const state = await claimStateOf(ctx, orgId, recovery, rows, await basisOf(ctx, orgId, recovery, reader));
    if (state === null) return null;
    if (state.openingDraftId === String(draftId)) total += state.retainedEarningsMinor;
    if (!Number.isSafeInteger(total)) return null;
  }
  return total;
}

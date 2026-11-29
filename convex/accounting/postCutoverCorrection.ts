import { ConvexError } from "convex/values";
import type { Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { CORRECTION_KEYS, LOANS_FROM_INDIVIDUALS_CODE, THIRD_PARTY_FUNDS_HELD_CODE } from "../utils/correctionChart";
import { SYSTEM_KEYS, type SystemKey } from "../utils/defaultChart";
import { AppErrorCode, throwAppError } from "../utils/errors";
import {
  correctionEventKey, correctionLineDescription, correctionSourceId, correctionVersion, parseCorrectionPayload,
  POST_CUTOVER_APPLY_VERSION, POST_CUTOVER_EVENT, POST_CUTOVER_SOURCE, POST_CUTOVER_UNDO_VERSION,
  type CorrectionPayload,
} from "../utils/postCutoverCorrectionPayload";
import { proveCorrectionPosting } from "../utils/scrum1019Inspection";
import { ensureSystemAccount } from "./chartAccountsProvision";
import type { LineSpec, RuleResult } from "./postingRules";

/**
 * SCRUM-1019: the post-cutover correction event family. PERMANENT: the event type, its rule, the reversal guard and
 * the engine hook stay after the one-time item registry and doors are deleted.
 *
 * What an event of this type can be is fixed here, not by its caller: exactly two journal lines, one on cash on hand
 * and one on Opening Balance Suspense, funds held for third parties, loans from individuals or sales consideration
 * reductions, equal and on opposite sides. The bank control account cannot appear. The hook proves the rest (which
 * item, which figures, which date) against the reviewed registry, so no internal caller can post another journal
 * under this type.
 */
export { POST_CUTOVER_EVENT, POST_CUTOVER_SOURCE, correctionEventKey } from "../utils/postCutoverCorrectionPayload";

type CorrectionCode = typeof AppErrorCode.POST_CUTOVER_NOT_REVERSIBLE | typeof AppErrorCode.POST_CUTOVER_OFFSET_ACTIVE;

/** English text of each refusal; `ServerError_<code>` in lib/i18n/domains/postCutoverCorrectionErrors.ts carries the Arabic. */
export const POST_CUTOVER_MESSAGES: Record<CorrectionCode, string> = {
  POST_CUTOVER_NOT_REVERSIBLE: "A post-cutover correction cannot be reversed here. It is undone through the correction itself. Nothing was changed.",
  POST_CUTOVER_OFFSET_ACTIVE:
    "A post-cutover correction offsets or stands on this entry. Undo that correction first, then reverse this entry. Nothing was changed.",
};

export function refusePostCutover(code: CorrectionCode): never {
  return throwAppError(code, POST_CUTOVER_MESSAGES[code]);
}

const ACCOUNT_KEY: Record<string, SystemKey> = {
  CASH_ON_HAND: SYSTEM_KEYS.CASH_ON_HAND,
  OPENING_SUSPENSE: SYSTEM_KEYS.OPENING_SUSPENSE,
  THIRD_PARTY_FUNDS_HELD: SYSTEM_KEYS.THIRD_PARTY_FUNDS_HELD,
  LOANS_FROM_INDIVIDUALS: SYSTEM_KEYS.LOANS_FROM_INDIVIDUALS,
  SALES_CONSIDERATION_REDUCTIONS: SYSTEM_KEYS.SALES_CONSIDERATION_REDUCTIONS,
};

/**
 * The journal an event of this type posts. Pure. An undo is the mirror of the stored lines (each debit becomes the
 * credit of the same account), so one stored figure set serves both directions.
 */
export function ruleCorrection(value: unknown): RuleResult {
  const payload = parseCorrectionPayload(value);
  if (!payload) throw new ConvexError("The post-cutover correction could not be verified.");
  const [first, second] = payload.lines;
  const counter = first.account === "CASH_ON_HAND" ? second : first;
  const cash = first.account === "CASH_ON_HAND" ? first : second;
  if (cash.account !== "CASH_ON_HAND" || counter.account === "CASH_ON_HAND" || cash.side === counter.side ||
      cash.amountMinor !== counter.amountMinor) {
    throw new ConvexError("The post-cutover correction could not be verified.");
  }
  if (payload.lines.some((line) => line.financeCompanyId !== undefined && line.account !== "SALES_CONSIDERATION_REDUCTIONS")) {
    throw new ConvexError("The post-cutover correction could not be verified.");
  }
  const lines: LineSpec[] = payload.lines.map((line) => {
    const debit = (line.side === "DEBIT") !== (payload.direction === "undo");
    return {
      accountSystemKey: ACCOUNT_KEY[line.account],
      debitMinor: debit ? line.amountMinor : 0,
      creditMinor: debit ? 0 : line.amountMinor,
      description: correctionLineDescription(line.description, payload.direction),
      ...(line.financeCompanyId !== undefined ? { financeCompanyId: line.financeCompanyId } : {}),
    };
  });
  return {
    lines,
    memo: payload.direction === "apply" ? `Post-cutover correction ${payload.itemId}` : `Post-cutover correction ${payload.itemId} undone`,
    category: "ADJUSTMENT",
  };
}

/**
 * Engine-side proof, called from `postAccountingEvent` for this event type only. The envelope (source, version, key)
 * is checked here; the item itself is proved against the reviewed registry by `proveCorrectionPosting`.
 */
export async function requirePostCutoverCorrectionPosting(
  ctx: MutationCtx,
  command: {
    orgId: Id<"organizations">; currency: string; sourceType: string; sourceId: string; eventVersion: number;
    accountingDate: number; idempotencyKey: string; payload: unknown;
  },
): Promise<void> {
  const unverified = () => new ConvexError("The post-cutover correction could not be verified.");
  const payload = parseCorrectionPayload(command.payload);
  if (!payload || command.sourceType !== POST_CUTOVER_SOURCE) throw unverified();
  if (command.eventVersion !== correctionVersion(payload.direction) ||
      command.idempotencyKey !== correctionEventKey(payload.itemId, payload.direction) ||
      command.sourceId !== correctionSourceId(payload)) throw unverified();
  await proveCorrectionPosting(ctx, command, payload);
}

/**
 * The reversal guard. Reversing an original that a correction offsets would restore its cash a second time. Read from
 * the stored correction events (by the original event id, through `by_org_event_source_version`), never from the item
 * registry, so it keeps working after the registry is removed. Refuses while an apply (version 1) is POSTED and no
 * undo (version 2) is POSTED.
 *
 * It also refuses when an applied, not-undone correction STANDS ON the event (a C item names its finance-company
 * forward in `payload.standsOnEventId`; its own sourceId is the item id, so the fast path above cannot see it). There
 * is no index by payload field, so the organisation's correction events are read through the same index prefix,
 * bounded, and a full read that cannot be shown complete refuses (fail closed). Apply and undo are paired by sourceId.
 */
export async function assertNoActiveCorrectionOn(
  ctx: QueryCtx | MutationCtx, orgId: Id<"organizations">, originalEventId: Id<"accountingEvents">,
): Promise<void> {
  await assertNoActiveOffset(ctx, orgId, originalEventId);
  const all = await ctx.db
    .query("accountingEvents")
    .withIndex("by_org_event_source_version", (q) => q.eq("orgId", orgId).eq("eventType", POST_CUTOVER_EVENT).eq("sourceType", POST_CUTOVER_SOURCE))
    .take(STANDS_ON_READ_LIMIT);
  if (all.length === STANDS_ON_READ_LIMIT) refusePostCutover(AppErrorCode.POST_CUTOVER_OFFSET_ACTIVE);
  const undone = new Set(all.filter((row) => row.eventVersion === POST_CUTOVER_UNDO_VERSION && row.status === "POSTED").map((row) => row.sourceId));
  const standsOn = (row: { payload: unknown }) => (row.payload as { standsOnEventId?: unknown } | null)?.standsOnEventId === String(originalEventId);
  if (all.some((row) => row.eventVersion === POST_CUTOVER_APPLY_VERSION && row.status === "POSTED" && standsOn(row) && !undone.has(row.sourceId))) {
    refusePostCutover(AppErrorCode.POST_CUTOVER_OFFSET_ACTIVE);
  }
}

const STANDS_ON_READ_LIMIT = 200;

async function assertNoActiveOffset(
  ctx: QueryCtx | MutationCtx, orgId: Id<"organizations">, originalEventId: Id<"accountingEvents">,
): Promise<void> {
  const rows = await ctx.db
    .query("accountingEvents")
    .withIndex("by_org_event_source_version", (q) =>
      q.eq("orgId", orgId).eq("eventType", POST_CUTOVER_EVENT).eq("sourceType", POST_CUTOVER_SOURCE).eq("sourceId", String(originalEventId)))
    .take(5);
  const applied = rows.some((row) => row.eventVersion === POST_CUTOVER_APPLY_VERSION && row.status === "POSTED");
  const undone = rows.some((row) => row.eventVersion === POST_CUTOVER_UNDO_VERSION && row.status === "POSTED");
  if (applied && !undone) refusePostCutover(AppErrorCode.POST_CUTOVER_OFFSET_ACTIVE);
}

/** Creates the two correction liability accounts for an organisation that lacks them (insert-if-missing, like every other group). */
export async function ensureCorrectionAccounts(ctx: MutationCtx, orgId: Id<"organizations">, actorId: Id<"users">): Promise<void> {
  await ensureSystemAccount(ctx, orgId, actorId, CORRECTION_KEYS.THIRD_PARTY_FUNDS_HELD, THIRD_PARTY_FUNDS_HELD_CODE);
  await ensureSystemAccount(ctx, orgId, actorId, CORRECTION_KEYS.LOANS_FROM_INDIVIDUALS, LOANS_FROM_INDIVIDUALS_CODE);
}

export type { CorrectionPayload };

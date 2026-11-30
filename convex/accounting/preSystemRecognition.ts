import { ConvexError } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import type { DefaultAccountDef } from "../utils/chartTypes";
import { PRE_SYSTEM_CHART_ROWS, PRE_SYSTEM_KEYS } from "../utils/preSystemChart";
import { SYSTEM_KEYS } from "../utils/defaultChart";
import { AppErrorCode, throwAppError } from "../utils/errors";
import { loadOpeningSourceIdentity } from "../utils/openingSourceIdentity";
import { appliedRetainedCorrectionsMinor } from "../utils/openingSupplierClaimCorrectionProof";
import { openingJournalLines } from "../utils/openingVoidProof";
import { checkPostingAllowed } from "../utils/postingPeriod";
import {
  PRE_SYSTEM_READ_BOUND, PRE_SYSTEM_SOURCE, PRE_SYSTEM_VERSION, preSystemKey, preSystemPayload, preSystemResult,
} from "../utils/preSystemRecognitionProof";
import type { RuleResult } from "./postingRules";

export { PRE_SYSTEM_EVENT, PRE_SYSTEM_SOURCE, PRE_SYSTEM_VERSION, preSystemKey } from "../utils/preSystemRecognitionProof";

/**
 * SCRUM-997: sales and cost of sales that the owner attests, for the days of the opening month before the system started,
 * are recognised in that month's Profit and Loss by one posted journal per approved recognition:
 *   Dr Retained Earnings (3100) margin, Dr Cost of Sales Before System Start cost, Cr Sales Before System Start sales,
 * dated at the opening entry's accounting date. Total equity is unchanged and the opening entry is never touched. The
 * attestation, not the system, carries the correctness of the two figures; the system only bounds the margin by what
 * the opening entry actually credited to Retained Earnings. The net-only mode (two people who hold only the net result)
 * posts two lines instead: Dr Retained Earnings (3100) net result, Cr Net Result of Deals Before System Start (4191).
 */
export type PreSystemCode =
  | typeof AppErrorCode.PRE_SYSTEM_FIGURES | typeof AppErrorCode.PRE_SYSTEM_CEILING | typeof AppErrorCode.PRE_SYSTEM_REASON
  | typeof AppErrorCode.PRE_SYSTEM_AUTHORITY | typeof AppErrorCode.PRE_SYSTEM_WINDOW | typeof AppErrorCode.PRE_SYSTEM_PENDING
  | typeof AppErrorCode.PRE_SYSTEM_SECOND_PERSON | typeof AppErrorCode.PRE_SYSTEM_FIGURES_CHANGED | typeof AppErrorCode.PRE_SYSTEM_PERIOD
  | typeof AppErrorCode.PRE_SYSTEM_NO_OPENING | typeof AppErrorCode.PRE_SYSTEM_CODE_CLASH | typeof AppErrorCode.PRE_SYSTEM_STATE
  | typeof AppErrorCode.PRE_SYSTEM_NOT_REVERSIBLE | typeof AppErrorCode.PRE_SYSTEM_UNDO_STATE | typeof AppErrorCode.PRE_SYSTEM_UNAVAILABLE;

/** English text of every refusal; `ServerError_<code>` in lib/i18n/domains/preSystemRecognitionErrors.ts carries the Arabic and must match. */
export const PRE_SYSTEM_MESSAGES: Record<PreSystemCode, string> = {
  PRE_SYSTEM_FIGURES: "Enter either sales and cost of sales, with sales higher than cost, or the net result alone. All amounts must be whole and positive.",
  PRE_SYSTEM_CEILING: "The margin is higher than the profit carried in the opening entry. Review the figures. Nothing was posted.",
  PRE_SYSTEM_REASON: "Enter a reason of up to 500 characters.",
  PRE_SYSTEM_AUTHORITY: "Finance management permission is required, and a support session cannot do this.",
  PRE_SYSTEM_WINDOW: "The opening entry is dated on the first day of its month, so there are no earlier days to recognise.",
  PRE_SYSTEM_PENDING: "A request is already waiting for a decision.",
  PRE_SYSTEM_SECOND_PERSON: "A different authorised user must approve this request.",
  PRE_SYSTEM_FIGURES_CHANGED: "The figures changed since you reviewed them. Review the updated figures and try again. Nothing was posted.",
  PRE_SYSTEM_PERIOD: "The accounting period of the opening entry is closed or not open. Nothing was posted.",
  PRE_SYSTEM_NO_OPENING: "There is no current posted opening entry to recognise against. Nothing was posted.",
  PRE_SYSTEM_CODE_CLASH: "Account code 4190, 5190 or 4191 is already used by another account. Move that account to a different code first.",
  PRE_SYSTEM_STATE: "This request is no longer waiting for a decision.",
  PRE_SYSTEM_NOT_REVERSIBLE: "This entry cannot be reversed here. Ask finance to review a correction.",
  PRE_SYSTEM_UNDO_STATE: "This recognition cannot be undone in its current state.",
  PRE_SYSTEM_UNAVAILABLE: "The request could not be completed. Please try again later.",
};

export function refusePreSystem(code: PreSystemCode): never {
  return throwAppError(code, PRE_SYSTEM_MESSAGES[code]);
}

/** Domain refusals stay coded; anything else is logged and returned as one generic refusal, never as a caught partial write. */
export async function preSystemBoundary<T>(operation: () => Promise<T>): Promise<T> {
  try { return await operation(); }
  catch (error) {
    if (error instanceof ConvexError) throw error;
    console.error("Pre-system recognition failed", error);
    return refusePreSystem(AppErrorCode.PRE_SYSTEM_UNAVAILABLE);
  }
}

/** The figures and window an approver reviewed, compared with what the stored request says. */
export function sameReviewedFigures(row: Doc<"openingPreSystemRecognitions">,
  sent: { expectedSalesMinor?: number; expectedCostMinor?: number; expectedNetResultMinor?: number; expectedWindowStart: number; expectedWindowEnd: number }): boolean {
  return sent.expectedSalesMinor === row.salesMinor && sent.expectedCostMinor === row.costMinor && sent.expectedNetResultMinor === row.netResultMinor &&
    sent.expectedWindowStart === row.windowStart && sent.expectedWindowEnd === row.windowEnd;
}

/** The stored row's own figures, only the ones it carries, so a net-only row never shows a sales or cost field. */
export function storedFigures(row: Doc<"openingPreSystemRecognitions">): { salesMinor?: number; costMinor?: number; netResultMinor?: number } {
  return row.netResultMinor !== undefined ? { netResultMinor: row.netResultMinor } : { salesMinor: row.salesMinor, costMinor: row.costMinor };
}

export function rulePreSystemRecognised(value: unknown): RuleResult {
  const parsed = preSystemPayload.safeParse(value);
  const result = parsed.success ? preSystemResult(parsed.data) : null;
  if (!parsed.success || result === null) throw new ConvexError("The recognition could not be verified.");
  const { marginMinor: margin } = result;
  if (result.mode === "NET_ONLY") {
    return {
      lines: [
        { accountSystemKey: SYSTEM_KEYS.RETAINED_EARNINGS, debitMinor: margin, creditMinor: 0, description: "Net result carried in the opening entry" },
        { accountSystemKey: SYSTEM_KEYS.PRE_SYSTEM_NET_RESULT, debitMinor: 0, creditMinor: margin, description: "Net result of deals before system start" },
      ],
      memo: "Net result of deals before the system started",
      category: "ADJUSTMENT",
    };
  }
  const memo = "Sales and cost of sales before the system started";
  return {
    lines: [
      { accountSystemKey: SYSTEM_KEYS.RETAINED_EARNINGS, debitMinor: margin, creditMinor: 0, description: "Margin carried in the opening entry" },
      { accountSystemKey: SYSTEM_KEYS.PRE_SYSTEM_COST_OF_SALES, debitMinor: parsed.data.costMinor ?? 0, creditMinor: 0, description: "Cost of sales before system start" },
      { accountSystemKey: SYSTEM_KEYS.PRE_SYSTEM_SALES, debitMinor: 0, creditMinor: parsed.data.salesMinor ?? 0, description: "Sales before system start" },
    ],
    memo,
    category: "ADJUSTMENT",
  };
}

type Reader = QueryCtx | MutationCtx;

/** What the stored opening entry, the chart and the live recognitions say about a new or pending recognition. Pure reads. */
export interface PreSystemBasis {
  draft: Doc<"openingBalanceDrafts">;
  openingDate: number;
  windowStart: number;
  windowEnd: number;
  currency: string;
  netRetainedMinor: number;
  openingExpenseMinor: number;
  recognisedMarginMinor: number;
  remainingCeilingMinor: number;
  /** Account code 4190 or 5190 is used by another account (blocks a sales-and-cost request). */
  codeClash: boolean;
  /** Account code 4191 is used by another account (blocks a net-only request). */
  netResultCodeClash: boolean;
  periodOpen: boolean;
  otherPending: boolean;
}

export type PreSystemBasisResult = { ok: true; basis: PreSystemBasis } | { ok: false; code: PreSystemCode };

/** The first thing that blocks a request or an approval, in the order the screen words them; null when none does. */
export function blockingCode(basis: PreSystemBasis, mode: "SALES_AND_COST" | "NET_ONLY"): PreSystemCode | null {
  if (basis.windowEnd <= basis.windowStart) return AppErrorCode.PRE_SYSTEM_WINDOW;
  if (mode === "NET_ONLY" ? basis.netResultCodeClash : basis.codeClash) return AppErrorCode.PRE_SYSTEM_CODE_CLASH;
  if (!basis.periodOpen) return AppErrorCode.PRE_SYSTEM_PERIOD;
  if (basis.otherPending) return AppErrorCode.PRE_SYSTEM_PENDING;
  return null;
}

/** Margin ceiling: what is recognised and live, plus this margin, may not pass the opening's net credit to Retained Earnings. */
export function withinCeiling(basis: PreSystemBasis, marginMinor: number): boolean {
  return marginMinor <= basis.remainingCeilingMinor;
}

async function accountCodeClash(ctx: Reader, orgId: Id<"organizations">, defs: readonly DefaultAccountDef[]): Promise<boolean> {
  for (const def of defs) {
    const [byCode, byKey] = await Promise.all([
      ctx.db.query("chartOfAccounts").withIndex("by_org_code", (q) => q.eq("orgId", orgId).eq("code", def.code)).take(PRE_SYSTEM_READ_BOUND),
      ctx.db.query("chartOfAccounts").withIndex("by_org_systemKey", (q) => q.eq("orgId", orgId).eq("systemKey", String(def.systemKey))).take(PRE_SYSTEM_READ_BOUND),
    ]);
    if (byCode.some((row) => row.systemKey !== def.systemKey)) return true;
    // Mapped only to an inactive account: ensureSystemAccount refuses that, so it is a clash too.
    if (byKey.length > 0 && !byKey.some((row) => row.active)) return true;
  }
  return false;
}

/** Month start and the opening date: the days before the system started, inside the opening's own month. */
function windowFor(openingDate: number): { windowStart: number; windowEnd: number } {
  const date = new Date(openingDate);
  return { windowStart: Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1), windowEnd: openingDate };
}

/**
 * Read the opening entry and prove it against its own journal, then derive the window, the ceiling and every blocker.
 * `selfId` is the request being decided, so it does not count as a second pending request. Fails closed: an opening
 * that cannot be proven, or a read that came back full, is "no current opening", never a guess.
 */
export async function loadPreSystemBasis(ctx: Reader, orgId: Id<"organizations">, selfId?: Id<"openingPreSystemRecognitions">): Promise<PreSystemBasisResult> {
  const source = await loadOpeningSourceIdentity(ctx, orgId);
  if (source.status !== "AVAILABLE" || source.parent.status !== "POSTED" || source.journal.reversedByJournalEntryId) {
    return { ok: false, code: AppErrorCode.PRE_SYSTEM_NO_OPENING };
  }
  const { parent: draft, journal } = source;
  const lines = await openingJournalLines(ctx, draft, journal);
  if (!lines || !draft.currency) return { ok: false, code: AppErrorCode.PRE_SYSTEM_NO_OPENING };
  const retained = await ctx.db.query("chartOfAccounts").withIndex("by_org_systemKey", (q) => q.eq("orgId", orgId).eq("systemKey", SYSTEM_KEYS.RETAINED_EARNINGS)).take(PRE_SYSTEM_READ_BOUND);
  const retainedIds = new Set(retained.map((row) => row._id));
  const accounts = new Map<string, Doc<"chartOfAccounts"> | null>();
  for (const line of lines) if (!accounts.has(String(line.accountId))) accounts.set(String(line.accountId), await ctx.db.get(line.accountId));
  let netRetainedMinor = 0;
  let openingExpenseMinor = 0;
  for (const line of lines) {
    const type = accounts.get(String(line.accountId))?.type;
    if (retainedIds.has(line.accountId)) netRetainedMinor += line.creditMinor - line.debitMinor;
    if (type === "EXPENSE" || type === "OTHER_EXPENSE" || type === "COGS") openingExpenseMinor += line.debitMinor - line.creditMinor;
  }
  const [live, undoing, pending] = await Promise.all((["APPROVED", "UNDO_PENDING", "PENDING"] as const).map((status) => ctx.db.query("openingPreSystemRecognitions")
    .withIndex("by_org_status", (q) => q.eq("orgId", orgId).eq("status", status)).take(PRE_SYSTEM_READ_BOUND)));
  if ([live, undoing, pending].some((rows) => rows.length >= PRE_SYSTEM_READ_BOUND)) return { ok: false, code: AppErrorCode.PRE_SYSTEM_UNAVAILABLE };
  const recognisedMarginMinor = [...live, ...undoing].reduce((sum, row) => sum + (row.netResultMinor ?? (row.salesMinor ?? 0) - (row.costMinor ?? 0)), 0);
  // SCRUM-1019: what applied opening claim corrections debited to Retained Earnings is no longer profit that can be recognised.
  // A proof that fails is unavailable, never zero.
  const correctedMinor = await appliedRetainedCorrectionsMinor(ctx, orgId, draft._id);
  if (correctedMinor === null) return { ok: false, code: AppErrorCode.PRE_SYSTEM_UNAVAILABLE };
  const period = await checkPostingAllowed(ctx, orgId, draft.asOfDate);
  return { ok: true, basis: {
    draft, openingDate: draft.asOfDate, ...windowFor(draft.asOfDate), currency: draft.currency, netRetainedMinor: Math.max(netRetainedMinor, 0),
    openingExpenseMinor: Math.max(openingExpenseMinor, 0), recognisedMarginMinor,
    remainingCeilingMinor: Math.max(Math.max(netRetainedMinor, 0) - correctedMinor - recognisedMarginMinor, 0),
    codeClash: await accountCodeClash(ctx, orgId, PRE_SYSTEM_CHART_ROWS.filter((def) => def.systemKey !== PRE_SYSTEM_KEYS.PRE_SYSTEM_NET_RESULT)),
    netResultCodeClash: await accountCodeClash(ctx, orgId, PRE_SYSTEM_CHART_ROWS.filter((def) => def.systemKey === PRE_SYSTEM_KEYS.PRE_SYSTEM_NET_RESULT)), periodOpen: period.ok, otherPending: pending.some((row) => row._id !== selfId),
  } };
}

/** Is a retry the same request? Same requester, figures, reason and opening. */
export function sameRecognitionRequest(row: Doc<"openingPreSystemRecognitions">, requester: Id<"users">, draftId: Id<"openingBalanceDrafts">,
  figures: { salesMinor?: number; costMinor?: number; netResultMinor?: number }, reason: string): boolean {
  return row.requestedBy === requester && row.openingDraftId === draftId && row.salesMinor === figures.salesMinor && row.costMinor === figures.costMinor &&
    row.netResultMinor === figures.netResultMinor && row.reason === reason;
}

/**
 * Engine-side proof, called from `postAccountingEvent` for this event type only. Whatever the caller sent, the posting
 * must equal what the stored request and the opening entry say, so no internal caller can post another amount or date.
 */
export async function requirePreSystemPosting(
  ctx: MutationCtx,
  command: {
    orgId: Id<"organizations">; currency: string; sourceType: string; sourceId: string; eventVersion: number;
    accountingDate: number; idempotencyKey: string; payload: unknown;
  },
): Promise<void> {
  const unverified = () => new ConvexError("The recognition could not be verified.");
  if (command.sourceType !== PRE_SYSTEM_SOURCE || command.eventVersion !== PRE_SYSTEM_VERSION) throw unverified();
  const parsed = preSystemPayload.safeParse(command.payload);
  if (!parsed.success) throw unverified();
  const payload = parsed.data;
  const rowId = ctx.db.normalizeId("openingPreSystemRecognitions", payload.recognitionId);
  if (!rowId || command.sourceId !== payload.recognitionId || command.idempotencyKey !== preSystemKey(payload.recognitionId)) throw unverified();
  const row = await ctx.db.get(rowId);
  if (!row || row.orgId !== command.orgId || row.status !== "PENDING" || String(row.openingDraftId) !== payload.openingDraftId ||
      row.salesMinor !== payload.salesMinor || row.costMinor !== payload.costMinor || row.netResultMinor !== payload.netResultMinor) throw unverified();
  const loaded = await loadPreSystemBasis(ctx, command.orgId, row._id);
  if (!loaded.ok) throw unverified();
  const { basis } = loaded;
  const result = preSystemResult(row);
  if (result === null || blockingCode(basis, result.mode) !== null || !withinCeiling(basis, result.marginMinor) || basis.draft._id !== row.openingDraftId ||
      basis.windowStart !== row.windowStart || basis.windowEnd !== row.windowEnd || command.accountingDate !== basis.openingDate ||
      basis.currency.toUpperCase() !== command.currency.toUpperCase() || row.currency.toUpperCase() !== command.currency.toUpperCase()) throw unverified();
}

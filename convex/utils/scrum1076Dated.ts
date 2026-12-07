// SCRUM-1076 — the dated variant of the SCRUM-987 correction: pinned accounting date, pinned period, pinned actor, and the
// per-target pins. Everything here is a READ or a refusal; the writes stay in scrum987CancelledDealReversal.ts.
import type { Doc, Id } from "../_generated/dataModel";
import { assertNoActiveCorrectionOn } from "../accounting/postCutoverCorrection";
import { PERMISSIONS } from "./permissions";
import { refuse, type Ctx } from "./scrum987LedgerProof";
import type { CorrectionTarget } from "./scrum987Targets";
import type { DatedPolicy } from "./scrum1076Targets";
import { requireActorPermission } from "./tenancy";

const day = (ms: number): string => new Date(ms).toISOString().slice(0, 10);

/** The policy must agree with itself before anything is read: the date lies in the pinned period and not before the originals. */
export function assertDatedPolicySane(dated: DatedPolicy): void {
  if (dated.accountingDateMs < dated.period.startMs || dated.accountingDateMs > dated.period.endMs) {
    refuse(`SCRUM-1076: the accounting date ${day(dated.accountingDateMs)} is not inside the pinned period. Nothing was changed.`);
  }
  if (dated.accountingDateMs < dated.originalAccountingDateMs) {
    refuse(`SCRUM-1076: the accounting date ${day(dated.accountingDateMs)} is before the original postings (${day(dated.originalAccountingDateMs)}). Nothing was changed.`);
  }
}

/** Only the pinned owner may run it (M6). The MANAGE_FINANCE check is `assertDatedActorMayPost`. */
export function assertDatedActorIsPinned(actorId: Id<"users">, dated: DatedPolicy): void {
  if (String(actorId) !== dated.ownerUserId) refuse("SCRUM-1076: the actor is not the pinned owner of this correction. Nothing was changed.");
}

export async function assertDatedActorMayPost(ctx: Ctx, orgId: Id<"organizations">, actorId: Id<"users">): Promise<void> {
  await requireActorPermission(ctx, orgId, actorId, PERMISSIONS.MANAGE_FINANCE, "SCRUM-1076: the actor lacks MANAGE_FINANCE.");
}

/** The ONE period that covers the accounting date, proven to be exactly the pinned one (M5). Status is checked by `assertPeriodOpen`. */
export async function resolveDatedPeriod(ctx: Ctx, orgId: Id<"organizations">, dated: DatedPolicy): Promise<Doc<"accountingPeriods">> {
  // Most recent starts first: a period covering the date is among the latest to start on or before it.
  const candidates = await ctx.db
    .query("accountingPeriods")
    .withIndex("by_org_startDate", (q) => q.eq("orgId", orgId).lte("startDate", dated.accountingDateMs))
    .order("desc")
    .take(24);
  const covering = candidates.filter((p) => p.endDate >= dated.accountingDateMs);
  if (covering.length === 0) refuse(`SCRUM-1076: no accounting period covers ${day(dated.accountingDateMs)}. A reversal would be deferred, not posted. Nothing was changed.`);
  if (covering.length > 1) refuse(`SCRUM-1076: more than one accounting period covers ${day(dated.accountingDateMs)}. Nothing was changed.`);
  const [period] = covering;
  const pin = dated.period;
  if (period.fiscalYear !== pin.fiscalYear || period.periodNumber !== pin.periodNumber || period.startDate !== pin.startMs || period.endDate !== pin.endMs) {
    refuse("SCRUM-1076: the period that covers the accounting date does not match the pinned period. Nothing was changed.");
  }
  return period;
}

export function assertPeriodOpen(period: Doc<"accountingPeriods">): void {
  if (period.status !== "OPEN") {
    refuse(`SCRUM-1076: accounting period ${period.fiscalYear}-${String(period.periodNumber).padStart(2, "0")} is ${period.status}; the correction posts only into an OPEN period. Nothing was changed.`);
  }
}

/** The run happens on or after the accounting date and in an allowed month; anything else fails closed. */
export function assertDatedClock(now: number, dated: DatedPolicy): void {
  if (!dated.allowedUtcMonths.includes(new Date(now).toISOString().slice(0, 7))) {
    refuse(`SCRUM-1076: today is outside the allowed months (${dated.allowedUtcMonths.join(", ")}). Nothing was changed.`);
  }
  if (now < dated.accountingDateMs) refuse(`SCRUM-1076: today is before the accounting date ${day(dated.accountingDateMs)}. Nothing was changed.`);
}

export interface DatedTargetProblems {
  /** True before AND after. */
  common: string[];
  /** Only meaningful while the correction has not been applied. */
  original: string[];
  /** Only meaningful once it has been applied. */
  applied: string[];
}

/** The per-target pins (M7), the M1 closeout refusal and the L1 engine-side refusal, read from the rows. */
export async function datedTargetProblems(
  ctx: Ctx,
  a: {
    dated: DatedPolicy;
    target: CorrectionTarget;
    app: Doc<"financeApplications">;
    fee: Doc<"financeDealFees">;
    feeEvents: Array<Doc<"accountingEvents">>;
    entryEvents: Array<Doc<"accountingEvents">>;
    periodId: Id<"accountingPeriods"> | undefined;
  }
): Promise<DatedTargetProblems> {
  const { dated, target, app, fee } = a;
  const pins = target.pins;
  if (pins === undefined) return { common: ["pin: this target carries no pins, and a dated run needs them"], original: [], applied: [] };
  const common: string[] = [];
  const original: string[] = [];
  const applied: string[] = [];

  if (app.dealNumber !== pins.dealNumber) common.push(`pin: deal number is ${String(app.dealNumber)}, expected ${pins.dealNumber}`);
  if (app.cashNoCostCloseout !== undefined) common.push("cashNoCostCloseout is present on the deal; this correction does not handle a declared closeout");
  if (fee.custodyPosted !== undefined && fee.custodyPosted.version !== pins.feeVersion) original.push(`pin: fee posting version is ${fee.custodyPosted.version}, expected ${pins.feeVersion}`);
  if (fee.custodyPosted === undefined && fee.custodyPostingVersion !== pins.feeVersion) applied.push(`pin: fee posting version is ${String(fee.custodyPostingVersion)}, expected ${pins.feeVersion}`);

  const sides = [
    { what: "fee", event: a.feeEvents.find((e) => e.eventType === "CUSTODY_FEE_PAID"), eventId: pins.feeEventId, number: pins.feeJournalNumber },
    { what: "issue", event: a.entryEvents.find((e) => e.eventType === "CUSTODY_CASH_ISSUED"), eventId: pins.issueEventId, number: pins.issueJournalNumber },
  ];
  for (const side of sides) await sideProblems(ctx, { dated, side, periodId: a.periodId }, common, original);  return { common, original, applied };
}

interface PinnedSide {
  what: string;
  event: Doc<"accountingEvents"> | undefined;
  eventId: string;
  number: string;
}

/** One side (fee or issuance): its event, journal and lines against the pins. Appends to `common` / `original`. */
async function sideProblems(
  ctx: Ctx,
  a: { dated: DatedPolicy; side: PinnedSide; periodId: Id<"accountingPeriods"> | undefined },
  common: string[],
  original: string[]
): Promise<void> {
  const { dated, side } = a;
  const { event } = side;
  if (event === undefined || String(event._id) !== side.eventId) {
    common.push(`pin: the ${side.what} event is not the pinned one`);
    return;
  }
  if (event.currency !== dated.currency) common.push(`pin: the ${side.what} event currency is ${event.currency}, expected ${dated.currency}`);
  if (event.accountingDate !== dated.originalAccountingDateMs) common.push(`pin: the ${side.what} event is dated ${day(event.accountingDate)}, expected ${day(dated.originalAccountingDateMs)}`);
  try {
    await assertNoActiveCorrectionOn(ctx, event.orgId, event._id);
  } catch {
    common.push(`an active correction (post-cutover) stands on the ${side.what} event; the engine would refuse its reversal`);
  }
  const journal = event.journalEntryId === undefined ? null : await ctx.db.get(event.journalEntryId);
  if (journal === null) {
    common.push(`pin: the ${side.what} event has no journal`);
    return;
  }
  if (journal.journalNumber !== side.number) common.push(`pin: the ${side.what} journal is ${journal.journalNumber}, expected ${side.number}`);
  if (journal.accountingDate !== dated.originalAccountingDateMs) common.push(`pin: the ${side.what} journal is dated ${day(journal.accountingDate)}, expected ${day(dated.originalAccountingDateMs)}`);
  if (journal.currency !== undefined && journal.currency !== dated.currency) common.push(`pin: the ${side.what} journal currency is ${journal.currency}`);
  if (journal.status !== "POSTED") original.push(`pin: the ${side.what} journal is ${journal.status}, expected POSTED`);
  if (a.periodId !== undefined && journal.periodId !== a.periodId) original.push(`pin: the ${side.what} journal is not in the pinned period`);
  const lines = await ctx.db.query("journalLines").withIndex("by_journal_entry", (q) => q.eq("journalEntryId", journal._id)).take(50);
  for (const line of lines) {
    if (line.accountingDate !== dated.originalAccountingDateMs) common.push(`pin: a line of the ${side.what} journal is dated ${day(line.accountingDate)}`);
    if (line.currency !== dated.currency) common.push(`pin: a line of the ${side.what} journal is in ${line.currency}`);
    if (line.bankAccountId !== undefined) common.push(`a line of the ${side.what} journal is tied to a bank account; this correction does not handle that`);
  }
}
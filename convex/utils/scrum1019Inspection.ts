import { ConvexError } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { SYSTEM_KEYS } from "./defaultChart";
import { isSystemOwnerRole } from "./permissions";
import {
  correctionEventKey, correctionLineDescription, correctionVersion, POST_CUTOVER_APPLY_VERSION, POST_CUTOVER_EVENT,
  POST_CUTOVER_SOURCE, POST_CUTOVER_UNDO_VERSION, type CorrectionDirection, type CorrectionLine, type CorrectionPayload,
} from "./postCutoverCorrectionPayload";
import { checkPostingAllowed } from "./postingPeriod";
import {
  SCRUM1019_CURRENCY, SCRUM1019_ITEMS, SCRUM1019_OPENING_DATE_MS, SCRUM1019_ORG_ID, SCRUM1019_OWNER_IDS,
  type PinnedJournal, type Scrum1019Item,
} from "./scrum1019Items";
import { requireOrgMember } from "./tenancy";
import { hasEstarRetirement } from "./scrum1082EstarPayload";
import { AppErrorCode } from "./errors";

/**
 * SCRUM-1019 (ONE-TIME, removable): proof of each registry item against the database, shared by the plan, the apply
 * door and the posting engine's hook (the hook runs these same checks again inside `postAccountingEvent`, so no caller
 * can reach the engine with an item the door would have refused). Reads only.
 */
export type Ctx = QueryCtx | MutationCtx;

export const refuse = (message: string, detail?: unknown): never => {
  throw new ConvexError(detail === undefined ? message : { message, detail: JSON.parse(JSON.stringify(detail)) });
};

export type ItemState = "READY" | "APPLIED" | "UNDONE" | "REFUSED";
export interface ItemInspection {
  item: Scrum1019Item;
  state: ItemState;
  /** REFUSED: why the item cannot be applied. APPLIED / UNDONE: what the ledger read-back found wrong, if anything. */
  problems: string[];
  applyEvent: Doc<"accountingEvents"> | null;
  undoEvent: Doc<"accountingEvents"> | null;
}

/** The event's `sourceId`: the original's accounting event id for an offset (one offset per original), else the item id. */
export const itemSourceId = (item: Scrum1019Item): string => item.original?.accountingEventId ?? item.id;

export function itemPayload(item: Scrum1019Item, direction: CorrectionDirection): CorrectionPayload {
  return {
    itemId: item.id, direction, lines: [{ ...item.lines[0] }, { ...item.lines[1] }],
    ...(item.original === undefined ? {} : {
      originalEventId: item.original.accountingEventId, originalCashSide: item.original.cashSide,
      originalCashAmountMinor: item.original.cashAmountMinor,
    }),
    ...(item.forward === undefined ? {} : { standsOnEventId: item.forward.accountingEventId }),
  };
}

const sameLine = (a: CorrectionLine, b: CorrectionLine): boolean =>
  a.account === b.account && a.side === b.side && a.amountMinor === b.amountMinor && a.description === b.description &&
  a.financeCompanyId === b.financeCompanyId;
const samePayload = (a: CorrectionPayload, b: CorrectionPayload): boolean =>
  a.itemId === b.itemId && a.direction === b.direction && sameLine(a.lines[0], b.lines[0]) && sameLine(a.lines[1], b.lines[1]) &&
  a.originalEventId === b.originalEventId && a.originalCashSide === b.originalCashSide &&
  a.originalCashAmountMinor === b.originalCashAmountMinor && a.standsOnEventId === b.standsOnEventId;

export async function itemEvents(ctx: Ctx, orgId: Id<"organizations">, item: Scrum1019Item) {
  const rows = await ctx.db
    .query("accountingEvents")
    .withIndex("by_org_event_source_version", (q) =>
      q.eq("orgId", orgId).eq("eventType", POST_CUTOVER_EVENT).eq("sourceType", POST_CUTOVER_SOURCE).eq("sourceId", itemSourceId(item)))
    .take(5);
  return {
    rows,
    apply: rows.find((row) => row.eventVersion === POST_CUTOVER_APPLY_VERSION) ?? null,
    undo: rows.find((row) => row.eventVersion === POST_CUTOVER_UNDO_VERSION) ?? null,
  };
}

const QUEUE_READ_LIMIT = 500;

/**
 * A reversal already queued in the outbox (PENDING, or FAILED and still retried) for this original means the original is
 * not a live original: it will be reversed when the queue drains, and the reversal guard would then refuse it for good.
 * The outbox has no index by original, so the rows that can still post are read by status, bounded; a full read that
 * cannot be shown complete refuses (fail closed). POSTED rows are terminal and harmless.
 */
async function queuedReversalProblems(ctx: Ctx, orgId: Id<"organizations">, eventId: Id<"accountingEvents">, what: string): Promise<string[]> {
  const problems: string[] = [];
  for (const status of ["PENDING", "FAILED"] as const) {
    const rows = await ctx.db.query("pendingAccountingEvents")
      .withIndex("by_org_status", (q) => q.eq("orgId", orgId).eq("status", status)).take(QUEUE_READ_LIMIT);
    if (rows.length === QUEUE_READ_LIMIT) problems.push(`${what}: more than ${QUEUE_READ_LIMIT} ${status} outbox rows; queued reversals cannot be ruled out`);
    for (const row of rows) {
      if (row.kind === "REVERSE" && row.originalEventId === eventId) {
        problems.push(`${what}: a reversal of it is queued in the outbox (${status}, key ${row.idempotencyKey}); let it post or cancel it first`);
      }
    }
  }
  return problems;
}

/** A pinned production journal still looks exactly as it did on the backup: event, journal and cash line. */
async function pinnedJournalProblems(ctx: Ctx, orgId: Id<"organizations">, pin: PinnedJournal, what: string): Promise<string[]> {
  const eventId = ctx.db.normalizeId("accountingEvents", pin.accountingEventId);
  const journalId = ctx.db.normalizeId("journalEntries", pin.journalEntryId);
  const lineId = ctx.db.normalizeId("journalLines", pin.cashLineId);
  if (!eventId || !journalId || !lineId) return [`${what}: a pinned id is not a well-formed id of its table`];
  const [event, journal, line] = await Promise.all([ctx.db.get(eventId), ctx.db.get(journalId), ctx.db.get(lineId)]);
  const problems: string[] = [];
  if (!event || event.orgId !== orgId) return [`${what}: the accounting event is missing or belongs to another organization`];
  if (!journal || journal.orgId !== orgId) return [`${what}: the journal is missing or belongs to another organization`];
  if (!line || line.orgId !== orgId) return [`${what}: the cash line is missing or belongs to another organization`];
  if (event.status !== "POSTED") problems.push(`${what}: event is ${event.status}, not POSTED`);
  problems.push(...await queuedReversalProblems(ctx, orgId, eventId, what));
  if (event.eventType !== pin.eventType || event.sourceType !== pin.sourceType || event.sourceId !== pin.sourceId ||
      event.idempotencyKey !== pin.idempotencyKey) problems.push(`${what}: event identity differs from the pinned one`);
  if (event.journalEntryId !== journalId) problems.push(`${what}: event is not linked to the pinned journal`);
  if (event.accountingDate !== pin.accountingDateMs) problems.push(`${what}: event date differs from the pinned one`);
  if (journal.status !== "POSTED" || journal.reversedByJournalEntryId !== undefined) problems.push(`${what}: journal is ${journal.status} or reversed`);
  if (journal.journalNumber !== pin.journalNumber) problems.push(`${what}: journal number is ${journal.journalNumber}, expected ${pin.journalNumber}`);
  if (journal.accountingEventId !== eventId) problems.push(`${what}: journal is not linked to the pinned event`);
  if (journal.accountingDate !== pin.accountingDateMs || String(journal.periodId) !== pin.periodId) problems.push(`${what}: journal date or period differs from the pinned one`);
  const account = await ctx.db.get(line.accountId);
  if (line.journalEntryId !== journalId || !account || account.orgId !== orgId || account.systemKey !== SYSTEM_KEYS.CASH_ON_HAND) {
    problems.push(`${what}: the pinned line is not a cash-on-hand line of that journal`);
  }
  const amount = pin.cashSide === "DEBIT" ? line.debitMinor : line.creditMinor;
  const other = pin.cashSide === "DEBIT" ? line.creditMinor : line.debitMinor;
  if (amount !== pin.cashAmountMinor || other !== 0) problems.push(`${what}: cash line is not ${pin.cashSide} ${pin.cashAmountMinor}`);
  return problems;
}

async function dimensionProblems(ctx: Ctx, orgId: Id<"organizations">, item: Scrum1019Item): Promise<string[]> {
  if (item.group !== "C") return [];
  const customerId = ctx.db.normalizeId("customers", item.customerId ?? "");
  const companyId = ctx.db.normalizeId("financeCompanies", item.financeCompanyId ?? "");
  const applicationId = ctx.db.normalizeId("financeApplications", item.applicationId ?? "");
  if (!customerId || !companyId || !applicationId) return ["a customer, finance company or deal id is not a well-formed id of its table"];
  const [customer, company, application] = await Promise.all([ctx.db.get(customerId), ctx.db.get(companyId), ctx.db.get(applicationId)]);
  const problems: string[] = [];
  if (!customer || customer.orgId !== orgId) problems.push("the customer is missing or belongs to another organization");
  if (!company || company.orgId !== orgId) problems.push("the finance company is missing or belongs to another organization");
  if (!application || application.orgId !== orgId) problems.push("the deal is missing or belongs to another organization");
  else if (application.customerId !== customerId) problems.push("the deal belongs to another customer");
  return problems;
}

/** Whether an item is currently applied (apply POSTED, undo not POSTED), straight from the event rows. */
async function isApplied(ctx: Ctx, orgId: Id<"organizations">, itemId: string): Promise<boolean> {
  const item = SCRUM1019_ITEMS.find((candidate) => candidate.id === itemId);
  if (!item) return false;
  const events = await itemEvents(ctx, orgId, item);
  return events.apply?.status === "POSTED" && events.undo?.status !== "POSTED";
}

/**
 * Why `item` may not be APPLIED now, or an empty list. `plannedEarlier`: items applied earlier in the same call, which
 * satisfy a prerequisite (the hook passes none, since by then the earlier item's event is already in the database).
 */
export async function applyProblems(
  ctx: Ctx, orgId: Id<"organizations">, item: Scrum1019Item, plannedEarlier: ReadonlySet<string> = new Set(),
): Promise<string[]> {
  if (String(orgId) !== SCRUM1019_ORG_ID) return ["this organization is not the one the correction is pinned to"];
  const problems: string[] = [];
  const pin = item.original ?? item.forward;
  if (pin) problems.push(...await pinnedJournalProblems(ctx, orgId, pin, item.original ? "original" : "forward"));
  if (item.original) {
    const original = item.original;
    if (item.accountingDateMs !== original.accountingDateMs) problems.push("the offset date is not the original's date");
    if (item.accountingDateMs < SCRUM1019_OPENING_DATE_MS) problems.push("the original is dated before the opening entry");
    if (item.lines[0].amountMinor > original.cashAmountMinor) problems.push("the offset is larger than the original's cash line");
    if (item.lines[0].side === (original.cashSide === "CREDIT" ? "CREDIT" : "DEBIT")) problems.push("the offset is not on the opposite side of the original's cash line");
  }
  problems.push(...await dimensionProblems(ctx, orgId, item));
  const period = await checkPostingAllowed(ctx, orgId, item.accountingDateMs);
  if (!period.ok) problems.push(period.reason);
  else if (item.original && String(period.periodId) !== item.original.periodId) problems.push("the offset would land in another period than its original");
  if (item.requires !== undefined && !plannedEarlier.has(item.requires) && !await isApplied(ctx, orgId, item.requires)) {
    problems.push(`${item.requires} must be applied first`);
  }
  return problems;
}

/** Why `item` may not be UNDONE now (it must be applied, and nothing applied may stand on it), or an empty list. */
export async function undoProblems(ctx: Ctx, orgId: Id<"organizations">, item: Scrum1019Item): Promise<string[]> {
  if (String(orgId) !== SCRUM1019_ORG_ID) return ["this organization is not the one the correction is pinned to"];
  const events = await itemEvents(ctx, orgId, item);
  if (events.apply?.status !== "POSTED") return [`${item.id} is not applied`];
  if (events.undo !== null) return [`${item.id} was already undone`];
  // SCRUM-1082: the duplicate-row retirement stands on A1 (cash restored once); undoing A1 would leave the car retired and the cash gone.
  if (item.id === "A1" && await hasEstarRetirement(ctx, orgId)) return ["A1 is stood on by the SCRUM-1082 duplicate opening stock retirement and cannot be undone"];
  const dependants = SCRUM1019_ITEMS.filter((other) => other.requires === item.id);
  for (const dependant of dependants) {
    if (await isApplied(ctx, orgId, dependant.id)) return [`${dependant.id} is applied and stands on ${item.id}; undo it first`];
  }
  return [];
}

/** What the ledger shows for a POSTED correction event, compared with the registry. Empty when it is exactly right. */
export async function readBackProblems(
  ctx: Ctx, orgId: Id<"organizations">, item: Scrum1019Item, direction: CorrectionDirection, event: Doc<"accountingEvents">,
): Promise<string[]> {
  const problems: string[] = [];
  const what = `${item.id} ${direction}`;
  const stored = event.payload as CorrectionPayload;
  if (event.orgId !== orgId || event.status !== "POSTED" || event.eventType !== POST_CUTOVER_EVENT ||
      event.sourceType !== POST_CUTOVER_SOURCE || event.sourceId !== itemSourceId(item) ||
      event.eventVersion !== correctionVersion(direction) || event.idempotencyKey !== correctionEventKey(item.id, direction) ||
      event.currency !== SCRUM1019_CURRENCY) problems.push(`${what}: the event's identity or status differs from the registry`);
  if (!samePayload(stored, itemPayload(item, direction))) problems.push(`${what}: the stored payload differs from the registry`);
  if (direction === "apply" && event.accountingDate !== item.accountingDateMs) problems.push(`${what}: the event is not dated on the pinned date`);
  if (event.journalEntryId === undefined) return [...problems, `${what}: the event has no journal`];
  const journal = await ctx.db.get(event.journalEntryId);
  if (!journal || journal.orgId !== orgId) return [...problems, `${what}: the journal is missing or belongs to another organization`];
  if (journal.status !== "POSTED" || journal.reversedByJournalEntryId !== undefined || journal.category !== "ADJUSTMENT" ||
      journal.sourceType !== POST_CUTOVER_SOURCE || journal.sourceId !== itemSourceId(item) || journal.accountingEventId !== event._id ||
      journal.accountingDate !== event.accountingDate) problems.push(`${what}: the journal's status, category, source or date differs from the registry`);
  const lines = await ctx.db.query("journalLines").withIndex("by_journal_entry", (q) => q.eq("journalEntryId", journal._id)).take(10);
  if (lines.length !== 2) return [...problems, `${what}: the journal has ${lines.length} lines, expected 2`];
  const expected = item.lines.map((line) => {
    const debit = (line.side === "DEBIT") !== (direction === "undo");
    return { key: line.account, debit: debit ? line.amountMinor : 0, credit: debit ? 0 : line.amountMinor,
      description: correctionLineDescription(line.description, direction), financeCompanyId: line.financeCompanyId };
  });
  const seen = new Set<number>();
  for (const line of lines) {
    const account = await ctx.db.get(line.accountId);
    const index = expected.findIndex((want, i) => !seen.has(i) && account?.orgId === orgId && account.systemKey === want.key &&
      line.debitMinor === want.debit && line.creditMinor === want.credit && line.description === want.description &&
      line.financeCompanyId === want.financeCompanyId);
    if (index < 0) problems.push(`${what}: line ${line.lineNumber} is not one of the registry's lines`);
    else seen.add(index);
    if (line.orgId !== orgId || line.currency !== SCRUM1019_CURRENCY || line.bankAccountId !== undefined || line.customerId !== undefined ||
        line.vehicleId !== undefined || line.payerNameSnapshot !== undefined) problems.push(`${what}: line ${line.lineNumber} carries a bank, customer, vehicle or currency the registry does not`);
  }
  return problems;
}

/** One item's state: READY, APPLIED, UNDONE or REFUSED with every reason. Reads only. */
export async function inspectItem(
  ctx: Ctx, orgId: Id<"organizations">, item: Scrum1019Item, plannedEarlier: ReadonlySet<string> = new Set(),
): Promise<ItemInspection> {
  const events = await itemEvents(ctx, orgId, item);
  const base = { item, applyEvent: events.apply, undoEvent: events.undo };
  const odd = events.rows.filter((row) => row.status !== "POSTED");
  if (odd.length > 0) return { ...base, state: "REFUSED", problems: odd.map((row) => `an event of this item is ${row.status}`) };
  if (events.apply && events.undo) {
    return { ...base, state: "UNDONE", problems: [...await readBackProblems(ctx, orgId, item, "apply", events.apply), ...await readBackProblems(ctx, orgId, item, "undo", events.undo)] };
  }
  if (events.apply) return { ...base, state: "APPLIED", problems: await readBackProblems(ctx, orgId, item, "apply", events.apply) };
  if (events.undo) return { ...base, state: "REFUSED", problems: ["an undo exists without an apply"] };
  const problems = await applyProblems(ctx, orgId, item, plannedEarlier);
  return { ...base, state: problems.length === 0 ? "READY" : "REFUSED", problems };
}

/**
 * The engine hook's proof (called by `requirePostCutoverCorrectionPosting` after it checked the envelope): the
 * organisation, the item, its exact lines and original, its date, and the item's preconditions, all re-derived here.
 * Nothing in the payload is trusted beyond equality with the registry.
 */
export async function proveCorrectionPosting(
  ctx: MutationCtx,
  command: { orgId: Id<"organizations">; currency: string; accountingDate: number },
  payload: CorrectionPayload,
): Promise<void> {
  const unverified = (why: string) => new ConvexError(`The post-cutover correction could not be verified: ${why}`);
  const item = SCRUM1019_ITEMS.find((candidate) => candidate.id === payload.itemId);
  if (!item) throw unverified("unknown item");
  if (String(command.orgId) !== SCRUM1019_ORG_ID) throw unverified("organization");
  if (command.currency.toUpperCase() !== SCRUM1019_CURRENCY) throw unverified("currency");
  if (!samePayload(payload, itemPayload(item, payload.direction))) throw unverified("figures");
  if (payload.direction === "apply") {
    if (command.accountingDate !== item.accountingDateMs) throw unverified("date");
    const problems = await applyProblems(ctx, command.orgId, item);
    if (problems.length > 0) throw unverified(problems.join("; "));
    return;
  }
  const problems = await undoProblems(ctx, command.orgId, item);
  if (problems.length > 0) throw unverified(problems.join("; "));
  const apply = (await itemEvents(ctx, command.orgId, item)).apply;
  if (!apply || command.accountingDate < apply.accountingDate || command.accountingDate > Date.now()) throw unverified("undo date");
}

/** The actor of a ledger correction: an existing, enabled, active OWNER member of the pinned organisation, not impersonating. */
export async function requireOwnerActor(ctx: Ctx, org: Doc<"organizations">, actorId: Id<"users">): Promise<Doc<"users">> {
  const user = await ctx.db.get(actorId);
  if (user === null) return refuse("SCRUM-1019: the actor does not exist.");
  if (user.disabled) return refuse("SCRUM-1019: the actor's account is disabled.");
  if (org.suspended) return refuse("SCRUM-1019: the organization is suspended.");
  if (!SCRUM1019_OWNER_IDS.includes(String(actorId))) return refuse("SCRUM-1019: the actor is not one of the pinned owners.");
  const membership = await requireOrgMember(ctx, org._id, actorId, AppErrorCode.FORBIDDEN, "SCRUM-1019: the actor is not a member of this organization.");
  if (membership.impersonationGrantId !== undefined) return refuse("SCRUM-1019: an impersonation membership cannot be the actor of a ledger correction.");
  const role = await ctx.db.get(membership.roleId);
  if (role === null || role.isDeleted || role.orgId !== org._id || !isSystemOwnerRole(role)) {
    return refuse("SCRUM-1019: the actor is not an owner of this organization.");
  }
  return user;
}

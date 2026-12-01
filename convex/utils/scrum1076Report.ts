// SCRUM-1076 — the plan the owner reads before anything is written: the pinned ids, the two journals (accounts, amounts,
// date), the period and its status, and the balances of the three accounts before and after. READ ONLY. It never throws
// for a refusal; every refusal is a line in `problems`, because the reader is a person, not a caller.
import { ConvexError } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import { inspectTarget } from "./scrum987Inspection";
import {
  assertDatedActorIsPinned,
  assertDatedActorMayPost,
  assertDatedClock,
  assertDatedPolicySane,
  resolveDatedPeriod,
} from "./scrum1076Dated";
import { eventsFor, requireActor, type Ctx } from "./scrum987LedgerProof";
import type { CorrectionTarget } from "./scrum987Targets";
import { SCRUM1076_REASON, type DatedPolicy } from "./scrum1076Targets";

/** Past this many lines an account's balance is not summed in one read; it is reported as unknown, never guessed. */
const BALANCE_READ_LIMIT = 8000;

export interface PlannedLine {
  account: string;
  debitMinor: number;
  creditMinor: number;
}
export interface PlannedJournal {
  step: number;
  what: string;
  lines: PlannedLine[];
  date: string;
}
export interface DatedPlanReport {
  /** READY, ALREADY_APPLIED, or REFUSED (read `problems`). */
  state: "READY" | "ALREADY_APPLIED" | "REFUSED";
  problems: string[];
  accountingDate: string;
  period: { fiscalYear: number; periodNumber: number; status: string; startMs: number; endMs: number } | null;
  accounts: Record<string, string>;
  targets: Array<{
    label: string;
    dealNumber: number | null;
    amountMinor: number;
    cashNoCostCloseoutPresent: boolean;
    inspection: string;
    ids: { applicationId: string; feeId: string; custodyId: string; entryId: string };
    pins: CorrectionTarget["pins"];
    journals: PlannedJournal[];
  }>;
  balances: { before: Record<string, number | null>; after: Record<string, number | null> };
}

const day = (ms: number): string => new Date(ms).toISOString().slice(0, 10);

/** Runs a guard that refuses by throwing, and turns the refusal into a line of the report. */
async function attempt<T>(problems: string[], run: () => Promise<T> | T): Promise<T | undefined> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof ConvexError) {
      const data: unknown = error.data;
      problems.push(typeof data === "string" ? data : String((data as { message?: unknown } | null)?.message ?? "refused"));
    } else {
      console.error(error);
      problems.push("the plan could not be read (an unexpected error was logged)");
    }
    return undefined;
  }
}

/** The reversal of one original journal, as the lines it will post: every debit becomes the credit of its account, debits first. */
async function mirrored(ctx: Ctx, journalEntryId: Id<"journalEntries"> | undefined, names: Record<string, string>): Promise<PlannedLine[]> {
  if (journalEntryId === undefined) return [];
  const lines = await ctx.db.query("journalLines").withIndex("by_journal_entry", (q) => q.eq("journalEntryId", journalEntryId)).take(50);
  const out: PlannedLine[] = [];
  for (const line of lines) {
    const account = await ctx.db.get(line.accountId);
    if (account === null) continue;
    names[account.code] = account.name;
    out.push({ account: account.code, debitMinor: line.creditMinor, creditMinor: line.debitMinor });
  }
  return out.sort((x, y) => (y.debitMinor > 0 ? 1 : 0) - (x.debitMinor > 0 ? 1 : 0) || x.account.localeCompare(y.account, "en"));
}

async function balanceOf(ctx: Ctx, orgId: Id<"organizations">, code: string): Promise<number | null> {
  const account = await ctx.db.query("chartOfAccounts").withIndex("by_org_code", (q) => q.eq("orgId", orgId).eq("code", code)).unique();
  if (account === null) return null;
  const lines = await ctx.db
    .query("journalLines")
    .withIndex("by_org_account", (q) => q.eq("orgId", orgId).eq("accountId", account._id))
    .take(BALANCE_READ_LIMIT + 1);
  if (lines.length > BALANCE_READ_LIMIT) return null;
  return lines.reduce((sum, line) => sum + line.debitMinor - line.creditMinor, 0);
}

/** The two journals the correction will post, mirrored from the originals; adds their net effect per account to `a.delta`. */
async function plannedJournals(
  ctx: Ctx,
  a: { orgId: Id<"organizations">; ids: { feeId: string; entryId: string }; dated: DatedPolicy; names: Record<string, string>; delta: Record<string, number> }
): Promise<PlannedJournal[]> {
  const [feeEvents, issueEvents] = await Promise.all([
    eventsFor(ctx, a.orgId, "financeDealFees", a.ids.feeId),
    eventsFor(ctx, a.orgId, "financeDealCustodyEntries", a.ids.entryId),
  ]);
  const steps = [
    { what: "void the execution fee", journalId: feeEvents.find((e) => e.eventType === "CUSTODY_FEE_PAID")?.journalEntryId },
    { what: "reverse the custody issuance", journalId: issueEvents.find((e) => e.eventType === "CUSTODY_CASH_ISSUED")?.journalEntryId },
  ];
  const journals: PlannedJournal[] = [];
  for (const [index, step] of steps.entries()) {
    const lines = await mirrored(ctx, step.journalId, a.names);
    for (const line of lines) a.delta[line.account] = (a.delta[line.account] ?? 0) + line.debitMinor - line.creditMinor;
    journals.push({ step: index + 1, what: step.what, lines, date: day(a.dated.accountingDateMs) });
  }
  return journals;
}
export async function describeDatedPlan(
  ctx: Ctx,
  args: { orgId: string; targets: ReadonlyArray<CorrectionTarget>; dated: DatedPolicy; now: number; actorId?: Id<"users"> }
): Promise<DatedPlanReport> {
  const { dated } = args;
  const problems: string[] = [];
  const names: Record<string, string> = {};
  const report: DatedPlanReport = {
    state: "REFUSED", problems, accountingDate: day(dated.accountingDateMs), period: null, accounts: names, targets: [],
    balances: { before: {}, after: {} },
  };
  const orgId = ctx.db.normalizeId("organizations", args.orgId);
  const org = orgId === null ? null : await ctx.db.get(orgId);
  if (orgId === null || org === null) {
    problems.push("the pinned organization is not in this deployment");
    return report;
  }

  await attempt(problems, () => assertDatedPolicySane(dated));
  if (args.actorId !== undefined) {
    const actorId = args.actorId;
    await attempt(problems, () => assertDatedActorIsPinned(actorId, dated));
    await attempt(problems, () => requireActor(ctx, org, actorId));
    await attempt(problems, () => assertDatedActorMayPost(ctx, orgId, actorId));
  }
  const period: Doc<"accountingPeriods"> | undefined = await attempt(problems, () => resolveDatedPeriod(ctx, orgId, dated));
  if (period !== undefined) {
    report.period = {
      fiscalYear: period.fiscalYear, periodNumber: period.periodNumber, status: period.status, startMs: period.startDate, endMs: period.endDate,
    };
    if (period.status !== "OPEN") problems.push(`accounting period ${period.fiscalYear}-${String(period.periodNumber).padStart(2, "0")} is ${period.status}; the correction posts only into an OPEN period`);
  }
  await attempt(problems, () => assertDatedClock(args.now, dated));

  const delta: Record<string, number> = {};
  const states: string[] = [];
  for (const target of args.targets) {
    const inspected = await inspectTarget(ctx, orgId, args.actorId ?? dated.ownerUserId as Id<"users">, target, period?._id, SCRUM1076_REASON, dated);
    states.push(inspected.state);
    if (inspected.state === "INVALID") problems.push(...inspected.problems.map((p) => `${target.label}: ${p}`));
    const app = inspected.ids === undefined ? null : await ctx.db.get(inspected.ids.applicationId);
    const journals = inspected.state === "ORIGINAL" ? await plannedJournals(ctx, { orgId, ids: inspected.ids, dated, names, delta }) : [];
    report.targets.push({
      label: target.label, dealNumber: app?.dealNumber ?? null, amountMinor: target.amountMinor,
      cashNoCostCloseoutPresent: app?.cashNoCostCloseout !== undefined, inspection: inspected.state,
      ids: { applicationId: target.applicationId, feeId: target.feeId, custodyId: target.custodyId, entryId: target.entryId },
      pins: target.pins, journals,
    });
    // The plan the owner reads must show a refusal for a declared closeout even when the rows otherwise look right.
    if (app?.cashNoCostCloseout !== undefined && !problems.some((p) => p.includes("cashNoCostCloseout"))) problems.push(`${target.label}: cashNoCostCloseout is present on the deal`);
  }
  for (const code of Object.keys(delta)) {
    const before = await balanceOf(ctx, orgId, code);
    report.balances.before[code] = before;
    report.balances.after[code] = before === null ? null : before + (delta[code] ?? 0);
  }
  const unique = [...new Set(problems)];
  problems.splice(0, problems.length, ...unique);
  if (problems.length === 0 && states.length > 0 && states.every((s) => s === "ORIGINAL")) report.state = "READY";
  else if (problems.length === 0 && states.length > 0 && states.every((s) => s === "APPLIED")) report.state = "ALREADY_APPLIED";
  return report;
}

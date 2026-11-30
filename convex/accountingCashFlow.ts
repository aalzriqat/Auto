/**
 * SCRUM-1045 - Cash receipts and payments (read-only). See docs/adr/2026-11-29-cash-receipts-and-payments-report.md.
 *
 * Invariant, checked inside the query in integer minor units, per account:
 *   opening + money in - money out = closing
 * where closing is the ledger balance at `to` and opening the ledger balance at `from - 1 ms`, from the same
 * snapshots and lines the Balance Sheet reads (cash: getControlAccountBalancesAsOf, the control-account variant of the
 * Balance Sheet's getCumulativeBalancesAsOf; tests pin the two equal) and the bank book balance (computeBankBalances).
 * An account that cannot be proven inside the read budget is WITHHELD with a reason, never shown partially.
 *
 * Read budget (F1) - a DESIGN estimate, not a proof and not measured on a real backend. Convex's limits page
 * (https://docs.convex.dev/production/state/limits) gives per query or mutation: 16 MiB read, 32,000 documents scanned,
 * 4,096 index ranges ("the number of calls to db.get and db.query"), 1 second of user code. That page does not say
 * whether reads made inside a component (the bank Aggregate) count toward the caller's 4,096, and the functions pages
 * say nothing on it either. What the estimate COUNTS, in calls (each range or get is one):
 *   fixed reads (org, membership, role, subscription, 2 control accounts, banks, outbox)        <=   120
 *   control proof, opening + closing, CONTROL_PROOF_READ_LIMIT 700 docs each (cash + bank)       <= 1,400
 *   bank proof, opening + closing, BANK_PROOF_READ_LIMIT 400 docs each                           <=   800
 *   lines: 2 ranges, LINE_SCAN_CAP 200 scanned lines per source -> <= 400 distinct entries, and
 *   per entry one entry get + one event get + one original-event get                             <= 1,200
 *                                                                                      subtotal <= 3,520
 * against 4,064 (4,096 minus the 32-call reserve of convex/utils/reportSettlementEvidence.ts).
 * What it does NOT count: the Aggregate component reads inside computeBankBalances, which the helper bounds only by
 * MAX_AGGREGATE_BUCKET_RANGES = 2,048 bucket ranges per call (this query makes two calls, so up to 4,096 ranges), the
 * inactive-duplicate probes (at most 4 reads: singleActive takes 3 rows, so one active row leaves up to 2 inactive per key,
 * for cash and for bank) and the no-bank-row line range (1 range plus its entries, each with up to 2 event reads while
 * classifying, instead of the
 * bank line range). If component ranges count toward the caller's limit, a worst-case organisation could exceed it; what
 * then happens on the platform is not established here (the catch below returns WITHHELD/UNAVAILABLE only if the platform
 * lets the error be caught). Either way the report never returns a figure from a read that did not complete.
 * Reads WITH a headroom check (hasReadHeadroom: bytes, documents and queries, with a reserve) before them: the two outbox
 * reads, the cash line range, every journal-entry read (cash and bank), the bank line range, the no-bank-row line range,
 * each inactive-duplicate probe and each of the two bank balance calls. Reads WITHOUT one: the tenancy and plan reads, the
 * chart control-account reads, the bank-account list, the two control proofs (own 700-document budget), the event reads
 * inside classification (they follow the checked entry read), and everything inside computeBankBalances beyond its own
 * 400-document budget. The reserve the check keeps (256 queries) is not the aggregate's worst case. A test with enforced
 * transactionLimits runs the capped scan (200 lines each on cash and one bank) and stays OK; no larger or measured case
 * exists. The release rehearsal must measure it. */
import { ConvexError, v, type Infer } from "convex/values";
import { query, type QueryCtx } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import { requireTenantAuth } from "./utils/tenancy";
import { requirePlanFeature } from "./utils/subscriptionFeatures";
import { PERMISSIONS, isSystemOwnerRole } from "./utils/permissions";
import { supportedCurrencyScale } from "./utils/money";
import { SYSTEM_KEYS } from "./utils/defaultChart";
import { hasReadHeadroom } from "./utils/transactionReadHeadroom";
import { getControlAccountBalancesAsOf } from "./accounting/accountSnapshots";
import { computeBankBalances } from "./accounting/bankBookBalances";
import { CASH_FLOW_LINE_SCAN_CAP, assemble, combine, loadCountedEntries, netOf, readLines, withheld } from "./accounting/cashFlowAssembly";
import { buildStatements, publicAccount } from "./accounting/cashFlowStatement";
import { reportValidator, type AccountResult, type Reason, type Viewer } from "./accounting/cashFlowShapes";

/** The statements' rule (convex/supplierStatement.ts STATEMENT_PERMISSIONS); a test pins the two together. */
export const STATEMENT_PERMISSIONS = [PERMISSIONS.VIEW_FINANCE, PERMISSIONS.VIEW_COST_PRICE];
export { CASH_FLOW_LINE_SCAN_CAP };
const CONTROL_PROOF_READ_LIMIT = 700;
const BANK_PROOF_READ_LIMIT = 400;
const MAX_BANK_ROWS = 50;
const OUTBOX_COUNT_CAP = 200;

async function countNotYetPosted(ctx: QueryCtx, orgId: Id<"organizations">, fromDate: number, toDate: number) {
  let count = 0, atLeast = false;
  for (const status of ["PENDING", "FAILED"] as const) {
    // No room to read: the count is then a lower bound, flagged as such, never an error.
    if (!(await hasReadHeadroom(ctx))) { atLeast = true; break; }
    const rows = await ctx.db.query("pendingAccountingEvents").withIndex("by_org_status", (q) => q.eq("orgId", orgId).eq("status", status))
      .take(OUTBOX_COUNT_CAP + 1);
    if (rows.length > OUTBOX_COUNT_CAP) atLeast = true;
    count += rows.slice(0, OUTBOX_COUNT_CAP).filter((r) => r.accountingDate >= fromDate && r.accountingDate <= toDate).length;
  }
  return { count, atLeast };
}

async function singleActive(ctx: QueryCtx, orgId: Id<"organizations">, key: typeof SYSTEM_KEYS.CASH_ON_HAND | typeof SYSTEM_KEYS.BANK_ACCOUNT) {
  const rows = await ctx.db.query("chartOfAccounts").withIndex("by_org_systemKey", (q) => q.eq("orgId", orgId).eq("systemKey", key)).take(3);
  const active = rows.filter((r) => r.active);
  return active.length === 1 ? { chart: active[0], inactive: rows.filter((r) => !r.active) } : { chart: null, inactive: [] };
}

/** True when any of these (inactive) control accounts has a line dated inside the period: money no listed row would own. */
async function movedInPeriod(ctx: QueryCtx, orgId: Id<"organizations">, accounts: Doc<"chartOfAccounts">[], currency: string,
  fromDate: number, toDate: number): Promise<boolean | null> {
  for (const account of accounts) {
    if (!(await hasReadHeadroom(ctx))) return null;
    const first = await ctx.db.query("journalLines").withIndex("by_org_account_currency_date", (q) =>
      q.eq("orgId", orgId).eq("accountId", account._id).eq("currency", currency).gte("accountingDate", fromDate).lte("accountingDate", toDate),
    ).first();
    if (first) return true;
  }
  return false;
}

const BANK_SIDE_BASE = { kind: "bank" as const, name: "Bank accounts", active: true, deleted: false };

/**
 * No bank row owns this currency but the bank control account is checkable: any POSTED or REVERSED line it carries inside the
 * period is money in or out that no listed row represents (legacy unattributed lines), so the bank side is withheld.
 */
async function unownedBankMovement(ctx: QueryCtx, orgId: Id<"organizations">, bankChartId: Id<"chartOfAccounts">, currency: string,
  fromDate: number, toDate: number): Promise<AccountResult[]> {
  if (!(await hasReadHeadroom(ctx))) return [withheld(BANK_SIDE_BASE, "OVER_LIMIT")];
  const read = await readLines(ctx, orgId, bankChartId, currency, fromDate, toDate);
  if (read.over) return [withheld(BANK_SIDE_BASE, "OVER_LIMIT")];
  const counted = await loadCountedEntries(ctx, orgId, read.lines);
  if (!counted) return [withheld(BANK_SIDE_BASE, "OVER_LIMIT")];
  const moved = read.lines.filter((l) => counted.has(String(l.journalEntryId)));
  if (moved.length === 0) return [];
  return [withheld(BANK_SIDE_BASE, "UNATTRIBUTED_GL_ACTIVITY",
    { unattributed: { count: moved.length, firstDate: Math.min(...moved.map((l) => l.accountingDate)) } })];
}

function validateArgs(args: { currency: string; fromDate: number; toDate: number }) {
  const ok = Number.isSafeInteger(args.fromDate) && Number.isSafeInteger(args.toDate) && args.fromDate >= 0 &&
    args.fromDate <= args.toDate && supportedCurrencyScale(args.currency) !== null;
  if (!ok) throw new ConvexError("Choose a valid currency and a period that starts before it ends.");
}

export const cashReceiptsAndPayments = query({
  args: { orgId: v.id("organizations"), currency: v.string(), fromDate: v.number(), toDate: v.number() },
  returns: reportValidator,
  handler: async (ctx, args): Promise<Infer<typeof reportValidator>> => {
    const auth = await requireTenantAuth(ctx, args.orgId, STATEMENT_PERMISSIONS);
    await requirePlanFeature(ctx, args.orgId, "accounting");
    validateArgs(args);
    const { orgId, currency, fromDate, toDate } = args;
    const head = { currency, fromDate, toDate, generatedAt: Date.now(), basis: "UTC_LEDGER_POSTED" as const };
    const empty = { count: 0, atLeast: false };
    try {
      const org = await ctx.db.get(orgId);
      if (!org || (org.financialResetGeneration ?? 0) !== (org.financialResetCompletedGeneration ?? 0)) {
        return { ...head, status: "WITHHELD" as const, reason: "RESET_IN_PROGRESS" as const, notYetPosted: empty, accounts: [] };
      }
      const owner = isSystemOwnerRole(auth.role);
      const viewer: Viewer = {
        payroll: owner || auth.role.permissions.includes(PERMISSIONS.VIEW_PAYROLL),
        commissions: owner || auth.role.permissions.includes(PERMISSIONS.VIEW_COMMISSIONS),
      };
      const notYetPosted = await countNotYetPosted(ctx, orgId, fromDate, toDate);
      const accounts = await buildAccounts(ctx, orgId, currency, fromDate, toDate, viewer);
      const bankControl = accounts.bankControl;
      const combined = combine(accounts.rows, bankControl);
      // Statement views (comment 26466): built in memory from the per-account results above; no further read.
      const statements = buildStatements(accounts.rows, bankControl);
      return { ...head, status: "OK" as const, notYetPosted, accounts: accounts.rows.map(publicAccount), combined, statements };
    } catch (error) {
      console.error(error);
      return { ...head, status: "WITHHELD" as const, reason: "UNAVAILABLE" as const, notYetPosted: empty, accounts: [] };
    }
  },
});

async function buildAccounts(ctx: QueryCtx, orgId: Id<"organizations">, currency: string, fromDate: number, toDate: number, viewer: Viewer) {
  const rows: AccountResult[] = [];
  const cashPick = await singleActive(ctx, orgId, SYSTEM_KEYS.CASH_ON_HAND);
  const bankPick = await singleActive(ctx, orgId, SYSTEM_KEYS.BANK_ACCOUNT);
  // An inactive duplicate control account that moved money in the period is money no listed row owns: same as not unique.
  const cashStray = await movedInPeriod(ctx, orgId, cashPick.inactive, currency, fromDate, toDate);
  const bankStray = await movedInPeriod(ctx, orgId, bankPick.inactive, currency, fromDate, toDate);
  const cashChart = cashStray === false ? cashPick.chart : null;
  const bankChart = bankStray === false ? bankPick.chart : null;
  const banks = (await ctx.db.query("bankAccounts").withIndex("by_org", (q) => q.eq("orgId", orgId)).take(MAX_BANK_ROWS + 1));
  const bankTooMany = banks.length > MAX_BANK_ROWS;
  const bankRows = banks.slice(0, MAX_BANK_ROWS).filter((b) => b.currency === currency);
  const cashBase = { kind: "cash" as const, name: "Cash", active: true, deleted: false };
  const bankBase = (b: Doc<"bankAccounts">) => ({
    kind: "bank" as const, bankAccountId: b._id, name: b.name, active: b.isActive, deleted: b.isDeleted === true,
  });

  const ids = [cashChart?._id, bankChart?._id].filter((id): id is Id<"chartOfAccounts"> => id !== undefined);
  const [opening, closing] = ids.length === 0 ? [null, null] : [
    await getControlAccountBalancesAsOf(ctx, orgId, ids, fromDate - 1, CONTROL_PROOF_READ_LIMIT, true),
    await getControlAccountBalancesAsOf(ctx, orgId, ids, toDate, CONTROL_PROOF_READ_LIMIT, true),
  ];
  const proofFailure = (): Reason | null => {
    for (const p of [opening, closing]) {
      if (p && p.status === "OVER_LIMIT") return "PROOF_TOO_LARGE";
      if (p && p.status !== "OK") return "BALANCE_HISTORY_INCOMPLETE";
    }
    return null;
  };
  const failure = proofFailure();
  const balancesOf = (p: typeof opening, id: Id<"chartOfAccounts"> | undefined) =>
    p && p.status === "OK" && id ? netOf(p.balances.filter((b) => b.accountId === id), currency) : 0;

  // Cash.
  if (!cashChart) rows.push(withheld(cashBase, "CASH_ACCOUNT_AMBIGUOUS"));
  else if (failure) rows.push(withheld(cashBase, failure));
  else {
    const read = (await hasReadHeadroom(ctx)) ? await readLines(ctx, orgId, cashChart._id, currency, fromDate, toDate) : null;
    const counted = !read || read.over ? null : await loadCountedEntries(ctx, orgId, read.lines);
    if (!read || !counted) rows.push(withheld(cashBase, "OVER_LIMIT"));
    else rows.push(assemble(cashBase, read.lines, counted, balancesOf(opening, cashChart._id), balancesOf(closing, cashChart._id), viewer));
  }

  // Banks. The bank control total is kept even with no bank rows: banks must sum to it. When the bank side cannot be
  // checked at all (too many bank rows to list, no single bank control account, or its total unproven) it is reported as
  // a withheld row, never as nothing: the combined figure then cannot exist.
  const bankControl = bankChart && !failure && !bankTooMany
    ? { opening: balancesOf(opening, bankChart._id), closing: balancesOf(closing, bankChart._id) } : null;
  const bankSideReason: Reason | null = bankTooMany ? "PROOF_TOO_LARGE" : !bankChart ? "BANK_ACCOUNT_AMBIGUOUS" : failure;
  if (bankSideReason && bankRows.length === 0) {
    rows.push(withheld(BANK_SIDE_BASE, bankSideReason));
  } else if (bankSideReason) {
    for (const b of bankRows) rows.push(withheld(bankBase(b), bankSideReason));
  } else if (bankRows.length > 0 && bankChart) {
    rows.push(...await buildBankRows(ctx, { orgId, currency, fromDate, toDate, viewer, bankChartId: bankChart._id, bankRows, bankBase }));
  } else if (bankChart) {
    rows.push(...await unownedBankMovement(ctx, orgId, bankChart._id, currency, fromDate, toDate));
  }
  return { rows, bankControl };
}

async function buildBankRows(ctx: QueryCtx, o: {
  orgId: Id<"organizations">; currency: string; fromDate: number; toDate: number; viewer: Viewer;
  bankChartId: Id<"chartOfAccounts">; bankRows: Doc<"bankAccounts">[];
  bankBase: (b: Doc<"bankAccounts">) => { kind: "bank"; bankAccountId: Id<"bankAccounts">; name: string; active: boolean; deleted: boolean };
}): Promise<AccountResult[]> {
  const { orgId, currency, fromDate, toDate, viewer, bankChartId, bankRows, bankBase } = o;
  const overLimit = () => bankRows.map((b) => withheld(bankBase(b), "OVER_LIMIT"));
  if (!(await hasReadHeadroom(ctx))) return overLimit();
  const read = await readLines(ctx, orgId, bankChartId, currency, fromDate, toDate);
  if (read.over) return overLimit();
  const counted = await loadCountedEntries(ctx, orgId, read.lines);
  if (!counted) return overLimit();
  // Each balance read is asked for headroom first; the helper's reserve is not the aggregate's worst case (see the header).
  if (!(await hasReadHeadroom(ctx))) return overLimit();
  const openRows = await computeBankBalances(ctx, orgId, fromDate - 1, BANK_PROOF_READ_LIMIT);
  if (!(await hasReadHeadroom(ctx))) return overLimit();
  const closeRows = await computeBankBalances(ctx, orgId, toDate, BANK_PROOF_READ_LIMIT);
  // A line the listed banks cannot own: no attribution, or attribution to a bank that is not one of this currency's banks
  // here (another currency, another organisation). The engine withholds on those too, so the date and count cover them.
  const owned = new Set<string>(bankRows.map((b) => String(b._id)));
  const unattributedLines = read.lines.filter((l) => (l.bankAccountId === undefined || !owned.has(String(l.bankAccountId))) &&
    counted.has(String(l.journalEntryId)));
  const firstDate = unattributedLines.length ? Math.min(...unattributedLines.map((l) => l.accountingDate)) : null;
  return bankRows.map((b) => {
    const base = bankBase(b);
    const pick = (list: typeof openRows) => list.find((r) => r.bankAccountId === b._id);
    const open = pick(openRows), close = pick(closeRows);
    // A deleted bank whose balance is exactly zero is dropped from the book-balance list; absent means zero.
    const figure = (r: typeof open) => (r ? r.balanceMinor : b.isDeleted === true ? 0 : null);
    const statuses = [open?.status, close?.status];
    if (statuses.includes("UNATTRIBUTED_GL_ACTIVITY")) {
      const count = Math.max(close?.unattributedLineCount ?? 0, open?.unattributedLineCount ?? 0, unattributedLines.length);
      return withheld(base, "UNATTRIBUTED_GL_ACTIVITY", { unattributed: { count, firstDate } });
    }
    const openMinor = figure(open), closeMinor = figure(close);
    if (statuses.includes("BALANCE_HISTORY_INCOMPLETE") || openMinor === null || closeMinor === null) {
      return withheld(base, "BALANCE_HISTORY_INCOMPLETE");
    }
    return assemble(base, read.lines.filter((l) => l.bankAccountId === b._id), counted, openMinor, closeMinor, viewer);
  });
}

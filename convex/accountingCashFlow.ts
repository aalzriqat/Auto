/**
 * SCRUM-1045 - Cash receipts and payments (read-only). See docs/adr/2026-11-29-cash-receipts-and-payments-report.md.
 *
 * Invariant, checked inside the query in integer minor units, per account:
 *   opening + money in - money out = closing
 * where closing is the ledger balance at `to` and opening the ledger balance at `from - 1 ms`, from the same
 * authority the Balance Sheet and bank book balance use (getControlAccountBalancesAsOf / computeBankBalances).
 * An account that cannot be proven inside the read budget is WITHHELD with a reason, never shown partially.
 *
 * Read budget (F1). Convex limits per function execution, https://docs.convex.dev/production/state/limits:
 * 32,000 documents scanned, 16 MiB read, 4,096 database calls (each query or get), 1 second of user code.
 * The binding limit is calls: a snapshot or line range is one call, a get is one call. Worst case here:
 *   fixed reads (org, membership, role, subscription, 2 control accounts, banks, outbox)        <=   120 calls
 *   control proof, opening + closing, CONTROL_PROOF_READ_LIMIT 700 docs each (cash + bank)       <= 1,400
 *   bank proof, opening + closing, BANK_PROOF_READ_LIMIT 400 docs each                           <=   800
 *   lines: 2 ranges, LINE_SCAN_CAP 200 scanned lines per source -> <= 400 distinct entries, and
 *   per entry one entry get + one event get + one original-event get                             <= 1,200
 *                                                                                      total   <= 3,520 < 4,064
 * (4,064 = 4,096 minus the 32-call reserve of convex/utils/reportSettlementEvidence.ts). Documents stay below
 * 5,000, far under 32,000. Bytes are guarded by hasReadHeadroom before every entry batch. The bank aggregate
 * component ranges are checked inside computeBankBalances (MAX_AGGREGATE_BUCKET_RANGES). These numbers are
 * design values, not measured on a real deployment; the release rehearsal calibrates them.
 */
import { ConvexError, v, type Infer } from "convex/values";
import { query, type QueryCtx } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import { requireTenantAuth } from "./utils/tenancy";
import { requirePlanFeature } from "./utils/subscriptionFeatures";
import { PERMISSIONS, isSystemOwnerRole } from "./utils/permissions";
import { supportedCurrencyScale } from "./utils/money";
import { SYSTEM_KEYS } from "./utils/defaultChart";
import { getControlAccountBalancesAsOf } from "./accounting/accountSnapshots";
import { computeBankBalances } from "./accounting/bankBookBalances";
import { assemble, combine, loadCountedEntries, netOf, withheld } from "./accounting/cashFlowAssembly";
import { reportValidator, type AccountResult, type Line, type Reason, type Viewer } from "./accounting/cashFlowShapes";

/** The statements' rule (convex/supplierStatement.ts STATEMENT_PERMISSIONS); a test pins the two together. */
export const STATEMENT_PERMISSIONS = [PERMISSIONS.VIEW_FINANCE, PERMISSIONS.VIEW_COST_PRICE];
/** Scanned journal lines allowed per source (the cash account, and the bank control account), counted before filtering. */
export const CASH_FLOW_LINE_SCAN_CAP = 200;
const CONTROL_PROOF_READ_LIMIT = 700;
const BANK_PROOF_READ_LIMIT = 400;
const MAX_BANK_ROWS = 50;
const OUTBOX_COUNT_CAP = 200;

type LineRead = { lines: Line[]; over: boolean };

async function readLines(ctx: QueryCtx, orgId: Id<"organizations">, accountId: Id<"chartOfAccounts">, currency: string,
  fromDate: number, toDate: number): Promise<LineRead> {
  const rows = await ctx.db.query("journalLines").withIndex("by_org_account_currency_date", (q) =>
    q.eq("orgId", orgId).eq("accountId", accountId).eq("currency", currency).gte("accountingDate", fromDate).lte("accountingDate", toDate),
  ).take(CASH_FLOW_LINE_SCAN_CAP + 1);
  return { lines: rows.slice(0, CASH_FLOW_LINE_SCAN_CAP), over: rows.length > CASH_FLOW_LINE_SCAN_CAP };
}

async function countNotYetPosted(ctx: QueryCtx, orgId: Id<"organizations">, fromDate: number, toDate: number) {
  let count = 0, atLeast = false;
  for (const status of ["PENDING", "FAILED"] as const) {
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
  return active.length === 1 ? active[0] : null;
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
      return { ...head, status: "OK" as const, notYetPosted, accounts: accounts.rows, combined };
    } catch (error) {
      console.error(error);
      return { ...head, status: "WITHHELD" as const, reason: "UNAVAILABLE" as const, notYetPosted: empty, accounts: [] };
    }
  },
});

async function buildAccounts(ctx: QueryCtx, orgId: Id<"organizations">, currency: string, fromDate: number, toDate: number, viewer: Viewer) {
  const rows: AccountResult[] = [];
  const cashChart = await singleActive(ctx, orgId, SYSTEM_KEYS.CASH_ON_HAND);
  const bankChart = await singleActive(ctx, orgId, SYSTEM_KEYS.BANK_ACCOUNT);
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
    const read = await readLines(ctx, orgId, cashChart._id, currency, fromDate, toDate);
    const counted = read.over ? null : await loadCountedEntries(ctx, orgId, read.lines);
    if (read.over || !counted) rows.push(withheld(cashBase, "OVER_LIMIT"));
    else rows.push(assemble(cashBase, read.lines, counted, balancesOf(opening, cashChart._id), balancesOf(closing, cashChart._id), viewer));
  }

  // Banks. The bank control total is kept even with no bank rows: banks must sum to it.
  const bankControl = bankChart && !failure && !bankTooMany
    ? { opening: balancesOf(opening, bankChart._id), closing: balancesOf(closing, bankChart._id) } : null;
  if (bankRows.length > 0 || bankTooMany) {
    if (bankTooMany) for (const b of bankRows) rows.push(withheld(bankBase(b), "PROOF_TOO_LARGE"));
    else if (!bankChart) for (const b of bankRows) rows.push(withheld(bankBase(b), "BANK_ACCOUNT_AMBIGUOUS"));
    else if (failure) for (const b of bankRows) rows.push(withheld(bankBase(b), failure));
    else {
      rows.push(...await buildBankRows(ctx, { orgId, currency, fromDate, toDate, viewer, bankChartId: bankChart._id, bankRows, bankBase }));
    }
  }
  return { rows, bankControl };
}

async function buildBankRows(ctx: QueryCtx, o: {
  orgId: Id<"organizations">; currency: string; fromDate: number; toDate: number; viewer: Viewer;
  bankChartId: Id<"chartOfAccounts">; bankRows: Doc<"bankAccounts">[];
  bankBase: (b: Doc<"bankAccounts">) => { kind: "bank"; bankAccountId: Id<"bankAccounts">; name: string; active: boolean; deleted: boolean };
}): Promise<AccountResult[]> {
  const { orgId, currency, fromDate, toDate, viewer, bankChartId, bankRows, bankBase } = o;
  const read = await readLines(ctx, orgId, bankChartId, currency, fromDate, toDate);
  if (read.over) return bankRows.map((b) => withheld(bankBase(b), "OVER_LIMIT"));
  const counted = await loadCountedEntries(ctx, orgId, read.lines);
  if (!counted) return bankRows.map((b) => withheld(bankBase(b), "OVER_LIMIT"));
  const [openRows, closeRows] = [
    await computeBankBalances(ctx, orgId, fromDate - 1, BANK_PROOF_READ_LIMIT),
    await computeBankBalances(ctx, orgId, toDate, BANK_PROOF_READ_LIMIT),
  ];
  const unattributedLines = read.lines.filter((l) => l.bankAccountId === undefined && counted.has(String(l.journalEntryId)));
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

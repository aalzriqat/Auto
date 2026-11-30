import type { Doc, Id } from "../_generated/dataModel";
import { loadOpeningSourceIdentity, openingDatabase, type OpeningReadCtx } from "../utils/openingSourceIdentity";
import { openingPolicyForAccount, openingAccountAllowsFamily, isRemainingOpeningKind, openingDeclaredFamilyRefusal } from "../utils/openingAccountPolicy";
import { readOpeningUnallocatedLiabilities } from "../utils/openingUnallocatedLiabilities";
import { createOpeningSettlementReader, resolveOpeningSettlementBasis } from "../utils/openingSettlementBasis";
import { SYSTEM_KEYS, type SystemKey } from "../utils/defaultChart";

/**
 * SCRUM-1057 PR 2, round 1 (both reviewer seats, B1): the control accounts a reconciliation reader compares are not only
 * system accounts. The opening declares custom payable, recoverable and capital accounts, held deposit pools and commission
 * accounts, and a manual journal on one of them moves a reader's balance exactly like a manual journal on a system account.
 *
 * This module is the ONE place those sets are derived. The readers in accountingReports.ts call the same functions
 * (`openingAllocationAccounts` with the same kind sets, `heldDepositPoolAccounts`), and the close warning in
 * manualJournalAmounts.ts calls `warningControlAccounts`, which is built from them. Precedent: `resolveSystemAccount`
 * (chartAccountsRead.ts) reads every account of a system key and picks deterministically instead of assuming one.
 * Discarded from it: the "pick the oldest active" rule (a warning must cover every account of the key, not one).
 */

export const PAYABLE_OPENING_KINDS: ReadonlySet<string> = new Set(["SUPPLIER_PAYABLE", "OTHER_PAYABLE"]);
export const RECOVERABLE_OPENING_KINDS: ReadonlySet<string> = new Set(["SUPPLIER_RECOVERABLE"]);
export const CAPITAL_OPENING_KINDS: ReadonlySet<string> = new Set(["PARTNER_CAPITAL"]);

async function openingJournalAccountTotals(
  ctx: OpeningReadCtx, orgId: Id<"organizations">, journal: Doc<"journalEntries">,
): Promise<Map<Id<"chartOfAccounts">, number> | null> {
  const lines = await openingDatabase(ctx).query("journalLines")
    .withIndex("by_journal_entry", q => q.eq("journalEntryId", journal._id)).take(101);
  if (lines.length === 0 || lines.length > 100) return null;
  const totals = new Map<Id<"chartOfAccounts">, number>();
  for (const line of lines) {
    if (line.orgId !== orgId || line.currency !== journal.currency || line.accountingDate !== journal.accountingDate ||
      !Number.isSafeInteger(line.debitMinor) || !Number.isSafeInteger(line.creditMinor)) return null;
    totals.set(line.accountId, (totals.get(line.accountId) ?? 0) + line.debitMinor - line.creditMinor);
  }
  return totals;
}

type OpeningControlAllocationContext = {
  orgId: Id<"organizations">;
  currency: string;
  account: Doc<"chartOfAccounts">;
  allocations: NonNullable<Doc<"openingBalanceDrafts">["allocations"]>;
  results: NonNullable<Doc<"openingBalanceDrafts">["allocationResults"]>;
};

async function openingAccountAllocationsSupported(ctx: OpeningReadCtx, {
  orgId, currency, account, allocations, results,
}: OpeningControlAllocationContext): Promise<boolean> {
  const policy = openingPolicyForAccount(account, true);
  for (const row of allocations) {
    const purpose = "purpose" in row ? row.purpose : undefined;
    const allowed = isRemainingOpeningKind(row.kind)
      ? await openingAccountAllowsFamily(ctx, orgId, account, currency, row.kind, purpose)
      : row.kind === policy;
    if (!allowed) return false;
    const matches = results.filter(result => result.rowKey === row.rowKey);
    if (matches.length !== 1 || matches[0].kind !== row.kind) return false;
    if (row.kind === "UNALLOCATED_LIABILITY" &&
      (matches[0].kind !== "UNALLOCATED_LIABILITY" || matches[0].purpose !== row.purpose)) return false;
  }
  return !allocations.some(row => isRemainingOpeningKind(row.kind)) || openingDeclaredFamilyRefusal(allocations) === null;
}

function openingControlCoverage({
  account, allocations, kinds, netMinor,
}: { account: Doc<"chartOfAccounts">; allocations: OpeningControlAllocationContext["allocations"]; kinds: ReadonlySet<string>; netMinor: number }): "INCLUDED" | "OUTSIDE" | null {
  // Custom equity remains potential capital when its allocation declaration is lost.
  const policy = openingPolicyForAccount(account, !account.systemKey && account.type === "EQUITY");
  const ambiguousLiability = policy === "DECLARED_LIABILITY" && kinds.has("SUPPLIER_PAYABLE");
  if (!policy || (!kinds.has(policy) && !ambiguousLiability)) return "OUTSIDE";
  const allocatedMinor = allocations.reduce((sum, row) => sum + row.amountMinor, 0);
  const expectedMinor = account.normalBalance === "DEBIT" ? netMinor : -netMinor;
  if (allocations.length === 0 || allocations.some(row => !Number.isSafeInteger(row.amountMinor) || row.amountMinor <= 0) ||
    !Number.isSafeInteger(allocatedMinor) || allocatedMinor !== expectedMinor) return null;
  return allocations.some(row => kinds.has(row.kind)) ? "INCLUDED" : "OUTSIDE";
}

/**
 * Discover controls from actual opening journal lines, then prove allocation coverage. Header
 * allocations alone cannot establish completeness: losing an allocation and its materialized row
 * must not hide the retained GL account. Ambiguous custom liabilities require coverage by every
 * declared family before selecting the payable subset. Null means classification is unverifiable.
 * One load of the opening source answers every kind set asked for, in the order given.
 */
export async function openingAllocationAccountSets(
  ctx: OpeningReadCtx,
  orgId: Id<"organizations">,
  kindSets: ReadonlyArray<ReadonlySet<string>>,
): Promise<Array<Set<Id<"chartOfAccounts">>> | null> {
  // GL-side source authority survives deletion of both the subledger row and draft header.
  // A retained header without its live opening journal is equally unverifiable.
  const source = await loadOpeningSourceIdentity(ctx, orgId);
  if (source.status === "UNAVAILABLE" || (source.status === "ABSENT" && source.headers.length > 0)) return null;
  const sets = kindSets.map(() => new Set<Id<"chartOfAccounts">>());
  if (source.status !== "AVAILABLE") return sets;
  if (!source.journal.currency) return null;
  const totals = await openingJournalAccountTotals(ctx, orgId, source.journal);
  if (!totals) return null;
  for (const [accountId, netMinor] of totals) {
    const account = await openingDatabase(ctx).get(accountId);
    if (!account || account.orgId !== orgId) return null;
    // Whether the account's declaration can be read does not depend on the kind set: ask once per account.
    const allocations = (source.parent.allocations ?? []).filter(row => row.accountId === account._id);
    if (!(await openingAccountAllocationsSupported(ctx, { orgId, currency: source.journal.currency, account, allocations, results: source.parent.allocationResults ?? [] }))) return null;
    for (const [index, kinds] of kindSets.entries()) {
      const coverage = openingControlCoverage({ account, allocations, kinds, netMinor });
      if (coverage === null) return null;
      if (coverage === "INCLUDED") sets[index].add(accountId);
    }
  }
  return sets;
}

export async function openingAllocationAccounts(
  ctx: OpeningReadCtx,
  orgId: Id<"organizations">,
  kinds: ReadonlySet<string>,
): Promise<Set<Id<"chartOfAccounts">> | null> {
  return (await openingAllocationAccountSets(ctx, orgId, [kinds]))?.[0] ?? null;
}

/** The account of every held opening deposit pool: the deposit liability sits there as well as on the native account. */
export function heldDepositPoolAccounts(
  rows: ReadonlyArray<{ purpose: string; accountId: Id<"chartOfAccounts"> }>,
): Id<"chartOfAccounts">[] {
  return rows.filter((row) => row.purpose === "CUSTOMER_DEPOSIT").map((row) => row.accountId);
}

/** The control accounts the ten readers compare, by family, and the direction each family's balance is stated in. */
export const CONTROL_FAMILIES: ReadonlyArray<{ family: string; keys: readonly SystemKey[]; sign: "ACCOUNT" | "CREDIT" }> = [
  { family: "accounts receivable", keys: [SYSTEM_KEYS.ACCOUNTS_RECEIVABLE_CUSTOMERS, SYSTEM_KEYS.ACCOUNTS_RECEIVABLE_FINANCE_COMPANIES], sign: "ACCOUNT" },
  { family: "vehicle inventory", keys: [SYSTEM_KEYS.VEHICLE_INVENTORY], sign: "ACCOUNT" },
  { family: "prepaid expenses", keys: [SYSTEM_KEYS.PREPAID_EXPENSES], sign: "ACCOUNT" },
  { family: "supplier payables", keys: [SYSTEM_KEYS.ACCOUNTS_PAYABLE_SUPPLIERS], sign: "ACCOUNT" },
  { family: "employee advances", keys: [SYSTEM_KEYS.EMPLOYEE_ADVANCES], sign: "ACCOUNT" },
  { family: "supplier recoverables", keys: [SYSTEM_KEYS.RECEIVABLE_FROM_SUPPLIERS], sign: "ACCOUNT" },
  { family: "partner capital", keys: [SYSTEM_KEYS.PARTNER_CAPITAL, SYSTEM_KEYS.PARTNER_DRAWINGS], sign: "CREDIT" },
  { family: "customer deposits", keys: [SYSTEM_KEYS.CUSTOMER_DEPOSITS_LIABILITY], sign: "ACCOUNT" },
  { family: "commission payable", keys: [SYSTEM_KEYS.COMMISSION_PAYABLE], sign: "ACCOUNT" },
];

/** Which family an account belongs to for the close warning, and the side its balance is stated on. */
export type WarningControl = { family: string; sign: "ACCOUNT" | "CREDIT" | "DEBIT"; creditNormal: boolean };

/** A system key is held by one account; a duplicate is a state `resolveSystemAccount` tolerates, so more than this many is not read. */
const SYSTEM_KEY_ACCOUNT_LIMIT = 20;
const OPENING_COMMISSION_ROW_LIMIT = 100;

/**
 * Every account whose manual movement a reader nets, keyed by account: the system accounts (all of them per key), the
 * opening-declared payable, recoverable and capital accounts, the held deposit pools at `cutoff` and the opening
 * commission accounts. INCOMPLETE when any of those sets cannot be read in full (the caller turns that into the fixed
 * warning, never into silence). `ReadHeadroomExhausted` is left to the caller's `verifyOpeningRead`.
 * Assumption (verified by test): an opening payable's dated account is one the opening declared, so the payable set
 * covers the accounts `addSupplierPayableBalance` adds from surviving rows.
 */
export async function warningControlAccounts(
  ctx: OpeningReadCtx,
  orgId: Id<"organizations">,
  cutoff: number,
): Promise<Map<Id<"chartOfAccounts">, WarningControl> | "INCOMPLETE"> {
  const accounts = new Map<Id<"chartOfAccounts">, WarningControl>();
  const add = (id: Id<"chartOfAccounts">, control: WarningControl) => { if (!accounts.has(id)) accounts.set(id, control); };
  const db = openingDatabase(ctx);
  for (const { family, keys, sign } of CONTROL_FAMILIES) {
    for (const systemKey of keys) {
      const rows = await db.query("chartOfAccounts").withIndex("by_org_systemKey", (q) => q.eq("orgId", orgId).eq("systemKey", systemKey)).take(SYSTEM_KEY_ACCOUNT_LIMIT + 1);
      if (rows.length > SYSTEM_KEY_ACCOUNT_LIMIT) return "INCOMPLETE";
      for (const account of rows) if (account.orgId === orgId) add(account._id, { family, sign, creditNormal: account.normalBalance === "CREDIT" });
    }
  }
  const declared = await openingAllocationAccountSets(ctx, orgId, [PAYABLE_OPENING_KINDS, RECOVERABLE_OPENING_KINDS, CAPITAL_OPENING_KINDS]);
  if (!declared) return "INCOMPLETE";
  const [payables, recoverables, capital] = declared;
  for (const id of payables) add(id, { family: "supplier payables", sign: "CREDIT", creditNormal: true });
  for (const id of recoverables) add(id, { family: "supplier recoverables", sign: "DEBIT", creditNormal: false });
  for (const id of capital) add(id, { family: "partner capital", sign: "CREDIT", creditNormal: true });

  const held = await readOpeningUnallocatedLiabilities(ctx, orgId, cutoff);
  if (held.status === "UNAVAILABLE") return "INCOMPLETE";
  for (const id of heldDepositPoolAccounts(held.rows)) add(id, { family: "customer deposits", sign: "CREDIT", creditNormal: true });

  const openingCommissions = await db.query("openingCommissionLiabilities").withIndex("by_org", (q) => q.eq("orgId", orgId)).take(OPENING_COMMISSION_ROW_LIMIT + 1);
  if (openingCommissions.length > OPENING_COMMISSION_ROW_LIMIT) return "INCOMPLETE";
  const reader = createOpeningSettlementReader(ctx, orgId);
  for (const row of openingCommissions) {
    const basis = await resolveOpeningSettlementBasis(ctx, orgId, { draftId: row.openingDraftId, rowKey: row.openingRowKey }, "EMPLOYEE_COMMISSION", reader);
    if (basis.kind !== "AVAILABLE") return "INCOMPLETE";
    add(basis.accountId, { family: "commission payable", sign: "CREDIT", creditNormal: true });
  }
  return accounts;
}

import type { Doc, Id } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import { getCumulativeBalancesAsOf } from "../accounting/accountSnapshots";
import {
  computeCommissionPayableReconciliation, computeEmployeeAdvancesReconciliation, computePartnerCapitalReconciliation,
  computeSupplierPayablesReconciliation,
} from "./supplierPaymentsReconciliation";
import { boundedRows } from "./scrum1083DoorReads";
import { refuse } from "./scrum1019Inspection";
import { SCRUM1083_DOOR, type PinnedBalance } from "./scrum1083DoorTargets";

/**
 * SCRUM-1083 (ONE-TIME, removable): ledger reads of the November close door. Every figure is the signed net (debit minus credit,
 * minor units) read through the same snapshot-and-lines reader the reports use, so the door checks the numbers an accountant sees.
 */
type Ctx = QueryCtx;

export type NetByCode = ReadonlyMap<string, number>;

/** The organisation's own (functional) currency: its settings row, JOD when none is set, as every report reads it. */
async function organisationCurrency(ctx: Ctx, orgId: Id<"organizations">): Promise<string> {
  const settings = await ctx.db.query("orgSettings").withIndex("by_org", (q) => q.eq("orgId", orgId)).unique();
  return settings?.currency ?? "JOD";
}

/**
 * Debit minus credit per account code at `asOf` (inclusive), REVERSED journals included exactly as the reports count them.
 * Amounts in different currencies are not additive without translation (IAS 21), so the close runs only on books kept in the
 * organisation currency: any balance row in another currency is refused, whatever its net (a balanced foreign pair would
 * otherwise cancel a real movement of the organisation-currency books in the per-code sum).
 */
export async function netByCode(ctx: Ctx, orgId: Id<"organizations">, asOf: number): Promise<NetByCode> {
  const accounts = await boundedRows(ctx.db.query("chartOfAccounts").withIndex("by_org", (q) => q.eq("orgId", orgId)), "chartOfAccounts");
  const code = new Map(accounts.map((account) => [String(account._id), account.code] as const));
  const currency = await organisationCurrency(ctx, orgId);
  const out = new Map<string, number>();
  for (const balance of await getCumulativeBalancesAsOf(ctx, orgId, asOf)) {
    const key = code.get(String(balance.accountId));
    if (key === undefined) return refuse("SCRUM-1083: the ledger holds a balance on an account that is not in the chart.");
    if (balance.currency !== currency) {
      return refuse(`SCRUM-1083: the ledger holds a ${balance.currency} balance on account ${key}; the close runs only on books kept in the organisation currency ${currency}.`);
    }
    out.set(key, (out.get(key) ?? 0) + balance.debitMinor - balance.creditMinor);
  }
  return out;
}

export const netOf = (nets: NetByCode, code: string): number => nets.get(code) ?? 0;

/** Every listed balance must equal the net exactly; the differences are returned (empty means all match). */
export function balanceDifferences(nets: NetByCode, expected: ReadonlyArray<PinnedBalance>, at: string): string[] {
  return expected.filter((row) => netOf(nets, row.code) !== row.minor)
    .map((row) => `${at}: ${row.code} is ${netOf(nets, row.code)}, expected ${row.minor}`);
}

/** Sum of the nets of every account whose code starts with one of the digits. */
export function sumByDigit(nets: NetByCode, digits: ReadonlyArray<string>): number {
  let sum = 0;
  for (const [code, minor] of nets) if (digits.includes(code.charAt(0))) sum += minor;
  return sum;
}

/** P&L of the period between two instants: debit minus credit over accounts 4-9 (a profit is negative). */
export function pnlBetween(after: NetByCode, before: NetByCode): number {
  return sumByDigit(after, ["4", "5", "6", "7", "8", "9"]) - sumByDigit(before, ["4", "5", "6", "7", "8", "9"]);
}

export const cashAndBanks = (nets: NetByCode): number => netOf(nets, "1100") + netOf(nets, "1110");

export interface ReconciliationOutcome { name: string; status: string; reconciled: boolean }

const outcome = (name: string, status: string, reconciled: boolean): ReconciliationOutcome => ({ name, status, reconciled });

/** The four reconciliations the close is judged by, each at the date its reader supports. */
export async function reconciliations(ctx: Ctx, orgId: Id<"organizations">, paidAt: number, endOfFirst: number): Promise<ReconciliationOutcome[]> {
  const advances = await computeEmployeeAdvancesReconciliation(ctx, orgId, undefined);
  const capital = await computePartnerCapitalReconciliation(ctx, orgId, undefined);
  const commissionAtPaid = await computeCommissionPayableReconciliation(ctx, orgId, paidAt);
  const commissionNow = await computeCommissionPayableReconciliation(ctx, orgId, undefined);
  const supplierAtPaid = await computeSupplierPayablesReconciliation(ctx, orgId, paidAt);
  const supplierAtFirst = await computeSupplierPayablesReconciliation(ctx, orgId, endOfFirst);
  return [
    outcome("advances (now)", advances.status, advances.isReconciled),
    outcome("partner capital (now)", capital.status, capital.isReconciled),
    outcome("commission payable (30/11)", "AVAILABLE", commissionAtPaid.isReconciled),
    outcome("commission payable (now)", "AVAILABLE", commissionNow.isReconciled),
    outcome("supplier payables (30/11)", supplierAtPaid.status, supplierAtPaid.isReconciled),
    outcome("supplier payables (1/12)", supplierAtFirst.status, supplierAtFirst.isReconciled),
  ];
}

/** The pinned accounts of the chart, each checked field by field; returns code to id. */
export async function pinnedAccounts(ctx: Ctx, orgId: Id<"organizations">): Promise<Map<string, Id<"chartOfAccounts">>> {
  const out = new Map<string, Id<"chartOfAccounts">>();
  for (const pin of SCRUM1083_DOOR.accounts) {
    const id = ctx.db.normalizeId("chartOfAccounts", pin.id);
    const row: Doc<"chartOfAccounts"> | null = id === null ? null : await ctx.db.get(id);
    if (id === null || row === null || row.orgId !== orgId || row.code !== pin.code || row.systemKey !== pin.systemKey) {
      return refuse(`SCRUM-1083: pinned account ${pin.code} does not match production (id, organization, code or system key).`);
    }
    out.set(pin.code, id);
  }
  return out;
}

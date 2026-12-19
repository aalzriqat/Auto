import { ConvexError } from "convex/values";
import { dateInputEndToUtcMs, msToDateInput } from "../../lib/dateInput";
import type { Id } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import { getControlAccountBalancesAsOf } from "../accounting/accountSnapshots";
import { BOOK_BALANCE_READ_BUDGET, computeBankBalances } from "../accounting/bankBookBalances";
import { SYSTEM_KEYS } from "./defaultChart";

export async function readRecoveryBalances(ctx: QueryCtx, orgId: Id<"organizations">, asOf: number) {
  const controls = await ctx.db
    .query("chartOfAccounts")
    .withIndex("by_org_systemKey", (q) => q.eq("orgId", orgId).eq("systemKey", SYSTEM_KEYS.CASH_ON_HAND))
    .take(2);
  const bankAccounts = await ctx.db
    .query("bankAccounts")
    .withIndex("by_org", (q) => q.eq("orgId", orgId))
    .take(51);
  const cashControl = controls[0];
  const refuse = () => new ConvexError("One or more cash or bank balances could not be verified.");
  if (controls.length !== 1 || !cashControl?.active || bankAccounts.length === 0 || bankAccounts.length > 50)
    throw refuse();
  const [cashResult, bankResults] = await Promise.all([
    getControlAccountBalancesAsOf(ctx, orgId, [cashControl._id], asOf, BOOK_BALANCE_READ_BUDGET, true),
    computeBankBalances(ctx, orgId, asOf, BOOK_BALANCE_READ_BUDGET, bankAccounts),
  ]);
  if (cashResult.status !== "OK") throw refuse();

  const cash = cashResult.balances
    .map((row) => {
      const balanceMinor = row.debitMinor - row.creditMinor;
      if (row.accountId !== cashControl._id || !Number.isSafeInteger(balanceMinor)) throw refuse();
      return { currency: row.currency, balanceMinor };
    })
    .sort((a, b) => a.currency.localeCompare(b.currency));
  if (!cash.some((row) => row.currency === "JOD")) throw refuse();

  const published = new Map<Id<"bankAccounts">, number>();
  for (const result of bankResults) {
    if (
      !result.bankAccountId ||
      result.status !== "OK" ||
      result.balanceMinor === null ||
      !Number.isSafeInteger(result.balanceMinor) ||
      published.has(result.bankAccountId)
    )
      throw refuse();
    published.set(result.bankAccountId, result.balanceMinor);
  }
  const bankBalances = bankAccounts
    .map((bank) => {
      // The native reader omits a deleted bank only when its dated balance has been proved zero.
      const balanceMinor = published.get(bank._id) ?? (bank.isDeleted ? 0 : null);
      if (balanceMinor === null) throw refuse();
      published.delete(bank._id);
      return { bankId: bank._id, balanceMinor };
    })
    .sort((a, b) => a.bankId.localeCompare(b.bankId));
  if (published.size) throw refuse();
  return { cash, banks: bankBalances };
}

export async function readRecoveryBalanceProof(
  ctx: QueryCtx,
  orgId: Id<"organizations">,
  now: number,
  historicalDate: string,
) {
  const cutoff = requireRecoveryCutoff(historicalDate, now);
  const historical = await readRecoveryBalances(ctx, orgId, cutoff);
  const current = await readRecoveryBalances(ctx, orgId, now);
  return { historicalDate, historical, current };
}

export function requireRecoveryCutoff(historicalDate: string, now: number) {
  const cutoff = dateInputEndToUtcMs(historicalDate);
  if (!Number.isSafeInteger(cutoff) || cutoff >= now || msToDateInput(cutoff) !== historicalDate)
    throw new ConvexError("The historical balance date is unavailable.");
  return cutoff;
}

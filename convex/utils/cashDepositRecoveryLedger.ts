import type { Doc, Id } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import { ConvexError } from "convex/values";

const RECOVERY_KEY_PREFIX = "scrum1170_deposit_recovery:";
export const RECOVERY_CURRENCY = "JOD";

export function cashDepositRecoveryKey(depositId: string) {
  return RECOVERY_KEY_PREFIX + depositId;
}

export function usesCashDepositRecoveryKey(key: string) {
  return key.startsWith(RECOVERY_KEY_PREFIX);
}

export function matchesCashDepositRecoveryReversal(event: Doc<"accountingEvents">) {
  return (
    event.eventType === "JOURNAL_REVERSAL" &&
    event.sourceType === "deposits" &&
    event.idempotencyKey === cashDepositRecoveryKey(event.sourceId) &&
    !!event.reversalOfEventId
  );
}

type JournalAmount = Pick<Doc<"journalLines">, "debitMinor" | "creditMinor" | "currency" | "scale"> & {
  account: string;
};

export function recoveryJournalMatches(
  lines: JournalAmount[],
  debit: string,
  credit: string,
  amountMinor: number,
) {
  return (
    lines.length === 2 &&
    lines.every((line) => line.currency === RECOVERY_CURRENCY && line.scale === 3) &&
    lines.some((line) => line.account === debit && line.debitMinor === amountMinor && line.creditMinor === 0) &&
    lines.some((line) => line.account === credit && line.debitMinor === 0 && line.creditMinor === amountMinor)
  );
}

export async function requireRecoveryJournal(
  ctx: QueryCtx,
  orgId: Id<"organizations">,
  event: Doc<"accountingEvents">,
  expected: {
    type: string;
    status: "POSTED" | "REVERSED";
    number?: string;
    amountMinor: number;
    customerId: Id<"customers">;
    vehicleId: Id<"vehicles">;
    debit: { code: string; systemKey: string };
    credit: { code: string; systemKey: string };
  },
): Promise<Doc<"journalEntries">> {
  const refuse = () => new ConvexError("The original deposit accounting could not be verified.");
  if (
    event.orgId !== orgId ||
    event.eventType !== expected.type ||
    event.status !== expected.status ||
    event.currency !== RECOVERY_CURRENCY ||
    !event.journalEntryId
  )
    throw refuse();
  const journal = await ctx.db.get(event.journalEntryId);
  if (
    !journal ||
    journal.orgId !== orgId ||
    journal.accountingEventId !== event._id ||
    journal.sourceType !== event.sourceType ||
    journal.sourceId !== event.sourceId ||
    journal.status !== expected.status ||
    journal.currency !== event.currency ||
    journal.accountingDate !== event.accountingDate ||
    (expected.number && journal.journalNumber !== expected.number)
  )
    throw refuse();

  const entries = await ctx.db
    .query("journalLines")
    .withIndex("by_journal_entry", (q) => q.eq("journalEntryId", journal._id))
    .take(3);
  if (entries.length !== 2) throw refuse();
  const lines = await Promise.all(
    entries.map(async (line) => {
      const account = await ctx.db.get(line.accountId);
      if (
        !account ||
        account.orgId !== orgId ||
        line.orgId !== orgId ||
        line.customerId !== expected.customerId ||
        (line.vehicleId !== undefined && line.vehicleId !== expected.vehicleId) ||
        line.bankAccountId ||
        line.financeCompanyId ||
        line.payerNameSnapshot ||
        line.accountingDate !== journal.accountingDate ||
        ![expected.debit, expected.credit].some(
          (a) => a.code === account.code && a.systemKey === account.systemKey,
        )
      )
        throw refuse();
      return {
        account: account.code,
        debitMinor: line.debitMinor,
        creditMinor: line.creditMinor,
        currency: line.currency,
        scale: line.scale,
      };
    }),
  );
  if (!recoveryJournalMatches(lines, expected.debit.code, expected.credit.code, expected.amountMinor))
    throw refuse();
  return journal;
}

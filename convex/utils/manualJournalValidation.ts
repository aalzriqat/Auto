import { ConvexError } from "convex/values";
import type { Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { BANK_NOT_FOUND_MESSAGE, requireActiveBankInCurrency } from "./bankAccountGuards";
import { SYSTEM_KEYS } from "./defaultChart";
import { scaleForCurrency } from "./money";
import { MANUAL_JOURNAL_MAX_LINES } from "./manualJournalPayload";

/** SCRUM-1146: machine code and English text of the mixed-currency refusal; `ServerError_<code>` carries the same text and the Arabic. */
export const MANUAL_JOURNAL_MIXED_CURRENCY_CODE = "MANUAL_JOURNAL_CURRENCY_MIXED";
export const MANUAL_JOURNAL_MIXED_CURRENCY_MESSAGE = "All manual journal lines must use the same currency.";

export type ManualJournalLine = {
  accountId: Id<"chartOfAccounts">;
  bankAccountId?: Id<"bankAccounts">;
  debitMinor: number;
  creditMinor: number;
  description?: string;
};

/**
 * Per-line validation (safe integers, non-negative, exactly one side non-zero) plus the overall balance check.
 * Shared by draft creation, approval and the opening-balance doors, which pass lines with no bank: the bank rule
 * lives in `resolveManualJournalCurrency`, not here. (Moved here unchanged from `financialAudit.ts`.)
 */
export function validateManualJournalLines(lines: ManualJournalLine[]): number {
  for (const [idx, line] of lines.entries()) {
    const n = idx + 1;
    if (!Number.isSafeInteger(line.debitMinor) || !Number.isSafeInteger(line.creditMinor)) {
      throw new ConvexError(`Line ${n}: amounts must be integer minor-unit values.`);
    }
    if (line.debitMinor < 0 || line.creditMinor < 0) {
      throw new ConvexError(`Line ${n}: amounts cannot be negative.`);
    }
    if (line.debitMinor > 0 && line.creditMinor > 0) {
      throw new ConvexError(`Line ${n}: a single line cannot have both debit and credit amounts.`);
    }
    if (line.debitMinor === 0 && line.creditMinor === 0) {
      throw new ConvexError(`Line ${n}: must have a non-zero debit or credit amount.`);
    }
  }

  const totalDebits = lines.reduce((s, l) => s + l.debitMinor, 0);
  const totalCredits = lines.reduce((s, l) => s + l.creditMinor, 0);
  if (totalDebits !== totalCredits) {
    throw new ConvexError(`Manual journal is unbalanced: debits=${totalDebits} credits=${totalCredits}.`);
  }
  if (totalDebits === 0) {
    throw new ConvexError("Manual journal must have at least one non-zero line.");
  }
  return totalDebits;
}

/** SCRUM-1057 D8: the memo is the stated reason and must say something. */
export function requireManualJournalMemo(memo: string): void {
  if (!memo.trim()) throw new ConvexError("A manual journal needs a reason. Enter why this entry is needed.");
}

/**
 * SCRUM-1143: the currency of a manual journal whose lines carry no currency restriction: the organization's
 * `orgSettings.currency`, else "JOD" when it has no settings row. ONE rule, read through the `by_org` index
 * (one row, never a scan), used by `resolveManualJournalCurrency` (create, approve, engine hook) and by the
 * `getManualJournalOrgCurrency` query the journal screen reads, so what the screen shows and what the server
 * posts cannot drift.
 */
export async function resolveManualJournalDefaultCurrency(
  ctx: QueryCtx | MutationCtx,
  orgId: Id<"organizations">,
): Promise<string> {
  const settings = await ctx.db
    .query("orgSettings")
    .withIndex("by_org", (q) => q.eq("orgId", orgId))
    .unique();
  return settings?.currency ?? "JOD";
}

/**
 * SCRUM-1057 D1/D2: every account must exist, belong to the organization and be active (no other account refusal),
 * a line on the bank control account must name an active physical bank of the organization in the journal currency,
 * and no other line may name a bank. A bank line's currency counts as a currency restriction, so a foreign-currency
 * bank can be journaled in its own currency. Re-run at approval: accounts and banks can change after the draft.
 */
export async function resolveManualJournalCurrency(
  ctx: QueryCtx | MutationCtx,
  orgId: Id<"organizations">,
  lines: ReadonlyArray<ManualJournalLine>,
): Promise<{ currency: string; scale: number }> {
  if (lines.length > MANUAL_JOURNAL_MAX_LINES) {
    throw new ConvexError(`A manual journal has at most ${MANUAL_JOURNAL_MAX_LINES} lines. Split it into more than one journal.`);
  }
  let journalCurrency: string | null = null;
  const restrict = (currency: string | null | undefined): void => {
    if (!currency) return;
    if (journalCurrency !== null && journalCurrency !== currency) {
      throw new ConvexError({ code: MANUAL_JOURNAL_MIXED_CURRENCY_CODE, message: MANUAL_JOURNAL_MIXED_CURRENCY_MESSAGE });
    }
    journalCurrency = currency;
  };
  const bankLines: Array<Id<"bankAccounts">> = [];
  for (const line of lines) {
    const account = await ctx.db.get(line.accountId);
    if (!account || account.orgId !== orgId) {
      throw new ConvexError(`Account ${line.accountId} not found in this org.`);
    }
    if (!account.active) {
      throw new ConvexError(`Account "${account.name}" is inactive and cannot be posted to. Reactivate it first or use a different account.`);
    }
    restrict(account.currencyRestriction);
    if (account.systemKey === SYSTEM_KEYS.BANK_ACCOUNT) {
      if (!line.bankAccountId) {
        throw new ConvexError("A line on the bank control account must name the physical bank it moves. Nothing was posted.");
      }
      const bank = await ctx.db.get(line.bankAccountId);
      if (!bank || bank.orgId !== orgId || bank.isDeleted) throw new ConvexError(BANK_NOT_FOUND_MESSAGE);
      restrict(bank.currency);
      bankLines.push(line.bankAccountId);
    } else if (line.bankAccountId) {
      throw new ConvexError("Only a bank control account line can name a physical bank.");
    }
  }

  let effectiveCurrency: string | null = journalCurrency;
  if (!effectiveCurrency) {
    effectiveCurrency = await resolveManualJournalDefaultCurrency(ctx, orgId);
  }
  for (const bankAccountId of bankLines) {
    await requireActiveBankInCurrency(ctx, {
      orgId, bankAccountId, currency: effectiveCurrency,
      missingMessage: "Choose an active bank account.", currencySubject: "manual journal",
    });
  }
  return { currency: effectiveCurrency, scale: scaleForCurrency(effectiveCurrency) };
}

import { supportedCurrencyScale } from "./AccountingTabShared";

/**
 * The currency a manual journal is posted in, resolved the way the SERVER resolves it
 * (convex/utils/manualJournalValidation.ts, resolveManualJournalCurrency):
 *  - every line's account may carry a `currencyRestriction`, and a line on the bank control account that names a
 *    bank counts that bank's currency as a restriction too;
 *  - all restrictions must be the same string (compared exactly, as the server does), otherwise the server refuses
 *    ("All manual journal lines must use the same currency");
 *  - with no restriction the journal is in the organization currency.
 * The scale is the currency's own minor-unit scale, never the organization's. The server stays the authority:
 * manualJournalCurrencyParity.scrum1057.test.ts runs both on the same data and pins them together. This
 * function only lets the form scale amounts and refuse a mix before submitting.
 */
export interface JournalCurrencyAccount {
  currencyRestriction?: string | null;
}

export interface JournalCurrencyLine {
  accountId: string;
  bankAccountId?: string | null;
}

export type JournalCurrencyResolution =
  | { ok: true; currency: string; scale: number }
  | { ok: false; reason: "MIXED_CURRENCY" | "UNSUPPORTED_CURRENCY" | "ORG_CURRENCY_UNKNOWN" };

/**
 * The currency a saved draft's amounts are stored in, accepted the way the server accepts it at approval
 * (convex/utils/manualJournalSnapshot.ts, savedCurrencyOf): only a currency that is ALREADY exactly canonical (trimmed,
 * upper-case) and supported counts. "jod", " USD" and "XXX" are all refused there as UNRECORDED, so the screen must not
 * show amounts for them or offer Approve. Pinned to the server by manualJournalCurrencyParity.scrum1057.test.ts.
 */
export function savedDraftCurrency(saved: unknown): { currency: string; scale: number } | null {
  if (typeof saved !== "string" || saved !== saved.trim().toUpperCase()) return null;
  const scale = supportedCurrencyScale(saved);
  return scale === null ? null : { currency: saved, scale };
}

export function resolveJournalCurrency(input: {
  lines: ReadonlyArray<JournalCurrencyLine>;
  accountsById: ReadonlyMap<string, JournalCurrencyAccount>;
  banksById: ReadonlyMap<string, { currency: string }>;
  /** The organization's real currency, or null while it is loading or cannot be read: never a guess. */
  orgCurrency: string | null;
}): JournalCurrencyResolution {
  let journalCurrency: string | null = null;
  let mixed = false;
  const restrict = (currency: string | null | undefined) => {
    if (!currency) return;
    if (journalCurrency !== null && journalCurrency !== currency) mixed = true;
    else journalCurrency = currency;
  };
  for (const line of input.lines) {
    const account = input.accountsById.get(line.accountId);
    if (!account) continue; // an unpicked line restricts nothing yet
    restrict(account.currencyRestriction);
    // The server counts the bank on a bank-control line; a bank on any other line is refused there separately.
    const bank = line.bankAccountId ? input.banksById.get(line.bankAccountId) : undefined;
    if (bank) restrict(bank.currency);
  }
  if (mixed) return { ok: false, reason: "MIXED_CURRENCY" };
  // No line restricts the currency: the organization currency decides, and if it is not known the journal is not either.
  const currency = journalCurrency ?? input.orgCurrency;
  if (currency === null) return { ok: false, reason: "ORG_CURRENCY_UNKNOWN" };
  const scale = supportedCurrencyScale(currency);
  if (scale === null) return { ok: false, reason: "UNSUPPORTED_CURRENCY" };
  return { ok: true, currency, scale };
}

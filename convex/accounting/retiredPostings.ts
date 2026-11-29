// SCRUM-1057 PURE MOVE (no change to any line): the retired-posting classifier moved out of postingEngine.ts to make room under
// that file's size ceiling. postingEngine.ts re-exports retiredPostingRefusal, so every importer is unchanged.
/**
 * Event types that may never post again, whatever queued or called them.
 *
 * SCRUM-51 retired the Claims lifecycle: it opened finance-company
 * receivables with no originating GL debit and then credited them. The rules
 * themselves (`ruleClaimSettled`, `ruleClaimWrittenOff`) are deliberately
 * LEFT IN PLACE — they are how a historical, already-posted claim event is
 * still described when something reads it back. What is removed is the
 * ability to post a NEW one.
 */
const RETIRED_EVENT_TYPES = new Set<string>(["CLAIM_SETTLED", "CLAIM_WRITTEN_OFF"]);

/**
 * Source families that may no longer ORIGINATE a forward accounting occurrence.
 *
 * `transactions` is the legacy cashbook projection. Under the clean-slate v2
 * model it is not an accounting source authority: the owning domain workflow
 * posts under its own source identity, and the legacy row is a projection of
 * that, not a second economic event.
 *
 * SCRUM-234 retired `accountingMigration.migrateUnpostedTransactions`, the only
 * production function that ever minted one. Retiring the CALLER is not the same
 * as retiring the AUTHORITY, and the difference is exactly what a repository
 * scan cannot enforce: `postAccountingEvent` takes a caller-supplied
 * `sourceType`, `accountingLedger.post` exposes it as a free-form `v.string()`,
 * and the outbox forwards a stored one on redrive. Two successive static guards
 * over the source tree failed to close that, in ten separate ways, because a
 * textual scan certifies recognition rather than authority. This is the
 * authority boundary, and it is the same one SCRUM-51 chose for retired EVENT
 * types directly above — the single place every posting path must pass.
 *
 * SCOPE, deliberately narrow:
 *
 *   - It refuses the creation of a NEW forward occurrence only. Reading,
 *     auditing and linking historical `transactions`-sourced events is
 *     untouched, and so are the rules that describe them.
 *   - `reverseAccountingEvent` does NOT route through this function — it writes
 *     its own event and journal rows directly (see the standing note in
 *     `postingRules.ts` beside JOURNAL_REVERSAL). A historical reversal is
 *     therefore unaffected, which is intended: reversing a legacy event is not
 *     minting a new forward one.
 *
 * A queued POST that reaches this refuses, is marked failed by the drain's own
 * error handling and eventually dead-letters — the same disposition, and for
 * the same reason, as a retired event type: it will never become postable, so
 * retrying forever would misrepresent what is waiting.
 */
const RETIRED_SOURCE_TYPES = new Set<string>(["transactions"]);

/**
 * The single runtime definition of "this forward posting is permanently
 * retired", shared by the engine and the outbox.
 *
 * Extracted because the outbox needs the SAME answer EARLIER than the engine
 * can give it. `drainEntries` classifies temporary holds — no open period, a
 * prepaid/payroll/commission dependency not yet posted — before it calls the
 * engine at all, and a held entry `continue`s without consuming an attempt.
 * A retired posting caught by one of those guards would therefore sit PENDING
 * forever: never posted (correct) but never dead-lettered either, blocking
 * period close with a row no operator action can ever resolve.
 *
 * That was a real defect, reproduced: a `transactions`-sourced
 * PREPAID_EXPENSE_AMORTIZED with no schedule reference survived ten redrives
 * at `attempts: 0`. The controls isolate it to guard ORDERING rather than the
 * fixture — the same event under a modern source is held identically, and the
 * same source under an event with no hold guard reaches the engine and
 * dead-letters as intended.
 *
 * Returning the reason string rather than a boolean keeps one wording for both
 * call sites, so the message an operator reads in `lastError` is the message
 * the engine would have thrown.
 */
export function retiredPostingRefusal(cmd: { eventType: string; sourceType: string }): string | null {
  if (RETIRED_EVENT_TYPES.has(cmd.eventType)) {
    return `The ${cmd.eventType} accounting event is retired and can no longer post. Finance-company receivables are originated and settled through the Finance Application, which is the only authority for them.`;
  }
  if (RETIRED_SOURCE_TYPES.has(cmd.sourceType)) {
    return (
      `The "${cmd.sourceType}" accounting source is retired and can no longer originate an accounting event (SCRUM-234). ` +
      "The legacy cashbook is a projection, not an accounting authority: the owning domain workflow posts under its own source identity. " +
      "Historical events already sourced this way remain readable and reversible."
    );
  }
  return null;
}

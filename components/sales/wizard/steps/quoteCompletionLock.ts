import { useCallback, useRef, useState } from "react";

/** The two ways Step 4 finishes a cash quote. */
export type QuoteCompletion = "SALE" | "CASH_DEAL";

/**
 * SCRUM-455 PR 2 (Seat 2): ONE in-flight lock for every way of finishing this quote.
 *
 * The standalone "Submit Sale" (`sales.completeFromQuote`) and "Open cash deal" (`applications.createFromQuote`) compete:
 * once either commits, the server refuses the other (SALE_COMPLETES_THROUGH_FINANCE_APPLICATION, or the quote has
 * already completed). So while one is in flight the other is neither enabled nor called.
 *
 * - The ref is the guard. It is set synchronously, before any await: `disabled` only takes effect after React re-renders,
 *   so two clicks in one tick would otherwise both start.
 * - `busy` is the visible state (both buttons disabled, the running one shows its progress).
 * - A refusal (the action throws) releases the lock so the operator can retry either action, and rethrows for the caller
 *   to show. A success keeps it held: the quote is finished, and the screen withdraws both buttons.
 */
export function useQuoteCompletionLock() {
  const held = useRef(false);
  const [busy, setBusy] = useState<QuoteCompletion | null>(null);

  const run = useCallback(async (which: QuoteCompletion, action: () => Promise<void>): Promise<void> => {
    if (held.current) return;
    held.current = true;
    setBusy(which);
    try {
      await action();
    } catch (error) {
      held.current = false;
      throw error;
    } finally {
      setBusy(null);
    }
  }, []);

  return { busy, run };
}

export type QuoteCompletionLock = ReturnType<typeof useQuoteCompletionLock>;

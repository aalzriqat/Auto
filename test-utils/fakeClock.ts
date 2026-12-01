import { setTimeout as realDelay } from "node:timers/promises";
import { vi } from "vitest";

const CLOCK_STEP_MS = 100;
/** Most fake time one call may add; callers need under a second, the SDK request timeout is 40 s. */
const FAKE_BUDGET_MS = 10_000;
/** Real time the work may take. Below Vitest's 5 s test timeout so this error is the one reported. */
const REAL_LIMIT_MS = 4_000;
const REAL_YIELD_MS = 1;

export interface AdvanceOptions {
  /** Real milliseconds to wait before giving up. */
  realLimitMs?: number;
  /** Most fake milliseconds this call may add. */
  fakeBudgetMs?: number;
}

/**
 * Awaits `work` on a fake clock until it settles. Needs `vi.useFakeTimers()`.
 *
 * The Anthropic SDK retries a thrown fetch once after a 0.5 s backoff, a setTimeout registered only
 * after real async work (key decryption on the thread pool, lazy imports, the scheduler). That work
 * takes real time, which a count of fake-clock steps does not measure, so the loop is bounded by REAL
 * elapsed time (`vi.getRealSystemTime`; `Date` is faked). While a fake timer is pending the clock moves
 * one step; every pass then yields a real timer turn (`node:timers/promises` is not faked), so a step
 * budget cannot run out before real work finishes. The fake clock moves at most FAKE_BUDGET_MS per call.
 */
export async function advanceUntilSettled<T>(work: Promise<T>, options: AdvanceOptions = {}): Promise<T> {
  const realLimitMs = options.realLimitMs ?? REAL_LIMIT_MS;
  const fakeBudgetMs = options.fakeBudgetMs ?? FAKE_BUDGET_MS;
  let settled = false;
  const watched = work.finally(() => {
    settled = true;
  });
  watched.catch(() => undefined);
  const realStart = vi.getRealSystemTime();
  let fakeMoved = 0;
  while (!settled && vi.getRealSystemTime() - realStart < realLimitMs) {
    if (vi.getTimerCount() > 0 && fakeMoved < fakeBudgetMs) {
      await vi.advanceTimersByTimeAsync(CLOCK_STEP_MS);
      fakeMoved += CLOCK_STEP_MS;
    }
    if (!settled) await realDelay(REAL_YIELD_MS);
  }
  if (!settled) {
    throw new Error(
      `the work did not settle within ${realLimitMs} ms of real time ` +
        `(fake clock moved ${fakeMoved} ms, pending fake timers: ${vi.getTimerCount()})`,
    );
  }
  return watched;
}

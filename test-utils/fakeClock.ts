import { setTimeout as realDelay } from "node:timers/promises";
import { onTestFinished, vi } from "vitest";

const CLOCK_STEP_MS = 100;
/**
 * Fake milliseconds the clock may advance per REAL millisecond. A 500 ms fake backoff (the SDK retry)
 * registered at any real moment therefore fires within about 500 / 2.5 = 200 real ms, plus one step.
 */
const FAKE_PER_REAL_RATE = 2.5;
/** Real time the work may take. Below Vitest's 5 s test timeout so this error is the one reported. */
const REAL_LIMIT_MS = 4_000;
/**
 * Most fake time one call may add. It equals FAKE_PER_REAL_RATE * REAL_LIMIT_MS, so the real limit
 * ends the wait before this ceiling can: fake time cannot run out first. It stays below the SDK's
 * 40 s request timeout and far below the 120 s draft expiry, so neither fires.
 */
const FAKE_CEILING_MS = 10_000;
const REAL_YIELD_MS = 1;

export interface AdvanceOptions {
  /** Real milliseconds to wait before giving up. */
  realLimitMs?: number;
  /** Most fake milliseconds this call may add. */
  fakeBudgetMs?: number;
}

/**
 * Awaits `work` on a fake clock until it settles. Needs `vi.useFakeTimers()` and a running test.
 *
 * The Anthropic SDK retries a thrown fetch once after a 0.5 s backoff, a setTimeout registered only
 * after real async work (key decryption on the thread pool, lazy imports, the scheduler). That work
 * takes real time, which a count of passes does not measure, so everything here is tied to REAL
 * elapsed time (`vi.getRealSystemTime`; `Date` is faked). Each pass advances the fake clock one step
 * only if a fake timer is pending (`vi.getTimerCount`) and the total moved stays within
 * min(ceiling, FAKE_PER_REAL_RATE * real elapsed). A long timer that is already pending (the 120 s
 * draft expiry) therefore cannot use up the allowance during real waits: the allowance grows only
 * with real time, and a backoff registered late still gets its rate-limited advance. Every pass
 * yields a real timer turn (`node:timers/promises`, which is not faked), and the loop stops when the
 * test finishes, so an abandoned call cannot move a later test's clock.
 */
export async function advanceUntilSettled<T>(work: Promise<T>, options: AdvanceOptions = {}): Promise<T> {
  const realLimitMs = options.realLimitMs ?? REAL_LIMIT_MS;
  const ceilingMs = options.fakeBudgetMs ?? FAKE_CEILING_MS;
  let settled = false;
  let abandoned = false;
  onTestFinished(() => {
    abandoned = true;
  });
  const watched = work.finally(() => {
    settled = true;
  });
  watched.catch(() => undefined);
  const realStart = vi.getRealSystemTime();
  let fakeMoved = 0;
  let realElapsed = 0;
  while (!settled && !abandoned && (realElapsed = vi.getRealSystemTime() - realStart) < realLimitMs) {
    const allowance = Math.min(ceilingMs, FAKE_PER_REAL_RATE * realElapsed);
    if (vi.getTimerCount() > 0 && fakeMoved + CLOCK_STEP_MS <= allowance) {
      await vi.advanceTimersByTimeAsync(CLOCK_STEP_MS);
      fakeMoved += CLOCK_STEP_MS;
    }
    if (!settled) await realDelay(REAL_YIELD_MS);
  }
  if (!settled && !abandoned) {
    throw new Error(
      `the work did not settle within ${realLimitMs} ms of real time ` +
        `(fake clock moved ${fakeMoved} ms, pending fake timers: ${vi.getTimerCount()})`,
    );
  }
  return watched;
}

import { setTimeout as realDelay } from "node:timers/promises";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { advanceUntilSettled } from "./fakeClock";

// `node:timers/promises` is not patched by vi.useFakeTimers(), so it is a real delay.
const STEP_MS = 100;

function fakeDelay(ms: number): Promise<string> {
  return new Promise<string>((resolve) => {
    setTimeout(() => resolve("done"), ms);
  });
}

describe("advanceUntilSettled", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  test("work that settles at once does not move the fake clock more than one step", async () => {
    const before = Date.now();
    await expect(advanceUntilSettled(Promise.resolve("now"))).resolves.toBe("now");
    expect(Date.now() - before).toBeLessThanOrEqual(STEP_MS);
  });

  test("work that needs N fake ms settles and the fake clock moves at most N plus one step", async () => {
    const before = Date.now();
    await expect(advanceUntilSettled(fakeDelay(550))).resolves.toBe("done");
    const moved = Date.now() - before;
    expect(moved).toBeGreaterThanOrEqual(550);
    expect(moved).toBeLessThanOrEqual(550 + STEP_MS);
  });

  test("a rejection from the work propagates unchanged", async () => {
    const failure = new Error("provider exploded");
    await expect(advanceUntilSettled(Promise.reject(failure))).rejects.toBe(failure);
  });

  test("work that awaits a real delay before its first fake timer settles", async () => {
    const work = (async (): Promise<string> => {
      await realDelay(50);
      return await fakeDelay(500);
    })();
    await expect(advanceUntilSettled(work)).resolves.toBe("done");
  });

  test("work that never settles fails on real time, names it and the pending timers, and stays inside its fake budget", async () => {
    const before = Date.now();
    const realBefore = vi.getRealSystemTime();
    const never = new Promise<string>(() => undefined);
    const hourTimer = setTimeout(() => undefined, 3_600_000);
    const outcome = await advanceUntilSettled(never, { realLimitMs: 300, fakeBudgetMs: 300 }).then(
      () => null,
      (error: unknown) => error,
    );
    clearTimeout(hourTimer);
    expect(outcome).toBeInstanceOf(Error);
    const message = (outcome as Error).message;
    expect(message).toMatch(/did not settle within 300 ms of real time/);
    expect(message).toMatch(/pending fake timers: 1/);
    expect(vi.getRealSystemTime() - realBefore).toBeLessThan(3_000);
    expect(Date.now() - before).toBeLessThanOrEqual(300);
  });

  test("work that needs real time longer than a pass budget still settles while a long timer is already pending", async () => {
    const hourTimer = setTimeout(() => undefined, 3_600_000);
    const work = (async (): Promise<string> => {
      await realDelay(2_000);
      return await fakeDelay(500);
    })();
    await expect(advanceUntilSettled(work)).resolves.toBe("done");
    clearTimeout(hourTimer);
  });

  test("the fake clock does not move while no fake timer is pending", async () => {
    const before = Date.now();
    await advanceUntilSettled(realDelay(300));
    expect(Date.now() - before).toBe(0);
  });

  test("a named node:timers/promises import is a real delay under fake timers", async () => {
    const fakeBefore = Date.now();
    const realBefore = vi.getRealSystemTime();
    await realDelay(50);
    expect(vi.getRealSystemTime() - realBefore).toBeGreaterThanOrEqual(40);
    expect(Date.now() - fakeBefore).toBe(0);
  });
});

describe("advanceUntilSettled after its caller was abandoned", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  test("first test starts the helper on never-settling work and returns without awaiting it", () => {
    setTimeout(() => undefined, 3_600_000);
    advanceUntilSettled(new Promise<string>(() => undefined)).catch(() => undefined);
  });

  test("the next test's fake clock is not moved by the earlier helper's loop", async () => {
    const hourTimer = setTimeout(() => undefined, 3_600_000);
    const before = Date.now();
    await realDelay(300);
    clearTimeout(hourTimer);
    expect(Date.now() - before).toBe(0);
  });
});
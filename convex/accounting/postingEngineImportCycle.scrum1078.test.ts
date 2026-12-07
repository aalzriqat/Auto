/**
 * SCRUM-1078 — the posting engine must not be reachable from its own imports.
 *
 * `postingEngine` used to import `assertPostingAllowed` through `accountingPeriods`, which
 * (via accountingReports -> utils/depositApplications -> accounting/workflowHooks ->
 * workflow/posting) imports the engine again: an ES-module cycle. When a SECOND chain enters
 * that cycle while the engine is still evaluating, Vite's module runner hands it the
 * half-initialised exports (`cachedRequest` / `isCircularRequest`, vite/module-runner), and
 * the first call reads a not-yet-initialised import binding:
 * `ReferenceError: Cannot access '__vite_ssr_import_17__' before initialization`
 * (MDN: JavaScript modules, "Cyclic imports"; ECMAScript module evaluation, temporal dead zone).
 *
 * Reproduction: start loading the engine, and one tick later load a module that enters the cycle
 * from the side. Then call into the engine. Red before the cycle was cut, green after.
 */
import { describe, expect, test, vi } from "vitest";

const SIDE_ENTRIES: ReadonlyArray<readonly [string, () => Promise<unknown>]> = [
  ["accountingReports", () => import("./../accountingReports")],
  ["accountingPeriods", () => import("./../accountingPeriods")],
];

describe("SCRUM-1078 · postingEngine is not half-evaluated for a concurrent importer", () => {
  test.each(SIDE_ENTRIES)("engine loading, then %s entered concurrently", async (_name, enter) => {
    vi.resetModules();
    const engineLoading = import("./postingEngine");
    engineLoading.catch(() => undefined);
    await enter();
    const { postDomainEvent } = await import("./workflow/posting");

    let failure = "";
    try {
      await postDomainEvent({} as never, {
        orgId: "o", eventType: "SALE_COMPLETED", sourceType: "s", sourceId: "i",
        idempotencyKey: "k", currency: "JOD", occurredAt: 1, actorId: "u", payload: {},
      } as never);
    } catch (error) {
      failure = String(error);
    }
    await engineLoading;
    // The stub ctx is not a real database, so the call is expected to fail LATER, on `ctx.db`.
    // What it must never do is die on an uninitialised import binding of the engine.
    expect(failure).not.toMatch(/before initialization/);
  });
});
